using Hmi.Core;

namespace Hmi.Runtime.Ads;

public sealed record AdsStatusIssue(string Code, string Message, string? TagId = null);

public sealed record AdsDeviceStatus(
    string DeviceId,
    string State,
    string Message,
    IReadOnlyList<AdsStatusIssue> Issues,
    long? LastSuccessMs = null,
    long? LastAttemptMs = null,
    int FailureCount = 0,
    string? AdsState = null,
    uint? SymbolVersion = null,
    int ActiveHandleCount = 0,
    int BatchCount = 0,
    long? LastCycleMs = null);

public sealed record AdsStatusSnapshot(string Mode, string TagsEtag, IReadOnlyList<AdsDeviceStatus> Devices);

public sealed record AdsReadPoint(
    string TagId,
    string SymbolPath,
    string RawType,
    string DataType,
    AdsTypeMapping Mapping,
    int ReadByteLength,
    int? StringLength);

public sealed record AdsPollingDevice(
    string Id,
    AdsEndpoint Endpoint,
    TimeSpan Interval,
    TimeSpan Timeout,
    int ReadBatchSize,
    IReadOnlyList<AdsReadPoint> Points,
    IReadOnlyList<string> TagIds)
{
    public int BatchCount => Points.Count == 0 ? 0 : (Points.Count + ReadBatchSize - 1) / ReadBatchSize;
}

/// <summary>
/// Compiles Beckhoff ADS devices and readable tags from a <see cref="ProjectSnapshot"/> into
/// an executable polling plan aligned with <c>ModbusPollingPlan</c>.
/// </summary>
public sealed class AdsPollingPlan
{
    public const int DefaultPollIntervalMs = 1000;
    public const int DefaultTimeoutMs = 2000;
    public const int DefaultReadBatchSize = 250;

    private readonly Dictionary<string, DeviceStatus> _status = new(StringComparer.Ordinal);
    private readonly Dictionary<string, AdsReadPoint> _pointsByTagId = new(StringComparer.Ordinal);

    public AdsPollingPlan(ProjectSnapshot snapshot, AdsTargets targets, AdsPollingPlan? previous = null)
    {
        Mode = snapshot.Project.Data.DataSourceMode;
        TagsEtag = snapshot.Tags.Etag;
        Tags = snapshot.Tags.Data.Tags.DistinctBy(tag => tag.Id).ToDictionary(tag => tag.Id, StringComparer.Ordinal);

        var duplicateTagIds = snapshot.Tags.Data.Tags
            .GroupBy(tag => tag.Id, StringComparer.Ordinal)
            .Where(group => group.Count() > 1)
            .Select(group => group.Key)
            .ToHashSet(StringComparer.Ordinal);

        var tagsByDevice = snapshot.Tags.Data.Tags.Where(tag => tag.UsesSource)
            .ToLookup(tag => tag.DeviceId, StringComparer.Ordinal);

        var devices = new List<AdsPollingDevice>();

        foreach (var group in snapshot.Tags.Data.Devices.GroupBy(device => device.Id, StringComparer.Ordinal))
        {
            var adsDevices = group.Where(device => device.Protocol == "beckhoff-ads").ToArray();
            if (adsDevices.Length == 0) continue;

            var device = adsDevices[0];
            var issues = new List<AdsStatusIssue>();
            var points = new List<AdsReadPoint>();
            var endpoint = AdsTargets.ParseEndpoint(device.Ads?.AmsNetId, device.Ads?.AdsPort);

            var status = EvaluateInitialStatus(device, group.Count(), endpoint, targets, tagsByDevice[device.Id], duplicateTagIds, issues, points);
            AdsPollingDevice? polling = null;
            PollingSignature? signature = null;
            if (status.State == "connecting")
            {
                var intervalMs = Math.Max(1, device.PollIntervalMs ?? DefaultPollIntervalMs);
                var timeoutMs = device.Ads!.TimeoutMs ?? DefaultTimeoutMs;
                var batchSize = device.Ads.ReadBatchSize ?? DefaultReadBatchSize;
                var tagIds = points.Select(point => point.TagId).ToArray();
                var settings = device with
                {
                    PollIntervalMs = intervalMs,
                    Ads = device.Ads with
                    {
                        TimeoutMs = timeoutMs, ReadBatchSize = batchSize,
                        ExcludeSystemVars = device.Ads.ExcludeSystemVars ?? true
                    }
                };
                signature = new(settings, tagsByDevice[device.Id], tagIds);
                foreach (var point in points)
                    _pointsByTagId[point.TagId] = point;
                if (previous?._status.GetValueOrDefault(device.Id) is { Device: { } running } old &&
                    signature.Matches(old.Signature))
                {
                    _status.Add(device.Id, old);
                    devices.Add(running);
                    continue;
                }
                polling = new(device.Id, endpoint!, TimeSpan.FromMilliseconds(intervalMs),
                    TimeSpan.FromMilliseconds(timeoutMs), batchSize, points.AsReadOnly(), tagIds);
                status = status with { BatchCount = polling.BatchCount };
                devices.Add(polling);
            }

            _status.Add(device.Id, new DeviceStatus(status, polling, signature));
        }

        Devices = devices.AsReadOnly();
    }

