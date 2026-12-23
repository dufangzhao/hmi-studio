using System.Globalization;
using System.Net;
using System.Text.RegularExpressions;

namespace Hmi.Core;

public readonly record struct S7Mapping(byte AreaCode, ushort DbNumber, int ByteOffset, int? Bit, int ByteLength)
{
    public string Area => AreaCode switch { 0x81 => "I", 0x82 => "Q", 0x83 => "M", _ => $"DB{DbNumber}" };
    public int BitOffset => ByteOffset * 8 + (Bit ?? 0);
    public int BitWidth => Bit.HasValue ? 1 : ByteLength * 8;
}

public static class S7AddressParser
{
    // Capture malformed numeric suffixes too, so an imported symbolic reservation can
    // be distinguished from a mistyped absolute address without another grammar.
    private static readonly Regex Absolute = new(
        @"\A%?(?:DB(?<db>[+-]?[0-9]+)\.DB(?<kind>[XBWDS])|(?<area>[IQM])(?<kind>[XBWD]?))(?<offset>[0-9.+-]*)\z",
        RegexOptions.NonBacktracking | RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    public static bool TryParse(S7Address address, string dataType, out S7Mapping mapping, out string error) =>
        TryParse(address, dataType, out mapping, out error, out _);

    // Reserved addresses on simulator and other protocols have no selected S7 raw type.
    internal static bool TryParseReservation(S7Address address, out S7Mapping mapping, out string error,
        out bool recognizable) => TryParse(address, null, out mapping, out error, out recognizable);

    private static bool TryParse(S7Address address, string? dataType, out S7Mapping mapping, out string error,
        out bool recognizable)
    {
        mapping = default;
        var spec = address.Spec.Trim();
        var match = Absolute.Match(spec);
        var kind = match.Groups["kind"].Value.ToUpperInvariant();
        var db = match.Groups["db"];
        recognizable = spec.Length == 0 || match.Success &&
            (db.Success || kind.Length > 0 || spec.Contains('.') || spec.StartsWith('%'));
        error = "请填写 S7 绝对地址，例如 DB1.DBX0.3、DB1.DBW2 或 MW10。";
        if (!match.Success) return false;

        var parts = match.Groups["offset"].Value.Split('.', 3);
        var block = 0;
        error = "S7 数据块编号须在 0 到 65535 之间，字节范围须在 0 到 2097151 之间。";
        if (db.Success && (!Number(db.Value, out block) || block > ushort.MaxValue) ||
            !Number(parts[0], out var start)) return false;
        int? bit = null;
        int? length = address.StringLength;
        if (kind is "X" or "")
        {
            error = "S7 位地址必须填写 0 到 7 的位号，例如 DB1.DBX0.3。";
            if (parts.Length != 2 || !Number(parts[1], out var index) || index > 7) return false;
            bit = index;
        }
        else if (kind == "S")
        {
            error = "S7 STRING 须指定 1 到 254 的最大字节数，地址后缀与 stringLength 须一致。";
            if (parts.Length == 2)
            {
                if (!Number(parts[1], out var suffix) || length.HasValue && length != suffix) return false;
                length = suffix;
            }
            if (parts.Length > 2 || length is not (>= 1 and <= 254)) return false;
        }
        else if (parts.Length != 1)
        {
            error = "S7 数值地址不应包含位号或长度后缀。";
            return false;
        }

        dataType ??= kind switch { "X" or "" => "bool", "S" => "string", "D" => "uint32", _ => "uint16" };
        // The catalog has no 8-bit integer type. A B address uses one signed or
        // unsigned byte on the wire and the corresponding 16-bit HMI integer.
        var bytes = (kind, dataType) switch
        {
            ("X" or "", "bool") => 1,
            ("B", "int16" or "uint16") => 1,
            ("W", "int16" or "uint16") => 2,
            ("D", "int32" or "uint32" or "float32") => 4,
            ("D" or "B", "float64") when db.Success => 8,
            ("S", "string") => length!.Value + 2,
            _ => 0
        };
        error = $"S7 地址与信号类型 {dataType} 不匹配，只有 STRING 可以设置 stringLength。";
        if (bytes == 0 || length.HasValue && kind != "S") return false;
        error = "S7 地址占用范围超过 24 位寻址上限。";
        if (start > (1 << 21) - bytes) return false;
        error = "比例必须为非零有限数，偏置必须为有限数。布尔和字符串信号只能使用默认比例和偏置。";
        if (!double.IsFinite(address.Scale) || address.Scale == 0 || !double.IsFinite(address.Bias) ||
            dataType is "bool" or "string" && (address.Scale != 1 || address.Bias != 0)) return false;

        byte area = match.Groups["area"].Value.ToUpperInvariant() switch
        {
            "I" => 0x81, "Q" => 0x82, "M" => 0x83, _ => 0x84
        };
        mapping = new(area, (ushort)block, start, bit, bytes);
        error = "";
        return true;

        static bool Number(string text, out int value) =>
            int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value);
    }

    internal static bool ValidDevice(S7Device settings) =>
        settings.Cpu.ToUpperInvariant() is "S7-1200" or "S7-1500" or "S7-300" or "S7-400" or "S7-200SMART"
            or "S71200" or "S71500" or "S7300" or "S7400" or "S7200SMART" &&
        settings.Rack is >= 0 and <= 7 && settings.Slot is >= 0 and <= 31 &&
        settings.Port is >= 1 and <= 65535 && settings.TimeoutMs is >= 200 and <= 30000 &&
        settings.Heartbeat is null or { TimeoutMs: >= 500 and <= 300000 } &&
        IPAddress.TryParse(settings.Host, out var ip) && ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork &&
        ip.ToString() == settings.Host && !ip.Equals(IPAddress.Any) && !ip.Equals(IPAddress.Broadcast);
}
