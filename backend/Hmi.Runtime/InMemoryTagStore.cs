using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

public sealed class InMemoryTagStore
{
    // Only ProjectSession mutates this state, under the same lock as plan changes and alarm/history delivery.
    internal LiveSamples Live { get; } = new();
    private readonly object _gate = new();
    private readonly Dictionary<string, TagRuntimeValue> _values = new(StringComparer.Ordinal);
    private DerivedTagEvaluator? _derived;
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

    internal TagRuntimeValue? GetSource(string id)
    {
        lock (_gate) return _derived?.Contains(id) == true ? _derived.Raw(id) : _values.GetValueOrDefault(id);
    }

    internal bool AllSourcesCurrent(string id, Func<string, bool> current)
    {
        lock (_gate) return _derived?.AllSourcesCurrent(id, current) == true;
    }

    internal IReadOnlyList<TagRuntimeValue> Apply(IReadOnlyList<TagRuntimeValue> changes,
        IReadOnlyCollection<string>? removed = null, TagCatalog? configure = null, bool simulator = false)
    {
        var applied = new List<TagRuntimeValue>(changes.Count);
        lock (_gate)
        {
            if (configure is not null)
            {
                // Restore the actual input when an addressed tag ceases to be derived.
                if (_derived is not null)
                    foreach (var tag in configure.Tags)
                        if (tag.Derived is null && _derived.Contains(tag.Id))
                        {
                            if (_derived.Raw(tag.Id) is { } raw) _values[tag.Id] = raw;
                            else _values.Remove(tag.Id);
                        }
                _derived = configure.Tags.Any(t => t.Derived is not null)
                    ? new DerivedTagEvaluator(configure, simulator, GetSource) : null;
            }
            var dirty = _derived is not null && configure is null ? new HashSet<string>(StringComparer.Ordinal) : null;
            if (removed is not null)
                foreach (var id in removed)
                {
                    _values.Remove(id);
                    _derived?.Remove(id);
                    dirty?.Add(id);
                }
            foreach (var change in changes)
            {
                dirty?.Add(change.Id);
                if (_derived?.AcceptSource(change) != true) Publish(change);
            }
            if (_derived is not null && (dirty is null || dirty.Count > 0))
                _derived.Evaluate(_values, dirty, changes.Count > 0 ? changes.Max(v => v.TsMs) :
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Publish);

            void Publish(TagRuntimeValue value)
            {
                // Keep the run on the latest value. A bad or missing sample ends it even between socket ticks.
                long? continuity = value.Value.ValueKind == JsonValueKind.Number && HmiJson.IsUsableQuality(value.Quality)
                    ? _values.GetValueOrDefault(value.Id)?.ContinuityId ?? ++_nextContinuityId
                    : null;
                if (value.ContinuityId != continuity) value = value with { ContinuityId = continuity };
                _values[value.Id] = value;
                applied.Add(value);
            }
        }
        if (applied.Count > 0 || removed is { Count: > 0 }) Changed?.Invoke(applied);
        return applied;
    }
}

// A new instance invalidates every permissive and every write prepared on the old connection.
internal sealed class LiveConnection(object plan, long generation, long startedMs, uint? symbolVersion)
{
    public object Plan { get; } = plan;
    public long Generation { get; } = generation;
    public long StartedMs { get; } = startedMs;
    public long ConnectedMs { get; init; } = startedMs;
    public long CycleStartedMs { get; set; } = startedMs;
    public uint? SymbolVersion { get; set; } = symbolVersion;
    public bool Closed { get; set; }
    public bool Ready { get; set; }
    public HashSet<string> Sampled { get; } = new(StringComparer.Ordinal);
}

internal sealed class LiveSamples
{
    private readonly Dictionary<string, LiveConnection> _connections = new(StringComparer.Ordinal);
    private readonly Dictionary<PhysicalTarget, WriteFence> _writes = [];
    private sealed record WriteFence(LiveWrite? Active, long FinishedMs, long FinishedTick, string? UnknownDevice);

    public LiveConnection? Connection(string id) => _connections.GetValueOrDefault(id);

