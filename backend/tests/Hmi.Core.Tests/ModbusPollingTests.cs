using System.Net;
using System.Threading.Channels;
using Hmi.Runtime.Modbus;
using static Hmi.Core.Tests.ModbusLoopbackPeer;

namespace Hmi.Core.Tests;

public sealed class ModbusPollingTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("localhost:15020,127.0.0.1:15021")]
    [InlineData("127.1:15020,127.0.0.01:15020,2130706433:15020")]
    [InlineData("127.0.0.1,127.0.0.1:+15020,127.0.0.1:15020/path,127.0.0.1:15020\0")]
    [InlineData("127.0.0.0/8:15020,*:15020,0.0.0.0:15020,[::ffff:127.0.0.1]:15020")]
    public void OnlyExactIpv4AndPortGrantAccess(string? targets)
    {
        var loopback = new IPEndPoint(IPAddress.Loopback, 15020);
        Assert.False(new ModbusTcpTargets(targets).Allows(loopback));
        Assert.True(new ModbusTcpTargets(targets + ", 127.0.0.1:15020").Allows(loopback));
        Assert.Null(ModbusTcpTargets.DeviceEndpoint("localhost", 15020));
        Assert.Null(ModbusTcpTargets.DeviceEndpoint("0.0.0.0", 15020));
    }

    [Theory]
    [InlineData(0, 0x7F)] // Transaction
    [InlineData(3, 1)]    // Protocol
    [InlineData(5, 2)]    // Length below minimum
    [InlineData(4, 1)]    // Length above the maximum for the request
    [InlineData(6, 3)]    // Unit
    [InlineData(7, 3)]    // Function
    [InlineData(8, 1)]    // Byte count
    [InlineData(8, 0)]    // Unassigned exception code
    public async Task RejectsMismatchedResponseFields(int index, byte replacement)
    {
        using var deadline = TestDeadline();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        using var connection = await ModbusTcpConnection.OpenAsync(device, deadline.Token);
        using var socket = await peer.AcceptAsync(deadline.Token);
        var stream = socket.GetStream();
        var read = connection.ReadAsync(Assert.Single(device.Blocks), device.UnitId, deadline.Token);
        var request = await ReceiveAsync(stream, deadline.Token);
        var reply = (index, replacement) == (8, 0) ? request.Exception(2) : request.Reply(0x05, 0xDC);
        reply[index] = replacement;
        await stream.WriteAsync(reply, deadline.Token);
        await Assert.ThrowsAsync<InvalidModbusReplyException>(() => read);
    }

    [Fact]
    public async Task PartialFrameClosedByPeerIsNeverReturnedAsData()
    {
        using var deadline = TestDeadline();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        using var connection = await ModbusTcpConnection.OpenAsync(device, deadline.Token);
        using var socket = await peer.AcceptAsync(deadline.Token);
        var stream = socket.GetStream();
        var read = connection.ReadAsync(Assert.Single(device.Blocks), device.UnitId, deadline.Token);
        var request = await ReceiveAsync(stream, deadline.Token);
        await stream.WriteAsync(request.Reply(0x05, 0xDC).AsMemory(0, 9), deadline.Token);
        socket.Client.Shutdown(System.Net.Sockets.SocketShutdown.Send);
        await Assert.ThrowsAsync<EndOfStreamException>(() => read);
    }

    [Fact]
    public async Task TimeoutAndRetryUseControllableClockAndSuccessfulReadResetsDelay()
    {
        using var deadline = TestDeadline();
        using var peer = new ModbusLoopbackPeer();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<ModbusPollEvent>();
        var device = Device(peer);
        var run = new ModbusPoller(clock).RunAsync(device, (update, _) => Task.FromResult(events.Writer.TryWrite(update)), stop.Token);
        try
        {
            foreach (var seconds in new[] { 1, 2, 4, 8, 16, 30, 30 })
            {
                using var socket = await peer.AcceptAsync(deadline.Token);
                await RequestStarted(socket.GetStream(), retry: seconds != 1);
                (await NextTimer(2)).Fire(); // No reply from the peer.
                Assert.Equal("HMI_MODBUS_TIMEOUT", (await Next<ModbusPollEvent.Disconnected>()).Code);
                (await NextTimer(seconds)).Fire();
            }

            using var recovered = await peer.AcceptAsync(deadline.Token);
            var stream = recovered.GetStream();
            var request = await RequestStarted(stream, retry: true);
            await NextTimer(2);
            await stream.WriteAsync(request.Reply(0x05, 0xDC), deadline.Token);
            var sample = Assert.Single((await Next<ModbusPollEvent.Block>()).Values);
            Assert.Equal("good", sample.Quality);
            Assert.Equal(1500, sample.Value.GetInt32());
            Assert.True((await Next<ModbusPollEvent.Completed>()).HasGood);

            (await NextTimer(device.Interval.TotalSeconds)).Fire();
            Assert.False((await Next<ModbusPollEvent.Attempt>()).Retry);
            await ReceiveAsync(stream, deadline.Token);
            (await NextTimer(2)).Fire();
            await Next<ModbusPollEvent.Disconnected>();
            await NextTimer(1);
        }
        finally
        {
            await stop.CancelAsync();
            try { await run.WaitAsync(deadline.Token); }
            catch (OperationCanceledException) when (stop.IsCancellationRequested && run.IsCanceled) { }
        }
        Assert.True(run.IsCanceled);

        async Task<Request> RequestStarted(System.Net.Sockets.NetworkStream stream, bool retry)
        {
            Assert.Equal(retry, (await Next<ModbusPollEvent.Attempt>()).Retry);
            await NextTimer(2); // Connect deadline.
            return await ReceiveAsync(stream, deadline.Token);
        }

        async Task<T> Next<T>() where T : ModbusPollEvent => Assert.IsType<T>(await events.Reader.ReadAsync(deadline.Token));

        async Task<ControlledTime.Timer> NextTimer(double seconds)
        {
            var timer = await clock.Timers.Reader.ReadAsync(deadline.Token);
            Assert.Equal(TimeSpan.FromSeconds(seconds), timer.Delay);
            return timer;
        }
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task FrozenFromFirstReadSuppressesWholeCyclesOnlyWithHeartbeat(bool watch, bool rewindUtc)
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var peer = new ModbusLoopbackPeer();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<ModbusPollEvent>();
        var device = Device(peer, watch ? new("pulse", 600) : null);
        var run = new ModbusPoller(clock).RunAsync(device, (update, _) => Task.FromResult(events.Writer.TryWrite(update)), stop.Token);
        try
        {
            using var socket = await peer.AcceptAsync(ct);
            var stream = socket.GetStream();
            await Timer(2); // Connect deadline.
            await Cycle(1); // Baseline at 0 ms.
            await Cycle(1);
            if (rewindUtc) clock.AdjustUtc(TimeSpan.FromSeconds(-60));
            await Cycle(1);
            await Cycle(1, stale: watch); // Exactly 600 ms.
            await Cycle(1, stale: watch);
            if (!watch) return;
            await Cycle(2); // Recovery at 1000 ms.
            await Cycle(2);
            await Cycle(2);
            await Cycle(null); // Device exception at the deadline. Publish the other block.
            await Cycle(2); // A new baseline even though the value is unchanged.

            await Next<ModbusPollEvent.Attempt>();
            await ReplySpeed();
            await ReceiveAsync(stream, ct);
            (await Timer(2)).Fire(); // Lose the second block after a successful first read.
            Assert.Equal("HMI_MODBUS_TIMEOUT", (await Next<ModbusPollEvent.Disconnected>()).Code);
            (await Timer(1)).Fire();
            using var reconnected = await peer.AcceptAsync(ct);
            stream = reconnected.GetStream();
            await Timer(2);
            await Cycle(2, retry: true);

            async Task ReplySpeed()
            {
                var first = await ReceiveAsync(stream, ct);
                await Timer(2);
                await stream.WriteAsync(first.Reply(0, 90), ct);
            }

            async Task Cycle(byte? pulse, bool stale = false, bool retry = false)
            {
                Assert.Equal(retry, (await Next<ModbusPollEvent.Attempt>()).Retry);
                await ReplySpeed();
                if (watch)
                {
                    var last = await ReceiveAsync(stream, ct);
                    await Timer(2);
                    Assert.False(events.Reader.TryPeek(out _));
                    await stream.WriteAsync(pulse is byte value ? last.Reply(0, value) : last.Exception(4), ct);
                }
                if (stale)
                {
                    var frozen = await Next<ModbusPollEvent.Stale>();
                    Assert.Equal(clock.GetUtcNow().ToUnixTimeMilliseconds(), frozen.AtMs);
                    Assert.Equal("pulse", frozen.TagId);
                    Assert.Equal(600, frozen.TimeoutMs);
                    Assert.True(frozen.Heartbeat.LatchedStale);
                    Assert.Equal(1, frozen.Heartbeat.BaselineValue.GetInt32());
                }
                else
                {
                    var first = await Next<ModbusPollEvent.Block>();
                    Assert.True(first.HasGood);
                    if (watch)
                    {
                        var heartbeat = await Next<ModbusPollEvent.Block>();
                        Assert.Equal(pulse.HasValue ? "good" : "bad", Assert.Single(heartbeat.Values).Quality);
                        if (!pulse.HasValue) Assert.Equal("HMI_MODBUS_EXCEPTION", Assert.Single(heartbeat.Issues).Code);
                    }
                    var completed = await Next<ModbusPollEvent.Completed>();
                    Assert.True(completed.HasGood);
                    Assert.Equal(completed.Heartbeat, first.Heartbeat);
                    if (!watch || pulse is null) Assert.Null(completed.Heartbeat);
                    else
                    {
                        Assert.False(completed.Heartbeat!.LatchedStale);
                        Assert.Equal((int)pulse, completed.Heartbeat.BaselineValue.GetInt32());
                    }
                }
                (await Timer(0.2)).Fire();
            }
        }
        finally
        {
            await stop.CancelAsync();
            try { await run.WaitAsync(ct); }
            catch (OperationCanceledException) when (run.IsCanceled) { }
        }

        async Task<T> Next<T>() where T : ModbusPollEvent => Assert.IsType<T>(await events.Reader.ReadAsync(ct));

        async Task<ControlledTime.Timer> Timer(double seconds)
        {
            var timer = await clock.Timers.Reader.ReadAsync(ct);
            Assert.Equal(TimeSpan.FromSeconds(seconds), timer.Delay);
            return timer;
        }
    }

    internal static CancellationTokenSource TestDeadline()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        source.CancelAfter(TimeSpan.FromSeconds(12));
        return source;
    }

    private static ModbusPollingDevice Device(ModbusLoopbackPeer peer, ModbusHeartbeat? heartbeat = null)
    {
        DeviceDefinition device = new("bench", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", peer.Endpoint.Port, Heartbeat: heartbeat));
        TagDefinition tag = new("speed", "Speed", "uint16", "ro", "bench", Address: new(Modbus: new("inputRegister", 32770)));
        var tags = new List<TagDefinition> { tag };
        if (heartbeat is not null)
            tags.Add(tag with { Id = heartbeat.TagId, Address = new(Modbus: new("inputRegister", 32773)) });
        var catalog = ProjectLoader.Parse<TagCatalog>(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(
            new TagCatalog(HmiJson.SchemaVersion, [device], tags), HmiJson.Options), "tags.json");
        var blocks = ModbusReadPlan.Build(catalog).Blocks;
        return new(device.Id, peer.Endpoint, (byte)device.Modbus!.UnitId, TimeSpan.FromMilliseconds(200),
            blocks, tags.Select(item => item.Id).ToArray(), heartbeat);
    }

    private sealed class ControlledTime : TimeProvider
    {
        private long _ticks;
        private long _utcOffset;
        public Channel<Timer> Timers { get; } = Channel.CreateUnbounded<Timer>();
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref _ticks);
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddTicks(GetTimestamp() + Interlocked.Read(ref _utcOffset));
        public void AdjustUtc(TimeSpan delta) => Interlocked.Add(ref _utcOffset, delta.Ticks);

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new Timer(dueTime, () =>
            {
                Interlocked.Add(ref _ticks, dueTime.Ticks);
                callback(state);
            });
            Timers.Writer.TryWrite(timer);
            return timer;
        }

        public sealed class Timer(TimeSpan delay, Action callback) : ITimer
        {
            private int _disposed;
            public TimeSpan Delay { get; } = delay;
            public void Fire()
            {
                if (Interlocked.Exchange(ref _disposed, 1) == 0) callback();
            }
            public bool Change(TimeSpan dueTime, TimeSpan period) => throw new NotSupportedException("Only one-shot timers are used.");
            public void Dispose() => Interlocked.Exchange(ref _disposed, 1);
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }
}
