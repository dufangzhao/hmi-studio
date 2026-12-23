using System.Net;
using Hmi.Core;
using Hmi.Runtime.Modbus;

namespace Hmi.Runtime.S7;

internal sealed record S7StatusIssue(string Code, string Message, string? TagId = null);
internal sealed record S7DeviceStatus(string DeviceId, string State, string Message, IReadOnlyList<S7StatusIssue> Issues,
    long? LastSuccessMs = null, long? LastAttemptMs = null, int FailureCount = 0, int BatchCount = 0, long? LastCycleMs = null);
internal sealed record S7StatusSnapshot(string Mode, string TagsEtag, IReadOnlyList<S7DeviceStatus> Devices);
internal sealed record S7PollingDevice(string Id, IPEndPoint Target, S7Device Settings, TimeSpan Interval,
    IReadOnlyList<S7Point> Points, ModbusHeartbeatState? InitialHeartbeat);

internal sealed class S7PollingPlan
{
    private sealed class Entry(S7DeviceStatus initial, S7PollingDevice? device = null, PollingSignature? signature = null)
    {
        public S7PollingDevice? Device { get; } = device;
        public PollingSignature? Signature { get; } = signature;
        public S7DeviceStatus Status { get; set; } = initial;
        public IReadOnlyList<S7StatusIssue> ConfigurationIssues { get; } = initial.Issues;
        public ModbusHeartbeatState? Heartbeat { get; set; } = device?.InitialHeartbeat;
    }

    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private readonly Dictionary<string, TagDefinition> _readable = new(StringComparer.Ordinal);
    private readonly string _mode;
    private readonly string _etag;
    public IReadOnlyList<S7PollingDevice> Devices { get; }

    public S7PollingPlan(ProjectSnapshot snapshot, S7Targets targets, S7PollingPlan? previous = null)
    {
        _mode = snapshot.Project.Data.DataSourceMode;
        _etag = snapshot.Tags.Etag;
        var tags = snapshot.Tags.Data.Tags;
        var byDevice = tags.Where(t => t.UsesSource).ToLookup(t => t.DeviceId);
        var duplicates = tags.GroupBy(t => t.Id).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
        foreach (var group in snapshot.Tags.Data.Devices.GroupBy(d => d.Id))
        {
            if (group.FirstOrDefault(d => d.Protocol == "s7") is not { } device) continue;
            var id = device.Id;
            _entries.Add(id, Configure());

            Entry Configure()
            {
                var issues = new List<S7StatusIssue>();
                Entry Offline(string state, string message, string? code = null, string? tagId = null)
                {
                    if (code is not null) issues.Add(new(code, message, tagId));
                    return new(new(id, state, message, issues));
                }

                if (group.Count() != 1) return Offline("unconfigured", "设备编号重复。", "HMI_S7_DUPLICATE_DEVICE");
                if (!device.Enabled) return Offline("disabled", "设备已停用。");
                if (_mode == "simulator") return Offline("simulated", "当前工程使用仿真数据。");
                if (_mode != "live" || device.S7 is not { } settings || !S7AddressParser.ValidDevice(settings))
                    return Offline("unconfigured", "S7 设备配置无效。", "HMI_S7_INVALID_TARGET");
                var target = new IPEndPoint(IPAddress.Parse(settings.Host), settings.Port);
                if (!targets.Allows(target))
                    return Offline("blocked", "S7 地址和端口未列入允许连接的目标。", "HMI_S7_TARGET_BLOCKED");

                var points = new List<S7Point>();
                foreach (var tag in byDevice[id].Where(t => t.Access is "ro" or "rw"))
                {
                    if (duplicates.Contains(tag.Id)) issues.Add(new("HMI003", "信号编号重复。", tag.Id));
                    else if (tag.Address?.S7 is not { } address) issues.Add(new("HMI011", "缺少 S7 地址。", tag.Id));
                    else if (!S7AddressParser.TryParse(address, tag.DataType, out var mapping, out var error))
                        issues.Add(new("HMI011", error, tag.Id));
                    else points.Add(new(tag, mapping));
                }
                if (settings.Heartbeat is { } pulse && (ProjectValidator.IsBlankTagId(pulse.TagId) ||
                    !points.Any(p => p.Tag.Id == pulse.TagId && p.Tag.Derived is null)))
                    return Offline("unconfigured", "S7 心跳信号无法读取。", "HMI_S7_HEARTBEAT_UNREADABLE", pulse.TagId);
                if (points.Count == 0) return Offline("unconfigured", "没有可读取的 S7 信号。");

                // Polling signatures intentionally exclude alarm/history settings. Keep
                // this snapshot's definitions even if the running connection is reused.
                foreach (var point in points) _readable.Add(point.Tag.Id, point.Tag);
                var interval = device.PollIntervalMs ?? 1000;
                var signature = new PollingSignature(device with { PollIntervalMs = interval },
                    byDevice[id], points.Select(p => p.Tag.Id).ToArray());
                var prior = previous?._entries.GetValueOrDefault(id);
                if (prior is not null && signature.Matches(prior.Signature)) return prior;
                ModbusHeartbeatState? inherited = null;
                if (settings.Heartbeat is { } heartbeat && prior?.Device is { } old && old.Settings == settings &&
                    SameSource(previous!._readable[heartbeat.TagId], _readable[heartbeat.TagId]))
                    inherited = prior.Heartbeat;
                var polling = new S7PollingDevice(id, target, settings, TimeSpan.FromMilliseconds(interval), points, inherited);
                return new(new(id, inherited?.LatchedStale == true ? "stale" : "connecting",
                    inherited?.LatchedStale == true ? "PLC 心跳未变化。" : "等待首次读取设备数据。", issues), polling, signature);
            }
        }
        Devices = _entries.Values.Select(e => e.Device).OfType<S7PollingDevice>().ToArray();
    }

