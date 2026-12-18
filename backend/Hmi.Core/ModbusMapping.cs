using System.Text.Json;

namespace Hmi.Core;

/// <summary>The address facts shared by point-table validation and offline read planning.</summary>
public sealed class ModbusMapping
{
    private ModbusMapping(int index, TagDefinition tag, ModbusAddress address, bool hasByteOrder, bool modbusDevice)
    {
        Index = index;
        Tag = tag;
        Address = address;
        HasByteOrder = hasByteOrder;
        FunctionCode = address.Area switch
        {
            "coil" => 1,
            "discreteInput" => 2,
            "holdingRegister" => 3,
            "inputRegister" => 4,
            _ => 0
        };
        IsReservation = FunctionCode is 3 or 4 && address.RawType is null && !modbusDevice;
        RawType = FunctionCode switch
        {
            1 or 2 => "bool",
            3 or 4 => address.RawType ?? tag.DataType,
            _ => null
        };
        Width = FunctionCode is 1 or 2 ? 1 : RegisterWidth(RawType);
    }

    public int Index { get; }
    public TagDefinition Tag { get; }
    public ModbusAddress Address { get; }
    public bool HasByteOrder { get; }
    public bool IsReservation { get; }
    public byte FunctionCode { get; }
    public string? RawType { get; }
    public int Width { get; }
    private string Path => $"/tags/{Index}/address/modbus";

    // The start is explicit even when the remaining span is unknown. Preserve existing
    // same-start warnings for reserved addresses without assuming a double-word tail.
    private int OccupiedEnd => Address.Offset + (IsReservation ? 1 : Math.Max(1, Width)) - 1;

    public static IEnumerable<ModbusMapping> FromCatalog(ProjectFile<TagCatalog> catalog)
    {
        var devices = catalog.Data.Devices.Where(device => device.Protocol is "modbus-tcp" or "modbus-rtu")
            .Select(device => device.Id).ToHashSet(StringComparer.Ordinal);
        var rawTags = catalog.Json.ValueKind == JsonValueKind.Object &&
            catalog.Json.TryGetProperty("tags", out var tags) && tags.ValueKind == JsonValueKind.Array
            ? tags.EnumerateArray() : default;
        for (var index = 0; index < catalog.Data.Tags.Count; index++)
        {
            var hasRawTag = rawTags.MoveNext();
            var tag = catalog.Data.Tags[index];
            if (tag.Address?.Modbus is not { } address) continue;
            var hasByteOrder = hasRawTag &&
                Property(rawTags.Current, "address", out var item) &&
                Property(item, "modbus", out var modbus) && Property(modbus, "byteOrder", out var order) &&
                order.ValueKind == JsonValueKind.String && order.GetString() == address.ByteOrder;
            yield return new(index, tag, address, hasByteOrder, devices.Contains(tag.DeviceId));
        }

        static bool Property(JsonElement element, string name, out JsonElement value)
        {
            value = default;
            return element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out value);
        }
    }

    public IEnumerable<Diagnostic> AddressErrors(string file)
    {
        if (FunctionCode == 0)
            yield return Error("area", "请选择有效的 Modbus 区域。");
        if (Address.Offset is < 0 or > ushort.MaxValue)
            yield return Error("offset", "起始偏移须在 0 到 65535 之间。");
        else if (OccupiedEnd > ushort.MaxValue)
            yield return Error("offset", $"占用范围 {Address.Offset}–{OccupiedEnd} 超过末地址 65535。");
        if (Address.Scale == 0 || !double.IsFinite(Address.Scale))
            yield return Error("scale", "比例须为非零有限数。");
        if (!double.IsFinite(Address.Bias))
            yield return Error("bias", "偏置须为有限数。");
        if (Address.ByteOrder is not ("ABCD" or "BADC" or "CDAB" or "DCBA"))
            yield return Error("byteOrder", "字节顺序须为 ABCD、BADC、CDAB 或 DCBA。");
        if (Address.WriteFunc is not (null or "fc05" or "fc06" or "fc16") ||
            Address.WriteFunc == "fc05" && FunctionCode != 1 ||
            Address.WriteFunc is "fc06" or "fc16" && FunctionCode != 3)
            yield return Error("writeFunc", "写功能码与 Modbus 区域不匹配。");
        if (Address.RawType is { } rawType && (FunctionCode is not (3 or 4) || RegisterWidth(rawType) == 0))
            yield return Error("rawType", "只有寄存器区可设置原始类型，允许 int16、uint16、int32、uint32、float32。");
        if (FunctionCode is 1 or 2)
        {
            if (Tag.DataType != "bool")
                yield return Diagnostic.Error("HMI011", file, $"/tags/{Index}/dataType",
                    $"信号「{Tag.Id}」的 Modbus 数字量区只接受 bool。");
            if (Address.Scale != 1 && Address.Scale != 0 && double.IsFinite(Address.Scale))
                yield return Error("scale", "数字量区的比例须为 1。");
            if (Address.Bias != 0 && double.IsFinite(Address.Bias))
                yield return Error("bias", "数字量区的偏置须为 0。");
        }

        Diagnostic Error(string field, string message) =>
            Diagnostic.Error("HMI011", file, $"{Path}/{field}", $"信号「{Tag.Id}」。{message}");
    }

    public Diagnostic? ReadAdvice(string file)
    {
        if (FunctionCode is not (3 or 4)) return null;
        if (Tag.DataType is "bool" or "string")
            return new("HMI_TAG_ADDRESS_ADVICE", "warn", file, $"/tags/{Index}/dataType",
                $"信号「{Tag.Id}」。寄存器数值无法直接用于 {Tag.DataType} 类型的信号。");
        if (Width == 0)
            return Advice("rawType", "请明确设备使用的寄存器原始类型。");
        if (Width == 2 && !HasByteOrder)
            return Advice("byteOrder", "此值占用两个寄存器，请明确填写字节顺序。");
        return null;

        Diagnostic Advice(string field, string message) =>
            new("HMI_TAG_ADDRESS_ADVICE", "warn", file, $"{Path}/{field}", $"信号「{Tag.Id}」。{message}");
    }

    public static IEnumerable<(ModbusMapping First, ModbusMapping Second, Diagnostic Diagnostic)> FindOverlaps(
        IEnumerable<ModbusMapping> mappings, string file)
    {
        var groups = mappings.Where(mapping => mapping.FunctionCode != 0 &&
            mapping.Address.Offset is >= 0 and <= ushort.MaxValue)
            .GroupBy(mapping => (mapping.Tag.DeviceId, mapping.Address.Area));
        foreach (var group in groups)
        {
            ModbusMapping? furthest = null;
            foreach (var current in group.OrderBy(mapping => mapping.Address.Offset))
            {
                // Comparing with the furthest end identifies every affected point, including chains.
                // A single witness per point avoids a quadratic number of warnings for one address.
                if (furthest is not null && furthest.OccupiedEnd >= current.Address.Offset)
                {
                    var end = Math.Min(furthest.OccupiedEnd, current.OccupiedEnd);
                    yield return (furthest, current, new("HMI013", "warn", file, current.Path,
                        $"设备「{group.Key.DeviceId}」的 {group.Key.Area} 区，信号「{furthest.Tag.Id}」（{furthest.Path}）" +
                        $"与「{current.Tag.Id}」（{current.Path}）在偏移 {current.Address.Offset}–{end} 重叠。"));
                }
                if (furthest is null || current.OccupiedEnd > furthest.OccupiedEnd) furthest = current;
            }
        }
    }

    internal static int RegisterWidth(string? type) => type switch
    {
        "int16" or "uint16" => 1,
        "int32" or "uint32" or "float32" => 2,
        _ => 0
    };
}

