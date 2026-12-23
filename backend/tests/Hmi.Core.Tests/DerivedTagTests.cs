using System.Text.Json;
using Hmi.Runtime;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Modbus;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class DerivedTagTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly SaveActor Engineer = new(new(1, "engineer", HmiRoles.Engineer), "", false);
    private static TagDefinition Bit(string id, bool value = false) =>
        new(id, id, "bool", "ro", "sim", InitialValue: ToJson(value));

    private static void Extend(SampleProject fixture, params TagDefinition[] extra)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with { Tags = [.. catalog.Tags, .. extra] });
    }

    private static TagDefinition Trip(bool merge) => Bit("KM_CONFLICT") with
    {
        Derived = new("allTrue", ["KM1", "KM2"], CombineWithSource: merge),
        Address = merge ? new(S7: new("DB1.DBX1.1")) : null,
        Alarm = new(true, OnState: true, Priority: "critical")
    };

    private static void Unknown(TagRuntimeValue value) =>
        Assert.True(value is { Quality: "uncertain", Value.ValueKind: JsonValueKind.Null });

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ManualInputsImmediatelyRaiseAlarmAndRawSimulationIsIndependent(bool merge)
    {
        using var f = new SampleProject();
        Extend(f, Trip(merge), Bit("KM1"), Bit("KM2"));
        Assert.True(f.Load().Report.Valid);
        await using var app = HmiApplication.Build(f.ServerArgs("dev"));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var alarms = app.Services.GetRequiredService<IAlarmStore>();
        async Task<TagRuntimeValue> Set(string id, bool value, string quality = "simulated")
        {
            var result = await session.SetAsync(new(id, ToJson(value), quality), Engineer);
            Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result).StatusCode);
            return (await session.CaptureAsync(true)).Values!["KM_CONFLICT"];
        }

        Assert.False((await Set("KM1", true)).Value.GetBoolean());
        Assert.True((await Set("KM2", true)) is { Quality: "simulated", Value.ValueKind: JsonValueKind.True });
        Assert.True(Assert.Single(await alarms.ListActiveAsync(Ct)) is
            { TagId: "KM_CONFLICT", Priority: "critical", State: "active_unack" });
        Unknown(await Set("KM2", false, "bad"));
        Assert.Null(Assert.Single(await alarms.ListActiveAsync(Ct)).ReturnedAtMs);
        Unknown(await Set("KM1", false));
        Assert.False((await Set("KM2", true)).Value.GetBoolean());
        Assert.NotNull(Assert.Single(await alarms.ListActiveAsync(Ct)).ReturnedAtMs);
        if (!merge)
        {
            var rejected = await session.SetAsync(new("KM_CONFLICT", ToJson(true)), Engineer);
            Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(rejected).StatusCode);
            return;
        }

        Assert.True((await Set("KM_CONFLICT", true)).Value.GetBoolean());
        Assert.True((await Set("KM1", false, "uncertain")).Value.GetBoolean());
        Unknown(await Set("KM_CONFLICT", false));
        Assert.False((await Set("KM1", false)).Value.GetBoolean());
        Assert.True((await Set("KM1", true)).Value.GetBoolean());
        // A quality-only edit must not copy the effective true result back into the raw false bit.
        await session.SetAsync(new("KM_CONFLICT", Quality: "simulated"), Engineer);
        f.Edit("tags.json", root => root["tags"]![0]!["name"] = "renamed");
        await session.ReloadAsync();
        Assert.False((await Set("KM1", false)).Value.GetBoolean());
        Unknown(await Set("KM_CONFLICT", false, "bad"));
        Assert.True((await Set("KM1", true)).Value.GetBoolean());
        Assert.False((await session.WriteAsync(new("KM_CONFLICT", ToJson(false), true), null, null, Engineer.Principal, Ct)).Ok);
    }

    [Fact]
    public async Task FirstSnapshotAndReloadEvaluateRulesBeforeAlarms()
    {
        using var f = new SampleProject();
        Extend(f, Trip(false), Bit("KM1", true), Bit("KM2", true));
        await using var app = HmiApplication.Build(f.ServerArgs("dev"));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var (snapshot, alarms) = await session.SubscribeAsync(_ => { }, Ct);
        Assert.True(snapshot.Values!["KM_CONFLICT"].Value.GetBoolean());
        Assert.Equal("critical", Assert.Single(alarms).Priority);
        f.Edit("tags.json", root => root["tags"]!.AsArray()[^1]!["initialValue"] = false);
        await session.ReloadAsync();
        Assert.False((await session.CaptureAsync(true)).Values!["KM_CONFLICT"].Value.GetBoolean());
        var store = app.Services.GetRequiredService<IAlarmStore>();
        Assert.NotNull(Assert.Single(await store.ListActiveAsync(Ct)).ReturnedAtMs);
    }

    [Theory]
    [InlineData(false, true, true, false, 1)]
    [InlineData(true, false, false, true, 2)]
    [InlineData(true, false, true, false, 0)]
    [InlineData(false, false, false, false, 0)]
    [InlineData(false, true, false, true, 3)]
    [InlineData(true, true, true, false, 3)]
    [InlineData(false, false, true, true, 3)]
    [InlineData(null, true, true, false, null)]
    [InlineData(false, true, null, false, null)]
    [InlineData(false, true, true, null, null)]
    [InlineData(true, null, true, false, null)]
    [InlineData(true, true, null, false, 3)]
    [InlineData(null, true, false, true, 3)]
    public void DualMeasurementTruthTable(bool? short1, bool? measure1, bool? short2, bool? measure2, int? expected)
    {
        TagDefinition And(string id, params string[] inputs) => Bit(id) with { Derived = new("allTrue", inputs) };
        TagDefinition Input(string id, bool? state) => Bit(id) with { InitialValue = ToJson(state) };
        var store = new InMemoryTagStore();
        var simulator = new SimulatorDriver(store);
        // Reverse declaration order and a conflict shared by several branches exercise the dependency graph.
        var catalog = new TagCatalog("1.0", [new("sim", "simulator", true)],
        [
            new("mode", "Mode", "uint16", "ro", "sim", Derived: new("intCases", Cases:
                [new(3, ["conflict"]), new(1, ["dut"]), new(2, ["peer"])], DefaultValue: 0)),
            Bit("conflict") with { Derived = new("anyTrue", ["both", "trip1", "trip2"]) },
            Bit("dut") with { Derived = new("boolMatch", AllTrue: ["m1", "s2"], AllFalse: ["s1", "m2"]) },
            Bit("peer") with { Derived = new("boolMatch", AllTrue: ["m2", "s1"], AllFalse: ["s2", "m1"]) },
            And("both", "m1", "m2"), And("trip1", "s1", "m1"), And("trip2", "s2", "m2"),
            Input("s1", short1), Input("m1", measure1), Input("s2", short2), Input("m2", measure2)
        ]);
        simulator.Configure(catalog, true);
        var mode = store.Get("mode")!;
        if (expected.HasValue)
        {
            Assert.Equal("simulated", mode.Quality);
            Assert.Equal(expected.Value, mode.Value.GetInt32());
        }
        else Unknown(mode);
        if (short1 is null || measure1 is null || short2 is null || measure2 is null)
        {
            Unknown(store.Get("dut")!);
            Unknown(store.Get("peer")!);
        }
    }

    [Fact]
    public void MissingWrongTypeAndUncertainDoNotProduceNormalOrDefaultStates()
    {
        var store = new InMemoryTagStore();
        var a = Bit("a");
        var b = Bit("b");
        var mode = new TagDefinition("mode", "mode", "uint32", "ro", "sim",
            Derived: new("intCases", Cases: [new(uint.MaxValue, ["b"]), new(1, AllFalse: ["a"])]));
        var catalog = new TagCatalog("1.0", [new("sim", "simulator", true)],
            [mode, a, b, Bit("all") with { Derived = new("allTrue", ["a", "b"]) },
             Bit("any") with { Derived = new("anyTrue", ["a", "b"]) }]);
        store.Apply([Value("a", false, "good")], configure: catalog);
        void CheckUnknown()
        {
            Unknown(store.Get("all")!);
            Unknown(store.Get("any")!);
            Unknown(store.Get("mode")!);
        }
        CheckUnknown();
        store.Apply([new("b", ToJson(1), "good", 2)]);
        CheckUnknown();
        store.Apply([Value("b", true, "uncertain")]);
        CheckUnknown();
        store.Apply([Value("b", true, "good")]);
        Assert.Equal(uint.MaxValue, store.Get("mode")!.Value.GetUInt32());
        Assert.Equal("good", store.Get("mode")!.Quality);
        store.Apply([Value("a", true), Value("b", false)]);
        Unknown(store.Get("mode")!);
        Assert.Equal("simulated", store.Get("any")!.Quality);
        store.Apply([], ["b"]);
        Unknown(store.Get("all")!);
        Assert.True(store.Get("any")!.Value.GetBoolean());
    }

    [Fact]
    public void InvalidRulesAreRejectedInBothProjectAndCandidateValidation()
    {
        using var f = new SampleProject();
        var original = f.Snapshot();
        Extend(f, Bit("a") with { Derived = new("anyTrue", ["b"]) },
            Bit("b") with { Derived = new("boolMatch", AllFalse: ["a"]) },
            Bit("self") with { Derived = new("allTrue", ["self"]) },
            Bit("write") with { Access = "rw", Derived = new("allTrue", [Status]) },
            Bit("invalid") with { Derived = new("allTrue", ["missing", "temperature", Close]) },
            Bit("empty") with { Derived = new("boolMatch") },
            Bit("raw") with { Derived = new("allTrue", [Status], CombineWithSource: true) },
            new("large", "large", "uint16", "ro", "sim", Derived: new("intCases",
                Cases: [new(65536, [Status])], DefaultValue: -1)));
        var load = f.Load();
        var candidate = ProjectValidator.ValidateTagCandidate(original, load.Snapshot!.Tags, ct: Ct);
        foreach (var report in new[] { load.Report, candidate })
        {
            var errors = report.Diagnostics.Where(d => d is { Code: "HMI015", Severity: "error" }).ToArray();
            Assert.Equal(3, errors.Count(d => d.Message.Contains("循环")));
            Assert.Contains(errors, d => d.Path.EndsWith("/access"));
            Assert.Equal(3, errors.Count(d => d.Path.Contains("/inputs/")));
            Assert.Contains(errors, d => d.Message.Contains("empty"));
            Assert.Contains(errors, d => d.Path.EndsWith("/combineWithSource"));
            Assert.Contains(errors, d => d.Path.EndsWith("/cases/0/value"));
            Assert.Contains(errors, d => d.Path.EndsWith("/defaultValue"));
        }
        var store = new InMemoryTagStore();
        new SimulatorDriver(store).Configure(load.Snapshot.Tags.Data, true);
        Unknown(store.Get("self")!);
        Unknown(store.Get("a")!);
    }

    [Theory]
    [InlineData("""{"op":"script","code":"a"}""")]
    [InlineData("""{"op":"allTrue","inputs":[]}""")]
    [InlineData("""{"op":"intCases","cases":[{"value":0.1}]}""")]
    [InlineData("""{"op":"intCases","cases":[{"value":1e500}]}""")]
    [InlineData("""{"op":"intCases","cases":[{"value":1}],"defaultValue":1e-500}""")]
    public void SchemaRejectsMalformedRules(string json)
    {
        using var f = new SampleProject();
        f.Edit("tags.json", root => root["tags"]![0]!["derived"] = System.Text.Json.Nodes.JsonNode.Parse(json));
        Assert.Null(f.Load().Snapshot);
    }

    [Fact]
    public async Task ModbusAndAdsOnlyPollPhysicalInputsAndRecomputeAcrossDevices()
    {
        using var f = new SampleProject();
        var initial = f.Snapshot().Tags.Data;
        f.Edit("project.json", project => project["dataSourceMode"] = "live");
        f.Save("tags.json", initial with
        {
            Devices = [.. initial.Devices, new("ads", "beckhoff-ads", true, Ads: new("local")),
                new("mb", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502))],
            Tags = [.. initial.Tags,
                Bit("a") with { DeviceId = "ads", Address = new(Ads: new("GVL.Input", "BOOL")) },
                Bit("b") with { DeviceId = "mb", Address = new(Modbus: new("coil", 0)) },
                Bit("trip") with { DeviceId = "ads", Derived = new("allTrue", ["a", "b"]) },
                Bit("summary") with { DeviceId = "mb", Derived = new("anyTrue", ["trip"]) }]
        });
        Assert.True(f.Load().Report.Valid);
        await using var app = HmiApplication.Build([.. f.ServerArgs("dev"), "--HMI_ADS_TARGETS=local:851",
            "--HMI_MODBUS_TCP_TARGETS=127.0.0.1:502"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.AdsChanges.TryRead(out var ads));
        Assert.True(session.ModbusChanges.TryRead(out var mb));
        var adsDevice = Assert.Single(ads.Devices);
        var mbDevice = Assert.Single(mb.Devices);
        Assert.Equal("a", Assert.Single(adsDevice.TagIds));
        Assert.Equal("b", Assert.Single(mbDevice.TagIds));
        Assert.All((await session.DeviceStatusAsync(Ct)).Devices, entry => Assert.Empty(entry.Issues));
        await session.ApplyAdsAsync(adsDevice, new AdsPollEvent.Batch(1, 0, 1, [Value("a", true, "good")], [], true), Ct);
        Unknown((await session.CaptureAsync(true)).Values!["summary"]);
        await session.ApplyModbusAsync(mbDevice, new ModbusPollEvent.Block(1, mbDevice.Blocks[0],
            [Value("b", true, "good")], [], true), Ct);
        Assert.True((await session.CaptureAsync(true)).Values!["summary"] is
            { Quality: "good", Value.ValueKind: JsonValueKind.True });
        await session.ApplyModbusAsync(mbDevice, new ModbusPollEvent.Disconnected(2, "disconnected", "gone"), Ct);
        Unknown((await session.CaptureAsync(true)).Values!["summary"]);
    }
}
