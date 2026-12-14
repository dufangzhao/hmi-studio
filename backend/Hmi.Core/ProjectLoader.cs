using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Json.Schema;

namespace Hmi.Core;

public sealed record ProjectFile<T>(string File, T Data, JsonElement Json, byte[] Bytes, string Etag);

public sealed record ProjectSnapshot(string Directory, ProjectFile<ProjectDefinition> Project,
    ProjectFile<TagCatalog> Tags, ProjectFile<WidgetBundle> Widgets,
    IReadOnlyDictionary<string, ProjectFile<ScreenDefinition>> Screens);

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

    public static ProjectLoad Load(string directory, string? manifestsPath = null, ProjectFile<TagCatalog>? lockedTags = null)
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

        var snapshot = new ProjectSnapshot(directory, project, tags, widgets, screens);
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
            if (model is WidgetBundle bundle)
            {
                for (var index = 0; index < bundle.Widgets.Count; index++)
                {
                    try { _ = new WidgetRules(bundle.Widgets[index]); }
                    catch (ArgumentException error) { throw Error("HMI001", $"/widgets/{index}/dynamicSlots", error.Message); }
                }
            }
            return new(file, model, root.Clone(), bytes, Hash(bytes));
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
        if (isTagCatalog) PrepareModbusNumbers(input, file);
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
            if (path.EndsWith("/address/modbus/scale", StringComparison.Ordinal))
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
                       path.EndsWith("/address/modbus/scale", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/byteOrder", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/rawType", StringComparison.Ordinal) ||
                       path.EndsWith("/address/modbus/writeFunc", StringComparison.Ordinal) ? "HMI011" : "HMI001";
            return Diagnostic.Error(code, file, prefix + path, message);
        }
    }

    private static void PrepareModbusNumbers(JsonNode? input, string file)
    {
        if (input is not JsonObject catalog || catalog["tags"] is not JsonArray tags) return;
        for (var index = 0; index < tags.Count; index++)
        {
            if (tags[index] is not JsonObject tag || tag["address"] is not JsonObject address ||
                address["modbus"] is not JsonObject modbus) continue;
            if (Number(modbus, "offset", out var offset) && !offset.TryGetDecimal(out _))
                throw new ProjectFileException([Diagnostic.Error("HMI001", file, $"/tags/{index}/address/modbus/offset",
                    "Modbus offset must be an integer between 0 and 65535.")]);
            if (!Number(modbus, "scale", out var scale)) continue;
            if (!scale.TryGetDouble(out var number) || !double.IsFinite(number) || number == 0)
                throw new ProjectFileException([Diagnostic.Error("HMI011", file, $"/tags/{index}/address/modbus/scale",
                    "Modbus scale must be a nonzero finite number.")]);

            // The schema library uses decimal when comparing const values. For its zero check,
            // a confirmed nonzero double outside decimal's range is equivalent to 1.
            // The original JSON still supplies the model and file bytes.
            if (!scale.TryGetDecimal(out var decimalScale) || decimalScale == 0) modbus["scale"] = 1;
        }

        static bool Number(JsonObject item, string field, out JsonElement value)
        {
            value = default;
            return item[field] is JsonValue scalar && scalar.TryGetValue(out value) && value.ValueKind == JsonValueKind.Number;
        }
    }
}
