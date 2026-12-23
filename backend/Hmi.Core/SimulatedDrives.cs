using System.Runtime.CompilerServices;
using System.Text.Json;

namespace Hmi.Core;

/// <summary>Read-only signal associations on the symbol, never additional write slots.</summary>
public sealed record DriveModel(string Screen, ScreenNode Node, string? DeviceId, double MaxHz, double Volts, double Amps, double Power)
{
    public string this[string role] => Node.TagBindings[role];
    public static IReadOnlyList<string> Commands { get; } = ["simStart", "simStop", "simReset", "simEmergency", "simReference"];
    private static readonly string[] OptionalOutputs = ["simVoltage", "simCurrent", "simPower"];
    public IEnumerable<string> Outputs => new[] { "running", "fault", "frequency", "simState" }
        .Concat(OptionalOutputs.Where(Node.TagBindings.ContainsKey));
    public IEnumerable<string> Roles => Commands.Append("simFaultWord").Concat(Outputs);
}

/// <summary>Resolve once per immutable project snapshot, including the proposed version during validation.</summary>
public sealed class SimulatedDrives
{
    private static readonly ConditionalWeakTable<ProjectSnapshot, SimulatedDrives> Plans = new();
    public static SimulatedDrives For(ProjectSnapshot project) => Plans.GetValue(project, p => new(p));
    public static SimulatedDrives WithScreen(ProjectSnapshot project, ProjectFile<ScreenDefinition> screen) =>
        For(project.WithScreen(screen));

    private readonly Dictionary<string, DriveModel> _byTag = new(StringComparer.Ordinal);
    private readonly List<Diagnostic> _errors = [];
    public IReadOnlyList<Diagnostic> Errors => _errors;
    public IEnumerable<DriveModel> Models => _byTag.Values.Distinct();
    public DriveModel? Find(string tag) => _byTag.GetValueOrDefault(tag);

    private SimulatedDrives(ProjectSnapshot project)
    {
        var catalog = project.Tags.Data;
        var tags = catalog.Tags.ToLookup(t => t.Id, StringComparer.Ordinal);
        foreach (var file in project.Screens.Values)
        for (var i = 0; i < file.Data.Nodes.Count; i++)
        {
            var node = file.Data.Nodes[i];
            if (node.WidgetId != "vfd-converter" || !node.Props.TryGetValue("simulateDrive", out var enabled) ||
                enabled.ValueKind == JsonValueKind.False) continue;
            void Error(string message) => _errors.Add(Diagnostic.Error("HMI_VFD_SIM", file.File,
                $"/nodes/{i}/props/simulateDrive", $"变频器「{node.Id}」：{message}"));
            if (enabled.ValueKind != JsonValueKind.True || project.Project.Data.DataSourceMode != "simulator")
                Error("变频器仿真只允许在仿真工程开启。");
            if (!EquipmentCatalog.For(project).IsValid(node))
                Error("请核对变频器与工程设备的变量绑定和操作方式。");
            double Parameter(string key, double fallback)
            {
                if (!node.Props.TryGetValue(key, out var item)) return fallback;
                if (item.ValueKind == JsonValueKind.Number && item.TryGetDouble(out var n) &&
                    n > 0 && n <= float.MaxValue) return n;
                Error($"仿真参数 {key} 必须是有效正数。");
                return fallback;
            }
            var device = tags[node.TagBindings.GetValueOrDefault("simState") ?? ""].FirstOrDefault()?.DeviceId;
            var model = new DriveModel(file.Data.Id, node, device, Parameter("simMaxHz", 50),
                Parameter("simMaxVoltage", 380), Parameter("simMaxCurrent", 90), Parameter("simMaxPower", 9));
            foreach (var role in model.Roles)
            {
                if (!node.TagBindings.TryGetValue(role, out var id) || ProjectValidator.IsBlankTagId(id))
                {
                    Error($"未绑定 {role}。");
                    continue;
                }
                if (!_byTag.TryAdd(id, model)) Error($"变量「{id}」重复用于仿真角色或不同设备。");
                if (tags[id].Take(2).ToArray() is not [var tag])
                {
                    Error($"变量「{id}」不存在或不唯一。");
                    continue;
                }
                if (device != tag.DeviceId) Error("所有绑定必须来自同一个模拟数据源。");
                if (tag.Derived is not null) Error($"变量「{id}」不能同时由变频器仿真和派生规则赋值。");
                bool command = DriveModel.Commands.Contains(role);
                if (tag.Access != (command ? "rw" : "ro") || command && tag.AllowWrite == false)
                    Error($"变量「{id}」应为{(command ? "允许读写的命令或给定" : "独立的只读变量")}。");
                if (!command && SimulatedSwitch.IsControlTarget(project, id))
                    Error($"变量「{id}」不能兼作控制或联锁目标。");
                if (command && (catalog.Tags.Any(t => t.Interlocks?.Contains(id) == true || t.Permissives?.Contains(id) == true) ||
                    project.Screens.Values.Any(s => s.Data.Nodes.Any(n =>
                        CommandConditions.UsesCondition(n, id) || SimulatedSwitch.UsesCommand(n, id)))))
                    Error($"变量「{id}」不能兼作开关命令或联锁。");
                var valid = role switch
                {
                    "simState" or "simFaultWord" => tag.DataType == "uint16",
                    "simReference" or "frequency" or "simVoltage" or "simCurrent" or "simPower" =>
                        tag.DataType is "float32" or "float64" && tag.Unit?.Trim() == (role switch
                        { "simVoltage" => "V", "simCurrent" => "A", "simPower" => "kW", _ => "Hz" }),
                    _ => tag.DataType == "bool"
                };
                if (!valid) Error($"变量「{id}」类型或单位与 {role} 不符。");
                if (role == "simState" && tag.InitialValue.ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null) &&
                    (tag.InitialValue.ValueKind != JsonValueKind.Number || tag.InitialValue.GetDouble() != 0))
                    Error("仿真状态码初始值必须为空或 0。");
                if (command && role != "simReference" && tag.InitialValue.ValueKind == JsonValueKind.True)
                    Error($"触发指令「{id}」的初始值不能为真。");
            }
            if (catalog.Devices.Where(d => d.Id == device).Take(2).ToArray() is not [{ Enabled: true, Protocol: "simulator" }])
                Error("需要唯一且已启用的模拟数据源。");
        }
    }
}
