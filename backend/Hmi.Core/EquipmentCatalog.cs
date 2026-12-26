using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;

namespace Hmi.Core;

public sealed record EquipmentUse(string ScreenId, string NodeId, string WidgetId, string? EquipmentId,
    IReadOnlyDictionary<string, string> TagBindings, string? Label = null);

/// <summary>Equipment shares explicit tag IDs. Conditions and simulation roles belong to individual nodes.</summary>
public sealed class EquipmentCatalog
{
    private static readonly ConditionalWeakTable<ProjectSnapshot, EquipmentCatalog> Catalogs = new();
    public static EquipmentCatalog For(ProjectSnapshot project) => Catalogs.GetValue(project, p => new(p));

    private readonly List<Diagnostic> _errors = [];
    private readonly HashSet<ScreenNode> _invalidNodes = new(ReferenceEqualityComparer.Instance);
    public IReadOnlyList<Diagnostic> Errors => _errors;
    internal bool IsValid(ScreenNode node) => !_invalidNodes.Contains(node);

    internal static bool IsSwitch(string kind) =>
        kind is "breaker-qf" or "disconnector-qs" or "contactor-km" or "load-switch-ql" or "earth-switch" or "switch-pair";

    internal static bool IsCommand(string kind, string key) =>
        IsSwitch(kind) ? key is "cmdClose" or "cmdOpen" :
        kind is "push-button" or "toggle-switch" or "selector-switch" or "numeric-input" && key == "cmd";

    private static string[] Keys(string kind) => kind switch
    {
        _ when IsSwitch(kind) => ["status", "cmdClose", "cmdOpen"],
        "push-button" => ["cmd", "feedback"],
        "toggle-switch" => ["cmd", "state"],
        "selector-switch" => ["cmd", "position"],
        "numeric-input" => ["cmd", "value"],
        "vfd-converter" => ["running", "fault", "frequency"],
        _ => []
    };

    public static IEnumerable<EquipmentUse> Uses(ProjectSnapshot project)
    {
        foreach (var screen in project.Screens.Values)
        foreach (var node in screen.Data.Nodes)
        {
            var keys = Keys(node.WidgetId);
            if (keys.Length == 0) continue;
            var bindings = keys.Where(node.TagBindings.ContainsKey)
                .ToDictionary(k => k, k => node.TagBindings[k], StringComparer.Ordinal);
            if (bindings.Count == 0) continue;
            var label = node.Props.TryGetValue("label", out var text) && text.ValueKind == System.Text.Json.JsonValueKind.String
                ? text.GetString() : null;
            yield return new(screen.Data.Id, node.Id, node.WidgetId, node.EquipmentId, bindings, label);
        }
    }

    private EquipmentCatalog(ProjectSnapshot project)
    {
        var equipment = project.Project.Data.Equipment ?? [];
        var byId = new Dictionary<string, EquipmentDefinition>(StringComparer.Ordinal);
        var invalid = new HashSet<string>(StringComparer.Ordinal);
        if (equipment.Count > 0) CheckDefinitions(project, equipment, byId, invalid);
        foreach (var page in project.Screens.Values)
        for (var i = 0; i < page.Data.Nodes.Count; i++)
        {
            var node = page.Data.Nodes[i];
            if (node.EquipmentId is null && node.OperationMode is null) continue;
            var keys = Keys(node.WidgetId);
            void Error(string field, string message)
            {
                _invalidNodes.Add(node);
                _errors.Add(Diagnostic.Error(field == "operationMode" ? "HMI_OPERATION_MODE" : "HMI_EQUIPMENT",
                    page.File, $"/nodes/{i}/{field}", $"画面「{page.Data.Title}」的控件「{node.Id}」{message}"));
            }

            if (node.EquipmentId is { } id)
            {
                if (!byId.TryGetValue(id, out var item) || invalid.Contains(id))
                    Error("equipmentId", $"引用的设备「{id}」不存在或配置无效。");
                else if (keys.Length == 0 || item.Kind != node.WidgetId && !(IsSwitch(item.Kind) && IsSwitch(node.WidgetId)))
                    Error("equipmentId", $"与设备「{item.Name}」的类型不兼容。");
                else
                    foreach (var key in keys)
                        if (node.TagBindings.GetValueOrDefault(key) != item.Bindings.GetValueOrDefault(key))
                            Error($"tagBindings/{key}", $"的「{key}」与设备「{item.Name}」的绑定不一致。请重新选择设备。");
            }
            if (node.OperationMode is null) continue;
            if (keys.Length == 0 || node.WidgetId == "vfd-converter")
                Error("operationMode", "不支持设置操作方式。");
            else if (node.OperationMode == "conditional" &&
                !node.TagBindings.Keys.Any(k => CommandConditions.EntryRequirement(k) is not null))
                Error("operationMode", "需要至少一个入口许可或禁止条件。");
            else if (node.OperationMode == "operate" && CommandConditions.HasEntryConditions(node))
                Error("operationMode", "仍有入口条件。请选用按条件操作或移除入口条件。");
            else if (node.OperationMode is not ("operate" or "monitor" or "conditional"))
                Error("operationMode", "的操作方式无效。");
        }
    }

