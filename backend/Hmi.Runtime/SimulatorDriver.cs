using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

public sealed class SimulatorDriver(InMemoryTagStore store)
{
    public bool DriftEnabled { get; set; }
    private int _driftStep;
    private HashSet<string> _pausedDevices = new(StringComparer.Ordinal);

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

    public bool StepDrift(TagCatalog catalog)
    {
        if (!DriftEnabled) return false;

        _driftStep = (_driftStep + 1) % 60;
        var wave = 0.015 * Math.Sin(_driftStep * (Math.Tau / 60));
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var changes = new List<TagRuntimeValue>();
        foreach (var tag in catalog.Tags.DistinctBy(tag => tag.Id))
        {
            if (_pausedDevices.Contains(tag.DeviceId) || tag.Access != "ro" || tag.InitialValue.ValueKind != JsonValueKind.Number ||
                !tag.InitialValue.TryGetDouble(out var initial) || !double.IsFinite(initial) ||
                store.Get(tag.Id) is not { } current || !HmiJson.IsUsableQuality(current.Quality)) continue;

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

    public void Configure(TagCatalog catalog, bool enabled, TagCatalog? previous = null)
    {
        ConfigureSampling(catalog, live: false);
        var before = previous?.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var ids = catalog.Tags.Select(tag => tag.Id).ToHashSet(StringComparer.Ordinal);
        var removed = store.Snapshot().Keys.Where(id => !ids.Contains(id)).ToArray();
        var initial = new List<TagRuntimeValue>();
        foreach (var tag in catalog.Tags.DistinctBy(tag => tag.Id))
        {
            if (before?.GetValueOrDefault(tag.Id) is { } old && old.DataType == tag.DataType &&
                old.InitialQuality == tag.InitialQuality && SameInitialValue(old.InitialValue, tag.InitialValue))
                continue;
            var value = enabled && HmiJson.IsCompatible(tag.DataType, tag.InitialValue) ? tag.InitialValue : HmiJson.Null;
            initial.Add(new(tag.Id, value, enabled ? tag.InitialQuality ?? "simulated" : "bad", now));
        }
        store.Apply(initial, removed);

        static bool SameInitialValue(JsonElement first, JsonElement second) =>
            first.ValueKind == JsonValueKind.Undefined || second.ValueKind == JsonValueKind.Undefined
                ? first.ValueKind == second.ValueKind : JsonElement.DeepEquals(first, second);
    }

    /// <summary>
    /// Initializes only points not owned by a live protocol poller. Driver-owned points are left
    /// untouched so continuing ADS and Modbus samples keep their runtime value and continuity.
    /// </summary>
    public void ConfigureLiveNonDriverTags(TagCatalog catalog, HashSet<string> driverOwnedTagIds,
        TagCatalog? previousTags = null, HashSet<string>? previousDriverOwnedTagIds = null)
    {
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
        var initial = new List<TagRuntimeValue>();
        foreach (var tag in tags)
        {
            if (driverOwnedTagIds.Contains(tag.Id)) continue;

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
                old.DeviceId == tag.DeviceId && old.DataType == tag.DataType &&
                old.InitialQuality == tag.InitialQuality && SameInitialValue(old.InitialValue, tag.InitialValue) &&
                store.Get(tag.Id) is { Quality: not "bad" })
                continue;

            var value = HmiJson.IsCompatible(tag.DataType, tag.InitialValue) ? tag.InitialValue : HmiJson.Null;
            initial.Add(new(tag.Id, value, tag.InitialQuality ?? "simulated", now));
        }
        store.Apply(initial, removed);

        static bool SameInitialValue(JsonElement first, JsonElement second) =>
            first.ValueKind == JsonValueKind.Undefined || second.ValueKind == JsonValueKind.Undefined
                ? first.ValueKind == second.ValueKind : JsonElement.DeepEquals(first, second);
    }

    internal TagRuntimeValue Write(TagCatalog catalog, string id, JsonElement value, out Action rollback)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var changed = new TagRuntimeValue(id, value.Clone(), "simulated", now);
        var changes = new List<TagRuntimeValue> { changed };
        var separator = id.LastIndexOf('.');
        var suffix = separator > 0 ? id[(separator + 1)..] : "";
        if (value.ValueKind == JsonValueKind.True && suffix is "cmdClose" or "cmdOpen")
        {
            var status = id[..separator] + ".status";
            if (catalog.Tags.Any(tag => tag.Id == status && tag.DataType == "bool"))
                changes.Add(new(status, JsonSerializer.SerializeToElement(suffix == "cmdClose"), "simulated", now));
        }
        var previous = new List<TagRuntimeValue>(changes.Count);
        var missing = new List<string>();
        foreach (var change in changes)
        {
            if (store.Get(change.Id) is { } before) previous.Add(before);
            else missing.Add(change.Id);
        }
        rollback = () => store.Apply(previous, missing);
        store.Apply(changes);
        return changed;
    }

    public TagRuntimeValue Set(TagDefinition tag, JsonElement value, string? quality)
    {
        var before = store.Get(tag.Id);
        var changed = new TagRuntimeValue(tag.Id,
            value.ValueKind == JsonValueKind.Undefined ? before?.Value ?? HmiJson.Null : value.Clone(),
            quality ?? before?.Quality ?? "simulated", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        store.Apply([changed]);
        return changed;
    }
}
