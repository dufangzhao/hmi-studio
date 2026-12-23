using System.Net;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal sealed record ModbusStatusIssue(string Code, string Message, string? TagId = null);

internal sealed record ModbusDeviceStatus(string DeviceId, string State, string Message,
    IReadOnlyList<ModbusStatusIssue> Issues, long? LastSuccessMs = null, long? LastAttemptMs = null, int FailureCount = 0);

internal sealed record ModbusStatusSnapshot(string Mode, string TagsEtag, IReadOnlyList<ModbusDeviceStatus> Devices);

internal sealed record ModbusPollingDevice(string Id, IPEndPoint Target, byte UnitId, TimeSpan Interval,
    IReadOnlyList<ModbusReadBlock> Blocks, IReadOnlyList<string> TagIds, ModbusHeartbeat? Heartbeat = null,
    ModbusHeartbeatState? InitialHeartbeat = null);

/// <summary>A plan instance identifies one accepted project and point-table configuration.</summary>
internal sealed class ModbusPollingPlan
{
    private readonly Dictionary<string, DeviceStatus> _status = new(StringComparer.Ordinal);

    public ModbusPollingPlan(ProjectSnapshot snapshot, ModbusTcpTargets targets, ModbusPollingPlan? previous = null,
        bool retainPolling = false)
    {
        Mode = snapshot.Project.Data.DataSourceMode;
        TagsEtag = snapshot.Tags.Etag;
        Tags = snapshot.Tags.Data.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var reads = Mode == "live" ? ModbusReadPlan.Build(snapshot.Tags) : null;
        var blocksByDevice = reads?.Blocks.ToLookup(block => block.Device.Id, StringComparer.Ordinal);
        var issuesByDevice = reads?.Issues.ToLookup(issue => issue.DeviceId, StringComparer.Ordinal);
        var tagsByDevice = snapshot.Tags.Data.Tags.Where(tag => tag.UsesSource)
            .ToLookup(tag => tag.DeviceId, StringComparer.Ordinal);
        var devices = new List<ModbusPollingDevice>();
        foreach (var group in snapshot.Tags.Data.Devices.GroupBy(device => device.Id, StringComparer.Ordinal))
        {
            var device = group.First();
            if (Mode == "live" && device.Protocol is "beckhoff-ads" or "simulator" or "s7") continue;
            var issues = issuesByDevice?[device.Id].Select(issue =>
                new ModbusStatusIssue(issue.Diagnostic.Code, issue.Diagnostic.Message, issue.TagId)).Distinct().ToArray() ?? [];
            var blocks = blocksByDevice?[device.Id].ToArray() ?? [];
            var tagIds = blocks.SelectMany(block => block.TagIds).ToArray();
            var heartbeat = device.Modbus?.Heartbeat;
            var target = ModbusTcpTargets.DeviceEndpoint(device.Modbus?.Host, device.Modbus?.Port);
            var status = InitialStatus();
            ModbusPollingDevice? polling = null;
            PollingSignature? signature = null;
            if (status.State == "connecting")
            {
                var intervalMs = device.PollIntervalMs ?? 1000;
                signature = new(device with { PollIntervalMs = intervalMs }, tagsByDevice[device.Id], tagIds);
                // An independent plan can inherit the heartbeat without sharing a running connection.
                if (retainPolling && previous?._status.GetValueOrDefault(device.Id) is { Device: { } running } old &&
                    signature.Matches(old.Signature))
                {
                    _status.Add(device.Id, old);
                    devices.Add(running);
                    continue;
                }
                polling = new(device.Id, target!, (byte)device.Modbus!.UnitId,
                    TimeSpan.FromMilliseconds(intervalMs), blocks, tagIds, heartbeat);
                if (heartbeat is not null && previous is not null && MatchingDevice(polling, previous) is not null)
                    polling = polling with { InitialHeartbeat = previous._status[device.Id].Heartbeat };
                devices.Add(polling);
            }
            _status.Add(device.Id, new(status, polling, signature));

            ModbusDeviceStatus InitialStatus()
            {
                if (Mode == "live" && group.Count() > 1)
                    return Status("unconfigured", "设备编号重复，无法确定读取来源。", "HMI_MODBUS_DUPLICATE_DEVICE");
                if (!device.Enabled) return Status("disabled", "设备已停用。");
                if (Mode == "simulator") return Status("simulated", "当前工程使用仿真数据。");
                if (device.Protocol != "modbus-tcp") return Status("unsupported", "现场读取仅支持 Modbus TCP、S7 与 Beckhoff ADS。");
                if (target is null || device.Modbus?.UnitId is not (>= 0 and <= 255))
                    return Status("unconfigured", "请填写设备的 IPv4 地址、端口和站号。", "HMI_MODBUS_INVALID_TARGET");
                if (!targets.Allows(target))
                    return Status("blocked", "设备地址和端口未列入启动时允许读取的目标。", "HMI_MODBUS_TARGET_BLOCKED");
                if (heartbeat is not null &&
                    (ProjectValidator.IsBlankTagId(heartbeat.TagId) || !tagIds.Contains(heartbeat.TagId, StringComparer.Ordinal) ||
                     Tags[heartbeat.TagId].Derived is not null))
                    return Status("unconfigured", $"心跳信号「{heartbeat.TagId}」无法读取，请检查设备、读权限和地址。",
                        "HMI_MODBUS_HEARTBEAT_UNREADABLE", heartbeat.TagId);
                if (blocks.Length == 0) return Status("unconfigured", "设备没有可读取的有效信号。");
                return Status("connecting", "等待首次读取设备数据。");
            }

            ModbusDeviceStatus Status(string state, string message, string? code = null, string? tagId = null) =>
                new(device.Id, state, message, code is null ? issues : [.. issues, new(code, message, tagId)]);
        }
        Devices = devices;
    }

