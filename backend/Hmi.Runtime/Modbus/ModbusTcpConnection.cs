using System.Buffers.Binary;
using System.Net.Sockets;

namespace Hmi.Runtime.Modbus;

internal sealed class ModbusTcpConnection : IDisposable
{
    private readonly TcpClient _client = new(AddressFamily.InterNetwork) { NoDelay = true };
    private ushort _transaction;

    private ModbusTcpConnection() { }

    public static Task<ModbusTcpConnection> OpenAsync(ModbusPollingDevice device, CancellationToken ct) =>
        OpenAsync(device.Target, ct);

    internal static async Task<ModbusTcpConnection> OpenAsync(System.Net.IPEndPoint target, CancellationToken ct)
    {
        var connection = new ModbusTcpConnection();
        try
        {
            await connection._client.ConnectAsync(target.Address, target.Port, ct);
            ct.ThrowIfCancellationRequested();
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public async Task<ModbusTcpReply> ReadAsync(ModbusReadBlock block, byte unit, CancellationToken ct)
    {
        if (block.FunctionCode is not (1 or 2 or 3 or 4)) throw new InvalidOperationException("Invalid read function.");
        var request = Request(unit, block.FunctionCode, block.Start);
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(10), block.Quantity);
        var pdu = await ExchangeAsync(request, block.DataByteCount + 3, ct);
        if (pdu[0] == (block.FunctionCode | 0x80) && pdu.Length == 2 && DescribeException(pdu[1]) is { } message)
            return new(default, message);
        if (pdu[0] != block.FunctionCode || pdu.Length != block.DataByteCount + 2 || pdu[1] != block.DataByteCount)
            throw new InvalidModbusReplyException();
        return new(pdu.AsMemory(2));
    }

    internal async Task WriteAsync(ModbusWriteRequest write, byte unit, CancellationToken ct)
    {
        var multiple = write.Function == 16;
        var request = Request(unit, write.Function, write.Readback.Start, multiple ? 1 + write.Data.Length : 0);
        if (multiple)
        {
            BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(10), write.Readback.Quantity);
            request[12] = (byte)write.Data.Length;
        }
        write.Data.CopyTo(request, multiple ? 13 : 10);

        var pdu = await ExchangeAsync(request, 6, ct);
        if (pdu.Length == 2 && pdu[0] == (write.Function | 0x80) && pdu[1] is 1 or 2 or 3 or 6)
            throw new DeviceWriteRejectedException($"Modbus 设备拒绝写入（{pdu[1]:X2}）。");
        // FC05/06 echo the address and value. FC16 echoes the start and quantity.
        // A malformed reply or a gateway timeout cannot disprove delivery.
        if (!pdu.AsSpan().SequenceEqual(request.AsSpan(7, 5))) throw new InvalidModbusReplyException();
    }

    private byte[] Request(byte unit, byte function, ushort start, int extra = 0)
    {
        var request = new byte[12 + extra];
        BinaryPrimitives.WriteUInt16BigEndian(request, unchecked(++_transaction));
        request[5] = (byte)(6 + extra);
        request[6] = unit;
        request[7] = function;
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(8), start);
        return request;
    }

    private async Task<byte[]> ExchangeAsync(byte[] request, int expectedLength, CancellationToken ct)
    {
        var stream = _client.GetStream();
        await stream.WriteAsync(request, ct);
        var header = new byte[7];
        await stream.ReadExactlyAsync(header, ct);
        var length = BinaryPrimitives.ReadUInt16BigEndian(header.AsSpan(4));
        if (!header.AsSpan(0, 4).SequenceEqual(request.AsSpan(0, 4)) ||
            header[6] != request[6] || length != 3 && length != expectedLength) throw new InvalidModbusReplyException();

        var pdu = new byte[length - 1];
        await stream.ReadExactlyAsync(pdu, ct);
        ct.ThrowIfCancellationRequested();
        return pdu;
    }

    public void Dispose() => _client.Dispose();

    private static string? DescribeException(byte code) => code switch
    {
        0x01 => "设备不支持本次读取功能（01）。",
        0x02 => "设备报告本次读取的地址无效（02）。",
        0x03 => "设备报告读取参数无效（03）。",
        0x04 => "设备处理读取请求时故障（04）。",
        0x05 => "设备已接受请求，但未返回读数（05）。",
        0x06 => "设备繁忙，暂未返回读数（06）。",
        0x08 => "设备报告存储校验错误（08）。",
        0x0A => "设备的网关路径不可用（0A）。",
        0x0B => "设备的网关未收到目标响应（0B）。",
        _ => null
    };
}

internal sealed record ModbusTcpReply(ReadOnlyMemory<byte> Data, string? ExceptionMessage = null);
internal sealed class InvalidModbusReplyException : IOException { }
