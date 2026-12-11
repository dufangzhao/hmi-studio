using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Hmi.Core;

public sealed record Diagnostic(string Code, string Severity, string File, string Path, string Message,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Line = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Column = null)
{
    public static Diagnostic Error(string code, string file, string path, string message) =>
        new(code, "error", file, path, message);
}

public sealed record DiagnosticsReport(IReadOnlyList<Diagnostic> Diagnostics)
{
    public int ErrorCount => Diagnostics.Count(diagnostic => diagnostic.Severity == "error");
    public int WarningCount => Diagnostics.Count - ErrorCount;
    public bool Valid => ErrorCount == 0;
}

public static class ProjectValidator
{
    public static DiagnosticsReport Validate(ProjectSnapshot project)
    {
        var results = new List<Diagnostic>();
        var definition = project.Project.Data;
        var widgets = project.Widgets.Data;
        CheckDuplicates(results, definition.Screens, item => item.Id, project.Project.File, "/screens");
        CheckDuplicates(results, widgets.Widgets, item => item.Id, project.Widgets.File, "/widgets");

        for (var index = 0; index < widgets.Widgets.Count; index++)
        {
            var widget = widgets.Widgets[index];
            CheckDuplicates(results, widget.Ports, port => port.Id, project.Widgets.File, $"/widgets/{index}/ports");
            if (widget.DynamicPorts || widget.Topology.Conduction?.Pairs is not { } pairs) continue;
            var electricalPorts = widget.Ports.GroupBy(port => port.Id, StringComparer.Ordinal)
                .Where(ports => ports.Count() == 1 && ports.First().Electrical)
                .Select(ports => ports.Key).ToHashSet(StringComparer.Ordinal);
            foreach (var id in pairs.SelectMany(pair => pair).Distinct(StringComparer.Ordinal))
                if (!electricalPorts.Contains(id))
                    Add("HMI001", project.Widgets.File, $"/widgets/{index}/topology/conduction/pairs",
                        $"Conduction port '{id}' must identify a unique electrical port on widget '{widget.Id}'.");
        }

        if (!definition.Screens.Any(item => item.Id == definition.DefaultScreen))
            Add("HMI001", project.Project.File, "/defaultScreen", "Default screen is missing from the project index.");

        results.AddRange(ValidateTags(project, project.Tags));
        foreach (var screen in project.Screens.Values)
            results.AddRange(ValidateScreen(project, screen));
        return new(results);

        void Add(string code, string file, string path, string message) =>
            results.Add(Diagnostic.Error(code, file, path, message));
    }

