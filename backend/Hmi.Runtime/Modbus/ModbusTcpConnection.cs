using System.Buffers.Binary;
using System.Net.Sockets;

namespace Hmi.Runtime.Modbus;

internal sealed class ModbusTcpConnection : IDisposable
{
    private readonly TcpClient _client = new(AddressFamily.InterNetwork) { NoDelay = true };
    private ushort _transaction;

    private ModbusTcpConnection() { }

    public static async Task<ModbusTcpConnection> OpenAsync(ModbusPollingDevice device, CancellationToken ct)
    {
        var connection = new ModbusTcpConnection();
        try
        {
            await connection._client.ConnectAsync(device.Target.Address, device.Target.Port, ct);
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
        if (block.FunctionCode is not (1 or 2 or 3 or 4)) throw new InvalidOperationException("Only reads are supported.");
        var transaction = unchecked(++_transaction);
        var request = new byte[12];
        BinaryPrimitives.WriteUInt16BigEndian(request, transaction);
        request[5] = 6; // Length after the first six header bytes, including the unit ID.
        request[6] = unit;
        request[7] = block.FunctionCode;
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(8), block.Start);
        BinaryPrimitives.WriteUInt16BigEndian(request.AsSpan(10), block.Quantity);

        var stream = _client.GetStream();
        await stream.WriteAsync(request, ct);
        var header = new byte[7];
        await stream.ReadExactlyAsync(header, ct);
        var length = BinaryPrimitives.ReadUInt16BigEndian(header.AsSpan(4));
        if (BinaryPrimitives.ReadUInt16BigEndian(header) != transaction || header[2] != 0 || header[3] != 0 ||
            header[6] != unit || length != 3 && length != block.DataByteCount + 3) throw new InvalidModbusReplyException();

        var pdu = new byte[length - 1];
        await stream.ReadExactlyAsync(pdu, ct);
        ct.ThrowIfCancellationRequested();
        if (pdu[0] == (block.FunctionCode | 0x80) && pdu.Length == 2 && DescribeException(pdu[1]) is { } message)
            return new(default, message);
        if (pdu[0] != block.FunctionCode || pdu.Length != block.DataByteCount + 2 || pdu[1] != block.DataByteCount)
            throw new InvalidModbusReplyException();
        return new(pdu.AsMemory(2));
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
