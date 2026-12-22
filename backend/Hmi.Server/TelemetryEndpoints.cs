using System.Text.Json.Serialization;
using Hmi.Core;
using Hmi.Storage;

namespace Hmi.Server;

internal static class TelemetryEndpoints
{
    public static void MapTelemetry(this RouteGroupBuilder api, RouteGroupBuilder reads)
    {
        reads.MapGet("/history/{**tagId}", ReadHistoryAsync);
        reads.MapGet("/history", ReadHistoryAsync);
        reads.MapGet("/trend-analysis", ReadAnalysisAsync);

        api.MapGet("/audit", async (long? from, long? to, string? actor, string? tagId, string? action,
            string? result, int? limit, int? offset, ProjectRequest scopeProject, CancellationToken ct) =>
        {
            if (from > to || limit is < 1 or > 1000 || offset < 0)
                return Results.BadRequest(new { code = "INVALID_AUDIT_QUERY", message = "Check the date range and pagination." });
            return Results.Ok(await scopeProject.Audit.QueryAsync(new(from, to, actor, tagId, action, result,
                limit ?? 100, offset ?? 0), ct));
        }).RequireRole(HmiRoles.Operator);

        reads.MapGet("/alarms", async (string? scope, string? priority, string? tagId, string? groupFilter, int? limit,
            string? state, long? from, long? to, long? id,
            ProjectRequest scopeProject, CancellationToken ct) =>
        {
            if (scope is not (null or "active" or "history") || id is <= 0 || from > to ||
                state is not (null or "active_unack" or "active_ack" or "returned_unack" or "cleared") ||
                priority is not (null or "critical" or "high" or "medium" or "low") || limit is < 1 or > 1000)
                return Results.BadRequest(new { code = "INVALID_ALARM_QUERY", message = "Check the scope, priority and limit." });
            var query = new AlarmQuery(scope ?? "active", priority, tagId, limit ?? 100,
                string.IsNullOrWhiteSpace(groupFilter) ? null : groupFilter.Trim(), from, to, state, id);
            return Results.Ok(new { alarms = await scopeProject.Alarms.QueryAsync(query, ct) });
        });

        api.MapPost("/alarms/{id:long}/ack", async (long id, HttpContext context, ProjectRequest scopeProject, CancellationToken ct) =>
        {
            var alarm = await scopeProject.Session.AckAsync(id, context.Principal()!, HmiAccess.ClientIp(context), ct);
            return alarm is null ? Results.NotFound() : Results.Ok(new { alarm });
        }).RequireRole(HmiRoles.Operator);

        api.MapPost("/alarms/ack-selected", async (AlarmSelection selection, HttpContext context,
            ProjectRequest scopeProject, CancellationToken ct) =>
        {
            if (selection.Ids is not { Length: >= 1 and <= 1000 } ids || ids.Any(id => id <= 0))
                return Results.BadRequest(new { code = "INVALID_ALARM_SELECTION", message = "请选择 1 至 1000 条报警。" });
            var alarms = await scopeProject.Session.AckSelectedAsync(ids.ToHashSet(), context.Principal()!,
                HmiAccess.ClientIp(context), ct);
            return Results.Ok(new { count = alarms.Count, alarms });
        }).RequireRole(HmiRoles.Operator);

        api.MapPost("/alarms/ack-all", async (HttpContext context, ProjectRequest scopeProject, CancellationToken ct) =>
        {
            var alarms = await scopeProject.Session.AckAllAsync(context.Principal()!, HmiAccess.ClientIp(context), ct);
            return Results.Ok(new { count = alarms.Count, alarms });
        }).RequireRole(HmiRoles.Operator);
    }

    private sealed record AlarmSelection(long[]? Ids);

    private static async Task<IResult> ReadAnalysisAsync(HttpContext context, ProjectRequest scopeProject,
        long? from, long? to, CancellationToken ct)
    {
        context.Response.Headers.CacheControl = "no-store";
        var ids = context.Request.Query["tagId"].Select(id => id ?? "").ToArray();
        if (from is not { } start || to is not { } end || start < 0 || end > 253402300799999L || start > end ||
            ids.Length is < 1 or > 8 || ids.Any(ProjectValidator.IsBlankTagId) ||
            ids.Distinct(StringComparer.Ordinal).Count() != ids.Length)
            return Results.BadRequest(new { code = "INVALID_ANALYSIS_QUERY", message = "请选择 1 至 8 个不同的测点和有效时段。" });

        var project = (await scopeProject.Session.CaptureAsync()).Project;
        var tags = new List<TagDefinition>(ids.Length);
        foreach (var id in ids)
        {
            if (project.Tags.Data.Tags.Where(t => t.Id == id).Take(2).ToArray() is not
                [{ Access: "ro" or "rw", DataType: "int16" or "uint16" or "int32" or "uint32" or "float32" or "float64" } tag])
                return Results.BadRequest(new { code = "INVALID_ANALYSIS_TAG", message = $"「{id}」不是唯一可读的数值测点，请重新选择。" });
            tags.Add(tag);
        }

        var points = scopeProject.History.ReadSamples(ids, start, end, ct);
        if (points is null)
            return Results.BadRequest(new { code = "ANALYSIS_TOO_LARGE",
                message = "原始记录超过 10 万条，请缩短时段或减少曲线。" });
        return Results.Ok(new
        {
            tagsEtag = project.Tags.Etag,
            series = tags.Select((tag, i) => new HistoryResponse(tag.Id, tag.Name, tag.Unit, start, end, tag.Alarm, points[i]))
        });
    }

    private static async Task<IResult> ReadHistoryAsync(string? tagId, long? from, long? to, int? maxPoints,
        HttpRequest request, ProjectRequest scopeProject, CancellationToken ct)
    {
        const string prefix = "/api/history/";
        var raw = HmiApplication.RawPath(request);
        if (request.RouteValues.ContainsKey("tagId") && raw.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            tagId = Uri.UnescapeDataString(raw[prefix.Length..]);

        var end = to ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var start = from ?? Math.Max(end, long.MinValue + 3_600_000) - 3_600_000;
        var limit = maxPoints ?? 500;
        if (string.IsNullOrEmpty(tagId) || start > end || limit is < IHistorianStore.MinPoints or > IHistorianStore.MaxPoints)
            return Results.BadRequest(new { code = "INVALID_HISTORY_QUERY",
                message = $"Check tagId, the date range and maxPoints ({IHistorianStore.MinPoints}–{IHistorianStore.MaxPoints})." });

        var project = (await scopeProject.Session.CaptureAsync()).Project;
        var tag = project.Tags.Data.Tags.FirstOrDefault(definition => definition.Id == tagId);
        if (tag is null) return Results.NotFound();

        var points = await scopeProject.History.QueryAsync(tag.Id, start, end, limit, ct);
        return Results.Ok(new HistoryResponse(tag.Id, tag.Name, tag.Unit, start, end, tag.Alarm, points));
    }

    private sealed record HistoryResponse(string TagId, string Name,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Unit, long FromMs, long ToMs,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] AlarmConfig? Alarm, IReadOnlyList<HistoryPoint> Points);
}