    public static IReadOnlyList<Diagnostic> ValidateTags(ProjectSnapshot project, ProjectFile<TagCatalog> candidate)
    {
        var results = new List<Diagnostic>();
        var catalog = candidate.Data;
        var file = candidate.File;
        if (catalog.SchemaVersion != HmiJson.SchemaVersion)
            Add("HMI002", "/schemaVersion", $"Expected schemaVersion '{HmiJson.SchemaVersion}'.");
        CheckDuplicates(results, catalog.Devices, item => item.Id, file, "/devices");
        CheckDuplicates(results, catalog.Tags, item => item.Id, file, "/tags");
        var devices = catalog.Devices.Select(device => device.Id).ToHashSet(StringComparer.Ordinal);
        var addresses = new Dictionary<(string Device, string Protocol, string Area, string Offset), string>();
        for (var index = 0; index < catalog.Tags.Count; index++)
        {
            var tag = catalog.Tags[index];
            var path = $"/tags/{index}";
            if (!devices.Contains(tag.DeviceId))
                Add("HMI001", path + "/deviceId", $"Unknown device '{tag.DeviceId}'.");
            if (tag.InitialValue.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined) &&
                !HmiJson.IsCompatible(tag.DataType, tag.InitialValue))
                Add("HMI001", path + "/initialValue", $"Initial value is outside the range of {tag.DataType}.");
            if (tag.Alarm is { } alarm)
            {
                var limits = new[] { alarm.Ll, alarm.L, alarm.H, alarm.Hh }.OfType<double>().ToArray();
                if (InvalidNonnegative(alarm.Deadband) || InvalidNonnegative(alarm.DelaySec) ||
                    limits.Any(limit => !double.IsFinite(limit)) ||
                    limits.Zip(limits.Skip(1)).Any(pair => pair.First >= pair.Second))
                    Add("HMI010", path + "/alarm", "Alarm limits must be finite and increase from LL to HH. Deadband and delay must be finite and nonnegative.");
            }
            if (tag.History is { } history && (InvalidNonnegative(history.Deadband) ||
                history.Mode == "interval" && (history.IntervalSec is not double interval || !double.IsFinite(interval) || interval <= 0)))
                Add("HMI001", path + "/history", "History deadband and interval must be finite and valid for the sampling mode.");
            if (tag.Address?.Modbus is { } modbus)
            {
                if (modbus.Scale == 0 || !double.IsFinite(modbus.Scale) || !double.IsFinite(modbus.Bias) ||
                    modbus.ByteOrder is not ("ABCD" or "BADC" or "CDAB" or "DCBA") ||
                    modbus.WriteFunc is not (null or "fc05" or "fc06" or "fc16") ||
                    modbus.WriteFunc == "fc05" && modbus.Area != "coil" ||
                    modbus.WriteFunc is "fc06" or "fc16" && modbus.Area != "holdingRegister")
                    Add("HMI011", path + "/address/modbus",
                        "Modbus scale, byte order or write function is incompatible with the address.");
                CheckAddress("modbus", modbus.Area, modbus.Offset.ToString(System.Globalization.CultureInfo.InvariantCulture));
            }
            if (tag.Address?.S7 is { } s7) CheckAddress("s7", "", s7.Spec.Trim().ToUpperInvariant());

            void CheckAddress(string protocol, string area, string offset)
            {
                var key = (tag.DeviceId, protocol, area, offset);
                if (!addresses.TryAdd(key, tag.Id) && addresses[key] != tag.Id)
                    results.Add(new("HMI013", "warn", file, path + "/address/" + protocol,
                        $"Hardware address already used by '{addresses[key]}'."));
            }
        }

        var ids = catalog.Tags.Select(tag => tag.Id).ToHashSet(StringComparer.Ordinal);
        foreach (var id in project.Tags.Data.Tags.Select(tag => tag.Id).Distinct(StringComparer.Ordinal))
        {
            if (ids.Contains(id)) continue;
            foreach (var reference in TagRefFinder.Find(project, id).NodeRefs)
                Add("HMI006", "/tags", $"Tag '{id}' is still used by {reference.ScreenId}/{reference.NodeId}/{reference.SlotKey}.");
        }
        return results;

