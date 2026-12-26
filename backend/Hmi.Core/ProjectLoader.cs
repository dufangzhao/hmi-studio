using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Json.Schema;

namespace Hmi.Core;

public sealed record ProjectFile<T>(string File, T Data, JsonElement Json, byte[] Bytes, string Etag)
{
    // Bytes and Etag identify the original file for concurrent edits and backups.
    // Only the editor and portable exports receive the upgraded representation.
    public byte[] ContentBytes { get; init; } = Bytes;
}

public sealed record ProjectSnapshot(string Directory, ProjectFile<ProjectDefinition> Project,
    ProjectFile<TagCatalog> Tags, ProjectFile<WidgetBundle> Widgets,
    IReadOnlyDictionary<string, ProjectFile<ScreenDefinition>> Screens)
{
    // Supplied by the host, never by the project file.
    public string? LocalAmsNetId { get; init; }

    public string? ScreenReference(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        return Project.Data.Screens.Any(entry => entry.Id == raw) ? raw : raw.Trim();
    }

    // Renaming a screen only changes its index entry. File titles may predate the rename.
    public string ScreenTitle(ScreenDefinition screen) =>
        Project.Data.Screens.FirstOrDefault(entry => entry.Id == screen.Id)?.Title ?? screen.Title;

    internal ProjectSnapshot WithScreen(ProjectFile<ScreenDefinition> screen) =>
        ReferenceEquals(Screens.GetValueOrDefault(screen.Data.Id), screen) ? this :
        this with { Screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(Screens, StringComparer.Ordinal)
            { [screen.Data.Id] = screen } };
}

public sealed record ProjectLoad(ProjectSnapshot? Snapshot, DiagnosticsReport Report);

public sealed class ProjectFileException(IReadOnlyList<Diagnostic> diagnostics) : Exception(diagnostics[0].Message)
{
    public IReadOnlyList<Diagnostic> Diagnostics { get; } = diagnostics;
}

public static class ProjectLoader
{
    private static readonly Dictionary<Type, JsonSchema> Schemas = new()
    {
        [typeof(ProjectDefinition)] = Schema("project"),
        [typeof(TagCatalog)] = Schema("tags"),
        [typeof(ScreenDefinition)] = Schema("screen"),
        [typeof(WidgetManifest)] = Schema("widget-manifest")
    };

    public static ProjectLoad Load(string directory, string? manifestsPath = null, ProjectFile<TagCatalog>? lockedTags = null,
        string? localAmsNetId = null)
    {
        directory = Path.GetFullPath(directory);
        manifestsPath = Path.GetFullPath(manifestsPath ?? ProjectPaths.DefaultManifestsPath(directory));
        var diagnostics = new List<Diagnostic>();
        var project = Read<ProjectDefinition>("project.json");
        var tags = lockedTags ?? Read<TagCatalog>("tags.json");
        var widgetsFile = Path.GetRelativePath(directory, manifestsPath).Replace('\\', '/');
        var widgets = Try(() => Parse<WidgetBundle>(ReadBundle(manifestsPath), widgetsFile), widgetsFile);
        var screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(StringComparer.Ordinal);
        var screenPaths = new HashSet<string>(ProjectPaths.Comparer);

        foreach (var entry in project?.Data.Screens ?? [])
        {
            var file = entry.File.Replace('\\', '/');
            var screen = Read<ScreenDefinition>(file);
            if (screen is null) continue;
            if (screen.Data.Id != entry.Id)
                diagnostics.Add(Diagnostic.Error("HMI001", file, "/id", "Screen ID differs from its project index entry."));
            if (!screenPaths.Add(file) || !screens.TryAdd(entry.Id, screen))
                diagnostics.Add(Diagnostic.Error("HMI003", file, "/id", $"Duplicate screen ID or file '{entry.Id}'."));
        }

        if (diagnostics.Count > 0 || project is null || tags is null || widgets is null)
            return new(null, new(diagnostics));

        var snapshot = new ProjectSnapshot(directory, project, tags, widgets, screens) { LocalAmsNetId = localAmsNetId };
        return new(snapshot, ProjectValidator.Validate(snapshot));

        ProjectFile<T>? Read<T>(string file)
        {
            if (ProjectPaths.Resolve(directory, file) is { } fullPath)
                return Try(() => Parse<T>(File.ReadAllBytes(fullPath), file), file);
            diagnostics.Add(Diagnostic.Error("HMI001", file, "", "Project file path is unsafe."));
            return null;
        }

        ProjectFile<T>? Try<T>(Func<ProjectFile<T>> load, string file)
        {
            try { return load(); }
            catch (ProjectFileException error) { diagnostics.AddRange(error.Diagnostics); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                diagnostics.Add(Diagnostic.Error("HMI001", file, "", error.Message));
            }
            return null;
        }
    }

