using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

public sealed class SimulatorDriver(InMemoryTagStore store)
{
    public bool DriftEnabled { get; set; }
    private int _driftStep;
    private HashSet<string> _pausedDevices = new(StringComparer.Ordinal);
    private Dictionary<string, JsonElement> _simulationValues = new(StringComparer.Ordinal);
    private SimulatedDrives? _drives;

    public void ConfigureDrives(ProjectSnapshot project)
    {
        var previous = _drives;
        _drives = project.Project.Data.DataSourceMode == "simulator" ? SimulatedDrives.For(project) : null;
        if (_drives is null) return;
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (previous is { Errors.Count: 0 } && previous.Models.Any())
        {
            // A new interlock may read this retired output. It must block until a fresh value arrives.
            var tags = project.Tags.Data.Tags.ToLookup(t => t.Id, StringComparer.Ordinal);
            var activeOutputs = _drives.Errors.Count == 0
                ? _drives.Models.SelectMany(m => m.Outputs.Select(role => m[role])).ToHashSet(StringComparer.Ordinal)
                : [];
            var retired = new List<TagRuntimeValue>();
            foreach (var old in previous.Models)
            foreach (var role in old.Outputs)
            {
                var id = old[role];
                // The previous model owned the value. A new access mode or input binding cannot refresh it.
                if (!activeOutputs.Contains(id) && tags[id].Take(2).ToArray() is [var tag] &&
                    old.DeviceId == tag.DeviceId)
                    retired.Add(new(id, HmiJson.Null, "bad", now));
            }
            if (retired.Count > 0) store.Apply(retired);
        }
        if (_drives.Errors.Count > 0) return;
        foreach (var drive in _drives.Models)
        {
            var changes = new List<TagRuntimeValue>();
            var prior = previous?.Find(drive["simState"]);
            var same = previous?.Errors.Count == 0 && prior is not null && prior.Screen == drive.Screen &&
                prior.Node.Id == drive.Node.Id && prior.DeviceId == drive.DeviceId && prior["simState"] == drive["simState"];
            // A changed command mapping stops motion without releasing an existing trip.
            var remapped = same && DriveModel.Commands.Append("simFaultWord").Any(role => prior![role] != drive[role]);
            DriveSimulation.Evaluate(drive, store, now, changes, remapped ? "simStop" : null, initialize: !same);
            store.Apply(changes);
        }
    }

    // Keep paused values available for display, but exclude them from interval and change sampling.
    internal TagCatalog SamplingCatalog { get; private set; } = new(HmiJson.SchemaVersion, [], []);

    private void ConfigureSampling(TagCatalog catalog, bool live)
    {
        _pausedDevices = catalog.Devices.Where(device => !device.Enabled && (!live || device.Protocol == "simulator"))
            .Select(device => device.Id).ToHashSet(StringComparer.Ordinal);
        SamplingCatalog = _pausedDevices.Count == 0 ? catalog : catalog with
        {
            Tags = catalog.Tags.Where(tag => !_pausedDevices.Contains(tag.DeviceId)).ToArray()
        };
    }

    private IEnumerable<(TagDefinition Tag, double Initial, TagRuntimeValue Current)> DriftCandidates(TagCatalog catalog)
    {
        foreach (var tag in catalog.Tags.DistinctBy(t => t.Id))
        {
            var independent = _simulationValues.TryGetValue(tag.Id, out var seed);
            if (!independent) seed = tag.InitialValue;
            if (tag.Derived is not null || _drives?.Find(tag.Id) is not null || !independent && _pausedDevices.Contains(tag.DeviceId) ||
                tag.Access != "ro" || seed.ValueKind != JsonValueKind.Number ||
                !seed.TryGetDouble(out var initial) || !double.IsFinite(initial) || initial == 0 ||
                store.Get(tag.Id) is not { } current || !HmiJson.IsUsableQuality(current.Quality)) continue;
            if (tag.DataType is not ("float32" or "float64") && Math.Abs(initial * 0.015) < 1) continue;
            yield return (tag, initial, current);
        }
    }

    public int DriftCount(TagCatalog catalog) => DriftCandidates(catalog).Count();

    public bool StepDrift(TagCatalog catalog)
    {
        if (!DriftEnabled) return false;

        _driftStep = (_driftStep + 1) % 60;
        var wave = 0.015 * Math.Sin(_driftStep * (Math.Tau / 60));
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var changes = new List<TagRuntimeValue>();
        foreach (var (tag, initial, current) in DriftCandidates(catalog))
        {
            var offset = initial * wave;
            if (tag.DataType is not ("float32" or "float64")) offset = Math.Truncate(offset);
            var number = initial + offset;
            if (!double.IsFinite(number)) continue;
            var value = JsonSerializer.SerializeToElement(number);
            if (HmiJson.IsCompatible(tag.DataType, value) && !JsonElement.DeepEquals(current.Value, value))
                changes.Add(new(tag.Id, value, current.Quality, now));
        }
        store.Apply(changes);
        return changes.Count > 0;
    }