// The endpoint owns the write lock. The station and area identify distinct address
// spaces behind a Modbus gateway. A double word occupies two independent cells.
public readonly record struct PhysicalTarget(string Endpoint, string Area, int Offset, int Width)
{
    public static PhysicalTarget? Resolve(DeviceDefinition? device, TagDefinition tag, string? localAmsNetId)
    {
        if (device is { Protocol: "beckhoff-ads", Ads: { } ads } && tag.Address?.Ads is { } symbol)
        {
            var netId = ads.AmsNetId == "127.0.0.1.1.1" || ads.AmsNetId == localAmsNetId ? "local" : ads.AmsNetId;
            return new($"ads/{netId}:{ads.AdsPort}", ProjectValidator.TrimBlankText(symbol.SymbolPath).ToUpperInvariant(), 0, 1);
        }
        if (device is { Protocol: "modbus-tcp", Modbus: { Host: { } host, Port: { } port } mb } &&
            tag.Address?.Modbus is { } address && System.Net.IPAddress.TryParse(host, out var ip))
        {
            var width = address.Area is "coil" or "discreteInput" ? 1 :
                Math.Max(1, ModbusMapping.RegisterWidth(address.RawType ?? tag.DataType));
            return new($"modbus/{ip}:{port}", $"{mb.UnitId}/{address.Area}", address.Offset, width);
        }
        return null;
    }

    public bool Overlaps(PhysicalTarget other) => Endpoint == other.Endpoint && Area == other.Area &&
        Offset < other.Offset + other.Width && other.Offset < Offset + Width;

    public IEnumerable<PhysicalTarget> Cells()
    {
        yield return this with { Width = 1 };
        if (Width == 2) yield return this with { Offset = Offset + 1, Width = 1 };
    }
}