    public string Mode { get; }
    public string TagsEtag { get; }
    public IReadOnlyDictionary<string, TagDefinition> Tags { get; }
    public IReadOnlyList<ModbusPollingDevice> Devices { get; }

    public bool Owns(ModbusPollingDevice device) =>
        ReferenceEquals(_status.GetValueOrDefault(device.Id)?.Device, device);

    // Compare only points admitted to both plans. An unchanged address may have become unreadable
    // because of another point's overlap, a disabled device or a missing target permission.
    private ModbusPollingDevice? MatchingDevice(ModbusPollingDevice device, ModbusPollingPlan previous)
    {
        var old = previous._status.GetValueOrDefault(device.Id)?.Device;
        if (old is null || !device.Target.Equals(old.Target) || device.UnitId != old.UnitId ||
            device.Heartbeat != old.Heartbeat) return null;
        if (device.Heartbeat is { } heartbeat && !SameSource(heartbeat.TagId, previous)) return null;
        return old;
    }

    private bool SameSource(string id, ModbusPollingPlan previous) => Tags[id].DataType == previous.Tags[id].DataType &&
        Tags[id].Address?.Modbus == previous.Tags[id].Address?.Modbus;

    public IEnumerable<TagDefinition> ContinuingTags(ModbusPollingPlan previous)
    {
        foreach (var device in Devices)
        {
            if (MatchingDevice(device, previous) is not { } old) continue;
            foreach (var id in device.TagIds.Intersect(old.TagIds, StringComparer.Ordinal))
            {
                var tag = Tags[id];
                var prior = previous.Tags[id];
                if (SameSource(id, previous) && tag.Alarm == prior.Alarm && tag.History == prior.History)
                    yield return prior;
            }
        }
    }

    // Status is read and updated under the same session lock as the live values.
    public ModbusStatusSnapshot Snapshot() => new(Mode, TagsEtag, _status.Values.Select(status => status.Snapshot()).ToArray());

    public IReadOnlyList<TagRuntimeValue> Apply(ModbusPollingDevice device, ModbusPollEvent update) =>
        _status[device.Id].Apply(device, update);

