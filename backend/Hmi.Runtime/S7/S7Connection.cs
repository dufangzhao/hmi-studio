using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using Hmi.Core;

namespace Hmi.Runtime.S7;

internal sealed class S7ItemException(byte code) : IOException($"S7 设备拒绝读取，返回码 0x{code:X2}。");

// One outstanding job per connection. All sizes below exclude the TPKT and COTP headers.
internal sealed class S7Connection : IDisposable
{
    private const int RequestedPdu = 960;
    private const int WriteOverhead = 28; // Job (10), WriteVar (14), item (4)
    private readonly TcpClient _client = new(AddressFamily.InterNetwork) { NoDelay = true };
    private ushort _reference;
    private S7Connection() { }

    public int PduLength { get; private set; } = RequestedPdu;
    public int MaxWriteBytes => PduLength - WriteOverhead;

    public static async Task<S7Connection> OpenAsync(IPEndPoint endpoint, S7Device device, CancellationToken ct)
    {
        if (!S7AddressParser.ValidDevice(device) || endpoint.Address.ToString() != device.Host || endpoint.Port != device.Port)
            throw new ArgumentException("S7 设备地址无效。");
        var connection = new S7Connection();
        try
        {
            await connection._client.ConnectAsync(endpoint, ct);
            await connection.HandshakeAsync(device, ct);
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private async Task HandshakeAsync(S7Device device, CancellationToken ct)
    {
        // All supported families (including 200 SMART) use the OP rack/slot TSAP.
        byte[] request = [
            3, 0, 0, 22, 17, 0xE0, 0, 0, 0, 1, 0,
            0xC1, 2, 1, 0, 0xC2, 2, 2, checked((byte)(device.Rack * 32 + device.Slot)), 0xC0, 1, 10
        ];
        await _client.GetStream().WriteAsync(request, ct);
        var cc = await ReceiveAsync(256, ct);
        if (cc.Length < 7 || cc[0] != cc.Length - 1 || cc[1] != 0xD0 || Word(cc, 2) != 1 || cc[6] != 0)
            throw Invalid();
        var tpduLimit = 1024;
        for (var i = 7; i < cc.Length;)
        {
            if (i + 2 > cc.Length || i + 2 + cc[i + 1] > cc.Length) throw Invalid();
            if (cc[i] == 0xC0)
            {
                if (cc[i + 1] != 1 || cc[i + 2] is < 7 or > 16) throw Invalid();
                tpduLimit = 1 << cc[i + 2];
            }
            i += 2 + cc[i + 1];
        }

        PduLength = Math.Min(RequestedPdu, tpduLimit - 3);
        var setup = Job(8, 0);
        setup[17] = 0xF0;
        Put(setup, 19, 1);
        Put(setup, 21, 1);
        Put(setup, 23, PduLength);
        var reply = await ExchangeAsync(setup, ct);
        if (reply.Length != 23 || reply[16] != 0 || Word(reply, 17) == 0 || Word(reply, 19) == 0)
            throw Invalid();
        var agreed = Word(reply, 21);
        if (agreed < WriteOverhead + 1 || agreed > PduLength) throw Invalid();
        PduLength = agreed;
    }

    public async Task<ReadOnlyMemory<byte>> ReadAsync(S7Mapping range, CancellationToken ct)
    {
        var bit = range.Bit.HasValue;
        if (range.ByteLength > PduLength - S7ReadPlan.ReadOverhead) throw Invalid();
        var reply = await ExchangeAsync(Variable(range, 0), ct);
        if (reply.Length < 21) throw Invalid();
        if (reply[17] != 0xFF)
        {
            if (reply.Length != 21 || Word(reply, 19) != 0 || !IsItemError(reply[17])) throw Invalid();
            throw new S7ItemException(reply[17]);
        }
        if (reply[18] != (bit ? 3 : 4) || Word(reply, 19) != range.BitWidth ||
            reply.Length != 21 + range.ByteLength || bit && reply[21] > 1) throw Invalid();
        return reply.AsMemory(21);
    }

    public async Task WriteAsync(S7Mapping range, byte[] data, CancellationToken ct)
    {
        if (range.AreaCode == 0x81 || data.Length != range.ByteLength || data.Length > MaxWriteBytes)
            throw new ArgumentException("S7 写入范围无效。");
        var request = Variable(range, data.Length + 4);
        request[32] = range.Bit.HasValue ? (byte)3 : (byte)4;
        Put(request, 33, range.BitWidth);
        data.CopyTo(request, 35);
        var reply = await ExchangeAsync(request, ct);
        if (reply.Length != 18) throw Invalid();
        if (IsItemError(reply[17]))
            throw new DeviceWriteRejectedException($"S7 设备拒绝写入，返回码 0x{reply[17]:X2}。");
        // An unknown return code is not proof the command was rejected.
        if (reply[17] != 0xFF) throw Invalid();
    }

    private byte[] Variable(S7Mapping range, int dataLength)
    {
        var request = Job(14, dataLength);
        request[17] = dataLength == 0 ? (byte)4 : (byte)5;
        request[18] = 1;
        request[19] = 0x12;
        request[20] = 10;
        request[21] = 0x10;
        request[22] = range.Bit.HasValue ? (byte)1 : (byte)2;
        Put(request, 23, range.ByteLength);
        Put(request, 25, range.DbNumber);
        request[27] = range.AreaCode;
        request[28] = (byte)(range.BitOffset >> 16);
        request[29] = (byte)(range.BitOffset >> 8);
        request[30] = (byte)range.BitOffset;
        return request;
    }

    private byte[] Job(int parameterLength, int dataLength)
    {
        var packet = new byte[17 + parameterLength + dataLength];
        packet[0] = 3;
        Put(packet, 2, packet.Length);
        packet[4] = 2;
        packet[5] = 0xF0;
        packet[6] = 0x80;
        packet[7] = 0x32;
        packet[8] = 1;
        _reference = _reference == ushort.MaxValue ? (ushort)1 : (ushort)(_reference + 1);
        Put(packet, 11, _reference);
        Put(packet, 13, parameterLength);
        Put(packet, 15, dataLength);
        return packet;
    }

    private async Task<byte[]> ExchangeAsync(byte[] packet, CancellationToken ct)
    {
        await _client.GetStream().WriteAsync(packet, ct);
        var reply = await ReceiveAsync(3 + PduLength, ct);
        // COTP DT with EOT, S7 Ack_Data, matching PDU reference, function and item count.
        var setup = packet[17] == 0xF0;
        if (reply.Length < 17 || reply[0] != 2 || reply[1] != 0xF0 || reply[2] != 0x80 ||
            reply[3] != 0x32 || reply[4] != 3 || Word(reply, 7) != _reference ||
            Word(reply, 9) != (setup ? 8 : 2) || 15 + Word(reply, 9) + Word(reply, 11) != reply.Length ||
            Word(reply, 13) != 0 || reply[15] != packet[17] || !setup && reply[16] != 1)
            throw Invalid();
        return reply;
    }

    private async Task<byte[]> ReceiveAsync(int limit, CancellationToken ct)
    {
        var stream = _client.GetStream();
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, ct);
        var size = Word(header, 2) - 4;
        if (header[0] != 3 || header[1] != 0 || size < 3 || size > limit) throw Invalid();
        var body = new byte[size];
        await stream.ReadExactlyAsync(body, ct);
        ct.ThrowIfCancellationRequested();
        return body;
    }

    private static bool IsItemError(byte code) => code is 0x01 or 0x03 or 0x05 or 0x06 or 0x07 or 0x0A;
    private static ushort Word(byte[] bytes, int offset) => BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(offset));
    private static void Put(byte[] bytes, int offset, int value) =>
        BinaryPrimitives.WriteUInt16BigEndian(bytes.AsSpan(offset), checked((ushort)value));
    private static InvalidDataException Invalid() => new("S7 响应格式或请求编号错误。");
    public void Dispose() => _client.Dispose();
}
