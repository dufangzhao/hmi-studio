using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Xml;

namespace Hmi.Core.ModbusCodegen;

/// <summary>Generates TwinCAT 3 GVL and Structured Text mapping code from a Modbus tag catalog.</summary>
public static class TwinCatModbusCodegen
{
    public const string DefaultGvlName = "GVL";
    public const string DefaultPouName = "PRG_ModbusMap";
    public const int DefaultBaseOffset = 32768;

    private static readonly HashSet<string> Reserved = new(
        """
        ACTION ADD AND ANY ANY_BIT ANY_DATE ANY_DERIVED ANY_ELEMENTARY ANY_INT ANY_MAGNITUDE ANY_NUM ANY_REAL ANY_STRING
        ANY_SIGNED ANY_UNSIGNED ARRAY AS AT BOOL BYTE BY CAL CASE CLASS CONFIGURATION CONSTANT CONTINUE DATE DATE_AND_TIME
        DINT DIV DO DT DWORD ELSE ELSIF END_ACTION END_CASE END_CLASS END_CONFIGURATION END_FOR END_FUNCTION
        END_FUNCTION_BLOCK END_IF END_INTERFACE END_METHOD END_NAMESPACE END_PROGRAM END_PROPERTY END_REPEAT END_RESOURCE
        END_STEP END_STRUCT END_TRANSITION END_TYPE END_UNION END_VAR END_WHILE EXIT EXTENDS FALSE FINAL FOR F_EDGE
        FUNCTION FUNCTION_BLOCK GET IF IMPLEMENTS INITIAL_STEP INT INTERFACE INTERNAL JUMP LDATE LDATE_AND_TIME LDT LINT
        LREAL LTIME LTIME_OF_DAY LTOD LWORD METHOD MOD MUL NAMESPACE NEW NON_RETAIN NOT NULL OF ON OR
        OVERRIDE PERSISTENT POINTER PRIVATE PROGRAM PROPERTY PROTECTED PUBLIC READ_ONLY READ_WRITE REAL REFERENCE
        REPEAT RESOURCE RETAIN RETURN R_EDGE SINT SET STEP STRING STRUCT SUB SUPER TASK THEN THIS TIME TIME_OF_DAY TO TOD
        TRANSITION TRUE TYPE UDINT UINT ULINT UNION UNTIL USINT USING VAR VAR_ACCESS VAR_CONFIG VAR_EXTERNAL VAR_GLOBAL
        VAR_IN_OUT VAR_INPUT VAR_INST VAR_OUTPUT VAR_STAT VAR_TEMP WHILE WITH WORD WSTRING XOR
        """.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries), StringComparer.OrdinalIgnoreCase);

    public static ModbusCodegenResponse Generate(ModbusCodegenRequest request) =>
        Generate(ModbusCodegenSupport.ParseCatalog(request.Catalog), request);

    public static ModbusCodegenResponse Generate(JsonElement catalog, ModbusCodegenRequest request) =>
        Generate(ModbusCodegenSupport.ParseCatalog(catalog), request);

    public static ModbusCodegenResponse Generate(TagCatalog catalog, ModbusCodegenRequest request) =>
        Generate(ModbusCodegenSupport.AsProjectFile(catalog), request);

    public static ModbusCodegenResponse Codegen(ModbusCodegenRequest request) => Generate(request);

    public static ModbusCodegenResponse Codegen(ProjectFile<TagCatalog> catalog, ModbusCodegenRequest request) =>
        Generate(catalog, request);

    public static ModbusCodegenResponse Codegen(TagCatalog catalog, ModbusCodegenRequest request) =>
        Generate(catalog, request);

    public static ModbusCodegenResponse Build(ProjectFile<TagCatalog> catalog, ModbusCodegenRequest request) =>
        Generate(catalog, request);

    public static ModbusCodegenResponse Build(TagCatalog catalog, ModbusCodegenRequest request) =>
        Generate(catalog, request);

    public static ModbusCodegenResponse Generate(ProjectFile<TagCatalog> catalog, ModbusCodegenRequest request)
    {
        var device = ModbusCodegenSupport.RequireModbusDevice(catalog, request.DeviceId, "Modbus 代码生成");
        var gvlName = request.GvlName ?? DefaultGvlName;
        var pouName = request.PouName ?? DefaultPouName;
        ValidateTwinCatName(gvlName, "gvlName");
        ValidateTwinCatName(pouName, "pouName");
        var baseOffset = request.BaseOffset ?? DefaultBaseOffset;
        if (baseOffset is < 0 or > 65535)
            throw new ModbusCodegenRequestException("起始偏移 baseOffset 须在 0 到 65535 之间。");
        var sourcePrefix = request.SourcePrefix?.Trim() ?? "";
        if (sourcePrefix.Length > 0) ValidateSourcePrefix(sourcePrefix);
        var includeHeartbeat = request.IncludeHeartbeat ?? true;

        var file = catalog.File;
        var tags = catalog.Data.Tags;
        var originalMappings = ModbusMapping.FromCatalog(catalog).ToDictionary(mapping => mapping.Index);
        var targetIndices = Enumerable.Range(0, tags.Count)
            .Where(index => tags[index].DeviceId == device.Id).ToArray();
        var skipped = new List<ModbusCodegenSkipped>();
        var warnings = new List<string>();
        var candidates = new List<MappingWork>();

        foreach (var index in targetIndices)
        {
            var tag = tags[index];
            if (tag.Address?.Modbus is not { } address)
            {
                Skip(tag, "未配置 Modbus 地址。");
                continue;
            }
            if (!originalMappings.TryGetValue(index, out var mapping))
            {
                Skip(tag, "无法解析 Modbus 地址。");
                continue;
            }
            var errors = mapping.AddressErrors(file).ToArray();
            if (errors.Length > 0)
            {
                Skip(tag, errors[0].Message);
                continue;
            }
            if (mapping.FunctionCode == 0)
            {
                Skip(tag, "Modbus 区域无效。");
                continue;
            }
            if (tag.DataType == "string")
            {
                Skip(tag, "Modbus 代码生成不支持 string 类型。");
                continue;
            }
            if (mapping.FunctionCode is 3 or 4 && tag.DataType == "bool" && !mapping.IsRegisterBit)
            {
                Skip(tag, "寄存器区 bool 未配置 bitOffset。");
                continue;
            }
            if (mapping.FunctionCode is 3 or 4 && mapping.Width == 0 && !mapping.IsRegisterBit)
            {
                Skip(tag, "寄存器原始类型无法确定宽度。");
                continue;
            }
            if (address.Offset < baseOffset)
            {
                Skip(tag, $"地址 {address.Offset} 低于基址 {baseOffset}，无法映射到数组索引。");
                continue;
            }
            var width = mapping.IsRegisterBit || mapping.FunctionCode is 1 or 2 ? 1 : mapping.Width;
            if (address.Offset + width - 1 > 65535)
            {
                Skip(tag, $"地址 {address.Offset}–{address.Offset + width - 1} 超出 65535。");
                continue;
            }
            var isHeartbeat = device.Modbus?.Heartbeat is { } heartbeatConfig &&
                string.Equals(tag.Id, heartbeatConfig.TagId, StringComparison.Ordinal) &&
                tag.Access is "ro" or "rw";
            var work = BuildWork(mapping, tag, baseOffset, sourcePrefix, isHeartbeat);
            if (work is null)
            {
                Skip(tag, "不支持的 Modbus 点位类型。");
                continue;
            }
            candidates.Add(work);
        }

        var conflicts = new Dictionary<int, string>();
        foreach (var (first, second, diagnostic) in ModbusMapping.FindOverlaps(candidates.Select(work => work.Mapping), file))
        {
            warnings.Add(diagnostic.Message);
            conflicts.TryAdd(first.Index, second.Tag.Id);
            conflicts.TryAdd(second.Index, first.Tag.Id);
        }
        var works = new List<MappingWork>();
        foreach (var work in candidates)
        {
            if (conflicts.TryGetValue(work.Mapping.Index, out var other))
            {
                var reason = $"与信号「{other}」地址重叠，未生成映射代码。";
                Skip(work.Tag, reason);
                continue;
            }
            works.Add(work);
        }
        works.Sort(CompareWork);

        var bounds = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var work in works)
        {
            var lastIndex = work.Index + (work.IsBit || work.Mapping.FunctionCode is 1 or 2
                ? 0
                : Math.Max(1, work.Mapping.Width) - 1);
            if (!bounds.TryGetValue(work.ArrayName, out var current) || lastIndex > current)
                bounds[work.ArrayName] = lastIndex;
        }
        var arrayBounds = BuildArrayBounds(bounds, baseOffset);

        var temps = new TempScope();
        var mappingLines = new List<string>();
        string? lastArray = null;
        for (var position = 0; position < works.Count;)
        {
            var work = works[position];
            if (lastArray is not null && lastArray != work.ArrayName) mappingLines.Add("");
            lastArray = work.ArrayName;
            if (work.IsBit)
            {
                var group = new List<MappingWork>();
                while (position < works.Count && works[position].IsBit &&
                       works[position].ArrayName == work.ArrayName &&
                       works[position].Address.Offset == work.Address.Offset)
                {
                    group.Add(works[position]);
                    position++;
                }
                EmitBitGroup(mappingLines, temps, gvlName, group, warnings);
                continue;
            }
            EmitSingleMapping(mappingLines, temps, gvlName, work);
            position++;
        }

        ModbusCodegenHeartbeat? heartbeat = null;
        var topLines = new List<string>();
        if (device.Modbus?.Heartbeat is { } configuredHeartbeat)
        {
            var heartbeatTag = tags.FirstOrDefault(tag => tag.Id == configuredHeartbeat.TagId);
            string? problem = null;
            if (heartbeatTag is null)
                problem = $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」不存在";
            else if (heartbeatTag.DeviceId != device.Id)
                problem = $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」不属于设备「{SanitizeComment(device.Id)}」";
            else if (heartbeatTag.Access is not ("ro" or "rw"))
                problem = $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」不可读（access 须为 ro 或 rw）";
            else if (heartbeatTag.DataType == "string")
                problem = $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」为 string 类型，无法生成心跳递增或翻转语句";

            var heartbeatWork = heartbeatTag is null
                ? null
                : works.FirstOrDefault(work => work.Tag.Id == heartbeatTag.Id);
            if (problem is null && heartbeatWork is null)
            {
                var reason = skipped.LastOrDefault(item => item.TagId == configuredHeartbeat.TagId)?.Reason;
                problem = reason is null
                    ? $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」未生成映射代码"
                    : $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」未生成映射代码（{SanitizeComment(reason)}）";
            }

            var comment = $"// 心跳看门狗：{SanitizeComment(configuredHeartbeat.TagId)}（超时 {configuredHeartbeat.TimeoutMs} ms）";
            if (problem is not null || heartbeatWork is null)
            {
                var symbol = heartbeatTag is null ? "" : ResolvePlcSymbol(heartbeatTag, sourcePrefix);
                var warning = problem ?? $"心跳信号「{SanitizeComment(configuredHeartbeat.TagId)}」未生成映射代码";
                warnings.Add($"{warning}，未生成心跳语句。");
                heartbeat = new(configuredHeartbeat.TagId, configuredHeartbeat.TimeoutMs, symbol, false, null, comment);
            }
            else
            {
                var symbol = heartbeatWork.Symbol;
                var statement = heartbeatTag!.DataType == "bool"
                    ? $"{symbol} := NOT {symbol};"
                    : $"{symbol} := {symbol} + 1;";
                heartbeat = new(configuredHeartbeat.TagId, configuredHeartbeat.TimeoutMs, symbol, includeHeartbeat,
                    includeHeartbeat ? statement : null, comment);
                if (includeHeartbeat)
                {
                    topLines.Add(comment);
                    topLines.Add(statement);
                    topLines.Add("");
                }
            }
        }

        var allStLines = new List<string>(topLines.Count + mappingLines.Count);
        allStLines.AddRange(topLines);
        allStLines.AddRange(mappingLines);
        var stProgram = allStLines.Count == 0 ? "" : string.Join("\n", allStLines) + "\n";

        var gvlDeclaration = BuildGvlDeclaration(bounds, baseOffset);
        var pouDeclaration = BuildPouDeclaration(pouName, temps);
        var gvlXml = BuildGvlXml(gvlName, gvlDeclaration);
        var pouXml = BuildPouXml(pouName, pouDeclaration, stProgram);

        var entries = works.Select(work => new ModbusCodegenEntry(
            work.Tag.Id,
            work.Tag.Name,
            work.Symbol,
            work.ArrayName,
            work.Address.Area,
            work.FunctionCode,
            work.ReadFunctionCode,
            work.WriteFunctionCode,
            work.Address.Offset,
            work.Index,
            work.IsBit || work.Mapping.FunctionCode is 1 or 2 ? 1 : Math.Max(1, work.Mapping.Width),
            work.IsBit ? work.Address.BitOffset : null,
            work.Address.ByteOrder,
            work.Mapping.RawType,
            work.Tag.DataType,
            work.PlcType,
            work.Address.Scale,
            work.Address.Bias,
            work.Direction,
            work.IsBit,
            Formula(work))).ToArray();

        return new(
            device.Id,
            baseOffset,
            gvlName,
            pouName,
            $"{gvlName}.TcGVL",
            $"{pouName}.TcPOU",
            gvlXml,
            gvlDeclaration,
            pouXml,
            stProgram,
            heartbeat,
            arrayBounds,
            entries,
            skipped.AsReadOnly(),
            warnings.AsReadOnly());

        void Skip(TagDefinition tag, string reason)
        {
            skipped.Add(new(tag.Id, tag.Name, reason));
            warnings.Add($"信号「{tag.Id}」已跳过：{reason}");
        }
    }

    private static MappingWork? BuildWork(ModbusMapping mapping, TagDefinition tag, int baseOffset,
        string sourcePrefix, bool isHeartbeat)
    {
        var address = mapping.Address;
        var index = address.Offset - baseOffset;
        var symbol = ResolvePlcSymbol(tag, sourcePrefix);
        var plcType = PlcType(tag.DataType);
        if (plcType is null) return null;
        // The heartbeat symbol is incremented/toggled by the PLC and must only flow into the
        // Modbus array, never be overwritten from the array even when the tag is rw.
        var writable = !isHeartbeat && (tag.Access is "rw" or "wo" || tag.AllowWrite == true);
        switch (mapping.FunctionCode)
        {
            case 1:
            {
                var direction = writable ? "HMI -> PLC" : "PLC -> Modbus";
                return new(mapping, "mb_Output_Coils", symbol, plcType, direction, index,
                    writable ? 5 : 1, 1, writable ? 5 : null);
            }
            case 2:
                return new(mapping, "mb_Input_Coils", symbol, plcType, "PLC -> Modbus", index, 2, 2, null);
            case 3:
            {
                if (mapping.IsRegisterBit)
                    return new(mapping, "mb_Output_Registers", symbol, plcType, "PLC -> Modbus", index, 3, 3, null);
                var width = Math.Max(1, mapping.Width);
                if (writable)
                {
                    var writeCode = address.WriteFunc switch
                    {
                        "fc06" => 6,
                        "fc16" => 16,
                        _ => width == 1 ? 6 : 16
                    };
                    return new(mapping, "mb_Output_Registers", symbol, plcType, "HMI -> PLC", index,
                        writeCode, 3, writeCode);
                }
                return new(mapping, "mb_Output_Registers", symbol, plcType, "PLC -> Modbus", index, 3, 3, null);
            }
            case 4:
                return new(mapping, "mb_Input_Registers", symbol, plcType, "PLC -> Modbus", index, 4, 4, null);
            default:
                return null;
        }
    }

    private static void EmitBitGroup(List<string> lines, TempScope temps, string gvlName, List<MappingWork> group,
        List<string> warnings)
    {
        var first = group[0];
        var offset = first.Address.Offset;
        var index = first.Index;
        var array = $"{gvlName}.{first.ArrayName}[{index}]";
        var swappedCount = group.Count(work => IsByteSwapped(work.Address.ByteOrder));
        if (swappedCount > 0 && swappedCount < group.Count)
        {
            var detail = string.Join("、",
                group.Select(work => $"{SanitizeComment(work.Tag.Id)}={work.Address.ByteOrder}"));
            warnings.Add($"寄存器 {AreaLabel(first.Address.Area)} {offset} 的按位点位混用了 16 位字节序反转（BADC/DCBA）与常规（ABCD/CDAB）配置（{detail}），" +
                "已统一按规范 ABCD 装配并将 BADC/DCBA 点位按 bit ^ 8 归位，请检查点位字节序。");
        }
        temps.Require("wTmpBitWord", "WORD");
        lines.Add($"// PLC -> Modbus：按位打包 {AreaLabel(first.Address.Area)} {offset}（索引 {index}，FC{first.FunctionCode}，ABCD，{group.Count} 位）");
        lines.Add("wTmpBitWord := 0;");
        foreach (var work in group.OrderBy(item => item.Address.BitOffset ?? -1).ThenBy(item => item.Tag.Id, StringComparer.Ordinal))
        {
            var bit = work.Address.BitOffset ?? 0;
            if (IsByteSwapped(work.Address.ByteOrder)) bit ^= 8;
            lines.Add($"wTmpBitWord.{bit} := {work.Symbol}; // {SanitizeComment(work.Tag.Id)}");
        }
        lines.Add($"{array} := wTmpBitWord;");
    }

    private static void EmitSingleMapping(List<string> lines, TempScope temps, string gvlName, MappingWork work)
    {
        var tag = work.Tag;
        var address = work.Address;
        var offset = address.Offset;
        var index = work.Index;
        if (work.Mapping.FunctionCode is 1 or 2)
        {
            var array = $"{gvlName}.{work.ArrayName}[{index}]";
            lines.Add($"// {work.Direction}（{AreaLabel(address.Area)} {offset}，FC{work.FunctionCode}，索引 {index}）：{SanitizeComment(tag.Id)}");
            lines.Add(work.Direction == "HMI -> PLC"
                ? $"{work.Symbol} := {array};"
                : $"{array} := {work.Symbol};");
            return;
        }

        var rawType = work.Mapping.RawType;
        if (rawType is not ("int16" or "uint16" or "int32" or "uint32" or "float32"))
            return;
        var width = Math.Max(1, work.Mapping.Width);
        var byteOrder = address.ByteOrder;
        var plcToModbus = work.Direction == "PLC -> Modbus";
        var identity = address.Scale == 1 && address.Bias == 0;
        var matches = MatchesRawType(work.PlcType, rawType);
        lines.Add($"// {work.Direction}（{AreaLabel(address.Area)} {offset}，FC{work.FunctionCode}，索引 {index}，{byteOrder}，{width} 个寄存器）：{SanitizeComment(tag.Id)}");
        if (!identity)
        {
            var scale = NumberLiteral(address.Scale);
            var bias = NumberLiteral(address.Bias);
            lines.Add(plcToModbus
                ? $"// 反向换算：raw = (eng - {bias}) / {scale}"
                : $"// 正向换算：eng = raw * {scale} + {bias}");
        }

        if (identity && matches)
        {
            EmitDirectTransfer(lines, temps, gvlName, work.ArrayName, index, work.Symbol, width, byteOrder, plcToModbus);
            return;
        }

        var rawTemp = temps.RequireRawTemp(rawType);
        if (plcToModbus)
        {
            if (!identity)
            {
                var scale = NumberLiteral(address.Scale);
                var bias = NumberLiteral(address.Bias);
                temps.Require("lrCalc", "LREAL");
                lines.Add($"lrCalc := ({ToLrealExpr(work.PlcType, work.Symbol)} - {bias}) / {scale};");
                lines.Add($"{rawTemp} := {LrealToRawExpr(rawType, "lrCalc")};");
            }
            else
            {
                lines.Add($"{rawTemp} := {PlcToRawExpr(work.PlcType, rawType, work.Symbol)};");
            }
            EmitDirectTransfer(lines, temps, gvlName, work.ArrayName, index, rawTemp, width, byteOrder, true);
            return;
        }

        EmitDirectTransfer(lines, temps, gvlName, work.ArrayName, index, rawTemp, width, byteOrder, false);
        if (!identity)
        {
            var scale = NumberLiteral(address.Scale);
            var bias = NumberLiteral(address.Bias);
            temps.Require("lrCalc", "LREAL");
            lines.Add($"lrCalc := {RawToLrealExpr(rawType, rawTemp)} * {scale} + {bias};");
            lines.Add(work.PlcType == "LREAL"
                ? $"{work.Symbol} := lrCalc;"
                : $"{work.Symbol} := LREAL_TO_{work.PlcType}(lrCalc);");
        }
        else
        {
            lines.Add($"{work.Symbol} := {RawToPlcExpr(rawType, work.PlcType, rawTemp)};");
        }
    }

    private static void EmitDirectTransfer(List<string> lines, TempScope temps, string gvlName, string arrayName,
        int index, string symbol, int width, string byteOrder, bool plcToModbus)
    {
        var target = $"{gvlName}.{arrayName}[{index}]";
        if (plcToModbus)
        {
            if (width == 1)
            {
                if (byteOrder is "BADC" or "DCBA")
                {
                    temps.Require("wTmp", "WORD");
                    lines.Add($"MEMCPY(ADR(wTmp), ADR({symbol}), SIZEOF({symbol}));");
                    lines.Add($"{target} := ROR(wTmp, 8);");
                }
                else
                {
                    lines.Add($"MEMCPY(ADR({target}), ADR({symbol}), SIZEOF({symbol}));");
                }
                return;
            }
            if (byteOrder == "CDAB")
            {
                lines.Add($"MEMCPY(ADR({target}), ADR({symbol}), SIZEOF({symbol}));");
                return;
            }
            temps.Require("aSwapWords", "ARRAY [0..1] OF WORD");
            var target2 = $"{gvlName}.{arrayName}[{index + 1}]";
            lines.Add($"MEMCPY(ADR(aSwapWords[0]), ADR({symbol}), SIZEOF({symbol}));");
            switch (byteOrder)
            {
                case "BADC":
                    lines.Add($"{target} := ROR(aSwapWords[1], 8);");
                    lines.Add($"{target2} := ROR(aSwapWords[0], 8);");
                    break;
                case "DCBA":
                    lines.Add($"{target} := ROR(aSwapWords[0], 8);");
                    lines.Add($"{target2} := ROR(aSwapWords[1], 8);");
                    break;
                default:
                    lines.Add($"{target} := aSwapWords[1];");
                    lines.Add($"{target2} := aSwapWords[0];");
                    break;
            }
            return;
        }

        if (width == 1)
        {
            if (byteOrder is "BADC" or "DCBA")
            {
                temps.Require("wTmp", "WORD");
                lines.Add($"wTmp := ROR({target}, 8);");
                lines.Add($"MEMCPY(ADR({symbol}), ADR(wTmp), SIZEOF({symbol}));");
            }
            else
            {
                lines.Add($"MEMCPY(ADR({symbol}), ADR({target}), SIZEOF({symbol}));");
            }
            return;
        }
        if (byteOrder == "CDAB")
        {
            lines.Add($"MEMCPY(ADR({symbol}), ADR({target}), SIZEOF({symbol}));");
            return;
        }
        temps.Require("aSwapWords", "ARRAY [0..1] OF WORD");
        var source2 = $"{gvlName}.{arrayName}[{index + 1}]";
        switch (byteOrder)
        {
            case "BADC":
                lines.Add($"aSwapWords[0] := ROR({source2}, 8);");
                lines.Add($"aSwapWords[1] := ROR({target}, 8);");
                break;
            case "DCBA":
                lines.Add($"aSwapWords[0] := ROR({target}, 8);");
                lines.Add($"aSwapWords[1] := ROR({source2}, 8);");
                break;
            default:
                lines.Add($"aSwapWords[0] := {source2};");
                lines.Add($"aSwapWords[1] := {target};");
                break;
        }
        lines.Add($"MEMCPY(ADR({symbol}), ADR(aSwapWords[0]), SIZEOF({symbol}));");
    }

    private static string? Formula(MappingWork work)
    {
        if (work.Mapping.FunctionCode is 1 or 2) return null;
        if (work.Address.Scale == 1 && work.Address.Bias == 0) return null;
        var scale = NumberLiteral(work.Address.Scale);
        var bias = NumberLiteral(work.Address.Bias);
        return work.Direction == "PLC -> Modbus"
            ? $"raw = (eng - {bias}) / {scale}"
            : $"eng = raw * {scale} + {bias}";
    }

    private static string NumberLiteral(double value)
    {
        var text = ModbusCodegenSupport.FormatNumber(value);
        return text.StartsWith('-') ? $"({text})" : text;
    }

    private static bool IsByteSwapped(string? byteOrder) => byteOrder is "BADC" or "DCBA";

    private static string PlcType(string dataType) => dataType switch
    {
        "bool" => "BOOL",
        "int16" => "INT",
        "uint16" => "UINT",
        "int32" => "DINT",
        "uint32" => "UDINT",
        "float32" => "REAL",
        "float64" => "LREAL",
        "string" => "STRING",
        _ => ""
    };

    private static bool MatchesRawType(string plcType, string rawType) => rawType switch
    {
        "int16" => plcType == "INT",
        "uint16" => plcType == "UINT",
        "int32" => plcType == "DINT",
        "uint32" => plcType == "UDINT",
        "float32" => plcType == "REAL",
        _ => false
    };

    private static string RawUpper(string rawType) => rawType switch
    {
        "int16" => "INT",
        "uint16" => "UINT",
        "int32" => "DINT",
        "uint32" => "UDINT",
        "float32" => "REAL",
        _ => "DINT"
    };

    private static string ToRealExpr(string plcType, string expression) => plcType switch
    {
        "REAL" => expression,
        "LREAL" => $"LREAL_TO_REAL({expression})",
        "INT" => $"INT_TO_REAL({expression})",
        "UINT" => $"UINT_TO_REAL({expression})",
        "DINT" => $"DINT_TO_REAL({expression})",
        "UDINT" => $"UDINT_TO_REAL({expression})",
        _ => expression
    };

    private static string ToLrealExpr(string plcType, string expression) => plcType switch
    {
        "LREAL" => expression,
        "REAL" => $"REAL_TO_LREAL({expression})",
        "INT" => $"INT_TO_LREAL({expression})",
        "UINT" => $"UINT_TO_LREAL({expression})",
        "DINT" => $"DINT_TO_LREAL({expression})",
        "UDINT" => $"UDINT_TO_LREAL({expression})",
        _ => expression
    };

    private static string RawToRealExpr(string rawType, string rawTemp) => rawType switch
    {
        "int16" => $"INT_TO_REAL({rawTemp})",
        "uint16" => $"UINT_TO_REAL({rawTemp})",
        "int32" => $"DINT_TO_REAL({rawTemp})",
        "uint32" => $"UDINT_TO_REAL({rawTemp})",
        "float32" => rawTemp,
        _ => rawTemp
    };

    private static string RawToLrealExpr(string rawType, string rawTemp) => rawType switch
    {
        "int16" => $"INT_TO_LREAL({rawTemp})",
        "uint16" => $"UINT_TO_LREAL({rawTemp})",
        "int32" => $"DINT_TO_LREAL({rawTemp})",
        "uint32" => $"UDINT_TO_LREAL({rawTemp})",
        "float32" => $"REAL_TO_LREAL({rawTemp})",
        _ => rawTemp
    };

    private static string LrealToRawExpr(string rawType, string lrealExpression) => rawType switch
    {
        "int16" => $"LREAL_TO_INT({lrealExpression})",
        "uint16" => $"LREAL_TO_UINT({lrealExpression})",
        "int32" => $"LREAL_TO_DINT({lrealExpression})",
        "uint32" => $"LREAL_TO_UDINT({lrealExpression})",
        "float32" => $"LREAL_TO_REAL({lrealExpression})",
        _ => lrealExpression
    };

    private static string PlcToRawExpr(string plcType, string rawType, string expression)
    {
        if (MatchesRawType(plcType, rawType)) return expression;
        if (rawType == "float32") return ToRealExpr(plcType, expression);
        return plcType switch
        {
            "REAL" => $"REAL_TO_{RawUpper(rawType)}({expression})",
            "LREAL" => $"LREAL_TO_{RawUpper(rawType)}({expression})",
            _ => $"{plcType}_TO_{RawUpper(rawType)}({expression})"
        };
    }

    private static string RawToPlcExpr(string rawType, string plcType, string rawTemp)
    {
        if (MatchesRawType(plcType, rawType)) return rawTemp;
        if (plcType == "REAL") return RawToRealExpr(rawType, rawTemp);
        if (plcType == "LREAL") return $"{RawUpper(rawType)}_TO_LREAL({rawTemp})";
        if (rawType == "float32") return $"REAL_TO_{plcType}({rawTemp})";
        return $"{RawUpper(rawType)}_TO_{plcType}({rawTemp})";
    }

    private static int CompareWork(MappingWork left, MappingWork right)
    {
        var order = ArrayOrder(left.ArrayName).CompareTo(ArrayOrder(right.ArrayName));
        if (order != 0) return order;
        order = left.Address.Offset.CompareTo(right.Address.Offset);
        if (order != 0) return order;
        order = (left.Address.BitOffset ?? -1).CompareTo(right.Address.BitOffset ?? -1);
        if (order != 0) return order;
        return string.CompareOrdinal(left.Tag.Id, right.Tag.Id);
    }

    private static int ArrayOrder(string arrayName) => arrayName switch
    {
        "mb_Input_Coils" => 0,
        "mb_Output_Coils" => 1,
        "mb_Input_Registers" => 2,
        "mb_Output_Registers" => 3,
        _ => 4
    };

    private static string AreaLabel(string area) => area switch
    {
        "coil" => "线圈",
        "discreteInput" => "离散输入",
        "holdingRegister" => "保持寄存器",
        "inputRegister" => "输入寄存器",
        _ => area
    };

    private static ModbusArrayBounds BuildArrayBounds(Dictionary<string, int> bounds, int baseOffset)
    {
        ModbusArrayBound? Create(string arrayName, string elementType)
        {
            if (!bounds.TryGetValue(arrayName, out var max)) return null;
            var declaration = $"{arrayName} : ARRAY [0..{max}] OF {elementType};";
            return new(arrayName, 0, max, max + 1, declaration);
        }
        return new(
            Create("mb_Input_Coils", "BOOL"),
            Create("mb_Output_Coils", "BOOL"),
            Create("mb_Input_Registers", "WORD"),
            Create("mb_Output_Registers", "WORD"));
    }

    private static string BuildGvlDeclaration(Dictionary<string, int> bounds, int baseOffset)
    {
        var builder = new StringBuilder();
        builder.Append("{attribute 'qualified_only'}\nVAR_GLOBAL\n");
        AppendArray(builder, bounds, baseOffset, "mb_Input_Coils", "BOOL", "FC02 离散输入（只读线圈）");
        AppendArray(builder, bounds, baseOffset, "mb_Output_Coils", "BOOL", "FC01/FC05 线圈（读写）");
        AppendArray(builder, bounds, baseOffset, "mb_Input_Registers", "WORD", "FC04 输入寄存器");
        AppendArray(builder, bounds, baseOffset, "mb_Output_Registers", "WORD", "FC03/FC06/FC16 保持寄存器");
        builder.Append("END_VAR\n");
        return builder.ToString();
    }

    private static void AppendArray(StringBuilder builder, Dictionary<string, int> bounds, int baseOffset,
        string name, string type, string label)
    {
        if (!bounds.TryGetValue(name, out var max)) return;
        builder.Append($"    // {label}，Modbus {baseOffset}..{baseOffset + max}\n");
        builder.Append($"    {name} : ARRAY [0..{max}] OF {type};\n");
    }

    private static string BuildPouDeclaration(string pouName, TempScope temps)
    {
        var builder = new StringBuilder();
        builder.Append($"PROGRAM {pouName}\n");
        if (temps.Declarations.Count > 0)
        {
            builder.Append("VAR\n");
            foreach (var (name, type) in temps.Declarations)
                builder.Append($"    {name} : {type};\n");
            builder.Append("END_VAR\n");
        }
        return builder.ToString();
    }

    private static string BuildGvlXml(string gvlName, string declaration) =>
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n" +
        "<TcPlcObject Version=\"1.1.0.1\">\n" +
        $"  <GVL Name=\"{gvlName}\" Id=\"{{{StableId("gvl:" + gvlName)}}}\">\n" +
        $"    <Declaration><![CDATA[{Cdata(declaration)}]]></Declaration>\n" +
        "  </GVL>\n" +
        "</TcPlcObject>\n";

    private static string BuildPouXml(string pouName, string declaration, string stProgram) =>
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n" +
        "<TcPlcObject Version=\"1.1.0.1\">\n" +
        $"  <POU Name=\"{pouName}\" Id=\"{{{StableId("pou:" + pouName)}}}\" SpecialFunc=\"None\">\n" +
        $"    <Declaration><![CDATA[{Cdata(declaration)}]]></Declaration>\n" +
        "    <Implementation>\n" +
        $"      <ST><![CDATA[{Cdata(stProgram)}]]></ST>\n" +
        "    </Implementation>\n" +
        "  </POU>\n" +
        "</TcPlcObject>\n";

    private static string Cdata(string content) =>
        FilterXmlChars(content).Replace("]]>", "]]]]><![CDATA[>", StringComparison.Ordinal);

    private static string SanitizeComment(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var builder = new StringBuilder(text.Length);
        foreach (var character in text)
            builder.Append(character is '\r' or '\n' or '\u2028' or '\u2029' ? ' ' : character);
        return FilterXmlChars(builder.ToString())
            .Replace("(*", "( *", StringComparison.Ordinal)
            .Replace("*)", "* )", StringComparison.Ordinal);
    }

    private static string FilterXmlChars(string text)
    {
        var builder = new StringBuilder(text.Length);
        for (var index = 0; index < text.Length; index++)
        {
            var character = text[index];
            if (char.IsHighSurrogate(character))
            {
                if (index + 1 < text.Length && char.IsLowSurrogate(text[index + 1]))
                {
                    builder.Append(character).Append(text[index + 1]);
                    index++;
                }
                continue;
            }
            if (char.IsLowSurrogate(character)) continue;
            if (XmlConvert.IsXmlChar(character)) builder.Append(character);
        }
        return builder.ToString();
    }

    private static string StableId(string seed)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(seed));
        return new Guid(hash.AsSpan(0, 16)).ToString("D");
    }

    private static string ResolvePlcSymbol(TagDefinition tag, string sourcePrefix)
    {
        var raw = !string.IsNullOrWhiteSpace(tag.SourceMeta?.SymbolPath)
            ? tag.SourceMeta!.SymbolPath.Trim()
            : tag.Id.Trim();
        if (IsQualifiedSymbol(raw)) return raw;
        var sanitized = SanitizeIdentifier(raw);
        return sourcePrefix.Length > 0 ? $"{sourcePrefix}.{sanitized}" : sanitized;
    }

    private static bool IsQualifiedSymbol(string value)
    {
        var parts = value.Split('.');
        return parts.Length >= 2 && parts.All(IsExportName);
    }

    private static string SanitizeIdentifier(string value)
    {
        var builder = new StringBuilder(value.Length + 4);
        foreach (var character in value)
            builder.Append(IsNameChar(character) ? character : '_');
        var collapsed = builder.ToString();
        while (collapsed.Contains("__", StringComparison.Ordinal))
            collapsed = collapsed.Replace("__", "_", StringComparison.Ordinal);
        collapsed = collapsed.Trim('_');
        if (collapsed.Length == 0) collapsed = "Tag";
        if (!char.IsAsciiLetter(collapsed[0])) collapsed = "V_" + collapsed;
        if (Reserved.Contains(collapsed)) collapsed += "_Var";
        return collapsed;
    }

    private static void ValidateTwinCatName(string value, string field)
    {
        if (value.Length > 128 || !IsExportName(value))
            throw new ModbusCodegenRequestException(
                $"{field} 无效：须为合法的 TwinCAT 标识符，不能以数字开头、以下划线结尾、含连续下划线或使用保留字。");
    }

    private static void ValidateSourcePrefix(string value)
    {
        var parts = value.Split('.');
        if (parts.Length == 0 || parts.Any(part => !IsExportName(part)))
            throw new ModbusCodegenRequestException(
                "sourcePrefix 须为合法的 TwinCAT 标识符或限定名（例如 GVL_Process 或 GVL_Process.Sub）。");
    }

    private static bool IsIdentifier(string? value) =>
        !string.IsNullOrEmpty(value) && (char.IsAsciiLetter(value[0]) || value[0] == '_') && value.All(IsNameChar);

    private static bool IsNameChar(char value) => char.IsAsciiLetterOrDigit(value) || value == '_';

    private static bool IsExportName(string value) =>
        IsIdentifier(value) && !value.EndsWith('_') && !value.Contains("__", StringComparison.Ordinal) &&
        !Reserved.Contains(value);

    private sealed class MappingWork(ModbusMapping mapping, string arrayName, string symbol, string plcType,
        string direction, int index, int functionCode, int? readFunctionCode, int? writeFunctionCode)
    {
        public ModbusMapping Mapping { get; } = mapping;
        public TagDefinition Tag => Mapping.Tag;
        public ModbusAddress Address => Mapping.Address;
        public string ArrayName { get; } = arrayName;
        public string Symbol { get; } = symbol;
        public string PlcType { get; } = plcType;
        public string Direction { get; } = direction;
        public int Index { get; } = index;
        public int FunctionCode { get; } = functionCode;
        public int? ReadFunctionCode { get; } = readFunctionCode;
        public int? WriteFunctionCode { get; } = writeFunctionCode;
        public bool IsBit => Mapping.IsRegisterBit;
    }

    private sealed class TempScope
    {
        private readonly List<(string Name, string Type)> _declarations = [];
        private readonly HashSet<string> _names = new(StringComparer.Ordinal);
        public IReadOnlyList<(string Name, string Type)> Declarations => _declarations;

        public void Require(string name, string type)
        {
            if (_names.Add(name)) _declarations.Add((name, type));
        }

        public string RequireRawTemp(string rawType)
        {
            var (name, type) = rawType switch
            {
                "int16" => ("nRaw", "INT"),
                "uint16" => ("unRaw", "UINT"),
                "int32" => ("diRaw", "DINT"),
                "uint32" => ("udiRaw", "UDINT"),
                "float32" => ("rRaw", "REAL"),
                _ => ("diRaw", "DINT")
            };
            Require(name, type);
            return name;
        }
    }
}
