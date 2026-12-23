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

public sealed class XiangyangFoundationTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void BrandingAcceptsOptionalFieldsAndUsesTheProjectAssetDirectory()
    {
        using var fixture = new SampleProject();
        var logo = new ProjectBranding("襄阳", "", "assets/device.svg", true);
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

    private static readonly WidgetBundle Electrical = LoadBundle();

    private static WidgetBundle LoadBundle()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var file = Path.Combine(dir.FullName, "schemas", "widget-manifests.bundle.json");
            if (!File.Exists(file)) continue;
            var real = ProjectLoader.Parse<WidgetBundle>(File.ReadAllBytes(file), file).Data;
            return Bundle with
            {
                Widgets = [.. Bundle.Widgets, .. real.Widgets.Where(w => w.Id is "fuse" or "vfd-converter")]
            };
        }
        throw new FileNotFoundException("Widget bundle missing.");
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

    private static string RepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
            if (Directory.Exists(Path.Combine(dir.FullName, "projects", "xiangyang-crrc")))
                return dir.FullName;
        throw new DirectoryNotFoundException("Repository root containing projects/xiangyang-crrc not found.");
    }

    private static ProjectSnapshot LoadXiangyangProject()
    {
        var root = RepoRoot();
        var result = ProjectLoader.Load(
            Path.Combine(root, "projects", "xiangyang-crrc"),
            Path.Combine(root, "schemas", "widget-manifests.bundle.json"));
        Assert.NotNull(result.Snapshot);
        Assert.True(result.Report.Valid, string.Join("; ", result.Report.Diagnostics.Select(d => $"{d.Code}:{d.Message}")));
        return result.Snapshot!;
    }

    private static readonly SaveActor XiangyangEngineer = new(new(1, "engineer", HmiRoles.Engineer), "", false);

    private static (WebApplication App, string TempDir) BuildXiangyangApp()
    {
        var root = RepoRoot();
        var tempDir = Path.Combine(AppContext.BaseDirectory, "hmi-xy-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDir);
        var args = new[]
        {
            "--urls", "http://127.0.0.1:0",
            "--contentRoot", tempDir,
            "--HMI_PROJECT_DIR", Path.Combine(root, "projects", "xiangyang-crrc"),
            "--HMI_MANIFESTS_PATH", Path.Combine(root, "schemas", "widget-manifests.bundle.json"),
            "--HMI_DB_PATH", Path.Combine(tempDir, "hmi.db"),
            "--HMI_MODE", "dev",
            "--Logging:EventLog:LogLevel:Default", "None",
        };
        return (HmiApplication.Build(args), tempDir);
    }

    private static void CleanupDir(string dir)
    {
        try { if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true); } catch { }
    }

    [Fact]
    public async Task XiangyangInterlockedContactorsDeriveConflictAndRaiseCriticalAlarmsAutomatically()
    {
        var (app, tempDir) = BuildXiangyangApp();
        try
        {
            await using (app)
            {
                var session = app.Services.GetRequiredService<ProjectSession>();
                var alarms = app.Services.GetRequiredService<IAlarmStore>();

                var initial = (await session.CaptureAsync(true)).Values!;
                Assert.False(initial["S1.3DB.KM_CONFLICT"].Value.GetBoolean());
                Assert.False(initial["R1.1GB.KM_CONFLICT"].Value.GetBoolean());
                Assert.DoesNotContain(await alarms.ListActiveAsync(Ct), a => a.TagId is "S1.3DB.KM_CONFLICT" or "R1.1GB.KM_CONFLICT");

                // Only close the interlocked peer contactors; never touch KM_CONFLICT directly.
                Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
                    await session.SetAsync(new("S1.3DB.KM2.CLOSED", ToJson(true), "simulated"), XiangyangEngineer)).StatusCode);
                Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
                    await session.SetAsync(new("R1.1GB.KM2.CLOSED", ToJson(true), "simulated"), XiangyangEngineer)).StatusCode);

                var afterConflict = (await session.CaptureAsync(true)).Values!;
                Assert.True(afterConflict["S1.3DB.KM_CONFLICT"].Value.GetBoolean());
                Assert.True(afterConflict["R1.1GB.KM_CONFLICT"].Value.GetBoolean());
                var activeAlarms = await alarms.ListActiveAsync(Ct);
                Assert.Contains(activeAlarms, a => a is { TagId: "S1.3DB.KM_CONFLICT", Priority: "critical", State: "active_unack" });
                Assert.Contains(activeAlarms, a => a is { TagId: "R1.1GB.KM_CONFLICT", Priority: "critical", State: "active_unack" });

                // Degrade KM2 feedback quality -> conflict becomes uncertain (unknown interlock state).
                Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
                    await session.SetAsync(new("S1.3DB.KM2.CLOSED", ToJson(false), "bad"), XiangyangEngineer)).StatusCode);
                var afterBad = (await session.CaptureAsync(true)).Values!;
                Assert.Equal("uncertain", afterBad["S1.3DB.KM_CONFLICT"].Quality);
                Assert.Equal(JsonValueKind.Null, afterBad["S1.3DB.KM_CONFLICT"].Value.ValueKind);
            }
        }
        finally { CleanupDir(tempDir); }
    }

    [Fact]
    public async Task Xiangyang2DbSharedChannelDerivesAllFiveStatesConsistently()
    {
        var (app, tempDir) = BuildXiangyangApp();
        try
        {
            await using (app)
            {
                var session = app.Services.GetRequiredService<ProjectSession>();
                var alarms = app.Services.GetRequiredService<IAlarmStore>();

                async Task<IReadOnlyDictionary<string, TagRuntimeValue>> Set(string id, bool value, string quality = "simulated")
                {
                    var res = await session.SetAsync(new(id, ToJson(value), quality), XiangyangEngineer);
                    Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(res).StatusCode);
                    return (await session.CaptureAsync(true)).Values!;
                }

                // Initial: DUT=true, PEER=false -> mode=1, conflict=false
                var v0 = (await session.CaptureAsync(true)).Values!;
                Assert.False(v0["S1.2DB.DC_SIDE_CONFLICT"].Value.GetBoolean());
                Assert.Equal(1, v0["S1.2DB.DC_SIDE_MODE"].Value.GetInt32());

                // Peer active only -> mode=2
                await Set("S1.2DB.DC_SIDE_DUT", false);
                var vPeer = await Set("S1.2DB.DC_SIDE_PEER", true);
                Assert.False(vPeer["S1.2DB.DC_SIDE_CONFLICT"].Value.GetBoolean());
                Assert.Equal(2, vPeer["S1.2DB.DC_SIDE_MODE"].Value.GetInt32());

                // Neither active -> mode=0, none=true
                var vNone = await Set("S1.2DB.DC_SIDE_PEER", false);
                Assert.True(vNone["S1.2DB.DC_SIDE_NONE"].Value.GetBoolean());
                Assert.Equal(0, vNone["S1.2DB.DC_SIDE_MODE"].Value.GetInt32());

                // Both active without setting conflict tag -> derived conflict=true, mode=3, alarm raised
                await Set("S1.2DB.DC_SIDE_DUT", true);
                var vConflict = await Set("S1.2DB.DC_SIDE_PEER", true);
                Assert.True(vConflict["S1.2DB.DC_SIDE_CONFLICT"].Value.GetBoolean());
                Assert.Equal(3, vConflict["S1.2DB.DC_SIDE_MODE"].Value.GetInt32());
                Assert.Contains(await alarms.ListActiveAsync(Ct), a => a.TagId == "S1.2DB.DC_SIDE_CONFLICT");

                // Bad quality on DUT -> conflict and mode become uncertain/null
                await Set("S1.2DB.DC_SIDE_PEER", false);
                var vBad = await Set("S1.2DB.DC_SIDE_DUT", true, "bad");
                Assert.Equal("uncertain", vBad["S1.2DB.DC_SIDE_CONFLICT"].Quality);
                Assert.Equal("uncertain", vBad["S1.2DB.DC_SIDE_MODE"].Quality);
                Assert.Equal(JsonValueKind.Null, vBad["S1.2DB.DC_SIDE_MODE"].Value.ValueKind);

                // Pure derived DC_SIDE_MODE rejects direct simulator overwrite
                var rejected = await session.SetAsync(new("S1.2DB.DC_SIDE_MODE", ToJson(3), "simulated"), XiangyangEngineer);
                Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(rejected).StatusCode);
            }
        }
        finally { CleanupDir(tempDir); }
    }

    [Fact]
    public async Task XiangyangSeriesParallelBoxWithoutFeedbackKeepsDownstreamUnknownAndNeverEnergized()
    {
        var snapshot = LoadXiangyangProject();
        var (app, tempDir) = BuildXiangyangApp();
        try
        {
            await using (app)
            {
                var session = app.Services.GetRequiredService<ProjectSession>();
                // 2UC(1) running, 2UC(2) stopped, series-parallel branch feedback stays uncertain.
                Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
                    await session.SetAsync(new("COMMON.RAIL.2UC2.RUNNING", ToJson(false), "simulated"), XiangyangEngineer)).StatusCode);
                var values = (await session.CaptureAsync(true)).Values!;

                var r1 = new TopologySolver().Solve(snapshot.Screens["rail-new-bench"].Data, snapshot.Widgets.Data, values);
                Assert.Equal("unknown", r1.Nodes["bus-r1-sp"]);
                Assert.Equal("unknown", r1.Nodes["bus-r1-dc"]);
                Assert.Equal("unknown", r1.Nodes["m-r1-m1"]);

                var r2 = new TopologySolver().Solve(snapshot.Screens["rail-legacy-bench"].Data, snapshot.Widgets.Data, values);
                Assert.Equal("unknown", r2.Nodes["bus-r2-sp"]);
                Assert.Equal("unknown", r2.Nodes["bus-r2-dc"]);

                // Both 2UC(1) and 2UC(2) stopped -> everything downstream is deenergized.
                Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(
                    await session.SetAsync(new("COMMON.RAIL.2UC1.RUNNING", ToJson(false), "simulated"), XiangyangEngineer)).StatusCode);
                var valuesOff = (await session.CaptureAsync(true)).Values!;
                var r1Off = new TopologySolver().Solve(snapshot.Screens["rail-new-bench"].Data, snapshot.Widgets.Data, valuesOff);
                Assert.Equal("deenergized", r1Off.Nodes["bus-r1-sp"]);
                Assert.Equal("deenergized", r1Off.Nodes["bus-r1-dc"]);
                Assert.Equal("deenergized", r1Off.Nodes["m-r1-m1"]);
            }
        }
        finally { CleanupDir(tempDir); }
    }

    [Fact]
    public async Task XiangyangMotorsDoNotUseContactorClosedAsRunningFeedback()
    {
        var snapshot = LoadXiangyangProject();
        var (app, tempDir) = BuildXiangyangApp();
        try
        {
            await using (app)
            {
                var session = app.Services.GetRequiredService<ProjectSession>();
                var values = (await session.CaptureAsync(true)).Values!;

                foreach (var (screenId, nodeId) in new[]
                {
                    ("special-bench", "m-1tt-m1"),
                    ("special-bench", "m-1tt-m2"),
                    ("rail-new-bench", "m-r1-m1"),
                })
                {
                    var node = Assert.Single(snapshot.Screens[screenId].Data.Nodes, n => n.Id == nodeId);
                    var runningTag = node.TagBindings["running"];
                    Assert.DoesNotContain(".KM", runningTag, StringComparison.OrdinalIgnoreCase);
                    var runtime = values[runningTag];
                    Assert.Equal("uncertain", runtime.Quality);
                    Assert.Equal(JsonValueKind.Null, runtime.Value.ValueKind);
                }

                var m1Status = values["R1.2TT1.M1_STATUS"];
                Assert.Equal("uncertain", m1Status.Quality);
                Assert.Equal(JsonValueKind.Null, m1Status.Value.ValueKind);
            }
        }
        finally { CleanupDir(tempDir); }
    }

    [Fact]
    public void XiangyangUnwiredPlaceholdersAreExcludedFromLiveS7Polling()
    {
        var snapshot = LoadXiangyangProject();
        var liveDevices = snapshot.Tags.Data.Devices
            .Select(d => d.Id == "plc-1kb" ? d with { Enabled = true } : d).ToArray();
        var liveSnapshot = snapshot with
        {
            Project = snapshot.Project with { Data = snapshot.Project.Data with { DataSourceMode = "live" } },
            Tags = snapshot.Tags with { Data = snapshot.Tags.Data with { Devices = liveDevices } },
        };

        var plan = new S7PollingPlan(liveSnapshot, new S7Targets("192.168.1.10:102"));
        var polled = Assert.Single(plan.Devices).Points.Select(p => p.Tag.Id).ToHashSet(StringComparer.Ordinal);
        var uncertain = liveSnapshot.Tags.Data.Tags.Where(t => t.InitialQuality == "uncertain").ToArray();
        Assert.Equal(28, uncertain.Length);
        foreach (var tag in uncertain)
        {
            Assert.Equal("unwired-placeholder", tag.DeviceId);
            Assert.Null(tag.Address);
            Assert.DoesNotContain(tag.Id, polled);
        }

        // Verify unwired placeholders remain uncertain/null in live mode (never turned into fake true/false).
        var store = new InMemoryTagStore();
        var sim = new SimulatorDriver(store);
        sim.ConfigureLiveNonDriverTags(liveSnapshot.Tags.Data, polled);
        foreach (var critical in new[]
        {
            "S1.1TT.M1_RUNNING", "S1.1TT.M2_RUNNING", "R1.2TT1.M1_RUNNING",
            "COMMON.RAIL.SERIES_PARALLEL.BRANCH1_CLOSED", "COMMON.RAIL.SERIES_PARALLEL.BRANCH2_CLOSED",
        })
        {
            var value = store.Get(critical);
            Assert.NotNull(value);
            Assert.Equal("uncertain", value.Quality);
            Assert.Equal(JsonValueKind.Null, value.Value.ValueKind);
        }
    }

    [Fact]
    public void XiangyangProjectExportsAndImportsAsPortableWorkspaceArchive()
    {
        var snapshot = LoadXiangyangProject();
        Assert.True(WorkspaceArchive.Simulated(snapshot.Tags.Data));

        var bytes = WorkspaceArchive.Capture(snapshot).Export();
        using var stream = new MemoryStream(bytes);
        var imported = WorkspaceArchive.Import(stream);

        var tempDir = Path.Combine(AppContext.BaseDirectory, "hmi-xy-zip-" + Guid.NewGuid().ToString("N"));
        try
        {
            var id = Guid.NewGuid().ToString("N");
            var manifests = Path.Combine(RepoRoot(), "schemas", "widget-manifests.bundle.json");
            var def = imported.Materialize(tempDir, id, null, manifests);
            Assert.Equal(id, def.Id);
            Assert.Equal("襄阳中车电机对拖试验台监控系统", def.Name);
            var reloaded = ProjectLoader.Load(tempDir, manifests);
            Assert.NotNull(reloaded.Snapshot);
            Assert.True(reloaded.Report.Valid);
            Assert.Empty(reloaded.Report.Diagnostics);
        }
        finally { CleanupDir(tempDir); }
    }
}
