using System.Text.Json;
using Hmi.Core;
using Hmi.Storage;

namespace Hmi.Runtime;

public sealed class HistorianCollector(IHistorianStore store, TimeProvider? clock = null)
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Dictionary<string, SavedSample> _saved = new(StringComparer.Ordinal);

    public async Task SampleAsync(TagCatalog catalog, IReadOnlyDictionary<string, TagRuntimeValue> values,
        CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
            var tick = _clock.GetTimestamp();
            var batch = new List<TagRuntimeValue>();
            var configs = new Dictionary<string, HistoryConfig>(StringComparer.Ordinal);
            foreach (var tag in catalog.Tags)
            {
                if (tag.History is not { Enabled: true } config || !configs.TryAdd(tag.Id, config) ||
                    !values.TryGetValue(tag.Id, out var current)) continue;
                if (!_saved.TryGetValue(tag.Id, out var previous) || previous.Config != config ||
                    (config.Mode == "interval"
                        ? _clock.GetElapsedTime(previous.Tick, tick).TotalSeconds >= config.IntervalSec
                        : Changed(previous.Value, current, config.Deadband ?? 0)))
                    batch.Add(current with { TsMs = now });
            }

            if (batch.Count > 0) await store.AppendBatchAsync(batch, ct);
            foreach (var sample in batch)
                _saved[sample.Id] = new(sample, configs[sample.Id], tick);
            foreach (var id in _saved.Keys.Where(id => !configs.ContainsKey(id)).ToArray()) _saved.Remove(id);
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

    private static bool Changed(TagRuntimeValue previous, TagRuntimeValue current, double deadband)
    {
        if (current.Quality != previous.Quality) return true;
        if (current.Value.ValueKind == JsonValueKind.Number && previous.Value.ValueKind == JsonValueKind.Number &&
            current.Value.TryGetDouble(out var number) && previous.Value.TryGetDouble(out var last))
            return Math.Abs(number - last) >= deadband;
        return !JsonElement.DeepEquals(current.Value, previous.Value);
    }

    private sealed record SavedSample(TagRuntimeValue Value, HistoryConfig Config, long Tick);
}
