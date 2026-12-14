using System.Net;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal sealed record ModbusStatusIssue(string Code, string Message, string? TagId = null);

internal sealed record ModbusDeviceStatus(string DeviceId, string State, string Message,
    IReadOnlyList<ModbusStatusIssue> Issues, long? LastSuccessMs = null, long? LastAttemptMs = null, int FailureCount = 0);

internal sealed record ModbusStatusSnapshot(string Mode, string TagsEtag, IReadOnlyList<ModbusDeviceStatus> Devices);

internal sealed record ModbusPollingDevice(string Id, IPEndPoint Target, byte UnitId, TimeSpan Interval,
    IReadOnlyList<ModbusReadBlock> Blocks, IReadOnlyList<string> TagIds);

/// <summary>A plan instance identifies one accepted project and point-table configuration.</summary>
internal sealed class ModbusPollingPlan
{
    private readonly Dictionary<string, DeviceStatus> _status = new(StringComparer.Ordinal);

    public ModbusPollingPlan(ProjectSnapshot snapshot, ModbusTcpTargets targets)
    {
        Mode = snapshot.Project.Data.DataSourceMode;
        TagsEtag = snapshot.Tags.Etag;
        Tags = snapshot.Tags.Data.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var reads = Mode == "live" ? ModbusReadPlan.Build(snapshot.Tags) : null;
        var blocksByDevice = reads?.Blocks.ToLookup(block => block.Device.Id, StringComparer.Ordinal);
        var issuesByDevice = reads?.Issues.ToLookup(issue => issue.DeviceId, StringComparer.Ordinal);
        var devices = new List<ModbusPollingDevice>();
        foreach (var group in snapshot.Tags.Data.Devices.GroupBy(device => device.Id, StringComparer.Ordinal))
        {
            var device = group.First();
            var issues = issuesByDevice?[device.Id].Select(issue =>
                new ModbusStatusIssue(issue.Diagnostic.Code, issue.Diagnostic.Message, issue.TagId)).Distinct().ToArray() ?? [];
            var blocks = blocksByDevice?[device.Id].ToArray() ?? [];
            var target = ModbusTcpTargets.DeviceEndpoint(device.Modbus?.Host, device.Modbus?.Port);
            var status = InitialStatus();
            _status.Add(device.Id, new(status));
            if (status.State == "connecting")
                devices.Add(new(device.Id, target!, (byte)device.Modbus!.UnitId,
                    TimeSpan.FromMilliseconds(device.PollIntervalMs ?? 1000), blocks,
                    blocks.SelectMany(block => block.TagIds).ToArray()));

            ModbusDeviceStatus InitialStatus()
            {
                if (Mode == "live" && group.Count() > 1)
                    return Status("unconfigured", "设备编号重复，无法确定读取来源。", "HMI_MODBUS_DUPLICATE_DEVICE");
                if (!device.Enabled) return Status("disabled", "设备已停用。");
                if (Mode == "simulator") return Status("simulated", "当前工程使用仿真数据。");
                if (device.Protocol != "modbus-tcp") return Status("unsupported", "现场读取暂只支持 Modbus TCP。");
                if (target is null || device.Modbus?.UnitId is not (>= 0 and <= 255))
                    return Status("unconfigured", "请填写设备的 IPv4 地址、端口和站号。", "HMI_MODBUS_INVALID_TARGET");
                if (!targets.Allows(target))
                    return Status("blocked", "设备地址和端口未列入启动时允许读取的目标。", "HMI_MODBUS_TARGET_BLOCKED");
                if (blocks.Length == 0) return Status("unconfigured", "设备没有可读取的有效信号。");
                return Status("connecting", "等待首次读取设备数据。");
            }

            ModbusDeviceStatus Status(string state, string message, string? code = null) =>
                new(device.Id, state, message, code is null ? issues : [.. issues, new(code, message)]);
        }
        Devices = devices;
    }

    public string Mode { get; }
    public string TagsEtag { get; }
    public IReadOnlyDictionary<string, TagDefinition> Tags { get; }
    public IReadOnlyList<ModbusPollingDevice> Devices { get; }

    // Compare only points admitted to both plans. An unchanged address may have become unreadable
    // because of another point's overlap, a disabled device or a missing target permission.
    public IEnumerable<TagDefinition> ContinuingTags(ModbusPollingPlan previous)
    {
        var before = previous.Devices.ToDictionary(device => device.Id, StringComparer.Ordinal);
        foreach (var device in Devices)
        {
            if (!before.TryGetValue(device.Id, out var old) || !device.Target.Equals(old.Target) ||
                device.UnitId != old.UnitId) continue;
            foreach (var id in device.TagIds.Intersect(old.TagIds, StringComparer.Ordinal))
            {
                var tag = Tags[id];
                var prior = previous.Tags[id];
                if (tag.DataType == prior.DataType && tag.Address?.Modbus == prior.Address?.Modbus &&
                    tag.Alarm == prior.Alarm && tag.History == prior.History)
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

        public DeviceStatus(ModbusDeviceStatus initial) => _status = initial;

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
                    if (attempt.Retry) SetState("retrying", "正在重试读取设备数据。");
                    break;
                case ModbusPollEvent.Block result:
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
                    _status = _status with { FailureCount = completed.HasGood ? 0 : NextFailureCount };
                    if (!completed.HasGood) SetState("partial", "设备有响应，但本轮没有有效读数。");
                    else if (_blockIssues.Count > 0 || _status.Issues.Count > 0)
                        SetState("partial", "部分信号无法采集。");
                    else SetState("connected", "设备读取正常。");
                    break;
                case ModbusPollEvent.Disconnected failure:
                    _blockIssues.Clear();
                    _connectionIssue = new(failure.Code, failure.Message);
                    _status = _status with { FailureCount = NextFailureCount };
                    SetState("disconnected", failure.Message);
                    return device.TagIds.Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", failure.AtMs)).ToArray();
            }
            return [];
        }

        private int NextFailureCount => (int)Math.Min((long)_status.FailureCount + 1, int.MaxValue);

        private void SetState(string state, string message) => _status = _status with { State = state, Message = message };
    }
}
