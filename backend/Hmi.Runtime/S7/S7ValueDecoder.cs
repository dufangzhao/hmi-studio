using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.S7;

internal static class S7ValueDecoder
{
    internal static readonly UTF8Encoding Utf8 = new(false, true);

    // A ReadVar BIT item is right-aligned. A coalesced BYTE read retains the bit's position.
    public static JsonElement Decode(S7Point point, ReadOnlySpan<byte> data, bool bitItem = false)
    {
        var mapping = point.Mapping;
        if (data.Length != mapping.ByteLength) throw new InvalidDataException("S7 数据长度错误。");
        if (mapping.Bit is int bit)
            return JsonSerializer.SerializeToElement((data[0] & (1 << (bitItem ? 0 : bit))) != 0);
        if (point.Tag.DataType == "string")
        {
            if (data[0] != data.Length - 2 || data[1] > data[0])
                throw new InvalidDataException("PLC 的 STRING 容量与配置不符或实际长度越界。");
            try { return JsonSerializer.SerializeToElement(Utf8.GetString(data.Slice(2, data[1]))); }
            catch (DecoderFallbackException error) { throw new InvalidDataException("STRING 不是有效的 UTF-8。", error); }
        }
        double raw = point.Tag.DataType switch
        {
            "int16" when data.Length == 1 => unchecked((sbyte)data[0]),
            "uint16" when data.Length == 1 => data[0],
            "int16" => BinaryPrimitives.ReadInt16BigEndian(data),
            "uint16" => BinaryPrimitives.ReadUInt16BigEndian(data),
            "int32" => BinaryPrimitives.ReadInt32BigEndian(data),
            "uint32" => BinaryPrimitives.ReadUInt32BigEndian(data),
            "float32" => BinaryPrimitives.ReadSingleBigEndian(data),
            "float64" => BinaryPrimitives.ReadDoubleBigEndian(data),
            _ => throw new InvalidDataException("未知的 S7 类型。")
        };
        var converted = raw * point.Address.Scale + point.Address.Bias;
        if (!double.IsFinite(converted) || point.Tag.DataType == "float32" && !float.IsFinite((float)converted))
            throw new InvalidDataException("S7 换算结果超出范围。");
        var result = point.Tag.DataType == "float32"
            ? JsonSerializer.SerializeToElement((float)converted) : JsonSerializer.SerializeToElement(converted);
        return HmiJson.IsCompatible(point.Tag.DataType, result) ? result :
            throw new InvalidDataException("S7 换算结果与信号类型不符。");
    }
}
