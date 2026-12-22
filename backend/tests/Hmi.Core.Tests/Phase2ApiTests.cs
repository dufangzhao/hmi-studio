using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class Phase2ApiTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private const string TagsFile = "tags.json";

    [Fact]
    public async Task RoleMatrixAndCommandAuditUseOnlyTheAuthenticatedIdentity()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var anonymous = Client(app);
        var me = await ReadJson(await anonymous.GetAsync("/api/auth/me", Token));
        Assert.False(me.GetProperty("authenticated").GetBoolean());
        Assert.Equal(JsonValueKind.Null, me.GetProperty("user").ValueKind);
        Assert.Equal(new[] { "admin", "engineer", "operator", "viewer" },
            me.GetProperty("devQuickAccounts").EnumerateArray().Select(item => item.GetString()));
        var screen = fixture.Snapshot().Screens["main"];
        var tags = fixture.Snapshot().Tags;
        var command = new { tagId = Close, value = true, confirmed = true, actor = "forged-admin" };

        var cases = new (string? User, string? Password, int Command, int Ack, int Audit, int Edit, int Users)[]
        {
            (null, null, 401, 401, 401, 401, 401),
            ("viewer", "view123", 403, 403, 403, 403, 403),
            ("operator", "op123", 200, 404, 200, 403, 403),
            ("engineer", "eng123", 200, 404, 200, 200, 403),
            ("admin", "admin123", 200, 404, 200, 200, 200)
        };
        foreach (var (user, password, write, ack, audit, edit, users) in cases)
        {
            using var client = Client(app);
            if (user is not null) await Login(client, user, password!);
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/project?mode=embed&readonly=1", Token)).StatusCode);
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/alarms", Token)).StatusCode);
            using var result = await client.PostAsJsonAsync("/api/commands/write", command, Token);
            Assert.Equal(write, (int)result.StatusCode);
            if (write != 200) Assert.Equal("rejected_auth", (await ReadJson(result)).GetProperty("result").GetString());
            Assert.Equal(ack, (int)(await client.PostAsync("/api/alarms/987654/ack", null, Token)).StatusCode);
            Assert.Equal(ack == 404 ? 200 : ack, (int)(await client.PostAsync("/api/alarms/ack-all", null, Token)).StatusCode);
            Assert.Equal(audit, (int)(await client.GetAsync("/api/audit", Token)).StatusCode);
            using var screenSave = await SendPut(client, "/api/screens/main", screen.Json, screen.Etag);
            Assert.Equal(edit, (int)screenSave.StatusCode);
            if (edit == 200) screen = fixture.Snapshot().Screens["main"];
            using var tagsSave = await SendPut(client, "/api/tags", tags.Json, tags.Etag);
            Assert.Equal(edit, (int)tagsSave.StatusCode);
            Assert.Equal(edit, (int)(await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = false }, Token)).StatusCode);
            Assert.Equal(edit, (int)(await client.GetAsync("/api/simulator/drift", Token)).StatusCode);
            using var driftPost = await client.PostAsJsonAsync("/api/simulator/drift", new { enabled = true }, Token);
            Assert.Equal(edit, (int)driftPost.StatusCode);
            if (edit == 200)
            {
                var state = await ReadJson(await client.GetAsync("/api/simulator/drift", Token));
                Assert.True(state.GetProperty("enabled").GetBoolean());
                Assert.Equal(200, (int)(await client.PostAsJsonAsync("/api/simulator/drift", new { enabled = false }, Token)).StatusCode);
                var reset = await ReadJson(await client.GetAsync("/api/simulator/drift", Token));
                Assert.False(reset.GetProperty("enabled").GetBoolean());
            }
            Assert.Equal(users, (int)(await client.GetAsync("/api/users", Token)).StatusCode);
        }

        using var admin = Client(app);
        await Login(admin, "admin", "admin123");
        var page = await ReadJson(await admin.GetAsync("/api/audit?action=command.write&tagId=" + Close, Token));
        Assert.Equal(5, page.GetProperty("total").GetInt32());
        var items = page.GetProperty("items").EnumerateArray().ToDictionary(item => item.GetProperty("actor").GetString()!);
        foreach (var (user, _, write, _, _, _, _) in cases)
        {
            var actor = user ?? "anonymous";
            Assert.Equal(actor, items[actor].GetProperty("role").GetString());
            Assert.Equal(write == 200 ? "ok" : "rejected_auth", items[actor].GetProperty("result").GetString());
            Assert.Equal("127.0.0.1", items[actor].GetProperty("clientIp").GetString());
        }
    }

    [Fact]
    public async Task LogoutRevokesCookieAndBearerAndUserAdministrationProtectsLastAdmin()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
        {
            Content = JsonContent.Create(new { username = "admin", password = "admin123" })
        };
        request.Headers.Add("X-Hmi-Return-Token", "1");
        using var login = await client.SendAsync(request, Token);
        login.EnsureSuccessStatusCode();
        var cookie = Assert.Single(login.Headers.GetValues("Set-Cookie"));
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=lax", cookie, StringComparison.OrdinalIgnoreCase);
        var data = await ReadJson(login);
        var id = data.GetProperty("user").GetProperty("id").GetInt64();
        var bearer = data.GetProperty("token").GetString();
        Assert.Equal(43, bearer!.Length);
        var me = await ReadJson(await client.GetAsync("/api/auth/me", Token));
        Assert.True(me.GetProperty("authenticated").GetBoolean());
        Assert.True(JsonElement.DeepEquals(data.GetProperty("user"), me.GetProperty("user")));
        using var bearerClient = Client(app);
        bearerClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", bearer);

        foreach (var update in new object[] { new { isActive = false }, new { role = "operator" } })
        {
            using var blocked = await bearerClient.PatchAsJsonAsync($"/api/users/{id}", update, Token);
            Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
            Assert.Equal("LAST_ACTIVE_ADMIN", (await ReadJson(blocked)).GetProperty("code").GetString());
        }
        using var create = await bearerClient.PostAsJsonAsync("/api/users",
            new { username = "second-admin", password = "alternate-password", role = "admin" }, Token);
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var secondId = (await ReadJson(create)).GetProperty("id").GetInt64();
        using var deactivate = await bearerClient.PatchAsJsonAsync($"/api/users/{secondId}", new { isActive = false }, Token);
        Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        Assert.False((await ReadJson(deactivate)).GetProperty("isActive").GetBoolean());

        using var logout = await client.PostAsync("/api/auth/logout", null, Token);
        Assert.Equal(HttpStatusCode.NoContent, logout.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await bearerClient.GetAsync("/api/users", Token)).StatusCode);
        Assert.False((await ReadJson(await client.GetAsync("/api/auth/me", Token))).GetProperty("authenticated").GetBoolean());
        await Login(client, "admin", "admin123");
        var audit = await ReadJson(await client.GetAsync("/api/audit?action=auth.logout&actor=admin", Token));
        Assert.Equal("ok", Assert.Single(audit.GetProperty("items").EnumerateArray()).GetProperty("result").GetString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ProductionReadSettingProtectsEveryReadAndWebSocket(bool requireReadAuth)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_REQUIRE_AUTH_FOR_READ", requireReadAuth ? "true" : "false");
        using var client = Client(app);
        var reads = new[] { "/api/project", "/api/widgets", "/api/tags", "/api/tags/" + Status + "/refs",
            "/api/screens/main", "/api/diagnostics", "/api/assets/device.svg", "/api/history/" + Status,
            "/api/history?tagId=" + Status, "/api/trend-analysis?tagId=temperature&from=0&to=1", "/api/alarms" };
        foreach (var path in reads)
            Assert.Equal(requireReadAuth ? HttpStatusCode.Unauthorized : HttpStatusCode.OK,
                (await client.GetAsync(path, Token)).StatusCode);

        using var socket = new ClientWebSocket();
        if (requireReadAuth)
        {
            using var unauthenticated = new ClientWebSocket();
            unauthenticated.Options.CollectHttpResponseDetails = true;
            await Assert.ThrowsAsync<WebSocketException>(() => unauthenticated.ConnectAsync(WsUri(client), Token));
            Assert.Equal(HttpStatusCode.Unauthorized, unauthenticated.HttpStatusCode);
            using var login = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
            {
                Content = JsonContent.Create(new { username = "admin", password = ProductionPassword })
            };
            login.Headers.Add("X-Hmi-Return-Token", "1");
            using var response = await client.SendAsync(login, Token);
            response.EnsureSuccessStatusCode();
            socket.Options.SetRequestHeader("Authorization", "Bearer " + (await ReadJson(response)).GetProperty("token").GetString());
            foreach (var path in reads)
                Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(path, Token)).StatusCode);
        }
        await socket.ConnectAsync(WsUri(client), Token);
        await AssertSnapshots(socket, Token);
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", Token);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ProductionBootstrapsWithConfiguredOrGeneratedPassword(bool configured)
    {
        using var fixture = new SampleProject();
        var log = new BootstrapLog();
        for (var startup = 0; startup < 2; startup++)
        {
            var app = HmiApplication.Build([.. fixture.ServerArgs("production"),
                "--Logging:LogLevel:Hmi.Server.AuthService", "Warning"]);
            await using var running = new RunningApp(app);
            app.Configuration["HMI_ADMIN_PASSWORD"] = configured ? ProductionPassword : null;
            app.Services.GetRequiredService<ILoggerFactory>().AddProvider(log);
            await app.StartAsync(Token);
            using var client = Client(running);
            var password = ProductionPassword;
            if (configured) Assert.Empty(log.Passwords);
            else
            {
                password = Assert.Single(log.Passwords);
                Assert.Matches("^[A-Za-z0-9_-]{20}$", password);
            }
            var me = await ReadJson(await client.GetAsync("/api/auth/me", Token));
            Assert.False(me.TryGetProperty("devQuickAccounts", out _));
            foreach (var (username, weak) in new[] { ("admin", "admin123"), ("operator", "op123"),
                ("engineer", "eng123"), ("viewer", "view123") })
                Assert.Equal(HttpStatusCode.Unauthorized,
                    (await client.PostAsJsonAsync("/api/auth/login", new { username, password = weak }, Token)).StatusCode);
            await Login(client, "admin", password);
            Assert.Equal("admin", Assert.Single((await ReadJson(await client.GetAsync("/api/users", Token))).EnumerateArray())
                .GetProperty("username").GetString());
        }
    }

    [Theory]
    [InlineData(false, "admin")]
    [InlineData(true, "engineer")]
    [InlineData(true, "operator")]
    [InlineData(true, "viewer")]
    public async Task ProductionRejectsExistingDatabaseWithAnActiveDemoPassword(bool configured, string weakUser)
    {
        using var fixture = new SampleProject();
        var dev = HmiApplication.Build(fixture.ServerArgs("dev"));
        await using (var running = new RunningApp(dev))
        {
            dev.Configuration["HMI_ADMIN_PASSWORD"] = null;
            await dev.StartAsync(Token);
            using var client = Client(running);
            await Login(client, "admin", "admin123");
            var users = (await ReadJson(await client.GetAsync("/api/users", Token))).EnumerateArray().ToArray();
            Assert.Equal(4, users.Length);
            // Keep one demo credential in the database to verify all four account pairs independently.
            foreach (var user in users.Where(user => user.GetProperty("username").GetString() != weakUser)
                .OrderBy(user => user.GetProperty("username").GetString() == "admin"))
            {
                using var update = await client.PatchAsJsonAsync($"/api/users/{user.GetProperty("id").GetInt64()}",
                    new { password = ProductionPassword }, Token);
                update.EnsureSuccessStatusCode();
            }
        }

        var app = HmiApplication.Build(fixture.ServerArgs("production"));
        await using var production = new RunningApp(app);
        app.Configuration["HMI_ADMIN_PASSWORD"] = configured ? ProductionPassword : null;
        var refused = await Assert.ThrowsAsync<InvalidOperationException>(() => app.StartAsync(Token));
        Assert.Contains($"'{weakUser}' still uses a development demo password", refused.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("logout", true)]
    [InlineData("deactivate", true)]
    [InlineData("password", true)]
    [InlineData("role", true)]
    [InlineData("logout", false)]
    public async Task SessionRevocationClosesExistingSocketBeforeFurtherAlarmPush(string change, bool requireReadAuth)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_REQUIRE_AUTH_FOR_READ", requireReadAuth ? "true" : "false");
        using var admin = Client(app);
        var adminToken = await LoginForToken(admin, "admin", ProductionPassword);
        using var create = await admin.PostAsJsonAsync("/api/users",
            new { username = "viewer", password = "fixture-viewer-password", role = "viewer" }, Token);
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var viewerId = (await ReadJson(create)).GetProperty("id").GetInt64();
        using var viewer = Client(app);
        using var otherViewer = Client(app);
        var viewerToken = await LoginForToken(viewer, "viewer", "fixture-viewer-password");
        var otherToken = await LoginForToken(otherViewer, "viewer", "fixture-viewer-password");

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = deadline.Token;
        using var socket = new ClientWebSocket();
        using var otherSocket = new ClientWebSocket();
        using var adminSocket = new ClientWebSocket();
        await Connect(socket, viewerToken);
        await Connect(otherSocket, otherToken);
        await Connect(adminSocket, adminToken);

        if (change == "logout")
        {
            using var logout = await viewer.PostAsync("/api/auth/logout", null, ct);
            Assert.Equal(HttpStatusCode.NoContent, logout.StatusCode);
        }
        else
        {
            object update = change switch
            {
                "deactivate" => new { isActive = false },
                "password" => new { password = "replacement-viewer-password" },
                "role" => new { role = "operator" },
                _ => throw new ArgumentOutOfRangeException(nameof(change))
            };
            using var patched = await admin.PatchAsJsonAsync($"/api/users/{viewerId}", update, ct);
            patched.EnsureSuccessStatusCode();
        }

        // Trigger while the client still holds the old socket. The admin stream proves a new alarm was published.
        using var write = await admin.PostAsJsonAsync("/api/commands/write", new { tagId = Close, value = true, confirmed = true }, ct);
        write.EnsureSuccessStatusCode();
        await AssertRevoked(socket);
        if (change != "logout") await AssertRevoked(otherSocket);
        var alarm = await ReadAlarmFrame(adminSocket, "raised", ct);
        Assert.Equal(Status, alarm.GetProperty("tagId").GetString());
        if (change == "logout")
        {
            Assert.True(JsonElement.DeepEquals(alarm, await ReadAlarmFrame(otherSocket, "raised", ct)));
            await otherSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        }

        using var connection = fixture.OpenDatabase();
        using var count = connection.CreateCommand();
        count.CommandText = "SELECT COUNT(*) FROM user_sessions WHERE user_id=$id";
        count.Parameters.AddWithValue("$id", viewerId);
        Assert.Equal(change == "logout" ? 1L : 0L, count.ExecuteScalar());
        Assert.False((await ReadJson(await viewer.GetAsync("/api/auth/me", ct))).GetProperty("authenticated").GetBoolean());
        if (requireReadAuth)
        {
            using var read = await viewer.GetAsync("/api/project", ct);
            Assert.Equal(HttpStatusCode.Unauthorized, read.StatusCode);
            using var stale = new ClientWebSocket();
            stale.Options.CollectHttpResponseDetails = true;
            stale.Options.SetRequestHeader("Authorization", "Bearer " + viewerToken);
            await Assert.ThrowsAsync<WebSocketException>(() => stale.ConnectAsync(WsUri(viewer), ct));
            Assert.Equal(HttpStatusCode.Unauthorized, stale.HttpStatusCode);
        }
        await adminSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);

        async Task Connect(ClientWebSocket client, string token)
        {
            client.Options.SetRequestHeader("Authorization", "Bearer " + token);
            await client.ConnectAsync(WsUri(viewer), ct);
            Assert.Empty((await AssertSnapshots(client, ct)).EnumerateArray());
        }

        async Task AssertRevoked(ClientWebSocket client)
        {
            // The first frame after revocation must be the close, never a tag delta or the new alarm.
            var close = await client.ReceiveAsync(new ArraySegment<byte>(new byte[4096]), ct);
            Assert.Equal(WebSocketMessageType.Close, close.MessageType);
            Assert.Equal(WebSocketCloseStatus.PolicyViolation, close.CloseStatus);
            await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        }
    }

    [Fact]
    public async Task NaturalSessionExpiryClosesExistingSocketBeforeFurtherAlarmPush()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_REQUIRE_AUTH_FOR_READ", "true");
        using var admin = Client(app);
        var adminToken = await LoginForToken(admin, "admin", ProductionPassword);
        using var create = await admin.PostAsJsonAsync("/api/users",
            new { username = "viewer", password = "fixture-viewer-password", role = "viewer" }, Token);
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        using var viewer = Client(app);
        var viewerToken = await LoginForToken(viewer, "viewer", "fixture-viewer-password");

        var expiryMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 600;
        using (var connection = fixture.OpenDatabase())
        using (var shorten = connection.CreateCommand())
        {
            shorten.CommandText = "UPDATE user_sessions SET expires_at_ms=$exp WHERE token_hash=$hash";
            shorten.Parameters.AddWithValue("$exp", expiryMs);
            shorten.Parameters.AddWithValue("$hash", SessionToken.Hash(viewerToken));
            Assert.Equal(1, shorten.ExecuteNonQuery());
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = deadline.Token;
        using var socket = new ClientWebSocket();
        using var adminSocket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Authorization", "Bearer " + viewerToken);
        await socket.ConnectAsync(WsUri(viewer), ct);
        Assert.Empty((await AssertSnapshots(socket, ct)).EnumerateArray());
        adminSocket.Options.SetRequestHeader("Authorization", "Bearer " + adminToken);
        await adminSocket.ConnectAsync(WsUri(admin), ct);
        Assert.Empty((await AssertSnapshots(adminSocket, ct)).EnumerateArray());

        // Wait until the session naturally expires and HTTP rejects the token with 401.
        while (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() <= expiryMs + 50)
            await Task.Delay(50, ct);
        using var read = await viewer.GetAsync("/api/project", ct);
        Assert.Equal(HttpStatusCode.Unauthorized, read.StatusCode);

        // Trigger a fresh alarm after expiry; the expired socket must receive PolicyViolation close, never the alarm.
        using var write = await admin.PostAsJsonAsync("/api/commands/write",
            new { tagId = Close, value = true, confirmed = true }, ct);
        write.EnsureSuccessStatusCode();
        var close = await socket.ReceiveAsync(new ArraySegment<byte>(new byte[4096]), ct);
        Assert.Equal(WebSocketMessageType.Close, close.MessageType);
        Assert.Equal(WebSocketCloseStatus.PolicyViolation, close.CloseStatus);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);

        var alarm = await ReadAlarmFrame(adminSocket, "raised", ct);
        Assert.Equal(Status, alarm.GetProperty("tagId").GetString());
        await adminSocket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }

    [Fact]
    public async Task BackgroundHistoryAndAlarmFramesWorkThroughRealKestrel()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        var temperature = catalog.Tags.Single(tag => tag.Id == "temperature");
        fixture.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags, temperature with { Id = "2AH.U", InitialQuality = "good", InitialValue = ToJson(50) },
                temperature with { Id = "2AH U/%点", InitialQuality = "good", InitialValue = ToJson(50) }]
        });
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = deadline.Token;

        foreach (var (path, id) in new[] { ("2AH.U", "2AH.U"), ("2AH%2EU", "2AH.U"),
            ("2AH%20U%2F%25%E7%82%B9", "2AH U/%点") })
        {
            JsonElement history;
            do
            {
                using var response = await client.GetAsync($"/api/history/{path}?maxPoints=4", ct);
                response.EnsureSuccessStatusCode();
                history = await ReadJson(response);
                if (history.GetProperty("points").GetArrayLength() == 0) await Task.Delay(50, ct);
            }
            while (history.GetProperty("points").GetArrayLength() == 0);
            Assert.Equal(id, history.GetProperty("tagId").GetString());
            Assert.Equal(50, Assert.Single(history.GetProperty("points").EnumerateArray()).GetProperty("value").GetDouble());
            Assert.Equal(80, history.GetProperty("alarm").GetProperty("h").GetDouble());
        }

        // The analog delay expires while there are no connected WebSockets.
        using var analog = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = "2AH.U", value = 85 }, ct);
        analog.EnsureSuccessStatusCode();
        JsonElement active;
        do
        {
            using var response = await client.GetAsync("/api/alarms?scope=active&tagId=2AH.U", ct);
            response.EnsureSuccessStatusCode();
            active = (await ReadJson(response)).GetProperty("alarms");
            if (active.GetArrayLength() == 0) await Task.Delay(75, ct);
        }
        while (active.GetArrayLength() == 0);
        var analogId = Assert.Single(active.EnumerateArray()).GetProperty("id").GetInt64();

        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(WsUri(client), ct);
        Assert.Equal(analogId, Assert.Single((await AssertSnapshots(socket, ct)).EnumerateArray()).GetProperty("id").GetInt64());
        using var trigger = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = true }, ct);
        trigger.EnsureSuccessStatusCode();
        var raised = await ReadAlarmFrame(socket, "raised", ct);
        Assert.Equal("active_unack", raised.GetProperty("state").GetString());
        Assert.Equal(Status, raised.GetProperty("tagId").GetString());
        var idRaised = raised.GetProperty("id").GetInt64();
        using var ack = await client.PostAsync($"/api/alarms/{idRaised}/ack", null, ct);
        ack.EnsureSuccessStatusCode();
        var confirmed = await ReadAlarmFrame(socket, "updated", ct);
        Assert.True(JsonElement.DeepEquals(confirmed, (await ReadJson(ack)).GetProperty("alarm")));
        Assert.Equal("active_ack", confirmed.GetProperty("state").GetString());
        Assert.Equal("engineer", confirmed.GetProperty("ackedBy").GetString());

        using var recover = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = false }, ct);
        recover.EnsureSuccessStatusCode();
        Assert.Equal(idRaised, (await ReadAlarmFrame(socket, "cleared", ct)).GetProperty("id").GetInt64());
        var historyResult = await ReadJson(await client.GetAsync($"/api/alarms?scope=history&tagId={Status}&priority=critical", ct));
        Assert.Equal("cleared", Assert.Single(historyResult.GetProperty("alarms").EnumerateArray()).GetProperty("state").GetString());
        var audit = await ReadJson(await client.GetAsync("/api/audit?action=alarm.ack&actor=engineer", ct));
        Assert.Equal(Status, Assert.Single(audit.GetProperty("items").EnumerateArray()).GetProperty("tagId").GetString());
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }

    [Fact]
    public async Task HistoryQuerySupportsDotIdsAndRequiresBudgetForEndpointsAndExtrema()
    {
        using var fixture = new SampleProject();
        fixture.Edit(TagsFile, doc =>
        {
            foreach (var id in new[] { ".", ".." })
                doc["tags"]!.AsArray().Add(JsonSerializer.SerializeToNode(
                    new TagDefinition(id, id, "float64", "ro", "sim"), HmiJson.Options));
        });
        Assert.True(fixture.Load().Report.Valid);
        var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        await using var running = new RunningApp(app);
        var store = app.Services.GetRequiredService<IHistorianStore>();
        int[] values = [0, 100, -80, 0];
        await store.AppendBatchAsync([.. new[] { ".", ".." }.SelectMany(id =>
            values.Select((value, index) => new TagRuntimeValue(id, ToJson(value), "good", 100 + index)))], Token);
        await app.StartAsync(Token);
        using var client = Client(running);

        foreach (var id in new[] { ".", ".." })
        {
            var uri = $"/api/history?tagId={Uri.EscapeDataString(id)}&from=100&to=103&maxPoints=";
            foreach (var limit in new[] { 2, 3 })
            {
                using var invalid = await client.GetAsync(uri + limit, Token);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                Assert.Equal("INVALID_HISTORY_QUERY", (await ReadJson(invalid)).GetProperty("code").GetString());
            }
            using var response = await client.GetAsync(uri + "4", Token);
            response.EnsureSuccessStatusCode();
            var history = await ReadJson(response);
            Assert.Equal(id, history.GetProperty("tagId").GetString());
            var points = history.GetProperty("points").EnumerateArray().ToArray();
            Assert.Equal(values.Select(value => (double)value), points.Select(point => point.GetProperty("value").GetDouble()));
            Assert.Equal(new long[] { 100, 101, 102, 103 }, points.Select(point => point.GetProperty("tsMs").GetInt64()));
        }
        using var invalidPath = await client.GetAsync($"/api/history/{Status}?maxPoints=3", Token);
        Assert.Equal(HttpStatusCode.BadRequest, invalidPath.StatusCode);
        Assert.Equal("INVALID_HISTORY_QUERY", (await ReadJson(invalidPath)).GetProperty("code").GetString());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DisablingAlarmThroughTagsRetiresOldEventAndReenablingRaisesNewId(bool acknowledged)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = deadline.Token;
        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(WsUri(client), ct);
        await AssertSnapshots(socket, ct);

        await SetStatus(true);
        var first = await ReadAlarmFrame(socket, "raised", ct);
        Assert.Equal("active_unack", first.GetProperty("state").GetString());
        var oldId = first.GetProperty("id").GetInt64();
        if (acknowledged)
        {
            using var ack = await client.PostAsync($"/api/alarms/{oldId}/ack", null, ct);
            ack.EnsureSuccessStatusCode();
            Assert.Equal("active_ack", (await ReadAlarmFrame(socket, "updated", ct)).GetProperty("state").GetString());
        }
        await SaveEnabled(false);
        var retired = await ReadAlarmFrame(socket, acknowledged ? "cleared" : "updated", ct);
        Assert.Equal(oldId, retired.GetProperty("id").GetInt64());
        Assert.Equal(acknowledged ? "cleared" : "returned_unack", retired.GetProperty("state").GetString());
        Assert.True(retired.GetProperty("returnedAtMs").GetInt64() >= first.GetProperty("raisedAtMs").GetInt64());

        await SetStatus(false);
        await SetStatus(true);
        using var disabledHistory = await client.GetAsync($"/api/alarms?scope=history&tagId={Status}", ct);
        Assert.True(JsonElement.DeepEquals(retired,
            Assert.Single((await ReadJson(disabledHistory)).GetProperty("alarms").EnumerateArray())));

        await SaveEnabled(true);
        var next = await ReadAlarmFrame(socket, "raised", ct);
        Assert.Equal("active_unack", next.GetProperty("state").GetString());
        Assert.NotEqual(oldId, next.GetProperty("id").GetInt64());
        using var history = await client.GetAsync($"/api/alarms?scope=history&tagId={Status}", ct);
        var records = (await ReadJson(history)).GetProperty("alarms").EnumerateArray().ToArray();
        Assert.Equal(2, records.Length);
        Assert.Contains(records, item => JsonElement.DeepEquals(item, retired));
        Assert.Contains(records, item => JsonElement.DeepEquals(item, next));
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);

        async Task SaveEnabled(bool enabled)
        {
            var catalog = fixture.Snapshot().Tags;
            var body = JsonNode.Parse(catalog.Bytes)!.AsObject();
            body["tags"]!.AsArray().Single(tag => tag!["id"]!.GetValue<string>() == Status)!["alarm"]!["enabled"] = enabled;
            using var saved = await SendPut(client, "/api/tags", body, catalog.Etag);
            saved.EnsureSuccessStatusCode();
        }

        async Task SetStatus(bool value)
        {
            using var result = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value }, ct);
            result.EnsureSuccessStatusCode();
        }
    }

    [Fact]
    public async Task TagsEtagRejectsStaleEditsAndReferencedDeletionAndBroadcastsOnce()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var before = fixture.Snapshot().Tags;
        using var original = await client.GetAsync("/api/tags", Token);
        Assert.Equal($"\"{before.Etag}\"", original.Headers.ETag!.Tag);
        var body = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        Assert.True(body.Remove("values"));
        Assert.Equal(original.Headers.ETag.Tag, body["tagsEtag"]!.GetValue<string>());
        Assert.True(body.Remove("tagsEtag"));

        var deletion = (JsonObject)body.DeepClone();
        deletion["tags"]!.AsArray().RemoveAt(0);
        using var blocked = await SendPut(client, "/api/tags", deletion, original.Headers.ETag.Tag);
        Assert.Equal(HttpStatusCode.BadRequest, blocked.StatusCode);
        Assert.Contains((await ReadJson(blocked)).GetProperty("diagnostics").EnumerateArray(), diagnostic =>
            diagnostic.GetProperty("code").GetString() == "HMI006" &&
            diagnostic.GetProperty("message").GetString()!.Contains(Status, StringComparison.Ordinal));
        Assert.Equal(before.Bytes, File.ReadAllBytes(fixture.PathFor(TagsFile)));

        using var socket = new ClientWebSocket();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        await socket.ConnectAsync(WsUri(client), deadline.Token);
        await AssertSnapshots(socket, deadline.Token);
        body["tags"]![0]!["name"] = "Saved tag name";
        using var saved = await SendPut(client, "/api/tags", body, original.Headers.ETag.Tag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var nextEtag = fixture.Snapshot().Tags.Etag;
        Assert.NotEqual(before.Etag, nextEtag);
        Assert.Equal($"\"{nextEtag}\"", saved.Headers.ETag!.Tag);
        var updated = await Frame(socket, deadline.Token);
        Assert.Equal("project_reloaded", updated.GetProperty("type").GetString());
        Assert.Equal("tags", updated.GetProperty("payload").GetProperty("scope").GetString());
        Assert.Equal(nextEtag, updated.GetProperty("payload").GetProperty("etag").GetString());

        body["tags"]![0]!["name"] = "Stale edit";
        using var stale = await SendPut(client, "/api/tags", body, before.Etag);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        Assert.Equal(nextEtag, (await ReadJson(stale)).GetProperty("currentEtag").GetString());
        Assert.Equal("Saved tag name", fixture.Snapshot().Tags.Data.Tags[0].Name);
        var audit = await ReadJson(await client.GetAsync("/api/audit?action=tags.save", Token));
        Assert.Equal("engineer", Assert.Single(audit.GetProperty("items").EnumerateArray()).GetProperty("actor").GetString());
        // The next broadcast must be the deliberate external edit, without any automatic echo of the save.
        await Task.Delay(400, deadline.Token);
        fixture.Edit(TagsFile, doc => doc["tags"]![0]!["name"] = "External edit");
        var reloaded = await Frame(socket, deadline.Token);
        Assert.Equal("project_reloaded", reloaded.GetProperty("type").GetString());
        Assert.Equal("tags", reloaded.GetProperty("payload").GetProperty("scope").GetString());
        Assert.Equal(fixture.Snapshot().Tags.Etag, reloaded.GetProperty("payload").GetProperty("etag").GetString());
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", deadline.Token);
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.bak"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ProjectEditRollsBackOnSqliteAuditFailureAndRecordsAiApplyOnRetry(bool tags)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var route = tags ? "/api/tags" : "/api/screens/main";
        var file = fixture.PathFor(tags ? TagsFile : ScreenFile);
        var original = File.ReadAllBytes(file);
        var etag = ProjectLoader.Hash(original);
        var body = JsonNode.Parse(original)!.AsObject();
        if (tags) body["tags"]![0]!["name"] = "AI tag edit";
        else body["title"] = "AI screen edit";
        fixture.ExecuteSql("""
            CREATE TRIGGER fail_save_audit BEFORE INSERT ON audit_logs
            WHEN NEW.action='ai.apply' BEGIN SELECT RAISE(ABORT, 'test save audit failure'); END;
            """);
        using var failed = await SendPut(client, route, body, etag, "ai.apply");
        Assert.Equal(HttpStatusCode.InternalServerError, failed.StatusCode);
        Assert.Equal("AUDIT_WRITE_FAILED", (await ReadJson(failed)).GetProperty("code").GetString());
        Assert.Equal(original, File.ReadAllBytes(file));
        using var readback = await client.GetAsync(route, Token);
        Assert.Equal($"\"{etag}\"", readback.Headers.ETag!.Tag);
        Assert.Empty(Directory.EnumerateFiles(Path.GetDirectoryName(file)!, "*.bak"));
        fixture.ExecuteSql("DROP TRIGGER fail_save_audit;");
        using var saved = await SendPut(client, route, body, etag, "ai.apply");
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var audit = await ReadJson(await client.GetAsync("/api/audit?action=ai.apply", Token));
        var entry = Assert.Single(audit.GetProperty("items").EnumerateArray());
        Assert.Equal("engineer", entry.GetProperty("actor").GetString());
        Assert.Equal(tags ? "tags.save" : "screen.save", entry.GetProperty("reason").GetString());
        Assert.Equal(etag, entry.GetProperty("oldValue").GetString());
        Assert.Equal(ProjectLoader.Hash(File.ReadAllBytes(file)), entry.GetProperty("newValue").GetString());
    }

    [Theory(Skip = "Windows file sharing and byte-range locking semantics", SkipUnless = nameof(IsWindows), SkipType = typeof(ApiTests))]
    [InlineData("writer")]
    [InlineData("reader")]
    [InlineData("beyond-eof")]
    [SupportedOSPlatform("windows")]
    public async Task TagSaveRespectsWindowsFileLocksAndCanBeRetried(string kind)
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var path = fixture.PathFor(TagsFile);
        var original = File.ReadAllBytes(path);
        var etag = ProjectLoader.Hash(original);
        var body = JsonNode.Parse(original)!.AsObject();
        const int expansion = 128 * 1024;
        body["tags"]![0]!["name"] = kind == "beyond-eof" ? new string('x', 2 * expansion) : "Edited tag";
        using (var other = kind == "writer"
            ? new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read)
            : new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            if (kind != "writer") other.Lock(kind == "beyond-eof" ? expansion : 0, 1);
            using var blocked = await SendPut(client, "/api/tags", body, etag);
            Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
            Assert.Equal("REVISION_CONFLICT", (await ReadJson(blocked)).GetProperty("code").GetString());
        }
        Assert.Equal(original, File.ReadAllBytes(path));
        Assert.Empty(Directory.EnumerateFiles(fixture.Root, "*.bak"));
        using var retried = await SendPut(client, "/api/tags", body, etag);
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        Assert.Equal(await retried.Content.ReadAsByteArrayAsync(Token), File.ReadAllBytes(path));
    }

    private static Uri WsUri(HttpClient client) => new UriBuilder(client.BaseAddress!) { Scheme = "ws", Path = "/ws" }.Uri;

    private static async Task<string> LoginForToken(HttpClient client, string username, string password)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
        {
            Content = JsonContent.Create(new { username, password })
        };
        request.Headers.Add("X-Hmi-Return-Token", "1");
        using var response = await client.SendAsync(request, Token);
        response.EnsureSuccessStatusCode();
        var token = (await ReadJson(response)).GetProperty("token").GetString()!;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return token;
    }

    private static async Task<JsonElement> ReadAlarmFrame(ClientWebSocket socket, string change, CancellationToken ct)
    {
        JsonElement frame;
        do { frame = await Frame(socket, ct); } while (frame.GetProperty("type").GetString() != "alarm_event");
        var payload = frame.GetProperty("payload");
        Assert.Equal(change, payload.GetProperty("event").GetString());
        return payload.GetProperty("alarm");
    }

    private static async Task<JsonElement> AssertSnapshots(ClientWebSocket socket, CancellationToken ct)
    {
        Assert.Equal("tag_snapshot", (await Frame(socket, ct)).GetProperty("type").GetString());
        var alarms = await Frame(socket, ct);
        Assert.Equal("alarm_snapshot", alarms.GetProperty("type").GetString());
        return alarms.GetProperty("payload").GetProperty("alarms");
    }

    private static async Task<HttpResponseMessage> SendPut<T>(HttpClient client, string path, T body, string etag,
        string? action = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, path) { Content = JsonContent.Create(body) };
        request.Headers.TryAddWithoutValidation("If-Match", etag);
        if (action is not null) request.Headers.Add("X-Hmi-Action", action);
        return await client.SendAsync(request, Token);
    }

    private sealed class BootstrapLog : ILoggerProvider, ILogger
    {
        public List<string> Passwords { get; } = [];
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => logLevel == LogLevel.Warning;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (state is not IEnumerable<KeyValuePair<string, object?>> fields) return;
            foreach (var field in fields)
                if (field.Key == "BootstrapPassword" && field.Value is string password) Passwords.Add(password);
        }
    }
}
