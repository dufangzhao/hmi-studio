using Hmi.Core;

namespace Hmi.Runtime.Modbus;

public sealed record ModbusPlanIssue(string DeviceId, string? TagId, Diagnostic Diagnostic);

public sealed class ModbusReadBlock
{
    internal ModbusReadBlock(DeviceDefinition device, IReadOnlyList<ModbusMapping> mappings, string file)
    {
        Device = device;
        Mappings = mappings;
        File = file;
        Area = mappings[0].Address.Area;
        FunctionCode = mappings[0].FunctionCode;
        Start = (ushort)mappings[0].Address.Offset;
        Quantity = (ushort)(mappings.Max(mapping => mapping.Address.Offset + mapping.Width) - Start);
    }

    public DeviceDefinition Device { get; }
    public string Area { get; }
    public byte FunctionCode { get; }
    public ushort Start { get; }
    public ushort Quantity { get; }
    public bool IsBitArea => FunctionCode is 1 or 2;
    public int DataByteCount => IsBitArea ? (Quantity + 7) / 8 : Quantity * 2;
    public IEnumerable<string> TagIds => Mappings.Select(mapping => mapping.Tag.Id);
    internal string File { get; }
    internal IReadOnlyList<ModbusMapping> Mappings { get; }
}

/// <summary>Offline plan for a parsed point table. Build from a fresh snapshot after each configuration change.</summary>
public sealed class ModbusReadPlan
{
    private ModbusReadPlan(List<ModbusReadBlock> blocks, List<ModbusPlanIssue> issues)
    {
        Blocks = blocks.AsReadOnly();
        Issues = issues.AsReadOnly();
    }

    public IReadOnlyList<ModbusReadBlock> Blocks { get; }
    public IReadOnlyList<ModbusPlanIssue> Issues { get; }

    /// <summary>
    /// Uses the original JSON to determine whether a double-word byte order was specified.
    /// The caller applies the project mode and device connection permissions before using any block.
    /// A device without blocks has nothing to poll.
    /// </summary>
    public static ModbusReadPlan Build(ProjectFile<TagCatalog> catalog)
    {
        var file = catalog.File;
        var issues = new List<ModbusPlanIssue>();
        var devices = new Dictionary<string, DeviceDefinition>(StringComparer.Ordinal);
        foreach (var group in catalog.Data.Devices.Select((device, index) => (device, index)).GroupBy(item => item.device.Id))
        {
            var tcp = group.Where(item => item.device is { Enabled: true, Protocol: "modbus-tcp" }).ToArray();
            if (tcp.Length == 0) continue;
            foreach (var (device, index) in tcp)
            {
                if (group.Count() != 1)
                    issues.Add(new(device.Id, null, Diagnostic.Error("HMI003", file, $"/devices/{index}/id",
                        $"设备编号「{device.Id}」重复。")));
                else
                    devices.Add(device.Id, device);
            }
        }

        // Check occupancy before dropping write-only, unconfirmed and otherwise invalid points.
        // Such a point can still occupy a register that another point is configured to read.
        var mappings = ModbusMapping.FromCatalog(catalog).Where(mapping => devices.ContainsKey(mapping.Tag.DeviceId))
            .ToDictionary(mapping => mapping.Index);
        var conflicts = new HashSet<int>();
        foreach (var (first, second, diagnostic) in ModbusMapping.FindOverlaps(mappings.Values, file))
        {
            conflicts.Add(first.Index);
            conflicts.Add(second.Index);
            issues.Add(new(first.Tag.DeviceId, first.Tag.Id,
                diagnostic with { Path = $"/tags/{first.Index}/address/modbus" }));
            issues.Add(new(second.Tag.DeviceId, second.Tag.Id, diagnostic));
        }

        var duplicateIds = catalog.Data.Tags.GroupBy(tag => tag.Id).Where(group => group.Count() > 1)
            .Select(group => group.Key).ToHashSet(StringComparer.Ordinal);
        var readable = new List<ModbusMapping>();
        for (var index = 0; index < catalog.Data.Tags.Count; index++)
        {
            var tag = catalog.Data.Tags[index];
            if (!tag.UsesSource) continue;
            if (!devices.ContainsKey(tag.DeviceId) || tag.Access is not ("ro" or "rw")) continue;
            if (duplicateIds.Contains(tag.Id))
            {
                issues.Add(new(tag.DeviceId, tag.Id,
                    Diagnostic.Error("HMI003", file, $"/tags/{index}/id", $"信号编号「{tag.Id}」重复。")));
                continue;
            }
            if (!mappings.TryGetValue(index, out var mapping))
            {
                issues.Add(new(tag.DeviceId, tag.Id, new("HMI_TAG_ADDRESS_ADVICE", "warn", file,
                    $"/tags/{index}/address/modbus", $"信号「{tag.Id}」尚未填写 Modbus 地址。")));
                continue;
            }
            var errors = mapping.AddressErrors(file).ToArray();
            foreach (var error in errors) issues.Add(new(tag.DeviceId, tag.Id, error));
            if (errors.Length != 0 || conflicts.Contains(index)) continue;
            if (mapping.ReadAdvice(file) is { } advice)
                issues.Add(new(tag.DeviceId, tag.Id, advice));
            else
                readable.Add(mapping);
        }

        var blocks = new List<ModbusReadBlock>();
        foreach (var area in readable.GroupBy(mapping => (mapping.Tag.DeviceId, mapping.FunctionCode)))
        {
            var device = devices[area.Key.DeviceId];
            var limit = area.Key.FunctionCode is 1 or 2 ? 2000 : 125;
            var pending = new List<ModbusMapping>();
            var nextOffset = 0;
            foreach (var mapping in area
                .OrderBy(item => item.Address.Offset)
                .ThenBy(item => item.Address.BitOffset ?? -1))
            {
                var end = mapping.Address.Offset + mapping.Width;
                if (pending.Count != 0 &&
                    (mapping.Address.Offset > nextOffset ||
                     Math.Max(nextOffset, end) - pending[0].Address.Offset > limit))
                {
                    blocks.Add(new(device, pending.AsReadOnly(), file));
                    pending = [];
                    nextOffset = end;
                }
                else if (pending.Count == 0)
                {
                    nextOffset = end;
                }
                else
                {
                    nextOffset = Math.Max(nextOffset, end);
                }
                pending.Add(mapping);
            }
            blocks.Add(new(device, pending.AsReadOnly(), file));
        }
        return new(blocks, issues);
    }
}
