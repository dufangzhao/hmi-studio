using System.Net.Sockets;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal sealed record ModbusHeartbeatState(bool LatchedStale, JsonElement BaselineValue)
{
    public JsonElement BaselineValue { get; } = BaselineValue.Clone();
    public long? LastChangedTimestamp { get; init; }

    public static ModbusHeartbeatState? Check(ModbusHeartbeat heartbeat, ModbusHeartbeatState? state,
        TagRuntimeValue sample, TimeProvider clock)
    {
        // A failed read breaks an ordinary timing window, but cannot prove a stopped PLC has restarted.
        if (sample.Quality != "good") return state is { LatchedStale: true } ? state : null;
        if (state is null || !JsonElement.DeepEquals(state.BaselineValue, sample.Value))
            return new(false, sample.Value) { LastChangedTimestamp = clock.GetTimestamp() };
        if (state.LatchedStale) return state;
        if (state.LastChangedTimestamp is not long since)
            return state with { LastChangedTimestamp = clock.GetTimestamp() };
        return clock.GetElapsedTime(since) >= TimeSpan.FromMilliseconds(heartbeat.TimeoutMs)
            ? state with { LatchedStale = true, LastChangedTimestamp = null }
            : state;
    }
}

internal abstract record ModbusPollEvent(long AtMs)
{
    public long CycleStartedMs { get; init; } = AtMs;
    public long ConnectionGeneration { get; init; } = 1;
    internal sealed record Attempt(long AtMs, bool Retry) : ModbusPollEvent(AtMs);
    internal sealed record Block(long AtMs, ModbusReadBlock Source, IReadOnlyList<TagRuntimeValue> Values,
        IReadOnlyList<ModbusStatusIssue> Issues, bool HasGood, ModbusHeartbeatState? Heartbeat = null) : ModbusPollEvent(AtMs);
    internal sealed record Completed(long AtMs, bool HasGood, ModbusHeartbeatState? Heartbeat) : ModbusPollEvent(AtMs);
    internal sealed record Stale(long AtMs, string TagId, int TimeoutMs, ModbusHeartbeatState Heartbeat) : ModbusPollEvent(AtMs);
    internal sealed record Disconnected(long AtMs, string Code, string Message) : ModbusPollEvent(AtMs);
}

internal sealed class ModbusPoller(TimeProvider clock)
{
    private static readonly TimeSpan NetworkTimeout = TimeSpan.FromSeconds(2);

    public async Task RunAsync(ModbusPollingDevice device,
        Func<ModbusPollEvent, CancellationToken, Task<bool>> publish, CancellationToken ct)
    {
        ModbusTcpConnection? connection = null;
        var retrySeconds = 0;
        var pending = device.Heartbeat is null ? null : new List<ModbusPollEvent.Block>(device.Blocks.Count);
        var state = device.InitialHeartbeat;
        long generation = 0;
        long cycleStartedMs = 0;
        Task<bool> Publish(ModbusPollEvent update) => publish(update with
        {
            CycleStartedMs = cycleStartedMs,
            ConnectionGeneration = generation
        }, ct);
        try
        {
            while (!ct.IsCancellationRequested)
            {
                if (connection is null) generation++;
                cycleStartedMs = Now();
                if (!await Publish(new ModbusPollEvent.Attempt(cycleStartedMs, retrySeconds > 0))) return;
                var hasGood = false;
                pending?.Clear();
                ModbusPollEvent outcome;
                try
                {
                    connection ??= await WithDeadline(token => ModbusTcpConnection.OpenAsync(device, token), ct);
                    foreach (var block in device.Blocks)
                    {
                        var reply = await WithDeadline(token => connection.ReadAsync(block, device.UnitId, token), ct);
                        var result = Interpret(block, reply);
                        hasGood |= result.HasGood;
                        if (pending is not null) pending.Add(result);
                        else if (!await Publish(result)) return;
                    }

                    // A heartbeat in the last block governs even the first block of this cycle.
                    var cycleAtMs = Now();
                    if (device.Heartbeat is { } config) state = CheckHeartbeat(config, pending!);
                    if (device.Heartbeat is { } heartbeat && state is { LatchedStale: true })
                    {
                        outcome = new ModbusPollEvent.Stale(cycleAtMs, heartbeat.TagId, heartbeat.TimeoutMs, state);
                    }
                    else
                    {
                        if (pending is not null)
                        {
                            // A reload can acquire the session lock between the first released block and Completed.
                            pending[0] = pending[0] with { Heartbeat = state };
                            foreach (var result in pending)
                                if (!await Publish(result)) return;
                        }
                        outcome = new ModbusPollEvent.Completed(cycleAtMs, hasGood, state);
                    }
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    outcome = Lost("HMI_MODBUS_TIMEOUT", "连接设备或等待读取响应超时。");
                }
                catch (InvalidModbusReplyException)
                {
                    outcome = Lost("HMI_MODBUS_BAD_RESPONSE", "设备响应与当前读取请求不匹配。");
                }
                catch (Exception error) when (error is IOException or SocketException)
                {
                    outcome = Lost("HMI_MODBUS_DISCONNECTED", "设备连接未建立或已中断。");
                }

                retrySeconds = hasGood ? 0 : Math.Min(30, Math.Max(1, retrySeconds * 2));
                if (!await Publish(outcome)) return;
                await Task.Delay(retrySeconds == 0 ? device.Interval : TimeSpan.FromSeconds(retrySeconds), clock, ct);

                ModbusPollEvent.Disconnected Lost(string code, string message)
                {
                    ct.ThrowIfCancellationRequested();
                    connection?.Dispose();
                    connection = null;
                    if (state is not { LatchedStale: true }) state = null;
                    hasGood = false;
                    return new(Now(), code, message);
                }
            }
        }
        finally { connection?.Dispose(); }

        ModbusHeartbeatState? CheckHeartbeat(ModbusHeartbeat heartbeat, List<ModbusPollEvent.Block> blocks)
        {
            var sample = blocks.SelectMany(block => block.Values).Single(value => value.Id == heartbeat.TagId);
            return ModbusHeartbeatState.Check(heartbeat, state, sample, clock);
        }
    }

    private async Task<T> WithDeadline<T>(Func<CancellationToken, Task<T>> operation, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var timeout = new CancellationTokenSource(NetworkTimeout, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
        return await operation(linked.Token);
    }

    private ModbusPollEvent.Block Interpret(ModbusReadBlock block, ModbusTcpReply reply)
    {
        var at = Now();
        if (reply.ExceptionMessage is { } message)
        {
            var ids = block.TagIds.ToArray();
            return new(at, block, ids.Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", at)).ToArray(),
                ids.Select(id => new ModbusStatusIssue("HMI_MODBUS_EXCEPTION", message, id)).ToArray(), false);
        }

        var values = new List<TagRuntimeValue>();
        var issues = new List<ModbusStatusIssue>();
        foreach (var decoded in ModbusValueDecoder.Decode(block, reply.Data.Span))
        {
            values.Add(new(decoded.TagId, decoded.Value, decoded.Issue is null ? "good" : "bad", at));
            if (decoded.Issue is { } issue) issues.Add(new(issue.Code, issue.Message, decoded.TagId));
        }
        return new(at, block, values, issues, values.Count > issues.Count);
    }

    private long Now() => clock.GetUtcNow().ToUnixTimeMilliseconds();
}
