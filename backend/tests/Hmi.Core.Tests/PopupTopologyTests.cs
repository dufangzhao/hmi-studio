using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Server;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class PopupTopologyTests
{
    private const string Popup = "popup-feeders";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static void Setup(SampleProject f, params string[] ids)
    {
        var p = f.Snapshot();
        foreach (var id in ids) f.Save($"screens/{id}.json", Screen with { Id = id });
        f.Save("project.json", p.Project.Data with
        {
            Screens = [.. p.Project.Data.Screens, .. ids.Select(id => new ScreenIndex(id, id, $"screens/{id}.json", "popup"))]
        });
        var tags = p.Tags.Data.Tags.Select(t => t.Id == Status
            ? t with { Derived = new("allTrue", ["km1", "km2"]), Alarm = null } : t);
        f.Save("tags.json", p.Tags.Data with
        {
            Tags = [.. tags, new("km1", "KM1", "bool", "ro", "sim", InitialValue: ToJson(true)),
                new("km2", "KM2", "bool", "ro", "sim", InitialValue: ToJson(false))]
        });
        Assert.True(f.Load().Report.Valid);
    }

    private static async Task Connect(ClientWebSocket socket, HttpClient client, CancellationToken ct)
    {
        await Login(client, "engineer", "eng123");
        await socket.ConnectAsync(new UriBuilder(client.BaseAddress!) { Scheme = "ws", Path = "/ws" }.Uri, ct);
        var initial = await Frame(socket, ct);
        Assert.Equal("tag_snapshot", initial.GetProperty("type").GetString());
        Assert.False(initial.GetProperty("payload").GetProperty("values").GetProperty(Status).GetProperty("value").GetBoolean());
        Assert.Equal("alarm_snapshot", (await Frame(socket, ct)).GetProperty("type").GetString());
    }

    private static Task Send(ClientWebSocket socket, object request, CancellationToken ct) =>
        socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(request)),
            WebSocketMessageType.Text, true, ct);

    private static void Topology(JsonElement frame, string id, string state, bool flat = false)
    {
        Assert.Equal(flat ? "topology" : "topology_state", frame.GetProperty("type").GetString());
        var body = flat ? frame : frame.GetProperty("payload");
        Assert.Equal(id, body.GetProperty("screenId").GetString());
        Assert.Equal(state, body.GetProperty("ports").GetProperty("qf:bottom").GetString());
        Assert.Equal(state, body.GetProperty("nodes").GetProperty("bus").GetString());
        Assert.Equal(state, body.GetProperty("edges").GetProperty("down").GetString());
    }

    [Theory]
    [InlineData("subscribe_screen", false)]
    [InlineData("subscribe", true)]
    public async Task BothScreensSeeDerivedStatusAndUnsubscribeStopsOnlyThePopup(string type, bool flat)
    {
        using var f = new SampleProject();
        Setup(f, Popup, "other");
        await using var app = await Start(f);
        using var client = Client(app);
        using var socket = new ClientWebSocket();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        var ct = timeout.Token;
        await Connect(socket, client, ct);
        await Send(socket, new { type, screenId = "main", auxScreenIds = new[] { "missing", Popup, "main", Popup } }, ct);
        Topology(await Frame(socket, ct), "main", "deenergized", flat);
        Topology(await Frame(socket, ct), Popup, "deenergized", flat);

        async Task Change(string quality, JsonValueKind expected)
        {
            using var response = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = "km2", value = true, quality }, ct);
            response.EnsureSuccessStatusCode();
            var delta = await Frame(socket, ct);
            Assert.Equal("tag_delta", delta.GetProperty("type").GetString());
            var status = Assert.Single(delta.GetProperty("payload").GetProperty("changes").EnumerateArray(),
                v => v.GetProperty("id").GetString() == Status);
            Assert.Equal(expected, status.GetProperty("value").ValueKind);
        }
        await Send(socket, new { type = "subscribe_aux", screenId = Popup }, ct);
        await Change("simulated", JsonValueKind.True);
        Topology(await Frame(socket, ct), "main", "energized", flat);
        Topology(await Frame(socket, ct), Popup, "energized", flat);

        // The next popup's first state confirms that the server processed the unsubscribe.
        await Send(socket, new { type = "unsubscribe_aux", screenId = Popup }, ct);
        await Send(socket, new { type = "subscribe_aux", screenId = "other" }, ct);
        Topology(await Frame(socket, ct), "other", "energized", flat);
        await Change("bad", JsonValueKind.Null);
        Topology(await Frame(socket, ct), "main", "unknown", flat);
        Topology(await Frame(socket, ct), "other", "unknown", flat);
        await Send(socket, new { type = "subscribe_aux", screenId = Popup }, ct);
        Topology(await Frame(socket, ct), Popup, "unknown", flat);
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }

    [Fact]
    public async Task ReorderingSimulationValuesOrRemovingAPopupDoesNotPublishNewSamples()
    {
        using var f = new SampleProject();
        Setup(f, Popup);
        f.Edit("project.json", p => p["simulationValues"] = new JsonObject { ["km1"] = true, ["km2"] = false });
        await using var app = HmiApplication.Build(f.ServerArgs("dev"));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var before = (await session.CaptureAsync(true)).Values!;
        f.Edit("project.json", p =>
        {
            p["screens"]!.AsArray().RemoveAt(1);
            p["simulationValues"] = new JsonObject { ["km2"] = false, ["km1"] = true };
        });
        await session.ReloadAsync();
        var after = (await session.CaptureAsync(true)).Values!;
        Assert.Same(before[Status], after[Status]);
        Assert.Same(before["km2"], after["km2"]);

        f.Edit("project.json", p => p["simulationValues"]!["km2"] = true);
        await session.ReloadAsync();
        Assert.True((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
        f.Edit("project.json", p => p.Remove("simulationValues"));
        await session.ReloadAsync();
        Assert.False((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
    }

    [Fact]
    public async Task LimitCountsOnlyExistingDistinctScreensAndReloadFreesRemovedSlots()
    {
        using var f = new SampleProject();
        var ids = Enumerable.Range(1, 9).Select(i => $"pop{i}").ToArray();
        Setup(f, ids);
        await using var app = await Start(f);
        using var client = Client(app);
        using var socket = new ClientWebSocket();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        var ct = timeout.Token;
        await Connect(socket, client, ct);
        await Send(socket, new { type = "subscribe_screen", screenId = "main",
            auxScreenIds = new[] { "missing", "main", "pop1" }.Concat(ids) }, ct);
        Topology(await Frame(socket, ct), "main", "deenergized");
        foreach (var id in ids.Take(8)) Topology(await Frame(socket, ct), id, "deenergized");
        await Send(socket, new { type = "subscribe_aux", screenId = "pop9" }, ct);
        f.Edit("project.json", root => root["screens"]!.AsArray().RemoveAt(1));
        var reload = await Frame(socket, ct);
        Assert.Equal("project_reloaded", reload.GetProperty("type").GetString());
        Assert.Equal("project", reload.GetProperty("payload").GetProperty("scope").GetString());
        await Send(socket, new { type = "subscribe_aux", screenId = "pop9" }, ct);
        Topology(await Frame(socket, ct), "pop9", "deenergized");
        f.Edit("screens/pop9.json", root =>
        {
            root["nodes"]![1]!["tagBindings"]!["status"] = "km1";
            root["revision"] = Screen.Revision + 1;
        });
        // A queued 100 ms tick may see the new snapshot before the reload notice is dequeued.
        var frames = new[] { await Frame(socket, ct), await Frame(socket, ct) };
        var changed = Assert.Single(frames, v => v.GetProperty("type").GetString() == "project_reloaded");
        Assert.Equal("pop9", changed.GetProperty("payload").GetProperty("screenId").GetString());
        Topology(Assert.Single(frames, v => v.GetProperty("type").GetString() == "topology_state"), "pop9", "energized");
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }
}