    public static ProjectFile<T> Parse<T>(byte[] bytes, string file)
    {
        try
        {
            var body = bytes.AsMemory();
            if (body.Span.StartsWith("\uFEFF"u8)) body = body[3..];
            using var document = JsonDocument.Parse(body, new() { AllowDuplicateProperties = false });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                throw Error("HMI001", "", "Expected a JSON object.");
            CheckVersion(root, "");

            if (typeof(T) == typeof(WidgetBundle))
            {
                if (root.EnumerateObject().Count() != 2 ||
                    !root.TryGetProperty("widgets", out var widgets) || widgets.ValueKind != JsonValueKind.Array)
                    throw Error("HMI001", "/widgets", "Expected a widget bundle containing schemaVersion and widgets.");
                var index = 0;
                foreach (var widget in widgets.EnumerateArray())
                {
                    var path = $"/widgets/{index++}";
                    if (widget.ValueKind == JsonValueKind.Object) CheckVersion(widget, path);
                    Validate(Schemas[typeof(WidgetManifest)], widget, path, file);
                }
            }
            else
            {
                Validate(Schemas[typeof(T)], root, "", file, isTagCatalog: typeof(T) == typeof(TagCatalog));
            }

            var model = root.Deserialize<T>(HmiJson.Options)!;
            var content = bytes;
            if (model is ScreenDefinition screen && screen.Nodes.Any(node => node.WidgetId == "connector-plug"))
            {
                content = UpgradeCablePlugs(root, screen);
                root = JsonSerializer.Deserialize<JsonElement>(content);
                model = root.Deserialize<T>(HmiJson.Options)!;
            }
            if (model is WidgetBundle bundle)
            {
                for (var index = 0; index < bundle.Widgets.Count; index++)
                {
                    try { _ = new WidgetRules(bundle.Widgets[index]); }
                    catch (ArgumentException error) { throw Error("HMI001", $"/widgets/{index}/dynamicSlots", error.Message); }
                }
            }
            return new(file, model, root.Clone(), bytes, Hash(bytes)) { ContentBytes = content };
        }
        catch (JsonException error)
        {
            throw new ProjectFileException([new Diagnostic("HMI001", "error", file, error.Path ?? "", error.Message,
                Line: (int?)(error.LineNumber + 1), Column: (int?)(error.BytePositionInLine + 1))]);
        }

        void CheckVersion(JsonElement root, string path)
        {
            if (!root.TryGetProperty("schemaVersion", out var version) ||
                version.ValueKind != JsonValueKind.String || version.GetString() != HmiJson.SchemaVersion)
                throw Error("HMI002", path + "/schemaVersion", $"Expected schemaVersion '{HmiJson.SchemaVersion}'.");
        }

        ProjectFileException Error(string code, string path, string message) =>
            new([Diagnostic.Error(code, file, path, message)]);
    }

    public static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static byte[] UpgradeCablePlugs(JsonElement original, ScreenDefinition screen)
    {
        var page = JsonNode.Parse(original.GetRawText())!.AsObject();
        var nodes = page["nodes"]!.AsArray();
        var connections = screen.Edges.SelectMany(edge => new[] { edge.Source, edge.Target })
            .ToLookup(endpoint => endpoint.NodeId, endpoint => endpoint.PortId, StringComparer.Ordinal);
        for (var i = 0; i < screen.Nodes.Count; i++)
        {
            var node = screen.Nodes[i];
            if (node.WidgetId != "connector-plug") continue;
            var ports = connections[node.Id];
            var top = ports.Contains("top");
            var bottom = ports.Contains("bottom");
            var up = bottom && !top || top == bottom && WidgetRules.IsMode(node, "plugKind", "chevron-up");
            var entry = nodes[i]!.AsObject();
            entry["widgetId"] = "cable-terminal";
            var props = entry["props"]!.AsObject();
            props.Remove("plugKind");
            if (!props.ContainsKey("label")) props["label"] = "L1";
            // Keep both ports on an unwired legacy symbol. A single wired side takes precedence over the old glyph.
            props["terminalMode"] = top == bottom ? "through" : "end";
            props["terminalDirection"] = up ? "up" : "down";
        }
        return JsonSerializer.SerializeToUtf8Bytes(page);
    }

