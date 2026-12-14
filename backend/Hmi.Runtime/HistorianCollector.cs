using System.Text.Json;
using Hmi.Core;
using Hmi.Storage;

namespace Hmi.Runtime;

public sealed class HistorianCollector(IHistorianStore store, TimeProvider? clock = null)
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Dictionary<string, SavedSample> _saved = new(StringComparer.Ordinal);
    private readonly Dictionary<string, TagRuntimeValue> _pendingGaps = new(StringComparer.Ordinal);

    public Task SampleAsync(TagCatalog catalog, IReadOnlyDictionary<string, TagRuntimeValue> values,
        CancellationToken ct = default) => SampleAsync(catalog.Tags, values, live: false, fullCatalog: true, ct);

    internal Task SampleLiveAsync(IEnumerable<TagDefinition> tags, IReadOnlyDictionary<string, TagRuntimeValue> values,
        bool fullCatalog, CancellationToken ct) => SampleAsync(tags, values, live: true, fullCatalog, ct);

    private async Task SampleAsync(IEnumerable<TagDefinition> tags, IReadOnlyDictionary<string, TagRuntimeValue> values,
        bool live, bool fullCatalog, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
            var tick = _clock.GetTimestamp();
            var batch = new List<TagRuntimeValue>();
            var updated = new Dictionary<string, SavedSample>(StringComparer.Ordinal);
            var configured = new HashSet<string>(StringComparer.Ordinal);
            foreach (var tag in tags)
            {
                if (tag.History is not { Enabled: true } config || !configured.Add(tag.Id) ||
                    !values.TryGetValue(tag.Id, out var current)) continue;
                _saved.TryGetValue(tag.Id, out var previous);
                var gap = _pendingGaps.GetValueOrDefault(tag.Id);
                if (live && gap is null && !Available(current) && (previous is null || Available(previous.Value)))
                {
                    // Keep one unseen outage per tag across a failed write. Recovery can retry
                    // the gap and the fresh sample together without queuing every offline poll.
                    gap = AtTime(current, previous);
                    _pendingGaps[tag.Id] = gap;
                }
                if (gap is not null)
                {
                    batch.Add(gap);
                    updated[tag.Id] = previous = new(gap, config, tick, current, KeepOrder: true);
                }
                if (previous is null || previous.Config != config ||
                    (live || gap is not null) && Available(previous.Value) != Available(current) ||
                    (!live || !ReferenceEquals(previous.Source, current)) &&
                    (config.Mode == "interval"
                        ? _clock.GetElapsedTime(previous.Tick, tick).TotalSeconds >= config.IntervalSec
                        : Changed(previous.Value, current, config.Deadband ?? 0, live)))
                {
                    var sample = AtTime(current, previous);
                    batch.Add(sample);
                    updated[tag.Id] = new(sample, config, tick, current, live || previous?.KeepOrder == true);
                }
            }

            if (fullCatalog)
            {
                foreach (var id in _saved.Keys.Where(id => !configured.Contains(id)).ToArray()) _saved.Remove(id);
                foreach (var id in _pendingGaps.Keys.Where(id => !configured.Contains(id)).ToArray()) _pendingGaps.Remove(id);
            }
            if (batch.Count > 0) await store.AppendBatchAsync(batch, ct);
            foreach (var (id, sample) in updated)
            {
                _saved[id] = sample;
                _pendingGaps.Remove(id);
            }

            // The history primary key holds one sample per tag and millisecond.
            TagRuntimeValue AtTime(TagRuntimeValue sample, SavedSample? previous) => sample with
            {
                TsMs = previous is not null && (live || previous.KeepOrder)
                    ? Math.Max(now, previous.Value.TsMs + 1) : now
            };
        }
        finally { _gate.Release(); }
    }

    public async Task PruneNowAsync(TagCatalog catalog, CancellationToken ct = default)
    {
        var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
        foreach (var tag in catalog.Tags.DistinctBy(tag => tag.Id))
        {
            if (tag.History is not { Enabled: true } config) continue;
            var cutoff = now - (config.RetentionDays ?? 90) * 86_400_000L;
            await store.PruneOlderThanAsync(tag.Id, cutoff, ct);
        }
    }

    private static bool Changed(TagRuntimeValue previous, TagRuntimeValue current, double deadband, bool live)
    {
        if (current.Quality != previous.Quality) return true;
        if (current.Value.ValueKind == JsonValueKind.Number && previous.Value.ValueKind == JsonValueKind.Number &&
            current.Value.TryGetDouble(out var number) && previous.Value.TryGetDouble(out var last))
            return (!live || number != last) && Math.Abs(number - last) >= deadband;
        return !JsonElement.DeepEquals(current.Value, previous.Value);
    }

    private static bool Available(TagRuntimeValue value) => HmiJson.IsUsableQuality(value.Quality) &&
        value.Value.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined);

    private sealed record SavedSample(TagRuntimeValue Value, HistoryConfig Config, long Tick, TagRuntimeValue Source, bool KeepOrder);
}
