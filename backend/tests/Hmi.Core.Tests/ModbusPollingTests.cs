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

    internal static CancellationTokenSource TestDeadline()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        source.CancelAfter(TimeSpan.FromSeconds(12));
        return source;
    }

    private static ModbusPollingDevice Device(ModbusLoopbackPeer peer)
    {
        DeviceDefinition device = new("bench", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", peer.Endpoint.Port));
        TagDefinition tag = new("speed", "Speed", "uint16", "ro", "bench", Address: new(Modbus: new("inputRegister", 32770)));
        var catalog = ProjectLoader.Parse<TagCatalog>(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(
            new TagCatalog(HmiJson.SchemaVersion, [device], [tag]), HmiJson.Options), "tags.json");
        var blocks = ModbusReadPlan.Build(catalog).Blocks;
        return new(device.Id, peer.Endpoint, (byte)device.Modbus!.UnitId, TimeSpan.FromMilliseconds(200), blocks, [tag.Id]);
    }

    private sealed class ControlledTime : TimeProvider
    {
        private long _ticks;
        public Channel<Timer> Timers { get; } = Channel.CreateUnbounded<Timer>();
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddTicks(Interlocked.Read(ref _ticks));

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
