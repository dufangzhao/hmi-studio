using System.Text;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Ai;

public sealed record ScreenDiff(string[] AddedNodes, string[] ModifiedNodes, string[] RemovedNodes,
    string[] AddedEdges, string[] ModifiedEdges, string[] RemovedEdges);
public sealed record ScreenProposal(string Summary, string ScreenId, bool Valid, IReadOnlyList<Diagnostic> Diagnostics,
    ScreenDiff Diff, JsonElement Screen, string BaseEtag, bool FromDraft);
public sealed record TagsDiff(string[] AddedTags, string[] ModifiedTags, string[] RemovedTags);
public sealed record TagsProposal(string Summary, bool Valid, IReadOnlyList<Diagnostic> Diagnostics,
    TagsDiff Diff, JsonElement TagsCatalog, string BaseEtag);

internal sealed class HmiAuthoringTools(ProjectSnapshot project, string screenId, ProjectFile<ScreenDefinition>? draft)
{
    public static IReadOnlyList<ProviderTool> Definitions { get; } =
    [
        Define("get_project_overview", "Read project metadata, screen index, devices, and counts."),
        Define("get_screen", "Read a complete screen, preferring the user's active draft.",
            """{"screenId":{"type":"string"}}""", "screenId"),
        Define("list_widgets", "Read widget definitions, including props, ports, tag slots and declared style capabilities."),
        Define("list_tags", "Search tag definitions by group and/or keyword. Limit defaults to 60, maximum 100.",
            """{"group":{"type":"string"},"query":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":100}}"""),
        Define("find_tag_refs", "Find a tag's screen bindings and alarm configuration.",
            """{"tagId":{"type":"string"}}""", "tagId"),
        Define("validate_screen_draft", "Validate a complete screen JSON object and return all diagnostics.",
            """{"screen":{"type":"object","description":"Complete HMI screen including schemaVersion, id, title, revision, canvas, nodes and edges."}}""", "screen"),
        Define("propose_screen_patch", "Return a screen proposal for review. First validate this screen and fix all errors.",
            """{"summary":{"type":"string"},"screen":{"type":"object","description":"Complete validated screen JSON, not a partial patch."}}""", "summary", "screen"),
        Define("propose_tags_patch", "Return a tag catalog proposal for review. Upserts must be complete tag definitions.",
            """{"summary":{"type":"string"},"upsertTags":{"type":"array","items":{"type":"object"}},"removeTagIds":{"type":"array","items":{"type":"string"}}}""", "summary")
    ];

    public ScreenProposal? ScreenProposal { get; private set; }
    public TagsProposal? TagsProposal { get; private set; }

    public ProjectFile<ScreenDefinition>? Screen(string id) => draft?.Data.Id == id
        ? draft : project.Screens.GetValueOrDefault(id);

    public ToolResult Execute(string name, JsonElement arguments)
    {
        if (arguments.ValueKind != JsonValueKind.Object)
            return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "Expected a JSON object.");

