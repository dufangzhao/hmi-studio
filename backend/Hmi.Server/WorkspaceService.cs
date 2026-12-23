using System.Globalization;
using Hmi.Core;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Modbus;
using Hmi.Storage;
using Hmi.Storage.Sqlite;

namespace Hmi.Server;

// Every handler in a request, including the lifetime of a WebSocket, sees exactly one
// project. The site session is never switched globally when a browser changes tabs.
internal sealed class ProjectRequest(ProjectSession root, IHistorianStore history, IAlarmStore alarms, IAuditReader audit)
{
    private WorkspaceRuntime? _workspace;

    public ProjectSession Session => _workspace?.Session ?? root;
    public IHistorianStore History => _workspace?.History ?? history;
    public IAlarmStore Alarms => _workspace?.Alarms ?? alarms;
    public IAuditReader Audit => _workspace?.Audit ?? audit;
    public bool Personal => _workspace is not null;
    public void Use(WorkspaceRuntime workspace) => _workspace = workspace;
}

internal sealed class WorkspaceRuntime : IDisposable
{
    private readonly SqliteDatabase _database;
    public ProjectSession Session { get; }
    public SqliteHistorianStore History { get; }
    public SqliteAlarmStore Alarms { get; }
    public SqliteAuditStore Audit { get; }
    public SemaphoreSlim Changes { get; } = new(1, 1);
    public int Users { get; set; }
    public long LastUse { get; set; } = Environment.TickCount64;

    public WorkspaceRuntime(string directory, string databasePath, string id, bool published, string manifests, ILogger<ProjectSession> log)
    {
        var load = ProjectLoader.Load(directory, manifests);
        if (load.Snapshot is not { } snapshot || published && !load.Report.Valid)
            throw new ProjectFileException(load.Report.Diagnostics);
        if (snapshot.Project.Data.Id != id || snapshot.Project.Data.DataSourceMode != "simulator" ||
            !WorkspaceArchive.Simulated(snapshot.Tags.Data))
            throw new InvalidDataException("个人工程只支持模拟数据。");

        _database = new(directory, databasePath);
        try
        {
            Audit = new(_database);
            Alarms = new(_database);
            History = new(_database);
            Session = new(directory, manifests, published ? "production" : "dev", load,
                Audit, History, Alarms, log, new ModbusTcpTargets(null), new AdsTargets(null), _database)
                { IsWorkspace = true };
        }
        catch
        {
            _database.Dispose();
            throw;
        }
    }

    public void Dispose()
    {
        Changes.Dispose();
        _database.Dispose();
    }
}

internal sealed partial class WorkspaceService : BackgroundService
{
    private readonly ProjectSession _root;
    private readonly ILogger<WorkspaceService> _logger;
    private readonly ILogger<ProjectSession> _sessionLog;
    private readonly string _storage;
    private readonly bool _configured;
    private readonly Dictionary<string, WorkspaceRuntime> _open = new(ProjectPaths.Comparer);
    private readonly Lock _gate = new();
    private readonly SemaphoreSlim _catalog = new(1, 1);

    public WorkspaceService(ProjectSession root, SqliteDatabase database, IConfiguration config,
        IWebHostEnvironment environment, ILogger<WorkspaceService> logger, ILogger<ProjectSession> sessionLog)
    {
        _root = root;
        _logger = logger;
        _sessionLog = sessionLog;
        var configured = config["HMI_WORKSPACE_ROOT"];
        _configured = root.Mode == "dev" || !string.IsNullOrWhiteSpace(configured);
        _storage = string.IsNullOrWhiteSpace(configured)
            ? Path.Combine(Path.GetDirectoryName(database.Path)!, "workspaces")
            : Path.GetFullPath(configured);
        if (_configured && (Inside(Path.Combine(root.Directory, "assets"), _storage) ||
            Inside(environment.WebRootPath ?? Path.Combine(environment.ContentRootPath, "wwwroot"), _storage)))
            throw new InvalidOperationException("个人工程目录不能位于公开网页或素材目录内。");
    }