    public string Mode { get; }
    public string TagsEtag { get; }
    public IReadOnlyDictionary<string, TagDefinition> Tags { get; }
    public IReadOnlyList<AdsPollingDevice> Devices { get; }

    internal bool Owns(AdsPollingDevice device) =>
        ReferenceEquals(_status.GetValueOrDefault(device.Id)?.Device, device);

    public IEnumerable<TagDefinition> ContinuingTags(AdsPollingPlan previous)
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

    public AdsStatusSnapshot Snapshot() =>
        new(Mode, TagsEtag, _status.Values.Select(status => status.Snapshot()).ToArray());

    public IReadOnlyList<TagRuntimeValue> Apply(AdsPollingDevice device, AdsPollEvent update) =>
        _status[device.Id].Apply(update);

    private AdsPollingDevice? MatchingDevice(AdsPollingDevice device, AdsPollingPlan previous)
    {
        var old = previous._status.GetValueOrDefault(device.Id)?.Device;
        return old is not null && device.Endpoint == old.Endpoint ? old : null;
    }

    private bool SameSource(string id, AdsPollingPlan previous)
    {
        if (!_pointsByTagId.TryGetValue(id, out var current) || !previous._pointsByTagId.TryGetValue(id, out var prior))
            return false;

        return string.Equals(current.DataType, prior.DataType, StringComparison.Ordinal) &&
               string.Equals(current.SymbolPath, prior.SymbolPath, StringComparison.OrdinalIgnoreCase) &&
               string.Equals(current.RawType, prior.RawType, StringComparison.Ordinal) &&
               current.ReadByteLength == prior.ReadByteLength;
    }

    private AdsDeviceStatus EvaluateInitialStatus(
        DeviceDefinition device,
        int groupCount,
        AdsEndpoint? endpoint,
        AdsTargets targets,
        IEnumerable<TagDefinition> deviceTags,
        HashSet<string> duplicateTagIds,
        List<AdsStatusIssue> issues,
        List<AdsReadPoint> points)
    {
        if (Mode == "live" && groupCount > 1)
            return Status("unconfigured", "设备编号重复，无法确定 ADS 读取来源。", "HMI_ADS_DUPLICATE_DEVICE");
        if (!device.Enabled)
            return Status("disabled", "设备已停用。");
        if (Mode == "simulator")
            return Status("simulated", "当前工程使用仿真数据。");

        if (device.Ads is null || endpoint is null)
            return Status("unconfigured", "请填写有效的 ADS AMS NetID（local 或 6 段格式）与端口（1–65535）。", "HMI_ADS_INVALID_TARGET");

        if (device.Ads.TimeoutMs is < 200 or > 30_000)
            return Status("unconfigured", "ADS 请求超时时间须在 200 到 30000 毫秒之间。", "HMI_ADS_INVALID_CONFIG");

        if (device.Ads.ReadBatchSize is < 1 or > 1000)
            return Status("unconfigured", "ADS 单批句柄数须在 1 到 1000 之间。", "HMI_ADS_INVALID_CONFIG");

        if (!targets.Allows(endpoint))
        {
            var msg = targets.HasAllowedTargets
                ? $"ADS 目标「{endpoint}」未列入允许读取的白名单（{AdsTargets.EnvironmentVariableName}）。"
                : $"尚未授权任何 ADS 目标（请配置环境变量 {AdsTargets.EnvironmentVariableName}）。";
            return Status("blocked", msg, "HMI_ADS_TARGET_BLOCKED");
        }

        CompilePoints(device, deviceTags, duplicateTagIds, issues, points);
        if (points.Count == 0)
            return Status("unconfigured", "设备没有可读取的有效 ADS 信号。");

        return Status("connecting", "等待首次连接并读取 ADS 设备数据。");

        AdsDeviceStatus Status(string state, string message, string? code = null, string? tagId = null) =>
            new(device.Id, state, message, code is null ? issues.ToArray() : [.. issues, new(code, message, tagId)]);
    }

