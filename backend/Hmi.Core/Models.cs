using System.Text.Json;
using System.Text.Json.Serialization;
using System.Numerics;

namespace Hmi.Core;

public static class HmiJson
{
    public const string SchemaVersion = "1.0";
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        AllowDuplicateProperties = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
        Converters = { new IntegerConverter<int>(), new IntegerConverter<uint>(), new IntegerConverter<long>() }
    };

    public static JsonElement Null { get; } = JsonSerializer.SerializeToElement<object?>(null);

    // Match JavaScript String.trim() for text shared with the editor, including BOM and excluding NEL.
    private static readonly char[] EditorWhitespace =
    [
        '\t', '\n', '\v', '\f', '\r', ' ', '\u00A0', '\u1680',
        '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200A',
        '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF',
    ];

    public static string TrimEditorText(string value) => value.Trim(EditorWhitespace);

    public static bool IsUsableQuality(string? quality) => quality is "good" or "simulated";
    public static bool IsQuality(string? quality) => quality is "good" or "simulated" or "bad" or "uncertain";

    public static bool IsCompatible(string dataType, JsonElement value)
    {
        if (dataType == "bool") return value.ValueKind is JsonValueKind.True or JsonValueKind.False;
        if (dataType == "string") return value.ValueKind == JsonValueKind.String;
        if (value.ValueKind != JsonValueKind.Number) return false;

        if (dataType == "float32") return value.TryGetSingle(out var single) && float.IsFinite(single);
        if (dataType == "float64") return value.TryGetDouble(out var real) && double.IsFinite(real);
        if (!TryGetInteger(value, out var integer)) return false;

        return dataType switch
        {
            "int16" => integer is >= short.MinValue and <= short.MaxValue,
            "uint16" => integer is >= ushort.MinValue and <= ushort.MaxValue,
            "int32" => integer is >= int.MinValue and <= int.MaxValue,
            "uint32" => integer is >= uint.MinValue and <= uint.MaxValue,
            _ => false
        };
    }

    public static bool TryGetInteger(JsonElement value, out long integer)
    {
        integer = 0;
        if (value.ValueKind != JsonValueKind.Number) return false;
        if (value.TryGetInt64(out integer)) return true;
        if (!value.TryGetDecimal(out var number) || number < long.MinValue || number > long.MaxValue) return false;
        integer = (long)number;
        // Schema integers include whole-valued decimals and exponents. Check the original token
        // so decimal rounding cannot turn a fractional command into an integer.
        return JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(integer));
    }

    private sealed class IntegerConverter<T> : JsonConverter<T> where T : struct, IBinaryInteger<T>
    {
        public override T Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            if (reader.TokenType == JsonTokenType.Number && reader.TryGetInt64(out var integer))
                return Cast(integer);
            using var document = JsonDocument.ParseValue(ref reader);
            return TryGetInteger(document.RootElement, out integer) ? Cast(integer) :
                throw new JsonException("Expected a whole number within the supported integer range.");
        }

        public override void Write(Utf8JsonWriter writer, T value, JsonSerializerOptions options) =>
            writer.WriteNumberValue(long.CreateChecked(value));

        private static T Cast(long value)
        {
            try { return T.CreateChecked(value); }
            catch (OverflowException error) { throw new JsonException("Integer is outside the supported range.", error); }
        }
    }
}

public sealed record ProjectDefinition(string SchemaVersion, string Id, string Name, string DefaultScreen,
    string DefaultTheme, string DataSourceMode, IReadOnlyList<ScreenIndex> Screens,
    IReadOnlyList<EquipmentDefinition>? Equipment = null, ProjectBranding? Branding = null,
    IReadOnlyDictionary<string, JsonElement>? SimulationValues = null);
public sealed record ProjectBranding(string? Title = null, string? Subtitle = null, string? Logo = null,
    bool? HidePlatformBrand = null);