        void Add(string code, string path, string message) => results.Add(Diagnostic.Error(code, file, path, message));
        static bool InvalidNonnegative(double? value) => value is { } number && (!double.IsFinite(number) || number < 0);
    }

    private static void CheckDuplicates<T>(List<Diagnostic> results, IReadOnlyList<T> list, Func<T, string> id,
        string file, string path)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var index = 0; index < list.Count; index++)
            if (!seen.Add(id(list[index])))
                results.Add(Diagnostic.Error("HMI003", file, $"{path}/{index}/id", $"Duplicate ID '{id(list[index])}'."));
    }

    public static IReadOnlyList<Diagnostic> ValidateScreen(ProjectSnapshot project, ProjectFile<ScreenDefinition> document)
    {
        var results = new List<Diagnostic>();
        var screen = document.Data;
        var nodes = new Dictionary<string, Dictionary<string, bool>?>(StringComparer.Ordinal);
        var edges = new HashSet<string>(StringComparer.Ordinal);
        var tags = project.Tags.Data.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var widgets = project.Widgets.Data.Widgets.DistinctBy(widget => widget.Id)
            .ToDictionary(widget => widget.Id, widget => new WidgetRules(widget), StringComparer.Ordinal);
        // Validate all endpoints, including the visual ports used by signal edges.
        var connected = screen.Edges.SelectMany(edge => new[] { edge.Source, edge.Target }).ToLookup(port => port.NodeId);
        var electricalLinks = new HashSet<string>(StringComparer.Ordinal);
        var switches = new List<(string Id, string Path)>();

        for (var index = 0; index < screen.Nodes.Count; index++)
        {
            var node = screen.Nodes[index];
            var path = $"/nodes/{index}";
            widgets.TryGetValue(node.WidgetId, out var rules);
            if (!nodes.TryAdd(node.Id, rules?.Ports(node, connected[node.Id].Select(port => port.PortId))))
                Add("HMI003", path + "/id", $"Duplicate node '{node.Id}'.");
            if (node.X < 0 || node.Y < 0 || node.X + node.Width > screen.Canvas.Width || node.Y + node.Height > screen.Canvas.Height)
                Add("HMI014", path, $"Node '{node.Id}' extends outside the canvas.", "warn");
            if (rules is null)
                Add("HMI004", path + "/widgetId", $"Unknown widget '{node.WidgetId}'.");
            else
            {
                if (rules.Role(node) == "switch") switches.Add((node.Id, path));
                foreach (var (slotKey, slot) in rules.Manifest.TagSlots)
                    if (slot.Required && !node.TagBindings.ContainsKey(slotKey))
                        Add("HMI005", path + "/tagBindings", $"Required slot '{slotKey}' is unbound.");
                foreach (var (name, property) in rules.Manifest.PropsSchema)
                {
                    if (property.Type != "asset") continue;
                    var value = rules.Property(node, name);
                    if (value.ValueKind == JsonValueKind.Undefined ||
                        !node.Props.ContainsKey(name) && value.ValueKind == JsonValueKind.String && value.GetString() == "")
                        continue;
                    var relative = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
                    if (relative?.StartsWith("assets/", StringComparison.Ordinal) == true) relative = relative[7..];
                    if (ProjectPaths.Asset(project.Directory, relative) is not { } asset || !File.Exists(asset))
                        Add("HMI012", $"{path}/props/{Pointer(name)}", "Asset is missing or outside the project assets directory.");
                }
            }
            foreach (var (slotKey, tagId) in node.TagBindings)
            {
                var bindingPath = $"{path}/tagBindings/{Pointer(slotKey)}";
                if (!tags.TryGetValue(tagId, out var tag))
                    Add("HMI006", bindingPath, $"Unknown tag '{tagId}'.");
                if (rules is null) continue;

                TagSlot? slot;
                try { slot = rules.FindSlot(slotKey); }
                catch (RegexMatchTimeoutException)
                {
                    Add("HMI001", bindingPath, "Dynamic slot matching exceeded its time limit.");
                    continue;
                }
                if (slot is null)
                    Add("HMI001", bindingPath, $"Slot '{slotKey}' is undeclared or matches multiple dynamic slots.");
                else if (tag is not null)
                {
                    if (!slot.DataTypes.Contains(tag.DataType))
                        Add("HMI007", bindingPath, $"Slot '{slotKey}' does not accept {tag.DataType}.");
                    if (slot.Direction == "write" && tag.Access == "ro" || slot.Direction == "read" && tag.Access == "wo")
                        Add("HMI008", bindingPath, $"Slot '{slotKey}' is incompatible with '{tag.Access}' access.");
                }
            }
        }

        for (var index = 0; index < screen.Edges.Count; index++)
        {
            var edge = screen.Edges[index];
            var path = $"/edges/{index}";
            if (!edges.Add(edge.Id)) Add("HMI003", path + "/id", $"Duplicate edge '{edge.Id}'.");
            var source = CheckEndpoint(edge.Source, path + "/source");
            var target = CheckEndpoint(edge.Target, path + "/target");
            if (edge.Kind != "signal" && source && target)
            {
                electricalLinks.Add(edge.Source.NodeId);
                electricalLinks.Add(edge.Target.NodeId);
            }
        }
        foreach (var (id, path) in switches)
            if (!electricalLinks.Contains(id))
                Add("HMI014", path, $"Switch '{id}' has no electrical connection.", "warn");
        return results;

        bool CheckEndpoint(Endpoint endpoint, string path)
        {
            if (nodes.TryGetValue(endpoint.NodeId, out var ports))
            {
                if (ports is null) return false;
                if (ports.TryGetValue(endpoint.PortId, out var electrical)) return electrical;
            }
            Add("HMI009", path, $"Unknown endpoint '{endpoint.NodeId}:{endpoint.PortId}'.");
            return false;
        }

        void Add(string code, string path, string message, string severity = "error") =>
            results.Add(new(code, severity, document.File, path, message));
    }

    private static string Pointer(string name) => name.Replace("~", "~0").Replace("/", "~1");
}
