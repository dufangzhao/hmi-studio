using Hmi.Core;

namespace Hmi.Runtime;

public sealed class InMemoryTagStore
{
    private readonly object _gate = new();
    private readonly Dictionary<string, TagRuntimeValue> _values = new(StringComparer.Ordinal);

    public event Action<IReadOnlyList<TagRuntimeValue>>? Changed;

    public TagRuntimeValue? Get(string id)
    {
        lock (_gate) return _values.GetValueOrDefault(id);
    }

    public IReadOnlyDictionary<string, TagRuntimeValue> Snapshot()
    {
        lock (_gate) return new Dictionary<string, TagRuntimeValue>(_values, StringComparer.Ordinal);
    }

    internal void Apply(IReadOnlyList<TagRuntimeValue> changes, IReadOnlyCollection<string>? removed = null)
    {
        lock (_gate)
        {
            if (removed is not null)
                foreach (var id in removed) _values.Remove(id);
            foreach (var value in changes) _values[value.Id] = value;
        }
        if (changes.Count > 0 || removed is { Count: > 0 }) Changed?.Invoke(changes);
    }
}