    public void Configure(TagCatalog catalog, bool enabled, TagCatalog? previous = null,
        IReadOnlyDictionary<string, JsonElement>? simulationValues = null)
    {
        ConfigureSampling(catalog, live: false);
        var oldSeeds = _simulationValues;
        _simulationValues = new(StringComparer.Ordinal);
        var before = previous?.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var ids = catalog.Tags.Select(tag => tag.Id).ToHashSet(StringComparer.Ordinal);
        var removed = store.Snapshot().Keys.Where(id => !ids.Contains(id)).ToArray();
        var initial = new List<TagRuntimeValue>();
        foreach (var tag in catalog.Tags.DistinctBy(tag => tag.Id))
        {
            if (!tag.UsesSource) continue;
            // Explicit offline samples never modify the device's enabled flag, live inputs or write targets.
            if (enabled && tag.Access == "ro" && simulationValues is not null &&
                simulationValues.TryGetValue(tag.Id, out var sample) && HmiJson.IsCompatible(tag.DataType, sample))
                _simulationValues[tag.Id] = sample;
            var seeded = _simulationValues.TryGetValue(tag.Id, out var seed);
            // A retained command value is not a new read-only permissive after a role change.
            if (before?.GetValueOrDefault(tag.Id) is { } old && old.DeviceId == tag.DeviceId && old.DataType == tag.DataType &&
                SameSource(old, tag) &&
                old.Access == tag.Access &&
                SameInitialValue(oldSeeds.GetValueOrDefault(tag.Id), seed) &&
                (old.InitialQuality == tag.InitialQuality && SameInitialValue(old.InitialValue, tag.InitialValue) ||
                 _drives is { Errors.Count: 0 } && _drives.Find(tag.Id)?["simState"] == tag.Id))
                continue;
            var value = seeded ? seed : enabled && HmiJson.IsCompatible(tag.DataType, tag.InitialValue) ? tag.InitialValue : HmiJson.Null;
            initial.Add(new(tag.Id, value, seeded ? "simulated" : enabled ? tag.InitialQuality ?? "simulated" : "bad", now));
        }
        store.Apply(initial, removed, catalog, simulator: true);

        static bool SameInitialValue(JsonElement first, JsonElement second) =>
            first.ValueKind == JsonValueKind.Undefined || second.ValueKind == JsonValueKind.Undefined
                ? first.ValueKind == second.ValueKind : JsonElement.DeepEquals(first, second);
    }

    private static bool SameSource(TagDefinition old, TagDefinition tag) =>
        old.Derived is null && tag.Derived is null ||
        old.Derived?.CombineWithSource == true && tag.Derived?.CombineWithSource == true && old.Address == tag.Address;

    // Install resets and local inputs together so the new rules see only current sources.
    public void ConfigureLiveNonDriverTags(TagCatalog catalog, HashSet<string> driverOwnedTagIds,
        TagCatalog? previousTags = null, HashSet<string>? previousDriverOwnedTagIds = null,
        IReadOnlyList<TagRuntimeValue>? resets = null)
    {
        _simulationValues.Clear();
        DriftEnabled = false;
        _driftStep = 0;
        ConfigureSampling(catalog, live: true);
        var before = previousTags?.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var tags = catalog.Tags.DistinctBy(tag => tag.Id).ToArray();
        var ids = tags.Select(tag => tag.Id).ToHashSet(StringComparer.Ordinal);
        var removed = store.Snapshot().Keys.Where(id => !ids.Contains(id)).ToArray();
        var simulatorDevices = catalog.Devices
            .GroupBy(device => device.Id, StringComparer.Ordinal)
            .Where(group => group.Count() == 1)
            .Select(group => group.First())
            .Where(device => device.Enabled && device.Protocol == "simulator")
            .Select(device => device.Id)
            .ToHashSet(StringComparer.Ordinal);
        var initial = new List<TagRuntimeValue>(resets ?? []);
        foreach (var tag in tags)
        {
            if (driverOwnedTagIds.Contains(tag.Id) || !tag.UsesSource) continue;

            if (!simulatorDevices.Contains(tag.DeviceId))
            {
                if (_pausedDevices.Contains(tag.DeviceId) && store.Get(tag.Id) is { Quality: "bad" } current &&
                    current.Value.ValueKind == JsonValueKind.Null) continue;
                initial.Add(new(tag.Id, HmiJson.Null, "bad", now));
                continue;
            }

            var wasNonDriverOwned = previousTags is not null && previousDriverOwnedTagIds is not null &&
                !previousDriverOwnedTagIds.Contains(tag.Id);
            if (wasNonDriverOwned && before?.GetValueOrDefault(tag.Id) is { } old &&
                old.DeviceId == tag.DeviceId && old.DataType == tag.DataType && SameSource(old, tag) &&
                old.InitialQuality == tag.InitialQuality && SameInitialValue(old.InitialValue, tag.InitialValue) &&
                store.GetSource(tag.Id) is { Quality: not "bad" })
                continue;

            var value = HmiJson.IsCompatible(tag.DataType, tag.InitialValue) ? tag.InitialValue : HmiJson.Null;
            initial.Add(new(tag.Id, value, tag.InitialQuality ?? "simulated", now));
        }
        store.Apply(initial, removed, catalog);

        static bool SameInitialValue(JsonElement first, JsonElement second) =>
            first.ValueKind == JsonValueKind.Undefined || second.ValueKind == JsonValueKind.Undefined
                ? first.ValueKind == second.ValueKind : JsonElement.DeepEquals(first, second);
    }

