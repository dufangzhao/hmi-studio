using System.Text.RegularExpressions;

namespace Hmi.Core;

public static partial class ProjectValidator
{
    public static DiagnosticsReport ValidateTagCandidate(ProjectSnapshot disk, ProjectFile<TagCatalog> candidate,
        ProjectFile<ScreenDefinition>? draft = null, bool includeAddressAdvice = false, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var previous = TagsById(disk.Tags);
        var next = TagsById(candidate);
        var results = ValidateTagCatalog(candidate, next, disk.LocalAmsNetId);
        var proposed = disk with { Tags = candidate };
        // Recheck the whole catalog even if a link was already broken on disk or the draft omits it.
        results.AddRange(EquipmentCatalog.For(proposed).Errors);
        results.AddRange(ValidateEntryConditions(proposed));
        if (draft is not null)
        {
            var edited = proposed.WithScreen(draft);
            results.AddRange(EquipmentCatalog.For(edited).Errors.Except(results));
            results.AddRange(ValidateEntryConditions(edited).Except(results));
        }
        results.AddRange(SimulatedDrives.For(proposed).Errors);
        foreach (var page in disk.Screens.Values.Where(s => s.Data.Nodes.Any(n => n.WidgetId == "led-matrix")))
            results.AddRange(ValidateScreen(proposed, page).Where(d => d.Code == "HMI_LED_BIT"));
        if (draft is not null)
            results.AddRange(ValidateScreen(proposed, draft).Where(d => d.Code is "HMI_LED_BIT" or "HMI_VFD_SIM")
                .Except(results));
        CheckCandidateAddresses(candidate, previous, results, includeAddressAdvice, ct);
        if (includeAddressAdvice) AddModbusAdvice(disk.Tags, candidate, results, ct);
        var widgets = disk.Widgets.Data.Widgets.DistinctBy(widget => widget.Id)
            .ToDictionary(widget => widget.Id, widget => new WidgetRules(widget), StringComparer.Ordinal);
        IEnumerable<ProjectFile<ScreenDefinition>> screens = disk.Screens.Values;
        if (draft is not null) screens = screens.Append(draft);
        var reported = new HashSet<(string Screen, string Node, string Widget, string Slot, string Tag, string Code)>();

        foreach (var screen in screens)
        {
            // Adding a permit must not turn automatic position feedback into a control condition.
            foreach (var node in screen.Data.Nodes.Where(n => SimulatedSwitch.Mode(n) != "legacy"))
                if (SimulatedSwitch.Validate(proposed, screen.Data, node) is { } error &&
                    (node.EquipmentId is not null || node.OperationMode is not null ||
                     SimulatedSwitch.Validate(disk, screen.Data, node) is null))
                    results.Add(Diagnostic.Error("HMI008", screen.File, "/nodes", $"「{node.Id}」{error}"));
            for (var index = 0; index < screen.Data.Nodes.Count; index++)
            {
                ct.ThrowIfCancellationRequested();
                var node = screen.Data.Nodes[index];
                foreach (var (slotKey, id) in node.TagBindings)
                {
                    if (CommandConditions.IsEntryKey(slotKey)) continue;
                    previous.TryGetValue(id, out var oldTag);
                    next.TryGetValue(id, out var tag);
                    if (tag is null)
                    {
                        if (oldTag is not null) Add("HMI006", "删除此信号会使这处绑定失效。");
                        continue;
                    }
                    if (oldTag is not null && oldTag.DataType == tag.DataType && oldTag.Access == tag.Access) continue;
                    if (!widgets.TryGetValue(node.WidgetId, out var rules)) continue;
                    TagSlot? slot;
                    try { slot = rules.FindSlot(slotKey); }
                    catch (RegexMatchTimeoutException)
                    {
                        Add("HMI001", "检查控件的信号绑定超时，请核对控件配置后重试。");
                        continue;
                    }
                    if (slot is null) continue;

                    if (!BindingTypeMatches(slot, tag) && (oldTag is null || BindingTypeMatches(slot, oldTag)))
                        Add("HMI007", $"信号类型改为 {tag.DataType} 后，控件无法使用。此处允许 {string.Join("、", slot.DataTypes)}。");
                    if (!BindingAccessMatches(slot, tag) && (oldTag is null || BindingAccessMatches(slot, oldTag)))
                        Add("HMI008", slot.Direction == "write"
                            ? "控件需要写入此信号，请保留写权限或更换绑定。"
                            : "控件需要读取此信号，请保留读权限或更换绑定。");

                    void Add(string code, string message)
                    {
                        if (!reported.Add((screen.Data.Id, node.Id, node.WidgetId, slotKey, id, code))) return;
                        results.Add(Diagnostic.Error(code, screen.File, $"/nodes/{index}/tagBindings/{Pointer(slotKey)}",
                            $"画面「{screen.Data.Title}」（{screen.Data.Id}）的控件「{node.Id}」（{node.WidgetId}）在「{slotKey}」处使用信号「{id}」。{message}"));
                    }
                }
            }
        }
        return new(results);
    }

