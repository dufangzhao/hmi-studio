using System.Text.Json;
using System.Text.Json.Serialization;

namespace Hmi.Core.ModbusCodegen;

/// <summary>Raised when a planning or code-generation request is malformed.</summary>
public sealed class ModbusCodegenRequestException(string message) : Exception(message);

public sealed record ModbusPlanRequest(
    JsonElement Catalog,
    string DeviceId,
    string? Preset = null,
    int? BaseOffset = null,
    string? Mode = null,
    string? BoolMode = null,
    string? Scope = null,
    int? GroupGap = null,
    string? WordByteOrder16 = null,
    string? WordByteOrder32 = null);

public sealed record ModbusCodegenRequest(
    JsonElement Catalog,
    string DeviceId,
    int? BaseOffset = null,
    string? GvlName = null,
    string? PouName = null,
    string? SourcePrefix = null,
    bool? IncludeHeartbeat = null);

public sealed record ModbusPlanItem(
    string TagId,
    string? Name,
    string? Group,
    string DataType,
    string Access,
    bool AllowWrite,
    string Status,
    string? Reason,
    ModbusAddress? Address,
    ModbusAddress? PreviousAddress,
    int? Width,
    string? Area,
    int? Offset,
    int? BitOffset,
    string? RawType,
    string? WriteFunc,
    string? ByteOrder,
    string? Direction)
{
    /// <summary>Alias kept for consumers that describe planned items as actions.</summary>
    public string Action => Status;
}

public sealed record ModbusPlanResponse(
    string DeviceId,
    string Preset,
    int BaseOffset,
    string Mode,
    string BoolMode,
    string Scope,
    int AssignedCount,
    int PreservedCount,
    int SkippedCount,
    int BlockCountEstimate,
    IReadOnlyList<ModbusPlanItem> Items,
    IReadOnlyList<string> Warnings,
    IReadOnlyList<string> Errors,
    IReadOnlyList<TagDefinition> Tags);

public sealed record ModbusArrayBound(string ArrayName, int Start, int End, int Count, string Declaration)
{
    public int MaxIndex => End;
}

public sealed record ModbusArrayBounds(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ModbusArrayBound? InputCoils = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ModbusArrayBound? OutputCoils = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ModbusArrayBound? InputRegisters = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ModbusArrayBound? OutputRegisters = null);

public sealed record ModbusCodegenEntry(
    string TagId,
    string? Name,
    string PlcSymbol,
    string ArrayName,
    string Area,
    int FunctionCode,
    int? ReadFunctionCode,
    int? WriteFunctionCode,
    int Offset,
    int Index,
    int Width,
    int? BitOffset,
    string? ByteOrder,
    string? RawType,
    string DataType,
    string PlcType,
    double Scale,
    double Bias,
    string Direction,
    bool IsRegisterBit,
    string? Formula)
{
    public string Array => ArrayName;
    public string DirectionKind => Direction == "HMI -> PLC" ? "hmiToPlc" : "plcToModbus";
}

public sealed record ModbusCodegenHeartbeat(
    string TagId,
    int TimeoutMs,
    string PlcSymbol,
    bool Included,
    string? Statement,
    string? Comment);

public sealed record ModbusCodegenSkipped(string TagId, string? Name, string Reason);

public sealed record ModbusCodegenResponse(
    string DeviceId,
    int BaseOffset,
    string GvlName,
    string PouName,
    string GvlFileName,
    string PouFileName,
    string GvlXml,
    string GvlDeclaration,
    string PouXml,
    string StProgram,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] ModbusCodegenHeartbeat? Heartbeat,
    ModbusArrayBounds ArrayBounds,
    IReadOnlyList<ModbusCodegenEntry> Entries,
    IReadOnlyList<ModbusCodegenSkipped> Skipped,
    IReadOnlyList<string> Warnings);

internal static class ModbusCodegenSupport
{
    public static ProjectFile<TagCatalog> AsProjectFile(TagCatalog catalog)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(catalog, HmiJson.Options);
        var json = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        return new("tags.json", catalog, json, bytes, ProjectLoader.Hash(bytes));
    }

    public static ProjectFile<TagCatalog> ParseCatalog(JsonElement catalog)
    {
        if (catalog.ValueKind != JsonValueKind.Object)
            throw new ModbusCodegenRequestException("请求缺少有效的 catalog 点表对象。");
        try
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes(catalog.GetRawText());
            return ProjectLoader.Parse<TagCatalog>(bytes, "tags.json");
        }
        catch (ProjectFileException error)
        {
            var message = error.Diagnostics.Count > 0
                ? $"点表校验失败：{error.Diagnostics[0].Message}"
                : "点表校验失败。";
            throw new ModbusCodegenRequestException(message);
        }
        catch (JsonException error)
        {
            throw new ModbusCodegenRequestException($"点表 JSON 无法读取：{error.Message}");
        }
    }

    public static DeviceDefinition RequireModbusDevice(ProjectFile<TagCatalog> catalog, string? deviceId,
        string requestName)
    {
        if (string.IsNullOrWhiteSpace(deviceId))
            throw new ModbusCodegenRequestException($"{requestName}缺少设备编号 deviceId。");
        var device = catalog.Data.Devices.FirstOrDefault(item => item.Id == deviceId);
        if (device is null)
            throw new ModbusCodegenRequestException($"设备「{deviceId}」不存在。");
        if (device.Protocol is not ("modbus-tcp" or "modbus-rtu"))
            throw new ModbusCodegenRequestException($"设备「{deviceId}」不是 Modbus 设备。");
        return device;
    }

    public static string FormatNumber(double value)
    {
        if (!double.IsFinite(value)) return "0";
        var text = value.ToString("R", System.Globalization.CultureInfo.InvariantCulture);
        if (!text.Contains('.') && !text.Contains('E') && !text.Contains('e'))
            text += ".0";
        return text;
    }
}