    private static bool Inside(string parent, string candidate)
    {
        var relative = Path.GetRelativePath(parent, candidate);
        return !Path.IsPathRooted(relative) && relative != ".." &&
            !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    public bool Enabled => _configured && _root.IsSimulation;
    internal static bool ValidId(string? value) => value is { Length: 32 } && value.All(char.IsAsciiHexDigitLower);

    private string Resolve(AuthPrincipal user, string relative)
    {
        var owner = user.Id.ToString(CultureInfo.InvariantCulture);
        return ProjectPaths.Resolve(_storage, owner + "/" + relative) ??
            throw new InvalidDataException("工程目录不可用。");
    }

    private string PathFor(AuthPrincipal user, string id, string? version)
    {
        if (!ValidId(id) || version is not null && !ValidId(version))
            throw new InvalidDataException("工程或版本编号无效。");
        var path = Resolve(user, version is null ? $"{id}/draft" : $"{id}/versions/{version}");
        if (!Directory.Exists(path)) throw new DirectoryNotFoundException();
        return path;
    }

    // SQLite on Windows has a tighter filename limit than .NET. Keep runtime
    // databases outside both the published configuration and the export tree.
    private string DatabasePath(AuthPrincipal user, string id, string? version) =>
        Resolve(user, $"data/{version ?? id}.db");

    private WorkspaceRuntime Acquire(AuthPrincipal user, string id, string? version)
    {
        var path = PathFor(user, id, version);
        lock (_gate)
        {
            if (!_open.TryGetValue(path, out var runtime))
            {
                runtime = new(path, DatabasePath(user, id, version), id, version is not null, _root.ManifestsPath, _sessionLog);
                _open.Add(path, runtime);
            }
            runtime.Users++;
            return runtime;
        }
    }

    private void Release(WorkspaceRuntime runtime)
    {
        lock (_gate)
        {
            runtime.Users--;
            runtime.LastUse = Environment.TickCount64;
        }
    }

    // Only explicitly project-aware handlers may run in an owner-scoped request.
    // In particular, no site configuration, AI, or hardware discovery endpoint is routed here.
    private static bool ScopedRoute(HttpContext context) =>
        (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText is
            "/ws" or "/api/project" or "/api/widgets" or "/api/devices/status" or "/api/devices/health" or "/api/diagnostics" or
            "/api/screens" or "/api/screens/{id}" or "/api/screens/{id}/duplicate" or
            "/api/tags" or "/api/tags/{id}/refs" or "/api/tags/refs" or "/api/tags/validate" or
            "/api/tags/import/parse" or "/api/tags/export/plcopen" or "/api/tags/import/twincat-symbols" or
            "/api/assets" or "/api/assets/upload" or "/api/assets/{**path}" or
            "/api/history" or "/api/history/{**tagId}" or "/api/trend-analysis" or "/api/audit" or "/api/alarms" or
            "/api/alarms/{id:long}/ack" or "/api/alarms/ack-all" or "/api/alarms/ack-selected" or
            "/api/simulator/set" or "/api/simulator/drift" or "/api/commands/write";

    internal async Task DispatchAsync(HttpContext context, RequestDelegate next, AuthPrincipal user)
    {
        var req = context.Request;
        var id = req.Query["workspace"].ToString();
        var version = req.Query.ContainsKey("version") ? req.Query["version"].ToString() : null;
        if (!Enabled || !HmiRoles.Allows(user.Role, HmiRoles.Engineer) || !ScopedRoute(context) ||
            version is not null && !HttpMethods.IsGet(req.Method))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        WorkspaceRuntime runtime;
        try { runtime = Acquire(user, id, version); }
        catch (Exception error) when (error is InvalidDataException or IOException or ProjectFileException or
            UnauthorizedAccessException or Microsoft.Data.Sqlite.SqliteException)
        {
            await Results.NotFound(new { code = "WORKSPACE_NOT_FOUND", message = "工程或版本不可用。" }).ExecuteAsync(context);
            return;
        }
        try
        {
            context.RequestServices.GetRequiredService<ProjectRequest>().Use(runtime);
            context.Response.Headers.CacheControl = "private, no-store";
            if (HttpMethods.IsGet(req.Method)) await next(context);
            else
            {
                await runtime.Changes.WaitAsync(context.RequestAborted);
                try { await next(context); }
                finally { runtime.Changes.Release(); }
            }
        }
        finally { Release(runtime); }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_configured) return;
        try { await SampleOpenProjectsAsync(stoppingToken); }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }

    private async Task SampleOpenProjectsAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        var nextPrune = Environment.TickCount64 + 600_000;
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            var prune = Environment.TickCount64 >= nextPrune;
            if (prune) nextPrune = Environment.TickCount64 + 600_000;
            WorkspaceRuntime[] active;
            lock (_gate)
            {
                foreach (var (path, runtime) in _open.ToArray())
                {
                    if (runtime.Users != 0 || Environment.TickCount64 - runtime.LastUse < 900_000) continue;
                    _open.Remove(path);
                    runtime.Dispose();
                }
                active = _open.Values.ToArray();
            }
            foreach (var runtime in active)
            {
                try
                {
                    await runtime.Session.EvaluateAlarmsAsync(stoppingToken);
                    await runtime.Session.SampleHistoryAsync(stoppingToken);
                    if (prune) await runtime.Session.PruneHistoryAsync(stoppingToken);
                }
                catch (Exception error) when (!stoppingToken.IsCancellationRequested)
                {
                    _logger.LogError(error, "Unable to sample a simulation workspace.");
                }
            }
        }
    }

    public override void Dispose()
    {
        base.Dispose();
        lock (_gate)
        {
            foreach (var runtime in _open.Values) runtime.Dispose();
            _open.Clear();
        }
    }
}
