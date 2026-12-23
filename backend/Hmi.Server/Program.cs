using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.DependencyInjection.Extensions;
using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Ads.Control;
using Hmi.Runtime.Modbus;
using Hmi.Runtime.S7;
using Hmi.Server;
using Hmi.Storage;
using Hmi.Storage.Sqlite;

var app = HmiApplication.Build(args);
await app.RunAsync();

namespace Hmi.Server
{
    public static class HmiApplication
    {
        private static readonly string[] Themes = ["engineering-light", "control-dark"];
        private static readonly FileExtensionContentTypeProvider AssetTypes = new();

        public static WebApplication Build(string[] args, Action<IServiceCollection>? configureServices = null)
        {
            var builder = WebApplication.CreateBuilder(args);
            var config = builder.Configuration;
            var directory = Path.TrimEndingDirectorySeparator(ResolveConfigPath(
                config["HMI_PROJECT_DIR"] ?? DefaultProjectDirectory()));
            var manifests = ResolveConfigPath(config["HMI_MANIFESTS_PATH"] ?? ProjectPaths.DefaultManifestsPath(directory));
            var mode = config["HMI_MODE"] ?? "dev";
            if (mode is not ("dev" or "production"))
                throw new ArgumentException("HMI_MODE must be dev or production.");
            if (string.IsNullOrEmpty(config["urls"])) builder.WebHost.UseUrls("http://127.0.0.1:5179");
            var requireReadAuth = mode == "production" &&
                bool.TryParse(config["HMI_REQUIRE_AUTH_FOR_READ"], out var requireAuth) && requireAuth;
            // The project and appsettings files cannot grant permission to open a device connection.
            const string modbusSetting = "HMI_MODBUS_TCP_TARGETS";
            const string s7Setting = "HMI_S7_TARGETS";
            const string adsSetting = "HMI_ADS_TARGETS";
            const string controlSetting = "HMI_ALLOW_LIVE_CONTROL";
            using var startup = new ConfigurationManager();
            startup.AddCommandLine(args);
            var liveControlEnabled = bool.TryParse(startup[controlSetting] ??
                Environment.GetEnvironmentVariable(controlSetting), out var enabled) && enabled;
            var modbusTargets = new ModbusTcpTargets(startup[modbusSetting] ?? Environment.GetEnvironmentVariable(modbusSetting));
            var s7Targets = new S7Targets(startup[s7Setting] ?? Environment.GetEnvironmentVariable(s7Setting));
            var adsTargets = new AdsTargets(startup[adsSetting] ?? Environment.GetEnvironmentVariable(adsSetting),
                AdsTargets.TryResolveLocalAmsNetId());

            builder.Services.ConfigureHttpJsonOptions(options =>
            {
                options.SerializerOptions.PropertyNamingPolicy = HmiJson.Options.PropertyNamingPolicy;
                options.SerializerOptions.DefaultIgnoreCondition = HmiJson.Options.DefaultIgnoreCondition;
            });
            builder.Services.AddSingleton(_ => new SqliteDatabase(directory, config["HMI_DB_PATH"]));
            builder.Services.AddSingleton<SqliteAuditStore>();
            builder.Services.AddSingleton<IAuditSink>(services => services.GetRequiredService<SqliteAuditStore>());
            builder.Services.AddSingleton<IAuditReader>(services => services.GetRequiredService<SqliteAuditStore>());
            builder.Services.AddSingleton<IHistorianStore, SqliteHistorianStore>();
            builder.Services.AddSingleton<IAlarmStore, SqliteAlarmStore>();
            builder.Services.AddSingleton<IUserStore, SqliteUserStore>();
            builder.Services.AddSingleton<AuthService>();
            builder.Services.AddHostedService(services => services.GetRequiredService<AuthService>());
            configureServices?.Invoke(builder.Services);
            builder.Services.TryAddSingleton(adsTargets);
            builder.Services.TryAddSingleton<IAdsReadOnlyClientFactory, TwinCatAdsReadOnlyClientFactory>();
            if (liveControlEnabled)
                builder.Services.TryAddSingleton<IAdsWriteClientFactory, TwinCatAdsWriteClientFactory>();
            builder.Services.AddSingleton(services =>
            {
                var targets = services.GetRequiredService<AdsTargets>();
                var load = ProjectLoader.Load(directory, manifests, localAmsNetId: targets.LocalAmsNetId);
                if (load.Snapshot is null || mode == "production" && !load.Report.Valid)
                    throw new ProjectFileException(load.Report.Diagnostics);
                return new ProjectSession(directory, manifests, mode, load,
                    services.GetRequiredService<IAuditSink>(), services.GetRequiredService<IHistorianStore>(),
                    services.GetRequiredService<IAlarmStore>(), services.GetRequiredService<ILogger<ProjectSession>>(),
                    modbusTargets, targets, services.GetRequiredService<SqliteDatabase>(),
                    liveControlEnabled ? services.GetRequiredService<IAdsWriteClientFactory>() : null, s7Targets);
            });
            builder.Services.AddHostedService<AlarmHostedService>();
            builder.Services.AddHostedService<HistorianHostedService>();
            builder.Services.AddHostedService<ModbusHostedService>();
            builder.Services.AddHostedService<S7HostedService>();
            builder.Services.AddHostedService<AdsHostedService>();
            if (mode == "dev") builder.Services.AddHostedService<ProjectWatcher>();
            builder.Services.AddScoped<ProjectRequest>();
            builder.Services.AddSingleton<WorkspaceService>();
            builder.Services.AddHostedService(sp => sp.GetRequiredService<WorkspaceService>());
            builder.Services.AddHmiAi(directory, config["HMI_AI_CONFIG_PATH"]);

            var app = builder.Build();
            var workspaces = app.Services.GetRequiredService<WorkspaceService>();
            app.UseWebSockets();
            app.UseRouting();
            app.Use((context, next) => AiEndpoints.ProtectModeAsync(context, next, mode));
            app.Use((context, next) => HmiAccess.AuthorizeAsync(context, next,
                context.RequestServices.GetRequiredService<AuthService>(), workspaces));
            // Check the original URL before routing can hide a dot segment through normalization.
            app.Use(async (context, next) =>
            {
                if (RequestedAsset(context.Request) is { } requested &&
                    ProjectPaths.Asset(context.RequestServices.GetRequiredService<ProjectRequest>().Session.Directory, requested) is null)
                {
                    context.Response.StatusCode = 400;
                    return;
                }
                await next(context);
            });

            if (System.IO.Directory.Exists(app.Environment.WebRootPath))
            {
                app.UseWhen(context => !Reserved(context.Request.Path), staticFiles =>
                {
                    staticFiles.UseDefaultFiles();
                    staticFiles.UseStaticFiles();
                });
                app.MapFallback(async context =>
                {
                    var index = Path.Combine(app.Environment.WebRootPath, "index.html");
                    if (Reserved(context.Request.Path) || !File.Exists(index))
                    {
                        context.Response.StatusCode = 404;
                        return;
                    }
                    await Results.File(index, "text/html; charset=utf-8").ExecuteAsync(context);
                });
            }

            var api = app.MapGroup("/api");
            var reads = api.MapGroup("");
            if (requireReadAuth) reads.RequireRole(HmiRoles.Viewer);
            api.MapAuth();
            api.MapWorkspaces(workspaces);
            api.MapTelemetry(reads);
            api.MapAi();
            reads.MapGet("/devices/health", async (HttpContext context, ProjectRequest project) =>
            {
                context.Response.Headers.CacheControl = "no-store";
                var status = await project.Session.DeviceStatusAsync(context.RequestAborted);
                return Results.Ok(new
                {
                    status.Mode, status.TagsEtag,
                    devices = status.Devices.Select(d => new DeviceHealthEntry(d.DeviceId, d.Protocol, d.State, d.LastSuccessMs))
                });
            });
            api.MapGet("/devices/status", async (HttpContext context, ProjectRequest project) =>
            {
                context.Response.Headers.CacheControl = "no-store";
                return Results.Ok(await project.Session.DeviceStatusAsync(context.RequestAborted));
            }).RequireRole(HmiRoles.Engineer, devOnly: true);
            reads.MapGet("/project", async (HttpContext context, ProjectRequest project) =>
            {
                var current = await project.Session.CaptureAsync();
                var projectEtag = current.Project.Project.Etag;
                var conditions = CommandConditions.For(current.Project);
                context.Response.Headers.CacheControl = "no-store";
                context.Response.Headers.ETag = $"\"{projectEtag}\"";
                return Results.Ok(new { project = current.Project.Project.Json, mode = project.Session.Mode,
                    equipmentUses = EquipmentCatalog.Uses(current.Project),
                    screenInterlocks = conditions.ScreenInterlocks,
                    entryProtectedCommands = conditions.EntryProtectedCommands,
                    workspaceEnabled = workspaces.Enabled, liveControlEnabled = !project.Personal && liveControlEnabled, themes = Themes,
                    projectDirName = Path.GetFileName(project.Session.Directory), projectEtag });
            });
            api.MapScreenManagement();
            api.MapAssets(reads);
            reads.MapGet("/widgets", async (ProjectRequest project) => Results.Ok((await project.Session.CaptureAsync()).Project.Widgets.Json));
            reads.MapGet("/tags", async (string? group, HttpContext context, ProjectRequest project) =>
            {
                var current = await project.Session.CaptureAsync(includeValues: true);
                var catalog = current.Project.Tags.Json;
                var devices = catalog.GetProperty("devices");
                var tags = catalog.GetProperty("tags").EnumerateArray()
                    .Where(tag => group is null || tag.TryGetProperty("group", out var value) && value.GetString() == group)
                    .ToArray();
                var ids = tags.Select(tag => tag.GetProperty("id").GetString()!).ToHashSet(StringComparer.Ordinal);
                var values = current.Values!.Where(pair => ids.Contains(pair.Key))
                    .ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
                var tagsEtag = $"\"{current.Project.Tags.Etag}\"";
                context.Response.Headers.ETag = tagsEtag;
                return Results.Ok(new { schemaVersion = catalog.GetProperty("schemaVersion"), devices, tags, values, tagsEtag });
            });
            api.MapPut("/tags", async (HttpRequest request, ProjectRequest project) =>
            {
                using var body = new MemoryStream();
                await request.Body.CopyToAsync(body, request.HttpContext.RequestAborted);
                try
                {
                    return await project.Session.SaveTagsAsync(body.ToArray(), request.Headers.IfMatch.ToString(),
                        HmiAccess.SaveActor(request.HttpContext));
                }
                catch (AuditWriteException error) { return AuditFailure(app.Logger, error); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    app.Logger.LogError(error, "Unable to persist tag catalog.");
                    return Results.Json(new { code = "TAGS_WRITE_FAILED", message = "Unable to save the tag catalog." },
                        statusCode: 500);
                }
            }).RequireRole(HmiRoles.Engineer, devOnly: true);
            api.MapTagImport();
            api.MapAds();
            api.MapModbusCodegen();
            reads.MapGet("/tags/refs", async (HttpRequest request, ProjectRequest project) =>
            {
                var ids = request.Query["tagId"];
                var tagId = ids.Count == 1 ? ids[0] : null;
                if (string.IsNullOrWhiteSpace(tagId))
                    return Results.BadRequest(new { code = "INVALID_TAG_REFS_QUERY", message = "Provide a single tagId." });
                return Results.Ok(TagRefFinder.Find((await project.Session.CaptureAsync()).Project, tagId));
            });
            reads.MapGet("/tags/{id}/refs", async (string id, HttpRequest request, ProjectRequest project) =>
            {
                const string prefix = "/api/tags/";
                var raw = RawPath(request);
                var tagId = raw.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) &&
                    raw.EndsWith("/refs", StringComparison.OrdinalIgnoreCase)
                    ? Uri.UnescapeDataString(raw[prefix.Length..^5]) : id;
                return Results.Ok(TagRefFinder.Find((await project.Session.CaptureAsync()).Project, tagId));
            });
            reads.MapGet("/screens/{id}", async (string id, ProjectRequest project) =>
                (await project.Session.CaptureAsync()).Project.Screens.TryGetValue(id, out var screen)
                    ? (IResult)new ScreenResponse(screen) : Results.NotFound());
            api.MapPut("/screens/{id}", async (string id, HttpRequest request, ProjectRequest project) =>
            {
                using var body = new MemoryStream();
                await request.Body.CopyToAsync(body, request.HttpContext.RequestAborted);
                var force = bool.TryParse(request.Query["force"], out var enabled) && enabled;
                try
                {
                    return await project.Session.SaveAsync(id, body.ToArray(), request.Headers.IfMatch.ToString(), force,
                        HmiAccess.SaveActor(request.HttpContext));
                }
                catch (AuditWriteException error) { return AuditFailure(app.Logger, error); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    app.Logger.LogError(error, "Unable to persist screen {ScreenId}.", id);
                    return Results.Json(new { code = "SCREEN_WRITE_FAILED", message = "Unable to save the screen file." },
                        statusCode: 500);
                }
            }).RequireRole(HmiRoles.Engineer, devOnly: true);
            reads.MapGet("/diagnostics", async (ProjectRequest project) => Results.Ok((await project.Session.CaptureAsync()).Diagnostics));
            api.MapPost("/commands/write", async (HttpContext context, AuthService auth, ProjectRequest project) =>
            {
                WriteCommand request = new();
                string? invalid = null;
                try { request = await ReadAsync<WriteCommand>(context.Request); }
                catch (JsonException error) { invalid = error.Message; }
                catch (Exception error) when (error is IOException or OperationCanceledException)
                {
                    invalid = "未收到完整的指令。";
                }
                try
                {
                    var result = await project.Session.WriteAsync(request, HmiAccess.ClientIp(context), invalid, context.Principal(),
                        context.RequestAborted, () => auth.ResolveAsync(context, context.RequestAborted));
                    var status = result.Result switch
                    {
                        "ok" => 200,
                        "blocked_interlock" or "rejected_stale_binding" or "rejected_duplicate" or "blocked_unknown" => 409,
                        "rejected_validation" => 400,
                        "rejected_auth" => context.Principal() is null ? 401 : 403,
                        "state_unknown" => 504,
                        _ => 503
                    };
                    return Results.Json(result, statusCode: status);
                }
                catch (AuditWriteException error) { return AuditFailure(app.Logger, error); }
            });
            api.MapPost("/simulator/set", async (HttpRequest request, ProjectRequest project) =>
            {
                try { return await project.Session.SetAsync(await ReadAsync<SimulatorRequest>(request), HmiAccess.SaveActor(request.HttpContext)); }
                catch (AuditWriteException error) { return AuditFailure(app.Logger, error); }
                catch (JsonException)
                {
                    return Results.BadRequest(new { code = "INVALID_SIMULATOR_VALUE", message = "Invalid simulator request body." });
                }
            }).RequireRole(HmiRoles.Engineer, devOnly: true);
            api.MapGet("/simulator/drift", (ProjectRequest project) => project.Session.GetDriftAsync())
                .RequireRole(HmiRoles.Engineer, devOnly: true);
            api.MapPost("/simulator/drift", (DriftRequest request, ProjectRequest project) => request.Enabled is { } enabled
                ? project.Session.SetDriftAsync(enabled)
                : Task.FromResult(Results.BadRequest(new { code = "INVALID_SIMULATOR_VALUE", message = "Expected an enabled flag." })))
                .RequireRole(HmiRoles.Engineer, devOnly: true);
            reads.MapGet("/assets/{**path}", (HttpRequest request, ProjectRequest project) =>
            {
                var path = ProjectPaths.Asset(project.Session.Directory, RequestedAsset(request));
                if (path is null || !File.Exists(path)) return Results.NotFound();
                var contentType = AssetTypes.TryGetContentType(path, out var type) ? type : "application/octet-stream";
                request.HttpContext.Response.Headers["X-Content-Type-Options"] = "nosniff";
                request.HttpContext.Response.Headers.ContentSecurityPolicy = "sandbox";
                return Results.File(path, contentType);
            });
            var socket = app.MapGet("/ws", (HttpContext context, AuthService auth, ProjectRequest project) => RealtimeSocket.RunAsync(context, project.Session, auth,
                app.Lifetime.ApplicationStopping));
            if (requireReadAuth) socket.RequireRole(HmiRoles.Viewer);
            return app;
        }

