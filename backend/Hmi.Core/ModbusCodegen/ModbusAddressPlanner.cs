using System.Text.Json;

namespace Hmi.Core.ModbusCodegen;

/// <summary>Deterministic, in-memory Modbus address planner. Never writes files or opens devices.</summary>
public static class ModbusAddressPlanner
{
    public const string BeckhoffPreset = "beckhoff-tf6250";
    public const string GenericPreset = "generic-zero";

    private static readonly string[] ByteOrders = ["ABCD", "BADC", "CDAB", "DCBA"];

    public static ModbusPlanResponse Plan(ModbusPlanRequest request) =>
        Plan(ModbusCodegenSupport.ParseCatalog(request.Catalog), request);

    public static ModbusPlanResponse Plan(JsonElement catalog, ModbusPlanRequest request) =>
        Plan(ModbusCodegenSupport.ParseCatalog(catalog), request);

    public static ModbusPlanResponse Plan(TagCatalog catalog, ModbusPlanRequest request) =>
        Plan(ModbusCodegenSupport.AsProjectFile(catalog), request);

    public static ModbusPlanResponse Build(ProjectFile<TagCatalog> catalog, ModbusPlanRequest request) =>
        Plan(catalog, request);

    public static ModbusPlanResponse Build(TagCatalog catalog, ModbusPlanRequest request) =>
        Plan(catalog, request);

    public static ModbusPlanResponse Plan(ProjectFile<TagCatalog> catalog, ModbusPlanRequest request)
    {
        var options = ResolveOptions(request);
        var device = ModbusCodegenSupport.RequireModbusDevice(catalog, request.DeviceId, "Modbus 地址规划");
        var file = catalog.File;
        var tags = catalog.Data.Tags;
        var originalMappings = ModbusMapping.FromCatalog(catalog).ToList();
        var originalByIndex = originalMappings.ToDictionary(mapping => mapping.Index);
        var targetIndices = Enumerable.Range(0, tags.Count)
            .Where(index => tags[index].DeviceId == device.Id).ToArray();
        var specs = new Dictionary<int, TagSpec?>();
        var specReasons = new Dictionary<int, string>();
        foreach (var index in targetIndices)
        {
            var tag = tags[index];
            var spec = TryBuildSpec(tag, tag.Address?.Modbus, options, out var reason);
            specs[index] = spec;
            if (spec is null) specReasons[index] = reason;
        }

        var areas = new Dictionary<string, AreaState>(StringComparer.Ordinal)
        {
            ["coil"] = new("coil", options.BaseOffset),
            ["discreteInput"] = new("discreteInput", options.BaseOffset),
            ["holdingRegister"] = new("holdingRegister", options.BaseOffset),
            ["inputRegister"] = new("inputRegister", options.BaseOffset)
        };
        foreach (var index in targetIndices)
        {
            var tag = tags[index];
            if (tag.Address?.Modbus is not { } address) continue;
            // In unmappedOnly every existing address stays untouched; in repackAll only
            // skipped tags keep their existing address, so those ranges remain reserved.
            if (options.Scope == "repackAll" && specs[index] is not null) continue;
            if (!originalByIndex.TryGetValue(index, out var mapping)) continue;
            AddExistingOccupancy(mapping, areas, address);
        }

        var items = new List<ModbusPlanItem>();
        var warnings = new List<string>();
        var errors = new List<string>();
        var updatedTags = tags.ToArray();
        var assignedCount = 0;
        var preservedCount = 0;
        var skippedCount = 0;
        var assignedIndices = new HashSet<int>();

        foreach (var index in targetIndices)
        {
            var tag = tags[index];
            var existing = tag.Address?.Modbus;
            var originalMapping = originalByIndex.GetValueOrDefault(index);
            var spec = specs[index];
            if (spec is null)
            {
                var reason = specReasons[index];
                skippedCount++;
                warnings.Add($"信号「{tag.Id}」已跳过：{reason}");
                items.Add(CreateItem(tag, originalMapping, "skipped", reason, existing, existing));
                continue;
            }

            if (options.Scope == "unmappedOnly" && existing is not null)
            {
                var preserveReason = ValidatePreserved(tag, existing, originalMapping, file);
                if (preserveReason is not null)
                {
                    skippedCount++;
                    warnings.Add($"信号「{tag.Id}」已跳过：{preserveReason}");
                    items.Add(CreateItem(tag, originalMapping, "skipped", preserveReason, existing, existing));
                    continue;
                }
                preservedCount++;
                items.Add(CreateItem(tag, originalMapping, "preserved", null, existing, existing));
                continue;
            }

            var state = areas[spec.Area];
            var assigned = Allocate(state, spec, options, out var allocationError);
            if (assigned is null)
            {
                errors.Add(allocationError);
                skippedCount++;
                warnings.Add($"信号「{tag.Id}」已跳过：{allocationError}");
                items.Add(CreateItem(tag, originalMapping, "skipped", allocationError, existing, existing));
                continue;
            }

            assignedCount++;
            assignedIndices.Add(index);
            var updatedTag = tag with
            {
                Address = (tag.Address ?? new TagAddress()) with { Modbus = assigned }
            };
            updatedTags[index] = updatedTag;
            var direction = DirectionOf(tag, assigned);
            items.Add(CreateItem(updatedTag, ModbusMapping.Create(index, updatedTag, assigned, true, true),
                "assigned", null, assigned, existing, direction));
        }

        var estimateMappings = new List<ModbusMapping>();
        foreach (var index in targetIndices)
        {
            var updatedTag = updatedTags[index];
            if (updatedTag.Address?.Modbus is not { } address) continue;
            if (assignedIndices.Contains(index))
                estimateMappings.Add(ModbusMapping.Create(index, updatedTag, address, true, true));
            else if (originalByIndex.TryGetValue(index, out var original))
                estimateMappings.Add(ModbusMapping.Create(index, updatedTag, address, original.HasByteOrder, true));
        }
        var blockCountEstimate = EstimateBlockCount(estimateMappings, file);

        return new(
            device.Id,
            options.Preset,
            options.BaseOffset,
            options.Mode,
            options.BoolMode,
            options.Scope,
            assignedCount,
            preservedCount,
            skippedCount,
            blockCountEstimate,
            items.AsReadOnly(),
            warnings.AsReadOnly(),
            errors.AsReadOnly(),
            updatedTags);
    }

