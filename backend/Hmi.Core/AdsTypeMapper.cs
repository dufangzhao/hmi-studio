using System.Globalization;
using System.Text.RegularExpressions;

namespace Hmi.Core;

public sealed record AdsTypeMapping(
    bool Supported,
    string NormalizedRawType,
    string? HmiType = null,
    int? ByteSize = null,
    bool IsBitString = false,
    int? StringLength = null,
    int? ExplicitStringLength = null,
    string? RejectReason = null)
{
    public bool IsString => Supported && HmiType == "string";
}

/// <summary>Lossless TwinCAT ADS rawType to HMI canonical dataType mapper shared by Core, Runtime and Server.</summary>
public static class AdsTypeMapper
{
    public const int DefaultStringLength = 80;
    public const int MaxStringLength = 65535;

    private static readonly Regex PositiveInteger = new(
        @"\A[1-9][0-9]*\z",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    public static AdsTypeMapping Map(string? rawType)
    {
        if (rawType is null || ProjectValidator.IsBlankTagId(rawType))
            return Reject("", "ADS 原始类型不能为空。");

        var normalized = ProjectValidator.TrimBlankText(rawType).ToUpperInvariant();

        switch (normalized)
        {
            case "BOOL":
            case "BIT":
                return Accept(normalized, "bool", byteSize: 1);
            case "SINT":
                return Accept(normalized, "int16", byteSize: 1);
            case "INT":
                return Accept(normalized, "int16", byteSize: 2);
            case "USINT":
                return Accept(normalized, "uint16", byteSize: 1);
            case "UINT":
                return Accept(normalized, "uint16", byteSize: 2);
            case "BYTE":
                return Accept(normalized, "uint16", byteSize: 1, isBitString: true);
            case "WORD":
                return Accept(normalized, "uint16", byteSize: 2, isBitString: true);
            case "DINT":
                return Accept(normalized, "int32", byteSize: 4);
            case "UDINT":
                return Accept(normalized, "uint32", byteSize: 4);
            case "DWORD":
                return Accept(normalized, "uint32", byteSize: 4, isBitString: true);
            case "REAL":
                return Accept(normalized, "float32", byteSize: 4);
            case "LREAL":
                return Accept(normalized, "float64", byteSize: 8);
            case "STRING":
                return Accept("STRING", "string", byteSize: DefaultStringLength + 1,
                    stringLength: DefaultStringLength, explicitStringLength: null);
            case "LINT":
            case "ULINT":
            case "LWORD":
                return Reject(normalized, $"不支持 64 位类型 {normalized}：超出 JS 53 位安全整数精度，禁止静默截断。");
            case "WSTRING":
                return Reject(normalized, "暂不支持宽字符串类型 WSTRING。");
            case "TIME":
            case "LTIME":
            case "DATE":
            case "DT":
            case "DATE_AND_TIME":
            case "TOD":
            case "TIME_OF_DAY":
            case "LDATE":
            case "LDT":
            case "LTOD":
                return Reject(normalized, $"暂不支持时间/日期类型 {normalized}。");
        }

        if (normalized.StartsWith("STRING(", StringComparison.Ordinal))
        {
            if (!normalized.EndsWith(')'))
                return Reject(normalized, $"不支持的 STRING 长度定义「{normalized}」，长度须为 1 到 {MaxStringLength} 的整数。");

            var inner = normalized[7..^1];
            if (inner == "0")
                return Reject(normalized, $"不支持 STRING(0)，STRING 长度须在 1 到 {MaxStringLength} 之间。");

            if (PositiveInteger.IsMatch(inner) &&
                int.TryParse(inner, NumberStyles.None, CultureInfo.InvariantCulture, out var length) &&
                length is >= 1 and <= MaxStringLength)
                return Accept($"STRING({length})", "string", byteSize: length + 1,
                    stringLength: length, explicitStringLength: length);

            return Reject(normalized, $"不支持的 STRING 长度定义「{normalized}」，长度须为 1 到 {MaxStringLength} 的整数。");
        }

        if (normalized.StartsWith("WSTRING(", StringComparison.Ordinal))
            return Reject(normalized, $"暂不支持宽字符串类型 {normalized}。");

        if (normalized == "ARRAY" ||
            normalized.StartsWith("ARRAY[", StringComparison.Ordinal) ||
            normalized.StartsWith("ARRAY ", StringComparison.Ordinal))
            return Reject(normalized, $"不支持未展开的数组类型「{normalized}」，请展开至标量叶子成员后再绑定。");

        if (normalized is "STRUCT" or "FB" or "FUNCTION_BLOCK" ||
            normalized.StartsWith("STRUCT ", StringComparison.Ordinal) ||
            normalized.StartsWith("FB ", StringComparison.Ordinal) ||
            normalized.StartsWith("FB_", StringComparison.Ordinal) ||
            normalized.StartsWith("ST_", StringComparison.Ordinal) ||
            normalized.StartsWith("FUNCTION_BLOCK ", StringComparison.Ordinal))
            return Reject(normalized, $"不支持未展开的结构体或功能块类型「{normalized}」，请展开至标量叶子成员后再绑定。");

        return Reject(normalized, $"不支持的 PLC 类型或未展开的复合类型「{normalized}」，请展开至标量叶子成员后再绑定。");
    }

    public static bool TryMap(string? rawType, out AdsTypeMapping mapping)
    {
        mapping = Map(rawType);
        return mapping.Supported;
    }

    private static AdsTypeMapping Accept(string normalizedRawType, string hmiType, int byteSize,
        bool isBitString = false, int? stringLength = null, int? explicitStringLength = null) =>
        new(true, normalizedRawType, hmiType, byteSize, isBitString, stringLength, explicitStringLength, null);

    private static AdsTypeMapping Reject(string normalizedRawType, string reason) =>
        new(false, normalizedRawType, RejectReason: reason);
}