    private static void CheckCandidateAddresses(ProjectFile<TagCatalog> candidate,
        Dictionary<string, TagDefinition> previous, List<Diagnostic> results, bool includeAdvice, CancellationToken ct)
    {
        // Configured S7 devices are validated on every load. Other devices can carry
        // symbolic reservations, including inherited addresses from older imports.
        var configured = candidate.Data.Devices.Where(d => d.Protocol == "s7").Select(d => d.Id).ToHashSet();
        for (var index = 0; index < candidate.Data.Tags.Count; index++)
        {
            ct.ThrowIfCancellationRequested();
            var tag = candidate.Data.Tags[index];
            if (configured.Contains(tag.DeviceId) || tag.Address?.S7 is not { } address ||
                string.Equals(address.Spec.Trim(), previous.GetValueOrDefault(tag.Id)?.Address?.S7?.Spec.Trim(),
                    StringComparison.OrdinalIgnoreCase)) continue;
            var valid = S7AddressParser.TryParseReservation(address, out var point, out var error, out var recognizable);
            if (!valid && recognizable)
                Add("HMI011", "error", error);
            else if (includeAdvice && (!valid || point.Bit is null))
                Add("HMI_TAG_ADDRESS_ADVICE", "warn", "请对照 PLC 点表核对预留的 S7 地址、字节宽度和数值编码。");

            void Add(string code, string severity, string message) =>
                results.Add(new(code, severity, candidate.File, $"/tags/{index}/address/s7/spec", $"信号「{tag.Id}」。{message}"));
        }
    }

    private static void AddModbusAdvice(ProjectFile<TagCatalog> previous, ProjectFile<TagCatalog> candidate,
        List<Diagnostic> results, CancellationToken ct)
    {
        var adsDevices = candidate.Data.Devices
            .Where(device => device.Protocol == "beckhoff-ads")
            .Select(device => device.Id)
            .ToHashSet(StringComparer.Ordinal);
        var oldMappings = ModbusMapping.FromCatalog(previous).DistinctBy(mapping => mapping.Tag.Id)
            .ToDictionary(mapping => mapping.Tag.Id, StringComparer.Ordinal);
        foreach (var mapping in ModbusMapping.FromCatalog(candidate))
        {
            ct.ThrowIfCancellationRequested();
            if (adsDevices.Contains(mapping.Tag.DeviceId)) continue;
            if (oldMappings.TryGetValue(mapping.Tag.Id, out var old) &&
                mapping.Tag.DeviceId == old.Tag.DeviceId && mapping.Tag.DataType == old.Tag.DataType &&
                mapping.Address == old.Address && mapping.HasByteOrder == old.HasByteOrder &&
                mapping.IsReservation == old.IsReservation) continue;
            if (mapping.AddressErrors(candidate.File).Any()) continue;

            var advice = mapping.ReadAdvice(candidate.File);
            var path = $"/tags/{mapping.Index}/address/modbus";
            if (mapping.IsReservation)
            {
                const string reservation = "预留地址的寄存器数量尚未确认，可能与相邻信号重叠。请对照设备手册核对。";
                advice = advice is null
                    ? new("HMI_TAG_ADDRESS_ADVICE", "warn", candidate.File, path,
                        $"信号「{mapping.Tag.Id}」。{reservation}")
                    : advice with { Message = advice.Message + reservation };
            }
            else if (advice is null && mapping.FunctionCode is 3 or 4)
                advice = new("HMI_TAG_ADDRESS_ADVICE", "warn", candidate.File, path,
                    $"信号「{mapping.Tag.Id}」使用 {mapping.Width} 个寄存器。请对照设备手册核对偏移、数量和字节顺序。");
            if (advice is not null) results.Add(advice);
        }
    }
}
