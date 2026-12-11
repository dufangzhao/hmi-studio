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

        api.MapGet("/audit", async (long? from, long? to, string? actor, string? tagId, string? action,
            string? result, int? limit, int? offset, IAuditReader store, CancellationToken ct) =>
        {
            if (from > to || limit is < 1 or > 1000 || offset < 0)
                return Results.BadRequest(new { code = "INVALID_AUDIT_QUERY", message = "Check the date range and pagination." });
            return Results.Ok(await store.QueryAsync(new(from, to, actor, tagId, action, result,
                limit ?? 100, offset ?? 0), ct));
        }).RequireRole(HmiRoles.Operator);

        reads.MapGet("/alarms", async (string? scope, string? priority, string? tagId, int? limit,
            IAlarmStore store, CancellationToken ct) =>
        {
            if (scope is not (null or "active" or "history") ||
                priority is not (null or "critical" or "high" or "medium" or "low") || limit is < 1 or > 1000)
                return Results.BadRequest(new { code = "INVALID_ALARM_QUERY", message = "Check the scope, priority and limit." });
            return Results.Ok(new { alarms = await store.QueryAsync(new(scope ?? "active", priority, tagId, limit ?? 100), ct) });
        });

        api.MapPost("/alarms/{id:long}/ack", async (long id, HttpContext context, ProjectSession session, CancellationToken ct) =>
        {
            var alarm = await session.AckAsync(id, context.Principal()!, HmiAccess.ClientIp(context), ct);
            return alarm is null ? Results.NotFound() : Results.Ok(new { alarm });
        }).RequireRole(HmiRoles.Operator);

        api.MapPost("/alarms/ack-all", async (HttpContext context, ProjectSession session, CancellationToken ct) =>
        {
            var alarms = await session.AckAllAsync(context.Principal()!, HmiAccess.ClientIp(context), ct);
            return Results.Ok(new { count = alarms.Count, alarms });
        }).RequireRole(HmiRoles.Operator);
    }

    private static async Task<IResult> ReadHistoryAsync(string? tagId, long? from, long? to, int? maxPoints,
        HttpRequest request, ProjectSession session, IHistorianStore store, CancellationToken ct)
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

        var project = (await session.CaptureAsync()).Project;
        var tag = project.Tags.Data.Tags.FirstOrDefault(definition => definition.Id == tagId);
        if (tag is null) return Results.NotFound();

        var points = await store.QueryAsync(tag.Id, start, end, limit, ct);
        return Results.Ok(new HistoryResponse(tag.Id, tag.Name, tag.Unit, start, end, tag.Alarm, points));
    }

    private sealed record HistoryResponse(string TagId, string Name,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Unit, long FromMs, long ToMs,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] AlarmConfig? Alarm, IReadOnlyList<HistoryPoint> Points);
}
