using System.Globalization;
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

    // Check the numeric parts of absolute addresses only when their notation identifies the parts.
    // The CPU's address space and the encoding of an engineering value are project-specific.
    private static readonly Regex S7AbsoluteAddress = new(
        @"\A(?:%?DB(?<block>[+-]?[0-9]+)\.DB(?<dbWidth>[XBWD])(?<dbOffset>[0-9.+-]*)|%?[IQM](?<ioWidth>[BWD]?)(?<ioOffset>[+-]?[0-9][0-9.+-]*))\z",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase | RegexOptions.NonBacktracking);

    private static void CheckCandidateAddresses(ProjectFile<TagCatalog> candidate,
        Dictionary<string, TagDefinition> previous, List<Diagnostic> results, bool includeAdvice, CancellationToken ct)
    {
        for (var index = 0; index < candidate.Data.Tags.Count; index++)
        {
            ct.ThrowIfCancellationRequested();
            var tag = candidate.Data.Tags[index];
            previous.TryGetValue(tag.Id, out var oldTag);
            var s7 = tag.Address?.S7?.Spec;
            if (s7 is not null && !string.Equals(s7.Trim(), oldTag?.Address?.S7?.Spec.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                var spec = s7.Trim();
                var match = S7AbsoluteAddress.Match(spec);
                // An unprefixed memory word such as M10 can also be a symbol. Require a bit
                // separator for this short form before enforcing absolute bit address syntax.
                if (match.Success && (match.Groups["block"].Success || match.Groups["ioWidth"].Length > 0 ||
                    spec.StartsWith('%') || spec.Contains('.')))
                {
                    var block = match.Groups["block"];
                    var width = block.Success ? match.Groups["dbWidth"].Value : match.Groups["ioWidth"].Value;
                    var offset = block.Success ? match.Groups["dbOffset"].Value : match.Groups["ioOffset"].Value;
                    var parts = offset.Split('.', 3);
                    var bitAddress = width.Length == 0 || width.Equals("X", StringComparison.OrdinalIgnoreCase);
                    var validSuffix = bitAddress
                        ? parts.Length == 2 && uint.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var bit) && bit <= 7
                        : parts.Length == 1;
                    if ((block.Success && !IsNumber(block.Value)) || !IsNumber(parts[0]) ||
                        !validSuffix)
                        Add("HMI011", "error", "s7/spec",
                            "请检查 S7 地址的数字。数据块编号和字节偏移应为非负整数，位地址的最后一段应在 0 到 7 之间，例如 DB1.DBX0.3。");
                    else if (includeAdvice && !bitAddress)
                        Add("HMI_TAG_ADDRESS_ADVICE", "warn", "s7/spec",
                            "请对照 PLC 点表核对字节宽度和数值编码。保留表格提供的地址。");
                }
                else if (spec.Length == 0)
                    Add("HMI011", "error", "s7/spec", "请填写 S7 地址，或移除这项地址配置。");
                else if (includeAdvice)
                    Add("HMI_TAG_ADDRESS_ADVICE", "warn", "s7/spec",
                        "无法从地址文字确认 S7 地址的格式。请对照 PLC 点表核对。");
            }
            void Add(string code, string severity, string field, string message) =>
                results.Add(new(code, severity, candidate.File, $"/tags/{index}/address/{field}", $"信号「{tag.Id}」。{message}"));
        }

        static bool IsNumber(string number) => uint.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out _);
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