    internal TagRuntimeValue Write(string id, JsonElement value, (string Id, bool Closed)? feedback, out Action rollback)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var changed = new TagRuntimeValue(id, value.Clone(), "simulated", now);
        var changes = new List<TagRuntimeValue> { changed };
        // A simulated fault remains visible until the engineer restores the signal.
        if (feedback is { } target && store.Get(target.Id) is { } previousStatus &&
            HmiJson.IsUsableQuality(previousStatus.Quality) && HmiJson.IsCompatible("bool", previousStatus.Value))
            changes.Add(new(target.Id, JsonSerializer.SerializeToElement(target.Closed), "simulated", now));
        Commit(changes, out rollback);
        return changed;
    }

    internal string? WriteDrive(DriveModel drive, string action, JsonElement input, out Action rollback, out long now)
    {
        now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        rollback = () => { };
        var isReference = action == "simReference";
        if (isReference && (input.ValueKind != JsonValueKind.Number || !input.TryGetDouble(out var hz) ||
            !double.IsFinite(hz) || hz < 0 || hz > drive.MaxHz))
            return $"模拟频率必须在 0 至 {drive.MaxHz} Hz 范围内。";
        if (!isReference && input.ValueKind != JsonValueKind.True) return "模拟指令只接受确认的触发动作。";
        // Trigger inputs are consumed in this transaction. No write to the opposite command.
        var changes = new List<TagRuntimeValue>
        {
            new(drive[action], isReference ? input.Clone() : JsonSerializer.SerializeToElement(false), "simulated", now)
        };
        if (DriveSimulation.Evaluate(drive, store, now, changes, action) is { } error) return error;
        Commit(changes, out rollback);
        return null;
    }

    private void Commit(List<TagRuntimeValue> changes, out Action rollback)
    {
        var previous = new List<TagRuntimeValue>(changes.Count);
        var missing = new List<string>();
        foreach (var change in changes)
        {
            if (store.GetSource(change.Id) is { } before) previous.Add(before);
            else missing.Add(change.Id);
        }
        rollback = () => store.Apply(previous, missing);
        store.Apply(changes);
    }

    public TagRuntimeValue Set(TagDefinition tag, JsonElement value, string? quality)
    {
        PrepareSet(tag, value, quality, out var apply);
        apply();
        return store.Get(tag.Id)!;
    }

    internal TagRuntimeValue PrepareSet(TagDefinition tag, JsonElement value, string? quality,
        out Func<IReadOnlyList<TagRuntimeValue>> apply)
    {
        if (!tag.UsesSource)
            throw new InvalidOperationException("派生信号不能直接设置，请修改输入信号。");
        var before = store.GetSource(tag.Id);
        var changed = new TagRuntimeValue(tag.Id,
            value.ValueKind == JsonValueKind.Undefined ? before?.Value ?? HmiJson.Null : value.Clone(),
            quality ?? before?.Quality ?? "simulated", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        var changes = new List<TagRuntimeValue> { changed };
        if (_drives?.Find(tag.Id) is { } drive)
        {
            if (_drives.Errors.Count != 0 || drive["simFaultWord"] != tag.Id)
                throw new InvalidOperationException("该变量由变频器仿真管理。请使用画面指令或修改故障字。");
            DriveSimulation.Evaluate(drive, store, changed.TsMs, changes);
        }
        apply = () => store.Apply(changes);
        return changed;
    }
}
