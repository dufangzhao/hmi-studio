using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.StaticFiles;
using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Server;
using Hmi.Storage;

var app = HmiApplication.Build(args);
await app.RunAsync();

namespace Hmi.Server
{
    public static class HmiApplication
    {
        private static readonly string[] Themes = ["engineering-light", "control-dark"];
        private static readonly FileExtensionContentTypeProvider AssetTypes = new();

        public static WebApplication Build(string[] args)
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

            builder.Services.ConfigureHttpJsonOptions(options =>
            {
                options.SerializerOptions.PropertyNamingPolicy = HmiJson.Options.PropertyNamingPolicy;
                options.SerializerOptions.DefaultIgnoreCondition = HmiJson.Options.DefaultIgnoreCondition;
            });
            var audit = new JsonlAuditSink(config["HMI_AUDIT_PATH"]);
            builder.Services.AddSingleton(services => new ProjectSession(directory, manifests, mode, audit,
                services.GetRequiredService<ILogger<ProjectSession>>()));
            if (mode == "dev") builder.Services.AddHostedService<ProjectWatcher>();

            var app = builder.Build();
            var session = app.Services.GetRequiredService<ProjectSession>();
            app.UseWebSockets();
            // Check the original URL before routing can hide a dot segment through normalization.
            app.Use(async (context, next) =>
            {
                if (RequestedAsset(context.Request) is { } requested &&
                    ProjectPaths.Asset(directory, requested) is null)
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
            api.MapGet("/project", async () =>
            {
                var current = await session.CaptureAsync();
                return Results.Ok(new { project = current.Project.Project.Json, mode, themes = Themes,
                    projectDirName = Path.GetFileName(directory) });
            });
            api.MapGet("/widgets", async () => Results.Ok((await session.CaptureAsync()).Project.Widgets.Json));
            api.MapGet("/tags", async (string? group) =>
            {
                var current = await session.CaptureAsync(includeValues: true);
                var catalog = current.Project.Tags.Json;
                var devices = catalog.GetProperty("devices");
                var tags = catalog.GetProperty("tags").EnumerateArray()
                    .Where(tag => group is null || tag.TryGetProperty("group", out var value) && value.GetString() == group)
                    .ToArray();
                var ids = tags.Select(tag => tag.GetProperty("id").GetString()!).ToHashSet(StringComparer.Ordinal);
                var values = current.Values!.Where(pair => ids.Contains(pair.Key))
                    .ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.Ordinal);
                return Results.Ok(new { devices, tags, values });
            });
            api.MapGet("/tags/{id}/refs", async (string id, HttpRequest request) =>
            {
                const string prefix = "/api/tags/";
                var raw = RawPath(request);
                var tagId = raw.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) &&
                    raw.EndsWith("/refs", StringComparison.OrdinalIgnoreCase)
                    ? Uri.UnescapeDataString(raw[prefix.Length..^5]) : id;
                return Results.Ok(TagRefFinder.Find((await session.CaptureAsync()).Project, tagId));
            });
            api.MapGet("/screens/{id}", async (string id) =>
                (await session.CaptureAsync()).Project.Screens.TryGetValue(id, out var screen)
                    ? (IResult)new ScreenResponse(screen) : Results.NotFound());
            api.MapPut("/screens/{id}", async (string id, HttpRequest request) =>
            {
                if (mode != "dev") return Results.StatusCode(403);
                using var body = new MemoryStream();
                await request.Body.CopyToAsync(body, request.HttpContext.RequestAborted);
                var force = bool.TryParse(request.Query["force"], out var enabled) && enabled;
                try { return await session.SaveAsync(id, body.ToArray(), request.Headers.IfMatch.ToString(), force); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    app.Logger.LogError(error, "Unable to persist screen {ScreenId}.", id);
                    return Results.Json(new { code = "SCREEN_WRITE_FAILED", message = "Unable to save the screen file." },
                        statusCode: 500);
                }
            });
            api.MapGet("/diagnostics", async () => Results.Ok((await session.CaptureAsync()).Diagnostics));
            api.MapPost("/commands/write", async (HttpContext context) =>
            {
                WriteCommand request = new();
                string? invalid = null;
                try { request = await ReadAsync<WriteCommand>(context.Request); }
                catch (JsonException error) { invalid = error.Message; }
                try
                {
                    var result = await session.WriteAsync(request, context.Connection.RemoteIpAddress?.ToString(), invalid);
                    var status = result.Result switch
                    {
                        "ok" => 200,
                        "blocked_interlock" or "rejected_stale_binding" => 409,
                        "rejected_validation" => 400,
                        _ => 503
                    };
                    return Results.Json(result, statusCode: status);
                }
                catch (AuditWriteException error)
                {
                    app.Logger.LogError(error, "Unable to append command audit for {RequestId}.", error.RequestId);
                    return Results.Json(new { ok = false, code = "AUDIT_WRITE_FAILED", result = "audit_error",
                        error.RequestId, message = error.Message }, statusCode: 500);
                }
            });
            api.MapPost("/simulator/set", async (HttpRequest request) =>
            {
                if (mode != "dev" || (await session.CaptureAsync()).Project.Project.Data.DataSourceMode != "simulator")
                    return Results.StatusCode(403);
                try { return await session.SetAsync(await ReadAsync<SimulatorRequest>(request)); }
                catch (JsonException)
                {
                    return Results.BadRequest(new { code = "INVALID_SIMULATOR_VALUE", message = "Invalid simulator request body." });
                }
            });
            api.MapGet("/assets/{**path}", (HttpRequest request) =>
            {
                var path = ProjectPaths.Asset(directory, RequestedAsset(request));
                if (path is null || !File.Exists(path)) return Results.NotFound();
                var contentType = AssetTypes.TryGetContentType(path, out var type) ? type : "application/octet-stream";
                request.HttpContext.Response.Headers["X-Content-Type-Options"] = "nosniff";
                request.HttpContext.Response.Headers.ContentSecurityPolicy = "sandbox";
                return Results.File(path, contentType);
            });
            app.MapGet("/ws", (HttpContext context) => RealtimeSocket.RunAsync(context, session,
                app.Lifetime.ApplicationStopping));
            return app;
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

        private static string RawPath(HttpRequest request) =>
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
                var candidate = Path.Combine(folder.FullName, "projects", "dec-12mw-demo");
                if (System.IO.Directory.Exists(candidate)) return candidate;
            }
            return "projects/dec-12mw-demo";
        }
    }
}