    private static PlanOptions ResolveOptions(ModbusPlanRequest request)
    {
        var preset = (request.Preset ?? BeckhoffPreset).Trim().ToLowerInvariant();
        if (preset is not (BeckhoffPreset or GenericPreset))
            throw new ModbusCodegenRequestException($"不支持的 Modbus 预设模板「{request.Preset}」。");
        var mode = (request.Mode ?? "compact").Trim().ToLowerInvariant();
        if (mode is not ("compact" or "grouped"))
            throw new ModbusCodegenRequestException($"不支持的地址规划模式「{request.Mode}」。");
        var boolModeRaw = (request.BoolMode ?? "packBits").Trim();
        if (!boolModeRaw.Equals("packBits", StringComparison.OrdinalIgnoreCase) &&
            !boolModeRaw.Equals("bitArea", StringComparison.OrdinalIgnoreCase))
            throw new ModbusCodegenRequestException($"不支持的布尔点位分配方式「{request.BoolMode}」。");
        var boolMode = boolModeRaw.Equals("bitArea", StringComparison.OrdinalIgnoreCase) ? "bitArea" : "packBits";
        var scopeRaw = (request.Scope ?? "unmappedOnly").Trim();
        if (!scopeRaw.Equals("unmappedOnly", StringComparison.OrdinalIgnoreCase) &&
            !scopeRaw.Equals("repackAll", StringComparison.OrdinalIgnoreCase))
            throw new ModbusCodegenRequestException($"不支持的地址规划范围「{request.Scope}」。");
        var scope = scopeRaw.Equals("repackAll", StringComparison.OrdinalIgnoreCase) ? "repackAll" : "unmappedOnly";
        var defaultBase = preset == BeckhoffPreset ? 32768 : 0;
        var baseOffset = request.BaseOffset ?? defaultBase;
        if (baseOffset is < 0 or > 65535)
            throw new ModbusCodegenRequestException("起始偏移 baseOffset 须在 0 到 65535 之间。");
        var groupGap = request.GroupGap ?? 10;
        if (groupGap is < 0 or > 65535)
            throw new ModbusCodegenRequestException("分组间隔 groupGap 须在 0 到 65535 之间。");
        var default16 = "ABCD";
        var default32 = preset == BeckhoffPreset ? "CDAB" : "ABCD";
        var order16 = NormalizeByteOrder(request.WordByteOrder16 ?? default16, "wordByteOrder16");
        var order32 = NormalizeByteOrder(request.WordByteOrder32 ?? default32, "wordByteOrder32");
        return new(preset, baseOffset, mode, boolMode, scope, groupGap, order16, order32);
    }

