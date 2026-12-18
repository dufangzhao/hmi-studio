using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Ads.Control;

internal static class AdsValueEncoder
{
    private static readonly UTF8Encoding Utf8 = new(false, true);

    internal static byte[] Encode(AdsTypeMapping type, JsonElement value, int? stringLength = null)
    {
        if (!type.Supported || !HmiJson.IsCompatible(type.HmiType!, value))
            throw new ArgumentException("ADS 类型或数值无效。");
        var data = new byte[AdsValueDecoder.GetReadByteLength(type, stringLength)];
        HmiJson.TryGetInteger(value, out var integer); // IsCompatible has already checked integer tokens.
        switch (type.NormalizedRawType)
        {
            case "BOOL":
            case "BIT":
                data[0] = value.GetBoolean() ? (byte)1 : (byte)0;
                break;
            case "SINT":
                data[0] = unchecked((byte)checked((sbyte)integer));
                break;
            case "USINT":
            case "BYTE":
                data[0] = checked((byte)integer);
                break;
            case "INT":
                BinaryPrimitives.WriteInt16LittleEndian(data, checked((short)integer));
                break;
            case "UINT":
            case "WORD":
                BinaryPrimitives.WriteUInt16LittleEndian(data, checked((ushort)integer));
                break;
            case "DINT":
                BinaryPrimitives.WriteInt32LittleEndian(data, checked((int)integer));
                break;
            case "UDINT":
            case "DWORD":
                BinaryPrimitives.WriteUInt32LittleEndian(data, checked((uint)integer));
                break;
            case "REAL":
                if (value.GetSingle() == 0 && !JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(0)))
                    throw new OverflowException();
                BinaryPrimitives.WriteSingleLittleEndian(data, value.GetSingle());
                break;
            case "LREAL":
                if (value.GetDouble() == 0 && !JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(0)))
                    throw new OverflowException();
                BinaryPrimitives.WriteDoubleLittleEndian(data, value.GetDouble());
                break;
            case var _ when type.IsString:
                var text = value.GetString()!;
                if (text.Contains('\0') || Utf8.GetByteCount(text) >= data.Length)
                    throw new ArgumentException("STRING 含空字符或超出 PLC 变量的字节容量。");
                Utf8.GetBytes(text, data); // New array is zero-filled including the required terminator.
                break;
            default:
                throw new ArgumentException("不支持该 ADS 类型。");
        }
        return data;
    }

    internal static JsonElement DecodeReadback(AdsTypeMapping type, ReadOnlySpan<byte> data, int? stringLength)
    {
        if (data.Length != AdsValueDecoder.GetReadByteLength(type, stringLength))
            throw new InvalidDataException("ADS 回读长度不符。");
        if (type.IsString)
        {
            var end = data.IndexOf((byte)0);
            if (end < 0) throw new InvalidDataException("ADS 字符串回读缺少结束符。");
            Utf8.GetCharCount(data[..end]); // Reject malformed UTF-8 before the display decoder replaces it.
        }
        var decoded = AdsValueDecoder.Decode(type, data, stringLength);
        return decoded.Succeeded ? decoded.Value : throw new InvalidDataException(decoded.ErrorMessage);
    }
}