    private sealed class DeviceStatus
    {
        private readonly Dictionary<ModbusReadBlock, IReadOnlyList<ModbusStatusIssue>> _blockIssues = new();
        private ModbusDeviceStatus _status;
        private ModbusStatusIssue? _connectionIssue;

        public ModbusPollingDevice? Device { get; }
        public PollingSignature? Signature { get; }
        public ModbusHeartbeatState? Heartbeat { get; private set; }

        public DeviceStatus(ModbusDeviceStatus initial, ModbusPollingDevice? device, PollingSignature? signature)
        {
            _status = initial;
            Device = device;
            Signature = signature;
            Heartbeat = device?.InitialHeartbeat;
            if (Heartbeat is { LatchedStale: true } && device?.Heartbeat is { } heartbeat)
                SetStale(heartbeat.TagId, heartbeat.TimeoutMs);
        }

        public ModbusDeviceStatus Snapshot()
        {
            var issues = _status.Issues.Concat(_blockIssues.Values.SelectMany(block => block));
            if (_connectionIssue is { } issue) issues = issues.Append(issue);
            return _status with { Issues = issues.ToArray() };
        }

        public IReadOnlyList<TagRuntimeValue> Apply(ModbusPollingDevice device, ModbusPollEvent update)
        {
            switch (update)
            {
                case ModbusPollEvent.Attempt attempt:
                    _status = _status with { LastAttemptMs = attempt.AtMs };
                    if (attempt.Retry && _status.State != "stale") SetState("retrying", "正在重试读取设备数据。");
                    break;
                case ModbusPollEvent.Block result:
                    if (result.Source == device.Blocks[0]) Heartbeat = result.Heartbeat;
                    _connectionIssue = null;
                    if (result.Issues.Count == 0) _blockIssues.Remove(result.Source);
                    else
                    {
                        _blockIssues[result.Source] = result.Issues;
                        SetState("partial", "设备有信号读取异常。");
                    }
                    if (result.HasGood) _status = _status with { LastSuccessMs = result.AtMs };
                    return result.Values;
                case ModbusPollEvent.Completed completed:
                    Heartbeat = completed.Heartbeat;
                    if (completed.HasGood) _connectionIssue = null;
                    _status = _status with { FailureCount = completed.HasGood ? 0 : NextFailureCount };
                    if (!completed.HasGood) SetState("partial", "设备有响应，但本轮没有有效读数。");
                    else if (_blockIssues.Count > 0 || _status.Issues.Count > 0)
                        SetState("partial", "部分信号无法采集。");
                    else SetState("connected", "设备读取正常。");
                    break;
                case ModbusPollEvent.Stale stale:
                    Heartbeat = stale.Heartbeat;
                    _blockIssues.Clear();
                    _status = _status with { FailureCount = NextFailureCount };
                    SetStale(stale.TagId, stale.TimeoutMs);
                    return Invalidate();
                case ModbusPollEvent.Disconnected failure:
                    if (Heartbeat is not { LatchedStale: true }) Heartbeat = null;
                    _blockIssues.Clear();
                    _connectionIssue = new(failure.Code, failure.Message);
                    _status = _status with { FailureCount = NextFailureCount };
                    SetState("disconnected", failure.Message);
                    return Invalidate();
            }
            return [];

            TagRuntimeValue[] Invalidate() =>
                device.TagIds.Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", update.AtMs)).ToArray();
        }

        private int NextFailureCount => (int)Math.Min((long)_status.FailureCount + 1, int.MaxValue);

        private void SetStale(string tagId, int timeoutMs)
        {
            var message = $"PLC 心跳信号「{tagId}」已持续 {timeoutMs} 毫秒未变化，疑似 PLC 程序停机。";
            _connectionIssue = new("HMI_MODBUS_PLC_STALE", message, tagId);
            SetState("stale", message);
        }

        private void SetState(string state, string message) => _status = _status with { State = state, Message = message };
    }
}
