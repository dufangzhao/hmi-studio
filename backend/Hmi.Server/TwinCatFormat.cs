using System.Globalization;
using System.Xml.Linq;

namespace Hmi.Server;

internal static class TwinCatFormat
{
    public static readonly XNamespace PlcOpen = "http://www.plcopen.org/xml/tc6_0200";
    public static readonly XNamespace Xhtml = "http://www.w3.org/1999/xhtml";
    public const string GlobalVarsData = "http://www.3s-software.com/plcopenxml/globalvars";

    private static readonly (string Plc, string Hmi)[] Types =
    [
        ("BOOL", "bool"), ("INT", "int16"), ("UINT", "uint16"), ("DINT", "int32"),
        ("UDINT", "uint32"), ("REAL", "float32"), ("LREAL", "float64")
    ];

    private static readonly HashSet<string> Reserved = new(
        """
        ACTION ADD AND ANY ANY_BIT ANY_DATE ANY_DERIVED ANY_ELEMENTARY ANY_INT ANY_MAGNITUDE ANY_NUM ANY_REAL ANY_STRING
        ANY_SIGNED ANY_UNSIGNED ARRAY AS AT BOOL BYTE BY CAL CASE CLASS CONFIGURATION CONSTANT CONTINUE DATE DATE_AND_TIME
        DINT DIV DO DT DWORD ELSE ELSIF END_ACTION END_CASE END_CLASS END_CONFIGURATION END_FOR END_FUNCTION
        END_FUNCTION_BLOCK END_IF END_INTERFACE END_METHOD END_NAMESPACE END_PROGRAM END_PROPERTY END_REPEAT END_RESOURCE
        END_STEP END_STRUCT END_TRANSITION END_TYPE END_UNION END_VAR END_WHILE EXIT EXTENDS FALSE FINAL FOR F_EDGE
        FUNCTION FUNCTION_BLOCK GET IF IMPLEMENTS INITIAL_STEP INT INTERFACE INTERNAL JUMP LDATE LDATE_AND_TIME LDT LINT
        LREAL LTIME LTIME_OF_DAY LTOD LWORD METHOD MOD MUL NAMESPACE NEW NON_RETAIN NOT NULL OF ON OR
        OVERRIDE PERSISTENT POINTER PRIVATE PROGRAM PROPERTY PROTECTED PUBLIC READ_ONLY READ_WRITE REAL REFERENCE
        REPEAT RESOURCE RETAIN RETURN R_EDGE SINT SET STEP STRING STRUCT SUB SUPER TASK THEN THIS TIME TIME_OF_DAY TO TOD
        TRANSITION TRUE TYPE UDINT UINT ULINT UNION UNTIL USINT USING VAR VAR_ACCESS VAR_CONFIG VAR_EXTERNAL VAR_GLOBAL
        VAR_IN_OUT VAR_INPUT VAR_INST VAR_OUTPUT VAR_STAT VAR_TEMP WHILE WITH WORD WSTRING XOR
        """.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries), StringComparer.OrdinalIgnoreCase);

    public static string? PlcType(string hmiType) => Array.Find(Types, pair => pair.Hmi == hmiType).Plc;

    public static bool IsPlcType(string type) =>
        Array.Exists(Types, pair => pair.Plc.Equals(type, StringComparison.OrdinalIgnoreCase));

    public static bool IsNameChar(char value) => char.IsAsciiLetterOrDigit(value) || value == '_';

    public static bool IsIdentifier(string? value) =>
        !string.IsNullOrEmpty(value) && (char.IsAsciiLetter(value[0]) || value[0] == '_') && value.All(IsNameChar);

    public static bool IsExportName(string value) =>
        IsIdentifier(value) && !value.EndsWith('_') && !value.Contains("__", StringComparison.Ordinal) && !Reserved.Contains(value);

    public static bool IsReserved(string value) => Reserved.Contains(value);

    public static bool IsLiteral(string type, string value)
    {
        const NumberStyles integer = NumberStyles.AllowLeadingSign;
        const NumberStyles real = integer | NumberStyles.AllowDecimalPoint | NumberStyles.AllowExponent;
        var culture = CultureInfo.InvariantCulture;
        return type.ToUpperInvariant() switch
        {
            "BOOL" => value is "0" or "1" || value.Equals("TRUE", StringComparison.OrdinalIgnoreCase) ||
                value.Equals("FALSE", StringComparison.OrdinalIgnoreCase),
            "INT" => short.TryParse(value, integer, culture, out _),
            "UINT" => ushort.TryParse(value, integer, culture, out _),
            "DINT" => int.TryParse(value, integer, culture, out _),
            "UDINT" => uint.TryParse(value, integer, culture, out _),
            "REAL" => float.TryParse(value, real, culture, out var single) && float.IsFinite(single) &&
                (single != 0 || !HasNonzeroSignificand(value)),
            "LREAL" => double.TryParse(value, real, culture, out var wide) && double.IsFinite(wide) &&
                (wide != 0 || !HasNonzeroSignificand(value)),
            _ => false
        };
    }

    public static bool HasNonzeroSignificand(ReadOnlySpan<char> value)
    {
        var exponent = value.IndexOfAny('e', 'E');
        var significand = exponent < 0 ? value : value[..exponent];
        return significand.IndexOfAnyInRange('1', '9') >= 0;
    }
}
