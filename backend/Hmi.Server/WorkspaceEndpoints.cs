using System.Text.Json;
using Hmi.Core;
using Hmi.Storage;
using Hmi.Storage.Sqlite;

namespace Hmi.Server;

internal sealed record WorkspaceScreenInfo(string Id, string Title, string Kind);
internal sealed record CreateWorkspace(string Name, string Template = "blank", string? InitialScreenTitle = null);
internal sealed record CopyWorkspace(string Name, string? Version = null);
internal sealed record WorkspaceVersion(string Id, long CreatedAt);
internal sealed record WorkspaceInfo(string Id, string Name, IReadOnlyList<WorkspaceVersion> Versions,
    string? DefaultScreen = null, IReadOnlyList<WorkspaceScreenInfo>? Screens = null);

internal static class WorkspaceEndpoints
{
    public static void MapWorkspaces(this RouteGroupBuilder api, WorkspaceService service)
    {
        var group = api.MapGroup("/workspaces").RequireRole(HmiRoles.Engineer);
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "private, no-store";
            if (!service.Enabled) return Results.StatusCode(403);
            if (http.Request.Query.ContainsKey("workspace") ||
                http.Request.Query.ContainsKey("version") &&
                !http.Request.Path.Value!.TrimEnd('/').EndsWith("/export", StringComparison.OrdinalIgnoreCase))
                return BadRequest("工程管理接口使用独立的工程编号。");
            try { return await next(context); }
            catch (DirectoryNotFoundException)
            {
                return Results.NotFound(new { code = "WORKSPACE_NOT_FOUND", message = "找不到可访问的工程或版本。" });
            }
            catch (InvalidDataException error) { return BadRequest(error.Message); }
            catch (ProjectFileException error)
            {
                return Results.BadRequest(new { code = "WORKSPACE_INVALID", message = "工程校验失败，请检查画面及点表。",
                    diagnostics = error.Diagnostics.Select(d => new { d.Code, d.Path, d.Severity }) });
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or Microsoft.Data.Sqlite.SqliteException)
            {
                http.RequestServices.GetRequiredService<ILogger<WorkspaceService>>().LogError(error, "Workspace operation failed.");
                return Results.Json(new { code = "WORKSPACE_IO", message = "无法读写工程，请稍后重试。" }, statusCode: 500);
            }
        });
        group.MapGet("", (HttpRequest request) => service.ListAsync(request.HttpContext));
        group.MapPost("", (HttpContext context, CreateWorkspace body) => service.CreateAsync(context, body));
        group.MapPost("/{id}/publish", (HttpContext context, string id) => service.PublishAsync(context, id));
        group.MapPost("/{id}/copy", (HttpContext context, string id, CopyWorkspace body) =>
            service.CopyAsync(context, id, body));
        group.MapGet("/{id}/export", (HttpContext context, string id) => service.ExportAsync(context, id));
        group.MapPost("/import", async (HttpRequest request) =>
        {
            if (!request.HasFormContentType || request.ContentLength > WorkspaceArchive.MaxZipBytes + 65536)
                return BadRequest("请选择不超过 24 MB 的 ZIP 工程备份。");
            var form = await ProjectUpload.ReadAsync(request, WorkspaceArchive.MaxZipBytes);
            if (form.Files.Count != 1 || form.Files.GetFile("file") is not { } file ||
                file.Length is <= 0 or > WorkspaceArchive.MaxZipBytes)
                return BadRequest("请选择一个有效的 ZIP 工程备份。");
            return await service.ImportAsync(request.HttpContext, file, form["name"].ToString());
        });
    }

    private static IResult BadRequest(string message) =>
        Results.BadRequest(new { code = "WORKSPACE_INVALID", message });
}