    private static string NormalizeByteOrder(string value, string field)
    {
        var normalized = value.Trim().ToUpperInvariant();
        if (!ByteOrders.Contains(normalized, StringComparer.Ordinal))
            throw new ModbusCodegenRequestException($"{field} 须为 ABCD、BADC、CDAB 或 DCBA。");
        return normalized;
    }

    private static TagSpec? TryBuildSpec(TagDefinition tag, ModbusAddress? existing, PlanOptions options,
        out string reason)
    {
        reason = "";
        var writable = tag.Access is "rw" or "wo" || tag.AllowWrite == true;
        switch (tag.DataType)
        {
            case "string":
                reason = "Modbus 不支持 string 类型，未静默截断。";
                return null;
            case "bool":
                if (writable)
                    return new(tag, "coil", 1, null, "ABCD", 1, 0, "fc05", false, false, true);
                if (options.BoolMode == "packBits")
                    return new(tag, "inputRegister", 1, "uint16", options.WordByteOrder16, 1, 0, null, true, false, false);
                return new(tag, "discreteInput", 1, null, "ABCD", 1, 0, null, false, false, true);
            case "int16":
            case "uint16":
            case "int32":
            case "uint32":
            case "float32":
            {
                var rawType = existing?.RawType is { } existingRaw && ModbusMapping.RegisterWidth(existingRaw) > 0
                    ? existingRaw
                    : tag.DataType;
                var width = ModbusMapping.RegisterWidth(rawType);
                var area = writable ? "holdingRegister" : "inputRegister";
                var order = width == 1 ? options.WordByteOrder16 : options.WordByteOrder32;
                var scale = existing is { Scale: not 0 } && double.IsFinite(existing.Scale) ? existing.Scale : 1;
                var bias = existing is not null && double.IsFinite(existing.Bias) ? existing.Bias : 0;
                var writeFunc = writable ? width == 1 ? "fc06" : "fc16" : null;
                return new(tag, area, width, rawType, order, scale, bias, writeFunc, false, true, false);
            }
            case "float64":
            {
                if (existing?.RawType is not ("int16" or "uint16" or "int32" or "uint32" or "float32"))
                {
                    reason = "float64 未显式指定 16/32 位 rawType（int16、uint16、int32、uint32、float32），未静默截断。";
                    return null;
                }
                var width = ModbusMapping.RegisterWidth(existing.RawType);
                var area = writable ? "holdingRegister" : "inputRegister";
                var order = width == 1 ? options.WordByteOrder16 : options.WordByteOrder32;
                var scale = existing.Scale != 0 && double.IsFinite(existing.Scale) ? existing.Scale : 1;
                var bias = double.IsFinite(existing.Bias) ? existing.Bias : 0;
                var writeFunc = writable ? width == 1 ? "fc06" : "fc16" : null;
                return new(tag, area, width, existing.RawType, order, scale, bias, writeFunc, false, false, false);
            }
            default:
                reason = $"不支持的数据类型 {tag.DataType}。";
                return null;
        }
    }

    private static string? ValidatePreserved(TagDefinition tag, ModbusAddress existing, ModbusMapping? mapping,
        string file)
    {
        if (mapping is null) return "无法解析现有 Modbus 地址。";
        var errors = mapping.AddressErrors(file).ToArray();
        if (errors.Length > 0) return errors[0].Message;
        if (mapping.FunctionCode is 3 or 4 && tag.DataType == "bool" && !mapping.IsRegisterBit)
            return "寄存器区 bool 未配置 bitOffset。";
        if (mapping.FunctionCode is 3 or 4 && mapping.Width == 0 && !mapping.IsRegisterBit)
            return "寄存器原始类型无法确定读取宽度。";
        if (existing.Offset is < 0 or > 65535) return "起始偏移须在 0 到 65535 之间。";
        return null;
    }

