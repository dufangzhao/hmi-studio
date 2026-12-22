using System.Runtime.CompilerServices;

namespace Hmi.Core;

public sealed class CommandConditions
{
    private static readonly ConditionalWeakTable<ProjectSnapshot, CommandConditions> Policies = new();
    public static CommandConditions For(ProjectSnapshot project) => Policies.GetValue(project, p => new(p));

    public IReadOnlyDictionary<string, string[]> ScreenInterlocks { get; }
    public IReadOnlySet<string> EntryProtectedCommands { get; }
    internal sealed record Entry(ProjectFile<ScreenDefinition> Screen, int Index, string[] Commands)
    {
        public ScreenNode Node => Screen.Data.Nodes[Index];
    }
    internal IReadOnlyList<Entry> Entries { get; }

    // Only the exact ASCII suffix 1..8 is valid. A typo must not become a write slot
    // when the development server has no manifest bundle.
    internal static bool IsEntryKey(string key) =>
        key.StartsWith("entryPermit", StringComparison.OrdinalIgnoreCase) ||
        key.StartsWith("entryBlock", StringComparison.OrdinalIgnoreCase);

    internal static bool? EntryRequirement(string key) =>
        key is [.., >= '1' and <= '8'] ? key.AsSpan(..^1) switch
        {
            "entryPermit" => true,
            "entryBlock" => false,
            _ => null
        } : null;

    public static bool HasEntryConditions(ScreenNode node) => node.TagBindings.Keys.Any(IsEntryKey);

    // A versioned entry is required even when a monitor has no local conditions.
    public static bool RequiresEntry(ScreenNode node) =>
        node.OperationMode is not null || node.EquipmentId is not null || HasEntryConditions(node);

    internal static bool UsesCondition(ScreenNode node, string id) =>
        node.TagBindings.Any(pair => pair.Value == id && (pair.Key == "interlock" || IsEntryKey(pair.Key)));

    // Development without a bundle uses the same conservative fallback as HasCurrentNodeBinding.
    internal static bool IsCommandSlot(string key, TagSlot? slot) =>
        !IsEntryKey(key) && (slot is null ? key is not ("status" or "interlock") : slot.Direction == "write");

    internal static bool IsBuiltInCommand(string key) => key is "cmd" or "cmdClose" or "cmdOpen";

    // Only the historical interlock is shared. The entry index contains command IDs,
    // never conditions from another control or a popup using the same command.
    private CommandConditions(ProjectSnapshot project)
    {
        var targets = project.Tags.Data.Tags.Where(t => t.Access is "rw" or "wo")
            .Select(t => t.Id).ToHashSet(StringComparer.Ordinal);
        var blocks = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        var protectedCommands = new HashSet<string>(StringComparer.Ordinal);
        var entries = new List<Entry>();
        var rules = new Dictionary<string, WidgetRules?>(StringComparer.Ordinal);
        var equipment = (project.Project.Data.Equipment ?? []).ToLookup(e => e.Id, StringComparer.Ordinal);
        foreach (var screen in project.Screens.Values)
        for (var index = 0; index < screen.Data.Nodes.Count; index++)
        {
            var node = screen.Data.Nodes[index];
            var scoped = RequiresEntry(node);
            if (!node.TagBindings.TryGetValue("interlock", out var gate) && !scoped) continue;
            if (!rules.TryGetValue(node.WidgetId, out var widget))
            {
                var matches = project.Widgets.Data.Widgets.Where(w => w.Id == node.WidgetId).Take(2).ToArray();
                rules[node.WidgetId] = widget = matches is [var manifest] ? new WidgetRules(manifest) : null;
            }
            HashSet<string>? commands = scoped ? new(StringComparer.Ordinal) : null;
            foreach (var (slot, id) in node.TagBindings)
            {
                if (slot == "interlock" || IsEntryKey(slot)) continue;
                TagSlot? definition = null;
                try { definition = widget?.FindSlot(slot); }
                catch (System.Text.RegularExpressions.RegexMatchTimeoutException)
                {
                    // An unresolved dynamic slot cannot justify dropping a saved inhibit.
                }
                // A damaged manifest must not turn a saved monitor command into a raw writable tag.
                if (!IsCommandSlot(slot, definition) && !EquipmentCatalog.IsCommand(node.WidgetId, slot)) continue;
                if (definition is not null || IsBuiltInCommand(slot)) commands?.Add(id);
                if (gate is null || !targets.Contains(id)) continue;
                if (!blocks.TryGetValue(id, out var gates)) blocks[id] = gates = new(StringComparer.Ordinal);
                gates.Add(gate);
            }
            if (commands is null) continue;
            protectedCommands.UnionWith(commands);
            // A damaged link may have dropped or replaced one of its declared commands.
            // Neither the original nor the substituted ID may bypass the node check.
            if (node.EquipmentId is { } equipmentId && !EquipmentCatalog.For(project).IsValid(node))
                foreach (var item in equipment[equipmentId])
                foreach (var (key, tag) in item.Bindings)
                    if (IsBuiltInCommand(key)) protectedCommands.Add(tag);
            if (HasEntryConditions(node)) entries.Add(new(screen, index, [.. commands]));
        }
        ScreenInterlocks = blocks.ToDictionary(pair => pair.Key, pair => pair.Value.ToArray(), StringComparer.Ordinal);
        EntryProtectedCommands = protectedCommands;
        Entries = entries;
    }

    public static IReadOnlyDictionary<string, string[]> ScreenBlocks(ProjectSnapshot project) => For(project).ScreenInterlocks;

    public static bool SameSignal(TagDefinition left, TagDefinition right,
        IReadOnlyDictionary<string, DeviceDefinition> devices, string? localAmsNetId)
    {
        if (left.Id == right.Id) return true;
        var a = PhysicalTarget.Resolve(devices.GetValueOrDefault(left.DeviceId), left, localAmsNetId);
        var b = PhysicalTarget.Resolve(devices.GetValueOrDefault(right.DeviceId), right, localAmsNetId);
        if (a is null || b is null || !a.Value.Overlaps(b.Value)) return false;
        if (left.Address?.Modbus is not { BitOffset: { } bitA } mA ||
            right.Address?.Modbus is not { BitOffset: { } bitB } mB) return true;
        // A register bit is numbered after decoding. Compare its location on the wire.
        return (bitA ^ (ModbusMapping.SwapsRegisterBytes(mA.ByteOrder) ? 8 : 0)) ==
               (bitB ^ (ModbusMapping.SwapsRegisterBytes(mB.ByteOrder) ? 8 : 0));
    }
}
