namespace Hmi.Core;

public static partial class ProjectValidator
{
    // A permit and an inhibit can legitimately read the same signal on different
    // controls. Compare only the conditions that one invocation would evaluate.
    private static List<Diagnostic> ValidateEntryConditions(ProjectSnapshot project,
        ProjectFile<ScreenDefinition>? onlyScreen = null)
    {
        var policy = CommandConditions.For(project);
        var results = new List<Diagnostic>();
        if (policy.Entries.Count == 0 ||
            onlyScreen is not null && !policy.Entries.Any(e => ReferenceEquals(e.Screen, onlyScreen))) return results;
        var tags = project.Tags.Data.Tags.ToLookup(t => t.Id, StringComparer.Ordinal);
        var devices = project.Tags.Data.Devices.DistinctBy(d => d.Id)
            .ToDictionary(d => d.Id, StringComparer.Ordinal);
        var automatic = project.Screens.Values.SelectMany(s => s.Data.Nodes)
            .Where(n => SimulatedSwitch.Mode(n) == "bound")
            .Select(n => n.TagBindings.GetValueOrDefault("status")).ToHashSet(StringComparer.Ordinal);

        bool Same(TagDefinition a, TagDefinition b) =>
            CommandConditions.SameSignal(a, b, devices, project.LocalAmsNetId);

        foreach (var entry in policy.Entries)
        {
            if (onlyScreen is not null && !ReferenceEquals(entry.Screen, onlyScreen)) continue;
            var local = new List<(string Key, TagDefinition Gate, bool Permit)>();
            void Error(string key, string code, string message) => results.Add(Diagnostic.Error(code,
                entry.Screen.File, $"/nodes/{entry.Index}/tagBindings/{Pointer(key)}",
                $"画面「{entry.Screen.Data.Title}」的控件「{entry.Node.Id}」在「{key}」处，{message}"));

            foreach (var (key, id) in entry.Node.TagBindings)
            {
                if (project.Widgets.Data.Widgets.Count == 0 && CommandConditions.IsBuiltInCommand(key) &&
                    tags[id].Any(t => t.Access == "ro"))
                    Error(key, "HMI008", $"命令「{id}」需要写权限。");
                if (!CommandConditions.IsEntryKey(key)) continue;
                if (CommandConditions.EntryRequirement(key) is not { } permit)
                    Error(key, "HMI001", "入口条件编号应为 entryPermit1 至 8 或 entryBlock1 至 8。");
                else if (IsBlankTagId(id) || tags[id].Take(2).ToArray() is not [var gate])
                    Error(key, "HMI006", $"入口条件「{id}」不存在或编号不唯一。");
                else
                {
                    if (gate.DataType != "bool") Error(key, "HMI007", $"入口条件「{id}」必须是布尔信号。");
                    if (gate.Access != "ro") Error(key, "HMI008", $"入口条件「{id}」必须是只读信号。");
                    if (project.Project.Data.DataSourceMode == "simulator" && automatic.Contains(id))
                        Error(key, "HMI008", $"入口条件「{id}」不能兼作开关自动反馈。");
                    if (local.Any(other => other.Permit != permit && Same(gate, other.Gate)))
                        Error(key, "HMI_INTERLOCK_TARGET", $"「{id}」不能同时用作入口许可和禁止条件。");
                    local.Add((key, gate, permit));
                }
            }

            foreach (var commandId in entry.Commands)
            {
                if (tags[commandId].Take(2).ToArray() is not [var command]) continue;
                var blocks = (command.Interlocks ?? []).Concat(policy.ScreenInterlocks.GetValueOrDefault(commandId) ?? []);
                foreach (var (key, gate, permit) in local)
                {
                    if (Same(gate, command))
                        Error(key, "HMI_INTERLOCK_TARGET", $"入口条件「{gate.Id}」不能与命令「{commandId}」使用同一信号或地址。");
                    else if ((permit ? blocks : command.Permissives ?? []).Any(id => tags[id].Any(t => Same(gate, t))))
                        Error(key, "HMI_INTERLOCK_TARGET", $"入口条件「{gate.Id}」与命令「{commandId}」的全局条件要求相反。");
                }
            }
        }
        return results;
    }
}
