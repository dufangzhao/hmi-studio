using System.Text.Json;

namespace Hmi.Core;

/// <summary>Feedback is derived from the saved switch. A write request never selects a second destination.</summary>
public static class SimulatedSwitch
{
    public static string Mode(ScreenNode node)
    {
        if (!EquipmentCatalog.IsSwitch(node.WidgetId) ||
            !node.Props.TryGetValue("simulationFeedback", out var mode)) return "legacy";
        return mode.ValueKind == JsonValueKind.String ? mode.GetString()! : "";
    }

    public static bool UsesCommand(ScreenNode node, string id) =>
        node.TagBindings.GetValueOrDefault("cmdClose") == id || node.TagBindings.GetValueOrDefault("cmdOpen") == id;

    public static bool IsControlTarget(ProjectSnapshot project, string id, ScreenDefinition? candidate = null)
    {
        if (project.Tags.Data.Tags.Any(t => t.Interlocks?.Contains(id) == true || t.Permissives?.Contains(id) == true)) return true;
        static bool Uses(ScreenDefinition screen, string tag) =>
            screen.Nodes.Any(n => UsesCommand(n, tag) || n.TagBindings.GetValueOrDefault("cmd") == tag ||
                CommandConditions.UsesCondition(n, tag));
        return candidate is not null && Uses(candidate, id) ||
            project.Screens.Values.Any(s => s.Data.Id != candidate?.Id && Uses(s.Data, id));
    }

    public static string? Validate(ProjectSnapshot project, ScreenDefinition screen, ScreenNode node)
    {
        if (project.Project.Data.DataSourceMode != "simulator") return null;
        var mode = Mode(node);
        if (mode == "legacy") return null;
        if (mode is not ("manual" or "bound")) return "请选择有效的仿真位置反馈方式。";
        var catalog = project.Tags.Data;
        var position = node.TagBindings.GetValueOrDefault("status");
        if (position is null || ProjectValidator.IsBlankTagId(position) ||
            catalog.Tags.Where(t => t.Id == position).Take(2).ToArray() is not
                [{ DataType: "bool", Access: "ro" or "rw" } feedback])
            return "请将合位反馈绑定到唯一可读的布尔变量。";
        if (UsesCommand(node, feedback.Id)) return "合位反馈必须独立于分合闸指令。";
        if (mode == "bound" && (feedback.Derived is not null || feedback.Access != "ro" || IsControlTarget(project, feedback.Id, screen)))
            return "自动反馈需要独立的只读合位变量，不能使用指令或联锁变量。";
        if (catalog.Devices.Where(d => d.Id == feedback.DeviceId).Take(2).ToArray() is not
            [{ Enabled: true, Protocol: "simulator" }])
            return "位置反馈需要已启用的模拟数据源。";
        foreach (var slot in new[] { "cmdClose", "cmdOpen" })
        {
            if (!node.TagBindings.TryGetValue(slot, out var id)) continue;
            if (catalog.Tags.Where(t => t.Id == id).Take(2).ToArray() is not
                    [{ DataType: "bool", Access: "wo" or "rw" } command] || command.DeviceId != feedback.DeviceId)
                return "分合闸指令和位置反馈必须使用同一个已启用的模拟数据源。";
        }
        return null;
    }
}