        try
        {
            return name switch
            {
                "get_project_overview" => Overview(),
                "get_screen" => GetScreen(Read<ScreenArgs>(arguments)),
                "list_widgets" => ToolResult.Success("Loaded widget definitions.", project.Widgets.Json),
                "list_tags" => ListTags(Read<TagSearchArgs>(arguments)),
                "find_tag_refs" => FindRefs(Read<TagRefArgs>(arguments)),
                "validate_screen_draft" => ValidateScreen(Read<ValidateArgs>(arguments)),
                "propose_screen_patch" => ProposeScreen(Read<ScreenProposalArgs>(arguments)),
                "propose_tags_patch" => ProposeTags(Read<TagsProposalArgs>(arguments)),
                _ => ToolResult.Error("UNKNOWN_TOOL", "This tool is not available.")
            };
        }
        catch (ProjectFileException error)
        {
            var report = new DiagnosticsReport(error.Diagnostics);
            return ValidationResult(report);
        }
        catch (JsonException)
        {
            return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "Arguments do not match the tool parameters.");
        }
    }

    private ToolResult Overview() => ToolResult.Success("Loaded project overview.", new
    {
        Project = project.Project.Json,
        Devices = project.Tags.Json.GetProperty("devices"),
        TagCount = project.Tags.Data.Tags.Count,
        WidgetCount = project.Widgets.Data.Widgets.Count
    });

    private ToolResult GetScreen(ScreenArgs args) => Screen(args.ScreenId) is { } screen
        ? ToolResult.Success($"{screen.Data.Id} ({screen.Data.Nodes.Count} nodes, {screen.Data.Edges.Count} edges)", screen.Json)
        : ToolResult.Error("SCREEN_NOT_FOUND", "Screen was not found in the project.");

    private ToolResult ListTags(TagSearchArgs args)
    {
        var group = args.Group?.Trim();
        var query = args.Query?.Trim();
        var tags = project.Tags.Json.GetProperty("tags").EnumerateArray().Where(tag =>
            (string.IsNullOrEmpty(group) || string.Equals(Text(tag, "group"), group, StringComparison.OrdinalIgnoreCase)) &&
            (string.IsNullOrEmpty(query) || Matches(tag, "id", query) || Matches(tag, "name", query) ||
             Matches(tag, "group", query)))
            .ToArray();
        var limited = tags.Take(Math.Clamp(args.Limit ?? 60, 1, 100)).ToArray();
        return ToolResult.Success($"Returned {limited.Length} of {tags.Length} matching tags.",
            new { total = tags.Length, tags = limited });

        static bool Matches(JsonElement tag, string property, string keyword) =>
            Text(tag, property)?.Contains(keyword, StringComparison.OrdinalIgnoreCase) == true;
    }

    private ToolResult FindRefs(TagRefArgs args)
    {
        var refs = TagRefFinder.Find(ProjectWithDraft(), args.TagId);
        return ToolResult.Success($"Found {refs.NodeRefs.Count} screen bindings.", refs);
    }

    private ToolResult ValidateScreen(ValidateArgs args)
    {
        var screen = Parse<ScreenDefinition>(args.Screen, "screen");
        return ValidationResult(new(ProjectValidator.ValidateScreen(project, screen)));
    }

    private ToolResult ProposeScreen(ScreenProposalArgs args)
    {
        if (string.IsNullOrWhiteSpace(args.Summary))
            return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "A proposal summary is required.");
        var screen = Parse<ScreenDefinition>(args.Screen, "screen");
        if (!string.Equals(screen.Data.Id, screenId, StringComparison.Ordinal))
            return ToolResult.Error("SCREEN_ID_MISMATCH", $"This chat can only propose changes to screen '{screenId}'.");
        if (Screen(screenId) is not { } current)
            return ToolResult.Error("SCREEN_NOT_FOUND", "A proposal must target an existing screen.");

        var report = new DiagnosticsReport(ProjectValidator.ValidateScreen(project, screen with { File = current.File }));
        var nodes = Compare(current.Json, screen.Json, "nodes");
        var edges = Compare(current.Json, screen.Json, "edges");
        var diff = new ScreenDiff(nodes.Added, nodes.Modified, nodes.Removed, edges.Added, edges.Modified, edges.Removed);
        ScreenProposal = new(args.Summary, screen.Data.Id, report.Valid, report.Diagnostics, diff, screen.Json,
            current.Etag, draft is not null);
        return new(report.Valid, $"+{nodes.Added.Length} / ~{nodes.Modified.Length} / -{nodes.Removed.Length} nodes, " +
            $"+{edges.Added.Length} / ~{edges.Modified.Length} / -{edges.Removed.Length} edges, {report.ErrorCount} errors.",
            new { report.Valid, report.Diagnostics, diff });
    }

    private ToolResult ProposeTags(TagsProposalArgs args)
    {
        if (string.IsNullOrWhiteSpace(args.Summary))
            return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "A proposal summary is required.");
        var upserts = args.UpsertTags ?? [];
        var removes = (args.RemoveTagIds ?? []).ToHashSet(StringComparer.Ordinal);
        var replacements = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var tag in upserts)
        {
            var id = Text(tag, "id");
            if (string.IsNullOrWhiteSpace(id))
                return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "Each upsert needs a tag object with a nonempty ID.");
            if (!replacements.TryAdd(id, tag) || removes.Contains(id))
                return ToolResult.Error("INVALID_TOOL_ARGUMENTS", "Tag upserts must have unique IDs disjoint from removals.");
        }

        var baseline = project.Tags.Json;
        var original = baseline.GetProperty("tags").EnumerateArray().ToArray();
        var existing = original.Select(Id).ToHashSet(StringComparer.Ordinal);
        var tags = original.Where(tag => !removes.Contains(Id(tag)))
            .Select(tag => replacements.GetValueOrDefault(Id(tag), tag))
            .Concat(upserts.Where(tag => !existing.Contains(Id(tag))))
            .ToArray();
        var catalog = JsonSerializer.SerializeToElement(baseline.EnumerateObject().ToDictionary(
            property => property.Name, property => property.Name == "tags" ? JsonSerializer.SerializeToElement(tags) : property.Value));
        IReadOnlyList<Diagnostic> diagnostics;
        try
        {
            var candidate = Parse<TagCatalog>(catalog, project.Tags.File);
            diagnostics = ProjectValidator.ValidateTags(project, candidate);
            if (draft is not null && removes.Count != 0)
                diagnostics = diagnostics.Concat(ProjectValidator.ValidateTags(ProjectWithDraft(), candidate)
                    .Where(diagnostic => diagnostic.Code == "HMI006")).Distinct().ToArray();
        }
        catch (ProjectFileException error) { diagnostics = error.Diagnostics; }

        var report = new DiagnosticsReport(diagnostics);
        var delta = Compare(baseline, catalog, "tags");
        var diff = new TagsDiff(delta.Added, delta.Modified, delta.Removed);
        TagsProposal = new(args.Summary, report.Valid, diagnostics, diff, catalog, project.Tags.Etag);
        return new(report.Valid, $"+{delta.Added.Length} / ~{delta.Modified.Length} / -{delta.Removed.Length} tags, " +
            $"{report.ErrorCount} errors.", new { report.Valid, report.Diagnostics, diff });
    }

    private ProjectSnapshot ProjectWithDraft() => draft is null ? project : project with
    {
        Screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(project.Screens, StringComparer.Ordinal)
        {
            [draft.Data.Id] = draft
        }
    };

    private static ToolResult ValidationResult(DiagnosticsReport report) =>
        new(report.Valid, $"Validation: {report.ErrorCount} errors, {report.WarningCount} warnings.", report);

    private static (string[] Added, string[] Modified, string[] Removed) Compare(
        JsonElement before, JsonElement after, string array)
    {
        var oldItems = ById(before);
        var newItems = ById(after);
        return (
            newItems.Keys.Where(id => !oldItems.ContainsKey(id)).ToArray(),
            newItems.Keys.Where(id => oldItems.TryGetValue(id, out var oldItem) &&
                                      !JsonElement.DeepEquals(oldItem, newItems[id])).ToArray(),
            oldItems.Keys.Where(id => !newItems.ContainsKey(id)).ToArray());

        Dictionary<string, JsonElement> ById(JsonElement doc) => doc.GetProperty(array).EnumerateArray()
            .DistinctBy(Id, StringComparer.Ordinal).ToDictionary(Id, StringComparer.Ordinal);
    }

    internal static ProjectFile<T> Parse<T>(JsonElement document, string file) =>
        ProjectLoader.Parse<T>(Encoding.UTF8.GetBytes(document.GetRawText()), file);

    private static string Id(JsonElement item) => item.GetProperty("id").GetString()!;

    private static string? Text(JsonElement item, string key) => item.ValueKind == JsonValueKind.Object &&
        item.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static T Read<T>(JsonElement arguments) => arguments.Deserialize<T>(HmiJson.Options)!;

    private static ProviderTool Define(string name, string description, string properties = "{}", params string[] required)
    {
        using var document = JsonDocument.Parse(properties);
        var schema = JsonSerializer.SerializeToElement(new
        {
            type = "object", properties = document.RootElement, required, additionalProperties = false
        });
        return new("function", new(name, description, schema));
    }

    private sealed record ScreenArgs(string ScreenId);
    private sealed record TagSearchArgs(string? Group = null, string? Query = null, int? Limit = null);
    private sealed record TagRefArgs(string TagId);
    private sealed record ValidateArgs(JsonElement Screen);
    private sealed record ScreenProposalArgs(string Summary, JsonElement Screen);
    private sealed record TagsProposalArgs(string Summary, JsonElement[]? UpsertTags = null, string[]? RemoveTagIds = null);
}

internal sealed record ToolResult(bool Ok, string Summary, object Data)
{
    public static ToolResult Success(string summary, object data) => new(true, summary, data);
    public static ToolResult Error(string code, string message) => new(false, message, new { code, message });
}