        private static IResult AuditFailure(ILogger logger, AuditWriteException error)
        {
            logger.LogError(error, "Unable to append audit for {RequestId}.", error.RequestId);
            if (error.DeviceResult is { } device)
            {
                var unknown = device.Result == "state_unknown";
                return Results.Json(device with
                {
                    Ok = false, Result = unknown ? device.Result : "audit_error",
                    Code = unknown ? device.Code : "AUDIT_WRITE_FAILED",
                    Message = $"{device.Message} 指令已下发，最终审计记录保存失败。请现场复核，禁止自动重试。"
                }, statusCode: unknown ? 504 : 500);
            }
            return Results.Json(new { ok = false, code = "AUDIT_WRITE_FAILED", result = "audit_error",
                error.RequestId, message = error.Message }, statusCode: 500);
        }

        private static async Task<T> ReadAsync<T>(HttpRequest request) where T : class =>
            await JsonSerializer.DeserializeAsync<T>(request.Body, HmiJson.Options, request.HttpContext.RequestAborted)
                ?? throw new JsonException("Expected a JSON object.");

        private static string? RequestedAsset(HttpRequest request)
        {
            const string prefix = "/api/assets/";
            var path = Uri.UnescapeDataString(RawPath(request));
            return path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ? path[prefix.Length..] : null;
        }

        internal static string RawPath(HttpRequest request) =>
            (request.HttpContext.Features.Get<IHttpRequestFeature>()?.RawTarget ?? request.Path.Value ?? "").Split('?', 2)[0];

        private static bool Reserved(PathString path) => path.StartsWithSegments("/api") || path.StartsWithSegments("/ws");

        private static string ResolveConfigPath(string path)
        {
            var full = Path.GetFullPath(path);
            if (Path.IsPathRooted(path) || Path.Exists(full)) return full;
            for (var folder = new DirectoryInfo(Environment.CurrentDirectory).Parent; folder is not null; folder = folder.Parent)
            {
                var candidate = Path.Combine(folder.FullName, path);
                if (Path.Exists(candidate)) return Path.GetFullPath(candidate);
            }
            return full;
        }

        private static string DefaultProjectDirectory()
        {
            for (var folder = new DirectoryInfo(Environment.CurrentDirectory); folder is not null; folder = folder.Parent)
            {
                var candidate = Path.Combine(folder.FullName, "projects", "blank");
                if (File.Exists(Path.Combine(candidate, "project.json"))) return candidate;
            }
            return Path.Combine("projects", "blank");
        }
    }
}
