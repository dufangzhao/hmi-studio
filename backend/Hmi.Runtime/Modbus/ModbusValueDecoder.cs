using System.Buffers.Binary;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

public sealed record ModbusDecodedValue(string TagId, JsonElement Value, Diagnostic? Issue);

public static class ModbusValueDecoder
{
    /// <summary>
    /// Takes the response data bytes in wire order, after the caller has checked the transaction,
    /// station, function code and byte count. A malformed length invalidates the whole block.
    /// Other decode failures invalidate only the affected point. Invalid values contain JSON null.
    /// </summary>
    public static IReadOnlyList<ModbusDecodedValue> Decode(ModbusReadBlock block, ReadOnlySpan<byte> data)
    {
        var values = new ModbusDecodedValue[block.Mappings.Count];
        for (var index = 0; index < values.Length; index++)
        {
            var mapping = block.Mappings[index];
            values[index] = data.Length == block.DataByteCount
                ? DecodePoint(mapping, mapping.Address.Offset - block.Start, data, block.File)
                : Invalid(mapping, block.File, $"响应数据应为 {block.DataByteCount} 字节，实际收到 {data.Length} 字节。");
        }
        return Array.AsReadOnly(values);
    }

    private static ModbusDecodedValue DecodePoint(ModbusMapping mapping, int offset, ReadOnlySpan<byte> data, string file)
    {
        if (mapping.FunctionCode is 1 or 2)
        {
            var bit = (data[offset / 8] & (1 << (offset % 8))) != 0;
            return new(mapping.Tag.Id, JsonSerializer.SerializeToElement(bit), null);
        }

        var address = mapping.Address;
        if (mapping.IsRegisterBit)
        {
            var bitWire = data.Slice(offset * 2, 2);
            Span<byte> bitOrdered = stackalloc byte[2];
            Reorder(bitWire, bitOrdered, address.ByteOrder);
            var wordValue = BinaryPrimitives.ReadUInt16BigEndian(bitOrdered);
            var bitValue = ((wordValue >> address.BitOffset!.Value) & 1) != 0;
            return new(mapping.Tag.Id, JsonSerializer.SerializeToElement(bitValue), null);
        }

        var wire = data.Slice(offset * 2, mapping.Width * 2);
        Span<byte> ordered = stackalloc byte[4];
        Reorder(wire, ordered, address.ByteOrder);

        double raw = mapping.RawType switch
        {
            "int16" => BinaryPrimitives.ReadInt16BigEndian(ordered),
            "uint16" => BinaryPrimitives.ReadUInt16BigEndian(ordered),
            "int32" => BinaryPrimitives.ReadInt32BigEndian(ordered),
            "uint32" => BinaryPrimitives.ReadUInt32BigEndian(ordered),
            "float32" => BinaryPrimitives.ReadSingleBigEndian(ordered),
            _ => double.NaN
        };
        if (!double.IsFinite(raw)) return Invalid(mapping, file, "设备返回的原始数值不是有限数。");

        var converted = raw * address.Scale + address.Bias;
        var target = mapping.Tag.DataType;
        if (!double.IsFinite(converted) || target == "float32" && Math.Abs(converted) > float.MaxValue)
            return Invalid(mapping, file, $"换算结果超出 {target} 的有限数值范围。");

        var value = target == "float32"
            ? JsonSerializer.SerializeToElement((float)converted)
            : JsonSerializer.SerializeToElement(converted);
        return HmiJson.IsCompatible(target, value)
            ? new(mapping.Tag.Id, value, null)
            : Invalid(mapping, file, $"换算结果超出 {target} 的范围或包含小数。");
    }

    // These four permutations are their own inverses. Use the same mapping for writes.
    internal static void Reorder(ReadOnlySpan<byte> source, Span<byte> destination, string byteOrder)
    {
        var swapBytes = ModbusMapping.SwapsRegisterBytes(byteOrder) ? 1 : 0;
        var swapWords = source.Length == 4 && byteOrder is ("CDAB" or "DCBA") ? 2 : 0;
        for (var index = 0; index < source.Length; index++)
            destination[index] = source[index ^ swapBytes ^ swapWords];
    }

    private static ModbusDecodedValue Invalid(ModbusMapping mapping, string file, string message) =>
        new(mapping.Tag.Id, HmiJson.Null, new("HMI_MODBUS_READ_VALUE", "warn", file,
            $"/tags/{mapping.Index}/address/modbus", $"信号「{mapping.Tag.Id}」。{message}"));
}
