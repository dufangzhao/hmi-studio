using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Ads.Control;
using Hmi.Runtime.Modbus;
using Hmi.Runtime.S7;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using Microsoft.Data.Sqlite;

namespace Hmi.Server;

internal sealed partial class ProjectSession : ILiveWriteSession
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly InMemoryTagStore _values = new();
    private readonly SimulatorDriver _simulator;
    private readonly CommandGateway _gateway;
    private readonly HistorianCollector _historian;
    private readonly AlarmEngine _alarms;
    private readonly IAuditSink _audit;
    private readonly ILogger<ProjectSession> _logger;
    private readonly ModbusTcpTargets _modbusTargets;
    private readonly S7Targets _s7Targets;
    private readonly AdsTargets _adsTargets;
    private readonly string _commandDatabase;
    private readonly Dictionary<string, PhysicalTarget> _physical = new(StringComparer.Ordinal);
    private readonly HashSet<string> _unversionedScreens = new(StringComparer.Ordinal);
    // Keep the last trusted version even while a screen is outside the index.
    private sealed record ControlVersion(long Revision, string Fingerprint, bool RequireRevision, HashSet<string> Commands);
    private readonly Dictionary<string, ControlVersion> _controlVersions = new(StringComparer.Ordinal);
    internal int DeviceGateCount => _gateway.DeviceGateCount;
    private readonly Dictionary<string, (string Hash, long Expires)> _selfWrites = new(ProjectPaths.Comparer);
    private ProjectSnapshot _project;
    private DiagnosticsReport _diagnostics;
    private ModbusPollingPlan _modbus;
    private S7PollingPlan _s7;
    private AdsPollingPlan _ads;
    private bool _reloadFailed;

    public ProjectSession(string directory, string manifestsPath, string mode, ProjectLoad load,
        IAuditSink audit, IHistorianStore historian, IAlarmStore alarms,
        ILogger<ProjectSession> logger, ModbusTcpTargets modbusTargets, AdsTargets adsTargets, SqliteDatabase database,
        IAdsWriteClientFactory? writeClients = null, S7Targets? s7Targets = null)
    {
        Directory = directory;
        ManifestsPath = manifestsPath;
        Mode = mode;
        _logger = logger;
        _project = load.Snapshot!;
        _diagnostics = load.Report;
        if (!_diagnostics.Valid)
            _logger.LogWarning("Opening project {ProjectDirectory} in development mode with {ErrorCount} validation errors. See /api/diagnostics.",
                directory, _diagnostics.ErrorCount);
        _simulator = new(_values);
        _modbusTargets = modbusTargets;
        _s7Targets = s7Targets ?? new(null);
        _adsTargets = adsTargets;
        _commandDatabase = new SqliteConnectionStringBuilder
        {
            DataSource = database.Path, Mode = SqliteOpenMode.ReadWrite, DefaultTimeout = 5, Pooling = false
        }.ToString();
        InitializeSourceValues();
        _simulator.ConfigureDrives(_project);
        _gateway = new(_values, _simulator, audit, writeClients is null ? null :
            new LiveControl(adsTargets, modbusTargets, writeClients, this) { S7Targets = _s7Targets });
        foreach (var screen in _project.Screens.Values) TrackControlVersion(screen.Data);
        _audit = audit;
        _historian = new(historian);
        _alarms = new(alarms);
        _modbus = new(_project, _modbusTargets);
        _s7 = new(_project, _s7Targets);
        _ads = new(_project, _adsTargets);
        IndexPhysicalTargets();
        ModbusPolling.Publish(_modbus);
        S7Polling.Publish(_s7);
        AdsPolling.Publish(_ads);
        _alarms.Changed += (change, alarm) => Notice?.Invoke(new("alarm_event", new { @event = change, alarm }));
    }

    public string Directory { get; }
    public string ManifestsPath { get; }
    public string Mode { get; }
    internal bool IsWorkspace { get; init; }
    internal bool IsSimulation => UsesSimulator;
    private bool UsesSimulator => _project.Project.Data.DataSourceMode == "simulator";

    public event Action<RealtimeNotice>? Notice;

    public Task<SessionSnapshot> CaptureAsync(bool includeValues = false) => Locked(() =>
        Task.FromResult(new SessionSnapshot(_project, _diagnostics, includeValues ? _values.Snapshot() : null)));

    public DevicePolling<ModbusPollingPlan, ModbusPollingDevice> ModbusPolling { get; } =
        new(plan => plan.Devices, device => device.Id, (plan, device) => plan.Owns(device));
    public DevicePolling<S7PollingPlan, S7PollingDevice> S7Polling { get; } =
        new(plan => plan.Devices, device => device.Id, (plan, device) => plan.Owns(device));
    public DevicePolling<AdsPollingPlan, AdsPollingDevice> AdsPolling { get; } =
        new(plan => plan.Devices, device => device.Id, (plan, device) => plan.Owns(device));
    public ChannelReader<ModbusPollingPlan> ModbusChanges => ModbusPolling.Changes;
    public ChannelReader<S7PollingPlan> S7Changes => S7Polling.Changes;
    public ChannelReader<AdsPollingPlan> AdsChanges => AdsPolling.Changes;

    public Task<DeviceStatusSnapshot> DeviceStatusAsync(CancellationToken ct) =>
        Locked(() =>
        {
            ct.ThrowIfCancellationRequested();
            var modbus = _modbus.Snapshot();
            var ads = _ads.Snapshot();
            var modbusById = modbus.Devices.ToDictionary(device => device.DeviceId, StringComparer.Ordinal);
            var adsById = ads.Devices.ToDictionary(device => device.DeviceId, StringComparer.Ordinal);
            var entries = new List<DeviceStatusEntry>(_project.Tags.Data.Devices.Count);
            foreach (var group in _project.Tags.Data.Devices.GroupBy(device => device.Id, StringComparer.Ordinal))
            {
                var device = group.First();
                switch (device.Protocol)
                {
                    case "s7":
                        entries.Add(_s7.Status(device.Id) is { } s7
                            ? new(s7.DeviceId, s7.State, s7.Message,
                                s7.Issues.Select(issue => new DeviceStatusIssue(issue.Code, issue.Message, issue.TagId)).ToArray(),
                                s7.LastSuccessMs, s7.LastAttemptMs, s7.FailureCount,
                                BatchCount: s7.BatchCount, LastCycleMs: s7.LastCycleMs)
                            : Missing(device));
                        break;
                    case "beckhoff-ads":
                        entries.Add(adsById.TryGetValue(device.Id, out var adsStatus)
                            ? FromAds(adsStatus) : Missing(device));
                        break;
                    case "modbus-tcp":
                        entries.Add(modbusById.TryGetValue(device.Id, out var modbusStatus)
                            ? FromModbus(modbusStatus) : Missing(device));
                        break;
                    case "simulator":
                        if (!UsesSimulator && group.Count() > 1)
                        {
                            const string duplicateMessage = "设备编号重复，无法确定读取来源。";
                            entries.Add(new(device.Id, "unconfigured", duplicateMessage,
                                [new DeviceStatusIssue("HMI_DUPLICATE_DEVICE", duplicateMessage)]));
                        }
                        else if (!device.Enabled)
                            entries.Add(new(device.Id, "disabled", "设备已停用。", []));
                        else
                            entries.Add(new(device.Id, "simulated", "该模拟器设备提供仿真数据。", []));
                        break;
                    default:
                        entries.Add(modbusById.TryGetValue(device.Id, out var otherStatus)
                            ? FromModbus(otherStatus) : Missing(device));
                        break;
                }
                entries[^1] = entries[^1] with { Protocol = device.Protocol };
            }
            return Task.FromResult(new DeviceStatusSnapshot(modbus.Mode, modbus.TagsEtag, entries));

            static DeviceStatusEntry FromModbus(ModbusDeviceStatus status) =>
                new(status.DeviceId, status.State, status.Message,
                    status.Issues.Select(issue => new DeviceStatusIssue(issue.Code, issue.Message, issue.TagId)).ToArray(),
                    status.LastSuccessMs, status.LastAttemptMs, status.FailureCount);

            static DeviceStatusEntry FromAds(AdsDeviceStatus status) =>
                new(status.DeviceId, status.State, status.Message,
                    status.Issues.Select(issue => new DeviceStatusIssue(issue.Code, issue.Message, issue.TagId)).ToArray(),
                    status.LastSuccessMs, status.LastAttemptMs, status.FailureCount,
                    status.AdsState, status.SymbolVersion, status.ActiveHandleCount, status.BatchCount, status.LastCycleMs);

            static DeviceStatusEntry Missing(DeviceDefinition device) =>
                new(device.Id, device.Enabled ? "unconfigured" : "disabled",
                    device.Enabled ? "设备状态不可用。" : "设备已停用。", []);
        }, ct);

    public Task<bool> ApplyS7Async(S7PollingDevice device, S7PollEvent update,
        CancellationToken ct) => Locked(() =>
    {
        ct.ThrowIfCancellationRequested();
        if (!_s7.Owns(device)) return Task.FromResult(false);
        var invalid = update is S7PollEvent.Stale or S7PollEvent.Disconnected;
        var source = _values.Live.Observe(device.Id, device, update.ConnectionGeneration,
            update.CycleStartedMs, null, invalid, update is S7PollEvent.Disconnected);
        if (source is null) return Task.FromResult(true);
        var values = _s7.Apply(device, update);
        if (update is S7PollEvent.Completed done) source.Ready = done.HasGood;
        if (invalid) values = InvalidateCommandFeedback(values, device.Id, update.AtMs);
        return ApplyPollAsync(source, values, invalid, ct);
    }, ct);

    public Task<bool> ApplyModbusAsync(ModbusPollingDevice device, ModbusPollEvent update,
        CancellationToken ct) => Locked(() =>
    {
        ct.ThrowIfCancellationRequested();
        if (!_modbus.Owns(device)) return Task.FromResult(false);
        var invalid = update is ModbusPollEvent.Stale or ModbusPollEvent.Disconnected;
        var source = _values.Live.Observe(device.Id, device, update.ConnectionGeneration,
            update.CycleStartedMs, null, invalid, update is ModbusPollEvent.Disconnected);
        if (source is null) return Task.FromResult(true);
        var values = _modbus.Apply(device, update);
        if (update is ModbusPollEvent.Completed done) source.Ready = done.HasGood;
        if (invalid) values = InvalidateCommandFeedback(values, device.Id, update.AtMs);
        return ApplyPollAsync(source, values, invalid, ct);
    }, ct);

    public Task<bool> ApplyAdsAsync(AdsPollingDevice device, AdsPollEvent update,
        CancellationToken ct) => Locked(() =>
    {
        ct.ThrowIfCancellationRequested();
        if (!_ads.Owns(device)) return Task.FromResult(false);
        var invalid = update is AdsPollEvent.PlcStopped or AdsPollEvent.Disconnected or AdsPollEvent.SymbolsChanging;
        var version = update switch
        {
            AdsPollEvent.Completed completed => completed.SymbolVersion,
            AdsPollEvent.SymbolsReloaded reload => reload.CurrentSymbolVersion,
            _ => update.CycleSymbolVersion
        };
        var source = _values.Live.Observe(device.Id, device, update.ConnectionGeneration,
            update.CycleStartedMs, version, invalid, update is AdsPollEvent.Disconnected,
            update is AdsPollEvent.SymbolsReloaded);
        if (source is null) return Task.FromResult(true);
        var values = _ads.Apply(device, update);
        if (update is AdsPollEvent.Completed done)
            source.Ready = done.HasGood && done.AdsState == AdsStateKind.Run;
        if (invalid || update is AdsPollEvent.SymbolsReloaded)
            values = InvalidateCommandFeedback(values, device.Id, update.AtMs);
        return ApplyPollAsync(source, values, invalid || update is AdsPollEvent.SymbolsReloaded, ct);
    }, ct);

    private void IndexPhysicalTargets()
    {
        _physical.Clear();
        var devices = _project.Tags.Data.Devices.DistinctBy(d => d.Id).ToDictionary(d => d.Id, StringComparer.Ordinal);
        foreach (var tag in _project.Tags.Data.Tags)
            if (tag.UsesSource &&
                PhysicalTarget.Resolve(devices.GetValueOrDefault(tag.DeviceId), tag, _adsTargets.LocalAmsNetId) is { } target)
                _physical[tag.Id] = target;
        _values.Live.RetainPlans(plan => plan switch
        {
            ModbusPollingDevice mb => _modbus.Owns(mb),
            S7PollingDevice s7 => _s7.Owns(s7),
            AdsPollingDevice ads => _ads.Owns(ads),
            _ => false
        }, _physical.Values);
    }

    private Task<bool> ApplyPollAsync(LiveConnection source, IReadOnlyList<TagRuntimeValue> readings,
        bool invalidation, CancellationToken ct)
    {
        if (readings.Count == 0) return Task.FromResult(true);
        var admitted = readings.Where(value => _physical.TryGetValue(value.Id, out var target) &&
            _modbus.Tags.TryGetValue(value.Id, out var tag) && _values.Live.Connection(tag.DeviceId) == source &&
            (invalidation || tag.Access != "wo" && (value.Quality != "good" || HmiJson.IsCompatible(tag.DataType, value.Value))) &&
            _values.Live.Admit(source, target, value, invalidation) &&
            (value.Quality == "good" || _values.GetSource(value.Id)?.Quality != "bad")).ToArray();
        return ApplyLiveValuesAsync(admitted, _modbus.Tags, ct);
    }

    private IReadOnlyList<TagRuntimeValue> InvalidateCommandFeedback(IReadOnlyList<TagRuntimeValue> readings,
        string deviceId, long atMs)
    {
        // Write-only points have immediate readbacks but are absent from the regular poll plan.
        if (!_gateway.LiveControlEnabled) return readings;
        var feedback = _project.Tags.Data.Tags.Where(tag => tag.DeviceId == deviceId && tag.Access == "wo" &&
                _values.Get(tag.Id)?.Quality == "good")
            .Select(tag => new TagRuntimeValue(tag.Id, HmiJson.Null, "bad", atMs));
        return [.. readings, .. feedback];
    }

    private async Task<bool> ApplyLiveValuesAsync(IReadOnlyList<TagRuntimeValue> readings,
        IReadOnlyDictionary<string, TagDefinition> currentTags, CancellationToken ct)
    {
        if (readings.Count == 0) return true;
        // History uses reference identity to avoid recording the same sample again on the next timer tick.
        var values = _values.Apply(readings).ToDictionary(value => value.Id, StringComparer.Ordinal);
        var tags = values.Keys.Select(id => currentTags[id]).ToArray();
        await RecordLiveHistoryAsync(tags, values, fullCatalog: false, ct);
        try { await _alarms.EvaluateChangesAsync(tags, values, ct); }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            _logger.LogError(error, "Immediate live alarm evaluation failed. The background evaluator will retry.");
        }
        return true;
    }

    public async Task<WriteResult> WriteAsync(WriteCommand request, string? ip, string? invalidBody,
        AuthPrincipal? principal, CancellationToken requestAborted = default,
        Func<ValueTask<AuthPrincipal?>>? currentPrincipal = null)
    {
        ProjectSnapshot snapshot;
        await _gate.WaitAsync();
        try
        {
            snapshot = _project;
            if (UsesSimulator)
            {
                // Preserve atomic simulator feedback and rollback on local audit failure.
                var stale = _reloadFailed || Unversioned(request.ScreenId, request.TagId);
                var result = await _gateway.WriteSessionAsync(snapshot, request, ip, invalidBody, principal,
                    CancellationToken.None, null, stale);
                if (result.Ok) await EvaluateAfterChangeAsync();
                return result;
            }
        }
        finally { _gate.Release(); }

        return await _gateway.WriteSessionAsync(snapshot, request, ip, invalidBody, principal, requestAborted, currentPrincipal);
    }

    bool ILiveWriteSession.TryClaimCommand(string id, string requestId)
    {
        // A unique insert works across concurrent requests and server restarts. Keep it
        // independent of the final audit append: losing that append must never permit a replay.
        using var db = new SqliteConnection(_commandDatabase);
        db.Open();
        using var command = db.CreateCommand();
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS live_command_ids (
                id_hash TEXT PRIMARY KEY, request_id TEXT NOT NULL
            ) WITHOUT ROWID;
            INSERT INTO live_command_ids(id_hash, request_id) VALUES ($hash, $request)
            ON CONFLICT(id_hash) DO NOTHING;
            """;
        command.Parameters.AddWithValue("$hash", ProjectLoader.Hash(System.Text.Encoding.UTF8.GetBytes(id)));
        command.Parameters.AddWithValue("$request", requestId);
        return command.ExecuteNonQuery() == 1;
    }

    Task<WriteResult?> ILiveWriteSession.GuardAsync(ProjectSnapshot expected, LiveWrite write, bool dispatch,
        Func<Func<TagDefinition, bool>, WriteResult?> whenReady) => Locked<WriteResult?>(() =>
    {
        var tag = write.Tag;
        var requestId = write.RequestId;
        if (!ReferenceEquals(expected, _project) || _reloadFailed || Unversioned(write.ScreenId, tag.Id))
            return Task.FromResult<WriteResult?>(new(false, "rejected_stale_binding", requestId,
                "STALE_NODE_BINDING", "工程已更新或重新加载失败，请核对当前绑定。"));
        var source = _values.Live.Connection(tag.DeviceId);
        if (source is null || !Online(tag.DeviceId, source) ||
            dispatch && !ReferenceEquals(write.Connection, source))
            return Task.FromResult<WriteResult?>(new(false, "driver_error", requestId,
                "DRIVER_ERROR", "设备尚未正常采集、连接已变化或 PLC 未运行，未下发指令。"));
        if (_values.Live.BlockedByUnknown(write, source))
            return Task.FromResult<WriteResult?>(new(false, "blocked_unknown", requestId, "PREVIOUS_WRITE_UNKNOWN",
                tag.Access == "wo" ? "上次写入结果未知，须现场复核或等待设备重新连接并采集。"
                                   : "上次写入结果未知，请等待新的有效采集结果。"));
        if (tag.Access == "rw" && !FreshSource(tag))
            return Task.FromResult<WriteResult?>(new(false, "driver_error", requestId,
                "DRIVER_ERROR", "本次连接尚未取得目标的有效读数，未下发指令。"));
        // A derived condition must not let the command grant itself permission.
        var denied = whenReady(gate => gate.Derived is null ? FreshSource(gate) :
            _values.AllSourcesCurrent(gate.Id, id => id != tag.Id &&
                _modbus.Tags.TryGetValue(id, out var input) && FreshSource(input)));
        if (denied is null)
        {
            write.Connection = source;
            if (dispatch) _values.Live.Begin(write);
        }
        return Task.FromResult(denied);
    });

    private bool FreshSource(TagDefinition tag) =>
        _values.Live.Connection(tag.DeviceId) is { } source && Online(tag.DeviceId, source) &&
        source.Sampled.Contains(tag.Id) && _values.GetSource(tag.Id) is { Quality: "good" } value &&
        value.TsMs >= source.StartedMs && _physical.TryGetValue(tag.Id, out var target) &&
        !_values.Live.IsPending(target);

    private bool Online(string deviceId, LiveConnection source)
    {
        if (!source.Ready || source.Closed || source.Sampled.Count == 0) return false;
        if (source.Plan is S7PollingDevice s7)
            return _s7.Status(deviceId) is { State: "connected" or "partial", FailureCount: 0, LastSuccessMs: { } last } &&
                last >= source.StartedMs && (s7.Settings.Heartbeat is not { } pulse ||
                    source.Sampled.Contains(pulse.TagId) && _values.Get(pulse.TagId)?.Quality == "good");
        var ads = _ads.Snapshot().Devices.FirstOrDefault(item => item.DeviceId == deviceId);
        if (ads is not null)
            return ads is { State: "connected" or "partial", FailureCount: 0, AdsState: "Run" } &&
                ads.LastSuccessMs >= source.StartedMs && ads.SymbolVersion.HasValue && ads.SymbolVersion == source.SymbolVersion;
        var modbus = _modbus.Snapshot().Devices.FirstOrDefault(item => item.DeviceId == deviceId);
        if (modbus is not { State: "connected" or "partial", FailureCount: 0, LastSuccessMs: { } success } ||
            success < source.StartedMs) return false;
        var heartbeat = _modbus.Devices.First(device => device.Id == deviceId).Heartbeat;
        return heartbeat is null || source.Sampled.Contains(heartbeat.TagId) && _values.Get(heartbeat.TagId)?.Quality == "good";
    }

    Task<bool> ILiveWriteSession.CompleteAsync(LiveWrite write, WriteResult outcome) => Locked(async () =>
    {
        var finished = write.FinishedMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var tag = write.Tag;
        var current = _values.Live.Connection(tag.DeviceId);
        var sameTarget = !UsesSimulator && _physical.TryGetValue(tag.Id, out var address) &&
            address == write.Target && _modbus.Tags[tag.Id].DeviceId == tag.DeviceId;
        var accepted = sameTarget && !_reloadFailed && current is not null &&
            ReferenceEquals(current, write.Connection) && Online(tag.DeviceId, current);
        var replacement = sameTarget && write.Replacement is { } pending && ReferenceEquals(pending.Source, current)
            ? pending.Sample : null;
        var unknown = outcome.Result == "state_unknown" ||
            outcome.Quality == "good" && !accepted && replacement?.Quality != "good";
        _values.Live.Finish(write, unknown, !unknown && outcome.Quality == "good", finished);
        if (UsesSimulator) return false;
        if (unknown)
        {
            // Uncertainty belongs to the physical address, including across logical renames.
            var invalid = _physical.Where(pair => write.Target.Overlaps(pair.Value))
                .Select(pair => new TagRuntimeValue(pair.Key, HmiJson.Null, "bad", finished)).ToArray();
            await ApplyLiveValuesAsync(invalid, _modbus.Tags, CancellationToken.None);
            return outcome.Result == "state_unknown" && invalid.Length != 0;
        }
        if (replacement is not null)
        {
            if (replacement.Quality == "good") current!.Sampled.Add(tag.Id);
            else current!.Sampled.Remove(tag.Id);
            await ApplyLiveValuesAsync([replacement], _modbus.Tags, CancellationToken.None);
            return false;
        }
        if (outcome.Quality is null) return true; // Explicit device rejection or cancellation before send.
        var reading = new TagRuntimeValue(tag.Id, outcome.NewValue ?? HmiJson.Null, outcome.Quality, finished);
        return await ApplyLiveValuesAsync([reading], _modbus.Tags, CancellationToken.None);
    });

    public Task<IResult> SetAsync(SimulatorRequest request, SaveActor actor) => Locked<IResult>(async () =>
    {
        IResult result;
        var tag = _project.Tags.Data.Tags.FirstOrDefault(tag => tag.Id == request.TagId);
        if (Mode != "dev" || !UsesSimulator)
            result = Results.StatusCode(403);
        else if (tag is { UsesSource: false })
            result = Results.BadRequest(new { code = "DERIVED_READ_ONLY", message = "派生信号不能直接设置，请修改输入信号。" });
        else if (tag is null ||
            request.Value.ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null) &&
            !HmiJson.IsCompatible(tag.DataType, request.Value) ||
            request.Quality is not null && !HmiJson.IsQuality(request.Quality))
            result = Results.BadRequest(new { code = "INVALID_SIMULATOR_VALUE", message = "Check the tag, value and quality." });
        else
        {
            var policy = CommandConditions.For(_project);
            if (policy.EntryProtectedCommands.Contains(tag.Id) || Unversioned(null, tag.Id) || tag.Access is "rw" or "wo" &&
                (_reloadFailed || tag.MinWriteRole is not null || tag.Permissives is { Count: > 0 } || tag.Interlocks is { Count: > 0 } ||
                 policy.ScreenInterlocks.ContainsKey(tag.Id)))
                return Results.BadRequest(new { code = "WRITE_POLICY_REQUIRED", message = "请通过画面确认并下发受保护的命令。" });
            var drives = SimulatedDrives.For(_project);
            var model = drives.Find(tag.Id);
            if (model is not null && (drives.Errors.Count != 0 || model["simFaultWord"] != tag.Id))
                return Results.BadRequest(new { code = "VFD_MANAGED", message = "该变量由变频器仿真管理。请使用画面指令或修改故障字。" });
            var value = _simulator.PrepareSet(tag, request.Value, request.Quality, out var apply);
            if (model is not null)
            {
                // The session lock protects both the input and all derived outputs until the audit succeeds.
                var before = _values.Get(tag.Id);
                var requestId = Guid.NewGuid().ToString("N");
                try
                {
                    await _audit.AppendAsync(new(value.TsMs, actor.Principal.Username, actor.Principal.Role, actor.Ip,
                        "simulator.fault", tag.Id, requestId, "ok", before?.Value ?? HmiJson.Null, value.Value,
                        model.Screen, model.Node.Id, Reason: $"故障字质量 {before?.Quality ?? "—"} → {value.Quality}"));
                }
                catch (Exception error) { throw new AuditWriteException(requestId, error); }
            }
            var changed = apply();
            await EvaluateAfterChangeAsync(changed);
            result = Results.Ok(new { value = _values.Get(tag.Id) });
        }
        return result;
    });

    public Task<IResult> GetDriftAsync() => Locked<IResult>(() =>
        Task.FromResult(Mode != "dev" || !UsesSimulator
            ? Results.StatusCode(403)
            : DriftStatus()));

    private IResult DriftStatus() => Results.Ok(new
    {
        enabled = _simulator.DriftEnabled,
        eligibleCount = _simulator.DriftCount(_project.Tags.Data)
    });

    public Task<IResult> SetDriftAsync(bool enabled) => Locked<IResult>(() =>
    {
        if (Mode != "dev" || !UsesSimulator) return Task.FromResult(Results.StatusCode(403));
        _simulator.DriftEnabled = enabled;
        return Task.FromResult(DriftStatus());
    });

    public Task EvaluateAlarmsAsync(CancellationToken ct) =>
        ReloadLocked(() => _alarms.EvaluateAsync(_project.Tags.Data, _values.Snapshot(), ct), ct);

    public Task SampleHistoryAsync(CancellationToken ct) => ReloadLocked(async () =>
    {
        if (Mode == "dev" && UsesSimulator && _simulator.StepDrift(_project.Tags.Data)) await EvaluateAfterChangeAsync();
        if (UsesSimulator) await _historian.SampleAsync(_simulator.SamplingCatalog, _values.Snapshot(), ct);
        else await _historian.SampleLiveAsync(_simulator.SamplingCatalog.Tags, _values.Snapshot(), fullCatalog: true, ct);
    }, ct);

    public Task PruneHistoryAsync(CancellationToken ct) =>
        ReloadLocked(() => _historian.PruneNowAsync(_project.Tags.Data, ct), ct);

    public Task<AlarmEvent?> AckAsync(long id, AuthPrincipal principal, string ip, CancellationToken ct) =>
        Locked(() => _alarms.AckAsync(id, principal, ip, ct), ct);

    public Task<IReadOnlyList<AlarmEvent>> AckAllAsync(AuthPrincipal principal, string ip, CancellationToken ct) =>
        Locked(() => _alarms.AckAllAsync(principal, ip, ct), ct);

    public Task<IReadOnlyList<AlarmEvent>> AckSelectedAsync(IReadOnlySet<long> ids, AuthPrincipal principal, string ip,
        CancellationToken ct) => Locked(() => _alarms.AckSelectedAsync(ids, principal, ip, ct), ct);

    public Task<(SessionSnapshot Session, IReadOnlyList<AlarmEvent> Alarms)> SubscribeAsync(
        Action<RealtimeNotice> listener, CancellationToken ct) => Locked(async () =>
    {
        // A workspace socket can subscribe before its first background alarm tick.
        if (_project.Tags.Data.Tags.Any(tag => tag.Derived is not null)) await EvaluateAfterChangeAsync();
        var alarms = await _alarms.SnapshotAsync(ct);
        Notice += listener;
        return (new SessionSnapshot(_project, _diagnostics, _values.Snapshot()), alarms);
    }, ct);

    private async Task EvaluateAfterChangeAsync(IReadOnlyList<TagRuntimeValue>? changes = null)
    {
        try
        {
            if (changes is null || !_diagnostics.Valid)
                await _alarms.EvaluateAsync(_project.Tags.Data, _values.Snapshot());
            else
            {
                var values = changes.ToDictionary(v => v.Id, StringComparer.Ordinal);
                await _alarms.EvaluateChangesAsync(values.Keys.Select(id => _modbus.Tags[id]), values, CancellationToken.None);
            }
        }
        catch (Exception error)
        {
            _logger.LogError(error, "Immediate alarm evaluation failed. The background evaluator will retry.");
        }
    }

    private async Task RecordLiveHistoryAsync(IEnumerable<TagDefinition> tags, IReadOnlyDictionary<string, TagRuntimeValue> values,
        bool fullCatalog, CancellationToken ct)
    {
        try { await _historian.SampleLiveAsync(tags, values, fullCatalog, ct); }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            _logger.LogError(error, "Live history recording failed. The historian will retry.");
        }
    }

    private void InitializeSourceValues()
    {
        var catalog = _project.Tags.Data;
        if (UsesSimulator)
        {
            _simulator.Configure(catalog, true, simulationValues: _project.Project.Data.SimulationValues);
            return;
        }

        var driverOwned = DriverOwnedTagIds(catalog);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var initial = driverOwned.Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", now)).ToArray();
        _simulator.ConfigureLiveNonDriverTags(catalog, driverOwned, resets: initial);
    }

    private static HashSet<string> DriverOwnedTagIds(TagCatalog catalog)
    {
        var deviceIds = catalog.Devices
            .Where(device => device.Protocol is "beckhoff-ads" or "modbus-tcp" or "s7")
            .Select(device => device.Id)
            .ToHashSet(StringComparer.Ordinal);
        return catalog.Tags
            .Where(tag => deviceIds.Contains(tag.DeviceId) && tag.UsesSource)
            .Select(tag => tag.Id)
            .ToHashSet(StringComparer.Ordinal);
    }

    private async Task ReconfigureSourcesAsync(TagCatalog? previousTags)
    {
        var previousModbus = _modbus;
        var previousS7 = _s7;
        var previousAds = _ads;
        _modbus = new(_project, _modbusTargets, previousModbus, retainPolling: true);
        _s7 = new(_project, _s7Targets, previousS7);
        _ads = new(_project, _adsTargets, previousAds);
        IndexPhysicalTargets();
        ModbusPolling.Publish(_modbus);
        S7Polling.Publish(_s7);
        AdsPolling.Publish(_ads);
        var modeChanged = previousModbus.Mode != _modbus.Mode;
        if (modeChanged)
            _values.Apply([], previousModbus.Tags.Keys.ToArray());
        if (UsesSimulator)
        {
            _simulator.Configure(_project.Tags.Data, true, modeChanged ? null : previousTags, _project.Project.Data.SimulationValues);
        }
        else
        {
            var catalog = _project.Tags.Data;
            var continuing = new HashSet<string>(StringComparer.Ordinal);
            if (!modeChanged && previousTags is not null)
            {
                foreach (var tag in _modbus.ContinuingTags(previousModbus)) continuing.Add(tag.Id);
                foreach (var tag in _s7.ContinuingTags(previousS7)) continuing.Add(tag.Id);
                foreach (var tag in _ads.ContinuingTags(previousAds)) continuing.Add(tag.Id);
            }
            var driverOwned = DriverOwnedTagIds(catalog);
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var reset = driverOwned.Where(id => !continuing.Contains(id) &&
                    _values.GetSource(id) is not { Quality: "bad", Value.ValueKind: JsonValueKind.Null })
                .Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", now)).ToArray();
            var previousDriverOwned = previousTags is null ? null : DriverOwnedTagIds(previousTags);
            _simulator.ConfigureLiveNonDriverTags(catalog, driverOwned, previousTags, previousDriverOwned, reset);
        }
        if (!UsesSimulator)
        {
            var values = _values.Snapshot();
            await RecordLiveHistoryAsync(_simulator.SamplingCatalog.Tags, values, fullCatalog: true, CancellationToken.None);
            // Clear pending alarm delays before the new plan can deliver its first reading.
            await EvaluateAfterChangeAsync();
        }
    }

    public Task<IResult> SaveAsync(string id, byte[] body, string ifMatch, bool force, SaveActor actor) => Locked(async () =>
    {
        if (!_project.Screens.TryGetValue(id, out var current)) return Results.NotFound();
        var file = current.File;
        var path = ProjectPaths.Resolve(Directory, file);
        if (path is null) return InvalidScreen([Diagnostic.Error("HMI001", file, "", "Screen file path is unsafe.")]);

        ProjectFile<ScreenDefinition> request;
        try { request = ProjectLoader.Parse<ScreenDefinition>(body, file); }
        catch (ProjectFileException error) { return InvalidScreen(error.Diagnostics); }
        if (request.Data.Id != id)
            return InvalidScreen([Diagnostic.Error("HMI001", file, "/id", "Screen ID must match the route.")]);

        FileStream target;
        try
        {
            // On Windows this handle denies other writers and delete/rename access until the save finishes.
            target = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return Conflict(new(null));
        }
        catch (IOException error) when (IsWindowsFileLock(error))
        {
            return FileLocked();
        }

        ProjectFile<ScreenDefinition> updated;
        await using (target)
        {
            using var readback = new MemoryStream();
            try { await target.CopyToAsync(readback); }
            catch (IOException error) when (IsWindowsFileLock(error)) { return FileLocked(); }
            var original = readback.ToArray();
            var disk = InspectDisk(original);
            if (!force && (!string.Equals(NormalizeEtag(ifMatch), disk.Etag, StringComparison.OrdinalIgnoreCase) ||
                           request.Data.Revision != disk.Revision))
                return Conflict(disk);

            // Force only resolves a screen revision conflict. It cannot select an older equipment or tag mapping.
            if ((request.Data.Nodes.Any(CommandConditions.RequiresEntry) || current.Data.Nodes.Any(CommandConditions.RequiresEntry)) &&
                (!await MatchesFileAsync(_project.Project) || !await MatchesFileAsync(_project.Tags)))
                return Conflict(disk, "工程设备或点表已经变化，请重新加载后核对画面。");
            var diagnostics = ProjectValidator.ValidateScreen(_project, request);
            if (diagnostics.Any(diagnostic => diagnostic.Severity == "error" &&
                !IsPendingManifestDiagnostic(_project, diagnostic)))
                return InvalidScreen(diagnostics);

            var revision = disk.Revision ?? current.Data.Revision;
            if (_controlVersions.TryGetValue(id, out var seen) && (seen.RequireRevision || _gateway.LiveControlEnabled ||
                _unversionedScreens.Contains(id) || request.Data.Nodes.Any(CommandConditions.RequiresEntry)))
                revision = Math.Max(revision, seen.Revision);
            if (revision == long.MaxValue)
                return InvalidScreen([Diagnostic.Error("HMI001", file, "/revision", "The current revision cannot be incremented.")]);

            var edited = JsonNode.Parse(request.Json.GetRawText())!.AsObject();
            edited["revision"] = revision + 1;
            var bytes = JsonSerializer.SerializeToUtf8Bytes(edited, new JsonSerializerOptions { WriteIndented = true });
            updated = ProjectLoader.Parse<ScreenDefinition>(bytes, file);

            if (!ProjectPaths.Comparer.Equals(ProjectPaths.Resolve(Directory, file), path))
                return InvalidScreen([Diagnostic.Error("HMI001", file, "", "Screen file path changed during the save.")]);
            if (!await WriteWithBackupAsync(target, path, original, bytes,
                () => AuditSaveAsync(actor, "screen.save", disk.Etag!, updated.Etag, id))) return FileLocked(disk);
        }

        RememberWrite(path, updated.Etag);
        var screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(_project.Screens, StringComparer.Ordinal)
        {
            [id] = updated
        };
        _project = _project with { Screens = screens };
        _simulator.ConfigureDrives(_project);
        if (UsesSimulator) await EvaluateAfterChangeAsync();
        TrackControlVersion(updated.Data);
        _diagnostics = ProjectValidator.Validate(_project);
        PublishScreen(id, updated);
        return new ScreenResponse(updated);
    });

    public Task<IResult> SaveTagsAsync(byte[] body, string ifMatch, SaveActor actor) => Locked<IResult>(async () =>
    {
        var current = _project.Tags;
        var file = current.File;
        var path = ProjectPaths.Resolve(Directory, file);
        if (path is null) return InvalidTags([Diagnostic.Error("HMI001", file, "", "Tag file path is unsafe.")]);

        ProjectFile<TagCatalog> candidate;
        try { candidate = ProjectLoader.Parse<TagCatalog>(body, file); }
        catch (ProjectFileException error) { return InvalidTags(error.Diagnostics); }

        string? diskEtag = null;
        try
        {
            await using var target = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
            using var readback = new MemoryStream();
            await target.CopyToAsync(readback);
            var original = readback.ToArray();
            diskEtag = ProjectLoader.Hash(original);
            if (!string.Equals(NormalizeEtag(ifMatch), diskEtag, StringComparison.OrdinalIgnoreCase))
                return TagsConflict(diskEtag);

            // Use the locked tag version and saved screens, including changes awaiting the watcher.
            var diskTags = ProjectLoader.Parse<TagCatalog>(original, file);
            var report = CheckTagCandidate(candidate, diskTags);
            if (!report.Valid) return InvalidTags(report.Diagnostics);
            if (!ProjectPaths.Comparer.Equals(ProjectPaths.Resolve(Directory, file), path))
                return InvalidTags([Diagnostic.Error("HMI001", file, "", "Tag file path changed during the save.")]);
            if (!await WriteWithBackupAsync(target, path, original, candidate.Bytes,
                () => AuditSaveAsync(actor, "tags.save", diskEtag, candidate.Etag)))
                return TagsConflict(diskEtag);
        }
        catch (ProjectFileException error) { return InvalidTags(error.Diagnostics); }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException || IsWindowsFileLock(error))
        {
            return TagsConflict(diskEtag);
        }

        RememberWrite(path, candidate.Etag);
        _project = _project with { Tags = candidate };
        _diagnostics = ProjectValidator.Validate(_project);
        if (current.Etag != candidate.Etag) await ReconfigureSourcesAsync(current.Data);
        _simulator.ConfigureDrives(_project);
        Notice?.Invoke(new("project_reloaded", new { scope = "tags", etag = candidate.Etag }));
        if (UsesSimulator) await EvaluateAfterChangeAsync();
        return new TagCatalogResponse(candidate);
    });

    public Task<DiagnosticsReport> ValidateTagCandidateAsync(byte[] catalog, byte[]? draft, CancellationToken ct) =>
        Locked(() =>
        {
            try
            {
                var candidate = ProjectLoader.Parse<TagCatalog>(catalog, _project.Tags.File);
                var screen = draft is null ? null : ProjectLoader.Parse<ScreenDefinition>(draft, "draftScreen");
                return Task.FromResult(CheckTagCandidate(candidate, draft: screen, includeAddressAdvice: true, ct: ct));
            }
            catch (ProjectFileException error) { return Task.FromResult(new DiagnosticsReport(error.Diagnostics)); }
        }, ct);

    private DiagnosticsReport CheckTagCandidate(ProjectFile<TagCatalog> candidate, ProjectFile<TagCatalog>? lockedTags = null,
        ProjectFile<ScreenDefinition>? draft = null, bool includeAddressAdvice = false, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (IsWorkspace && !WorkspaceArchive.Simulated(candidate.Data))
            return new([Diagnostic.Error("HMI001", "tags.json", "/devices", "个人工程不允许启用真实设备。")]);
        var fresh = ProjectLoader.Load(Directory, ManifestsPath, lockedTags, _adsTargets.LocalAmsNetId);
        if (fresh.Snapshot is not { } disk) return fresh.Report;
        var report = ProjectValidator.ValidateTagCandidate(disk, candidate, draft, includeAddressAdvice, ct);
        // A watcher may not have installed a disk edit yet. The tag save also has to be
        // consistent with the equipment actually used by this session until that reload.
        if (disk.Project.Etag != _project.Project.Etag ||
            _project.Screens.Any(s => disk.Screens.GetValueOrDefault(s.Key)?.Etag != s.Value.Etag))
        {
            var active = EquipmentCatalog.For(_project with { Tags = candidate });
            if (active.Errors.Count != 0)
                report = new(report.Diagnostics.Concat(active.Errors).Distinct().ToArray());
        }
        // Include aliases resolved only on this host and changes to existing screen interlocks.
        if (!candidate.Data.Tags.Any(tag => tag.Access is "rw" or "wo" || tag.Interlocks is { Count: > 0 })) return report;
        var proposed = disk with { Tags = candidate };
        var physical = ProjectValidator.Validate(proposed).Diagnostics
            .Where(d => d.Code is "HMI_WRITE_ALIAS" or "HMI_INTERLOCK_TARGET");
        if (draft is not null)
            physical = physical.Concat(ProjectValidator.ValidateScreen(proposed, draft).Where(d => d.Code == "HMI_INTERLOCK_TARGET"));
        return new(report.Diagnostics.Concat(physical).Distinct().ToArray());
    }

    private async ValueTask AuditSaveAsync(SaveActor actor, string action, string before, string after, string? screenId = null)
    {
        var requestId = Guid.NewGuid().ToString("N");
        try
        {
            await _audit.AppendAsync(new(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), actor.Principal.Username,
                actor.Principal.Role, actor.Ip, actor.AiApply ? "ai.apply" : action, "", requestId, "ok",
                JsonSerializer.SerializeToElement(before), JsonSerializer.SerializeToElement(after), screenId,
                Reason: action));
        }
        catch (Exception error) { throw new AuditWriteException(requestId, error); }
    }

    public ValueTask AuditAssetAsync(SaveActor actor, string action, string assetPath, string? before = null, string? after = null) =>
        AuditSaveAsync(actor, action, before ?? "", after ?? assetPath, screenId: null);

    private void RememberWrite(string path, string hash)
    {
        var now = Environment.TickCount64;
        foreach (var expired in _selfWrites.Where(pair => pair.Value.Expires <= now).Select(pair => pair.Key).ToArray())
            _selfWrites.Remove(expired);
        _selfWrites[path] = (hash, now + 1000);
    }

    private async Task<bool> WriteWithBackupAsync(FileStream target, string path, byte[] original, byte[] bytes, Func<ValueTask> audit)
    {
        var backupPath = path + "." + Guid.NewGuid().ToString("N") + ".bak";
        var cleanUp = false;
        var originalIntact = true;
        try
        {
            await using var backup = new FileStream(backupPath, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 4096, FileOptions.Asynchronous);
            cleanUp = true;
            await backup.WriteAsync(original);
            backup.Flush(flushToDisk: true);

            try
            {
                target.Position = 0;
                await target.WriteAsync(bytes);
                originalIntact = false;
                target.SetLength(bytes.Length);
                target.Flush(flushToDisk: true);
                await audit();
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or AuditWriteException)
            {
                // Windows rejects an overlapping unbuffered write before modifying the file.
                if (originalIntact && error is IOException ioError && IsWindowsFileLock(ioError)) throw;

                originalIntact = false;
                try
                {
                    backup.Position = 0;
                    target.Position = 0;
                    await backup.CopyToAsync(target);
                    target.SetLength(original.Length);
                    target.Flush(flushToDisk: true);
                    originalIntact = true;
                }
                catch (Exception rollbackError) when (rollbackError is IOException or UnauthorizedAccessException)
                {
                    cleanUp = false;
                    _logger.LogError(rollbackError, "Unable to restore project file {ProjectPath}. Backup retained at {BackupPath}.",
                        path, backupPath);
                    throw new IOException("The project file could not be restored from its backup.",
                        new AggregateException(error, rollbackError));
                }
                throw;
            }
        }
        catch (IOException error) when (originalIntact && IsWindowsFileLock(error))
        {
            return false;
        }
        finally
        {
            if (cleanUp)
            {
                try { File.Delete(backupPath); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    _logger.LogWarning(error, "Unable to remove project backup {BackupPath}.", backupPath);
                }
            }
        }
        return true;
    }

    // Reconfiguring an unchanged simulator republishes derived samples and can
    // send a spurious tag_delta before the screen-list reload notification.
    private static bool SimulationValuesChanged(ProjectDefinition before, ProjectDefinition after)
    {
        var previous = before.SimulationValues;
        var current = after.SimulationValues;
        if ((previous?.Count ?? 0) != (current?.Count ?? 0)) return true;
        if (previous is null || current is null) return false;
        return previous.Any(pair => !current.TryGetValue(pair.Key, out var value) ||
            !JsonElement.DeepEquals(pair.Value, value));
    }

    public Task ReloadAsync() => ReloadLocked(async () =>
    {
        var loaded = ProjectLoader.Load(Directory, ManifestsPath, localAmsNetId: _adsTargets.LocalAmsNetId);
        _diagnostics = loaded.Report;
        var next = loaded.Snapshot;
        var blocking = loaded.Report.Diagnostics.Where(diagnostic => diagnostic.Severity == "error" &&
            (next is null || !IsPendingManifestDiagnostic(next, diagnostic))).ToArray();
        if (next is null || blocking.Length > 0)
        {
            _reloadFailed = true;
            var first = blocking[0];
            Notice?.Invoke(new("project_reload_error", new { first.File, first.Message, diagnostics = blocking }));
            return;
        }

        var old = _project;
        var recovered = _reloadFailed;
        _reloadFailed = false;
        var tagsChanged = old.Tags.Etag != next.Tags.Etag;
        var definitionChanged = old.Project.Etag != next.Project.Etag;
        var projectChanged = definitionChanged || old.Widgets.Etag != next.Widgets.Etag;
        TrackUnversionedBindings(next);
        _project = next;
        var modeChanged = old.Project.Data.DataSourceMode != next.Project.Data.DataSourceMode;
        if (tagsChanged || modeChanged || definitionChanged && !UsesSimulator)
            await ReconfigureSourcesAsync(modeChanged ? null : old.Tags.Data);
        else if (definitionChanged && UsesSimulator && SimulationValuesChanged(old.Project.Data, next.Project.Data))
            _simulator.Configure(next.Tags.Data, true, old.Tags.Data, next.Project.Data.SimulationValues);
        _simulator.ConfigureDrives(_project);
        if (UsesSimulator) await EvaluateAfterChangeAsync();
        if (projectChanged || recovered)
            Notice?.Invoke(new("project_reloaded", new { scope = "project", etag = next.Project.Etag }));
        if (tagsChanged)
            Notice?.Invoke(new("project_reloaded", new { scope = "tags", etag = next.Tags.Etag }));
        else if (ProjectPaths.Resolve(Directory, next.Tags.File) is { } tagsPath &&
            _selfWrites.TryGetValue(tagsPath, out var ownTags) && ownTags.Hash == next.Tags.Etag)
            _selfWrites.Remove(tagsPath);
        foreach (var (id, file) in next.Screens)
        {
            old.Screens.TryGetValue(id, out var previous);
            var path = Path.GetFullPath(Path.Combine(Directory, file.File));
            if (_selfWrites.TryGetValue(path, out var own) && own.Expires > Environment.TickCount64 &&
                own.Hash == file.Etag && previous?.Etag == own.Hash)
                _selfWrites.Remove(path);
            else if (previous?.Etag != file.Etag)
                PublishScreen(id, file);
        }
    });

    // Dropping a monitor or local condition without a new revision must not enable direct writes.
    // Another screen with a separately verified entry still evaluates its own conditions.
    private bool Unversioned(string? screen, string? tag) => screen is not null
        ? _unversionedScreens.Contains(screen)
        : tag is not null && _unversionedScreens.Any(id => _controlVersions[id].Commands.Contains(tag));

    private void TrackUnversionedBindings(ProjectSnapshot next)
    {
        foreach (var (id, screen) in next.Screens)
            if (_project.Screens.GetValueOrDefault(id)?.Etag != screen.Etag) TrackControlVersion(screen.Data);
    }

    private void TrackControlVersion(ScreenDefinition screen)
    {
        var nodes = screen.Nodes.OrderBy(node => node.Id, StringComparer.Ordinal);
        var drives = nodes.Where(node => node.WidgetId == "vfd-converter" &&
            node.Props.GetValueOrDefault("simulateDrive").ValueKind == JsonValueKind.True).Select(n => n.Id).ToArray();
        var bindings = nodes.Where(n => n.TagBindings.Count != 0).Select(node => new
        {
            node.Id, node.WidgetId, node.EquipmentId, node.OperationMode,
            Tags = node.TagBindings.OrderBy(pair => pair.Key, StringComparer.Ordinal)
        });
        var fingerprint = ProjectLoader.Hash(JsonSerializer.SerializeToUtf8Bytes(new { drives, bindings }));
        var requireRevision = drives.Length > 0 || screen.Nodes.Any(CommandConditions.RequiresEntry);
        var commands = screen.Nodes.SelectMany(n => n.TagBindings)
            .Where(pair => pair.Key is "cmd" or "cmdClose" or "cmdOpen").Select(pair => pair.Value)
            .ToHashSet(StringComparer.Ordinal);
        if (_controlVersions.TryGetValue(screen.Id, out var prior) && screen.Revision <= prior.Revision &&
            (_gateway.LiveControlEnabled || prior.RequireRevision || requireRevision || _unversionedScreens.Contains(screen.Id)))
        {
            if (screen.Revision < prior.Revision || prior.Fingerprint != fingerprint)
            {
                _unversionedScreens.Add(screen.Id);
                prior.Commands.UnionWith(commands);
            }
            return;
        }
        _controlVersions[screen.Id] = new(screen.Revision, fingerprint, requireRevision, commands);
        _unversionedScreens.Remove(screen.Id);
    }

    private void PublishScreen(string id, ProjectFile<ScreenDefinition> file) =>
        Notice?.Invoke(new("project_reloaded", new { scope = "screen", screenId = id, file.Data.Revision, etag = file.Etag }));

    private async Task<T> Locked<T>(Func<Task<T>> action, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try { return await action(); }
        finally { _gate.Release(); }
    }

    private Task ReloadLocked(Func<Task> action, CancellationToken ct = default) =>
        Locked(async () => { await action(); return true; }, ct);

    private static bool IsPendingManifestDiagnostic(ProjectSnapshot project, Diagnostic diagnostic) =>
        project.Widgets.Data.Widgets.Count == 0 && diagnostic.Code == "HMI004";

    internal static IResult InvalidScreen(IReadOnlyList<Diagnostic> diagnostics) => Results.BadRequest(new
    {
        code = "INVALID_SCREEN", message = "The screen failed validation.", diagnostics
    });

    private static IResult InvalidTags(IReadOnlyList<Diagnostic> diagnostics) => Results.BadRequest(new
    {
        code = "INVALID_TAGS", message = "The tag catalog failed validation.", diagnostics
    });

    private static IResult TagsConflict(string? currentEtag) => Results.Conflict(new
    {
        code = "REVISION_CONFLICT", message = "The tag catalog changed or is locked. Reload it and retry.", currentEtag
    });

    private static bool IsWindowsFileLock(IOException error) =>
        OperatingSystem.IsWindows() && (error.HResult & 0xffff) is 32 or 33;

    private static IResult FileLocked(DiskScreen? disk = null) =>
        Conflict(disk ?? new(null), "The screen file is locked by another process. Please retry later.");

    private static IResult Conflict(DiskScreen disk, string? message = null) => Results.Conflict(new
    {
        code = "REVISION_CONFLICT",
        message = message ?? "The screen on disk changed. Reload it or explicitly force the save.",
        currentRevision = disk.Revision, currentEtag = disk.Etag,
        diskNodeCount = disk.NodeCount, diskEdgeCount = disk.EdgeCount
    });

    private static string NormalizeEtag(string tag)
    {
        tag = tag.Trim();
        if (tag.StartsWith("W/", StringComparison.OrdinalIgnoreCase)) tag = tag[2..].Trim();
        return tag.Length >= 2 && tag[0] == '"' && tag[^1] == '"' ? tag[1..^1] : tag;
    }

    private sealed record DiskScreen(string? Etag, long? Revision = null, int? NodeCount = null, int? EdgeCount = null);

    private static DiskScreen InspectDisk(byte[] bytes)
    {
        var hash = ProjectLoader.Hash(bytes);

        try
        {
            var body = bytes.AsMemory();
            if (body.Span.StartsWith("\uFEFF"u8)) body = body[3..];
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return new(hash);
            var revision = root.TryGetProperty("revision", out var field) &&
                HmiJson.TryGetInteger(field, out var number) && number >= 0
                ? (long?)number : null;
            return new(hash, revision, Count("nodes"), Count("edges"));

            int? Count(string name) =>
                root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Array ? value.GetArrayLength() : null;
        }
        catch (JsonException) { return new(hash); }
    }
}

internal sealed record SessionSnapshot(ProjectSnapshot Project, DiagnosticsReport Diagnostics,
    IReadOnlyDictionary<string, TagRuntimeValue>? Values);
internal sealed record DeviceStatusIssue(string Code, string Message, string? TagId = null);
internal sealed record DeviceStatusEntry(string DeviceId, string State, string Message,
    IReadOnlyList<DeviceStatusIssue> Issues, long? LastSuccessMs = null, long? LastAttemptMs = null, int FailureCount = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AdsState = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] uint? SymbolVersion = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? ActiveHandleCount = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? BatchCount = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? LastCycleMs = null)
{
    [JsonIgnore] public string Protocol { get; init; } = "";
}
internal sealed record DeviceHealthEntry(string DeviceId, string Protocol, string State,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] long? LastSuccessMs);
internal sealed record DeviceStatusSnapshot(string Mode, string TagsEtag, IReadOnlyList<DeviceStatusEntry> Devices);
internal sealed record SimulatorRequest(string? TagId = null, JsonElement Value = default, string? Quality = null);
internal sealed record DriftRequest(bool? Enabled);
internal sealed record SaveActor(AuthPrincipal Principal, string Ip, bool AiApply);
internal sealed record RealtimeNotice(string Type, object Payload);

internal sealed class TagCatalogResponse(ProjectFile<TagCatalog> tags) : IResult
{
    public Task ExecuteAsync(HttpContext context)
    {
        context.Response.Headers.ETag = $"\"{tags.Etag}\"";
        return Results.Bytes(tags.Bytes, "application/json; charset=utf-8").ExecuteAsync(context);
    }
}

internal sealed class ScreenResponse(ProjectFile<ScreenDefinition> screen) : IResult
{
    public Task ExecuteAsync(HttpContext context)
    {
        context.Response.Headers.ETag = $"\"{screen.Etag}\"";
        context.Response.Headers["X-Screen-Revision"] = screen.Data.Revision.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Results.Bytes(screen.ContentBytes, "application/json; charset=utf-8").ExecuteAsync(context);
    }
}
