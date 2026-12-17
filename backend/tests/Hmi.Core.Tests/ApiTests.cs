using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Hmi.Server;
using Microsoft.AspNetCore.Builder;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ApiTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ScreenSaveChecksDiskHashAndRevisionAndSupportsForce()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var original = await client.GetAsync("/api/screens/main", Token);
        var etag = original.Headers.ETag!.Tag;
        Assert.Equal($"\"{ProjectLoader.Hash(File.ReadAllBytes(fixture.PathFor(ScreenFile)))}\"", etag);
        Assert.Equal("7", Assert.Single(original.Headers.GetValues("X-Screen-Revision")));
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        edit["title"] = "Local edit";
        edit["themeOverride"] = null;
        var saved = await Put(client, edit, "W/" + etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        Assert.Equal("8", Assert.Single(saved.Headers.GetValues("X-Screen-Revision")));
        Assert.NotEqual(etag, saved.Headers.ETag!.Tag);
        Assert.Equal(JsonValueKind.Null, (await ReadJson(saved)).GetProperty("themeOverride").ValueKind);

        // Change only the bytes of the on-disk file, leaving its revision untouched.
        fixture.Edit(ScreenFile, json => json["title"] = "External edit");
        edit["revision"] = 8;
        var conflict = await Put(client, edit, saved.Headers.ETag.Tag);
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        var details = await ReadJson(conflict);
        Assert.Equal("REVISION_CONFLICT", details.GetProperty("code").GetString());
        Assert.Equal(8, details.GetProperty("currentRevision").GetInt32());
        Assert.Equal(4, details.GetProperty("diskNodeCount").GetInt32());
        Assert.Equal(3, details.GetProperty("diskEdgeCount").GetInt32());
        var disk = details.GetProperty("currentEtag").GetString()!;
        edit["revision"] = 7;
        Assert.Equal(HttpStatusCode.Conflict, (await Put(client, edit, disk)).StatusCode);

        var forced = await Put(client, edit, force: true);
        Assert.Equal(HttpStatusCode.OK, forced.StatusCode);
        Assert.Equal(9, (await ReadJson(forced)).GetProperty("revision").GetInt64());
        Assert.Equal("Local edit", fixture.Snapshot().Screens["main"].Data.Title);
        Assert.Empty(Directory.EnumerateFiles(fixture.PathFor("screens"), "*.bak"));
    }

    public static bool IsWindows => OperatingSystem.IsWindows();

    [Fact(Skip = "Windows file sharing semantics", SkipUnless = nameof(IsWindows))]
    public async Task ExternalWriterBlocksNormalAndForcedSavesUntilItClosesTheScreen()
    {
        using var fixture = new SampleProject();
        fixture.Edit(ScreenFile, json => json["title"] = new string('x', 4096));
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var original = await client.GetAsync("/api/screens/main", Token);
        var etag = original.Headers.ETag!.Tag;
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        edit["title"] = "Short title";
        var path = fixture.PathFor(ScreenFile);
        var before = File.ReadAllBytes(path);

        using (var writer = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            foreach (var force in new[] { false, true })
            {
                using var blocked = await Put(client, edit, etag, force);
                Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
                Assert.Equal("REVISION_CONFLICT", (await ReadJson(blocked)).GetProperty("code").GetString());
            }
        }
        Assert.Equal(before, File.ReadAllBytes(path));

        using var saved = await Put(client, edit, etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var savedBytes = await saved.Content.ReadAsByteArrayAsync(Token);
        Assert.True(savedBytes.Length < before.Length);
        Assert.Equal(savedBytes, File.ReadAllBytes(path));
        Assert.Equal("8", Assert.Single(saved.Headers.GetValues("X-Screen-Revision")));
        Assert.Empty(Directory.EnumerateFiles(fixture.PathFor("screens"), "*.bak"));
    }

    [Fact]
    public async Task InvalidAndConcurrentScreenSavesDoNotOverwriteNewRevision()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var original = await client.GetAsync("/api/screens/main", Token);
        var etag = original.Headers.ETag!.Tag;
        var invalid = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        invalid["edges"]![0]!["source"]!["portId"] = "unknown";
        var response = await Put(client, invalid, etag);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("INVALID_SCREEN", (await ReadJson(response)).GetProperty("code").GetString());

        var successful = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        Assert.Equal(HttpStatusCode.Conflict, (await Put(client, successful)).StatusCode);
        var statuses = (await Task.WhenAll(Put(client, successful, etag), Put(client, successful, etag)))
            .Select(result => result.StatusCode).Order().ToArray();
        Assert.Equal(new[] { HttpStatusCode.OK, HttpStatusCode.Conflict }, statuses);
    }

    [Theory(Skip = "Windows byte-range locking semantics", SkipUnless = nameof(IsWindows))]
    [InlineData(false)]
    [InlineData(true)]
    [SupportedOSPlatform("windows")]
    public async Task ByteRangeLockBlocksSaveWithoutChangingScreenBytes(bool lockBeyondEndOfFile)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var original = await client.GetAsync("/api/screens/main", Token);
        var etag = original.Headers.ETag!.Tag;
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        const int expansionOffset = 128 * 1024;
        edit["title"] = lockBeyondEndOfFile ? new string('x', 2 * expansionOffset) : "Edited title";
        var path = fixture.PathFor(ScreenFile);
        var before = File.ReadAllBytes(path);

        // Read access is compatible with the server's share mode. The lock is tested by I/O.
        using (var reader = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            reader.Lock(lockBeyondEndOfFile ? expansionOffset : 0, 1);
            foreach (var force in new[] { false, true })
            {
                using var blocked = await Put(client, edit, etag, force);
                Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
                var details = await ReadJson(blocked);
                Assert.Equal("REVISION_CONFLICT", details.GetProperty("code").GetString());
                Assert.Contains("locked", details.GetProperty("message").GetString());
                if (lockBeyondEndOfFile) Assert.Equal(7, details.GetProperty("currentRevision").GetInt64());
                else Assert.False(details.TryGetProperty("currentRevision", out _));
            }
        }

        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.Empty(Directory.EnumerateFiles(fixture.PathFor("screens"), "*.bak"));
        using var retried = await Put(client, edit, etag);
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        Assert.Equal("8", Assert.Single(retried.Headers.GetValues("X-Screen-Revision")));
    }

    [Fact]
    public async Task ServeAssetsAndRejectUnsafePathsWithoutSpaFallback()
    {
        using var fixture = new SampleProject();
        Directory.CreateDirectory(fixture.PathFor("wwwroot"));
        File.WriteAllText(fixture.PathFor("wwwroot/index.html"), "<html>HMI SPA</html>");
        await using var app = await Start(fixture);
        using var client = Client(app);
        Assert.Equal("image/svg+xml", (await client.GetAsync("/api/assets/device.svg", Token)).Content.Headers.ContentType!.MediaType);
        Assert.Contains("HMI SPA", await client.GetStringAsync("/main", Token));
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/unknown", Token)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/ws", Token)).StatusCode);
        foreach (var path in new[] { "/api/assets/../project.json", "/api/assets/%2e%2e%2fproject.json",
            "/api/assets/sub/../device.svg", "/api/assets/C%3A%5CWindows%5Cwin.ini" })
        {
            var url = new Uri(client.BaseAddress!.GetLeftPart(UriPartial.Authority) + path,
                new UriCreationOptions { DangerousDisablePathAndQueryCanonicalization = true });
            Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync(url, Token)).StatusCode);
        }
    }

    [Theory]
    [InlineData("production", "simulator")]
    [InlineData("dev", "live")]
    public async Task SimulatorLockAndProductionScreenLock(string mode, string source)
    {
        using var fixture = new SampleProject();
        fixture.Edit("project.json", json => json["dataSourceMode"] = source);
        await using var app = await Start(fixture, mode);
        using var client = Client(app);
        await Login(client, mode == "production" ? "admin" : "engineer", mode == "production" ? ProductionPassword : "eng123");
        Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = true }, Token)).StatusCode);
        if (mode == "production")
            Assert.Equal(HttpStatusCode.Forbidden, (await Put(client, new JsonObject(), force: true)).StatusCode);
        if (source == "live")
        {
            // Even with an active simulator device, live mode rejects every command before any driver write.
            var result = await client.PostAsJsonAsync("/api/commands/write", new { tagId = Close, value = true, confirmed = true }, Token);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, result.StatusCode);
            var body = await ReadJson(result);
            Assert.Equal("driver_error", body.GetProperty("result").GetString());
            Assert.Equal("DRIVER_UNAVAILABLE", body.GetProperty("code").GetString());
        }
    }

    [Theory]
    [InlineData("HMI003")]
    [InlineData("HMI004")]
    [InlineData("HMI009")]
    public async Task StartupRejectsStaticErrorsInProductionAndExposesThemInDev(string code)
    {
        using var fixture = new SampleProject();
        switch (code)
        {
            case "HMI003":
                fixture.Edit(BundleFile, json => json["widgets"]![2]!["ports"]!.AsArray().Insert(1,
                    JsonNode.Parse("""{"id":"bottom","side":"bottom","offset":0.5,"electrical":false}""")));
                break;
            case "HMI004": File.Delete(fixture.Manifests); break;
            case "HMI009": fixture.Edit(ScreenFile, json => json["edges"]![0]!["source"]!["portId"] = "missing"); break;
        }
        Assert.NotNull(fixture.Load().Snapshot);

        var refused = Assert.Throws<ProjectFileException>(() => HmiApplication.Build(fixture.ServerArgs("production")));
        Assert.Contains(refused.Diagnostics, item => item.Code == code && item.Severity == "error");

        await using var app = await Start(fixture);
        using var client = Client(app);
        using var response = await client.GetAsync("/api/diagnostics", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var report = await ReadJson(response);
        Assert.False(report.GetProperty("valid").GetBoolean());
        Assert.Contains(report.GetProperty("diagnostics").EnumerateArray(), item =>
            item.GetProperty("code").GetString() == code && item.GetProperty("severity").GetString() == "error");
    }

    [Fact]
    public void DevRejectsAnUnreadableProjectSnapshot()
    {
        using var fixture = new SampleProject();
        File.WriteAllText(fixture.PathFor(ScreenFile), "{");
        var refused = Assert.Throws<ProjectFileException>(() => HmiApplication.Build(fixture.ServerArgs("dev")));
        Assert.Contains(refused.Diagnostics, item => item.Code == "HMI001" && item.File == ScreenFile);
    }

    [Fact]
    public async Task RestShapesDotIdsSimulationNullAndCommandAudit()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var project = await ReadJson(await client.GetAsync("/api/project", Token));
        Assert.Equal("demo", project.GetProperty("project").GetProperty("id").GetString());
        Assert.Equal("dev", project.GetProperty("mode").GetString());
        Assert.Equal(2, project.GetProperty("themes").GetArrayLength());
        var refs = await ReadJson(await client.GetAsync("/api/tags/3AH%2E1QF.status/refs", Token));
        Assert.Equal(Status, refs.GetProperty("tagId").GetString());
        Assert.Equal("qf", refs.GetProperty("nodeRefs")[0].GetProperty("nodeId").GetString());
        var tags = await ReadJson(await client.GetAsync("/api/tags?group=power", Token));
        Assert.Equal(Status, tags.GetProperty("tags")[0].GetProperty("id").GetString());
        var entry = Assert.Single(tags.GetProperty("values").EnumerateObject());
        Assert.Equal(Status, entry.Name);
        Assert.True((await ReadJson(await client.GetAsync("/api/diagnostics", Token))).GetProperty("valid").GetBoolean());

        var quality = await ReadJson(await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, quality = "bad" }, Token));
        Assert.False(quality.GetProperty("value").GetProperty("value").GetBoolean());
        var clear = await ReadJson(await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = (bool?)null }, Token));
        Assert.Equal(JsonValueKind.Null, clear.GetProperty("value").GetProperty("value").ValueKind);
        var result = await client.PostAsJsonAsync("/api/commands/write", new { tagId = Close, value = true, confirmed = true }, Token);
        Assert.Equal(HttpStatusCode.OK, result.StatusCode);
        var success = await ReadJson(result);
        Assert.Equal("ok", success.GetProperty("result").GetString());
        Assert.True(success.GetProperty("newValue").GetBoolean());
        await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Interlock, quality = "bad" }, Token);
        var blocked = await client.PostAsJsonAsync("/api/commands/write", new { tagId = Close, value = true, confirmed = true }, Token);
        Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
        Assert.Equal("bad", (await ReadJson(blocked)).GetProperty("interlockQuality").GetString());
        var invalid = await client.PostAsync("/api/commands/write", new StringContent("{"), Token);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        var audit = await CommandAudit(client);
        Assert.Equal(3, audit.GetProperty("total").GetInt32());
        Assert.Equal(new[] { "rejected_validation", "blocked_interlock", "ok" },
            audit.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("result").GetString()));
    }

    [Fact]
    public async Task RestartWithReboundNodeRejectsStaleCommandAndAcceptsCurrentBinding()
    {
        const string screenId = "main-power";
        const string nodeId = "mp-3ah-qf";
        const string reboundOpen = "2AH.1QF.cmdOpen";
        const string reboundStatus = "2AH.1QF.status";
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        fixture.Save("project.json", project.Project.Data with
        {
            DefaultScreen = screenId, Screens = [new(screenId, "Main power", ScreenFile)]
        });
        var catalog = project.Tags.Data;
        var closed = catalog.Tags.Single(tag => tag.Id == Status) with { InitialValue = ToJson(true) };
        fixture.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags.Select(tag => tag.Id == Status ? closed : tag),
                closed with { Id = reboundStatus }, catalog.Tags.Single(tag => tag.Id == Open) with { Id = reboundOpen }]
        });
        var breaker = Screen.Nodes.Single(node => node.Id == "qf") with { Id = nodeId };
        var screen = Screen with { Id = screenId, Nodes = [breaker], Edges = [] };
        fixture.Save(ScreenFile, screen);

        var cachedCommand = new { tagId = Open, value = true, confirmed = true, screenId, nodeId };
        JsonElement previousAudit;
        await using (var originalApp = await Start(fixture, "production"))
        {
            using var originalClient = Client(originalApp);
            await Login(originalClient, "admin", ProductionPassword);
            using var original = await originalClient.PostAsJsonAsync("/api/commands/write", cachedCommand, Token);
            Assert.Equal(HttpStatusCode.OK, original.StatusCode);
            var audit = await CommandAudit(originalClient);
            previousAudit = Assert.Single(audit.GetProperty("items").EnumerateArray());
        }

        var bindings = new Dictionary<string, string>(breaker.TagBindings) { ["cmdOpen"] = reboundOpen };
        fixture.Save(ScreenFile, screen with { Revision = screen.Revision + 1, Nodes = [breaker with { TagBindings = bindings }] });
        await using var app = await Start(fixture, "production");
        using var client = Client(app);
        await Login(client, "admin", ProductionPassword);
        using var initial = await client.GetAsync("/api/tags", Token);
        var before = (await ReadJson(initial)).GetProperty("values");
        Assert.True(before.GetProperty(Status).GetProperty("value").GetBoolean());
        Assert.True(before.GetProperty(reboundStatus).GetProperty("value").GetBoolean());

        using var stale = await client.PostAsJsonAsync("/api/commands/write", cachedCommand, Token);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var rejection = await ReadJson(stale);
        Assert.False(rejection.GetProperty("ok").GetBoolean());
        Assert.Equal("STALE_NODE_BINDING", rejection.GetProperty("code").GetString());
        Assert.Equal("rejected_stale_binding", rejection.GetProperty("result").GetString());
        using var afterRejection = await client.GetAsync("/api/tags", Token);
        Assert.True(JsonElement.DeepEquals(before, (await ReadJson(afterRejection)).GetProperty("values")));

        var page = await CommandAudit(client);
        Assert.Equal(2, page.GetProperty("total").GetInt32());
        var auditItems = page.GetProperty("items");
        Assert.Equal(2, auditItems.GetArrayLength());
        Assert.True(JsonElement.DeepEquals(previousAudit, auditItems[1]));
        var entry = auditItems[0];
        foreach (var key in new[] { "requestId", "code", "result" })
            Assert.Equal(rejection.GetProperty(key).GetString(), entry.GetProperty(key).GetString());
        Assert.Equal("command.write", entry.GetProperty("action").GetString());
        Assert.Equal(Open, entry.GetProperty("tagId").GetString());
        Assert.Equal(screenId, entry.GetProperty("screenId").GetString());
        Assert.Equal(nodeId, entry.GetProperty("nodeId").GetString());

        using var current = await client.PostAsJsonAsync("/api/commands/write", cachedCommand with { tagId = reboundOpen }, Token);
        Assert.Equal(HttpStatusCode.OK, current.StatusCode);
        Assert.Equal("ok", (await ReadJson(current)).GetProperty("result").GetString());
        using var afterWrite = await client.GetAsync("/api/tags", Token);
        var values = (await ReadJson(afterWrite)).GetProperty("values");
        Assert.True(values.GetProperty(Status).GetProperty("value").GetBoolean());
        Assert.False(values.GetProperty(reboundStatus).GetProperty("value").GetBoolean());
    }

    [Fact]
    public async Task AuditFailureReturnsRequestIdAndKeepsTheRuntimeSnapshot()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var initial = await client.GetAsync("/api/tags", Token);
        var before = (await ReadJson(initial)).GetProperty("values");
        var command = new { tagId = Close, value = true, confirmed = true };

        fixture.ExecuteSql("""
            CREATE TRIGGER fail_command_audit BEFORE INSERT ON audit_logs
            WHEN NEW.action = 'command.write' BEGIN SELECT RAISE(ABORT, 'test audit failure'); END;
            """);
        using var failed = await client.PostAsJsonAsync("/api/commands/write", command, Token);
        Assert.Equal(HttpStatusCode.InternalServerError, failed.StatusCode);
        var error = await ReadJson(failed);
        Assert.False(error.GetProperty("ok").GetBoolean());
        Assert.Equal("AUDIT_WRITE_FAILED", error.GetProperty("code").GetString());
        Assert.Equal("audit_error", error.GetProperty("result").GetString());
        Assert.True(Guid.TryParseExact(error.GetProperty("requestId").GetString(), "N", out _));
        Assert.False(string.IsNullOrWhiteSpace(error.GetProperty("message").GetString()));
        using var readback = await client.GetAsync("/api/tags", Token);
        Assert.True(JsonElement.DeepEquals(before, (await ReadJson(readback)).GetProperty("values")));

        Assert.Empty((await CommandAudit(client)).GetProperty("items").EnumerateArray());
        fixture.ExecuteSql("DROP TRIGGER fail_command_audit;");
        using var retried = await client.PostAsJsonAsync("/api/commands/write", command, Token);
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        Assert.Single((await CommandAudit(client)).GetProperty("items").EnumerateArray());
    }

    [Fact]
    public async Task MissingWidgetBundleIsAnEmptyBundle()
    {
        using var fixture = new SampleProject();
        File.Delete(fixture.Manifests);
        await using var app = await Start(fixture);
        using var client = Client(app);
        var widgets = await ReadJson(await client.GetAsync("/api/widgets", Token));
        Assert.Equal("1.0", widgets.GetProperty("schemaVersion").GetString());
        Assert.Empty(widgets.GetProperty("widgets").EnumerateArray());
    }

    [Fact]
    public async Task WebSocketStreamsSnapshotsDeltasTopologyAndHotReloadWithoutSaveEcho()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var websocket = new ClientWebSocket();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var ws = new UriBuilder(client.BaseAddress!) { Scheme = "ws", Path = "/ws" }.Uri;
        await websocket.ConnectAsync(ws, deadline.Token);
        var initial = await Frame(websocket, deadline.Token);
        Assert.Equal("tag_snapshot", initial.GetProperty("type").GetString());
        Assert.True(initial.GetProperty("payload").GetProperty("values").TryGetProperty(Status, out _));
        var alarms = await Frame(websocket, deadline.Token);
        Assert.Equal("alarm_snapshot", alarms.GetProperty("type").GetString());
        Assert.Empty(alarms.GetProperty("payload").GetProperty("alarms").EnumerateArray());
        await websocket.SendAsync("""{"type":"subscribe_screen","screenId":"main"}"""u8.ToArray().AsMemory(),
            WebSocketMessageType.Text, true, deadline.Token);
        Assert.Equal("deenergized", PortState(await Frame(websocket, deadline.Token)));
        var poke = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, quality = "bad" }, Token);
        poke.EnsureSuccessStatusCode();
        var delta = await Frame(websocket, deadline.Token);
        Assert.Equal("tag_delta", delta.GetProperty("type").GetString());
        Assert.Equal("bad", delta.GetProperty("payload").GetProperty("changes")[0].GetProperty("quality").GetString());
        Assert.Equal("unknown", PortState(await Frame(websocket, deadline.Token)));

        using var original = await client.GetAsync("/api/screens/main", Token);
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        edit["title"] = "Saved";
        var saved = await Put(client, edit, original.Headers.ETag!.Tag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var notification = await Frame(websocket, deadline.Token);
        Assert.Equal("project_reloaded", notification.GetProperty("type").GetString());
        Assert.Equal(8, notification.GetProperty("payload").GetProperty("revision").GetInt32());
        await Task.Delay(350, deadline.Token);
        File.WriteAllText(fixture.PathFor(ScreenFile), "{\n  \"schemaVersion\": \"1.0\",\n  \"revision\": @\n}");
        var reloadError = await Frame(websocket, deadline.Token);
        Assert.Equal("project_reload_error", reloadError.GetProperty("type").GetString());
        var diagnostic = Assert.Single(reloadError.GetProperty("payload").GetProperty("diagnostics").EnumerateArray());
        Assert.Equal(3, diagnostic.GetProperty("line").GetInt32());
        Assert.Equal(15, diagnostic.GetProperty("column").GetInt32());
        var before = await ReadJson(await client.GetAsync("/api/screens/main", Token));
        Assert.Equal("Saved", before.GetProperty("title").GetString());
        edit["title"] = "External valid edit";
        edit["revision"] = 9;
        fixture.Save(ScreenFile, edit);
        JsonElement recovered;
        do { recovered = await Frame(websocket, deadline.Token); }
        while (!recovered.GetProperty("payload").TryGetProperty("screenId", out _));
        Assert.Equal("project_reloaded", recovered.GetProperty("type").GetString());
        Assert.Equal("External valid edit", (await ReadJson(await client.GetAsync("/api/screens/main", Token))).GetProperty("title").GetString());
        await websocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", deadline.Token);

        static string? PortState(JsonElement frame)
        {
            Assert.Equal("topology_state", frame.GetProperty("type").GetString());
            return frame.GetProperty("payload").GetProperty("ports").GetProperty("qf:bottom").GetString();
        }
    }

    internal const string ProductionPassword = "fixture-production-admin";

    internal static async Task<RunningApp> Start(SampleProject fixture, string mode = "dev", params string[] options)
    {
        if (mode == "production" && options.Length == 0)
            options = ["--HMI_ADMIN_PASSWORD", ProductionPassword];
        var app = HmiApplication.Build([.. fixture.ServerArgs(mode), .. options]);
        try
        {
            await app.StartAsync(Token);
            return new RunningApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    internal static HttpClient Client(RunningApp app) => new() { BaseAddress = app.Address };

    internal sealed class RunningApp(WebApplication app) : IAsyncDisposable
    {
        public Uri Address => new(Assert.Single(app.Urls));
        public Task StopAsync(CancellationToken ct) => app.StopAsync(ct);

        public async ValueTask DisposeAsync()
        {
            try { await StopAsync(CancellationToken.None); }
            finally { await app.DisposeAsync(); }
        }
    }

    private static async Task<HttpResponseMessage> Put(HttpClient client, JsonObject body, string? etag = null, bool force = false)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, "/api/screens/main" + (force ? "?force=true" : ""))
        {
            Content = JsonContent.Create(body)
        };
        if (etag is not null) request.Headers.TryAddWithoutValidation("If-Match", etag);
        return await client.SendAsync(request, Token);
    }

    internal static async Task Login(HttpClient client, string username, string password)
    {
        using var response = await client.PostAsJsonAsync("/api/auth/login", new { username, password }, Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task<JsonElement> CommandAudit(HttpClient client)
    {
        using var response = await client.GetAsync("/api/audit?action=command.write", Token);
        response.EnsureSuccessStatusCode();
        return await ReadJson(response);
    }

    internal static async Task<JsonElement> ReadJson(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<JsonElement>(Token);

    internal static async Task<JsonElement> Frame(ClientWebSocket socket, CancellationToken token)
    {
        var buffer = new byte[4096];
        using var frame = new MemoryStream();
        WebSocketReceiveResult result;
        do
        {
            result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), token);
            Assert.Equal(WebSocketMessageType.Text, result.MessageType);
            frame.Write(buffer, 0, result.Count);
        } while (!result.EndOfMessage);
        using var document = JsonDocument.Parse(frame.ToArray());
        return document.RootElement.Clone();
    }
}