    private static void CompilePoints(
        DeviceDefinition device,
        IEnumerable<TagDefinition> deviceTags,
        HashSet<string> duplicateTagIds,
        List<AdsStatusIssue> issues,
        List<AdsReadPoint> points)
    {
        foreach (var tag in deviceTags)
        {
            if (tag.Access is not ("ro" or "rw")) continue;

            if (duplicateTagIds.Contains(tag.Id))
            {
                issues.Add(new("HMI003", $"信号编号「{tag.Id}」重复。", tag.Id));
                continue;
            }

            if (tag.Address?.Modbus is not null)
            {
                issues.Add(new("HMI_ADS_MIXED_ADDRESS",
                    $"信号「{tag.Id}」属于 ADS 设备「{device.Id}」，禁止同时配置 Modbus 地址。", tag.Id));
                continue;
            }

            if (tag.Address?.Ads is not { } ads)
            {
                issues.Add(new("HMI_ADS_MISSING_ADDRESS",
                    $"信号「{tag.Id}」尚未填写 ADS 符号地址。", tag.Id));
                continue;
            }

            if (ProjectValidator.IsBlankTagId(ads.SymbolPath))
            {
                issues.Add(new("HMI_ADS_INVALID_SYMBOL",
                    $"信号「{tag.Id}」的 ADS 符号路径不能为空白。", tag.Id));
                continue;
            }

            var symbolPath = ProjectValidator.TrimBlankText(ads.SymbolPath);
            var mapping = AdsTypeMapper.Map(ads.RawType);
            if (!mapping.Supported)
            {
                issues.Add(new("HMI_ADS_UNSUPPORTED_TYPE",
                    $"信号「{tag.Id}」的 ADS 原始类型「{ads.RawType}」不可采集：{mapping.RejectReason}", tag.Id));
                continue;
            }

            if (!string.Equals(mapping.HmiType, tag.DataType, StringComparison.Ordinal))
            {
                issues.Add(new("HMI_ADS_TYPE_MISMATCH",
                    $"信号「{tag.Id}」的 ADS 原始类型「{mapping.NormalizedRawType}」映射为 {mapping.HmiType}，与信号类型 {tag.DataType} 不一致。", tag.Id));
                continue;
            }

            if (ads.StringLength is { } strLen)
            {
                if (strLen is < 1 or > AdsTypeMapper.MaxStringLength || !mapping.IsString ||
                    (mapping.ExplicitStringLength is { } explicitLen && explicitLen != strLen))
                {
                    issues.Add(new("HMI_ADS_INVALID_STRING_LENGTH",
                        $"信号「{tag.Id}」的 stringLength（{strLen}）与 ADS 类型「{mapping.NormalizedRawType}」不匹配。", tag.Id));
                    continue;
                }
            }

            var readByteLength = AdsValueDecoder.GetReadByteLength(mapping, ads.StringLength);
            points.Add(new AdsReadPoint(
                tag.Id,
                symbolPath,
                mapping.NormalizedRawType,
                tag.DataType,
                mapping,
                readByteLength,
                ads.StringLength));
        }
    }

    private sealed class DeviceStatus(AdsDeviceStatus initial, AdsPollingDevice? device, PollingSignature? signature)
    {
        private readonly Dictionary<int, IReadOnlyList<AdsStatusIssue>> _batchIssues = new();
        private IReadOnlyList<AdsStatusIssue> _handleIssues = [];
        private AdsDeviceStatus _status = initial;
        private AdsStatusIssue? _connectionIssue;

        public AdsPollingDevice? Device { get; } = device;
        public PollingSignature? Signature { get; } = signature;

        public AdsDeviceStatus Snapshot()
        {
            var issues = _status.Issues
                .Concat(_handleIssues)
                .Concat(_batchIssues.OrderBy(pair => pair.Key).SelectMany(pair => pair.Value));
            if (_connectionIssue is { } conn) issues = issues.Append(conn);
            return _status with { Issues = issues.ToArray() };
        }

