using System.Text.Json;

namespace Hmi.Core;

internal static class ConnectionPoints
{
    public const string PropertyName = "connectionPoints";

    public static bool Supports(string widgetId) => widgetId is "equipment-image" or "state-equipment";

    public static IReadOnlyList<WidgetPort> Read(JsonElement value, Action<string, string, string>? report)
    {
        if (value.ValueKind != JsonValueKind.Array)
            return Reject("HMI001", "", "Expected an array of connection points.");

        var ports = new List<WidgetPort>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var positions = new HashSet<(double X, double Y)>();
        foreach (var point in value.EnumerateArray())
        {
            var path = $"/{ports.Count}";
            if (point.ValueKind != JsonValueKind.Object || point.GetPropertyCount() != 3 ||
                !point.TryGetProperty("id", out var idValue) || !point.TryGetProperty("side", out var sideValue) ||
                !point.TryGetProperty("offset", out var offsetValue))
                return Reject("HMI001", path, "Expected a connection point with id, side and offset.");

            var id = ReadString(idValue);
            if (id is null || (!IsSide(id) && !IsNumberedPortId(id)))
                return Reject("HMI001", path + "/id", "Expected top, right, bottom, left or a numbered ID such as p1.");
            var side = ReadString(sideValue);
            if (!IsSide(side))
                return Reject("HMI001", path + "/side", "Expected top, right, bottom or left.");
            if (offsetValue.ValueKind != JsonValueKind.Number || !offsetValue.TryGetDouble(out var offset) ||
                !double.IsFinite(offset) || offset < 0 || offset > 1)
                return Reject("HMI001", path + "/offset", "Expected a finite number between 0 and 1.");

            var position = side switch
            {
                "top" => (offset, 0d),
                "right" => (1d, offset),
                "bottom" => (offset, 1d),
                _ => (0d, offset),
            };
            if (!ids.Add(id)) return Reject("HMI003", path + "/id", $"Duplicate connection point ID '{id}'.");
            if (!positions.Add(position))
                return Reject("HMI001", path + "/offset", "Another connection point already occupies this position.");
            ports.Add(new(id, side!, offset, true));
        }
        return ports;

        IReadOnlyList<WidgetPort> Reject(string code, string path, string message)
        {
            report?.Invoke(code, path, message);
            return [];
        }
    }

    public static bool IsNumberedPortId(string id) => id.Length >= 2 && id[0] == 'p' && id[1] is >= '1' and <= '9' &&
        !id.AsSpan(1).ContainsAnyExceptInRange('0', '9');

    private static string? ReadString(JsonElement value) => value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static bool IsSide(string? value) => value is "top" or "right" or "bottom" or "left";
}