internal sealed partial class WorkspaceService
{
    private static string Name(string? input)
    {
        var name = input?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 100 || name.Any(char.IsControl))
            throw new InvalidDataException("工程名称须为 1 到 100 个可见字符。");
        return name;
    }

    private static string? InitialScreenTitle(string? input)
    {
        if (input is null) return null;
        if (input.Any(char.IsControl)) throw new InvalidDataException("画面名称须为 1 到 100 个可见字符。");
        var title = input.Trim();
        if (title.Length == 0) return null;
        if (title.Length > 100) throw new InvalidDataException("画面名称须为 1 到 100 个可见字符。");
        return title;
    }

    private static WorkspaceScreenInfo[] ScreenSummaries(ProjectDefinition project) =>
        project.Screens.Select(screen => new WorkspaceScreenInfo(screen.Id, screen.Title,
            string.IsNullOrWhiteSpace(screen.Kind) ? "screen" : screen.Kind)).ToArray();

    private async Task<IResult> WithCatalog(HttpContext context, Func<AuthPrincipal, Task<IResult>> work)
    {
        await _catalog.WaitAsync(context.RequestAborted);
        try { return await work(context.Principal()!); }
        finally { _catalog.Release(); }
    }

    public Task<IResult> ListAsync(HttpContext context) => WithCatalog(context, async user =>
    {
        var owner = ProjectPaths.Resolve(_storage, user.Id.ToString(System.Globalization.CultureInfo.InvariantCulture));
        var results = new List<WorkspaceInfo>();
        if (owner is not null && Directory.Exists(owner))
        {
            foreach (var entry in Directory.EnumerateDirectories(owner))
            {
                var id = Path.GetFileName(entry);
                if (!ValidId(id)) continue;
                var file = Resolve(user, $"{id}/draft/project.json");
                if (!File.Exists(file)) continue;
                var project = ProjectLoader.Parse<ProjectDefinition>(
                    await File.ReadAllBytesAsync(file, context.RequestAborted), "project.json");
                var versions = Resolve(user, $"{id}/versions");
                var list = new List<WorkspaceVersion>();
                if (Directory.Exists(versions))
                {
                    foreach (var path in Directory.EnumerateDirectories(versions))
                    {
                        var version = Path.GetFileName(path);
                        if (!ValidId(version)) continue;
                        var release = Resolve(user, $"{id}/versions/{version}/project.json");
                        if (File.Exists(release)) list.Add(Version(version, release));
                    }
                }
                results.Add(new(id, project.Data.Name, list.OrderByDescending(v => v.CreatedAt).ToArray(),
                    project.Data.DefaultScreen, ScreenSummaries(project.Data)));
            }
        }
        return Results.Ok(new { projects = results.OrderBy(p => p.Name).ThenBy(p => p.Id) });
    });

    public Task<IResult> CreateAsync(HttpContext context, CreateWorkspace input) => WithCatalog(context, async user =>
    {
        var name = Name(input.Name);
        var initialScreenTitle = InitialScreenTitle(input.InitialScreenTitle);
        var package = input.Template switch
        {
            "blank" => WorkspaceArchive.Blank(initialScreenTitle),
            "current" => WorkspaceArchive.Capture((await _root.CaptureAsync()).Project),
            _ => throw new InvalidDataException("请选择空白工程或当前仿真样例。")
        };
        return await StoreAsync(context, user, package, name, "workspace.create");
    });

    public Task<IResult> ImportAsync(HttpContext context, IFormFile zip, string name) => WithCatalog(context, async user =>
    {
        await using var stream = zip.OpenReadStream();
        var package = WorkspaceArchive.Import(stream);
        return await StoreAsync(context, user, package, string.IsNullOrWhiteSpace(name) ? null : Name(name), "workspace.import");
    });

    public Task<IResult> PublishAsync(HttpContext context, string id) => WithCatalog(context, async user =>
    {
        var package = await SnapshotAsync(user, id, null, context.RequestAborted);
        return await StoreAsync(context, user, package, null, "workspace.publish", id);
    });

    public Task<IResult> CopyAsync(HttpContext context, string id, CopyWorkspace input) => WithCatalog(context, async user =>
    {
        var package = await SnapshotAsync(user, id, input.Version, context.RequestAborted);
        return await StoreAsync(context, user, package, Name(input.Name), "workspace.copy");
    });

    public Task<IResult> ExportAsync(HttpContext context, string id) => WithCatalog(context, async user =>
    {
        var query = context.Request.Query;
        var version = query.ContainsKey("version") ? query["version"].ToString() : null;
        var package = await SnapshotAsync(user, id, version, context.RequestAborted);
        return Results.File(package.Export(), "application/zip", $"hmi-{id}-{version ?? "draft"}.zip");
    });

    private async Task<WorkspaceArchive> SnapshotAsync(AuthPrincipal user, string id, string? version, CancellationToken ct)
    {
        var runtime = Acquire(user, id, version);
        try
        {
            await runtime.Changes.WaitAsync(ct);
            try
            {
                var snapshot = await runtime.Session.CaptureAsync();
                return WorkspaceArchive.Capture(snapshot.Project);
            }
            finally { runtime.Changes.Release(); }
        }
        finally { Release(runtime); }
    }

    private static WorkspaceVersion Version(string version, string path) =>
        new(version, new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds());

    private async Task<IResult> StoreAsync(HttpContext context, AuthPrincipal user, WorkspaceArchive package,
        string? name, string action, string? publishId = null)
    {
        var id = publishId ?? Guid.NewGuid().ToString("N");
        var version = publishId is null ? null : Guid.NewGuid().ToString("N");
        var destination = Resolve(user, version is null ? $"{id}/draft" : $"{id}/versions/{version}");
        var stage = Resolve(user, ".pending-" + Guid.NewGuid().ToString("N"));
        try
        {
            var project = package.Materialize(stage, id, name, _root.ManifestsPath);
            // Record the creation in the new project's own database. An audit failure cannot
            // make a half-initialized draft or release visible to another request.
            using (var database = new SqliteDatabase(stage, DatabasePath(user, id, version)))
            {
                var audit = new SqliteAuditStore(database);
                await audit.AppendAsync(new(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), user.Username, user.Role,
                    HmiAccess.ClientIp(context), action, "", Guid.NewGuid().ToString("N"), "ok",
                    HmiJson.Null, JsonSerializer.SerializeToElement(new { id, version })), context.RequestAborted);
            }
            context.RequestAborted.ThrowIfCancellationRequested();
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            Directory.Move(stage, destination);
            if (version is not null)
                return Results.Ok(Version(version, Path.Combine(destination, "project.json")));
            return Results.Created($"/api/project?workspace={id}", new WorkspaceInfo(id, project.Name, [],
                project.DefaultScreen, ScreenSummaries(project)));
        }
        finally
        {
            if (Directory.Exists(stage)) Directory.Delete(stage, recursive: true);
        }
    }
}
