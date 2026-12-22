using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Hmi.Runtime.Ads;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ModbusLoopbackPeer;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class MultiProtocolSessionTests
{
    private const string AdsDevice = "ads1";
    private const string ModbusDevice = "bench";
    private const string SimulatorDevice = "sim";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task DriftReportsPausedTurbinesAndResumesOnTheSameSwitch()
    {
        using var fixture = new SampleProject();
        var tags = fixture.Snapshot().Tags.Data;
        var sim = new DeviceDefinition("sim-2", "simulator", false);
        var turbine = new TagDefinition("3D_1KM_IA", "A相电流", "float64", "ro", sim.Id, InitialValue: ToJson(51.6));
        var setup = tags with { Devices = [.. tags.Devices, sim], Tags = [.. tags.Tags, turbine] };
        fixture.Save("tags.json", setup);
        await using var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        var session = app.Services.GetRequiredService<ProjectSession>();
        var pending = Assert.IsAssignableFrom<Microsoft.AspNetCore.Http.IValueHttpResult>(await session.SetDriftAsync(true));
        Assert.Equal(0, ToJson(pending.Value).GetProperty("eligibleCount").GetInt32());
        await session.SampleHistoryAsync(Ct);
        Assert.Equal(51.6, (await session.CaptureAsync(true)).Values![turbine.Id].Value.GetDouble());
        fixture.Save("tags.json", setup with { Devices = [.. tags.Devices, sim with { Enabled = true }] });
        await session.ReloadAsync();
        await session.SampleHistoryAsync(Ct);
        var running = Assert.IsAssignableFrom<Microsoft.AspNetCore.Http.IValueHttpResult>(await session.GetDriftAsync());
        Assert.Equal(1, ToJson(running.Value).GetProperty("eligibleCount").GetInt32());
        Assert.NotEqual(51.6, (await session.CaptureAsync(true)).Values![turbine.Id].Value.GetDouble());
    }

    [Fact]
    public async Task PausingAndResumingOneDeviceKeepsOtherConnectionsHandlesAndReadings()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        var other = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer,
            [new("ads2", "beckhoff-ads", true, 120, Ads: new("local", 852))],
            [new("ads2.value", "Second ADS", "float64", "ro", "ads2",
                Address: new(Ads: new("GVL.Value", "LREAL")), History: new(true, "cov"))]);
        await using var app = await StartAsync(fixture, peer, ads, ct, other);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        await WaitDevices(client, s => s.Devices.Single(d => d.DeviceId == "ads2").State == "connected", ct);
        var otherSegment = Continuity(await WaitNumber(client, "ads2.value", "good", 42.5, ct));
        var benchSegment = Continuity(await WaitNumber(client, "bench.temp", "good", 25.5, ct));
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        CheckConnections(1, 1);

        await Toggle(AdsDevice, false);
        AssertBad(await GetValues(client, ct), "ads.value");
        await CheckModbus(26.5f);
        await CheckOther(43.5);
        CheckConnections(1, 1);

        await Toggle(AdsDevice, true);
        var adsSegment = Continuity(await WaitNumber(client, "ads.value", "good", 42.5, ct));
        await CheckModbus(27.5f);
        await CheckOther(44.5);
        CheckConnections(2, 1);

        await Toggle(ModbusDevice, false);
        AssertBad(await GetValues(client, ct), "bench.temp");
        await CheckAds(45.5);
        await CheckOther(46.5);
        CheckConnections(2, 1);

        await Toggle(ModbusDevice, true);
        await WaitNumber(client, "bench.temp", "good", 27.5, ct);
        await CheckAds(47.5);
        await CheckOther(48.5);
        CheckConnections(2, 2);
        var history = app.Services.GetRequiredService<IHistorianStore>();
        var samples = await history.QueryAsync("ads2.value", 0, long.MaxValue, 100, ct);
        Assert.Equal(new[] { 42.5, 43.5, 44.5, 46.5, 48.5 },
            samples.SkipWhile(s => s.Quality != "good").Select(s => s.Value.GetDouble()));
        peer.AssertHealthy();

        async Task Toggle(string id, bool enabled)
        {
            catalog["devices"]!.AsArray().Single(node => node!["id"]!.GetValue<string>() == id)!["enabled"] = enabled;
            await SaveCatalog(client, catalog, ct);
            var status = await WaitDevices(client, snapshot =>
                snapshot.Devices.Single(d => d.DeviceId == id).State == (enabled ? "connected" : "disabled"), ct);
            Assert.Equal("connected", status.Devices.Single(d => d.DeviceId == "ads2").State);
        }

        async Task CheckOther(double value)
        {
            other.SetDouble("GVL.Value", value);
            Assert.Equal(otherSegment, Continuity(await WaitNumber(client, "ads2.value", "good", value, ct)));
        }

        async Task CheckModbus(float value)
        {
            peer.SetValues(new(false, false, value, 1500));
            Assert.Equal(benchSegment, Continuity(await WaitNumber(client, "bench.temp", "good", value, ct)));
        }

        async Task CheckAds(double value)
        {
            ads.SetDouble("GVL.Value", value);
            Assert.Equal(adsSegment, Continuity(await WaitNumber(client, "ads.value", "good", value, ct)));
        }

        void CheckConnections(int expectedAds, int expectedModbus)
        {
            Assert.Equal(expectedModbus, peer.Connections);
            Assert.Equal(expectedAds, ads.Connections);
            Assert.Equal(1, other.Connections);
            Assert.Equal(1, other.HandlesCreated);
        }
    }

    [Fact]
    public async Task PointEditsRestartOnlyTheOwnerAndBlockedTargetsStopReading()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        var adsConfig = catalog["devices"]![0]!["ads"]!;
        var point = tags.Single(tag => tag!["id"]!.GetValue<string>() == "ads.value")!;
        tags.Remove(point);
        tags.Insert(0, point);
        point["name"] = "Renamed";
        adsConfig["excludeSystemVars"] = true; // Same as the omitted default.
        await SaveCatalog(client, catalog, ct);
        ads.SetDouble("GVL.Value", 43.5);
        await WaitNumber(client, "ads.value", "good", 43.5, ct);
        Assert.Equal(1, ads.Connections);
        Assert.Equal(3, ads.HandlesCreated);

        ads.SetDouble("GVL.Replacement", 55.5);
        point["address"]!["ads"]!["symbolPath"] = "GVL.Replacement";
        await SaveCatalog(client, catalog, ct);
        await WaitNumber(client, "ads.value", "good", 55.5, ct);
        Assert.Equal(2, ads.Connections);
        Assert.Equal(1, peer.Connections);

        tags.Single(tag => tag!["id"]!.GetValue<string>() == "bench.temp")!["address"]!["modbus"]!["scale"] = 2;
        await SaveCatalog(client, catalog, ct);
        await WaitNumber(client, "bench.temp", "good", 51, ct);
        Assert.Equal(2, peer.Connections);
        Assert.Equal(2, ads.Connections);

        adsConfig["adsPort"] = 853;
        await SaveCatalog(client, catalog, ct);
        Assert.Equal("blocked", (await GetDevices(client, ct)).Devices.Single(d => d.DeviceId == AdsDevice).State);
        AssertBad(await GetValues(client, ct), "ads.value");
        peer.SetValues(new(false, false, 26.5f, 1500));
        await WaitNumber(client, "bench.temp", "good", 53, ct);
        Assert.Equal(2, peer.Connections);
        Assert.Equal(2, ads.Connections);
        while (ads.HandlesReleased < 6) await Task.Delay(15, ct);
        Assert.Equal(6, ads.HandlesReleased);
        peer.AssertHealthy();
    }

    [Fact]
    public async Task RapidPauseAndResumeRejectsLateAdsReadingsEvenWhenNotificationsCoalesce()
    {
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        // No hosted reader: the bounded queue will replace the pause notification with the resume.
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"), "--HMI_ADS_TARGETS=local:851",
            $"--HMI_MODBUS_TCP_TARGETS={peer.Target}"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.AdsChanges.TryRead(out var first));
        Assert.True(session.ModbusChanges.TryRead(out var modbus));
        foreach (var enabled in new[] { false, true })
        {
            fixture.Edit("tags.json", json => json["devices"]![0]!["enabled"] = enabled);
            await session.ReloadAsync();
        }
        Assert.True(session.AdsChanges.TryRead(out var resumed));
        Assert.True(session.ModbusChanges.TryRead(out var unchanged));
        Assert.Same(Assert.Single(modbus.Devices), Assert.Single(unchanged.Devices));
        var reading = new AdsPollEvent.Batch(100, 0, 1, [new("ads.value", ToJson(77.5), "good", 100)], [], true);
        Assert.False(await session.ApplyAdsAsync(Assert.Single(first.Devices), reading, Ct));
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values!["ads.value"].Quality);
        Assert.True(await session.ApplyAdsAsync(Assert.Single(resumed.Devices), reading, Ct));
        Assert.Equal(77.5, (await session.CaptureAsync(true)).Values!["ads.value"].Value.GetDouble());
    }

    [Fact]
    public async Task LiveAuxiliarySimulatorStaysDisabledAcrossUnrelatedReloadsUntilResumed()
    {
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        fixture.Edit("tags.json", json => json["devices"]![2]!["enabled"] = false);
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json")]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var history = app.Services.GetRequiredService<IHistorianStore>();
        var frozen = (await session.CaptureAsync(true)).Values!["sim.value"];
        Assert.Equal("bad", frozen.Quality);
        Assert.Equal(JsonValueKind.Null, frozen.Value.ValueKind);
        await session.SampleHistoryAsync(Ct);
        fixture.Edit("tags.json", json => json["devices"]![0]!["enabled"] = false);
        await session.ReloadAsync();
        await session.SampleHistoryAsync(Ct);
        Assert.Same(frozen, (await session.CaptureAsync(true)).Values!["sim.value"]);
        Assert.Empty(await history.QueryAsync("sim.value", 0, long.MaxValue, 10, Ct));

        fixture.Edit("tags.json", json => json["devices"]![2]!["enabled"] = true);
        await session.ReloadAsync();
        var resumed = (await session.CaptureAsync(true)).Values!["sim.value"];
        Assert.Equal("simulated", resumed.Quality);
        Assert.Equal(12.5, resumed.Value.GetDouble());
        Assert.Single(await history.QueryAsync("sim.value", 0, long.MaxValue, 10, Ct));
    }

    [Fact]
    public async Task SimulatorPauseFreezesOnlyItsOwnValuesTimestampsAndAutomaticHistory()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        catalog = catalog with
        {
            Devices = [.. catalog.Devices, new("sim-a", "simulator", false), new("sim-b", "simulator", true)],
            Tags = [.. catalog.Tags, Point("sim-a"), Point("sim-b")]
        };
        fixture.Save("tags.json", catalog);
        // Drive the same ticks as HistorianHostedService without a competing wall-clock timer.
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json")]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var history = app.Services.GetRequiredService<IHistorianStore>();
        await session.SetDriftAsync(true);
        var initial = (await session.CaptureAsync(true)).Values!;
        Assert.Equal(100, initial["sim-a.value"].Value.GetDouble());
        var paused = await Tick();
        Assert.Same(initial["sim-a.value"], paused["sim-a.value"]);
        AssertAdvanced(initial, paused, "sim-b.value");
        Assert.Empty(await history.QueryAsync("sim-a.value", 0, long.MaxValue, 10, Ct));
        Assert.Single(await history.QueryAsync("sim-b.value", 0, long.MaxValue, 10, Ct));

        await EnableA(true);
        var resumed = await Tick();
        AssertAdvanced(paused, resumed, "sim-a.value");
        AssertAdvanced(paused, resumed, "sim-b.value");
        Assert.Single(await history.QueryAsync("sim-a.value", 0, long.MaxValue, 10, Ct));

        await EnableA(false);
        var stopped = await Tick();
        Assert.Same(resumed["sim-a.value"], stopped["sim-a.value"]);
        AssertAdvanced(resumed, stopped, "sim-b.value");
        Assert.Single(await history.QueryAsync("sim-a.value", 0, long.MaxValue, 10, Ct));

        static TagDefinition Point(string id) => new(id + ".value", id, "float64", "ro", id,
            InitialValue: ToJson(100.0), History: new(true, "interval", 0.01));

        async Task EnableA(bool enabled)
        {
            fixture.Edit("tags.json", json =>
                json["devices"]!.AsArray().Single(node => node!["id"]!.GetValue<string>() == "sim-a")!["enabled"] = enabled);
            await session.ReloadAsync();
            var status = await session.DeviceStatusAsync(Ct);
            Assert.Equal(enabled ? "simulated" : "disabled", status.Devices.Single(d => d.DeviceId == "sim-a").State);
        }

        async Task<IReadOnlyDictionary<string, TagRuntimeValue>> Tick()
        {
            await Task.Delay(25, Ct);
            await session.SampleHistoryAsync(Ct);
            return (await session.CaptureAsync(true)).Values!;
        }

        static void AssertAdvanced(IReadOnlyDictionary<string, TagRuntimeValue> before,
            IReadOnlyDictionary<string, TagRuntimeValue> after, string id)
        {
            Assert.NotEqual(before[id].Value.GetDouble(), after[id].Value.GetDouble());
            Assert.True(after[id].TsMs > before[id].TsMs);
        }
    }

    [Fact]
    public async Task LiveMixedProtocolsAggregateStatusAndStreamValuesOverHttpAndWebSocket()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);

        var status = await WaitMixedConnected(client, ct);
        Assert.Equal("live", status.Mode);
        Assert.Equal(new[] { AdsDevice, ModbusDevice, SimulatorDevice }, status.Devices.Select(device => device.DeviceId));
        Assert.Equal(fixture.Snapshot().Tags.Etag, status.TagsEtag);
        var adsStatus = status.Devices[0];
        Assert.Equal("connected", adsStatus.State);
        Assert.Equal("Run", adsStatus.AdsState);
        Assert.Equal(1u, adsStatus.SymbolVersion);
        Assert.Equal(3, adsStatus.ActiveHandleCount);
        Assert.Equal(1, adsStatus.BatchCount);
        Assert.NotNull(adsStatus.LastCycleMs);
        Assert.NotNull(adsStatus.LastSuccessMs);
        Assert.NotNull(adsStatus.LastAttemptMs);
        Assert.Equal(0, adsStatus.FailureCount);
        Assert.Empty(adsStatus.Issues);
        var modbusStatus = status.Devices[1];
        Assert.Equal("connected", modbusStatus.State);
        Assert.Null(modbusStatus.AdsState);
        Assert.Null(modbusStatus.SymbolVersion);
        Assert.Null(modbusStatus.ActiveHandleCount);
        Assert.Null(modbusStatus.BatchCount);
        Assert.Null(modbusStatus.LastCycleMs);
        Assert.Empty(modbusStatus.Issues);
        var simulatorStatus = status.Devices[2];
        Assert.Equal("simulated", simulatorStatus.State);
        Assert.Equal("该模拟器设备提供仿真数据。", simulatorStatus.Message);
        Assert.Empty(simulatorStatus.Issues);
        Assert.Null(simulatorStatus.LastSuccessMs);
        Assert.Null(simulatorStatus.LastAttemptMs);

        var values = await GetValues(client, ct);
        AssertValue(values, "ads.status", "good", value => Assert.True(value.GetBoolean()));
        AssertValue(values, "ads.value", "good", value => Assert.Equal(42.5, value.GetDouble()));
        AssertValue(values, "bench.interlock", "good", value => Assert.False(value.GetBoolean()));
        AssertValue(values, "bench.temp", "good", value => Assert.Equal(25.5, value.GetDouble()));
        AssertValue(values, "bench.speed", "good", value => Assert.Equal(1500, value.GetInt32()));
        AssertValue(values, "sim.status", "simulated", value => Assert.False(value.GetBoolean()));
        AssertValue(values, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));
        AssertValue(values, "sim.rw", "simulated", value => Assert.False(value.GetBoolean()));

        using var webSocket = await ConnectSocket(client, ct);
        var snapshot = await WaitFrame(webSocket, frame =>
            frame.GetProperty("type").GetString() == "tag_snapshot", ct);
        var snapshotValues = snapshot.GetProperty("payload").GetProperty("values");
        AssertValue(snapshotValues, "ads.status", "good", value => Assert.True(value.GetBoolean()));
        AssertValue(snapshotValues, "bench.temp", "good", value => Assert.Equal(25.5, value.GetDouble()));
        AssertValue(snapshotValues, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));

        await webSocket.SendAsync(new ArraySegment<byte>("""{"type":"subscribe_screen","screenId":"main"}"""u8.ToArray()),
            WebSocketMessageType.Text, true, ct);
        var topology = await WaitFrame(webSocket, frame => frame.GetProperty("type").GetString() == "topology_state", ct);
        Assert.Equal("energized", topology.GetProperty("payload").GetProperty("ports").GetProperty("qf:bottom").GetString());

        ads.SetDouble("GVL.Value", 43.5);
        peer.SetValues(new ModbusValues(false, false, 30.5f, 1600));
        await WaitNumber(client, "ads.value", "good", 43.5, ct);
        await WaitNumber(client, "bench.temp", "good", 30.5, ct);
        await WaitNumber(client, "bench.speed", "good", 1600, ct);

        var changes = new Dictionary<string, double>(StringComparer.Ordinal);
        while (!Updated("ads.value", 43.5) || !Updated("bench.temp", 30.5) || !Updated("bench.speed", 1600))
        {
            var frame = await WaitFrame(webSocket, item =>
            {
                var type = item.GetProperty("type").GetString();
                return type is "tag_delta" or "tag_snapshot";
            }, ct);
            var payload = frame.GetProperty("payload");
            if (frame.GetProperty("type").GetString() == "tag_snapshot")
            {
                foreach (var property in payload.GetProperty("values").EnumerateObject())
                    Record(property.Name, property.Value);
            }
            else
            {
                foreach (var change in payload.GetProperty("changes").EnumerateArray())
                    Record(change.GetProperty("id").GetString()!, change);
            }
        }
        Assert.Equal(43.5, changes["ads.value"]);
        Assert.Equal(30.5, changes["bench.temp"]);
        Assert.Equal(1600, changes["bench.speed"]);
        AssertValue(await GetValues(client, ct), "sim.value", "simulated",
            value => Assert.Equal(12.5, value.GetDouble()));
        peer.AssertHealthy();

        bool Updated(string id, double expected) =>
            changes.TryGetValue(id, out var seen) && Math.Abs(seen - expected) < 1e-6;

        void Record(string id, JsonElement tag)
        {
            if (tag.GetProperty("quality").GetString() == "good" &&
                tag.GetProperty("value").ValueKind == JsonValueKind.Number)
                changes[id] = tag.GetProperty("value").GetDouble();
        }
    }

    [Theory]
    [InlineData("stop")]
    [InlineData("disconnect")]
    public async Task AdsInterruptionOnlyInvalidatesAdsPointsAndOtherProtocolsKeepRefreshing(string interruption)
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        await WaitNumber(client, "ads.value", "good", 42.5, ct);
        await WaitNumber(client, "bench.temp", "good", 25.5, ct);
        await WaitNumber(client, "sim.value", "simulated", 12.5, ct);
        var adsContinuity = Continuity((await GetValues(client, ct)).GetProperty("ads.value"));

        if (interruption == "stop")
            ads.SetState(new AdsDeviceStateInfo(AdsStateKind.Stop, 6, 0, SymbolVersion: null));
        else
            ads.FailState(new AdsClientException("HMI_ADS_DISCONNECTED", "ADS 设备连接已中断。"));

        var expectedState = interruption == "stop" ? "plc_stopped" : "disconnected";
        var failed = await WaitDevices(client, status =>
            status.Devices.Single(device => device.DeviceId == AdsDevice).State == expectedState, ct);
        var failedAds = failed.Devices.Single(device => device.DeviceId == AdsDevice);
        Assert.True(failedAds.FailureCount >= 1);
        if (interruption == "stop")
        {
            Assert.Equal("Stop", failedAds.AdsState);
            Assert.Contains(failedAds.Issues, issue => issue.Code == "HMI_ADS_PLC_STOPPED");
            Assert.Equal(0, failedAds.ActiveHandleCount);
        }
        else
        {
            Assert.Null(failedAds.AdsState);
            Assert.Contains(failedAds.Issues, issue => issue.Code == "HMI_ADS_DISCONNECTED");
        }
        await WaitBad(client, "ads.status", ct);
        await WaitBad(client, "ads.value", ct);

        peer.SetValues(new ModbusValues(false, false, 31.5f, 1750));
        await WaitNumber(client, "bench.temp", "good", 31.5, ct);
        await WaitNumber(client, "bench.speed", "good", 1750, ct);
        await WaitNumber(client, "sim.value", "simulated", 12.5, ct);
        var midValues = await GetValues(client, ct);
        AssertBad(midValues, "ads.status");
        AssertBad(midValues, "ads.value");
        AssertValue(midValues, "bench.temp", "good", value => Assert.Equal(31.5, value.GetDouble()));
        AssertValue(midValues, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));
        var midAds = (await GetDevices(client, ct)).Devices.Single(device => device.DeviceId == AdsDevice);
        Assert.True(midAds.State is "plc_stopped" or "disconnected" or "retrying");
        Assert.Equal("connected", (await GetDevices(client, ct)).Devices.Single(device => device.DeviceId == ModbusDevice).State);

        ads.SetBool("GVL.Status", false);
        ads.SetDouble("GVL.Value", 47.5);
        ads.ClearStateFailure();
        ads.SetState(new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 2));
        await WaitNumber(client, "ads.value", "good", 47.5, ct);
        await WaitBool(client, "ads.status", "good", false, ct);
        var recovered = await WaitDevices(client, status =>
            status.Devices.Single(device => device.DeviceId == AdsDevice) is { State: "connected", SymbolVersion: 2 }, ct);
        var recoveredAds = recovered.Devices.Single(device => device.DeviceId == AdsDevice);
        Assert.Equal("Run", recoveredAds.AdsState);
        Assert.Equal(3, recoveredAds.ActiveHandleCount);
        Assert.Equal(0, recoveredAds.FailureCount);
        Assert.Empty(recoveredAds.Issues);
        var recoveredValues = await GetValues(client, ct);
        Assert.NotEqual(adsContinuity, Continuity(recoveredValues.GetProperty("ads.value")));
        AssertValue(recoveredValues, "bench.temp", "good", value => Assert.Equal(31.5, value.GetDouble()));
        AssertValue(recoveredValues, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));
        peer.AssertHealthy();
    }

    [Fact]
    public async Task ModbusDisconnectOnlyInvalidatesModbusPointsAndAdsAndSimulatorKeepRefreshing()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        await WaitNumber(client, "ads.value", "good", 42.5, ct);
        await WaitNumber(client, "bench.temp", "good", 25.5, ct);
        await WaitNumber(client, "sim.value", "simulated", 12.5, ct);

        peer.DisconnectAndPause();
        var disconnected = await WaitDevices(client, status =>
            status.Devices.Single(device => device.DeviceId == ModbusDevice).State == "disconnected", ct);
        var modbusStatus = disconnected.Devices.Single(device => device.DeviceId == ModbusDevice);
        Assert.Contains(modbusStatus.Issues, issue => issue.Code == "HMI_MODBUS_DISCONNECTED");
        await WaitBad(client, "bench.temp", ct);
        await WaitBad(client, "bench.speed", ct);

        ads.SetBool("GVL.Status", false);
        ads.SetDouble("GVL.Value", 55.5);
        await WaitNumber(client, "ads.value", "good", 55.5, ct);
        await WaitBool(client, "ads.status", "good", false, ct);
        await WaitNumber(client, "sim.value", "simulated", 12.5, ct);
        var values = await GetValues(client, ct);
        AssertBad(values, "bench.temp");
        AssertBad(values, "bench.speed");
        AssertValue(values, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));
        var status = await GetDevices(client, ct);
        Assert.Equal("connected", status.Devices.Single(device => device.DeviceId == AdsDevice).State);
        Assert.Equal("simulated", status.Devices.Single(device => device.DeviceId == SimulatorDevice).State);
        peer.AssertHealthy();
    }

    [Fact]
    public async Task OnlineTagSavePreservesContinuingAdsAndModbusContinuityAndDropsDeletedTags()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer, extraTags:
            [new TagDefinition("sim.extra", "Extra", "bool", "ro", SimulatorDevice, InitialValue: ToJson(false))]);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        await WaitNumber(client, "ads.value", "good", 42.5, ct);
        await WaitNumber(client, "bench.temp", "good", 25.5, ct);
        await WaitBool(client, "sim.extra", "simulated", false, ct);
        var before = await GetValues(client, ct);
        AssertValue(before, "sim.extra", "simulated", value => Assert.False(value.GetBoolean()));
        var adsSegment = Continuity(before.GetProperty("ads.value"));
        var modbusTempSegment = Continuity(before.GetProperty("bench.temp"));
        var modbusSpeedSegment = Continuity(before.GetProperty("bench.speed"));
        var statusBefore = await GetDevices(client, ct);

        var candidate = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = candidate["tags"]!.AsArray();
        tags.Single(tag => tag!["id"]!.GetValue<string>() == "sim.value")!["initialValue"] = 33.25;
        tags.Remove(tags.Single(tag => tag!["id"]!.GetValue<string>() == "sim.extra")!);
        using (var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(candidate) })
        {
            put.Headers.TryAddWithoutValidation("If-Match", $"\"{statusBefore.TagsEtag}\"");
            using var saved = await client.SendAsync(put, ct);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        }

        await WaitNumber(client, "sim.value", "simulated", 33.25, ct);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var snapshot = (await session.CaptureAsync(includeValues: true)).Values!;
        Assert.False(snapshot.ContainsKey("sim.extra"));
        var after = await GetValues(client, ct);
        Assert.False(after.TryGetProperty("sim.extra", out _));
        Assert.Equal(adsSegment, Continuity(after.GetProperty("ads.value")));
        Assert.Equal(modbusTempSegment, Continuity(after.GetProperty("bench.temp")));
        Assert.Equal(modbusSpeedSegment, Continuity(after.GetProperty("bench.speed")));
        AssertValue(after, "sim.value", "simulated", value => Assert.Equal(33.25, value.GetDouble()));

        await WaitDevices(client, status =>
            status.Devices.Single(device => device.DeviceId == AdsDevice).State == "connected" &&
            status.Devices.Single(device => device.DeviceId == ModbusDevice).State == "connected", ct);
        ads.SetDouble("GVL.Value", 56.5);
        peer.SetValues(new ModbusValues(false, false, 34.5f, 1850));
        await WaitNumber(client, "ads.value", "good", 56.5, ct);
        await WaitNumber(client, "bench.speed", "good", 1850, ct);
        var refreshed = await GetValues(client, ct);
        Assert.Equal(adsSegment, Continuity(refreshed.GetProperty("ads.value")));
        Assert.Equal(modbusTempSegment, Continuity(refreshed.GetProperty("bench.temp")));
        Assert.Equal(modbusSpeedSegment, Continuity(refreshed.GetProperty("bench.speed")));
        AssertValue(refreshed, "sim.value", "simulated", value => Assert.Equal(33.25, value.GetDouble()));
        peer.AssertHealthy();
    }

    [Fact]
    public async Task OnlineTagSaveAddingAndRemovingDevicesUpdatesStatusAndPreservesContinuity()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer, extraDevices:
            [new DeviceDefinition("sim1", "simulator", false)],
            extraTags:
            [new TagDefinition("sim1.value", "Removed device value", "float64", "ro", "sim1", InitialValue: ToJson(7.5))]);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", ct);
        await WaitMixedConnected(client, ct);
        await WaitNumber(client, "ads.value", "good", 42.5, ct);
        await WaitNumber(client, "bench.temp", "good", 25.5, ct);
        await WaitBad(client, "sim1.value", ct);
        var statusBefore = await WaitDevices(client, status => status.Devices.Count == 4 &&
            status.Devices.Single(device => device.DeviceId == "sim1").State == "disabled", ct);
        Assert.Equal(new[] { AdsDevice, ModbusDevice, SimulatorDevice, "sim1" },
            statusBefore.Devices.Select(device => device.DeviceId));
        var before = await GetValues(client, ct);
        var adsSegment = Continuity(before.GetProperty("ads.value"));
        var modbusTempSegment = Continuity(before.GetProperty("bench.temp"));
        var modbusSpeedSegment = Continuity(before.GetProperty("bench.speed"));

        var candidate = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var devices = candidate["devices"]!.AsArray();
        devices.Remove(devices.Single(device => device!["id"]!.GetValue<string>() == "sim1")!);
        devices.Add(JsonSerializer.SerializeToNode(new DeviceDefinition("sim2", "simulator", true), HmiJson.Options));
        var tags = candidate["tags"]!.AsArray();
        tags.Remove(tags.Single(tag => tag!["id"]!.GetValue<string>() == "sim1.value")!);
        tags.Add(JsonSerializer.SerializeToNode(new TagDefinition("sim2.value", "Added device value", "float64", "ro", "sim2",
            InitialValue: ToJson(8.5)), HmiJson.Options));
        using (var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(candidate) })
        {
            put.Headers.TryAddWithoutValidation("If-Match", $"\"{statusBefore.TagsEtag}\"");
            using var saved = await client.SendAsync(put, ct);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        }

        var statusAfter = await WaitDevices(client, status => status.Devices.Count == 4 &&
            status.Devices.Single(device => device.DeviceId == "sim2").State == "simulated", ct);
        Assert.Equal(new[] { AdsDevice, ModbusDevice, SimulatorDevice, "sim2" },
            statusAfter.Devices.Select(device => device.DeviceId));
        await WaitNumber(client, "sim2.value", "simulated", 8.5, ct);
        var values = await GetValues(client, ct);
        Assert.False(values.TryGetProperty("sim1.value", out _));
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.False((await session.CaptureAsync(includeValues: true)).Values!.ContainsKey("sim1.value"));
        Assert.Equal(adsSegment, Continuity(values.GetProperty("ads.value")));
        Assert.Equal(modbusTempSegment, Continuity(values.GetProperty("bench.temp")));
        Assert.Equal(modbusSpeedSegment, Continuity(values.GetProperty("bench.speed")));
        AssertValue(values, "sim.value", "simulated", value => Assert.Equal(12.5, value.GetDouble()));
        peer.AssertHealthy();
    }

    [Fact]
    public async Task SimulatorModeDisabledSimulatorDeviceReportsDisabled()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with
        {
            Devices = [.. catalog.Devices, new DeviceDefinition("sim-off", "simulator", false)]
        });
        await using var app = await StartStatusAsync(fixture, "dev");
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", Ct);

        var status = await GetDevices(client, Ct);
        Assert.Equal("simulator", status.Mode);
        var disabled = Assert.Single(status.Devices, device => device.DeviceId == "sim-off");
        Assert.Equal("disabled", disabled.State);
        Assert.Equal("设备已停用。", disabled.Message);
        Assert.Empty(disabled.Issues);
        var enabled = Assert.Single(status.Devices, device => device.DeviceId == SimulatorDevice);
        Assert.Equal("simulated", enabled.State);
        Assert.Equal("该模拟器设备提供仿真数据。", enabled.Message);
    }

    [Fact]
    public async Task LiveDuplicateSimulatorDeviceIdReportsSingleUnconfiguredEntry()
    {
        using var fixture = new SampleProject();
        fixture.Edit("project.json", project => project["dataSourceMode"] = "live");
        fixture.Edit("tags.json", catalog =>
            catalog["devices"]!.AsArray().Add(JsonNode.Parse(
                """{"id":"sim","protocol":"simulator","enabled":true}""")));
        await using var app = await StartStatusAsync(fixture, "dev");
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123", Ct);

        var status = await GetDevices(client, Ct);
        Assert.Equal("live", status.Mode);
        var entry = Assert.Single(status.Devices);
        Assert.Equal(SimulatorDevice, entry.DeviceId);
        Assert.Equal("unconfigured", entry.State);
        Assert.Contains(entry.Issues, issue => issue.Code == "HMI_DUPLICATE_DEVICE");
    }

    [Fact]
    public async Task LiveMixedWritesRejectEveryRoleAndBranchWithSqliteAuditAndNoPhysicalWrite()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        var ads = new TestAdsServer();
        await using var peer = new TestModbusPeer(new ModbusValues(false, false, 25.5f, 1500));
        using var fixture = CreateMixedFixture(peer);
        await using var app = await StartAsync(fixture, peer, ads, ct);
        using var observer = app.CreateClient();
        await Login(observer, "engineer", "eng123", ct);
        await WaitMixedConnected(client: observer, ct);
        await WaitBool(observer, "ads.rw", "good", false, ct);
        var initial = await GetValues(observer, ct);
        AssertValue(initial, "ads.rw", "good", value => Assert.False(value.GetBoolean()));
        AssertValue(initial, "sim.rw", "simulated", value => Assert.False(value.GetBoolean()));
        AssertValue(initial, "bench.rw", "good", value => Assert.False(value.GetBoolean()));

        var cases = new[]
        {
            new WriteCase("viewer", "view123", "ads.rw", ToJson(true),
                HttpStatusCode.Forbidden, "rejected_auth", "FORBIDDEN"),
            new WriteCase("operator", "op123", "ads.value", ToJson(1.0),
                HttpStatusCode.BadRequest, "rejected_validation", "READ_ONLY"),
            new WriteCase("operator", "op123", "ads.rw", ToJson(true),
                HttpStatusCode.ServiceUnavailable, "driver_error", "DRIVER_UNAVAILABLE"),
            new WriteCase("engineer", "eng123", "ads.rw", ToJson(true),
                HttpStatusCode.ServiceUnavailable, "driver_error", "DRIVER_UNAVAILABLE"),
            new WriteCase("engineer", "eng123", "sim.rw", ToJson(true),
                HttpStatusCode.ServiceUnavailable, "driver_error", "DRIVER_UNAVAILABLE"),
            new WriteCase("admin", "admin123", "ads.rw", ToJson(true),
                HttpStatusCode.ServiceUnavailable, "driver_error", "DRIVER_UNAVAILABLE"),
            new WriteCase("admin", "admin123", "sim.rw", ToJson(true),
                HttpStatusCode.ServiceUnavailable, "driver_error", "DRIVER_UNAVAILABLE"),
        };
        var expected = new List<AuditRow>();
        foreach (var item in cases)
        {
            using var actor = app.CreateClient();
            await Login(actor, item.User, item.Password, ct);
            using var response = await actor.PostAsJsonAsync("/api/commands/write",
                new { tagId = item.TagId, value = item.Value, confirmed = true }, ct);
            var body = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
            Assert.Equal(item.Status, response.StatusCode);
            Assert.False(body.GetProperty("ok").GetBoolean());
            Assert.Equal(item.Result, body.GetProperty("result").GetString());
            Assert.Equal(item.Code, body.GetProperty("code").GetString());
            var requestId = body.GetProperty("requestId").GetString();
            Assert.False(string.IsNullOrWhiteSpace(requestId));
            expected.Add(new AuditRow(requestId!, item.User, item.User, "command.write", item.TagId, item.Result, item.Code));
        }

        using (var connection = fixture.OpenDatabase())
        using (var command = connection.CreateCommand())
        {
            command.CommandText = "SELECT request_id, actor, role, action, tag_id, result, code FROM audit_logs " +
                "WHERE action = 'command.write' ORDER BY id";
            using var reader = await command.ExecuteReaderAsync(ct);
            var rows = new List<AuditRow>();
            while (await reader.ReadAsync(ct))
            {
                rows.Add(new AuditRow(reader.GetString(0), reader.GetString(1), reader.GetString(2),
                    reader.GetString(3), reader.GetString(4), reader.GetString(5),
                    reader.IsDBNull(6) ? null : reader.GetString(6)));
            }
            Assert.Equal(expected, rows);
        }

        Assert.All(typeof(IAdsReadOnlyClient).GetMethods(),
            method => Assert.DoesNotContain("Write", method.Name, StringComparison.OrdinalIgnoreCase));
        Assert.True(ads.SumReadCalls > 0);
        Assert.Equal(new byte[] { 0 }, ads.GetSymbol("GVL.Cmd"));
        Assert.Equal(new byte[] { 1 }, ads.GetSymbol("GVL.Status"));
        Assert.NotEmpty(peer.Functions);
        Assert.All(peer.Functions, function => Assert.InRange(function, (byte)1, (byte)4));
        var finalValues = await GetValues(observer, ct);
        AssertValue(finalValues, "ads.rw", "good", value => Assert.False(value.GetBoolean()));
        AssertValue(finalValues, "sim.rw", "simulated", value => Assert.False(value.GetBoolean()));
        AssertValue(finalValues, "bench.rw", "good", value => Assert.False(value.GetBoolean()));
        peer.AssertHealthy();
    }

    private sealed record WriteCase(string User, string Password, string TagId, JsonElement Value,
        HttpStatusCode Status, string Result, string Code);

    private sealed record AuditRow(string RequestId, string Actor, string Role, string Action, string TagId,
        string Result, string? Code);

    private sealed record ModbusValues(bool Interlock, bool Rw, float Temp, ushort Speed);

    private static SampleProject CreateMixedFixture(TestModbusPeer peer,
        IReadOnlyList<DeviceDefinition>? extraDevices = null, IReadOnlyList<TagDefinition>? extraTags = null)
    {
        var fixture = new SampleProject();
        var devices = new List<DeviceDefinition>
        {
            new(AdsDevice, "beckhoff-ads", true, PollIntervalMs: 120,
                Ads: new AdsDevice("local", 851, TimeoutMs: 1000, ReadBatchSize: 50)),
            new(ModbusDevice, "modbus-tcp", true, PollIntervalMs: 120,
                Modbus: new ModbusDevice(7, "127.0.0.1", peer.Endpoint.Port)),
            new(SimulatorDevice, "simulator", true)
        };
        if (extraDevices is not null) devices.AddRange(extraDevices);
        var tags = new List<TagDefinition>
        {
            new("ads.status", "ADS Switch", "bool", "ro", AdsDevice,
                Address: new TagAddress(Ads: new AdsAddress("GVL.Status", "BOOL")), History: new(true, "cov")),
            new("ads.value", "ADS Value", "float64", "ro", AdsDevice,
                Address: new TagAddress(Ads: new AdsAddress("GVL.Value", "LREAL")), History: new(true, "cov")),
            new("ads.rw", "ADS Command", "bool", "rw", AdsDevice,
                Address: new TagAddress(Ads: new AdsAddress("GVL.Cmd", "BOOL"))),
            new("bench.interlock", "Bench Interlock", "bool", "ro", ModbusDevice,
                Address: new TagAddress(Modbus: new ModbusAddress("coil", 0))),
            new("bench.rw", "Bench Command", "bool", "rw", ModbusDevice,
                Address: new TagAddress(Modbus: new ModbusAddress("coil", 1, WriteFunc: "fc05"))),
            new("bench.temp", "Bench Temp", "float64", "ro", ModbusDevice,
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", 0) { RawType = "float32" }),
                History: new(true, "cov")),
            new("bench.speed", "Bench Speed", "uint16", "ro", ModbusDevice,
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", 10)),
                History: new(true, "cov")),
            new("sim.status", "Simulator Status", "bool", "ro", SimulatorDevice, Group: "power",
                InitialValue: ToJson(false)),
            new("sim.value", "Simulator Value", "float64", "ro", SimulatorDevice,
                InitialValue: ToJson(12.5), History: new(true, "cov")),
            new("sim.rw", "Simulator Command", "bool", "rw", SimulatorDevice, InitialValue: ToJson(false)),
            new("sim.cmdClose", "Simulator Close", "bool", "wo", SimulatorDevice, InitialValue: ToJson(false)),
            new("sim.cmdOpen", "Simulator Open", "bool", "wo", SimulatorDevice, InitialValue: ToJson(false))
        };
        if (extraTags is not null) tags.AddRange(extraTags);
        fixture.Save("tags.json", new TagCatalog(HmiJson.SchemaVersion, devices, tags));
        fixture.Save(SampleProject.ScreenFile, SampleProject.Screen with
        {
            Nodes =
            [
                SampleProject.Node("source", "power"),
                SampleProject.Node("qf", "breaker", new Dictionary<string, string>
                {
                    ["status"] = "ads.status",
                    ["cmdClose"] = "sim.cmdClose",
                    ["cmdOpen"] = "sim.cmdOpen",
                    ["interlock"] = "bench.interlock"
                }, new Dictionary<string, JsonElement> { ["label"] = ToJson("1QF") }),
                SampleProject.Node("bus", "busbar", props: new Dictionary<string, JsonElement> { ["portCount"] = ToJson(3) }),
                SampleProject.Node("image", "equipment-image", new Dictionary<string, string> { ["temp1"] = "bench.temp" },
                    new Dictionary<string, JsonElement>
                    {
                        ["image"] = ToJson("assets/device.svg"), ["topologyRole"] = ToJson("terminal")
                    })
            ]
        });
        fixture.Edit("project.json", project => project["dataSourceMode"] = "live");
        var load = fixture.Load();
        Assert.True(load.Report.Valid,
            string.Join("; ", load.Report.Diagnostics.Select(item => $"{item.Code}:{item.Path}:{item.Message}")));
        return fixture;
    }

    private static async Task<TestApp> StartStatusAsync(SampleProject fixture, string mode)
    {
        var app = HmiApplication.Build(
        [
            .. fixture.ServerArgs(mode),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json")
        ]);
        try
        {
            await app.StartAsync(Ct);
            return new TestApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static async Task<TestApp> StartAsync(SampleProject fixture, TestModbusPeer peer, TestAdsServer ads,
        CancellationToken ct, TestAdsServer? second = null)
    {
        var app = HmiApplication.Build(
        [
            .. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"),
            $"--HMI_MODBUS_TCP_TARGETS={peer.Target}",
            second is null ? "--HMI_ADS_TARGETS=local:851" : "--HMI_ADS_TARGETS=local:851,local:852"
        ], services => services.AddSingleton<IAdsReadOnlyClientFactory>(new TestAdsClientFactory(ads, second)));
        try
        {
            await app.StartAsync(ct);
            return new TestApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static async Task SaveCatalog(HttpClient client, JsonObject catalog, CancellationToken ct)
    {
        using var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(catalog) };
        put.Headers.TryAddWithoutValidation("If-Match", $"\"{(await GetDevices(client, ct)).TagsEtag}\"");
        using var saved = await client.SendAsync(put, ct);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
    }

    private static async Task Login(HttpClient client, string username, string password, CancellationToken ct)
    {
        using var response = await client.PostAsJsonAsync("/api/auth/login", new { username, password }, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task<DeviceStatusSnapshot> GetDevices(HttpClient client, CancellationToken ct)
    {
        using var response = await client.GetAsync("/api/devices/status", ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        return (await response.Content.ReadFromJsonAsync<DeviceStatusSnapshot>(HmiJson.Options, ct))!;
    }

    private static async Task<DeviceStatusSnapshot> WaitDevices(HttpClient client,
        Func<DeviceStatusSnapshot, bool> predicate, CancellationToken ct)
    {
        while (true)
        {
            var status = await GetDevices(client, ct);
            if (predicate(status)) return status;
            await Task.Delay(15, ct);
        }
    }

    private static Task<DeviceStatusSnapshot> WaitMixedConnected(HttpClient client, CancellationToken ct) =>
        WaitDevices(client, status => status.Devices.Count >= 3 &&
            status.Devices.Single(device => device.DeviceId == AdsDevice).State == "connected" &&
            status.Devices.Single(device => device.DeviceId == ModbusDevice).State == "connected" &&
            status.Devices.Single(device => device.DeviceId == SimulatorDevice).State == "simulated", ct);

    private static async Task<JsonElement> GetJson(HttpClient client, string path, CancellationToken ct)
    {
        using var response = await client.GetAsync(path, ct);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private static async Task<JsonElement> GetValues(HttpClient client, CancellationToken ct) =>
        (await GetJson(client, "/api/tags", ct)).GetProperty("values");

    private static async Task<JsonElement> WaitValue(HttpClient client, string id, string quality,
        Func<JsonElement, bool> predicate, CancellationToken ct)
    {
        while (true)
        {
            var values = await GetValues(client, ct);
            if (values.TryGetProperty(id, out var tag) &&
                tag.GetProperty("quality").GetString() == quality &&
                predicate(tag.GetProperty("value")))
                return tag;
            await Task.Delay(15, ct);
        }
    }

    private static Task<JsonElement> WaitNumber(HttpClient client, string id, string quality, double expected,
        CancellationToken ct) =>
        WaitValue(client, id, quality, value => value.ValueKind == JsonValueKind.Number &&
            Math.Abs(value.GetDouble() - expected) < 1e-6, ct);

    private static Task<JsonElement> WaitBool(HttpClient client, string id, string quality, bool expected,
        CancellationToken ct) =>
        WaitValue(client, id, quality, value => value.ValueKind is JsonValueKind.True or JsonValueKind.False &&
            value.GetBoolean() == expected, ct);

    private static async Task WaitBad(HttpClient client, string id, CancellationToken ct)
    {
        while (true)
        {
            var values = await GetValues(client, ct);
            if (values.TryGetProperty(id, out var tag) &&
                tag.GetProperty("quality").GetString() == "bad" &&
                tag.GetProperty("value").ValueKind == JsonValueKind.Null)
                return;
            await Task.Delay(15, ct);
        }
    }

    private static void AssertValue(JsonElement values, string id, string quality, Action<JsonElement> check)
    {
        Assert.True(values.TryGetProperty(id, out var tag), $"Missing value for tag '{id}'.");
        Assert.Equal(quality, tag.GetProperty("quality").GetString());
        check(tag.GetProperty("value"));
    }

    private static void AssertBad(JsonElement values, string id)
    {
        Assert.True(values.TryGetProperty(id, out var tag), $"Missing value for tag '{id}'.");
        Assert.Equal("bad", tag.GetProperty("quality").GetString());
        Assert.Equal(JsonValueKind.Null, tag.GetProperty("value").ValueKind);
    }

    private static long Continuity(JsonElement tag)
    {
        Assert.Equal("good", tag.GetProperty("quality").GetString());
        Assert.True(tag.TryGetProperty("continuityId", out var id), "Expected a live continuity segment.");
        return id.GetInt64();
    }

    private static async Task<ClientWebSocket> ConnectSocket(HttpClient client, CancellationToken ct)
    {
        var socket = new ClientWebSocket();
        var uri = new UriBuilder(client.BaseAddress!) { Scheme = "ws", Path = "/ws" }.Uri;
        await socket.ConnectAsync(uri, ct);
        return socket;
    }

    private static async Task<JsonElement> WaitFrame(ClientWebSocket socket, Func<JsonElement, bool> predicate,
        CancellationToken ct)
    {
        while (true)
        {
            var frame = await Frame(socket, ct);
            if (predicate(frame)) return frame;
        }
    }

    private static async Task<JsonElement> Frame(ClientWebSocket socket, CancellationToken ct)
    {
        var buffer = new byte[16 * 1024];
        using var stream = new MemoryStream();
        WebSocketReceiveResult result;
        do
        {
            result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
            Assert.Equal(WebSocketMessageType.Text, result.MessageType);
            stream.Write(buffer, 0, result.Count);
        } while (!result.EndOfMessage);
        using var document = JsonDocument.Parse(stream.ToArray());
        return document.RootElement.Clone();
    }

    private static CancellationTokenSource TestDeadline()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        source.CancelAfter(TimeSpan.FromSeconds(25));
        return source;
    }

    private sealed class TestApp(WebApplication app) : IAsyncDisposable
    {
        public Uri Address => new(Assert.Single(app.Urls));
        public IServiceProvider Services => app.Services;
        public HttpClient CreateClient() => new() { BaseAddress = Address };

        public async ValueTask DisposeAsync()
        {
            try { await app.StopAsync(CancellationToken.None); }
            finally { await app.DisposeAsync(); }
        }
    }

    private sealed class TestAdsClientFactory(TestAdsServer server, TestAdsServer? second) : IAdsReadOnlyClientFactory
    {
        public IAdsReadOnlyClient Create() => new TestAdsClient(server, second);
    }

    private sealed class TestAdsServer
    {
        private readonly object _gate = new();
        private readonly Dictionary<string, byte[]> _symbols = new(StringComparer.OrdinalIgnoreCase);
        private AdsDeviceStateInfo _state = new(AdsStateKind.Run, 5, 0, 1);
        private Exception? _stateFailure;
        private int _nextHandle = 1;
        private int _sumReadCalls;
        private int _connections;
        private int _handlesReleased;
        public int Connections { get { lock (_gate) return _connections; } }
        public int HandlesCreated { get { lock (_gate) return _nextHandle - 1; } }
        public int HandlesReleased { get { lock (_gate) return _handlesReleased; } }
        public void OnConnect() { lock (_gate) _connections++; }
        public void OnRelease() { lock (_gate) _handlesReleased++; }

        public TestAdsServer()
        {
            SetBool("GVL.Status", true);
            SetDouble("GVL.Value", 42.5);
            SetBool("GVL.Cmd", false);
        }

        public void SetBool(string path, bool value) => SetSymbol(path, [(byte)(value ? 1 : 0)]);

        public int SumReadCalls
        {
            get { lock (_gate) return _sumReadCalls; }
        }

        public void SetDouble(string path, double value)
        {
            var bytes = new byte[8];
            BinaryPrimitives.WriteDoubleLittleEndian(bytes, value);
            SetSymbol(path, bytes);
        }

        public void SetSymbol(string path, byte[] bytes)
        {
            lock (_gate) _symbols[path] = bytes;
        }

        public byte[] GetSymbol(string path)
        {
            lock (_gate) return _symbols[path].ToArray();
        }

        public void SetState(AdsDeviceStateInfo state)
        {
            lock (_gate)
            {
                _state = state;
                _stateFailure = null;
            }
        }

        public void FailState(Exception failure)
        {
            lock (_gate) _stateFailure = failure;
        }

        public void ClearStateFailure()
        {
            lock (_gate) _stateFailure = null;
        }

        internal void OnSumRead()
        {
            lock (_gate) _sumReadCalls++;
        }

        internal uint AllocateHandle()
        {
            lock (_gate) return (uint)_nextHandle++;
        }

        internal AdsDeviceStateInfo ReadState()
        {
            lock (_gate)
            {
                if (_stateFailure is not null) throw _stateFailure;
                return _state;
            }
        }

        internal bool HasSymbol(string path)
        {
            lock (_gate) return _symbols.ContainsKey(path);
        }

        internal byte[]? GetSymbolCopy(string path)
        {
            lock (_gate) return _symbols.TryGetValue(path, out var bytes) ? bytes.ToArray() : null;
        }
    }

    private sealed class TestAdsClient(TestAdsServer server, TestAdsServer? second) : IAdsReadOnlyClient
    {
        private readonly Dictionary<uint, string> _handles = [];
        private readonly Dictionary<string, uint> _byPath = new(StringComparer.OrdinalIgnoreCase);
        private readonly object _gate = new();
        private bool _disposed;

        public Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (second is not null && endpoint == new AdsEndpoint("local", 852))
                server = second;
            else
                Assert.Equal(new AdsEndpoint("local", 851), endpoint);
            server.OnConnect();
            return Task.CompletedTask;
        }

        public Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            return Task.FromResult(server.ReadState());
        }

        public Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            return Task.FromResult<IReadOnlyList<AdsRawSymbol>>([]);
        }

        public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
            IReadOnlyList<string> symbolPaths, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            var results = new AdsHandleCreateResult[symbolPaths.Count];
            for (var i = 0; i < symbolPaths.Count; i++)
            {
                var path = symbolPaths[i];
                if (!server.HasSymbol(path))
                {
                    results[i] = new AdsHandleCreateResult(path, 0u, AdsErrorCodes.DeviceSymbolNotFound, "DeviceSymbolNotFound");
                    continue;
                }
                var handle = server.AllocateHandle();
                lock (_gate)
                {
                    _handles[handle] = path;
                    _byPath[path] = handle;
                }
                results[i] = new AdsHandleCreateResult(path, handle, AdsErrorCodes.NoError);
            }
            return Task.FromResult<IReadOnlyList<AdsHandleCreateResult>>(results);
        }

        public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            lock (_gate)
            {
                foreach (var handle in handles)
                    if (_handles.Remove(handle, out var path) && _byPath.GetValueOrDefault(path) == handle)
                    {
                        _byPath.Remove(path);
                        server.OnRelease();
                    }
            }
            return Task.CompletedTask;
        }

        public Task<AdsSumReadResult> SumHandleReadAsync(IReadOnlyList<AdsHandleReadRequest> requests,
            CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            server.OnSumRead();
            var items = new AdsHandleReadItem[requests.Count];
            for (var i = 0; i < requests.Count; i++)
            {
                var request = requests[i];
                string? path;
                lock (_gate) path = _handles.GetValueOrDefault(request.Handle);
                var data = path is null ? null : server.GetSymbolCopy(path);
                items[i] = data is null
                    ? new AdsHandleReadItem(request.Handle, AdsErrorCodes.DeviceSymbolNotFound,
                        ReadOnlyMemory<byte>.Empty, "DeviceSymbolNotFound")
                    : new AdsHandleReadItem(request.Handle, AdsErrorCodes.NoError, data);
            }
            return Task.FromResult(new AdsSumReadResult(AdsErrorCodes.NoError, items));
        }

        public ValueTask DisposeAsync()
        {
            if (_disposed) return ValueTask.CompletedTask;
            _disposed = true;
            lock (_gate)
            {
                _handles.Clear();
                _byPath.Clear();
            }
            return ValueTask.CompletedTask;
        }
    }

    private sealed class TestModbusPeer : IAsyncDisposable
    {
        private readonly ModbusLoopbackPeer _peer = new();
        private readonly CancellationTokenSource _stop = new();
        private readonly Task _server;
        private readonly object _gate = new();
        private readonly List<byte> _functions = [];
        private ModbusValues _values;
        private TcpClient? _active;
        private int _connections;
        public int Connections { get { lock (_gate) return _connections; } }
        private bool _paused;
        private Exception? _error;

        public TestModbusPeer(ModbusValues initial)
        {
            _values = initial;
            _server = Task.Run(RunAsync);
        }

        public string Target => _peer.Target;
        public IPEndPoint Endpoint => _peer.Endpoint;

        public IReadOnlyList<byte> Functions
        {
            get { lock (_gate) return _functions.ToArray(); }
        }

        public void SetValues(ModbusValues values)
        {
            lock (_gate) _values = values;
        }

        public void DisconnectAndPause()
        {
            TcpClient? active;
            lock (_gate)
            {
                _paused = true;
                active = _active;
                _active = null;
            }
            if (active is null) return;
            try { active.Client.Shutdown(SocketShutdown.Both); }
            catch (SocketException) { }
            catch (ObjectDisposedException) { }
            active.Dispose();
        }

        public void AssertHealthy()
        {
            lock (_gate)
            {
                if (_error is not null) throw new InvalidOperationException("The Modbus test peer failed.", _error);
            }
        }

        private async Task RunAsync()
        {
            try
            {
                while (!_stop.IsCancellationRequested)
                {
                    while (IsPaused())
                        await Task.Delay(20, _stop.Token).ConfigureAwait(false);

                    TcpClient client;
                    try
                    {
                        client = await _peer.AcceptAsync(_stop.Token).ConfigureAwait(false);
                    }
                    catch (OperationCanceledException) { break; }
                    catch (ObjectDisposedException) { break; }
                    catch (SocketException) { break; }

                    lock (_gate)
                    {
                        _active = client;
                        _connections++;
                    }
                    try
                    {
                        var stream = client.GetStream();
                        while (!_stop.IsCancellationRequested)
                        {
                            var request = await ModbusLoopbackPeer.ReceiveAsync(stream, _stop.Token).ConfigureAwait(false);
                            var reply = BuildReply(request);
                            await stream.WriteAsync(reply, _stop.Token).ConfigureAwait(false);
                        }
                    }
                    catch (OperationCanceledException) { }
                    catch (IOException) { }
                    catch (ObjectDisposedException) { }
                    finally
                    {
                        lock (_gate)
                        {
                            if (ReferenceEquals(_active, client)) _active = null;
                        }
                        client.Dispose();
                    }
                }
            }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { }
            catch (Exception error)
            {
                lock (_gate) _error = error;
            }
        }

        private bool IsPaused()
        {
            lock (_gate) return _paused;
        }

        private byte[] BuildReply(Request request)
        {
            lock (_gate)
            {
                _functions.Add(request.Function);
                var values = _values;
                return request.Function switch
                {
                    1 when request.Offset == 0 && request.Quantity == 2 => request.Reply(
                        (byte)((values.Interlock ? 1 : 0) | (values.Rw ? 2 : 0))),
                    4 when request.Offset == 0 && request.Quantity == 2 => ReplyFloat(request, values.Temp),
                    4 when request.Offset == 10 && request.Quantity == 1 => ReplyUInt16(request, values.Speed),
                    _ => throw new InvalidOperationException(
                        $"Unexpected Modbus request function={request.Function} offset={request.Offset} quantity={request.Quantity}.")
                };
            }
        }

        private static byte[] ReplyFloat(Request request, float value)
        {
            var bytes = new byte[4];
            BinaryPrimitives.WriteSingleBigEndian(bytes, value);
            return request.Reply(bytes);
        }

        private static byte[] ReplyUInt16(Request request, ushort value)
        {
            var bytes = new byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(bytes, value);
            return request.Reply(bytes);
        }

        public async ValueTask DisposeAsync()
        {
            await _stop.CancelAsync().ConfigureAwait(false);
            TcpClient? active;
            lock (_gate)
            {
                active = _active;
                _active = null;
            }
            active?.Dispose();
            _peer.Dispose();
            try { await _server.ConfigureAwait(false); }
            catch (OperationCanceledException) { }
            AssertHealthy();
            _stop.Dispose();
        }
    }
}
