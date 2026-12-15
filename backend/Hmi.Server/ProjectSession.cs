using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Runtime.Modbus;
using Hmi.Storage;

namespace Hmi.Server;

internal sealed class ProjectSession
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
    private readonly Channel<ModbusPollingPlan> _modbusChanges = Channel.CreateBounded<ModbusPollingPlan>(new BoundedChannelOptions(1)
    {
        FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true, SingleWriter = true
    });
    private readonly Dictionary<string, (string Hash, long Expires)> _selfWrites = new(ProjectPaths.Comparer);
    private ProjectSnapshot _project;
    private DiagnosticsReport _diagnostics;
    private ModbusPollingPlan _modbus;
    private CancellationTokenSource? _activePolling;
    private bool _reloadFailed;

    public ProjectSession(string directory, string manifestsPath, string mode, ProjectLoad load,
        IAuditSink audit, IHistorianStore historian, IAlarmStore alarms,
        ILogger<ProjectSession> logger, ModbusTcpTargets modbusTargets)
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
        _simulator.Configure(_project.Tags.Data, UsesSimulator);
        _gateway = new(_values, _simulator, audit);
        _audit = audit;
        _historian = new(historian);
        _alarms = new(alarms);
        _modbusTargets = modbusTargets;
        _modbus = new(_project, _modbusTargets);
        _modbusChanges.Writer.TryWrite(_modbus);
        _alarms.Changed += (change, alarm) => Notice?.Invoke(new("alarm_event", new { @event = change, alarm }));
    }

    public string Directory { get; }
    public string ManifestsPath { get; }
    public string Mode { get; }
    private bool UsesSimulator => _project.Project.Data.DataSourceMode == "simulator";

    public event Action<RealtimeNotice>? Notice;

    public Task<SessionSnapshot> CaptureAsync(bool includeValues = false) => Locked(() =>
        Task.FromResult(new SessionSnapshot(_project, _diagnostics, includeValues ? _values.Snapshot() : null)));

    public ChannelReader<ModbusPollingPlan> ModbusChanges => _modbusChanges.Reader;

    public Task<ModbusStatusSnapshot> DeviceStatusAsync(CancellationToken ct) =>
        Locked(() => Task.FromResult(_modbus.Snapshot()), ct);

    public Task<CancellationTokenSource?> StartPollingAsync(ModbusPollingPlan plan, CancellationToken ct) =>
        Locked(() => Task.FromResult(ReferenceEquals(_modbus, plan)
            ? _activePolling = CancellationTokenSource.CreateLinkedTokenSource(ct) : null), ct);

    public Task DetachPollingAsync(CancellationTokenSource polling) => ReloadLocked(() =>
    {
        if (ReferenceEquals(_activePolling, polling)) _activePolling = null;
        return Task.CompletedTask;
    });

    public Task<bool> ApplyModbusAsync(ModbusPollingPlan plan, ModbusPollingDevice device, ModbusPollEvent update,
        CancellationToken ct) => Locked(async () =>
    {
        ct.ThrowIfCancellationRequested();
        if (!ReferenceEquals(_modbus, plan)) return false;
        var changes = plan.Apply(device, update).Where(value => value.Quality == "good" ||
            _values.Get(value.Id)?.Quality != "bad").ToArray();
        if (changes.Length == 0) return true;

        // History uses reference identity to avoid recording the same sample again on the next timer tick.
        var values = _values.Apply(changes).ToDictionary(value => value.Id, StringComparer.Ordinal);
        var tags = values.Keys.Select(id => plan.Tags[id]).ToArray();
        await RecordLiveHistoryAsync(tags, values, fullCatalog: false, ct);
        try { await _alarms.EvaluateChangesAsync(tags, values, ct); }
        catch (Exception error) when (!ct.IsCancellationRequested)
        {
            _logger.LogError(error, "Immediate live alarm evaluation failed. The background evaluator will retry.");
        }
        return true;
    }, ct);

    public Task<WriteResult> WriteAsync(WriteCommand request, string? ip, string? invalidBody, AuthPrincipal? principal) =>
        Locked(async () =>
        {
            var result = await _gateway.WriteAsync(_project, request, ip, invalidBody, principal);
            if (result.Ok) await EvaluateAfterChangeAsync();
            return result;
        });

    public Task<IResult> SetAsync(SimulatorRequest request) => Locked<IResult>(async () =>
    {
        IResult result;
        var tag = _project.Tags.Data.Tags.FirstOrDefault(tag => tag.Id == request.TagId);
        if (Mode != "dev" || !UsesSimulator)
            result = Results.StatusCode(403);
        else if (tag is null ||
            request.Value.ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null) &&
            !HmiJson.IsCompatible(tag.DataType, request.Value) ||
            request.Quality is not null && !HmiJson.IsQuality(request.Quality))
            result = Results.BadRequest(new { code = "INVALID_SIMULATOR_VALUE", message = "Check the tag, value and quality." });
        else
        {
            var value = _simulator.Set(tag, request.Value, request.Quality);
            await EvaluateAfterChangeAsync();
            result = Results.Ok(new { value });
        }
        return result;
    });

    public Task<IResult> GetDriftAsync() => Locked<IResult>(() =>
        Task.FromResult(Mode != "dev" || !UsesSimulator
            ? Results.StatusCode(403)
            : Results.Ok(new { enabled = _simulator.DriftEnabled })));

    public Task<IResult> SetDriftAsync(bool enabled) => Locked<IResult>(() =>
    {
        if (Mode != "dev" || !UsesSimulator) return Task.FromResult(Results.StatusCode(403));
        _simulator.DriftEnabled = enabled;
        return Task.FromResult(Results.Ok(new { enabled }));
    });

    public Task EvaluateAlarmsAsync(CancellationToken ct) =>
        ReloadLocked(() => _alarms.EvaluateAsync(_project.Tags.Data, _values.Snapshot(), ct), ct);

    public Task SampleHistoryAsync(CancellationToken ct) => ReloadLocked(async () =>
    {
        if (Mode == "dev" && UsesSimulator && _simulator.StepDrift(_project.Tags.Data)) await EvaluateAfterChangeAsync();
        if (UsesSimulator) await _historian.SampleAsync(_project.Tags.Data, _values.Snapshot(), ct);
        else await _historian.SampleLiveAsync(_project.Tags.Data.Tags, _values.Snapshot(), fullCatalog: true, ct);
    }, ct);

    public Task PruneHistoryAsync(CancellationToken ct) =>
        ReloadLocked(() => _historian.PruneNowAsync(_project.Tags.Data, ct), ct);

    public Task<AlarmEvent?> AckAsync(long id, AuthPrincipal principal, string ip, CancellationToken ct) =>
        Locked(() => _alarms.AckAsync(id, principal, ip, ct), ct);

    public Task<IReadOnlyList<AlarmEvent>> AckAllAsync(AuthPrincipal principal, string ip, CancellationToken ct) =>
        Locked(() => _alarms.AckAllAsync(principal, ip, ct), ct);

    public Task<(SessionSnapshot Session, IReadOnlyList<AlarmEvent> Alarms)> SubscribeAsync(
        Action<RealtimeNotice> listener, CancellationToken ct) => Locked(async () =>
    {
        var alarms = await _alarms.SnapshotAsync(ct);
        Notice += listener;
        return (new SessionSnapshot(_project, _diagnostics, _values.Snapshot()), alarms);
    }, ct);

    private async Task EvaluateAfterChangeAsync()
    {
        try { await _alarms.EvaluateAsync(_project.Tags.Data, _values.Snapshot()); }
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

    private async Task ReconfigureSourcesAsync(TagCatalog? previousTags)
    {
        var previousPlan = _modbus;
        _modbus = new(_project, _modbusTargets, previousPlan);
        _activePolling?.Cancel();
        _modbusChanges.Writer.TryWrite(_modbus);
        if (previousPlan.Mode != _modbus.Mode)
            _values.Apply([], previousPlan.Tags.Keys.ToArray());
        if (!UsesSimulator && previousTags is not null)
            previousTags = previousTags with { Tags = _modbus.ContinuingTags(previousPlan).ToArray() };
        _simulator.Configure(_project.Tags.Data, UsesSimulator, previousTags);
        if (!UsesSimulator)
        {
            var values = _values.Snapshot();
            await RecordLiveHistoryAsync(_project.Tags.Data.Tags, values, fullCatalog: true, CancellationToken.None);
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

            var diagnostics = ProjectValidator.ValidateScreen(_project, request);
            if (diagnostics.Any(diagnostic => diagnostic.Severity == "error" &&
                !IsPendingManifestDiagnostic(_project, diagnostic)))
                return InvalidScreen(diagnostics);

            var revision = disk.Revision ?? current.Data.Revision;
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
        var fresh = ProjectLoader.Load(Directory, ManifestsPath, lockedTags);
        return fresh.Snapshot is { } disk
            ? ProjectValidator.ValidateTagCandidate(disk, candidate, draft, includeAddressAdvice, ct)
            : fresh.Report;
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

    public Task ReloadAsync() => ReloadLocked(async () =>
    {
        var loaded = ProjectLoader.Load(Directory, ManifestsPath);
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
        _project = next;
        var modeChanged = old.Project.Data.DataSourceMode != next.Project.Data.DataSourceMode;
        if (tagsChanged || modeChanged || definitionChanged && !UsesSimulator)
            await ReconfigureSourcesAsync(modeChanged || definitionChanged && !UsesSimulator ? null : old.Tags.Data);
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
        return Results.Bytes(screen.Bytes, "application/json; charset=utf-8").ExecuteAsync(context);
    }
}