    private void CheckDefinitions(ProjectSnapshot project, IReadOnlyList<EquipmentDefinition> equipment,
        Dictionary<string, EquipmentDefinition> byId, HashSet<string> invalid)
    {
        var tags = project.Tags.Data.Tags.ToLookup(t => t.Id, StringComparer.Ordinal);
        var widgets = project.Widgets.Data.Widgets.ToLookup(w => w.Id, StringComparer.Ordinal);
        var names = new Dictionary<(string Kind, string Name), string>();
        var switchSignals = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i < equipment.Count; i++)
        {
            var item = equipment[i];
            var keys = Keys(item.Kind);
            void Error(string code, string field, string message)
            {
                invalid.Add(item.Id);
                _errors.Add(Diagnostic.Error(code, project.Project.File, $"/equipment/{i}/{field}",
                    $"设备「{item.Name}」（{item.Id}）{message}"));
            }

            if (!byId.TryAdd(item.Id, item)) Error("HMI003", "id", "的编号重复。");
            if (!Regex.IsMatch(item.Id, @"\A[a-z0-9][a-z0-9_-]{0,63}\z", RegexOptions.CultureInvariant))
                Error("HMI_EQUIPMENT", "id", "的编号无效。");
            var name = HmiJson.TrimEditorText(item.Name);
            if (name.Length == 0) Error("HMI_EQUIPMENT", "name", "的名称不能为空。");
            if (!names.TryAdd((item.Kind, name), item.Id))
            {
                invalid.Add(names[(item.Kind, name)]);
                Error("HMI003", "name", "与同类型设备重名。");
            }
            if (keys.Length == 0 || item.Bindings.Keys.Any(k => !keys.Contains(k)))
                Error("HMI_EQUIPMENT", "bindings", "包含不支持的设备类型或变量用途。");
            if (item.Kind == "vfd-converter" && !keys.Any(item.Bindings.ContainsKey))
                Error("HMI005", "bindings", "需要至少一项运行、故障或频率反馈。");
            var manifests = widgets[item.Kind].Take(2).ToArray();
            if (manifests.Length > 1) Error("HMI003", "kind", "的控件清单不唯一。");
            foreach (var key in keys)
            {
                var path = $"bindings/{key}";
                var slot = manifests.FirstOrDefault()?.TagSlots.GetValueOrDefault(key) ?? BuiltInSlot(item.Kind, key);
                if (!item.Bindings.TryGetValue(key, out var id))
                {
                    if (key is "cmd" or "status" || slot.Required) Error("HMI005", path, $"缺少「{key}」绑定。");
                    continue;
                }
                if (ProjectValidator.IsBlankTagId(id) || tags[id].Take(2).ToArray() is not [var tag])
                    Error("HMI006", path, $"引用的变量「{id}」不存在或编号不唯一。");
                else
                {
                    if (!slot.DataTypes.Contains(tag.DataType))
                        Error("HMI007", path, $"的变量「{id}」类型不符合「{key}」要求。");
                    if (CommandConditions.IsBuiltInCommand(key) ? tag.Access is not ("rw" or "wo") : tag.Access is not ("ro" or "rw"))
                        Error("HMI008", path, $"的变量「{id}」读写权限不符合「{key}」要求。");
                }
                if (!IsSwitch(item.Kind)) continue;
                if (key != "status" && id == item.Bindings.GetValueOrDefault("status"))
                    Error("HMI008", path, "的分合闸指令不能兼作位置反馈。");
                if (!switchSignals.TryAdd(id, item.Id) && switchSignals[id] != item.Id)
                {
                    invalid.Add(switchSignals[id]);
                    Error("HMI_EQUIPMENT", path, $"的变量「{id}」已由另一台开关设备使用。");
                }
            }
        }
    }

    // Development can run without the manifest bundle. Never accept arbitrary tag types in that case.
    private static TagSlot BuiltInSlot(string kind, string key) => new(key, (kind, key) switch
    {
        ("numeric-input", _) => ["int16", "uint16", "int32", "uint32", "float32", "float64"],
        ("selector-switch", "position") => ["int16", "uint16", "int32"],
        ("selector-switch", "cmd") => ["int32"],
        ("vfd-converter", "frequency") => ["float32", "float64", "int16", "uint16"],
        _ => ["bool"]
    }, CommandConditions.IsBuiltInCommand(key) ? "write" : "read", key is "state" or "position" or "status" or "cmd");
}