public sealed record EquipmentDefinition(string Id, string Name, string Kind, IReadOnlyDictionary<string, string> Bindings);
public sealed record PopupConfig(double? Width = null, double? Height = null, bool? CloseOnBackdrop = null);
public sealed record ScreenIndex(string Id, string Title, string File, string? Kind = null, PopupConfig? Popup = null)
{
    [JsonIgnore]
    public bool IsPopup => string.Equals(Kind, "popup", StringComparison.Ordinal);
}
public sealed record TagCatalog(string SchemaVersion, IReadOnlyList<DeviceDefinition> Devices,
    IReadOnlyList<TagDefinition> Tags);
public sealed record DeviceDefinition(string Id, string Protocol, bool Enabled, int? PollIntervalMs = null,
    S7Device? S7 = null, ModbusDevice? Modbus = null, AdsDevice? Ads = null);
public sealed record S7Device(string Cpu, string Host, int Rack, int Slot, int Port = 102,
    int TimeoutMs = 3000, ModbusHeartbeat? Heartbeat = null);
public sealed record ModbusDevice(int UnitId, string? Host = null, int? Port = null, string? SerialPort = null,
    int? BaudRate = null, int? DataBits = null, string? Parity = null, int? StopBits = null,
    ModbusHeartbeat? Heartbeat = null);
public sealed record ModbusHeartbeat(string TagId, int TimeoutMs);
public sealed record AdsDevice(string AmsNetId, int AdsPort = 851, string? TargetHost = null,
    int? TimeoutMs = null, int? ReadBatchSize = null, bool? ExcludeSystemVars = null);
public sealed record TagDefinition(string Id, string Name, string DataType, string Access, string DeviceId,
    string? Group = null, string? Unit = null, string? Format = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] JsonElement InitialValue = default,
    string? InitialQuality = null, TagAddress? Address = null, AlarmConfig? Alarm = null, HistoryConfig? History = null,
    TagSourceMeta? SourceMeta = null, WriteLimits? WriteLimits = null, IReadOnlyList<string>? Interlocks = null,
    bool? AllowWrite = null, IReadOnlyList<string>? Permissives = null, string? MinWriteRole = null,
    DerivedTagRule? Derived = null)
{
    // A reserved address alone does not make a calculated result a PLC input.
    [JsonIgnore]
    public bool UsesSource => Derived is null || Derived.CombineWithSource && Address is not null;
}

public sealed record DerivedTagRule(string Op, IReadOnlyList<string>? Inputs = null,
    IReadOnlyList<string>? AllTrue = null, IReadOnlyList<string>? AllFalse = null,
    bool CombineWithSource = false, IReadOnlyList<DerivedTagCase>? Cases = null, long? DefaultValue = null);
public sealed record DerivedTagCase(long Value, IReadOnlyList<string>? AllTrue = null, IReadOnlyList<string>? AllFalse = null);

public sealed record WriteLimits(decimal? Min = null, decimal? Max = null, decimal? Step = null)
{
    [JsonIgnore]
    public bool IsValid => (Min.HasValue || Max.HasValue || Step.HasValue) && !(Min > Max) && !(Step <= 0);

    public bool Allows(JsonElement value)
    {
        if (!IsValid || value.ValueKind != JsonValueKind.Number || !value.TryGetDecimal(out var number) ||
            !JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(number)) || number < Min || number > Max)
            return false;
        if (Step is not { } step) return true;
        try { return (number - (Min ?? 0m)) % step == 0; }
        catch (OverflowException) { return false; }
    }
}
// Evidence from the last accepted import. Polling uses the configured address and live quality only.
public sealed record TagSourceMeta(string Origin, string SymbolPath, string RawType, string? PlcProject = null,
    string? RawComment = null, string? SyncedAt = null, uint? SymbolVersion = null, string? Status = null,
    string? ArrayBounds = null);
public sealed record TagAddress(S7Address? S7 = null, ModbusAddress? Modbus = null, AdsAddress? Ads = null);
public sealed record S7Address(string Spec, int? StringLength = null, double Scale = 1, double Bias = 0);
public sealed record ModbusAddress(string Area, int Offset, string ByteOrder = "ABCD", double Scale = 1,
    double Bias = 0, string? WriteFunc = null)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RawType { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? BitOffset { get; init; }
}
public sealed record AdsAddress(string SymbolPath, string RawType, int? StringLength = null,
    uint? SourceIndexGroup = null, uint? SourceIndexOffset = null);
