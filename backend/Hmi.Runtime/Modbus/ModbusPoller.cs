using System.Net.Sockets;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal abstract record ModbusPollEvent(long AtMs)
{
    internal sealed record Attempt(long AtMs, bool Retry) : ModbusPollEvent(AtMs);
    internal sealed record Block(long AtMs, ModbusReadBlock Source, IReadOnlyList<TagRuntimeValue> Values,
        IReadOnlyList<ModbusStatusIssue> Issues, bool HasGood) : ModbusPollEvent(AtMs);
    internal sealed record Completed(long AtMs, bool HasGood) : ModbusPollEvent(AtMs);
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
        try
        {
            while (await publish(new ModbusPollEvent.Attempt(Now(), retrySeconds > 0), ct))
            {
                var hasGood = false;
                ModbusPollEvent outcome;
                try
                {
                    connection ??= await WithDeadline(token => ModbusTcpConnection.OpenAsync(device, token), ct);
                    foreach (var block in device.Blocks)
                    {
                        var reply = await WithDeadline(token => connection.ReadAsync(block, device.UnitId, token), ct);
                        var result = Interpret(block, reply);
                        hasGood |= result.HasGood;
                        if (!await publish(result, ct)) return;
                    }
                    outcome = new ModbusPollEvent.Completed(Now(), hasGood);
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
                if (!await publish(outcome, ct)) return;
                await Task.Delay(retrySeconds == 0 ? device.Interval : TimeSpan.FromSeconds(retrySeconds), clock, ct);

                ModbusPollEvent.Disconnected Lost(string code, string message)
                {
                    ct.ThrowIfCancellationRequested();
                    connection?.Dispose();
                    connection = null;
                    hasGood = false;
                    return new(Now(), code, message);
                }
            }
        }
        finally { connection?.Dispose(); }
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