    public bool Owns(S7PollingDevice device) => ReferenceEquals(_entries.GetValueOrDefault(device.Id)?.Device, device);

    private static bool SameSource(TagDefinition a, TagDefinition b) =>
        a.DataType == b.DataType && a.Address?.S7 == b.Address?.S7;

    public IEnumerable<TagDefinition> ContinuingTags(S7PollingPlan previous)
    {
        foreach (var device in Devices)
        {
            if (previous._entries.GetValueOrDefault(device.Id)?.Device is not { } prior ||
                prior.Settings != device.Settings) continue;
            foreach (var point in device.Points)
            {
                var current = _readable[point.Tag.Id];
                if (previous._readable.TryGetValue(current.Id, out var tag) && tag.DeviceId == current.DeviceId &&
                    SameSource(tag, current) && current.Alarm == tag.Alarm && current.History == tag.History)
                    yield return tag;
            }
        }
    }

    public S7StatusSnapshot Snapshot() => new(_mode, _etag, _entries.Values.Select(e => e.Status).ToArray());
    public S7DeviceStatus? Status(string id) => _entries.GetValueOrDefault(id)?.Status;

    public IReadOnlyList<TagRuntimeValue> Apply(S7PollingDevice device, S7PollEvent update)
    {
        var entry = _entries[device.Id];
        var status = entry.Status;
        var failures = (int)Math.Min(int.MaxValue, (long)status.FailureCount + 1);
        switch (update)
        {
            case S7PollEvent.Attempt attempt:
                entry.Status = status with { LastAttemptMs = attempt.AtMs };
                if (attempt.Retry && status.State != "stale")
                    entry.Status = entry.Status with { State = "retrying", Message = "正在重试读取设备数据。" };
                return [];
            case S7PollEvent.Completed done:
                entry.Heartbeat = done.Heartbeat;
                var partial = !done.HasGood || entry.ConfigurationIssues.Count + done.Issues.Count != 0;
                entry.Status = status with
                {
                    State = partial ? "partial" : "connected", Message = partial ? "部分信号无法采集。" : "设备读取正常。",
                    LastSuccessMs = done.HasGood ? done.AtMs : status.LastSuccessMs,
                    FailureCount = done.HasGood ? 0 : failures, Issues = [.. entry.ConfigurationIssues, .. done.Issues],
                    BatchCount = done.BatchCount, LastCycleMs = Math.Max(0, done.AtMs - done.CycleStartedMs)
                };
                return done.Values;
            case S7PollEvent.Stale stale:
                entry.Heartbeat = stale.Heartbeat;
                return Invalidate("stale", new("HMI_S7_PLC_STALE", "PLC 心跳信号持续未变化。", device.Settings.Heartbeat!.TagId));
            case S7PollEvent.Disconnected lost:
                if (entry.Heartbeat is not { LatchedStale: true }) entry.Heartbeat = null;
                return Invalidate("disconnected", new(lost.Code, lost.Message));
            default: throw new ArgumentOutOfRangeException(nameof(update));
        }

        TagRuntimeValue[] Invalidate(string state, S7StatusIssue issue)
        {
            entry.Status = status with { State = state, Message = issue.Message, FailureCount = failures,
                Issues = [.. entry.ConfigurationIssues, issue] };
            return device.Points.Select(p => new TagRuntimeValue(p.Tag.Id, HmiJson.Null, "bad", update.AtMs)).ToArray();
        }
    }
}
