using System.Globalization;
using System.Text.Json;
using Hmi.Core;
using Hmi.Storage;

namespace Hmi.Runtime;

public sealed class AlarmEngine(IAlarmStore store, TimeProvider? clock = null)
{
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Dictionary<long, AlarmEvent> _events = new();
    private readonly Dictionary<(string Tag, string Rule), long> _active = new();
    private readonly Dictionary<(string Tag, string Rule), (Rule Rule, long Tick)> _pending = new();
    private bool _loaded;

    public event Action<string, AlarmEvent>? Changed;

    public async Task<IReadOnlyList<AlarmEvent>> SnapshotAsync(CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            await EnsureLoadedAsync(ct);
            return _events.Values.OrderByDescending(alarm => alarm.RaisedAtMs).ThenByDescending(alarm => alarm.Id).ToArray();
        }
        finally { _gate.Release(); }
    }

    public Task EvaluateAsync(TagCatalog catalog, IReadOnlyDictionary<string, TagRuntimeValue> values,
        CancellationToken ct = default) => EvaluateAsync(catalog.Tags, values, fullCatalog: true, ct);

    internal Task EvaluateChangesAsync(IEnumerable<TagDefinition> tags, IReadOnlyDictionary<string, TagRuntimeValue> values,
        CancellationToken ct) => EvaluateAsync(tags, values, fullCatalog: false, ct);

    private async Task EvaluateAsync(IEnumerable<TagDefinition> tags, IReadOnlyDictionary<string, TagRuntimeValue> values,
        bool fullCatalog, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            await EnsureLoadedAsync(ct);
            var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
            var tick = _clock.GetTimestamp();
            var configured = fullCatalog ? new HashSet<(string Tag, string Rule)>() : null;
            foreach (var tag in tags.GroupBy(tag => tag.Id).Where(group => group.Count() == 1).Select(group => group.First()))
            {
                if (tag.Alarm is not { Enabled: true } config) continue;
                var usable = values.TryGetValue(tag.Id, out var sample) && HmiJson.IsUsableQuality(sample.Quality)
                    && HmiJson.IsCompatible(tag.DataType, sample.Value);

                foreach (var rule in Rules(tag, config))
                {
                    var key = (tag.Id, rule.Name);
                    configured?.Add(key);
                    if (!usable)
                    {
                        _pending.Remove(key);
                        continue;
                    }
                    var (triggered, recovered) = rule.Evaluate(sample!.Value);
                    if (_active.TryGetValue(key, out var activeId))
                    {
                        if (!triggered && recovered) await ReturnAsync(activeId, now, ct);
                        _pending.Remove(key);
                    }
                    else if (!triggered)
                    {
                        _pending.Remove(key);
                    }
                    else
                    {
                        if (!_pending.TryGetValue(key, out var pending) || !rule.SameConfiguration(pending.Rule))
                            _pending[key] = pending = (rule, tick);
                        if (_clock.GetElapsedTime(pending.Tick, tick).TotalSeconds < rule.Delay) continue;

                        var raised = new AlarmEvent(0, tag.Id, rule.Name, rule.Priority, "active_unack", now,
                            sample.Value, rule.Threshold, Message: Message(tag, rule, sample.Value));
                        var id = await store.InsertAsync(raised, ct);
                        _pending.Remove(key);
                        Apply(raised with { Id = id }, "raised");
                    }
                }
            }
            if (configured is not null)
            {
                foreach (var key in _pending.Keys.Where(key => !configured.Contains(key)).ToArray()) _pending.Remove(key);
                // Configuration retirement is independent of the last sample's availability and quality.
                foreach (var id in _active.Where(entry => !configured.Contains(entry.Key)).Select(entry => entry.Value).ToArray())
                    await ReturnAsync(id, now, ct);
            }
        }
        finally { _gate.Release(); }
    }

    private async Task ReturnAsync(long id, long now, CancellationToken ct)
    {
        var active = _events[id];
        var next = active with
        {
            State = active.State == "active_ack" ? "cleared" : "returned_unack",
            ReturnedAtMs = now
        };
        await store.UpdateStateAsync(next, ct);
        Apply(next, next.State == "cleared" ? "cleared" : "updated");
    }

    public async Task<AlarmEvent?> AckAsync(long id, AuthPrincipal principal, string clientIp, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            await EnsureLoadedAsync(ct);
            if (!_events.TryGetValue(id, out var current)) return null;
            if (current.State == "active_ack") return current;

            var changed = await AcknowledgeAsync([current], principal, clientIp, ct);
            return changed[0];
        }
        finally { _gate.Release(); }
    }

    public Task<IReadOnlyList<AlarmEvent>> AckAllAsync(AuthPrincipal principal, string clientIp, CancellationToken ct = default) =>
        AckPendingAsync(null, principal, clientIp, ct);

    public Task<IReadOnlyList<AlarmEvent>> AckSelectedAsync(IReadOnlySet<long> ids, AuthPrincipal principal,
        string clientIp, CancellationToken ct = default) =>
        AckPendingAsync(ids ?? throw new ArgumentNullException(nameof(ids)), principal, clientIp, ct);

    private async Task<IReadOnlyList<AlarmEvent>> AckPendingAsync(IReadOnlySet<long>? ids, AuthPrincipal principal,
        string clientIp, CancellationToken ct)
    {
        await _gate.WaitAsync(ct);
        try
        {
            await EnsureLoadedAsync(ct);
            var candidates = _events.Values.Where(alarm => (ids is null || ids.Contains(alarm.Id)) &&
                    alarm.State is "active_unack" or "returned_unack")
                .OrderBy(alarm => alarm.Id).ToArray();
            return await AcknowledgeAsync(candidates, principal, clientIp, ct);
        }
        finally { _gate.Release(); }
    }

    private async Task<IReadOnlyList<AlarmEvent>> AcknowledgeAsync(IReadOnlyList<AlarmEvent> candidates,
        AuthPrincipal principal, string ip, CancellationToken ct)
    {
        var now = _clock.GetUtcNow().ToUnixTimeMilliseconds();
        var requestId = Guid.NewGuid().ToString("N");
        var changes = candidates.Select(current =>
        {
            var next = current with
            {
                State = current.State == "returned_unack" ? "cleared" : "active_ack",
                AckedAtMs = now,
                AckedBy = principal.Username
            };
            return new AlarmAcknowledgement(next, new(now, principal.Username, principal.Role, ip, "alarm.ack",
                current.TagId, requestId, "ok", JsonSerializer.SerializeToElement(current.State),
                JsonSerializer.SerializeToElement(next.State), Reason: $"Alarm {current.Id}"));
        }).ToArray();
        await store.AcknowledgeAsync(changes, ct);
        foreach (var change in changes)
            Apply(change.Alarm, change.Alarm.State == "cleared" ? "cleared" : "updated");
        return changes.Select(change => change.Alarm).ToArray();
    }

    private async Task EnsureLoadedAsync(CancellationToken ct)
    {
        if (_loaded) return;
        // Returned alarms remain in the snapshot until acknowledged. Apply only indexes live excursions.
        foreach (var alarm in await store.ListActiveAsync(ct)) Apply(alarm);
        _loaded = true;
    }

    private void Apply(AlarmEvent alarm, string? change = null)
    {
        var key = (alarm.TagId, alarm.RuleType);
        if (alarm.State == "cleared") _events.Remove(alarm.Id);
        else _events[alarm.Id] = alarm;
        if (alarm.State is "active_unack" or "active_ack") _active[key] = alarm.Id;
        else if (_active.TryGetValue(key, out var id) && id == alarm.Id) _active.Remove(key);
        if (change is not null) Changed?.Invoke(change, alarm);
    }

    private static IEnumerable<Rule> Rules(TagDefinition tag, AlarmConfig config)
    {
        var deadband = config.Deadband ?? 0;
        var delay = config.DelaySec ?? 0;
        if (!double.IsFinite(delay) || delay < 0 || !double.IsFinite(deadband) || deadband < 0) yield break;
        var priority = config.Priority ?? "high";
        if (tag.DataType == "bool")
        {
            if (config.OnState is { } on) yield return new("di_state", priority, null, on, deadband, delay);
            yield break;
        }
        if (tag.DataType == "string") yield break;
        (string Name, double? Limit)[] limits = [("hh", config.Hh), ("h", config.H), ("l", config.L), ("ll", config.Ll)];
        foreach (var (name, limit) in limits)
        {
            if (limit is not { } threshold || !double.IsFinite(threshold)) continue;
            var severity = name is "hh" or "ll" && priority is "low" or "medium" ? "high" : priority;
            yield return new(name, severity, threshold, null, deadband, delay);
        }
    }

    private static string Message(TagDefinition tag, Rule rule, JsonElement sample)
    {
        if (rule.Threshold is not { } limit)
            return $"{tag.Name} ({tag.Id}) {rule.Name}: {sample.GetRawText()}";
        var unit = string.IsNullOrEmpty(tag.Unit) ? "" : " " + tag.Unit;
        var comparison = rule.Name is "hh" or "h" ? ">=" : "<=";
        return string.Create(CultureInfo.InvariantCulture,
            $"{tag.Name} ({tag.Id}) {rule.Name.ToUpperInvariant()}: {sample.GetDouble():G}{unit} {comparison} {limit:G}{unit}");
    }

    private sealed record Rule(string Name, string Priority, double? Threshold, bool? OnState, double Deadband, double Delay)
    {
        public (bool Triggered, bool Recovered) Evaluate(JsonElement sample)
        {
            if (OnState is { } on)
            {
                var hit = sample.GetBoolean() == on;
                return (hit, !hit);
            }

            var number = sample.GetDouble();
            var limit = Threshold!.Value;
            var high = Name is "hh" or "h";
            var triggered = high ? number >= limit : number <= limit;
            // At zero deadband, equality belongs to the trigger condition (ISA-18.2).
            var recovered = Deadband == 0 ? !triggered :
                high ? number <= limit - Deadband : number >= limit + Deadband;
            return (triggered, recovered);
        }

        public bool SameConfiguration(Rule other) =>
            Threshold == other.Threshold && OnState == other.OnState && Deadband == other.Deadband && Delay == other.Delay;
    }
}
