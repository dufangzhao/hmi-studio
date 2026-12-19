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

public static partial class ProjectValidator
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
        var tags = TagsById(candidate);
        var results = ValidateTagCatalog(candidate, tags, project.LocalAmsNetId);
        foreach (var id in project.Tags.Data.Tags.Select(tag => tag.Id).Distinct(StringComparer.Ordinal))
        {
            if (tags.ContainsKey(id)) continue;
            foreach (var reference in TagRefFinder.Find(project, id).NodeRefs)
                results.Add(Diagnostic.Error("HMI006", candidate.File, "/tags",
                    $"Tag '{id}' is still used by {reference.ScreenId}/{reference.NodeId}/{reference.SlotKey}."));
        }
        return results;
    }

    private static Dictionary<string, TagDefinition> TagsById(ProjectFile<TagCatalog> file) =>
        file.Data.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);

    private static List<Diagnostic> ValidateTagCatalog(ProjectFile<TagCatalog> candidate,
        IReadOnlyDictionary<string, TagDefinition> tags, string? localAmsNetId = null)
    {
        var results = new List<Diagnostic>();
        var catalog = candidate.Data;
        var file = candidate.File;
        if (catalog.SchemaVersion != HmiJson.SchemaVersion)
            Add("HMI002", "/schemaVersion", $"Expected schemaVersion '{HmiJson.SchemaVersion}'.");
        CheckDuplicates(results, catalog.Devices, item => item.Id, file, "/devices");
        CheckDuplicates(results, catalog.Tags, item => item.Id, file, "/tags");
        for (var index = 0; index < catalog.Devices.Count; index++)
        {
            var device = catalog.Devices[index];
            if (device.Ads is { } ads)
            {
                if (device.Protocol != "beckhoff-ads")
                    Add("HMI011", $"/devices/{index}/ads", $"设备「{device.Id}」协议为「{device.Protocol}」，不能配置 ads 参数。");
                if (ads.TargetHost is not null && IsBlankTagId(ads.TargetHost))
                    Add("HMI011", $"/devices/{index}/ads/targetHost", $"设备「{device.Id}」的 ADS 主机备注不能全为空白。");
            }
            else if (device.Protocol == "beckhoff-ads")
            {
                Add("HMI011", $"/devices/{index}/ads", $"设备「{device.Id}」协议为 beckhoff-ads，必须配置 ads 参数。");
            }
            if (device.Modbus?.Heartbeat is not { } heartbeat) continue;
            var path = $"/devices/{index}/modbus/heartbeat/tagId";
            if (IsBlankTagId(heartbeat.TagId))
                Add("HMI006", path, $"设备「{device.Id}」引用的心跳信号编号不能为空。");
            else if (!tags.TryGetValue(heartbeat.TagId, out var tag))
                Add("HMI006", path, $"设备「{device.Id}」引用的心跳信号「{heartbeat.TagId}」不存在。");
            else if (tag.DeviceId != device.Id)
                Add("HMI011", path, $"心跳信号「{tag.Id}」必须属于设备「{device.Id}」。");
            else if (tag.Access is not ("ro" or "rw"))
                Add("HMI008", path, $"设备「{device.Id}」需要读取心跳信号「{tag.Id}」，请保留读权限。");
        }
        var devices = catalog.Devices.DistinctBy(device => device.Id)
            .ToDictionary(device => device.Id, StringComparer.Ordinal);
        var s7Addresses = new Dictionary<(string Device, string Address), string>();
        var adsAddresses = new Dictionary<(string Device, string SymbolPath), string>();
        var occupied = new Dictionary<PhysicalTarget, TagDefinition>();
        for (var index = 0; index < catalog.Tags.Count; index++)
        {
            var tag = catalog.Tags[index];
            var path = $"/tags/{index}";
            if (!devices.TryGetValue(tag.DeviceId, out var device))
                Add("HMI001", path + "/deviceId", $"Unknown device '{tag.DeviceId}'.");
            if (tag.InitialValue.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined) &&
                !HmiJson.IsCompatible(tag.DataType, tag.InitialValue))
                Add("HMI001", path + "/initialValue", $"Initial value is outside the range of {tag.DataType}.");
            if (tag.WriteLimits is { } writeLimits && (tag.DataType is "string" or "bool" || !writeLimits.IsValid))
                Add("HMI001", path + "/writeLimits", "仅数值信号可以设置写入范围。最小值不得大于最大值，步长必须为正数。");
            if (tag.AllowWrite == true && device is not null && !HasLiveWritePolicy(device, tag))
                Add("HMI_WRITE_POLICY", path + "/allowWrite",
                    $"信号「{tag.Id}」授权写入须具备写权限。数值须设置有效上下限，Modbus 须指定与地址和宽度相符的写功能码。");
            var physical = PhysicalTarget.Resolve(device, tag, localAmsNetId);
            if (physical is { } target)
            {
                foreach (var cell in target.Cells())
                {
                    if (occupied.TryAdd(cell, tag)) continue;
                    var other = occupied[cell];
                    // Old read plans with no explicit write grants retain their existing diagnostics.
                    if (other.AllowWrite != true && tag.AllowWrite != true) continue;
                    Add("HMI_WRITE_ALIAS", path + "/address",
                        $"信号「{other.Id}」与「{tag.Id}」共用物理写地址 {cell.Endpoint} {cell.Area} [{cell.Offset}]，禁止写入。");
                    break;
                }
            }
            if (tag.Interlocks is { } interlocks)
            {
                for (var i = 0; i < interlocks.Count; i++)
                {
                    var id = interlocks[i];
                    if (IsBlankTagId(id) || !tags.TryGetValue(id, out var gate))
                        Add("HMI006", $"{path}/interlocks/{i}", $"找不到联锁信号「{id}」。");
                    else if (tag.Id == id || physical is { } source &&
                        PhysicalTarget.Resolve(devices.GetValueOrDefault(gate.DeviceId), gate, localAmsNetId) is { } trip &&
                        source.Overlaps(trip))
                        Add("HMI_INTERLOCK_TARGET", $"{path}/interlocks/{i}", $"信号「{tag.Id}」不能用自身或同一物理地址作为联锁。");
                    else if (gate.DataType != "bool" || gate.Access == "wo")
                        Add("HMI008", $"{path}/interlocks/{i}", $"联锁信号「{id}」必须是可读取的布尔信号。");
                }
            }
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
            if (tag.Address?.S7 is { } s7)
            {
                var key = (tag.DeviceId, s7.Spec.Trim().ToUpperInvariant());
                if (!s7Addresses.TryAdd(key, tag.Id) && s7Addresses[key] != tag.Id)
                    results.Add(new("HMI013", "warn", file, path + "/address/s7",
                        $"Hardware address already used by '{s7Addresses[key]}'."));
            }
            if (device?.Protocol == "beckhoff-ads")
            {
                if (tag.Address?.Ads is null)
                    Add("HMI011", path + "/address/ads", $"信号「{tag.Id}」属于 Beckhoff ADS 设备「{tag.DeviceId}」，必须配置 address.ads。");
                if (tag.Address?.Modbus is not null)
                    Add("HMI011", path + "/address/modbus", $"信号「{tag.Id}」属于 Beckhoff ADS 设备「{tag.DeviceId}」，禁止同时配置 address.modbus。");
            }
            if (tag.Address?.Ads is { } ads)
            {
                var adsPath = path + "/address/ads";
                if (IsBlankTagId(ads.SymbolPath))
                {
                    Add("HMI011", adsPath + "/symbolPath", $"信号「{tag.Id}」的 ADS 符号路径不能为空白。");
                }
                else
                {
                    var trimmedSymbol = TrimBlankText(ads.SymbolPath);
                    var key = (tag.DeviceId, trimmedSymbol.ToUpperInvariant());
                    if (!adsAddresses.TryAdd(key, tag.Id) && adsAddresses[key] != tag.Id)
                        results.Add(new("HMI013", "warn", file, adsPath + "/symbolPath",
                            $"设备「{tag.DeviceId}」下的 ADS 符号路径「{trimmedSymbol}」已被信号「{adsAddresses[key]}」使用。"));
                }

                var mapping = AdsTypeMapper.Map(ads.RawType);
                if (!mapping.Supported)
                    Add("HMI011", adsPath + "/rawType", $"信号「{tag.Id}」的 ADS 原始类型「{ads.RawType}」无效：{mapping.RejectReason}");
                else if (mapping.HmiType != tag.DataType)
                    Add("HMI011", adsPath + "/rawType",
                        $"信号「{tag.Id}」的 ADS 原始类型「{mapping.NormalizedRawType}」映射为 {mapping.HmiType}，与信号类型 {tag.DataType} 不一致。");

                if (ads.StringLength is { } stringLength)
                {
                    if (stringLength is < 1 or > AdsTypeMapper.MaxStringLength)
                        Add("HMI011", adsPath + "/stringLength",
                            $"信号「{tag.Id}」的 stringLength 须在 1 到 {AdsTypeMapper.MaxStringLength} 之间。");
                    else if (!mapping.IsString && !mapping.NormalizedRawType.StartsWith("STRING(", StringComparison.Ordinal))
                        Add("HMI011", adsPath + "/stringLength",
                            $"信号「{tag.Id}」的 stringLength 仅限 STRING 类型使用，当前 ADS 原始类型为「{mapping.NormalizedRawType}」。");
                    else if (mapping.ExplicitStringLength is { } explicitLength && explicitLength != stringLength)
                        Add("HMI011", adsPath + "/stringLength",
                            $"信号「{tag.Id}」的 stringLength（{stringLength}）与 ADS 原始类型「{mapping.NormalizedRawType}」的长度（{explicitLength}）不一致。");
                }
            }
        }

        var mappings = ModbusMapping.FromCatalog(candidate).ToArray();
        foreach (var mapping in mappings) results.AddRange(mapping.AddressErrors(file));
        foreach (var (first, second, diagnostic) in ModbusMapping.FindOverlaps(mappings, file))
            if (first.Tag.Id != second.Tag.Id) results.Add(diagnostic);

        return results;

        void Add(string code, string path, string message) => results.Add(Diagnostic.Error(code, file, path, message));
        static bool InvalidNonnegative(double? value) => value is { } number && (!double.IsFinite(number) || number < 0);
    }

    public static bool HasLiveWritePolicy(DeviceDefinition device, TagDefinition tag)
    {
        if (tag.AllowWrite != true || tag.Access is not ("rw" or "wo")) return false;
        if (tag.Address?.Modbus is { BitOffset: not null }) return false;
        if (tag.DataType is not ("bool" or "string") &&
            tag.WriteLimits is not { IsValid: true, Min: not null, Max: not null }) return false;
        if (device.Protocol != "modbus-tcp") return true;
        return tag.Address?.Modbus switch
        {
            { Area: "coil", WriteFunc: "fc05" } => true,
            { Area: "holdingRegister", WriteFunc: "fc06" } a => ModbusMapping.RegisterWidth(a.RawType ?? tag.DataType) == 1,
            { Area: "holdingRegister", WriteFunc: "fc16" } a => ModbusMapping.RegisterWidth(a.RawType ?? tag.DataType) > 0,
            _ => false
        };
    }

    /// <summary>与前端保持一致的空白编号判断：仅由空白字符组成（含 `\u0085` 与 `\uFEFF`）时返回 `true`。</summary>
    public static bool IsBlankTagId(string value) => value.All(IsBlankChar);

    /// <summary>剥离首尾所有空白字符（与 <see cref="IsBlankTagId"/> 同字符集，含 `\u0085` 与 `\uFEFF`）。</summary>
    public static string TrimBlankText(string value)
    {
        var start = 0;
        var end = value.Length;
        while (start < end && IsBlankChar(value[start])) start++;
        while (end > start && IsBlankChar(value[end - 1])) end--;
        return start == 0 && end == value.Length ? value : value[start..end];
    }

    private static bool IsBlankChar(char ch) => char.IsWhiteSpace(ch) || ch == '\uFEFF';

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
        var devices = project.Tags.Data.Devices.DistinctBy(d => d.Id).ToDictionary(d => d.Id, StringComparer.Ordinal);
        PhysicalTarget? Target(TagDefinition tag) =>
            PhysicalTarget.Resolve(devices.GetValueOrDefault(tag.DeviceId), tag, project.LocalAmsNetId);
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
            var ports = rules?.Ports(node, connected[node.Id].Select(port => port.PortId), (code, suffix, message) =>
                Add(code, $"{path}/props/{ConnectionPoints.PropertyName}{suffix}", message));
            if (!nodes.TryAdd(node.Id, ports))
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
                results.AddRange(ValidateNodeStyle(project, node, rules.Manifest, path, document.File));
            }
            foreach (var (slotKey, tagId) in node.TagBindings)
            {
                var bindingPath = $"{path}/tagBindings/{Pointer(slotKey)}";
                if (slotKey == "interlock" && IsBlankTagId(tagId))
                    Add("HMI_INTERLOCK_TARGET", bindingPath, "联锁信号编号不能为空白。");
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
                    if (slot.Direction == "write" && node.TagBindings.TryGetValue("interlock", out var gateId) &&
                        tags.TryGetValue(gateId, out var gate) &&
                        (gateId == tagId || Target(tag) is { } target && Target(gate) is { } trip && target.Overlaps(trip)))
                        Add("HMI_INTERLOCK_TARGET", bindingPath, $"信号「{tagId}」不能用自身或同一物理地址作为画面联锁。");
                    if (!BindingTypeMatches(slot, tag))
                        Add("HMI007", bindingPath, $"Slot '{slotKey}' does not accept {tag.DataType}.");
                    if (!BindingAccessMatches(slot, tag))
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

    private static readonly string[] StyleTones = ["auto", "neutral", "accent", "warning", "alarm", "success"];
    private static readonly string[] StyleVariants = ["solid", "soft", "outline", "ghost"];
    private static readonly string[] StyleDensities = ["compact", "normal", "large"];
    private static readonly string[] StyleRadii = ["none", "sm", "md", "lg", "pill"];
    private static readonly string[] LabelPositions = ["top", "bottom", "left", "right", "inside"];
    private static readonly HashSet<string> BuiltinIcons = new(StringComparer.Ordinal)
    {
        "power", "bolt", "breaker", "motor", "fan", "warning", "alarm", "info", "check", "close",
        "gear", "clock", "trend", "link", "water", "oil", "arrow", "sync", "home", "settings",
    };

    /**
     * 节点样式实例校验：与 `frontend/src/widgets/_shared/style.ts` 的能力解析同一口径。
     * - 未声明 `style` 的旧 Manifest：四个维度全部支持；
     * - 显式 `style`：只接受列出的值，未声明的维度拒绝任何取值；
     * - 控件自有同名属性（如 text-label 的 plain/badge/card）：保留旧语义，按它自己的枚举校验；
     * - 控件自有的通用枚举就是属性面板实际可设置域，`style` 只能收窄；
     * - icon/showLabel/labelPosition 只在控件实际支持时接受，避免 CLI 放行后画布静默忽略；
     * - 老画面只使用旧属性时不受影响。
     */
    private static IReadOnlyList<Diagnostic> ValidateNodeStyle(ProjectSnapshot project, ScreenNode node,
        WidgetManifest manifest, string path, string file)
    {
        var results = new List<Diagnostic>();
        var style = manifest.Style;
        foreach (var (key, generic) in new (string Key, string[] Generic)[]
                 {
                     ("tone", StyleTones), ("variant", StyleVariants),
                     ("density", StyleDensities), ("radius", StyleRadii),
                 })
        {
            if (!node.Props.TryGetValue(key, out var value)) continue;
            var propPath = $"{path}/props/{Pointer(key)}";
            var own = manifest.PropsSchema.GetValueOrDefault(key);
            var ownOptions = own?.Options;
            if (own is not null && (ownOptions is null || !ownOptions.All(option => generic.Contains(option))))
            {
                if (ownOptions is { } options &&
                    (value.ValueKind != JsonValueKind.String || !options.Contains(value.GetString()!)))
                    Add("HMI001", propPath, $"Value '{value}' is not a valid '{key}' for widget '{manifest.Id}'. Expected: {string.Join('|', options)}.");
                continue;
            }

            IReadOnlyList<string> declared = style is null ? generic : key switch
            {
                "tone" => style.Tone ?? [],
                "variant" => style.Variant ?? [],
                "density" => style.Density ?? [],
                _ => style.Radius ?? [],
            };
            // 控件自有的通用枚举是属性面板实际域：声明只能收窄，不能扩大到面板无法设置的值。
            IReadOnlyList<string> supported = ownOptions is { } panel
                ? (style is null ? panel : declared.Where(panel.Contains).ToArray())
                : declared;
            if (value.ValueKind == JsonValueKind.String && supported.Contains(value.GetString()!)) continue;
            Add("HMI001", propPath, supported.Count == 0
                ? $"Style dimension '{key}' is not declared by widget '{manifest.Id}'."
                : $"Unsupported style value '{value}' for '{key}' on widget '{manifest.Id}'. Expected: {string.Join('|', supported)}.");
        }

        // labelPosition/showLabel 属性面板走同义 propsSchema；style 声明只在 propsSchema 缺省时提供能力。
        IReadOnlyList<string> positions = manifest.PropsSchema.GetValueOrDefault("labelPosition")?.Options?
            .Where(LabelPositions.Contains).ToArray()
            ?? style?.LabelPosition
            ?? [];
        if (node.Props.TryGetValue("labelPosition", out var position))
        {
            var positionPath = $"{path}/props/labelPosition";
            if (positions.Count == 0)
                Add("HMI001", positionPath, $"labelPosition is not supported by widget '{manifest.Id}'.");
            else if (position.ValueKind != JsonValueKind.String || !positions.Contains(position.GetString()!))
                Add("HMI001", positionPath, $"Unsupported labelPosition '{position}' on widget '{manifest.Id}'. Expected: {string.Join('|', positions)}.");
        }

        var showLabelSupported = style?.ShowLabel == true
            || manifest.PropsSchema.GetValueOrDefault("showLabel")?.Type == "boolean";
        if (node.Props.TryGetValue("showLabel", out var showLabel))
        {
            var showLabelPath = $"{path}/props/showLabel";
            if (!showLabelSupported)
                Add("HMI001", showLabelPath, $"showLabel is not supported by widget '{manifest.Id}'.");
            else if (showLabel.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                Add("HMI001", showLabelPath, $"showLabel must be boolean for widget '{manifest.Id}'.");
        }

        var iconSupported = style?.Icon == true || manifest.PropsSchema.ContainsKey("icon");
        if (node.Props.TryGetValue("icon", out var icon))
        {
            var iconPath = $"{path}/props/icon";
            if (!iconSupported)
                Add("HMI001", iconPath, $"Icon override is not supported by widget '{manifest.Id}'.");
            else if (icon.ValueKind != JsonValueKind.String)
                Add("HMI001", iconPath, "Icon must be a built-in name or an assets/ relative path.");
            else if (icon.GetString() is { } raw)
            {
                // 与前端 `resolveWidgetIcon` 同一首尾空白规则：先 Trim 再判定空值、
                // 内置名与 assets 相对路径；安全校验仍复用 ProjectPaths.Asset。
                var name = HmiJson.TrimEditorText(raw);
                if (name.Length > 0 && !BuiltinIcons.Contains(name))
                {
                    if (!name.StartsWith("assets/", StringComparison.Ordinal))
                        Add("HMI001", iconPath, "Icon must be a built-in name or an assets/ relative path.");
                    else if (ProjectPaths.Asset(project.Directory, name[7..]) is not { } asset || !File.Exists(asset))
                        Add("HMI012", iconPath, "Icon asset is missing or outside the project assets directory.");
                }
            }
        }

        return results;

        void Add(string code, string propPath, string message) =>
            results.Add(Diagnostic.Error(code, file, propPath, message));
    }

    private static string Pointer(string name) => name.Replace("~", "~0").Replace("/", "~1");

    private static bool BindingTypeMatches(TagSlot slot, TagDefinition tag) => slot.DataTypes.Contains(tag.DataType);

    private static bool BindingAccessMatches(TagSlot slot, TagDefinition tag) =>
        !(slot.Direction == "write" && tag.Access == "ro" || slot.Direction == "read" && tag.Access == "wo");
}