    private static ModbusAddress? Allocate(AreaState state, TagSpec spec, PlanOptions options, out string error)
    {
        error = "";
        ApplyGroup(state, spec, options);
        if (spec.IsBitArea)
        {
            if (!FindFree(state, state.Cursor, 1, out var bitOffset))
            {
                error = $"地址空间不足：信号「{spec.Tag.Id}」无法在 {spec.Area} 区分配地址（超出 65535）。";
                return null;
            }
            AddOccupied(state, bitOffset, bitOffset);
            state.Cursor = Math.Max(state.Cursor, bitOffset + 1);
            return new ModbusAddress(spec.Area, bitOffset, spec.ByteOrder, 1, 0, spec.WriteFunc)
            {
                RawType = spec.RawType,
                BitOffset = null
            };
        }

        if (spec.PackBits)
        {
            if (state.ActiveBitWord is { } active && state.ActiveBitCount < 16)
            {
                var bit = state.ActiveBitCount++;
                return new ModbusAddress(spec.Area, active, spec.ByteOrder, 1, 0, null)
                {
                    RawType = spec.RawType,
                    BitOffset = bit
                };
            }
            if (!FindFree(state, state.Cursor, 1, out var wordOffset))
            {
                error = $"地址空间不足：信号「{spec.Tag.Id}」无法在 {spec.Area} 区开启新的状态字（超出 65535）。";
                return null;
            }
            AddOccupied(state, wordOffset, wordOffset);
            state.ActiveBitWord = wordOffset;
            state.ActiveBitCount = 1;
            state.Cursor = Math.Max(state.Cursor, wordOffset + 1);
            return new ModbusAddress(spec.Area, wordOffset, spec.ByteOrder, 1, 0, null)
            {
                RawType = spec.RawType,
                BitOffset = 0
            };
        }

        if (!FindFree(state, state.Cursor, spec.Width, out var offset))
        {
            error = $"地址空间不足：信号「{spec.Tag.Id}」无法在 {spec.Area} 区分配 {spec.Width} 个寄存器（超出 65535）。";
            return null;
        }
        AddOccupied(state, offset, offset + spec.Width - 1);
        state.Cursor = Math.Max(state.Cursor, offset + spec.Width);
        return new ModbusAddress(spec.Area, offset, spec.ByteOrder, spec.Scale, spec.Bias, spec.WriteFunc)
        {
            RawType = spec.RawType,
            BitOffset = null
        };
    }

    private static void ApplyGroup(AreaState state, TagSpec spec, PlanOptions options)
    {
        var group = spec.Tag.Group ?? "";
        if (options.Mode == "grouped" && state.HasGroup && !string.Equals(state.LastGroup, group, StringComparison.Ordinal))
        {
            state.ActiveBitWord = null;
            state.ActiveBitCount = 0;
            state.Cursor += options.GroupGap;
        }
        state.HasGroup = true;
        state.LastGroup = group;
    }

    private static bool FindFree(AreaState state, int start, int width, out int offset)
    {
        var candidate = Math.Max(start, 0);
        while (candidate + width - 1 <= 65535)
        {
            var moved = false;
            foreach (var (intervalStart, intervalEnd) in state.Occupied)
            {
                if (intervalEnd < candidate) continue;
                if (intervalStart > candidate + width - 1) break;
                candidate = intervalEnd + 1;
                moved = true;
                break;
            }
            if (!moved)
            {
                offset = candidate;
                return true;
            }
        }
        offset = 0;
        return false;
    }

    private static void AddExistingOccupancy(ModbusMapping mapping, Dictionary<string, AreaState> areas,
        ModbusAddress address)
    {
        if (mapping.FunctionCode == 0 || address.Offset is < 0 or > 65535) return;
        if (!areas.TryGetValue(address.Area, out var state)) return;
        if (mapping.IsRegisterBit || mapping.FunctionCode is 1 or 2)
        {
            AddOccupied(state, address.Offset, address.Offset);
            return;
        }
        var width = mapping.IsReservation ? 1 : Math.Max(1, mapping.Width);
        AddOccupied(state, address.Offset, Math.Min(65535, address.Offset + width - 1));
    }

