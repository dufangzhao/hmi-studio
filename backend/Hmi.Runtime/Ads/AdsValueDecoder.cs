using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Ads;

public sealed record AdsDecodedValue(
    bool Succeeded,
    JsonElement Value,
    string? ErrorCode = null,
    string? ErrorMessage = null);

/// <summary>
/// Strict fixed-length little-endian ADS wire decoder using <see cref="BinaryPrimitives"/>.
/// Rejects invalid byte lengths and non-finite floating-point values (NaN / Infinity)
/// rather than emitting invalid JSON values.
/// </summary>
public static class AdsValueDecoder
{
    private static readonly UTF8Encoding SafeUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: false);

    public static int GetReadByteLength(AdsTypeMapping mapping, int? stringLengthOverride = null)
    {
        if (!mapping.Supported)
            throw new ArgumentException($"Unsupported ADS rawType '{mapping.NormalizedRawType}'.", nameof(mapping));

        if (mapping.IsString)
        {
            if (stringLengthOverride is { } ov)
            {
                if (ov is < 1 or > AdsTypeMapper.MaxStringLength)
                    throw new ArgumentOutOfRangeException(nameof(stringLengthOverride), ov,
                        $"STRING length must be between 1 and {AdsTypeMapper.MaxStringLength}.");
                if (mapping.ExplicitStringLength is { } explicitLen && explicitLen != ov)
                    throw new ArgumentException(
                        $"STRING length override {ov} conflicts with explicit rawType '{mapping.NormalizedRawType}'.",
                        nameof(stringLengthOverride));
            }
            var maxChars = ResolveStringLength(mapping, stringLengthOverride);
            return maxChars + 1;
        }

        if (stringLengthOverride is not null)
            throw new ArgumentException(
                $"STRING length override is only valid for STRING types, not '{mapping.NormalizedRawType}'.",
                nameof(stringLengthOverride));

        return mapping.ByteSize!.Value;
    }

    public static AdsDecodedValue Decode(string rawType, ReadOnlySpan<byte> data, int? stringLengthOverride = null) =>
        Decode(AdsTypeMapper.Map(rawType), data, stringLengthOverride);

    public static AdsDecodedValue Decode(AdsTypeMapping mapping, ReadOnlySpan<byte> data, int? stringLengthOverride = null)
    {
        if (!mapping.Supported)
            return Fail("HMI_ADS_UNSUPPORTED_TYPE", mapping.RejectReason ?? $"不支持的 ADS 原始类型「{mapping.NormalizedRawType}」。");

        if (mapping.IsString)
            return DecodeString(mapping, data, stringLengthOverride);

        if (stringLengthOverride is not null)
            return Fail("HMI_ADS_INVALID_STRING_LENGTH",
                $"非 STRING 类型「{mapping.NormalizedRawType}」不支持 stringLength 参数。");

        var expectedBytes = mapping.ByteSize!.Value;
        if (data.Length != expectedBytes)
            return Fail("HMI_ADS_INVALID_LENGTH",
                $"ADS 类型 {mapping.NormalizedRawType} 应为 {expectedBytes} 字节，实际收到 {data.Length} 字节。");

        switch (mapping.NormalizedRawType)
        {
            case "BOOL":
            case "BIT":
                return Ok(JsonSerializer.SerializeToElement(data[0] != 0));
            case "SINT":
                return Ok(JsonSerializer.SerializeToElement((short)(sbyte)data[0]));
            case "INT":
                return Ok(JsonSerializer.SerializeToElement(BinaryPrimitives.ReadInt16LittleEndian(data)));
            case "USINT":
            case "BYTE":
                return Ok(JsonSerializer.SerializeToElement((ushort)data[0]));
            case "UINT":
            case "WORD":
                return Ok(JsonSerializer.SerializeToElement(BinaryPrimitives.ReadUInt16LittleEndian(data)));
            case "DINT":
                return Ok(JsonSerializer.SerializeToElement(BinaryPrimitives.ReadInt32LittleEndian(data)));
            case "UDINT":
            case "DWORD":
                return Ok(JsonSerializer.SerializeToElement(BinaryPrimitives.ReadUInt32LittleEndian(data)));
            case "REAL":
            {
                var value = BinaryPrimitives.ReadSingleLittleEndian(data);
                if (!float.IsFinite(value))
                    return Fail("HMI_ADS_NONFINITE_VALUE", "PLC 返回的 REAL 数值不是有限浮点数（NaN 或 Infinity）。");
                return Ok(JsonSerializer.SerializeToElement(value));
            }
            case "LREAL":
            {
                var value = BinaryPrimitives.ReadDoubleLittleEndian(data);
                if (!double.IsFinite(value))
                    return Fail("HMI_ADS_NONFINITE_VALUE", "PLC 返回的 LREAL 数值不是有限浮点数（NaN 或 Infinity）。");
                return Ok(JsonSerializer.SerializeToElement(value));
            }
            default:
                return Fail("HMI_ADS_UNSUPPORTED_TYPE", $"未实现解码的 ADS 原始类型「{mapping.NormalizedRawType}」。");
        }
    }

    private static AdsDecodedValue DecodeString(AdsTypeMapping mapping, ReadOnlySpan<byte> data, int? stringLengthOverride)
    {
        if (stringLengthOverride is { } ov)
        {
            if (ov is < 1 or > AdsTypeMapper.MaxStringLength)
                return Fail("HMI_ADS_INVALID_STRING_LENGTH", $"STRING 长度 {ov} 超出允许范围（1–{AdsTypeMapper.MaxStringLength}）。");
            if (mapping.ExplicitStringLength is { } explicitLen && explicitLen != ov)
                return Fail("HMI_ADS_INVALID_STRING_LENGTH",
                    $"STRING 长度覆盖值 {ov} 与原始类型 {mapping.NormalizedRawType} 不一致。");
        }

        var maxChars = ResolveStringLength(mapping, stringLengthOverride);
        var maxWireBytes = maxChars + 1;
        if (data.Length == 0 || data.Length > maxWireBytes)
            return Fail("HMI_ADS_INVALID_LENGTH",
                $"ADS 类型 {mapping.NormalizedRawType} 有效字节长度应为 1..{maxWireBytes} 字节，实际收到 {data.Length} 字节。");

        var nullIndex = data.IndexOf((byte)0);
        var payload = nullIndex >= 0 ? data[..nullIndex] : data;
        if (payload.Length > maxChars)
            payload = payload[..maxChars];

        var text = SafeUtf8.GetString(payload);
        return Ok(JsonSerializer.SerializeToElement(text));
    }

    private static int ResolveStringLength(AdsTypeMapping mapping, int? stringLengthOverride)
    {
        if (stringLengthOverride is { } ov and >= 1 and <= AdsTypeMapper.MaxStringLength)
            return ov;
        return mapping.StringLength ?? AdsTypeMapper.DefaultStringLength;
    }

    private static AdsDecodedValue Ok(JsonElement value) => new(true, value);

    private static AdsDecodedValue Fail(string code, string message) => new(false, HmiJson.Null, code, message);
}