        public IReadOnlyList<TagRuntimeValue> Apply(AdsPollEvent update)
        {
            switch (update)
            {
                case AdsPollEvent.Attempt attempt:
                    _status = _status with { LastAttemptMs = attempt.AtMs };
                    if (attempt.Retry && _status.State is not ("plc_stopped" or "connected"))
                        SetState("retrying", "正在重试连接 ADS 设备。");
                    return [];

                case AdsPollEvent.Batch batch:
                    _connectionIssue = null;
                    if (batch.Issues.Count == 0) _batchIssues.Remove(batch.BatchIndex);
                    else
                    {
                        _batchIssues[batch.BatchIndex] = batch.Issues;
                        SetState("partial", "ADS 设备部分信号读取异常。");
                    }
                    if (batch.HasGood) _status = _status with { LastSuccessMs = batch.AtMs };
                    return batch.Values;

                case AdsPollEvent.SymbolsChanging changing:
                    _status = _status with { SymbolVersion = changing.CycleSymbolVersion, ActiveHandleCount = 0, LastSuccessMs = null };
                    SetState("connecting", "PLC 符号表已变化，正在重新读取。");
                    return changing.InvalidatedValues;

                case AdsPollEvent.SymbolsReloaded reloaded:
                    _connectionIssue = null;
                    if (reloaded.ClearBatchIssues)
                    {
                        _batchIssues.Clear();
                    }
                    else if (reloaded.MissingSymbolIssues.Count > 0)
                    {
                        var missingTagIds = reloaded.MissingSymbolIssues
                            .Where(issue => issue.TagId is not null)
                            .Select(issue => issue.TagId!)
                            .ToHashSet(StringComparer.Ordinal);
                        foreach (var key in _batchIssues.Keys.ToArray())
                        {
                            var remaining = _batchIssues[key]
                                .Where(issue => issue.TagId is null || !missingTagIds.Contains(issue.TagId))
                                .ToArray();
                            if (remaining.Length == 0) _batchIssues.Remove(key);
                            else _batchIssues[key] = remaining;
                        }
                    }
                    _handleIssues = reloaded.MissingSymbolIssues;
                    _status = _status with
                    {
                        SymbolVersion = reloaded.CurrentSymbolVersion,
                        ActiveHandleCount = reloaded.ActiveHandleCount,
                    };
                    if (_handleIssues.Count > 0)
                        SetState("partial", "PLC 符号表变更，部分信号句柄重建失败。");
                    return reloaded.InvalidatedValues;

                case AdsPollEvent.Completed completed:
                    _connectionIssue = null;
                    _handleIssues = completed.HandleIssues;
                    foreach (var staleBatch in _batchIssues.Keys.Where(index => index >= completed.BatchCount).ToArray())
                        _batchIssues.Remove(staleBatch);
                    _status = _status with
                    {
                        AdsState = completed.AdsState.ToString(),
                        SymbolVersion = completed.SymbolVersion,
                        ActiveHandleCount = completed.ActiveHandleCount,
                        BatchCount = completed.BatchCount,
                        LastCycleMs = completed.CycleMs,
                        FailureCount = completed.HasGood ? 0 : NextFailureCount,
                        LastSuccessMs = completed.HasGood ? completed.AtMs : _status.LastSuccessMs,
                    };
                    if (!completed.HasGood)
                        SetState("partial", "PLC 处于运行态，但本轮没有有效 ADS 读数。");
                    else if (_batchIssues.Count > 0 || _handleIssues.Count > 0 || _status.Issues.Count > 0)
                        SetState("partial", "ADS 设备部分信号无法采集。");
                    else
                        SetState("connected", "ADS 设备读取正常。");
                    return completed.InvalidatedValues ?? [];

                case AdsPollEvent.PlcStopped stopped:
                    _batchIssues.Clear();
                    _handleIssues = [];
                    _connectionIssue = new AdsStatusIssue("HMI_ADS_PLC_STOPPED", stopped.Message);
                    _status = _status with
                    {
                        FailureCount = NextFailureCount,
                        AdsState = stopped.AdsState.ToString(),
                        SymbolVersion = null,
                        ActiveHandleCount = 0,
                    };
                    SetState("plc_stopped", stopped.Message);
                    return stopped.InvalidatedValues;

                case AdsPollEvent.Disconnected failure:
                    _batchIssues.Clear();
                    _handleIssues = [];
                    _connectionIssue = new AdsStatusIssue(failure.Code, failure.Message);
                    _status = _status with
                    {
                        FailureCount = NextFailureCount,
                        AdsState = null,
                        SymbolVersion = null,
                        ActiveHandleCount = 0,
                    };
                    SetState("disconnected", failure.Message);
                    return failure.InvalidatedValues;

                default:
                    return [];
            }
        }

        private int NextFailureCount => (int)Math.Min((long)_status.FailureCount + 1, int.MaxValue);

        private void SetState(string state, string message) => _status = _status with { State = state, Message = message };
    }
}