    private static void AddOccupied(AreaState state, int start, int end)
    {
        if (start < 0) start = 0;
        if (end > 65535) end = 65535;
        if (end < start) return;
        var intervals = state.Occupied;
        intervals.Add((start, end));
        intervals.Sort(static (left, right) =>
            left.Start != right.Start ? left.Start.CompareTo(right.Start) : left.End.CompareTo(right.End));
        var merged = new List<(int Start, int End)>(intervals.Count);
        foreach (var interval in intervals)
        {
            if (merged.Count > 0 && interval.Start <= merged[^1].End + 1)
            {
                var previous = merged[^1];
                merged[^1] = (previous.Start, Math.Max(previous.End, interval.End));
            }
            else
            {
                merged.Add(interval);
            }
        }
        intervals.Clear();
        intervals.AddRange(merged);
    }

    private static ModbusPlanItem CreateItem(TagDefinition tag, ModbusMapping? mapping, string status, string? reason,
        ModbusAddress? address, ModbusAddress? previous, string? direction = null)
    {
        int? width = null;
        if (address is not null)
        {
            if (address.Area is "coil" or "discreteInput" || address.BitOffset is >= 0 and <= 15)
                width = 1;
            else
            {
                var computed = ModbusMapping.RegisterWidth(address.RawType ?? tag.DataType);
                width = computed > 0 ? computed : mapping?.Width;
            }
        }
        else if (mapping is not null)
        {
            width = mapping.Width;
        }
        direction ??= DirectionOf(tag, address);
        return new(
            tag.Id,
            tag.Name,
            tag.Group,
            tag.DataType,
            tag.Access,
            tag.AllowWrite == true,
            status,
            reason,
            address,
            previous,
            width,
            address?.Area,
            address?.Offset,
            address?.BitOffset,
            address?.RawType ?? mapping?.RawType,
            address?.WriteFunc,
            address?.ByteOrder,
            direction);
    }

    private static string DirectionOf(TagDefinition tag, ModbusAddress? address)
    {
        if (address?.BitOffset is not null) return "plcToModbus";
        var writable = tag.Access is "rw" or "wo" || tag.AllowWrite == true;
        return writable && address?.Area is "coil" or "holdingRegister" ? "hmiToPlc" : "plcToModbus";
    }

    private static int EstimateBlockCount(IReadOnlyList<ModbusMapping> mappings, string file)
    {
        var conflicts = new HashSet<int>();
        foreach (var (first, second, _) in ModbusMapping.FindOverlaps(mappings, file))
        {
            conflicts.Add(first.Index);
            conflicts.Add(second.Index);
        }
        var readable = new List<ModbusMapping>();
        foreach (var mapping in mappings)
        {
            if (conflicts.Contains(mapping.Index)) continue;
            if (mapping.Tag.Access is not ("ro" or "rw")) continue;
            if (mapping.AddressErrors(file).Any()) continue;
            if (mapping.ReadAdvice(file) is not null) continue;
            readable.Add(mapping);
        }

        var blocks = 0;
        foreach (var area in readable.GroupBy(mapping => mapping.FunctionCode))
        {
            var limit = area.Key is 1 or 2 ? 2000 : 125;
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
                    blocks++;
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
            if (pending.Count != 0) blocks++;
        }
        return blocks;
    }

    private sealed record PlanOptions(string Preset, int BaseOffset, string Mode, string BoolMode, string Scope,
        int GroupGap, string WordByteOrder16, string WordByteOrder32);

    private sealed record TagSpec(TagDefinition Tag, string Area, int Width, string? RawType, string ByteOrder,
        double Scale, double Bias, string? WriteFunc, bool PackBits, bool Numeric, bool IsBitArea);

    private sealed class AreaState(string area, int baseOffset)
    {
        public string Area { get; } = area;
        public int Cursor { get; set; } = baseOffset;
        public int? ActiveBitWord { get; set; }
        public int ActiveBitCount { get; set; }
        public bool HasGroup { get; set; }
        public string? LastGroup { get; set; }
        public List<(int Start, int End)> Occupied { get; } = [];
    }
}
