using System.Text.Json;
using System.Text.RegularExpressions;

namespace Hmi.Core;

internal sealed class WidgetRules
{
    private static readonly TimeSpan MatchTimeout = TimeSpan.FromMilliseconds(50);
    private readonly List<(Regex Pattern, TagSlot Slot)> _dynamic = [];

    public WidgetRules(WidgetManifest manifest)
    {
        Manifest = manifest;
        foreach (var (pattern, slot) in manifest.DynamicSlots ?? new Dictionary<string, TagSlot>())
            _dynamic.Add((new Regex(pattern, RegexOptions.CultureInvariant | RegexOptions.ECMAScript, MatchTimeout), slot));

        var conductionPorts = (manifest.Topology.Conduction?.Pairs ?? [])
            .SelectMany(pair => pair).ToHashSet(StringComparer.Ordinal);
        AmbiguousConductionPorts = manifest.Ports.Where(port => conductionPorts.Contains(port.Id))
            .GroupBy(port => port.Id, StringComparer.Ordinal)
            .Where(ports => ports.Count() > 1 && ports.Any(port => port.Electrical))
            .Select(ports => ports.Key).ToHashSet(StringComparer.Ordinal);
    }

    public WidgetManifest Manifest { get; }
    public IReadOnlySet<string> AmbiguousConductionPorts { get; }

    public TagSlot? FindSlot(string key)
    {
        if (Manifest.TagSlots.TryGetValue(key, out var slot)) return slot;
        TagSlot? match = null;
        foreach (var (pattern, candidate) in _dynamic)
        {
            if (!pattern.IsMatch(key)) continue;
            if (match is not null) return null;
            match = candidate;
        }
        return match;
    }

    public string Role(ScreenNode node)
    {
        if (node.WidgetId == "cable-terminal" && !IsMode(node, "terminalMode", "through")) return "terminal";
        if (node.WidgetId == "fuse" && IsMode(node, "monitoringMode", "passive") &&
            !node.TagBindings.ContainsKey("blown")) return "conductor";
        if (node.WidgetId == "vfd-converter")
        {
            if (IsMode(node, "isolationMode", "terminal")) return "terminal";
            if (IsMode(node, "isolationMode", "conditional")) return "switch";
        }
        if (node.WidgetId == "equipment-image" && Property(node, "topologyRole") is { ValueKind: JsonValueKind.String } role &&
            role.GetString() is "none" or "source" or "conductor" or "switch" or "terminal")
            return role.GetString()!;
        return Manifest.Topology.Role;
    }

    internal static bool IsMode(ScreenNode node, string name, string mode) =>
        node.Props.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.String && value.ValueEquals(mode);

    public JsonElement Property(ScreenNode node, string name) =>
        node.Props.TryGetValue(name, out var value) ? value : Manifest.PropsSchema.GetValueOrDefault(name)?.Default ?? default;

    public Dictionary<string, bool> Ports(ScreenNode node, IEnumerable<string> referenced,
        Action<string, string, string>? reportConnectionPointError = null)
    {
        if (node.Props.TryGetValue(ConnectionPoints.PropertyName, out var points))
        {
            if (ConnectionPoints.Supports(Manifest.Id))
                return ConnectionPoints.Read(points, reportConnectionPointError)
                    .ToDictionary(port => port.Id, port => port.Electrical, StringComparer.Ordinal);
            reportConnectionPointError?.Invoke("HMI001", "", "This widget does not support custom connection points.");
        }

        var ports = new Dictionary<string, bool>(StringComparer.Ordinal);
        if (Manifest.Id == "cable-terminal")
        {
            var through = IsMode(node, "terminalMode", "through");
            var endPort = IsMode(node, "terminalDirection", "up") ? "bottom" : "top";
            foreach (var port in Manifest.Ports)
                if (through || port.Id == endPort) ports.TryAdd(port.Id, port.Electrical);
            return ports;
        }
        var enabled = Property(node, "enabledPorts");
        var enabledIds = enabled.ValueKind == JsonValueKind.Array
            ? enabled.EnumerateArray().Where(value => value.ValueKind == JsonValueKind.String)
                .Select(value => value.GetString()).ToHashSet(StringComparer.Ordinal)
            : null;
        foreach (var port in Manifest.Ports)
            if (enabledIds is null || enabledIds.Contains(port.Id)) ports.TryAdd(port.Id, port.Electrical);
        if (!Manifest.DynamicPorts) return ports;

        var count = Property(node, "portCount");
        var offsets = Property(node, "portOffsets");
        var size = HmiJson.TryGetInteger(count, out var portCount) ? portCount : 0;
        if (offsets.ValueKind == JsonValueKind.Array) size = Math.Max(size, offsets.GetArrayLength());
        foreach (var port in referenced)
        {
            if (ConnectionPoints.IsNumberedPortId(port))
            {
                ports.TryAdd(port, true);
                var index = int.TryParse(port.AsSpan(1), out var number) ? number : 10_000;
                size = Math.Max(size, index);
            }
        }
        // Match the editor's allocation cap while retaining any explicit large port IDs.
        for (var i = 1; i <= Math.Min(size, 10_000); i++) ports.TryAdd($"p{i}", true);
        return ports;
    }
}
