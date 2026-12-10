using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;

namespace Hmi.Server;

internal sealed class ProjectSession
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly InMemoryTagStore _values = new();
    private readonly SimulatorDriver _simulator;
    private readonly CommandGateway _gateway;
    private readonly ILogger<ProjectSession> _logger;
    private readonly Dictionary<string, (string Hash, long Expires)> _selfWrites = new(ProjectPaths.Comparer);
    private ProjectSnapshot _project;
    private DiagnosticsReport _diagnostics;
    private bool _reloadFailed;

    public ProjectSession(string directory, string manifestsPath, string mode, IAuditSink audit,
        ILogger<ProjectSession> logger)
    {
        Directory = directory;
        ManifestsPath = manifestsPath;
        Mode = mode;
        _logger = logger;
        var load = ProjectLoader.Load(directory, manifestsPath);
        if (load.Snapshot is null || mode == "production" && !load.Report.Valid)
            throw new ProjectFileException(load.Report.Diagnostics);
        _project = load.Snapshot;
        _diagnostics = load.Report;
        if (!_diagnostics.Valid)
            _logger.LogWarning("Opening project {ProjectDirectory} in development mode with {ErrorCount} validation errors. See /api/diagnostics.",
                directory, _diagnostics.ErrorCount);
        _simulator = new(_values);
        _simulator.Configure(_project.Tags.Data, UsesSimulator);
        _gateway = new(_values, _simulator, audit);
    }

    public string Directory { get; }
    public string ManifestsPath { get; }
    public string Mode { get; }
    private bool UsesSimulator => _project.Project.Data.DataSourceMode == "simulator";

    public event Action<RealtimeNotice>? Notice;

    public Task<SessionSnapshot> CaptureAsync(bool includeValues = false) => Locked(() =>
        Task.FromResult(new SessionSnapshot(_project, _diagnostics, includeValues ? _values.Snapshot() : null)));

    public Task<WriteResult> WriteAsync(WriteCommand request, string? ip, string? invalidBody) =>
        Locked(() => _gateway.WriteAsync(_project, request, ip, invalidBody));

    public Task<IResult> SetAsync(SimulatorRequest request) => Locked(() =>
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
            result = Results.Ok(new { value = _simulator.Set(tag, request.Value, request.Quality) });
        return Task.FromResult(result);
    });

    public async Task<IResult> SaveAsync(string id, byte[] body, string ifMatch, bool force) => await Locked(async () =>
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
            if (!await WriteWithBackupAsync(target, path, original, bytes)) return FileLocked(disk);
        }

        var now = Environment.TickCount64;
        foreach (var expired in _selfWrites.Where(pair => pair.Value.Expires <= now).Select(pair => pair.Key).ToArray())
            _selfWrites.Remove(expired);
        _selfWrites[path] = (updated.Etag, now + 1000);
        var screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(_project.Screens, StringComparer.Ordinal)
        {
            [id] = updated
        };
        _project = _project with { Screens = screens };
        _diagnostics = ProjectValidator.Validate(_project);
        PublishScreen(id, updated);
        return new ScreenResponse(updated);
    });

    private async Task<bool> WriteWithBackupAsync(FileStream target, string path, byte[] original, byte[] bytes)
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
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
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
                    _logger.LogError(rollbackError, "Unable to restore screen {ScreenPath}. Backup retained at {BackupPath}.",
                        path, backupPath);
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
                    _logger.LogWarning(error, "Unable to remove screen backup {BackupPath}.", backupPath);
                }
            }
        }
        return true;
    }

    public Task ReloadAsync() => ReloadLocked(() =>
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
            return Task.CompletedTask;
        }

        var old = _project;
        var recovered = _reloadFailed;
        _reloadFailed = false;
        var tagsChanged = old.Tags.Etag != next.Tags.Etag;
        var projectChanged = old.Project.Etag != next.Project.Etag || old.Widgets.Etag != next.Widgets.Etag;
        _project = next;
        var modeChanged = old.Project.Data.DataSourceMode != next.Project.Data.DataSourceMode;
        if (tagsChanged || modeChanged)
            _simulator.Configure(next.Tags.Data, UsesSimulator, modeChanged ? null : old.Tags.Data);
        if (projectChanged || recovered)
            Notice?.Invoke(new("project_reloaded", new { scope = "project", etag = next.Project.Etag }));
        if (tagsChanged)
            Notice?.Invoke(new("project_reloaded", new { scope = "tags", etag = next.Tags.Etag }));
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
        return Task.CompletedTask;
    });

    private void PublishScreen(string id, ProjectFile<ScreenDefinition> file) =>
        Notice?.Invoke(new("project_reloaded", new { scope = "screen", screenId = id, file.Data.Revision, etag = file.Etag }));

    private async Task<T> Locked<T>(Func<Task<T>> action)
    {
        await _gate.WaitAsync();
        try { return await action(); }
        finally { _gate.Release(); }
    }

    private Task ReloadLocked(Func<Task> action) => Locked(async () => { await action(); return true; });

    private static bool IsPendingManifestDiagnostic(ProjectSnapshot project, Diagnostic diagnostic) =>
        project.Widgets.Data.Widgets.Count == 0 && diagnostic.Code == "HMI004";

    internal static IResult InvalidScreen(IReadOnlyList<Diagnostic> diagnostics) => Results.BadRequest(new
    {
        code = "INVALID_SCREEN", message = "The screen failed validation.", diagnostics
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
internal sealed record RealtimeNotice(string Type, object Payload);

internal sealed class ScreenResponse(ProjectFile<ScreenDefinition> screen) : IResult
{
    public Task ExecuteAsync(HttpContext context)
    {
        context.Response.Headers.ETag = $"\"{screen.Etag}\"";
        context.Response.Headers["X-Screen-Revision"] = screen.Data.Revision.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Results.Bytes(screen.Bytes, "application/json; charset=utf-8").ExecuteAsync(context);
    }
}