    public void RetainPlans(Func<object, bool> owns, IEnumerable<PhysicalTarget> targets)
    {
        foreach (var (id, source) in _connections.ToArray())
            if (!owns(source.Plan)) _connections.Remove(id);
        // A retired plan cannot deliver a late sample. Keep pending and unknown physical
        // addresses even when their logical tag disappears or is renamed.
        if (_writes.Count == 0) return;
        // Do not materialize every bit of every S7 STRING in the project.
        var cells = targets.SelectMany(target => target.Cells()).Where(_writes.ContainsKey).ToHashSet();
        foreach (var (cell, fence) in _writes.ToArray())
            if (fence is { Active: null, UnknownDevice: null } && !cells.Contains(cell)) _writes.Remove(cell);
    }

    // Check the source before updating even the device status. A stale completion
    // must not make an earlier connection appear healthy.
    public LiveConnection? Observe(string id, object plan, long generation, long cycleStartedMs,
        uint? version, bool invalidated, bool disconnected, bool symbolsReloaded = false)
    {
        var current = Connection(id);
        if (current is not null && ReferenceEquals(current.Plan, plan))
        {
            if (generation < current.Generation || cycleStartedMs < current.CycleStartedMs) return null;
            if (generation == current.Generation)
            {
                if (current.Closed) return null;
                if (!invalidated && !symbolsReloaded)
                {
                    if (version.HasValue && current.SymbolVersion.HasValue && version != current.SymbolVersion)
                        return null;
                    current.SymbolVersion ??= version;
                    current.CycleStartedMs = cycleStartedMs;
                    return current;
                }
            }
        }
        var source = new LiveConnection(plan, generation, cycleStartedMs, version)
        {
            Closed = disconnected,
            ConnectedMs = current is not null && ReferenceEquals(current.Plan, plan) && generation == current.Generation
                ? current.ConnectedMs : cycleStartedMs
        };
        _connections[id] = source;
        return source;
    }

    public bool IsPending(PhysicalTarget target) =>
        target.Cells().Any(cell => _writes.GetValueOrDefault(cell)?.Active is not null);

    public bool BlockedByUnknown(LiveWrite write, LiveConnection source)
    {
        foreach (var cell in write.Target.Cells())
        {
            if (!_writes.TryGetValue(cell, out var fence) || fence.UnknownDevice is null) continue;
            // A queued request cannot acknowledge an outcome that did not yet exist.
            if (write.Tag.Access != "wo" || write.SubmittedTick <= fence.FinishedTick ||
                !write.AcknowledgeUnknown && (fence.UnknownDevice != write.Tag.DeviceId ||
                    source.ConnectedMs <= fence.FinishedMs)) return true;
        }
        return false;
    }

    public void Begin(LiveWrite write)
    {
        write.Started = true;
        foreach (var cell in write.Target.Cells())
        {
            var previous = _writes.GetValueOrDefault(cell);
            _writes[cell] = new(write, previous?.FinishedMs ?? 0, 0, previous?.UnknownDevice);
        }
    }

    public void Finish(LiveWrite write, bool unknown, bool verified, long finishedMs)
    {
        foreach (var cell in write.Target.Cells())
        {
            var previous = _writes[cell];
            var unresolved = unknown ? write.Tag.DeviceId : verified ? null : previous.UnknownDevice;
            _writes[cell] = new(null, finishedMs, System.Diagnostics.Stopwatch.GetTimestamp(), unresolved);
        }
    }

    // Only admitted samples reach the store, the history collector and the alarm engine.
    public bool Admit(LiveConnection source, PhysicalTarget address, TagRuntimeValue sample, bool invalidation)
    {
        if (!invalidation && sample.TsMs < source.CycleStartedMs) return false;
        var good = sample.Quality == "good";
        if (!invalidation && _writes.Count > 0)
        {
            foreach (var cell in address.Cells())
            {
                if (!_writes.TryGetValue(cell, out var fence)) continue;
                if (source.CycleStartedMs <= fence.FinishedMs ||
                    sample.TsMs <= fence.FinishedMs || fence.UnknownDevice is not null && !good) return false;
                if (fence.Active is { } active)
                {
                    // Defer a replacement connection's independent measurement until the
                    // old command settles. If it times out, even this cycle is too early.
                    if (!ReferenceEquals(active.Connection, source) && sample.Id == active.Tag.Id && active.Target == address)
                        active.Replacement = (source, sample);
                    return false;
                }
            }
            if (good)
                foreach (var cell in address.Cells())
                    if (_writes.GetValueOrDefault(cell) is { Active: null }) _writes.Remove(cell);
        }
        if (good) source.Sampled.Add(sample.Id);
        else source.Sampled.Remove(sample.Id);
        return true;
    }
}
