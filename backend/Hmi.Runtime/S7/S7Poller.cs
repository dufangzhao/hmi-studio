using System.Net.Sockets;
using Hmi.Core;
using Hmi.Runtime.Modbus;

namespace Hmi.Runtime.S7;

internal abstract record S7PollEvent(long AtMs)
{
    public long ConnectionGeneration { get; init; } = 1;
    public long CycleStartedMs { get; init; } = AtMs;
    internal sealed record Attempt(long AtMs, bool Retry) : S7PollEvent(AtMs);
    internal sealed record Completed(long AtMs, IReadOnlyList<TagRuntimeValue> Values,
        IReadOnlyList<S7StatusIssue> Issues, int BatchCount, ModbusHeartbeatState? Heartbeat) : S7PollEvent(AtMs)
    {
        public bool HasGood => Values.Any(v => v.Quality == "good");
    }
    internal sealed record Stale(long AtMs, ModbusHeartbeatState Heartbeat) : S7PollEvent(AtMs);
    internal sealed record Disconnected(long AtMs, string Code, string Message) : S7PollEvent(AtMs);
}

internal sealed class S7Poller(TimeProvider clock)
{
    public async Task RunAsync(S7PollingDevice device, Func<S7PollEvent, CancellationToken, Task<bool>> publish,
        CancellationToken ct)
    {
        S7Connection? connection = null;
        IReadOnlyList<S7ReadBlock> blocks = [];
        var heartbeat = device.InitialHeartbeat;
        var retrySeconds = 0;
        long generation = 0;
        try
        {
            while (!ct.IsCancellationRequested)
            {
                if (connection is null) generation++;
                var started = Now();
                Task<bool> Publish(S7PollEvent update) =>
                    publish(update with { ConnectionGeneration = generation, CycleStartedMs = started }, ct);
                if (!await Publish(new S7PollEvent.Attempt(started, retrySeconds > 0))) return;

                S7PollEvent outcome;
                try
                {
                    if (connection is null)
                    {
                        using var timeout = Deadline();
                        connection = await S7Connection.OpenAsync(device.Target, device.Settings, timeout.Token);
                        blocks = S7ReadPlan.Build(device.Points, connection.PduLength);
                    }

                    var samples = new List<TagRuntimeValue>(device.Points.Count);
                    var issues = new List<S7StatusIssue>();
                    for (var i = 0; i < blocks.Count; i++)
                    {
                        var first = blocks[i];
                        var last = i + first.FragmentCount - 1;
                        try
                        {
                            ReadOnlyMemory<byte> bytes;
                            if (last == i) bytes = await Read(first);
                            else
                            {
                                var buffer = new byte[first.Points[0].Mapping.ByteLength];
                                for (var part = i; part <= last; part++)
                                {
                                    var fragment = blocks[part];
                                    (await Read(fragment)).CopyTo(buffer.AsMemory(fragment.Range.ByteOffset - first.Range.ByteOffset));
                                }
                                bytes = buffer;
                            }
                            var at = Now();
                            foreach (var point in first.Points)
                            {
                                var offset = point.Mapping.ByteOffset - first.Range.ByteOffset;
                                try
                                {
                                    var value = S7ValueDecoder.Decode(point, bytes.Span.Slice(offset, point.Mapping.ByteLength));
                                    samples.Add(new(point.Tag.Id, value, "good", at));
                                }
                                catch (InvalidDataException error) { Bad(point, "HMI_S7_READ_VALUE", error.Message); }
                            }
                        }
                        catch (S7ItemException error)
                        {
                            foreach (var point in first.Points) Bad(point, "HMI_S7_ITEM_REFUSED", error.Message);
                        }
                        i = last;
                    }

                    // Publish the whole scan under one session lock. A heartbeat in the
                    // last reply also governs readings from the first reply.
                    if (device.Settings.Heartbeat is { } config)
                        heartbeat = ModbusHeartbeatState.Check(config, heartbeat,
                            samples.Single(s => s.Id == config.TagId), clock);
                    outcome = heartbeat is { LatchedStale: true }
                        ? new S7PollEvent.Stale(Now(), heartbeat)
                        : new S7PollEvent.Completed(Now(), samples, issues, blocks.Count, heartbeat);

                    async Task<ReadOnlyMemory<byte>> Read(S7ReadBlock block)
                    {
                        using var timeout = Deadline();
                        return await connection.ReadAsync(block.Range, timeout.Token);
                    }

                    void Bad(S7Point point, string code, string message)
                    {
                        samples.Add(new(point.Tag.Id, HmiJson.Null, "bad", Now()));
                        issues.Add(new(code, message, point.Tag.Id));
                    }
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    outcome = Lost("HMI_S7_TIMEOUT", "S7 连接或读取超时。");
                }
                catch (InvalidDataException)
                {
                    outcome = Lost("HMI_S7_BAD_RESPONSE", "S7 响应与请求不匹配。");
                }
                catch (Exception error) when (error is IOException or SocketException)
                {
                    outcome = Lost("HMI_S7_DISCONNECTED", "S7 设备连接失败或中断。");
                }

                if (!await Publish(outcome)) return;
                retrySeconds = outcome is S7PollEvent.Disconnected or S7PollEvent.Completed { HasGood: false }
                    ? Math.Clamp(retrySeconds * 2, 1, 30) : 0;
                await Task.Delay(retrySeconds == 0 ? device.Interval : TimeSpan.FromSeconds(retrySeconds), clock, ct);

                S7PollEvent.Disconnected Lost(string code, string message)
                {
                    ct.ThrowIfCancellationRequested();
                    connection?.Dispose();
                    connection = null;
                    if (heartbeat is not { LatchedStale: true }) heartbeat = null;
                    return new(Now(), code, message);
                }
            }
        }
        finally { connection?.Dispose(); }

        CancellationTokenSource Deadline()
        {
            var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(device.Settings.TimeoutMs);
            return deadline;
        }
    }

    private long Now() => clock.GetUtcNow().ToUnixTimeMilliseconds();
}
