using System.Text.Json;
using Hmi.Core;

namespace Hmi.Storage;

public interface IHistorianStore
{
    ValueTask AppendAsync(TagRuntimeValue sample, CancellationToken cancellationToken = default);
    IAsyncEnumerable<TagRuntimeValue> ReadAsync(string tagId, long fromMs, long toMs,
        CancellationToken cancellationToken = default);
}

public interface IAuditSink
{
    ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default);
}

public interface IAlarmStore
{
    ValueTask SaveAsync(AlarmEvent alarm, CancellationToken cancellationToken = default);
    IAsyncEnumerable<AlarmEvent> ReadActiveAsync(CancellationToken cancellationToken = default);
}

public sealed record AlarmEvent(string Id, string TagId, string RuleType, string Priority, string State, long RaisedAtMs,
    JsonElement TriggerValue, double? Threshold = null, long? AckedAtMs = null, string? AckedBy = null,
    long? ReturnedAtMs = null, string? Message = null);

public sealed record AuditEntry(long TsMs, string Actor, string Role, string ClientIp, string Action, string TagId,
    string RequestId, string Result, JsonElement OldValue, JsonElement NewValue, string? ScreenId = null, string? NodeId = null,
    string? Reason = null, string? Code = null, string? InterlockTag = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    JsonElement InterlockValue = default, string? InterlockQuality = null);