public sealed record AlarmConfig(bool Enabled, double? Hh = null, double? H = null, double? L = null,
    double? Ll = null, bool? OnState = null, double? Deadband = null, double? DelaySec = null,
    string? Priority = null, string? Sound = null);
public sealed record HistoryConfig(bool Enabled, string? Mode = null, double? IntervalSec = null,
    double? Deadband = null, int? RetentionDays = null);

public sealed record ScreenDefinition(string SchemaVersion, string Id, string Title, long Revision,
    CanvasDefinition Canvas, IReadOnlyList<ScreenNode> Nodes, IReadOnlyList<ScreenEdge> Edges, string? ThemeOverride = null);
public sealed record CanvasDefinition(double Width, double Height, double GridSize, string BackgroundToken);
public sealed record ScreenNode(string Id, string WidgetId, double X, double Y, double Width, double Height,
    IReadOnlyDictionary<string, JsonElement> Props, IReadOnlyDictionary<string, string> TagBindings,
    double Rotation = 0, int ZIndex = 0, bool Locked = false, string? FaceplateOverride = null, string? GroupId = null,
    string? EquipmentId = null, string? OperationMode = null);
public sealed record ScreenEdge(string Id, Endpoint Source, Endpoint Target, string Kind,
    string? VoltageLevel = null, IReadOnlyList<Vertex>? Vertices = null, string? Label = null, string? Arrow = null,
    string? Color = null);
public readonly record struct Endpoint(string NodeId, string PortId);
public readonly record struct Vertex(double X, double Y);

public sealed record WidgetBundle(string SchemaVersion, IReadOnlyList<WidgetManifest> Widgets);
public sealed record WidgetManifest(string SchemaVersion, string Id, string Version, string Name, string Category,
    string RenderKind, WidgetSize DefaultSize, bool Resizable, bool Rotatable,
    IReadOnlyDictionary<string, WidgetProperty> PropsSchema, IReadOnlyDictionary<string, TagSlot> TagSlots,
    IReadOnlyList<WidgetPort> Ports, WidgetTopology Topology, IReadOnlyList<string> ThemeTokens,
    bool DynamicPorts = false, IReadOnlyDictionary<string, TagSlot>? DynamicSlots = null, string? Faceplate = null,
    WidgetStyle? Style = null);
// 样式能力只声明可选枚举，实例取值仍在节点 props；与 schemas/widget-manifest.schema.json 的 style 一一对应。
public sealed record WidgetStyle(IReadOnlyList<string>? Tone = null, IReadOnlyList<string>? Variant = null,
    IReadOnlyList<string>? Density = null, IReadOnlyList<string>? Radius = null,
    bool? ShowLabel = null, IReadOnlyList<string>? LabelPosition = null, bool? Icon = null);
public sealed record WidgetSize(double Width, double Height);
public sealed record WidgetProperty(string Type, string Title,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] JsonElement Default = default,
    IReadOnlyList<string>? Options = null);
public sealed record TagSlot(string Label, IReadOnlyList<string> DataTypes, string Direction, bool Required);
public sealed record WidgetPort(string Id, string Side, double Offset, bool Electrical);
public sealed record WidgetTopology(string Role, Conduction? Conduction = null, SourceCondition? SourceWhen = null);
public sealed record SourceCondition(string WhenSlot, [property: JsonPropertyName("equals")] JsonElement Expected);
public sealed record Conduction(string Mode, string? WhenSlot = null,
    [property: JsonPropertyName("equals"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] JsonElement Expected = default,
    IReadOnlyList<IReadOnlyList<string>>? Pairs = null);

public sealed record TagRuntimeValue(string Id, JsonElement Value, string Quality, long TsMs)
{
    // Opaque within a session. Only numeric readings in the same uninterrupted run share an id.
    public long? ContinuityId { get; init; }
}
