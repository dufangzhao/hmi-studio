using System.Text.Json;
using Hmi.Core;

namespace Hmi.Storage;

public interface IHistorianStore
{
    public const int MinPoints = 4;
    public const int MaxPoints = 10_000;
    public const int MaxAnalysisSamples = 100_000;

    ValueTask AppendBatchAsync(IReadOnlyList<TagRuntimeValue> samples, CancellationToken cancellationToken = default);
    ValueTask<IReadOnlyList<HistoryPoint>> QueryAsync(string tagId, long fromMs, long toMs, int maxPoints,
        CancellationToken cancellationToken = default);
    // One SQLite snapshot. Return null on overflow, never a partial or downsampled data set.
    IReadOnlyList<IReadOnlyList<HistoryPoint>>? ReadSamples(IReadOnlyList<string> ids, long fromMs, long toMs,
        CancellationToken cancellationToken);
    ValueTask<int> PruneOlderThanAsync(string tagId, long cutoffUtcMs, CancellationToken cancellationToken = default);
}

public sealed record HistoryPoint(long TsMs, JsonElement Value, string Quality);

public interface IAuditSink
{
    ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default);
}

public interface IAuditReader
{
    ValueTask<AuditQueryPage> QueryAsync(AuditQuery filter, CancellationToken cancellationToken = default);
}

public sealed record AuditQuery(long? FromMs = null, long? ToMs = null, string? Actor = null, string? TagId = null,
    string? Action = null, string? Result = null, int Limit = 100, int Offset = 0);
public sealed record AuditQueryPage(IReadOnlyList<AuditEntry> Items, long Total);

public interface IAlarmStore
{
    ValueTask<long> InsertAsync(AlarmEvent alarm, CancellationToken cancellationToken = default);
    ValueTask UpdateStateAsync(AlarmEvent alarm, CancellationToken cancellationToken = default);
    ValueTask AcknowledgeAsync(IReadOnlyList<AlarmAcknowledgement> changes, CancellationToken cancellationToken = default);
    ValueTask<IReadOnlyList<AlarmEvent>> ListActiveAsync(CancellationToken cancellationToken = default);
    ValueTask<IReadOnlyList<AlarmEvent>> QueryAsync(AlarmQuery filter, CancellationToken cancellationToken = default);
}

public sealed record AlarmEvent(long Id, string TagId, string RuleType, string Priority, string State, long RaisedAtMs,
    JsonElement TriggerValue, double? Threshold = null, long? AckedAtMs = null, string? AckedBy = null,
    long? ReturnedAtMs = null, string? Message = null);

public sealed record AlarmAcknowledgement(AlarmEvent Alarm, AuditEntry Audit);
public sealed record AlarmQuery(string Scope = "active", string? Priority = null, string? TagId = null,
    int Limit = 100, string? GroupFilter = null, long? FromMs = null, long? ToMs = null,
    string? State = null, long? Id = null);

public sealed record AuditEntry(long TsMs, string Actor, string Role, string ClientIp, string Action, string TagId,
    string RequestId, string Result, JsonElement OldValue, JsonElement NewValue, string? ScreenId = null, string? NodeId = null,
    string? Reason = null, string? Code = null, string? InterlockTag = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    JsonElement InterlockValue = default, string? InterlockQuality = null);
