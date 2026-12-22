using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class WorkspaceRuntimeTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task SocketValuesAlarmsAndAuditsStayWithTheSelectedProject()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var owner = Client(app);
        using var other = Client(app);
        using var socket = new ClientWebSocket();
        using var denied = new ClientWebSocket();
        await SignIn(owner, socket, "engineer", "eng123");
        await SignIn(other, denied, "admin", "admin123");
        var id = await Create(owner);
        var query = "?workspace=" + id;
        using var change = await owner.PostAsJsonAsync("/api/simulator/set" + query,
            new { tagId = SampleProject.Status, value = true }, Token);
        change.EnsureSuccessStatusCode();
        var uri = new UriBuilder(app.Address) { Scheme = "ws", Path = "/ws", Query = query }.Uri;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        await Assert.ThrowsAsync<WebSocketException>(() => denied.ConnectAsync(uri, deadline.Token));
        await socket.ConnectAsync(uri, deadline.Token);
        var first = await Frame(socket, deadline.Token);
        Assert.True(first.GetProperty("payload").GetProperty("values").GetProperty(SampleProject.Status).GetProperty("value").GetBoolean());
        var alarm = await Frame(socket, deadline.Token);
        Assert.NotEmpty(alarm.GetProperty("payload").GetProperty("alarms").EnumerateArray());
        using var hostTags = await owner.GetAsync("/api/tags", Token);
        Assert.False((await ReadJson(hostTags)).GetProperty("values").GetProperty(SampleProject.Status).GetProperty("value").GetBoolean());
        using var hostAlarms = await owner.GetAsync("/api/alarms", Token);
        Assert.Empty((await ReadJson(hostAlarms)).GetProperty("alarms").EnumerateArray());
        using var audit = await owner.GetAsync("/api/audit" + query, Token);
        Assert.Contains((await ReadJson(audit)).GetProperty("items").EnumerateArray(),
            entry => entry.GetProperty("action").GetString() == "workspace.create");
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", deadline.Token);
    }

    [Fact]
    public async Task ProductionNeedsOptInAndOnlyThePersonalSimulationDraftCanBeEdited()
    {
        using var fixture = new SampleProject();
        await using (var disabled = await Start(fixture, "production"))
        {
            using var client = Client(disabled);
            await Login(client, "admin", ProductionPassword);
            using var list = await client.GetAsync("/api/workspaces", Token);
            Assert.Equal(HttpStatusCode.Forbidden, list.StatusCode);
        }

        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_WORKSPACE_ROOT", fixture.PathFor("private"));
        using var owner = Client(app);
        await Login(owner, "admin", ProductionPassword);
        var id = await Create(owner);
        var suffix = "?workspace=" + id;
        var sample = new { tagId = SampleProject.Status, value = true };
        using var hostSet = await owner.PostAsJsonAsync("/api/simulator/set", sample, Token);
        Assert.Equal(HttpStatusCode.Forbidden, hostSet.StatusCode);
        using var draftSet = await owner.PostAsJsonAsync("/api/simulator/set" + suffix, sample, Token);
        draftSet.EnsureSuccessStatusCode();
        using var ads = await owner.PostAsJsonAsync("/api/ads/test" + suffix, new { }, Token);
        Assert.Equal(HttpStatusCode.Forbidden, ads.StatusCode);
        using var ai = await owner.GetAsync("/api/ai/config" + suffix, Token);
        Assert.False(ai.IsSuccessStatusCode);
        using var project = await owner.GetAsync("/api/project" + suffix, Token);
        var model = (await project.Content.ReadFromJsonAsync<JsonObject>(Token))!["project"]!;
        model["dataSourceMode"] = "live";
        using var change = new HttpRequestMessage(HttpMethod.Put, "/api/project" + suffix) { Content = JsonContent.Create(model) };
        change.Headers.IfMatch.Add(project.Headers.ETag!);
        using var rejected = await owner.SendAsync(change, Token);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        using var duplicate = await owner.GetAsync("/api/project" + suffix + "&workspace=" + id, Token);
        Assert.False(duplicate.IsSuccessStatusCode);
    }

    [Fact]
    public async Task DuplicatingNumberedCardsRetargetsTitlesAndRejectsMissingSignals()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", tags =>
        {
            var list = tags["tags"]!.AsArray();
            foreach (var prefix in new[] { "WT01", "WT02" })
                list.Add(new JsonObject { ["id"] = prefix + ".U", ["name"] = prefix, ["dataType"] = "float64",
                    ["deviceId"] = "sim", ["access"] = "ro" });
        });
        fixture.Edit(SampleProject.ScreenFile, screen =>
        {
            var image = screen["nodes"]![3]!;
            image["tagBindings"]!["temp1"] = "WT01.U";
            image["props"]!["title"] = "1# 风机 · 35 kV";
        });
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var project = await client.GetAsync("/api/project", Token);
        async Task<HttpResponseMessage> Duplicate(string prefix)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/screens/main/duplicate")
            {
                Content = JsonContent.Create(new { newId = "second", newTitle = "副本", prefixReplace = new { from = "WT01.", to = prefix } })
            };
            request.Headers.IfMatch.Add(project.Headers.ETag!);
            return await client.SendAsync(request, Token);
        }
        using var unknown = await Duplicate("WT99.");
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        Assert.False(File.Exists(fixture.PathFor("screens/second.json")));
        using var result = await Duplicate("WT02.");
        Assert.Equal(HttpStatusCode.Created, result.StatusCode);
        var copy = (await ReadJson(result)).GetProperty("screen").GetProperty("nodes")[3];
        Assert.Equal("WT02.U", copy.GetProperty("tagBindings").GetProperty("temp1").GetString());
        Assert.Equal("2# 风机 · 35 kV", copy.GetProperty("props").GetProperty("title").GetString());
    }

    private static async Task<string> Create(HttpClient owner)
    {
        using var response = await owner.PostAsJsonAsync("/api/workspaces", new { name = "测试工程", template = "current" }, Token);
        response.EnsureSuccessStatusCode();
        return (await ReadJson(response)).GetProperty("id").GetString()!;
    }

    private static async Task SignIn(HttpClient client, ClientWebSocket socket, string username, string password)
    {
        using var login = new HttpRequestMessage(HttpMethod.Post, "/api/auth/login")
            { Content = JsonContent.Create(new { username, password }) };
        login.Headers.Add("X-Hmi-Return-Token", "1");
        using var response = await client.SendAsync(login, Token);
        response.EnsureSuccessStatusCode();
        socket.Options.SetRequestHeader("Authorization", "Bearer " + (await ReadJson(response)).GetProperty("token").GetString());
    }
}
