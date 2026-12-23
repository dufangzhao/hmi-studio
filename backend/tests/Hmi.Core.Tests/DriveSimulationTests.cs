using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class DriveSimulationTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly AuthPrincipal Operator = new(1, "operator", HmiRoles.Operator);
    private const string DriveId = "vfd-converter";
    private const string Word = "t.TripWord";
    private static readonly Dictionary<string, string> Signals = new()
    {
        ["running"] = "t.On", ["fault"] = "t.Fault", ["frequency"] = "t.Hz",
        ["simStart"] = "go", ["simStop"] = "halt", ["simReset"] = "clear",
        ["simEmergency"] = "estop", ["simReference"] = "hz-setting", ["simFaultWord"] = Word,
        ["simState"] = "t.Mode", ["simCurrent"] = "t.Amps", ["simVoltage"] = "t.Volts", ["simPower"] = "t.kW"
    };

    private static void Setup(SampleProject fixture)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        var tags = new List<TagDefinition>();
        var slots = new Dictionary<string, TagSlot>();
        var nodes = new List<ScreenNode> { Node("drive", DriveId, Signals,
            new Dictionary<string, JsonElement> { ["simulateDrive"] = ToJson(true) }) };
        foreach (var (role, id) in Signals)
        {
            var command = DriveModel.Commands.Contains(role);
            var unit = role switch
            {
                "frequency" or "simReference" => "Hz", "simCurrent" => "A", "simVoltage" => "V",
                "simPower" => "kW", _ => null
            };
            var type = unit != null ? "float64" : role is "simState" or "simFaultWord" ? "uint16" : "bool";
            var initial = type == "bool" ? ToJson(false) : ToJson(role == "simReference" ? 30 : 0);
            slots[role] = new(role, [type], "read", false);
            tags.Add(new(id, id, type, command ? "rw" : "ro", "sim", Unit: unit, InitialValue: initial));
            if (command) nodes.Add(Node(id, role == "simReference" ? "numeric-input" : "push-button",
                new Dictionary<string, string> { ["cmd"] = id }));
        }
        WidgetManifest Widget(string id, Dictionary<string, TagSlot> roles) =>
            new("1.0", id, "1.0.0", id, "control", "composite", new(80, 60), true, false,
                new Dictionary<string, WidgetProperty>(), roles, [], new("none"), []);
        fixture.Save("tags.json", catalog with { Tags = [.. tags, new(Interlock, "gate", "bool", "ro", "sim", InitialValue: ToJson(false))] });
        fixture.Save(BundleFile, Bundle with { Widgets = [Widget(DriveId, slots),
            Widget("push-button", new() { ["cmd"] = new("TRIGGER", ["bool"], "write", true) }),
            Widget("numeric-input", new() { ["cmd"] = new("REF", ["float64"], "write", true) })] });
        fixture.Save(ScreenFile, Screen with { Nodes = nodes, Edges = [] });
    }

    private sealed class Trial(SampleProject fixture, IAuditSink? audit = null)
    {
        public ProjectSnapshot Project { get; } = fixture.Snapshot();
        public InMemoryTagStore Store { get; } = new();
        public SimulatorDriver Driver { get; private set; } = null!;
        public CommandGateway Gateway { get; private set; } = null!;
        public Trial Initialize()
        {
            Driver = new SimulatorDriver(Store);
            Driver.Configure(Project.Tags.Data, true);
            Driver.ConfigureDrives(Project);
            Gateway = new CommandGateway(Store, Driver, audit ?? new JsonlAuditSink(fixture.AuditPath));
            return this;
        }
        public WriteCommand Request(string id) => new(id, ToJson(true), true, "main", id,
            ExpectedTagsEtag: Project.Tags.Etag, ExpectedScreenRevision: Screen.Revision);
        public Task<WriteResult> Send(string id) => Gateway.WriteAsync(Project, Request(id), principal: Operator);
        public Task<WriteResult> Reference(double hz) => Gateway.WriteAsync(Project,
            Request("hz-setting") with { Value = ToJson(hz) }, principal: Operator);
        public void Input(int value, string quality = "simulated") =>
            Driver.Set(Project.Tags.Data.Tags.Single(t => t.Id == Word), ToJson(value), quality);
        public double Number(string id) => Store.Get(id)!.Value.GetDouble();
        public bool Flag(string id) => Store.Get(id)!.Value.GetBoolean();
    }

    [Fact]
    public async Task DriveFeedbackAndDerivedStatusShareOneBatch()
    {
        using var f = new SampleProject();
        Setup(f);
        var catalog = f.Snapshot().Tags.Data;
        f.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags, new("ready", "Ready", "bool", "ro", "sim",
                Derived: new("boolMatch", AllTrue: ["t.On"], AllFalse: ["t.Fault"]))]
        });
        var t = new Trial(f).Initialize();
        Assert.False(t.Flag("ready"));
        var batches = new List<IReadOnlyList<TagRuntimeValue>>();
        t.Store.Changed += batches.Add;
        Assert.True((await t.Send("go")).Ok);
        Assert.True(t.Flag("ready"));
        Assert.Contains(Assert.Single(batches), v => v.Id == "ready" && v.Value.GetBoolean());
        t.Input(65);
        Assert.False(t.Flag("ready"));
        Assert.Equal(2, batches.Count);
    }

    [Fact]
    public async Task CommandPulsesAndFrequencyHaveIndependentAtomicFeedback()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        Assert.True(f.Load().Report.Valid);
        var batches = new List<IReadOnlyList<TagRuntimeValue>>();
        t.Store.Changed += batches.Add;
        Assert.True((await t.Send("go")).Ok);
        Assert.Equal(8, Assert.Single(batches).Count);
        Assert.False(t.Flag("go"));
        Assert.True(t.Flag("t.On"));
        Assert.Equal(30, t.Number("t.Hz"));
        Assert.True((await t.Reference(42.5)).Ok);
        Assert.Equal(42.5, t.Number("t.Hz"));
        Assert.Equal(323, t.Number("t.Volts"));
        Assert.Equal(76.5, t.Number("t.Amps"));
        Assert.Equal(7.65, t.Number("t.kW"), 5);
        Assert.False((await t.Reference(51)).Ok);
        Assert.False((await t.Reference(-1)).Ok);
        Assert.Equal(42.5, t.Number("hz-setting"));
        Assert.True((await t.Send("halt")).Ok);
        Assert.Equal(0, t.Number("t.Hz"));
        Assert.False(t.Flag("halt"));
        Assert.True((await t.Reference(10)).Ok);
        Assert.Equal(0, t.Number("t.Hz"));
        Assert.True((await t.Send("go")).Ok);
        Assert.Equal(10, t.Number("t.Hz"));
        Assert.True((await t.Reference(0)).Ok);
        Assert.False(t.Flag("t.On"));
        Assert.False((await t.Send("go")).Ok);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(65)]
    [InlineData(32768)]
    public async Task ATripLatchesUntilCauseClearsAndOperatorResets(int mask)
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        await t.Send("go");
        t.Input(mask);
        Assert.Equal(2, t.Number("t.Mode"));
        Assert.True(t.Flag("t.Fault"));
        Assert.Equal(0, t.Number("t.Hz"));
        Assert.False((await t.Send("clear")).Ok);
        Assert.False((await t.Send("go")).Ok);
        t.Input(0);
        Assert.False((await t.Send("go")).Ok);
        Assert.Equal(2, t.Number("t.Mode"));
        Assert.True((await t.Send("clear")).Ok);
        Assert.False(t.Flag("t.On"));
        Assert.False(t.Flag("t.Fault"));
        Assert.Equal(0, t.Number("t.Mode"));
        Assert.True((await t.Send("go")).Ok);
        Assert.True((await t.Send("estop")).Ok);
        Assert.True((await t.Send("halt")).Ok);
        Assert.Equal(3, t.Number("t.Mode"));
        Assert.False((await t.Send("go")).Ok);
        Assert.True((await t.Send("clear")).Ok);
        Assert.Equal(0, t.Number("t.Hz"));
    }

    [Theory]
    [InlineData("bad")]
    [InlineData("uncertain")]
    public async Task UnreliableInputForcesUnknownThenRequiresReset(string quality)
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        await t.Send("go");
        t.Input(0, quality);
        Assert.Equal(4, t.Number("t.Mode"));
        Assert.Equal("bad", t.Store.Get("t.Hz")!.Quality);
        Assert.False((await t.Send("go")).Ok);
        Assert.False((await t.Send("clear")).Ok);
        t.Input(0);
        Assert.False((await t.Send("go")).Ok);
        Assert.True((await t.Send("clear")).Ok);
        Assert.Equal(0, t.Number("t.Hz"));
    }

    [Fact]
    public async Task NoBypassViaRawStaleUnconfirmedOrAlternateWrites()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        var q = t.Request("go");
        foreach (var invalid in new[] { q with { ScreenId = null, NodeId = null }, q with { ExpectedTagsEtag = null },
            q with { ExpectedScreenRevision = 4 }, q with { Confirmed = false }, q with { Value = ToJson(false) },
            q with { NodeId = "drive" } })
            Assert.False((await t.Gateway.WriteAsync(t.Project, invalid, principal: Operator)).Ok);
        Assert.False((await t.Gateway.WriteAsync(t.Project, q, principal: new(2, "reader", "viewer"))).Ok);
        foreach (var variable in t.Project.Tags.Data.Tags.Where(tag => tag.Id != Word && tag.Id != Interlock))
            Assert.Throws<InvalidOperationException>(() => t.Driver.Set(variable, variable.InitialValue, null));
        Assert.False(t.Flag("t.On"));
        Assert.Equal(7, File.ReadAllLines(f.AuditPath).Length);
    }

    [Theory]
    [InlineData("live")]
    [InlineData("duplicate")]
    [InlineData("unit")]
    [InlineData("interlock")]
    [InlineData("disabled")]
    [InlineData("wrong-type")]
    public async Task InvalidBindingsCannotAlterTheStore(string scenario)
    {
        using var f = new SampleProject();
        Setup(f);
        if (scenario == "live") f.Edit("project.json", j => j["dataSourceMode"] = "live");
        if (scenario == "duplicate") f.Edit(ScreenFile, j => j["nodes"]![0]!["tagBindings"]!["simStop"] = "go");
        if (scenario == "unit") f.Edit("tags.json", j => j["tags"]![2]!["unit"] = "rpm");
        if (scenario == "interlock") f.Edit(ScreenFile, j => j["nodes"]![1]!["tagBindings"]!["interlock"] = "t.On");
        if (scenario == "disabled") f.Edit("tags.json", j => j["devices"]![0]!["enabled"] = false);
        if (scenario == "wrong-type") f.Edit("tags.json", j => j["tags"]![0]!["access"] = "rw");
        var t = new Trial(f).Initialize();
        Assert.Contains(f.Load().Report.Diagnostics, d => d.Code == "HMI_VFD_SIM");
        var before = t.Store.Snapshot();
        Assert.False((await t.Send("go")).Ok);
        Assert.All(before, pair => Assert.Same(pair.Value, t.Store.Get(pair.Key)));
    }

    [Fact]
    public async Task SharedDriveFeedbackKeepsPrivateSimulationRolesAndBlocksInvalidLinks()
    {
        using var f = new SampleProject();
        Setup(f);
        var original = f.Snapshot();
        var feedback = Signals.Where(p => p.Key is "running" or "fault" or "frequency").ToDictionary();
        var drive = new EquipmentDefinition("drive", "变频器", DriveId, feedback);
        f.Save("project.json", original.Project.Data with { Equipment = [drive] });
        f.Edit(ScreenFile, page => page["nodes"]![0]!["equipmentId"] = drive.Id);
        var valid = new Trial(f).Initialize();
        Assert.Empty(SimulatedDrives.For(valid.Project).Errors);
        var use = Assert.Single(EquipmentCatalog.Uses(valid.Project), x => x.EquipmentId == drive.Id);
        Assert.Equal(3, use.TagBindings.Count);
        Assert.True((await valid.Send("go")).Ok);
        Assert.True(valid.Flag("t.On"));
        f.Edit("project.json", root => root["equipment"]![0]!["bindings"]!["running"] = "t.Fault");
        var damaged = new Trial(f).Initialize();
        Assert.Contains(SimulatedDrives.For(damaged.Project).Errors, d => d.Code == "HMI_VFD_SIM");
        Assert.Equal("INVALID_DRIVE_SIMULATION", (await damaged.Send("go")).Code);
        Assert.False(damaged.Flag("t.On"));
    }

    [Fact]
    public async Task FailedAuditRollsBackEverySimulatedOutput()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f, new FailedAudit()).Initialize();
        var before = t.Store.Snapshot();
        await Assert.ThrowsAsync<AuditWriteException>(() => t.Send("go"));
        Assert.All(before, pair => Assert.Same(pair.Value, t.Store.Get(pair.Key)));
    }

    [Fact]
    public async Task MovingToAnotherSourceReinitializesSetpointAndRequiresANewStart()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        Assert.True((await t.Send("go")).Ok);
        Assert.True((await t.Reference(42.5)).Ok);
        var before = t.Project.Tags.Data;
        f.Save("tags.json", before with
        {
            Devices = [.. before.Devices, new("second", "simulator", true)],
            Tags = before.Tags.Select(tag => tag with { DeviceId = "second" }).ToArray()
        });
        var next = f.Snapshot();
        t.Driver.Configure(next.Tags.Data, true, before);
        t.Driver.ConfigureDrives(next);
        Assert.Equal(30, t.Number("hz-setting"));
        Assert.Equal(0, t.Number("t.Mode"));
        Assert.False(t.Flag("t.On"));
        Assert.Equal(0, t.Number("t.Hz"));
        Assert.True((await t.Gateway.WriteAsync(next, t.Request("go") with { ExpectedTagsEtag = next.Tags.Etag },
            principal: Operator)).Ok);
        Assert.Equal(30, t.Number("t.Hz"));
    }

    [Theory]
    [InlineData(2)]
    [InlineData(3)]
    public async Task OptionalTelemetryCannotClearLatchedState(int state)
    {
        using var f = new SampleProject();
        Setup(f);
        f.Edit(ScreenFile, j => j["nodes"]![0]!["tagBindings"]!.AsObject().Remove("simPower"));
        var t = new Trial(f).Initialize();
        if (state == 3) Assert.True((await t.Send("estop")).Ok);
        else { t.Input(65); t.Input(0); }
        f.Edit(ScreenFile, j => j["nodes"]![0]!["tagBindings"]!["simPower"] = "t.kW");
        var next = f.Snapshot();
        t.Driver.ConfigureDrives(next);
        Assert.Equal(state, t.Number("t.Mode"));
        Assert.False((await t.Gateway.WriteAsync(next, t.Request("go"), principal: Operator)).Ok);
        Assert.True((await t.Gateway.WriteAsync(next, t.Request("clear"), principal: Operator)).Ok);
        Assert.False(t.Flag("t.On"));
    }

    [Fact]
    public async Task RemovingOutputOrDisablingSimulationRetiresTheOldReadings()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        Assert.True((await t.Send("go")).Ok);
        f.Edit(ScreenFile, j => j["nodes"]![0]!["tagBindings"]!.AsObject().Remove("simPower"));
        t.Driver.ConfigureDrives(f.Snapshot());
        Assert.Equal("bad", t.Store.Get("t.kW")!.Quality);
        Assert.True(t.Flag("t.On"));
        f.Edit(ScreenFile, j => j["nodes"]![0]!["props"]!["simulateDrive"] = false);
        t.Driver.ConfigureDrives(f.Snapshot());
        t.Driver.DriftEnabled = true;
        t.Driver.StepDrift(t.Project.Tags.Data);
        foreach (var id in new[] { "t.On", "t.Hz", "t.Fault", "t.Mode", "t.Amps", "t.Volts", "t.kW" })
        {
            Assert.Equal("bad", t.Store.Get(id)!.Quality);
            Assert.Equal(JsonValueKind.Null, t.Store.Get(id)!.Value.ValueKind);
        }
        Assert.Equal(30, t.Number("hz-setting"));
    }

    [Fact]
    public async Task AnInterlockCannotReuseTheLastFalseFaultWhenItsModelIsRemoved()
    {
        using var f = new SampleProject();
        Setup(f);
        var t = new Trial(f).Initialize();
        Assert.True((await t.Send("go")).Ok);
        Assert.False(t.Flag("t.Fault"));
        f.Edit(ScreenFile, j =>
        {
            j["nodes"]![0]!["props"]!["simulateDrive"] = false;
            j["nodes"]![1]!["tagBindings"]!["interlock"] = "t.Fault";
            j["revision"] = Screen.Revision + 1;
        });
        var next = f.Snapshot();
        t.Driver.ConfigureDrives(next);
        var result = await t.Gateway.WriteAsync(next,
            t.Request("go") with { ExpectedScreenRevision = Screen.Revision + 1, InterlockTag = "t.Fault" }, principal: Operator);
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Equal("bad", result.InterlockQuality);
        Assert.False(t.Flag("go"));
    }

    [Theory]
    [InlineData("ro")]
    [InlineData("rw")]
    public async Task ReloadingScreenAndCatalogCannotReuseRetiredFeedbackAsAPermissive(string access)
    {
        using var f = new SampleProject();
        Setup(f);
        var audit = new TestAudit();
        await using var app = HmiApplication.Build(f.ServerArgs("dev"), s => s.AddSingleton<IAuditSink>(audit));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var start = new Trial(f).Request("go");
        Assert.True((await session.WriteAsync(start, null, null, Operator, Ct)).Ok);
        var before = await session.CaptureAsync(true);
        Assert.False(before.Values!["t.Fault"].Value.GetBoolean());
        Assert.Equal("simulated", before.Values["t.Fault"].Quality);
        f.Edit(ScreenFile, j =>
        {
            j["nodes"]![0]!["props"]!["simulateDrive"] = false;
            j["revision"] = Screen.Revision + 1;
        });
        var catalog = before.Project.Tags.Data;
        f.Save("tags.json", catalog with
        {
            Tags = catalog.Tags.Select(tag => tag.Id switch
            {
                "t.Fault" => tag with { Access = access },
                "go" => tag with { Interlocks = ["t.Fault"] },
                _ => tag
            }).ToArray()
        });
        await session.ReloadAsync();
        var after = await session.CaptureAsync(true);
        Assert.True(after.Diagnostics.Valid);
        Assert.Equal(f.Snapshot().Tags.Etag, after.Project.Tags.Etag);
        Assert.Equal("bad", after.Values!["t.Fault"].Quality);
        Assert.Equal(JsonValueKind.Null, after.Values["t.Fault"].Value.ValueKind);
        var current = start with { ExpectedTagsEtag = after.Project.Tags.Etag, ExpectedScreenRevision = Screen.Revision + 1 };
        var refused = await session.WriteAsync(current, null, null, Operator, Ct);
        Assert.Equal("BLOCKED_INTERLOCK", refused.Code);
        Assert.Equal("t.Fault", refused.InterlockTag);
        Assert.Equal("bad", refused.InterlockQuality);
        Assert.False((await session.CaptureAsync(true)).Values!["go"].Value.GetBoolean());
        Assert.Equal(refused.RequestId, audit.Entries.Last().RequestId);
        await session.SetAsync(new("t.Fault", ToJson(false), "simulated"), Engineer);
        Assert.True((await session.WriteAsync(current, null, null, Operator, Ct)).Ok);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExternalSwapCannotReinterpretAPendingStopAsAStart(bool reindex)
    {
        using var f = new SampleProject();
        Setup(f);
        var project = f.Snapshot().Project.Data;
        f.Save("screens/other.json", Screen with { Id = "other", Nodes = [], Edges = [] });
        project = project with { DefaultScreen = "other", Screens = [.. project.Screens, new("other", "Other", "screens/other.json")] };
        f.Save("project.json", project);
        var audit = new TestAudit();
        await using var app = HmiApplication.Build(f.ServerArgs("dev"), s => s.AddSingleton<IAuditSink>(audit));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var stop = new Trial(f).Request("halt");
        async Task UpdateIndex(ProjectDefinition definition)
        {
            await session.SaveProjectAsync(JsonSerializer.SerializeToUtf8Bytes(definition, HmiJson.Options),
                f.Snapshot().Project.Etag, Engineer);
            Assert.Equal(definition.Screens.Count, (await session.CaptureAsync()).Project.Screens.Count);
        }
        if (reindex) await UpdateIndex(project with { Screens = [project.Screens[1]] });
        f.Edit(ScreenFile, j =>
        {
            var bindings = j["nodes"]![0]!["tagBindings"]!;
            bindings["simStart"] = "halt";
            bindings["simStop"] = "go";
        });
        if (reindex) await UpdateIndex(project);
        else await session.ReloadAsync();
        var refused = await session.WriteAsync(stop, null, null, Operator, Ct);
        Assert.Equal("STALE_NODE_BINDING", refused.Code);
        Assert.Equal(refused.RequestId, Assert.Single(audit.Entries, e => e.Action == "command.write").RequestId);
        Assert.False((await session.CaptureAsync(true)).Values!["t.On"].Value.GetBoolean());
        f.Edit(ScreenFile, j => j["revision"] = Screen.Revision + 1);
        await session.ReloadAsync();
        Assert.False((await session.WriteAsync(stop, null, null, Operator, Ct)).Ok);
        Assert.True((await session.WriteAsync(stop with { ExpectedScreenRevision = Screen.Revision + 1 },
            null, null, Operator, Ct)).Ok);
    }

    private static readonly SaveActor Engineer = new(new(2, "engineer", HmiRoles.Engineer), "127.0.0.1", false);

    [Fact]
    public async Task FaultInjectionIsAuditedBeforeAnyFeedbackIsPublished()
    {
        using var f = new SampleProject();
        Setup(f);
        var audit = new TestAudit();
        await using var app = HmiApplication.Build(f.ServerArgs("dev"), s => s.AddSingleton<IAuditSink>(audit));
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True((await session.WriteAsync(new Trial(f).Request("go"), null, null, Operator, Ct)).Ok);
        var before = (await session.CaptureAsync(true)).Values!;
        audit.Fail = true;
        await Assert.ThrowsAsync<AuditWriteException>(() => session.SetAsync(new(Word, ToJson(65)), Engineer));
        var after = (await session.CaptureAsync(true)).Values!;
        Assert.All(before, pair => Assert.Same(pair.Value, after[pair.Key]));
        audit.Fail = false;
        await session.SetAsync(new(Word, ToJson(65)), Engineer);
        var entry = audit.Entries.Last();
        Assert.Equal("simulator.fault", entry.Action);
        Assert.Equal("engineer", entry.Actor);
        Assert.Equal(Word, entry.TagId);
        Assert.Equal(0, entry.OldValue.GetInt32());
        Assert.Equal(65, entry.NewValue.GetInt32());
        Assert.Equal("drive", entry.NodeId);
        Assert.Equal(2, (await session.CaptureAsync(true)).Values!["t.Mode"].Value.GetInt32());
        await session.SetAsync(new(Word, Quality: "bad"), Engineer);
        Assert.Contains("bad", audit.Entries.Last().Reason);
    }

    [Fact]
    public async Task CannotAddUnindexedSimulatorScreenWhileSwitchingToLive()
    {
        using var f = new SampleProject();
        Setup(f);
        var page = f.Snapshot().Screens["main"].Data;
        f.Save("screens/unused.json", page with { Id = "unused" });
        f.Save(ScreenFile, page with { Nodes = [] });
        var original = f.Snapshot().Project;
        var live = original.Data with { DataSourceMode = "live",
            Screens = [.. original.Data.Screens, new("unused", "Drive", "screens/unused.json")] };
        await using var app = HmiApplication.Build(f.ServerArgs("dev"));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var result = await session.SaveProjectAsync(JsonSerializer.SerializeToUtf8Bytes(live, HmiJson.Options), original.Etag, Engineer);
        Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result).StatusCode);
        Assert.Contains("HMI_VFD_SIM", JsonSerializer.Serialize(Assert.IsAssignableFrom<IValueHttpResult>(result).Value));
        Assert.Equal(original.Etag, f.Snapshot().Project.Etag);
        Assert.True(session.IsSimulation);
    }

    [Fact]
    public void CandidateChecksDraftDriveUnitsAndWordWidthWithoutRejectingEmptyLegacyBits()
    {
        using var f = new SampleProject();
        Setup(f);
        var saved = f.Snapshot();
        var led = saved.Widgets.Data.Widgets[0] with { Id = "led-matrix",
            TagSlots = new Dictionary<string, TagSlot> { ["led1"] = new("Word", ["uint16", "uint32"], "read", false) } };
        var disk = saved with
        {
            Screens = new Dictionary<string, ProjectFile<ScreenDefinition>>(),
            Widgets = saved.Widgets with { Data = saved.Widgets.Data with { Widgets = [.. saved.Widgets.Data.Widgets, led] } }
        };
        var candidate = disk.Tags with { Data = disk.Tags.Data with { Tags = disk.Tags.Data.Tags.Select(t =>
            t.Id == "t.Hz" ? t with { Unit = "rpm" } : t).ToArray() } };
        var draft = saved.Screens["main"];
        Assert.Contains(ProjectValidator.ValidateTagCandidate(disk, candidate, draft, ct: Ct).Diagnostics, d => d.Code == "HMI_VFD_SIM");
        foreach (var bit in new object?[] { null, "", " ", 0, 15, 20, 1.2, JsonSerializer.Deserialize<JsonElement>("0.0"),
            JsonSerializer.Deserialize<JsonElement>("0e0") })
        {
            var lamp = Node("lamp", "led-matrix", new Dictionary<string, string> { ["led1"] = Word },
                new Dictionary<string, JsonElement> { ["items"] = ToJson(new[] { new { key = "led1", bit } }) });
            var page = draft with { Data = draft.Data with { Nodes = [lamp] } };
            foreach (var catalog in new[] { disk, disk with { Widgets = disk.Widgets with { Data = Bundle with { Widgets = [] } } } })
            {
                var report = ProjectValidator.ValidateTagCandidate(catalog, disk.Tags, page, ct: Ct);
                Assert.Equal(bit is 20 or 1.2, report.Diagnostics.Any(d => d.Code == "HMI_LED_BIT"));
            }
        }
    }

    private sealed class TestAudit : IAuditSink
    {
        public bool Fail { get; set; }
        public List<AuditEntry> Entries { get; } = [];
        public ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default)
        {
            if (Fail) throw new IOException("Audit unavailable");
            Entries.Add(entry);
            return ValueTask.CompletedTask;
        }
    }

    private sealed class FailedAudit : IAuditSink
    {
        public ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default)
            => ValueTask.FromException(new IOException("Audit unavailable"));
    }
}
