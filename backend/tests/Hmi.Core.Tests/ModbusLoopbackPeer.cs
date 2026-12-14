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

    public sealed record Request(ushort Transaction, byte Unit, byte Function, ushort Offset, ushort Quantity)
    {
        public byte[] Reply(params byte[] data) => Frame(Function, [(byte)data.Length, .. data]);
        public byte[] Exception(byte code) => Frame((byte)(Function | 0x80), [code]);

        private byte[] Frame(byte function, byte[] payload) =>
            [(byte)(Transaction >> 8), (byte)Transaction, 0, 0, 0, (byte)(2 + payload.Length), Unit, function, .. payload];
    }
}
