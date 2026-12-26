using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Runtime;
using Hmi.Runtime.S7;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ElectricalProjectTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void BrandingAcceptsOptionalFieldsAndUsesTheProjectAssetDirectory()
    {
        using var fixture = new SampleProject();
        var logo = new ProjectBranding("试验站", "", "assets/device.svg", true);
        fixture.Save("project.json", fixture.Snapshot().Project.Data with { Branding = logo });
        Assert.True(fixture.Load().Report.Valid);
        Assert.Equal(logo, fixture.Snapshot().Project.Data.Branding);
        fixture.Edit("project.json", j => j["branding"]!["logo"] = "device.svg");
        Assert.True(fixture.Load().Report.Valid);
        foreach (var invalid in new[] { "assets/missing.svg", "../project.json", "assets/../project.json",
                     fixture.PathFor("assets/device.svg") })
        {
            fixture.Edit("project.json", j => j["branding"]!["logo"] = invalid);
            Assert.Contains(fixture.Load().Report.Diagnostics, d =>
                d is { Code: "HMI012", Severity: "error", Path: "/branding/logo", File: "project.json" });
        }
    }

    [Theory]
    [InlineData("""{"title":""}""")]
    [InlineData("""{"logo":""}""")]
    [InlineData("""{"extra":false}""")]
    [InlineData("""{"hidePlatformBrand":1}""")]
    public void BrandingRejectsInvalidProperties(string json)
    {
        using var fixture = new SampleProject();
        fixture.Edit("project.json", j => j["branding"] = JsonNode.Parse(json));
        Assert.Null(fixture.Load().Snapshot);
    }

    [Theory]
    [InlineData("mechanical")]
    [InlineData("signal")]
    public void NonElectricalEdgesNeverEnergizeTheOtherEndpoint(string kind)
    {
        using var fixture = new SampleProject();
        fixture.Edit(ScreenFile, j => j["edges"]![0]!["kind"] = kind);
        var project = fixture.Snapshot();
        var state = new TopologySolver().Solve(project.Screens["main"].Data, project.Widgets.Data,
            new Dictionary<string, TagRuntimeValue> { [Status] = Value(Status, true) });
        Assert.Equal("energized", state.Nodes["source"]);
        Assert.Equal("deenergized", state.Nodes["qf"]);
        Assert.Equal("deenergized", state.Edges["up"]);
        Assert.Equal("deenergized", state.Edges["down"]);
    }

    private static readonly string ManifestFile = FindManifestFile();
    private static readonly WidgetBundle Library = ProjectLoader.Parse<WidgetBundle>(File.ReadAllBytes(ManifestFile), ManifestFile).Data;
    private static readonly WidgetBundle Electrical = Bundle with
    {
        Widgets = [.. Bundle.Widgets, .. Library.Widgets.Where(w => w.Id is "fuse" or "vfd-converter" or "cable-terminal")]
    };

    private static string FindManifestFile()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var file = Path.Combine(dir.FullName, "schemas", "widget-manifests.bundle.json");
            if (File.Exists(file)) return file;
        }
        throw new FileNotFoundException("Widget bundle missing.");
    }

    [Theory]
    [InlineData("down", "top", "bottom")]
    [InlineData("up", "bottom", "top")]
    public void CableEndRejectsWiresAtTheTipAndThroughModeConductsBothWays(string direction, string input, string output)
    {
        using var fixture = new SampleProject();
        fixture.Save(BundleFile, Electrical);
        var terminal = Node("tip", "cable-terminal", props: new Dictionary<string, JsonElement> {
            ["terminalDirection"] = ToJson(direction)
        });
        var screen = Screen with
        {
            Nodes = [Screen.Nodes[0], terminal, Screen.Nodes[2]],
            Edges = [Edge("in", "source", "out", "tip", input)]
        };
        fixture.Save(ScreenFile, screen);
        Assert.True(fixture.Load().Report.Valid);
        var solver = new TopologySolver();
        var state = solver.Solve(screen, Electrical, new Dictionary<string, TagRuntimeValue>());
        Assert.Equal("energized", state.Ports["tip:" + input]);
        Assert.False(state.Ports.ContainsKey("tip:" + output));

        fixture.Save(ScreenFile, screen with { Edges = [.. screen.Edges, Edge("out", "tip", output, "bus", "p1")] });
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI009" && d.Path == "/edges/1/source");
        fixture.Edit(ScreenFile, page => page["nodes"]![1]!["props"]!["terminalMode"] = "through");
        Assert.True(fixture.Load().Report.Valid);
        state = solver.Solve(fixture.Snapshot().Screens["main"].Data, Electrical, new Dictionary<string, TagRuntimeValue>());
        Assert.Equal("energized", state.Nodes["bus"]);
        fixture.Edit(ScreenFile, page => page["nodes"]![1]!["props"]!["terminalMode"] = "invalid");
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI001" && d.Path == "/nodes/1/props/terminalMode");
    }

    [Fact]
    public async Task OldCablePlugsUpgradeOnReadAndExportWithoutRewritingOriginalUntilSave()
    {
        using var fixture = new SampleProject();
        fixture.Save(BundleFile, Electrical);
        ScreenNode Plug(string id, string kind) => Node(id, "connector-plug", props: new Dictionary<string, JsonElement>
        {
            ["label"] = ToJson("L101"), ["plugKind"] = ToJson(kind), ["color"] = ToJson("accent")
        });
        var original = Screen with
        {
            Nodes = [Screen.Nodes[0], Plug("pass", "circle-slash"), Plug("lower", "chevron-down"),
                     Plug("upper", "plug-socket"), Plug("free", "chevron-up")],
            Edges = [Edge("a", "source", "out", "pass", "top"), Edge("b", "pass", "bottom", "lower", "top"),
                     Edge("c", "upper", "bottom", "pass", "bottom")]
        };
        fixture.Save(ScreenFile, original);
        var disk = File.ReadAllBytes(fixture.PathFor(ScreenFile));
        var snapshot = fixture.Snapshot();
        var page = snapshot.Screens["main"];
        Assert.Equal(disk, page.Bytes);
        Assert.Equal(ProjectLoader.Hash(disk), page.Etag);
        Assert.Equal(original.Edges, page.Data.Edges);
        Assert.All(page.Data.Nodes.Skip(1), node =>
        {
            Assert.Equal("cable-terminal", node.WidgetId);
            Assert.Equal("L101", node.Props["label"].GetString());
            Assert.Equal("accent", node.Props["color"].GetString());
            Assert.False(node.Props.ContainsKey("plugKind"));
        });
        Assert.Equal(["through", "end", "end", "through"],
            page.Data.Nodes.Skip(1).Select(n => n.Props["terminalMode"].GetString()));
        Assert.Equal(["down", "down", "up", "up"],
            page.Data.Nodes.Skip(1).Select(n => n.Props["terminalDirection"].GetString()));

        using var exported = new MemoryStream(WorkspaceArchive.Capture(snapshot).Export());
        var copy = Path.Combine(fixture.Root, "copy");
        WorkspaceArchive.Import(exported).Materialize(copy, "copied", null, fixture.Manifests);
        Assert.Equal(page.ContentBytes, File.ReadAllBytes(Path.Combine(copy, ScreenFile)));
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var response = await client.GetAsync("/api/screens/main", Ct);
        Assert.Equal(page.ContentBytes, await response.Content.ReadAsByteArrayAsync(Ct));
        Assert.Equal(disk, File.ReadAllBytes(fixture.PathFor(ScreenFile)));
        using var request = new HttpRequestMessage(HttpMethod.Put, "/api/screens/main") { Content = JsonContent.Create(page.Json) };
        request.Headers.IfMatch.Add(response.Headers.ETag!);
        using var saved = await client.SendAsync(request, Ct);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var updated = fixture.Snapshot().Screens["main"];
        Assert.Equal(original.Revision + 1, updated.Data.Revision);
        Assert.Same(updated.Bytes, updated.ContentBytes);
        Assert.Equal(original.Edges, updated.Data.Edges);
    }

    private static ScreenDefinition Circuit(string widget, string? mode, Dictionary<string, string> bindings)
    {
        var props = new Dictionary<string, JsonElement>();
        if (mode is not null) props[widget == "fuse" ? "monitoringMode" : "isolationMode"] = ToJson(mode);
        return Screen with { Nodes = [Screen.Nodes[0], Node("qf", widget, bindings, props), .. Screen.Nodes.Skip(2)] };
    }

    [Theory]
    [InlineData(null, null, "unknown")]
    [InlineData("monitored", null, "unknown")]
    [InlineData("monitored", true, "deenergized")]
    [InlineData("monitored", false, "energized")]
    [InlineData("passive", null, "energized")]
    public void FuseMonitoringIsOptOutOnly(string? mode, bool? blown, string downstream)
    {
        var screen = Circuit("fuse", mode, blown.HasValue ? new() { ["blown"] = Status } : []);
        var state = new TopologySolver().Solve(screen, Electrical,
            new Dictionary<string, TagRuntimeValue> { [Status] = Value(Status, blown ?? true) });
        Assert.Equal("energized", state.Edges["up"]);
        Assert.Equal(downstream, state.Edges["down"]);
    }

    [Fact]
    public void PassiveFuseCannotSuppressBlownFeedback()
    {
        using var fixture = new SampleProject();
        fixture.Save(BundleFile, Electrical);
        fixture.Save(ScreenFile, Circuit("fuse", "passive", new() { ["blown"] = Status }));
        Assert.Contains(fixture.Load().Report.Diagnostics, d =>
            d is { Code: "HMI012", Severity: "error", Path: "/nodes/1/tagBindings/blown" });
        fixture.Save(ScreenFile, Circuit("fuse", "passive", []));
        Assert.True(fixture.Load().Report.Valid);
    }

    [Theory]
    [InlineData(null, "off", "on", "energized")]
    [InlineData("legacy", "unbound", "bad", "energized")]
    [InlineData("terminal", "on", "off", "deenergized")]
    [InlineData("conditional", "on", "unbound", "energized")]
    [InlineData("conditional", "on", "off", "energized")]
    [InlineData("conditional", "off", "off", "deenergized")]
    [InlineData("conditional", "on", "on", "deenergized")]
    [InlineData("conditional", "off", "bad", "deenergized")]
    [InlineData("conditional", "bad", "on", "deenergized")]
    [InlineData("conditional", "bad", "off", "unknown")]
    [InlineData("conditional", "null", "off", "unknown")]
    [InlineData("conditional", "unbound", "unbound", "unknown")]
    [InlineData("conditional", "on", "null", "unknown")]
    [InlineData("conditional", "on", "bad", "unknown")]
    [InlineData("conditional", "on", "missing", "unknown")]
    public void ConverterUsesOnlyReliableRunningAndFaultFeedback(string? mode, string running, string fault, string expected)
    {
        var bindings = new Dictionary<string, string>();
        var values = new Dictionary<string, TagRuntimeValue>();
        Bind("running", running);
        Bind("fault", fault);
        var screen = Circuit("vfd-converter", mode, bindings);
        var solver = new TopologySolver();
        var result = solver.Solve(screen, Electrical, values);
        Assert.Equal("energized", result.Edges["up"]);
        Assert.Equal("energized", result.Ports["qf:top"]);
        Assert.Equal(expected, result.Edges["down"]);
        Assert.Equal(expected, result.Ports["qf:bottom"]);
        Assert.Equal(expected, result.Nodes["bus"]);
        if (mode == "conditional" && running == "on")
        {
            values["running"] = Value("running", false);
            Assert.Equal("deenergized", solver.Solve(screen, Electrical, values).Edges["down"]);
        }

        void Bind(string slot, string state)
        {
            if (state == "unbound") return;
            bindings[slot] = slot;
            if (state != "missing") values[slot] = new(slot, state == "null" ? HmiJson.Null : ToJson(state == "on"),
                state == "bad" ? "bad" : "good", 1);
        }
    }

    [Fact]
    public void ConditionalConverterDoesNotFeedAnOutputSupplyBackIntoTheInput()
    {
        var screen = Circuit("vfd-converter", "conditional", new() { ["running"] = "run" }) with
        {
            Edges = [Edge("reverse", "source", "out", "qf", "bottom")]
        };
        var solver = new TopologySolver();
        var samples = new Dictionary<string, TagRuntimeValue>();
        Assert.Equal("deenergized", solver.Solve(screen, Electrical, samples).Ports["qf:top"]);
        samples["run"] = Value("run", true);
        Assert.Equal("deenergized", solver.Solve(screen, Electrical, samples).Ports["qf:top"]);
    }

    [Fact]
    public async Task HealthFollowsTheAnonymousReadPolicyWhenReadAuthIsDisabled()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture, "production");
        using var client = Client(app);
        using var reply = await client.GetAsync("/api/devices/health", Ct);
        reply.EnsureSuccessStatusCode();
        var body = await ReadJson(reply);
        Assert.Equal("simulator", body.GetProperty("mode").GetString());
        Assert.Equal("simulated", body.GetProperty("devices")[0].GetProperty("state").GetString());
    }

    [Fact]
    public async Task ProductionHealthUsesReadAuthorizationAndDoesNotExposeTargetsOrErrors()
    {
        using var fixture = new SampleProject();
        fixture.Edit("project.json", j => j["dataSourceMode"] = "live");
        fixture.Edit("tags.json", j => j["devices"]!.AsArray().Add(JsonNode.Parse("""
            {"id":"plc","protocol":"s7","enabled":true,"s7":{"cpu":"S7-1500","host":"192.0.2.1","rack":0,"slot":1}}
            """)));
        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_REQUIRE_AUTH_FOR_READ=true", "--HMI_S7_TARGETS=");
        const string path = "/api/devices/health";
        using var admin = Client(app);
        using var guest = await admin.GetAsync(path, Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, guest.StatusCode);
        await Login(admin, "admin", ProductionPassword);
        foreach (var role in new[] { "viewer", "operator" })
        {
            var password = "fixture-health-" + role;
            using var created = await admin.PostAsJsonAsync("/api/users", new { username = role, password, role }, Ct);
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            using var client = Client(app);
            await Login(client, role, password);
            using var response = await client.GetAsync(path, Ct);
            response.EnsureSuccessStatusCode();
            Assert.True(response.Headers.CacheControl?.NoStore);
            var body = await ReadJson(response);
            Assert.Equal(["devices", "mode", "tagsEtag"], body.EnumerateObject().Select(p => p.Name).Order());
            Assert.Equal("live", body.GetProperty("mode").GetString());
            Assert.Equal(fixture.Snapshot().Tags.Etag, body.GetProperty("tagsEtag").GetString());
            Assert.DoesNotContain("192.0.2.1", body.GetRawText());
            var devices = body.GetProperty("devices").EnumerateArray().ToArray();
            Assert.All(devices, d => Assert.Equal(["deviceId", "lastSuccessMs", "protocol", "state"],
                d.EnumerateObject().Select(p => p.Name).Order()));
            var device = Assert.Single(devices, d => d.GetProperty("deviceId").GetString() == "plc");
            Assert.Equal("s7", device.GetProperty("protocol").GetString());
            Assert.Equal("blocked", device.GetProperty("state").GetString());
            Assert.Equal(JsonValueKind.Null, device.GetProperty("lastSuccessMs").ValueKind);
            using var status = await client.GetAsync("/api/devices/status", Ct);
            Assert.False(status.IsSuccessStatusCode);
        }
    }

    private static readonly SaveActor Engineer = new(new(1, "engineer", HmiRoles.Engineer), "", false);

    // A small, synthetic circuit keeps these tests independent of local installation projects.
    private static ProjectSnapshot CreateMonitor(SampleProject fixture, bool simulate = false)
    {
        var file = Path.Combine(AppContext.BaseDirectory, "Fixtures", "monitor-tags.json");
        var catalog = ProjectLoader.Parse<TagCatalog>(File.ReadAllBytes(file), file).Data;
        var seeds = catalog.Tags.Where(t => t.Address is not null).ToDictionary(t => t.Id, t =>
            t.DataType == "bool" ? ToJson(t.Id is "Feed" or "Left.Run" or "Right.Run" or "A.Contact" or
                "B.Contact" or "Select.Left") : ToJson(12.5));
        var definition = fixture.Snapshot().Project.Data with
        {
            DataSourceMode = simulate ? "simulator" : "live",
            SimulationValues = seeds,
            Branding = new("Demo", "", "assets/device.svg", true)
        };
        ScreenNode Converter(string side) => Node(side, "vfd-converter",
            new Dictionary<string, string> { ["running"] = side + ".Run", ["fault"] = side + ".Fault" },
            new Dictionary<string, JsonElement> { ["isolationMode"] = ToJson("conditional") });
        ScreenNode Switch(string side) => Node(side + "Switch", "disconnector-qs",
            new Dictionary<string, string> { ["status"] = side + ".Position" }) with { OperationMode = "monitor" };
        ScreenNode Motor(string id) => Node(id, "motor", new Dictionary<string, string> { ["running"] = id + ".Feedback" });
        ScreenNode Meter(string side, string other) => Node(side + "Meter", "telemetry-card",
            new Dictionary<string, string>
            {
                ["activeGate"] = "Select." + side, ["exclusivePeer"] = "Select." + other,
                ["conflict"] = "Select.Conflict", ["row1"] = "Sample." + side, ["row2"] = "Shared.Power"
            }, new Dictionary<string, JsonElement>
            {
                ["rows"] = ToJson(new[] { new { key = "row1", label = "Input" }, new { key = "row2", label = "Power" } })
            });
        var page = Screen with
        {
            Nodes = [
                Node("feed", "power-source", new Dictionary<string, string> { ["active"] = "Feed" }),
                Converter("Left"), Converter("Right"), Switch("Left"), Switch("Right"),
                Node("supply", "busbar"), Node("load", "busbar"),
                Motor("Fan"), Motor("Pump"), Motor("Drive"), Meter("Left", "Right"), Meter("Right", "Left")
            ],
            Edges = [
                Edge("feed1", "feed", "out", "Left", "top"), Edge("feed2", "feed", "out", "Right", "top"),
                Edge("a", "Left", "bottom", "LeftSwitch", "top"), Edge("b", "Right", "bottom", "RightSwitch", "top"),
                Edge("c", "LeftSwitch", "bottom", "supply", "p1"), Edge("d", "RightSwitch", "bottom", "supply", "p2"),
                Edge("link", "supply", "right", "load", "left"),
                Edge("f", "load", "p1", "Fan", "top"), Edge("p", "load", "p2", "Pump", "top"),
                Edge("m", "load", "p3", "Drive", "top")
            ]
        };
        fixture.Save(BundleFile, Library);
        fixture.Save("project.json", definition);
        fixture.Save("tags.json", catalog);
        fixture.Save(ScreenFile, page);
        var loaded = fixture.Load();
        Assert.True(loaded.Report.Valid, string.Join("; ", loaded.Report.Diagnostics.Select(d => d.Message)));
        return loaded.Snapshot!;
    }

    private static WebApplication BuildMonitor(SampleProject fixture)
    {
        CreateMonitor(fixture, simulate: true);
        return HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_ALLOW_LIVE_CONTROL=false",
            "--HMI_S7_TARGETS=", "--HMI_MODBUS_TCP_TARGETS=", "--HMI_ADS_TARGETS="]);
    }

    [Fact]
    public async Task InterlockedContactorsDeriveConflictAndRaiseCriticalAlarmsAutomatically()
    {
        using var fixture = new SampleProject();
        await using var app = BuildMonitor(fixture);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var alarms = app.Services.GetRequiredService<IAlarmStore>();

        var initial = (await session.CaptureAsync(true)).Values!;
        Assert.False(initial["A.Trip"].Value.GetBoolean());
        Assert.False(initial["B.Trip"].Value.GetBoolean());
        Assert.DoesNotContain(await alarms.ListActiveAsync(Ct), a => a.TagId is "A.Trip" or "B.Trip");

        // The contact feedback alone must trigger both derived alarms.
        Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
            await session.SetAsync(new("A.Bypass", ToJson(true), "simulated"), Engineer)).StatusCode);
        Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
            await session.SetAsync(new("B.Bypass", ToJson(true), "simulated"), Engineer)).StatusCode);

        var afterConflict = (await session.CaptureAsync(true)).Values!;
        Assert.True(afterConflict["A.Trip"].Value.GetBoolean());
        Assert.True(afterConflict["B.Trip"].Value.GetBoolean());
        var activeAlarms = await alarms.ListActiveAsync(Ct);
        Assert.Contains(activeAlarms, a => a is { TagId: "A.Trip", Priority: "critical", State: "active_unack" });
        Assert.Contains(activeAlarms, a => a is { TagId: "B.Trip", Priority: "critical", State: "active_unack" });

        // A bad bypass reading must invalidate the derived conflict.
        Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
            await session.SetAsync(new("A.Bypass", ToJson(false), "bad"), Engineer)).StatusCode);
        var afterBad = (await session.CaptureAsync(true)).Values!;
        Assert.Equal("uncertain", afterBad["A.Trip"].Quality);
        Assert.Equal(JsonValueKind.Null, afterBad["A.Trip"].Value.ValueKind);
    }

    [Fact]
    public async Task SharedChannelDerivesAllFiveStatesConsistently()
    {
        using var fixture = new SampleProject();
        await using var app = BuildMonitor(fixture);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var alarms = app.Services.GetRequiredService<IAlarmStore>();

        async Task<IReadOnlyDictionary<string, TagRuntimeValue>> Set(string id, bool value, string quality = "simulated")
        {
            var res = await session.SetAsync(new(id, ToJson(value), quality), Engineer);
            Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(res).StatusCode);
            return (await session.CaptureAsync(true)).Values!;
        }

        // Initial: Left=true, Right=false -> mode=1, conflict=false
        var v0 = (await session.CaptureAsync(true)).Values!;
        Assert.False(v0["Select.Conflict"].Value.GetBoolean());
        Assert.Equal(1, v0["Select.Mode"].Value.GetInt32());

        // Peer active only -> mode=2
        await Set("Select.Left", false);
        var vPeer = await Set("Select.Right", true);
        Assert.False(vPeer["Select.Conflict"].Value.GetBoolean());
        Assert.Equal(2, vPeer["Select.Mode"].Value.GetInt32());

        // Neither active -> mode=0, none=true
        var vNone = await Set("Select.Right", false);
        Assert.True(vNone["Select.Idle"].Value.GetBoolean());
        Assert.Equal(0, vNone["Select.Mode"].Value.GetInt32());

        // Both active without setting conflict tag -> derived conflict=true, mode=3, alarm raised
        await Set("Select.Left", true);
        var vConflict = await Set("Select.Right", true);
        Assert.True(vConflict["Select.Conflict"].Value.GetBoolean());
        Assert.Equal(3, vConflict["Select.Mode"].Value.GetInt32());
        Assert.Contains(await alarms.ListActiveAsync(Ct), a => a.TagId == "Select.Conflict");

        // Bad quality on DUT -> conflict and mode become uncertain/null
        await Set("Select.Right", false);
        var vBad = await Set("Select.Left", true, "bad");
        Assert.Equal("uncertain", vBad["Select.Conflict"].Quality);
        Assert.Equal("uncertain", vBad["Select.Mode"].Quality);
        Assert.Equal(JsonValueKind.Null, vBad["Select.Mode"].Value.ValueKind);

        // Pure derived Select.Mode rejects direct simulator overwrite
        var rejected = await session.SetAsync(new("Select.Mode", ToJson(3), "simulated"), Engineer);
        Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(rejected).StatusCode);
    }

    [Fact]
    public void BusEndsCarryTheSupplyToNumberedBranches()
    {
        using var fixture = new SampleProject();
        var project = CreateMonitor(fixture);
        var screen = project.Screens["main"].Data;
        var link = Assert.Single(screen.Edges, e => e.Source.NodeId == "supply" && e.Target.NodeId == "load");
        Assert.Equal("right", link.Source.PortId);
        Assert.Equal("left", link.Target.PortId);
        var solver = new TopologySolver();
        var values = new Dictionary<string, TagRuntimeValue>();
        void Set(string id, bool value, string quality = "simulated") => values[id] = new(id, ToJson(value), quality, 1);
        Set("Feed", true);
        Set("Left.Run", true);
        Set("Left.Fault", false);
        Set("Right.Run", false);
        foreach (var (closed, quality, expected) in new[]
        {
            (true, "simulated", "energized"), (false, "simulated", "deenergized"), (true, "bad", "unknown")
        })
        {
            Set("Left.Position", closed, quality);
            var result = solver.Solve(screen, project.Widgets.Data, values);
            Assert.Equal(expected, result.Edges[link.Id]);
            Assert.Equal(expected, result.Ports[TopologySolver.PortKey("supply", "right")]);
            Assert.Equal(expected, result.Ports[TopologySolver.PortKey("load", "left")]);
            Assert.Equal(expected, result.Ports[TopologySolver.PortKey("load", "p2")]);
        }
    }

    [Fact]
    public void PortableMonitorRetainsMeterGatesAndIndependentFeedback()
    {
        using var fixture = new SampleProject();
        var monitor = CreateMonitor(fixture, simulate: true);
        using var zip = new MemoryStream(WorkspaceArchive.Capture(monitor).Export());
        var copy = fixture.PathFor("imported");
        WorkspaceArchive.Import(zip).Materialize(copy, "copy", null, fixture.Manifests);
        var imported = ProjectLoader.Load(copy, fixture.Manifests);
        Assert.True(imported.Report.Valid);
        var nodes = imported.Snapshot!.Screens["main"].Data.Nodes;
        foreach (var (side, other) in new[] { ("Left", "Right"), ("Right", "Left") })
        {
            var meter = Assert.Single(nodes, n => n.Id == side + "Meter");
            Assert.Equal("Select." + side, meter.TagBindings["activeGate"]);
            Assert.Equal("Select." + other, meter.TagBindings["exclusivePeer"]);
            Assert.Equal("Select.Conflict", meter.TagBindings["conflict"]);
            Assert.Equal("Sample." + side, meter.TagBindings["row1"]);
            Assert.Equal("Shared.Power", meter.TagBindings["row2"]);
            var item = Assert.Single(nodes, n => n.Id == side + "Switch");
            Assert.Equal("monitor", item.OperationMode);
            Assert.Equal(side + ".Position", item.TagBindings["status"]);
        }
    }

    [Fact]
    public async Task ParallelBranchesWithoutFeedbackKeepDownstreamUnknownAndNeverEnergized()
    {
        using var fixture = new SampleProject();
        await using var app = BuildMonitor(fixture);
        var session = app.Services.GetRequiredService<ProjectSession>();
        // Only the left drive runs. Neither switch has reliable position feedback.
        Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
            await session.SetAsync(new("Right.Run", ToJson(false), "simulated"), Engineer)).StatusCode);
        var values = (await session.CaptureAsync(true)).Values!;

        var snapshot = fixture.Snapshot();
        var active = new TopologySolver().Solve(snapshot.Screens["main"].Data, snapshot.Widgets.Data, values);
        Assert.Equal("unknown", active.Nodes["supply"]);
        Assert.Equal("unknown", active.Nodes["load"]);
        Assert.Equal("unknown", active.Nodes["Drive"]);
        Assert.Equal("unknown", active.Nodes["Pump"]);

        // Both drives stopped.
        Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
            await session.SetAsync(new("Left.Run", ToJson(false), "simulated"), Engineer)).StatusCode);
        var valuesOff = (await session.CaptureAsync(true)).Values!;
        var inactive = new TopologySolver().Solve(snapshot.Screens["main"].Data, snapshot.Widgets.Data, valuesOff);
        Assert.Equal("deenergized", inactive.Nodes["supply"]);
        Assert.Equal("deenergized", inactive.Nodes["load"]);
        Assert.Equal("deenergized", inactive.Nodes["Drive"]);
        Assert.Equal("deenergized", inactive.Nodes["Pump"]);
    }

    [Fact]
    public async Task MotorsDoNotUsePowerAsRunningFeedback()
    {
        using var fixture = new SampleProject();
        await using var app = BuildMonitor(fixture);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var values = (await session.CaptureAsync(true)).Values!;

        var snapshot = fixture.Snapshot();
        foreach (var nodeId in new[] { "Fan", "Pump", "Drive" })
        {
            var node = Assert.Single(snapshot.Screens["main"].Data.Nodes, n => n.Id == nodeId);
            var runningTag = node.TagBindings["running"];
            Assert.Equal(nodeId + ".Feedback", runningTag);
            var runtime = values[runningTag];
            Assert.Equal("uncertain", runtime.Quality);
            Assert.Equal(JsonValueKind.Null, runtime.Value.ValueKind);
        }
    }

    [Fact]
    public void LiveProjectIsReadOnlyAndWaitsForVerifiedAddresses()
    {
        using var fixture = new SampleProject();
        var project = CreateMonitor(fixture);
        Assert.Equal("live", project.Project.Data.DataSourceMode);
        Assert.All(project.Tags.Data.Devices, device => Assert.False(device.Enabled));
        Assert.All(project.Tags.Data.Tags, tag =>
        {
            Assert.Equal("ro", tag.Access);
            Assert.NotEqual(true, tag.AllowWrite);
            Assert.Equal(JsonValueKind.Null, tag.InitialValue.ValueKind);
            Assert.False(HmiJson.IsUsableQuality(tag.InitialQuality));
        });
        var device = Assert.Single(project.Tags.Data.Devices, d => d.Protocol == "s7");
        Assert.Empty(new S7PollingPlan(project, new S7Targets($"{device.S7!.Host}:{device.S7.Port}")).Devices);
        var store = new InMemoryTagStore();
        new SimulatorDriver(store).ConfigureLiveNonDriverTags(project.Tags.Data, []);
        foreach (var tag in project.Tags.Data.Tags)
        {
            var sample = Assert.IsType<TagRuntimeValue>(store.Get(tag.Id));
            Assert.False(HmiJson.IsUsableQuality(sample.Quality));
            Assert.Equal(JsonValueKind.Null, sample.Value.ValueKind);
        }
    }

    [Fact]
    public void UnwiredPlaceholdersAreExcludedFromLiveS7Polling()
    {
        using var fixture = new SampleProject();
        var snapshot = CreateMonitor(fixture);
        var liveDevices = snapshot.Tags.Data.Devices
            .Select(d => d.Id == "plc" ? d with { Enabled = true } : d).ToArray();
        var liveSnapshot = snapshot with
        {
            Project = snapshot.Project with { Data = snapshot.Project.Data with { DataSourceMode = "live" } },
            Tags = snapshot.Tags with { Data = snapshot.Tags.Data with { Devices = liveDevices } },
        };

        var plan = new S7PollingPlan(liveSnapshot, new S7Targets("192.0.2.20:102"));
        var polled = Assert.Single(plan.Devices).Points.Select(p => p.Tag.Id).ToHashSet(StringComparer.Ordinal);
        var uncertain = liveSnapshot.Tags.Data.Tags.Where(t => t.InitialQuality == "uncertain").ToArray();
        Assert.Equal(5, uncertain.Length);
        foreach (var tag in uncertain)
        {
            Assert.Equal("spare", tag.DeviceId);
            Assert.Null(tag.Address);
            Assert.DoesNotContain(tag.Id, polled);
        }

        // Disabled inputs have no readings, including the signals without physical contacts.
        var store = new InMemoryTagStore();
        var sim = new SimulatorDriver(store);
        sim.ConfigureLiveNonDriverTags(liveSnapshot.Tags.Data, polled);
        foreach (var critical in new[]
        {
            "Fan.Feedback", "Pump.Feedback", "Drive.Feedback",
            "Left.Position", "Right.Position",
        })
        {
            var value = store.Get(critical);
            Assert.NotNull(value);
            Assert.Equal("bad", value.Quality);
            Assert.Equal(JsonValueKind.Null, value.Value.ValueKind);
        }
    }

    [Fact]
    public void MonitorExportsAndImportsWithOfflineReadingsAndNoLiveAcquisition()
    {
        using var fixture = new SampleProject();
        var snapshot = CreateMonitor(fixture, simulate: true);
        Assert.True(WorkspaceArchive.Simulated(snapshot.Tags.Data));
        using var stream = new MemoryStream(WorkspaceArchive.Capture(snapshot).Export());
        var destination = fixture.PathFor("round-trip");
        var definition = WorkspaceArchive.Import(stream).Materialize(destination, "copied", null, fixture.Manifests);
        Assert.Equal("copied", definition.Id);
        Assert.Equal(snapshot.Project.Data.Name, definition.Name);
        var reloaded = ProjectLoader.Load(destination, fixture.Manifests);
        Assert.True(reloaded.Report.Valid);
        Assert.Empty(reloaded.Report.Diagnostics);
        Assert.All(reloaded.Snapshot!.Tags.Data.Devices, d => Assert.False(d.Enabled));
        var readings = reloaded.Snapshot.Project.Data.SimulationValues!;
        Assert.True(readings["Feed"].GetBoolean());
        Assert.False(readings["Left.Fault"].GetBoolean());
        Assert.Equal(12.5, readings["Shared.Power"].GetDouble());
        Assert.True(File.Exists(Path.Combine(destination, "assets", "device.svg")));
    }
}
