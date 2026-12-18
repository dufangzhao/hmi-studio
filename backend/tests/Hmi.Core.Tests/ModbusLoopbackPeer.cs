using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;

namespace Hmi.Core.Tests;

internal sealed class ModbusLoopbackPeer : IDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);

    public ModbusLoopbackPeer() => _listener.Start();

    public IPEndPoint Endpoint => (IPEndPoint)_listener.LocalEndpoint;
    public string Target => Endpoint.ToString();
    public bool HasPendingConnection => _listener.Pending();

    public async Task<TcpClient> AcceptAsync(CancellationToken ct)
    {
        var socket = await _listener.AcceptTcpClientAsync(ct);
        socket.NoDelay = true;
        return socket;
    }

    public void Dispose() => _listener.Stop();

    public static async Task<Request> ReceiveAsync(NetworkStream stream, CancellationToken ct)
    {
        var request = new byte[12];
        await stream.ReadExactlyAsync(request, ct);
        Assert.Equal(new byte[] { 0, 0, 0, 6 }, request[2..6]);
        Assert.InRange(request[7], (byte)1, (byte)4);
        return new(BinaryPrimitives.ReadUInt16BigEndian(request), request[6], request[7],
            BinaryPrimitives.ReadUInt16BigEndian(request.AsSpan(8)), BinaryPrimitives.ReadUInt16BigEndian(request.AsSpan(10)));
    }

    // Keep ReceiveAsync read-only so the existing polling tests fail on any accidental write.
    public static async Task<(Request Request, byte[] Data)> ReceiveWriteAsync(NetworkStream stream, CancellationToken ct)
    {
        var bytes = new byte[12];
        await stream.ReadExactlyAsync(bytes, ct);
        Assert.Equal(new byte[] { 0, 0, 0 }, bytes[2..5]);
        var request = new Request(BinaryPrimitives.ReadUInt16BigEndian(bytes), bytes[6], bytes[7],
            BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(8)), BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(10)));
        if (request.Function is 5 or 6)
        {
            Assert.Equal(6, bytes[5]);
            return (request, bytes[10..12]);
        }
        Assert.Equal(16, request.Function);
        Assert.InRange(request.Quantity, (ushort)1, (ushort)2);
        Assert.Equal(7 + request.Quantity * 2, bytes[5]);
        var payload = new byte[1 + request.Quantity * 2];
        await stream.ReadExactlyAsync(payload, ct);
        Assert.Equal(payload.Length - 1, payload[0]);
        return (request, payload[1..]);
    }

    public sealed record Request(ushort Transaction, byte Unit, byte Function, ushort Offset, ushort Quantity)
    {
        public byte[] Reply(params byte[] data) => Frame(Function, [(byte)data.Length, .. data]);
        public byte[] WriteReply() => Frame(Function, [(byte)(Offset >> 8), (byte)Offset,
            (byte)(Quantity >> 8), (byte)Quantity]);
        public byte[] Exception(byte code) => Frame((byte)(Function | 0x80), [code]);

        private byte[] Frame(byte function, byte[] payload) =>
            [(byte)(Transaction >> 8), (byte)Transaction, 0, 0, 0, (byte)(2 + payload.Length), Unit, function, .. payload];
    }
}