    private static byte[] ReadBundle(string path)
    {
        try { return File.ReadAllBytes(path); }
        catch (FileNotFoundException) { return EmptyBundle(); }
        catch (DirectoryNotFoundException) { return EmptyBundle(); }
    }

    private static byte[] EmptyBundle() => """{"schemaVersion":"1.0","widgets":[]}"""u8.ToArray();

    private static JsonSchema Schema(string name)
    {
        using var stream = typeof(ProjectLoader).Assembly.GetManifestResourceStream($"{name}.schema.json")!;
        using var reader = new StreamReader(stream);
        return JsonSchema.FromText(reader.ReadToEnd());
    }

    private static void Validate(JsonSchema schema, JsonElement data, string prefix, string file, bool isTagCatalog = false)
    {
        var input = JsonNode.Parse(data.GetRawText());
        if (isTagCatalog)
        {
            PrepareCatalogNumbers(input, file);
            SanitizeOutOfDecimalNumbers(input);
        }
        // JsonSchema.Net caches evaluation state on each shared schema. Keep evaluation
        // and diagnostic materialization together while other schema types run independently.
        lock (schema)
        {
            var results = schema.Evaluate(input,
                new EvaluationOptions { OutputFormat = OutputFormat.Hierarchical, RequireFormatValidation = true });
            if (results.IsValid) return;

            var errors = Failures(results).Distinct().ToList();
            if (errors.Count == 0) errors.Add(Create("", "JSON violates the HMI schema."));
            throw new ProjectFileException(errors);
        }

        IEnumerable<Diagnostic> Failures(EvaluationResults result)
        {
            // Failed predicates select a branch. Only the selected branch can invalidate the instance.
            var evaluationPath = result.EvaluationPath.ToString();
            if (result.IsValid || evaluationPath.EndsWith("/if", StringComparison.Ordinal)) yield break;
            var path = result.InstanceLocation.ToString();
            if (path.EndsWith("/address/s7/scale", StringComparison.Ordinal))
                yield return Create(path, "S7 scale must be a nonzero number.");
            else if (path.EndsWith("/address/modbus/scale", StringComparison.Ordinal))
                yield return Create(path, "Modbus scale must be a nonzero number.");
            else if (result.Errors is { } messages)
                foreach (var message in messages.Values)
                    yield return Create(path, message);
            foreach (var child in result.Details)
                foreach (var failure in Failures(child)) yield return failure;
        }

        Diagnostic Create(string path, string message)
        {
            var code = path.EndsWith("/alarm/deadband", StringComparison.Ordinal) ||
                       path.EndsWith("/alarm/delaySec", StringComparison.Ordinal) ? "HMI010" :
                       path.Contains("/address/s7/", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/scale", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/byteOrder", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/rawType", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/writeFunc", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/bitOffset", StringComparison.Ordinal) ? "HMI011" : "HMI001";
            return Diagnostic.Error(code, file, prefix + path, message);
        }
    }

    private static void PrepareCatalogNumbers(JsonNode? input, string file)
    {
        if (input is not JsonObject catalog) return;
        var errors = new List<Diagnostic>();
        PrepareDeviceNumbers(catalog, file, errors);
        PrepareModbusNumbers(catalog, file, errors);
        PrepareAdsNumbers(catalog, file, errors);
        PrepareTagNumbers(catalog, file, errors);
        if (errors.Count > 0) throw new ProjectFileException(errors);
    }

    private static void PrepareDeviceNumbers(JsonObject catalog, string file, List<Diagnostic> errors)
    {
        if (catalog["devices"] is not JsonArray devices) return;
        for (var index = 0; index < devices.Count; index++)
        {
            if (devices[index] is not JsonObject device) continue;
            var prefix = $"/devices/{index}";
            CheckDecimalInteger(device, "pollIntervalMs", prefix, file, errors,
                "Device pollIntervalMs must be an integer.");
            if (device["s7"] is JsonObject s7)
            {
                var s7Prefix = prefix + "/s7";
                CheckDecimalInteger(s7, "rack", s7Prefix, file, errors, "S7 rack must be an integer.");
                CheckDecimalInteger(s7, "slot", s7Prefix, file, errors, "S7 slot must be an integer.");
                CheckDecimalInteger(s7, "port", s7Prefix, file, errors, "S7 port must be an integer.");
                CheckDecimalInteger(s7, "timeoutMs", s7Prefix, file, errors, "S7 timeoutMs must be an integer.");
                if (s7["heartbeat"] is JsonObject pulse)
                    CheckDecimalInteger(pulse, "timeoutMs", s7Prefix + "/heartbeat", file, errors,
                        "S7 heartbeat timeoutMs must be an integer.");
            }
            if (device["modbus"] is JsonObject modbus)
            {
                var modbusPrefix = prefix + "/modbus";
                CheckDecimalInteger(modbus, "port", modbusPrefix, file, errors,
                    "Modbus port must be an integer between 1 and 65535.");
                CheckDecimalInteger(modbus, "baudRate", modbusPrefix, file, errors,
                    "Modbus baudRate must be an integer.");
                CheckDecimalInteger(modbus, "dataBits", modbusPrefix, file, errors,
                    "Modbus dataBits must be an integer.");
                CheckDecimalInteger(modbus, "stopBits", modbusPrefix, file, errors,
                    "Modbus stopBits must be an integer.");
                CheckDecimalInteger(modbus, "unitId", modbusPrefix, file, errors,
                    "Modbus unitId must be an integer between 0 and 255.");
                if (modbus["heartbeat"] is JsonObject heartbeat)
                    CheckDecimalInteger(heartbeat, "timeoutMs", modbusPrefix + "/heartbeat", file, errors,
                        "Modbus heartbeat timeoutMs must be an integer between 500 and 300000.");
            }
        }
    }

    private static void PrepareModbusNumbers(JsonObject catalog, string file, List<Diagnostic> errors)
    {
        if (catalog["tags"] is not JsonArray tags) return;
        for (var index = 0; index < tags.Count; index++)
        {
            if (tags[index] is not JsonObject tag || tag["address"] is not JsonObject address ||
                address["modbus"] is not JsonObject modbus) continue;
            var prefix = $"/tags/{index}/address/modbus";
            CheckDecimalInteger(modbus, "offset", prefix, file, errors,
                "Modbus offset must be an integer between 0 and 65535.");
            CheckDecimalInteger(modbus, "bitOffset", prefix, file, errors,
                "Modbus bitOffset must be an integer between 0 and 15.");
            if (TryGetJsonNumber(modbus, "scale", out var scale))
            {
                if (!scale.TryGetDouble(out var number) || !double.IsFinite(number) || number == 0)
                    errors.Add(Diagnostic.Error("HMI011", file, prefix + "/scale",
                        "Modbus scale must be a nonzero finite number."));
                // The schema library uses decimal when comparing const values. For its zero check,
                // a confirmed nonzero double outside decimal's range is equivalent to 1 or -1.
                // The original JSON still supplies the model and file bytes.
                else if (!scale.TryGetDecimal(out var decimalScale) || decimalScale == 0)
                    modbus["scale"] = number > 0 ? 1 : -1;
            }
            CheckFiniteFloat(modbus, "bias", prefix, file, errors, "HMI001", "Modbus bias must be a finite number.");
        }
    }

    private static void PrepareAdsNumbers(JsonObject catalog, string file, List<Diagnostic> errors)
    {
        if (catalog["devices"] is JsonArray devices)
        {
            for (var index = 0; index < devices.Count; index++)
            {
                if (devices[index] is not JsonObject device || device["ads"] is not JsonObject ads) continue;
                var prefix = $"/devices/{index}/ads";
                CheckDecimalIntegerRange(ads, "adsPort", prefix, 1, 65535, file, errors);
                CheckDecimalIntegerRange(ads, "timeoutMs", prefix, 200, 30000, file, errors);
                CheckDecimalIntegerRange(ads, "readBatchSize", prefix, 1, 1000, file, errors);
            }
        }

        if (catalog["tags"] is JsonArray tags)
        {
            for (var index = 0; index < tags.Count; index++)
            {
                if (tags[index] is not JsonObject tag || tag["address"] is not JsonObject address ||
                    address["ads"] is not JsonObject ads) continue;
                var prefix = $"/tags/{index}/address/ads";
                CheckDecimalIntegerRange(ads, "stringLength", prefix, 1, 65535, file, errors);
                CheckDecimalIntegerRange(ads, "sourceIndexGroup", prefix, 0, 4294967295, file, errors);
                CheckDecimalIntegerRange(ads, "sourceIndexOffset", prefix, 0, 4294967295, file, errors);
            }
        }
    }

    private static void PrepareTagNumbers(JsonObject catalog, string file, List<Diagnostic> errors)
    {
        if (catalog["tags"] is not JsonArray tags) return;
        for (var index = 0; index < tags.Count; index++)
        {
            if (tags[index] is not JsonObject tag) continue;
            var prefix = $"/tags/{index}";
            if (tag["derived"] is JsonObject rule)
            {
                CheckDecimalInteger(rule, "defaultValue", prefix + "/derived", file, errors,
                    "Derived defaultValue must be an integer.");
                if (rule["cases"] is JsonArray cases)
                    for (var i = 0; i < cases.Count; i++)
                        if (cases[i] is JsonObject branch)
                            CheckDecimalInteger(branch, "value", $"{prefix}/derived/cases/{i}", file, errors,
                                "Derived case value must be an integer.");
            }
            if (tag["address"] is JsonObject address && address["s7"] is JsonObject s7)
            {
                var path = prefix + "/address/s7";
                CheckDecimalInteger(s7, "stringLength", path, file, errors, "S7 stringLength must be an integer.");
                CheckFiniteFloat(s7, "scale", path, file, errors, "HMI011", "S7 scale must be a finite number.");
                CheckFiniteFloat(s7, "bias", path, file, errors, "HMI011", "S7 bias must be a finite number.");
            }
            if (tag["writeLimits"] is JsonObject limits)
            {
                // Compare against the original token before schema evaluation or decimal rounding.
                foreach (var key in new[] { "min", "max", "step" })
                    if (TryGetJsonNumber(limits, key, out var token) &&
                        (!token.TryGetDecimal(out var number) ||
                         !JsonElement.DeepEquals(token, JsonSerializer.SerializeToElement(number))))
                        errors.Add(Diagnostic.Error("HMI011", file, $"{prefix}/writeLimits/{key}",
                            "写入限值超出可精确表示的十进制范围。"));
            }
            if (TryGetJsonNumber(tag, "initialValue", out var initial))
            {
                var dataType = tag["dataType"] is JsonValue typeValue && typeValue.TryGetValue<string>(out var text)
                    ? text : null;
                if (dataType is "float32" or "float64")
                    CheckFiniteFloat(tag, "initialValue", prefix, file, errors, "HMI001",
                        "Initial value must be a finite number.");
                else if (!initial.TryGetDecimal(out _))
                    errors.Add(Diagnostic.Error("HMI001", file, prefix + "/initialValue",
                        "Initial value must be an integer within the supported range."));
            }

            if (tag["alarm"] is JsonObject alarm)
            {
                var alarmPrefix = prefix + "/alarm";
                CheckFiniteFloat(alarm, "hh", alarmPrefix, file, errors, "HMI001", "Alarm hh must be a finite number.");
                CheckFiniteFloat(alarm, "h", alarmPrefix, file, errors, "HMI001", "Alarm h must be a finite number.");
                CheckFiniteFloat(alarm, "l", alarmPrefix, file, errors, "HMI001", "Alarm l must be a finite number.");
                CheckFiniteFloat(alarm, "ll", alarmPrefix, file, errors, "HMI001", "Alarm ll must be a finite number.");
                CheckFiniteFloat(alarm, "deadband", alarmPrefix, file, errors, "HMI010",
                    "Alarm deadband must be a finite nonnegative number.");
                CheckFiniteFloat(alarm, "delaySec", alarmPrefix, file, errors, "HMI010",
                    "Alarm delaySec must be a finite nonnegative number.");
            }

            if (tag["history"] is JsonObject history)
            {
                var historyPrefix = prefix + "/history";
                CheckDecimalInteger(history, "retentionDays", historyPrefix, file, errors,
                    "History retentionDays must be an integer.");
                CheckFiniteFloat(history, "intervalSec", historyPrefix, file, errors, "HMI001",
                    "History intervalSec must be a finite positive number.");
                CheckFiniteFloat(history, "deadband", historyPrefix, file, errors, "HMI001",
                    "History deadband must be a finite nonnegative number.");
            }
        }
    }

    private static void CheckDecimalInteger(JsonObject item, string field, string prefix, string file,
        List<Diagnostic> errors, string message)
    {
        if (TryGetJsonNumber(item, field, out var value) && IsOutOfDecimalOrSubnormal(value))
            errors.Add(Diagnostic.Error("HMI001", file, $"{prefix}/{field}", message));
    }

    private static void CheckDecimalIntegerRange(JsonObject item, string field, string prefix, long min, long max,
        string file, List<Diagnostic> errors)
    {
        if (TryGetJsonNumber(item, field, out var value) && IsOutOfDecimalOrSubnormal(value))
            errors.Add(Diagnostic.Error("HMI001", file, $"{prefix}/{field}",
                $"ADS {field} must be an integer between {min} and {max}."));
    }

    private static void CheckFiniteFloat(JsonObject item, string field, string prefix, string file,
        List<Diagnostic> errors, string code, string message)
    {
        if (!TryGetJsonNumber(item, field, out var value)) return;
        if (!value.TryGetDouble(out var number) || !double.IsFinite(number))
        {
            errors.Add(Diagnostic.Error(code, file, $"{prefix}/{field}", message));
            return;
        }
        if (value.TryGetDecimal(out var dec) && (dec != 0 || number == 0)) return;

        // The schema library uses decimal for numeric comparisons. Keep a sign/zero-faithful
        // representative on the temporary node; models and saved bytes still use the original JSON.
        item[field] = number > 0 ? 1m : number < 0 ? -1m : 0m;
    }

    private static void SanitizeOutOfDecimalNumbers(JsonNode? node)
    {
        switch (node)
        {
            case JsonObject obj:
                foreach (var key in obj.Select(pair => pair.Key).ToArray())
                {
                    var child = obj[key];
                    if (TryGetOutOfDecimalPlaceholder(child, out var placeholder)) obj[key] = placeholder;
                    else SanitizeOutOfDecimalNumbers(child);
                }
                break;
            case JsonArray array:
                for (var i = 0; i < array.Count; i++)
                {
                    var child = array[i];
                    if (TryGetOutOfDecimalPlaceholder(child, out var placeholder)) array[i] = placeholder;
                    else SanitizeOutOfDecimalNumbers(child);
                }
                break;
        }
    }

    private static bool TryGetOutOfDecimalPlaceholder(JsonNode? node, out decimal placeholder)
    {
        placeholder = 0m;
        if (node is not JsonValue scalar || !scalar.TryGetValue(out JsonElement element) ||
            element.ValueKind != JsonValueKind.Number || !IsOutOfDecimalOrSubnormal(element))
            return false;

        var negative = element.GetRawText().AsSpan().TrimStart().StartsWith("-");
        placeholder = negative ? -1.5m : 1.5m;
        return true;
    }

    private static bool IsOutOfDecimalOrSubnormal(JsonElement value) =>
        !value.TryGetDecimal(out var dec) || (dec == 0m && (!value.TryGetDouble(out var number) || number != 0));

    private static bool TryGetJsonNumber(JsonObject item, string field, out JsonElement value)
    {
        value = default;
        return item[field] is JsonValue scalar && scalar.TryGetValue(out value) && value.ValueKind == JsonValueKind.Number;
    }
}
