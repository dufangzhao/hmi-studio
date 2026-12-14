using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

public sealed class InMemoryTagStore
{
    private readonly object _gate = new();
    private readonly Dictionary<string, TagRuntimeValue> _values = new(StringComparer.Ordinal);
    private long _nextContinuityId;

    public event Action<IReadOnlyList<TagRuntimeValue>>? Changed;

    public TagRuntimeValue? Get(string id)
    {
        lock (_gate) return _values.GetValueOrDefault(id);
    }

    public IReadOnlyDictionary<string, TagRuntimeValue> Snapshot()
    {
        lock (_gate) return new Dictionary<string, TagRuntimeValue>(_values, StringComparer.Ordinal);
    }

    internal IReadOnlyList<TagRuntimeValue> Apply(IReadOnlyList<TagRuntimeValue> changes, IReadOnlyCollection<string>? removed = null)
    {
        var applied = new TagRuntimeValue[changes.Count];
        lock (_gate)
        {
            if (removed is not null)
                foreach (var id in removed) _values.Remove(id);
            for (var i = 0; i < changes.Count; i++)
            {
                var value = changes[i];
                // Keep the run on the latest value. A bad or missing sample ends it even between socket ticks.
                long? continuity = value.Value.ValueKind == JsonValueKind.Number && HmiJson.IsUsableQuality(value.Quality)
                    ? _values.GetValueOrDefault(value.Id)?.ContinuityId ?? ++_nextContinuityId
                    : null;
                if (value.ContinuityId != continuity) value = value with { ContinuityId = continuity };
                _values[value.Id] = value;
                applied[i] = value;
            }
        }
        if (applied.Length > 0 || removed is { Count: > 0 }) Changed?.Invoke(applied);
        return applied;
    }
}
