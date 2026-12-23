using System.Buffers.Binary;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.S7;

internal sealed record S7WriteRequest(S7Point Point, byte[] Data, JsonElement Expected);

internal static class S7WriteEncoder
{
    public static S7WriteRequest Encode(S7Point point, JsonElement value)
    {
        var type = point.Tag.DataType;
        if (!HmiJson.IsCompatible(type, value)) throw new ArgumentException("S7 写入类型不匹配。");
        var bytes = new byte[point.Mapping.ByteLength];
        if (type == "bool") bytes[0] = value.GetBoolean() ? (byte)1 : (byte)0;
        else if (type == "string")
        {
            var text = value.GetString()!;
            if (S7ValueDecoder.Utf8.GetByteCount(text) > bytes.Length - 2)
                throw new ArgumentException("写入字符串超过 S7 STRING 容量。");
            bytes[0] = (byte)(bytes.Length - 2);
            bytes[1] = (byte)S7ValueDecoder.Utf8.GetBytes(text, bytes.AsSpan(2));
        }
        else
        {
            var requested = value.GetDouble();
            var raw = (requested - point.Address.Bias) / point.Address.Scale;
            if (!double.IsFinite(raw) || requested == 0 && !JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(0)) ||
                raw == 0 && requested != point.Address.Bias) throw new OverflowException();
            var integer = Math.Round(raw, MidpointRounding.AwayFromZero);
            checked
            {
                switch (type)
                {
                    case "int16" when bytes.Length == 1: bytes[0] = unchecked((byte)checked((sbyte)integer)); break;
                    case "uint16" when bytes.Length == 1: bytes[0] = (byte)integer; break;
                    case "int16": BinaryPrimitives.WriteInt16BigEndian(bytes, (short)integer); break;
                    case "uint16": BinaryPrimitives.WriteUInt16BigEndian(bytes, (ushort)integer); break;
                    case "int32": BinaryPrimitives.WriteInt32BigEndian(bytes, (int)integer); break;
                    case "uint32": BinaryPrimitives.WriteUInt32BigEndian(bytes, (uint)integer); break;
                    case "float32":
                        if (!float.IsFinite((float)raw) || raw != 0 && (float)raw == 0) throw new OverflowException();
                        BinaryPrimitives.WriteSingleBigEndian(bytes, (float)raw);
                        break;
                    case "float64": BinaryPrimitives.WriteDoubleBigEndian(bytes, raw); break;
                    default: throw new ArgumentException("未知的 S7 类型。");
                }
            }
        }

        JsonElement expected;
        try { expected = S7ValueDecoder.Decode(point, bytes, bitItem: true); }
        catch (InvalidDataException error) { throw new ArgumentException(error.Message, error); }
        if (type is "float32" or "float64")
        {
            var tolerance = type == "float32" ? 1e-6 : 1e-12;
            if (Math.Abs(expected.GetDouble() - value.GetDouble()) > Math.Abs(value.GetDouble()) * tolerance)
                throw new ArgumentException("换算后精度损失过大。");
        }
        else if (!JsonElement.DeepEquals(value, expected)) throw new ArgumentException("无法精确还原写入值。");
        return new(point, bytes, expected);
    }
}
