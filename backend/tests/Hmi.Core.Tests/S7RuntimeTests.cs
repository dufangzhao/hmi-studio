using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Runtime;
using Hmi.Runtime.S7;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class S7RuntimeTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static CancellationTokenSource Deadline()
    {
        var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        return timeout;
    }

    private static TagDefinition Point(string id, string type, string spec, string access = "ro",
        double scale = 1, double bias = 0) => new(id, id, type, access, "plc",
            Address: new(S7: new(spec, Scale: scale, Bias: bias)), AllowWrite: access != "ro",
            WriteLimits: access == "ro" || type is "bool" or "string" ? null : new(-10000000000, 10000000000));

    private static ProjectSnapshot Configure(SampleProject fixture, Peer peer, params TagDefinition[] tags)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Edit("project.json", j => j["dataSourceMode"] = "live");
        fixture.Save("tags.json", catalog with
        {
            Devices = [.. catalog.Devices, new("plc", "s7", true, 20, S7: peer.Device)],
            Tags = [.. catalog.Tags, .. tags]
        });
        return fixture.Snapshot();
    }

    [Theory]
    [InlineData(" DB7.dbx20.7 ", "bool", "DB7", 167, 1)]
    [InlineData("DB7.DBB1", "uint16", "DB7", 8, 8)]
    [InlineData("DB7.DBW1", "int16", "DB7", 8, 16)]
    [InlineData("DB1.DBD3", "float64", "DB1", 24, 64)]
    [InlineData("DB1.DBB0", "float64", "DB1", 0, 64)]
    [InlineData("DB1.DBS8.254", "string", "DB1", 64, 2048)]
    [InlineData("i0.0", "bool", "I", 0, 1)]
    [InlineData("IX3.7", "bool", "I", 31, 1)]
    [InlineData("IB4", "uint16", "I", 32, 8)]
    [InlineData("QW2", "uint16", "Q", 16, 16)]
    [InlineData("MD2097148", "uint32", "M", 16777184, 32)]
    [InlineData("MX2097151.7", "bool", "M", 16777215, 1)]
    public void AbsoluteAddressesHaveBitAccuratePhysicalRanges(string spec, string type, string area, int start, int width)
    {
        var device = new DeviceDefinition("plc", "s7", true, S7: new("S7-300", "127.0.0.1", 1, 2));
        var target = PhysicalTarget.Resolve(device, Point("tag", type, spec), null)!.Value;
        Assert.Equal(new PhysicalTarget("s7/127.0.0.1:102/r1s2", area, start, width), target);
        Assert.Equal(Enumerable.Range(start, width), target.Cells().Select(c => c.Offset));
        Assert.All(target.Cells(), cell => Assert.Equal(1, cell.Width));
    }

    [Theory]
    [InlineData("DB65536.DBX0.1", "bool")]
    [InlineData("DB1.DBX0.8", "bool")]
    [InlineData("DB1.DBX0", "bool")]
    [InlineData("DB1.DBD0", "uint16")]
    [InlineData("DB1.DBW0", "float32")]
    [InlineData("DB1.DBS0", "string")]
    [InlineData("DB1.DBS0.255", "string")]
    [InlineData("DB1.DBS0.0", "string")]
    [InlineData("DB1.DBS0.3.2", "string")]
    [InlineData("M100_Motor", "bool")]
    [InlineData("M-2.0", "bool")]
    [InlineData("QX0.0", "int16")]
    [InlineData("IW2097151", "int16")]
    [InlineData("DB1.DBD2097145", "float64")]
    public void InvalidAddressesCannotEnterPollingOrWritePlans(string spec, string type)
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        var tag = Point("invalid", type, spec, "rw");
        var snapshot = Configure(fixture, peer, tag);
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI011" && d.Path.EndsWith("/s7/spec"));
        Assert.False(ProjectValidator.HasLiveWritePolicy(snapshot.Tags.Data.Devices[^1], tag));
        Assert.Empty(new S7PollingPlan(snapshot, new(peer.Target)).Devices);
    }

    [Fact]
    public void ExplicitStringLengthAndDeviceDefaultsAreBackwardsCompatible()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", j =>
        {
            j["devices"]!.AsArray().Add(JsonNode.Parse("""
                {"id":"plc","protocol":"s7","enabled":true,"s7":{"cpu":"S7-400","host":"127.0.0.1","rack":0,"slot":2}}
                """));
            j["tags"]!.AsArray().Add(JsonNode.Parse("""
                {"id":"a","name":"a","dataType":"string","deviceId":"plc","access":"ro",
                 "address":{"s7":{"spec":"DB2.DBS0","stringLength":10}}}
                """));
        });
        var catalog = fixture.Snapshot().Tags.Data;
        Assert.True(fixture.Load().Report.Valid);
        Assert.True(catalog.Devices[^1].S7 is { Port: 102, TimeoutMs: 3000, Heartbeat: null });
        var address = catalog.Tags[^1].Address!.S7!;
        Assert.True(address is { Scale: 1, Bias: 0 });
        Assert.True(S7AddressParser.TryParse(address, "string", out var parsed, out _));
        Assert.Equal(12, parsed.ByteLength);
        Assert.False(S7AddressParser.TryParse(address with { Spec = "DB2.DBS0.9" }, "string", out _, out _));
        Assert.False(S7AddressParser.TryParse(address with { Scale = 0.1 }, "string", out _, out _));
        Assert.False(S7AddressParser.TryParse(new("MX0.0", Bias: 1), "bool", out _, out _));
    }

    [Theory]
    [InlineData("rack", "-1")]
    [InlineData("rack", "8")]
    [InlineData("slot", "-1")]
    [InlineData("slot", "32")]
    [InlineData("port", "0")]
    [InlineData("port", "65536")]
    [InlineData("timeoutMs", "199")]
    [InlineData("timeoutMs", "30001")]
    [InlineData("heartbeat", """{"tagId":"a","timeoutMs":499}""")]
    [InlineData("heartbeat", """{"tagId":"a","timeoutMs":300001}""")]
    [InlineData("heartbeat", """{"tagId":"a","timeoutMs":1000,"extra":false}""")]
    [InlineData("stringLength", "0")]
    [InlineData("stringLength", "255")]
    [InlineData("stringLength", "1e40")]
    [InlineData("scale", "0")]
    [InlineData("scale", "1e500")]
    [InlineData("bias", "1e500")]
    public void SchemaRejectsInvalidS7Parameters(string field, string value)
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        Configure(fixture, peer, Point("a", "uint16", "MW0"));
        fixture.Edit("tags.json", j =>
        {
            var target = field is "rack" or "slot" or "port" or "timeoutMs" or "heartbeat"
                ? j["devices"]!.AsArray()[^1]! : j["tags"]!.AsArray()[^1]!["address"]!;
            target["s7"]![field] = JsonNode.Parse(value);
        });
        Assert.Null(fixture.Load().Snapshot);
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(7, 31)]
    public void RackAndSlotLimitsAreInclusive(int rack, int slot)
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        Configure(fixture, peer, Point("a", "bool", "M0.1"));
        fixture.Edit("tags.json", j =>
        {
            var s7 = j["devices"]!.AsArray()[^1]!["s7"]!;
            s7["rack"] = rack;
            s7["slot"] = slot;
        });
        Assert.True(fixture.Load().Report.Valid);
    }

    [Theory]
    [InlineData("s7200smart", "127.0.0.1", true)]
    [InlineData("S7-1500", "192.0.2.1", true)]
    [InlineData(" S7-1500", "192.0.2.1", false)]
    [InlineData("S7-200 SMART", "192.0.2.1", false)]
    [InlineData("S7-300", "127.1", false)]
    [InlineData("S7-400", "192.000.2.1", false)]
    [InlineData("S7-400", "192.0.2.1 ", false)]
    [InlineData("S7-1200", "plc", false)]
    [InlineData("S71200", "0.0.0.0", false)]
    [InlineData("S71500", "255.255.255.255", false)]
    [InlineData("S7300", "::1", false)]
    public void DeviceDiagnosticsMatchPollingAdmission(string cpu, string host, bool valid)
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        Configure(fixture, peer, Point("a", "bool", "%m0.7"));
        fixture.Edit("tags.json", j =>
        {
            var s7 = j["devices"]!.AsArray()[^1]!["s7"]!;
            s7["cpu"] = cpu;
            s7["host"] = host;
        });
        var load = fixture.Load();
        Assert.Equal(valid, load.Report.Valid);
        var plan = new S7PollingPlan(load.Snapshot!, new($"{host}:{peer.Endpoint.Port}"));
        Assert.Equal(valid, plan.Devices.Count == 1);
        if (!valid) Assert.Contains(plan.Status("plc")!.Issues, i => i.Code == "HMI_S7_INVALID_TARGET");
    }

    [Fact]
    public async Task ReloadReusesRawSampleButNeverThePreviousEffectiveValue()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        var point = Point("trip", "bool", "DB1.DBX0.1");
        var rule = new DerivedTagRule("allTrue", ["feedback"], CombineWithSource: true);
        var snapshot = Configure(fixture, peer, Point("feedback", "bool", "DB1.DBX0.0"), point with { Derived = rule });
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        await session.ApplyS7Async(device, new S7PollEvent.Completed(1,
            [Value("feedback", true, "good"), Value("trip", false, "good")], [], 1, null), Ct);
        Assert.True((await session.CaptureAsync(true)).Values!["trip"].Value.GetBoolean());
        async Task<TagRuntimeValue> Replace(TagDefinition next)
        {
            fixture.Save("tags.json", snapshot.Tags.Data with
            {
                Tags = snapshot.Tags.Data.Tags.Select(t => t.Id == next.Id ? next : t).ToArray()
            });
            await session.ReloadAsync();
            var current = await session.CaptureAsync(true);
            Assert.True(current.Diagnostics.Valid);
            return current.Values!["trip"];
        }
        Assert.False((await Replace(point)).Value.GetBoolean());
        Assert.True((await Replace(point with { Derived = rule })).Value.GetBoolean());
        var newPoint = point with { Address = new(S7: new("DB1.DBX0.2")), Derived = rule };
        await Replace(newPoint);
        Assert.True(session.S7Changes.TryRead(out var last));
        var changed = Assert.Single(last.Devices);
        await session.ApplyS7Async(changed, new S7PollEvent.Completed(2,
            [new("feedback", ToJson(false), "good", 2)], [], 1, null), Ct);
        Assert.True((await session.CaptureAsync(true)).Values!["trip"] is
            { Quality: "uncertain", Value.ValueKind: JsonValueKind.Null });
    }

    [Fact]
    public async Task LiveDerivedPermitRequiresFreshIndependentSourcesEvenWhenAnyTrueIsKnown()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var snapshot = Configure(fixture, peer,
            Point("target", "bool", "DB1.DBX0.0", "rw") with { Permissives = ["permit"] },
            Point("ready", "bool", "DB1.DBX0.1"), Point("other", "bool", "DB1.DBX0.2"),
            new("permit", "Permit", "bool", "ro", "plc", Derived: new("anyTrue", ["ready", "other"])));
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target,
            "--HMI_ALLOW_LIVE_CONTROL=true"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        Task<WriteResult> Send(string etag) => session.WriteAsync(new("target", ToJson(true), true,
            ClientCommandId: Guid.NewGuid().ToString("N"), ExpectedTagsEtag: etag), "loopback", null,
            new(10, "operator", HmiRoles.Operator), ct);
        await session.ApplyS7Async(device, new S7PollEvent.Completed(1, [Value("target", false, "good"),
            Value("ready", true, "good"), Value("other", false, "bad")], [], 1, null), ct);
        Assert.True((await session.CaptureAsync(true)).Values!["permit"].Value.GetBoolean());
        Assert.Equal("BLOCKED_INTERLOCK", (await Send(snapshot.Tags.Etag)).Code);
        Assert.False(peer.Pending);
        await session.ApplyS7Async(device, new S7PollEvent.Completed(2,
            [new("other", ToJson(false), "good", 2)], [], 1, null), ct);
        var pending = Send(snapshot.Tags.Etag);
        using var writer = await peer.Accept(ct);
        await Peer.Write(writer, 0, [1], ct, bit: true);
        await Peer.Read(writer, 0x84, 1, 0, [1], ct, bit: true);
        Assert.True((await pending).Ok);
        fixture.Edit("tags.json", root => root["tags"]!.AsArray()[^1]!["derived"]!["inputs"]![1] = "target");
        await session.ReloadAsync();
        var changed = await session.CaptureAsync(true);
        Assert.True(changed.Values!["permit"].Value.GetBoolean());
        Assert.Equal("BLOCKED_INTERLOCK", (await Send(changed.Project.Tags.Etag)).Code);
        Assert.False(peer.Pending);
    }

    [Fact]
    public async Task PollPublishesDerivedConflictAlarmAndHistoryBeforeTheNextScan()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        Configure(fixture, peer, Point("KM1", "bool", "DB1.DBX0.0"), Point("KM2", "bool", "DB1.DBX0.1"),
            Point("trip", "bool", "DB1.DBX0.2") with
            {
                Derived = new("allTrue", ["KM1", "KM2"], CombineWithSource: true),
                Alarm = new(true, OnState: true, Priority: "critical"), History = new(true, "cov")
            },
            new("local", "Local", "bool", "ro", "plc", Derived: new("allTrue", ["trip"])));
        Assert.True(fixture.Load().Report.Valid);
        // The server's background timers are not started. Only the poll can trigger persistence.
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        var alarms = app.Services.GetRequiredService<IAlarmStore>();
        var history = app.Services.GetRequiredService<IHistorianStore>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        Assert.Empty(plan.Status("plc")!.Issues);
        Assert.Equal(["KM1", "KM2", "trip"], device.Points.Select(point => point.Tag.Id));
        Assert.Equal("uncertain", (await session.CaptureAsync(true)).Values!["trip"].Quality);
        var poll = new S7Poller(TimeProvider.System).RunAsync(device, async (update, token) =>
            await session.ApplyS7Async(device, update, token) && update is S7PollEvent.Attempt, ct);
        using var socket = await peer.Accept(ct);
        await Peer.Read(socket, 0x84, 1, 0, [0b011], ct);
        await poll;
        var values = (await session.CaptureAsync(true)).Values!;
        Assert.True(values["trip"] is { Quality: "good", Value.ValueKind: JsonValueKind.True });
        Assert.True(values["local"].Value.GetBoolean());
        Assert.True(Assert.Single(await alarms.ListActiveAsync(ct)) is { TagId: "trip", Priority: "critical" });
        var now = values["trip"].TsMs + 1;
        async Task Apply(bool km1, bool raw, string km2Quality)
        {
            now++;
            Assert.True(await session.ApplyS7Async(device, new S7PollEvent.Completed(now,
                [new("KM1", ToJson(km1), "good", now), new("KM2", ToJson(true), km2Quality, now),
                 new("trip", ToJson(raw), "good", now)], [], 1, null), ct));
        }
        await Apply(true, false, "bad");
        Assert.True((await session.CaptureAsync(true)).Values!["trip"] is
            { Quality: "uncertain", Value.ValueKind: JsonValueKind.Null });
        Assert.Null(Assert.Single(await alarms.ListActiveAsync(ct)).ReturnedAtMs);
        await Apply(false, false, "good");
        Assert.False((await session.CaptureAsync(true)).Values!["trip"].Value.GetBoolean());
        await Apply(false, true, "good");
        Assert.True((await session.CaptureAsync(true)).Values!["trip"].Value.GetBoolean());
        Assert.Equal(2, (await alarms.QueryAsync(new("history", TagId: "trip"), ct)).Count);
        await session.ApplyS7Async(device, new S7PollEvent.Disconnected(++now, "disconnect", "offline"), ct);
        Assert.Equal("uncertain", (await session.CaptureAsync(true)).Values!["local"].Quality);
        var samples = await history.QueryAsync("trip", 0, long.MaxValue, 100, ct);
        Assert.Equal(["good", "uncertain", "good", "good", "uncertain"], samples.Select(s => s.Quality));
        Assert.Equal([JsonValueKind.True, JsonValueKind.Null, JsonValueKind.False, JsonValueKind.True, JsonValueKind.Null],
            samples.Select(s => s.Value.ValueKind));
    }

    [Fact]
    public void IndependentBitsAreWritableButByteWordAndStringAliasesAreDetected()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        var first = Point("a", "bool", "DB1.DBX0.0", "rw");
        var second = Point("b", "bool", "DB1.DBX0.1", "rw");
        var snapshot = Configure(fixture, peer, first, second);
        Assert.True(fixture.Load().Report.Valid);
        var device = snapshot.Tags.Data.Devices[^1];
        PhysicalTarget Target(TagDefinition tag) => PhysicalTarget.Resolve(device, tag, null)!.Value;
        var word = Point("word", "int16", "DB1.DBW0");
        Assert.False(Target(first).Overlaps(Target(second)));
        Assert.True(Target(first).Overlaps(Target(Point("byte", "uint16", "DB1.DBB0"))));
        Assert.True(Target(first).Overlaps(Target(word)));
        Assert.True(Target(word).Overlaps(Target(Point("w2", "uint16", "DB1.DBW1"))));
        Assert.False(Target(word).Overlaps(Target(Point("w3", "uint16", "DB2.DBW1"))));
        Assert.True(Target(Point("s", "string", "DB1.DBS0.10")).Overlaps(Target(Point("b", "bool", "DB1.DBX11.7"))));
        fixture.Save("tags.json", snapshot.Tags.Data with { Tags = [.. snapshot.Tags.Data.Tags, word] });
        var report = fixture.Load().Report;
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI013", Severity: "warn" });
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI_WRITE_ALIAS", Severity: "error" });
    }

    [Fact]
    public void AllowlistRequiresAnExactCanonicalIPv4AndPortAndReadableLocalHeartbeat()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        var snapshot = Configure(fixture, peer, Point("a", "uint16", "MW0"));
        var targets = new S7Targets("127.0.0.1, 192.0.2.1:2102,host:102,127.1:502,0.0.0.0,255.255.255.255");
        Assert.True(targets.Allows(new(IPAddress.Loopback, 102)));
        Assert.True(targets.Allows(new(IPAddress.Parse("192.0.2.1"), 2102)));
        Assert.False(targets.Allows(new(IPAddress.Loopback, 502)));
        Assert.False(targets.Allows(new(IPAddress.Any, 102)));
        Assert.False(targets.Allows(new(IPAddress.Broadcast, 102)));
        var blocked = new S7PollingPlan(snapshot, new(null));
        Assert.Empty(blocked.Devices);
        Assert.Equal("blocked", blocked.Status("plc")!.State);
        fixture.Edit("tags.json", j => j["devices"]!.AsArray()[^1]!["s7"]!["heartbeat"] =
            JsonNode.Parse("""{"tagId":"temperature","timeoutMs":500}"""));
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Path.EndsWith("/s7/heartbeat/tagId"));
        var invalid = new S7PollingPlan(fixture.Snapshot(), new(peer.Target));
        Assert.Empty(invalid.Devices);
        Assert.Contains(invalid.Status("plc")!.Issues, i => i.Code == "HMI_S7_HEARTBEAT_UNREADABLE");
        Assert.False(peer.Pending);
    }

    [Fact]
    public async Task BlockedDeviceCannotUseInitialGoodValuesOrOpenAWriteSocket()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        var input = Point("input", "bool", "IX0.0", "rw");
        var snapshot = Configure(fixture, peer, input, Point("bit", "bool", "MX0.0", "rw") with
            { InitialValue = ToJson(true), InitialQuality = "good" });
        Assert.False(ProjectValidator.HasLiveWritePolicy(snapshot.Tags.Data.Devices[^1], input));
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI011" && d.Path.EndsWith("/access"));
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=",
            "--HMI_ALLOW_LIVE_CONTROL=true"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        Assert.Empty(plan.Devices);
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values!["bit"].Quality);
        var result = await session.WriteAsync(new("bit", ToJson(false), true,
            ExpectedTagsEtag: snapshot.Tags.Etag, ClientCommandId: Guid.NewGuid().ToString("N")),
            "loopback", null, new(10, "operator", HmiRoles.Operator), Ct);
        Assert.Equal("driver_error", result.Result);
        Assert.False(peer.Pending);
    }

    [Fact]
    public async Task ReloadPreservesAnUnchangedConnectionButRejectsRetiredPlansAndOldGenerations()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        Configure(fixture, peer, Point("n", "uint16", "MW0"));
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        static S7PollEvent.Completed Sample(long generation, int number) => new(100,
            [new("n", ToJson(number), "good", 100)], [], 1, null) { ConnectionGeneration = generation };
        Assert.True(await session.ApplyS7Async(device, Sample(2, 15), Ct));
        Assert.True(await session.ApplyS7Async(device, Sample(1, 20), Ct));
        Assert.Equal(15, (await session.CaptureAsync(true)).Values!["n"].Value.GetInt32());
        fixture.Edit("project.json", j => j["branding"] = JsonNode.Parse("""{"title":"Test"}"""));
        await session.ReloadAsync();
        Assert.True(session.S7Changes.TryRead(out var same));
        Assert.Same(device, Assert.Single(same.Devices));
        Assert.Equal(15, (await session.CaptureAsync(true)).Values!["n"].Value.GetInt32());
        fixture.Edit("tags.json", j => j["tags"]!.AsArray()[^1]!["address"]!["s7"]!["spec"] = "MW2");
        await session.ReloadAsync();
        Assert.True(session.S7Changes.TryRead(out var changed));
        var replacement = Assert.Single(changed.Devices);
        Assert.NotSame(device, replacement);
        Assert.False(await session.ApplyS7Async(device, Sample(3, 45), Ct));
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values!["n"].Quality);
        Assert.True(await session.ApplyS7Async(replacement, Sample(1, 25), Ct));
        Assert.Equal(25, (await session.CaptureAsync(true)).Values!["n"].Value.GetInt32());
    }

    [Fact]
    public void AdjacentScalarsSplitAtThePduBudgetWithoutCrossingGaps()
    {
        var points = Enumerable.Range(0, 60).Append(100).Select(i =>
        {
            var point = Point($"n{i}", "float32", $"DB1.DBD{i * 4}");
            Assert.True(S7AddressParser.TryParse(point.Address!.S7!, point.DataType, out var mapping, out _));
            return new S7Point(point, mapping);
        }).ToArray();
        var plan = S7ReadPlan.Build(points, 240);
        Assert.Equal([0, 220, 400], plan.Select(b => b.Range.ByteOffset));
        Assert.Equal([220, 20, 4], plan.Select(b => b.Range.ByteLength));
        Assert.Equal(points, plan.SelectMany(b => b.Points));
    }

    [Theory]
    [InlineData("S7-1200")]
    [InlineData("S7-1500")]
    [InlineData("S7-300")]
    [InlineData("S7-400")]
    [InlineData("S7-200Smart")]
    public async Task ConnectsWithOpTsapAndNegotiatesPdu(string cpu)
    {
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var pending = S7Connection.OpenAsync(peer.Endpoint, peer.Device with { Cpu = cpu }, ct);
        using var socket = await peer.Accept(ct, 240);
        using var client = await pending;
        Assert.Equal(240, client.PduLength);
        Assert.Equal(212, client.MaxWriteBytes);
    }

    [Fact]
    public async Task OfflineSwitchStopsAndRestartsReadOnlyPollingWithoutReusingASampleOrConfirmation()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var configured = Configure(fixture, peer, Point("watts", "uint16", "DB1.DBW2"));
        fixture.Edit("project.json", project =>
        {
            project["dataSourceMode"] = "simulator";
            project["simulationValues"] = new JsonObject { ["watts"] = 375, [Close] = true };
        });
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_ALLOW_LIVE_CONTROL=false", "--HMI_S7_TARGETS=" + peer.Target]);
        await app.StartAsync(ct);
        try
        {
            var session = app.Services.GetRequiredService<ProjectSession>();
            var actor = new SaveActor(new(1, "engineer", HmiRoles.Engineer), "", false);
            async Task Change(string mode)
            {
                var current = (await session.CaptureAsync()).Project.Project;
                var data = JsonSerializer.SerializeToUtf8Bytes(current.Data with { DataSourceMode = mode }, HmiJson.Options);
                await session.SaveProjectAsync(data, current.Etag, actor);
                var saved = (await session.CaptureAsync()).Project;
                Assert.Equal(mode, saved.Project.Data.DataSourceMode);
                Assert.Equal(configured.Tags.Etag, saved.Tags.Etag);
            }
            async Task<TagRuntimeValue> Reading() => (await session.CaptureAsync(true)).Values!["watts"];
            Assert.Equal("simulated", (await Reading()).Quality);
            Assert.Equal(375, (await Reading()).Value.GetInt32());
            Assert.NotEqual(JsonValueKind.True, (await session.CaptureAsync(true)).Values![Close].Value.ValueKind);
            Assert.False(peer.Pending);
            var initial = (await session.CaptureAsync()).Project.Project;
            var refused = await session.SaveProjectAsync(JsonSerializer.SerializeToUtf8Bytes(
                initial.Data with { DataSourceMode = "live" }, HmiJson.Options), initial.Etag, actor, "stale-tags");
            Assert.Equal(409, Assert.IsAssignableFrom<Microsoft.AspNetCore.Http.IStatusCodeHttpResult>(refused).StatusCode);
            Assert.True(session.IsSimulation);

            foreach (var value in new byte[] { 27, 41 })
            {
                await Change("live");
                Assert.Equal(JsonValueKind.Null, (await Reading()).Value.ValueKind);
                Assert.Equal("bad", (await Reading()).Quality);
                Assert.Equal(403, Assert.IsAssignableFrom<Microsoft.AspNetCore.Http.IStatusCodeHttpResult>(
                    await session.SetAsync(new("watts", ToJson(42)), actor)).StatusCode);
                var old = await session.WriteAsync(new(Close, ToJson(true), true, ExpectedDataSourceMode: "simulator"),
                    null, null, actor.Principal, ct);
                Assert.Equal("STALE_DATA_SOURCE_MODE", old.Code);
                using var socket = await peer.Accept(ct);
                await Peer.Read(socket, 0x84, 1, 16, [0, value], ct);
                while ((await Reading()).Quality != "good") await Task.Delay(5, ct);
                Assert.Equal((int)value, (await Reading()).Value.GetInt32());
                await Change("simulator");
                Assert.Equal("simulated", (await Reading()).Quality);
                Assert.Equal(375, (await Reading()).Value.GetInt32());
                Assert.Equal("simulated", (await session.DeviceStatusAsync(ct)).Devices.Single(d => d.DeviceId == "plc").State);
                await Task.Delay(80, ct);
                Assert.False(peer.Pending);
            }
        }
        finally { await app.StopAsync(CancellationToken.None); }
    }

    [Fact]
    public async Task HostedPollCoalescesAreasAndPublishesAllTypesAndDisconnect()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        Configure(fixture, peer,
            Point("bit", "bool", "DB1.DBX0.4"), Point("next", "bool", "DB1.DBX0.5"),
            Point("short", "int16", "DB1.DBW1"), Point("word", "uint16", "DB1.DBW3"),
            Point("long", "int32", "DB1.DBD5"), Point("dword", "uint32", "DB1.DBD9"),
            Point("float", "float32", "DB1.DBD13", scale: 2, bias: 5),
            Point("double", "float64", "DB1.DBB17"), Point("text", "string", "DB1.DBS25.6"),
            Point("in", "uint16", "IB2"), Point("out", "bool", "QX1.7"), Point("marker", "int16", "MW2"));
        Assert.True(fixture.Load().Report.Valid);
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target]);
        await app.StartAsync(ct);
        try
        {
            var session = app.Services.GetRequiredService<ProjectSession>();
            using var socket = await peer.Accept(ct);
            await Peer.Read(socket, 0x84, 1, 0, Convert.FromHexString(
                "10 FFFE FFFF FFFFFFFD FFFFFFFE 3FC00000 C004000000000000 0604 E794B5410000".Replace(" ", "")), ct);
            await Peer.Read(socket, 0x81, 0, 16, [254], ct);
            await Peer.Read(socket, 0x82, 0, 8, [128], ct);
            await Peer.Read(socket, 0x83, 0, 16, [0xFF, 0xF0], ct);

            async Task<DeviceStatusEntry> State(string expected)
            {
                while (true)
                {
                    var entry = (await session.DeviceStatusAsync(ct)).Devices.Single(d => d.DeviceId == "plc");
                    if (entry.State == expected) return entry;
                    await Task.Delay(5, ct);
                }
            }
            var status = await State("connected");
            Assert.Equal(4, status.BatchCount);
            Assert.NotNull(status.LastSuccessMs);
            Assert.Empty(status.Issues);
            var values = (await session.CaptureAsync(true)).Values!;
            Assert.True(values["bit"].Value.GetBoolean());
            Assert.False(values["next"].Value.GetBoolean());
            Assert.Equal(-2, values["short"].Value.GetInt32());
            Assert.Equal(65535, values["word"].Value.GetInt32());
            Assert.Equal(-3, values["long"].Value.GetInt32());
            Assert.Equal(4294967294u, values["dword"].Value.GetUInt32());
            Assert.Equal(8, values["float"].Value.GetDouble());
            Assert.Equal(-2.5, values["double"].Value.GetDouble());
            Assert.Equal("电A", values["text"].Value.GetString());
            Assert.Equal(254, values["in"].Value.GetInt32());
            Assert.True(values["out"].Value.GetBoolean());
            Assert.Equal(-16, values["marker"].Value.GetInt32());
            socket.Close();
            var disconnected = await State("disconnected");
            Assert.Equal(status.LastSuccessMs, disconnected.LastSuccessMs);
            var current = await session.CaptureAsync(true);
            foreach (var tag in current.Project.Tags.Data.Tags.Where(t => t.DeviceId == "plc"))
                Assert.True(current.Values![tag.Id] is { Quality: "bad", Value.ValueKind: JsonValueKind.Null });
        }
        finally { await app.StopAsync(CancellationToken.None); }
    }

    [Fact]
    public async Task NegotiatedBudgetSplitsLargeStringAndRejectsOnlyDamagedValues()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var snapshot = Configure(fixture, peer, Point("s", "string", "DB2.DBS0.254"),
            Point("bad", "float32", "DB2.DBD256"), Point("n", "int16", "DB2.DBW260"),
            Point("denied", "int16", "MW100"));
        var plan = new S7PollingPlan(snapshot, new(peer.Target));
        var device = Assert.Single(plan.Devices);
        IReadOnlyList<TagRuntimeValue>? result = null;
        var poll = new S7Poller(TimeProvider.System).RunAsync(device, (update, _) =>
        {
            result = plan.Apply(device, update);
            return Task.FromResult(update is S7PollEvent.Attempt);
        }, ct);
        using var socket = await peer.Accept(ct, 240);
        var first = Enumerable.Repeat((byte)'a', 222).ToArray();
        first[0] = 254;
        first[1] = 254;
        await Peer.Read(socket, 0x84, 2, 0, first, ct);
        await Peer.Read(socket, 0x84, 2, 222 * 8, Enumerable.Repeat((byte)'b', 34).ToArray(), ct);
        await Peer.Read(socket, 0x84, 2, 256 * 8, [0x7F, 0xC0, 0, 0, 0, 10], ct);
        await Peer.Read(socket, 0x83, 0, 800, [0, 0], ct, refused: true);
        await poll;
        Assert.Equal("partial", plan.Status("plc")!.State);
        Assert.Equal(2, plan.Status("plc")!.Issues.Count);
        Assert.Equal(new string('a', 220) + new string('b', 34), result!.Single(v => v.Id == "s").Value.GetString());
        Assert.Equal(10, result!.Single(v => v.Id == "n").Value.GetInt32());
        Assert.All(result!.Where(v => v.Id is "bad" or "denied"), v => Assert.Equal("bad", v.Quality));
    }

    [Fact]
    public async Task StaleHeartbeatInvalidatesWholeCycleAndRecoversOnlyAfterChange()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        Configure(fixture, peer, Point("n", "uint16", "DB1.DBW2"), Point("pulse", "uint16", "MW0"));
        fixture.Edit("tags.json", j => j["devices"]!.AsArray()[^1]!["s7"]!["heartbeat"] =
            JsonNode.Parse("""{"tagId":"pulse","timeoutMs":500}"""));
        var plan = new S7PollingPlan(fixture.Snapshot(), new(peer.Target));
        var device = Assert.Single(plan.Devices);
        var scans = new List<(string State, IReadOnlyList<TagRuntimeValue> Values)>();
        var poll = new S7Poller(TimeProvider.System).RunAsync(device, (update, _) =>
        {
            var values = plan.Apply(device, update);
            if (update is not S7PollEvent.Attempt) scans.Add((plan.Status("plc")!.State, values));
            return Task.FromResult(scans.Count < 3);
        }, ct);
        using var socket = await peer.Accept(ct);
        foreach (byte pulse in new byte[] { 1, 1, 2 })
        {
            await Peer.Read(socket, 0x84, 1, 16, [0, 5], ct);
            if (scans.Count == 1) await Task.Delay(550, ct);
            await Peer.Read(socket, 0x83, 0, 0, [0, pulse], ct);
        }
        await poll;
        Assert.Equal(["connected", "stale", "connected"], scans.Select(s => s.State));
        Assert.Equal(2, scans[1].Values.Count);
        Assert.All(scans[1].Values, v => Assert.Equal("bad", v.Quality));
        Assert.All(scans[2].Values, v => Assert.Equal("good", v.Quality));
    }

    [Fact]
    public async Task MismatchedReferenceDisconnectsAndNextSocketUsesNewGeneration()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var snapshot = Configure(fixture, peer, Point("n", "uint16", "MW0"));
        var plan = new S7PollingPlan(snapshot, new(peer.Target));
        var device = Assert.Single(plan.Devices);
        var events = new List<S7PollEvent>();
        var poll = new S7Poller(TimeProvider.System).RunAsync(device, (update, _) =>
        {
            events.Add(update);
            return Task.FromResult(update is not S7PollEvent.Completed);
        }, ct);
        using var socket = await peer.Accept(ct);
        await Peer.Read(socket, 0x83, 0, 0, [0, 1], ct, wrongId: true);
        using var next = await peer.Accept(ct);
        await Peer.Read(next, 0x83, 0, 0, [0, 2], ct);
        await poll;
        Assert.True(events[1] is S7PollEvent.Disconnected { ConnectionGeneration: 1, Code: "HMI_S7_BAD_RESPONSE" });
        Assert.True(events[3] is S7PollEvent.Completed { ConnectionGeneration: 2, HasGood: true });
    }

    [Theory]
    [InlineData("int16", "DB1.DBW0", "-2", "FFFE")]
    [InlineData("uint16", "DB1.DBW0", "65535", "FFFF")]
    [InlineData("int16", "DB1.DBB0", "-128", "80")]
    [InlineData("uint16", "DB1.DBB0", "255", "FF")]
    [InlineData("int32", "DB1.DBD0", "-2147483648", "80000000")]
    [InlineData("uint32", "DB1.DBD0", "4294967295", "FFFFFFFF")]
    [InlineData("float32", "DB1.DBD0", "1.5", "3FC00000")]
    [InlineData("float64", "DB1.DBD0", "-2.5", "C004000000000000")]
    [InlineData("string", "DB1.DBS0.5", "\"电A\"", "0504E794B54100")]
    public void CodecMatchesIndependentBigEndianWireValues(string type, string spec, string json, string hex)
    {
        var tag = Point("n", type, spec, "rw");
        Assert.True(S7AddressParser.TryParse(tag.Address!.S7!, type, out var mapping, out _));
        var point = new S7Point(tag, mapping);
        var value = JsonSerializer.Deserialize<JsonElement>(json);
        var request = S7WriteEncoder.Encode(point, value);
        Assert.Equal(hex, Convert.ToHexString(request.Data));
        Assert.True(JsonElement.DeepEquals(value, S7ValueDecoder.Decode(point, request.Data)));
    }

    [Fact]
    public void StringDataCannotOverflowTruncateOrHideMalformedUtf8()
    {
        var tag = Point("s", "string", "DB1.DBS0.2", "rw");
        Assert.True(S7AddressParser.TryParse(tag.Address!.S7!, tag.DataType, out var mapping, out _));
        var point = new S7Point(tag, mapping);
        Assert.Throws<ArgumentException>(() => S7WriteEncoder.Encode(point, ToJson("电")));
        Assert.Throws<InvalidDataException>(() => S7ValueDecoder.Decode(point, [2, 2, 0xE7, 0x94]));
        Assert.Throws<InvalidDataException>(() => S7ValueDecoder.Decode(point, [1, 1, 65, 0]));
        Assert.Throws<InvalidDataException>(() => S7ValueDecoder.Decode(point, [2, 3, 65, 66]));
        Assert.Equal("", S7ValueDecoder.Decode(point, [2, 0, 65, 66]).GetString());
    }

    [Fact]
    public async Task CommandGatewayWritesOnlyTheRequestedBitVerifiesNumericAndStringAndInvalidatesWriteOnlyFeedback()
    {
        using var fixture = new SampleProject();
        using var peer = new Peer();
        using var deadline = Deadline();
        var ct = deadline.Token;
        var snapshot = Configure(fixture, peer, Point("bit", "bool", "DB1.DBX0.3", "rw"),
            Point("adjacent", "bool", "DB1.DBX0.4"), Point("set", "int16", "DB1.DBW1", "rw", 2, 10),
            Point("name", "string", "DB1.DBS3.6", "wo"));
        Assert.True(fixture.Load().Report.Valid);
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_S7_TARGETS=" + peer.Target,
            "--HMI_ALLOW_LIVE_CONTROL=true"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.S7Changes.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values!["bit"].Quality);
        var poll = new S7Poller(TimeProvider.System).RunAsync(device, async (update, token) =>
            await session.ApplyS7Async(device, update, token) && update is S7PollEvent.Attempt, ct);
        using var polling = await peer.Accept(ct);
        byte memory = 0b10110101;
        await Peer.Read(polling, 0x84, 1, 0, [memory, 0, 2], ct);
        await poll;
        Assert.Equal(14, (await session.CaptureAsync(true)).Values!["set"].Value.GetInt32());

        Task<WriteResult> Submit(string id, JsonElement value) =>
            session.WriteAsync(new(id, value, true, ClientCommandId: Guid.NewGuid().ToString("N"),
                ExpectedTagsEtag: "\"" + snapshot.Tags.Etag + "\""), "loopback", null, new(10, "operator", HmiRoles.Operator), ct);

        foreach (var bit in new[] { true, false })
        {
            var pending = Submit("bit", ToJson(bit));
            using var writer = await peer.Accept(ct);
            // The first job after setup must be WriteVar BIT, never a byte read-modify-write.
            await Peer.Write(writer, 3, [bit ? (byte)1 : (byte)0], ct, bit: true);
            memory = (byte)(bit ? memory | 8 : memory & ~8);
            await Peer.Read(writer, 0x84, 1, 3, [(byte)((memory >> 3) & 1)], ct, bit: true);
            var result = await pending;
            Assert.True(result.Ok, result.Message);
            var values = (await session.CaptureAsync(true)).Values!;
            Assert.Equal(bit, values["bit"].Value.GetBoolean());
            Assert.True(values["adjacent"].Value.GetBoolean());
        }
        Assert.Equal(0b10110101, memory);
        Assert.Equal("INVALID_VALUE", (await Submit("set", ToJson(13))).Code);
        Assert.False(peer.Pending);
        var number = Submit("set", ToJson(4));
        using var numeric = await peer.Accept(ct);
        await Peer.Write(numeric, 8, [0xFF, 0xFD], ct);
        await Peer.Read(numeric, 0x84, 1, 8, [0xFF, 0xFD], ct);
        Assert.True((await number).Ok);
        Assert.Equal(4, (await session.CaptureAsync(true)).Values!["set"].Value.GetInt32());

        var name = Submit("name", ToJson("电A"));
        using var text = await peer.Accept(ct);
        await Peer.Read(text, 0x84, 1, 24, [6, 0], ct);
        byte[] encoded = [6, 4, 0xE7, 0x94, 0xB5, 65, 0, 0];
        await Peer.Write(text, 24, encoded, ct);
        await Peer.Read(text, 0x84, 1, 24, encoded, ct);
        Assert.True((await name).Ok);
        Assert.Equal("电A", (await session.CaptureAsync(true)).Values!["name"].Value.GetString());

        var mismatch = Submit("set", ToJson(12));
        using var wrong = await peer.Accept(ct);
        await Peer.Write(wrong, 8, [0, 1], ct);
        await Peer.Read(wrong, 0x84, 1, 8, [0, 3], ct);
        Assert.Equal("READBACK_MISMATCH", (await mismatch).Code);
        Assert.Equal(16, (await session.CaptureAsync(true)).Values!["set"].Value.GetInt32());

        var refused = Submit("bit", ToJson(true));
        using var reject = await peer.Accept(ct);
        await Peer.Write(reject, 3, [1], ct, bit: true, status: 3);
        Assert.Equal("driver_error", (await refused).Result);
        var unconfirmed = Submit("set", ToJson(14));
        using var lost = await peer.Accept(ct);
        await Peer.Write(lost, 8, [0, 2], ct);
        lost.Close();
        Assert.Equal("state_unknown", (await unconfirmed).Result);
        Assert.Equal("blocked_unknown", (await Submit("set", ToJson(14))).Result);
        Assert.False(peer.Pending);

        await session.ApplyS7Async(device, new S7PollEvent.Disconnected(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            "HMI_S7_DISCONNECTED", "断开"), ct);
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values!["name"].Quality);
        Assert.Equal("driver_error", (await Submit("bit", ToJson(true))).Result);
        Assert.False(peer.Pending);
    }

    // Test peer decodes complete TPKTs independently of the client and intentionally
    // fragments the response. Assertions include the wire transport and bit address.
    private sealed class Peer : IDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        public Peer() => _listener.Start();
        public IPEndPoint Endpoint => (IPEndPoint)_listener.LocalEndpoint;
        public string Target => Endpoint.ToString();
        public S7Device Device => new("S7-1500", "127.0.0.1", 1, 3, Endpoint.Port);
        public bool Pending => _listener.Pending();
        public void Dispose() => _listener.Stop();

        public async Task<TcpClient> Accept(CancellationToken ct, int pdu = 480)
        {
            var client = await _listener.AcceptTcpClientAsync(ct);
            try
            {
                client.NoDelay = true;
                var request = await Receive(client, ct);
                Assert.Equal("0300001611E00000000100C1020100C2020223C0010A", Convert.ToHexString(request));
                await client.GetStream().WriteAsync(Convert.FromHexString("0300001611D00001000200C1020100C2020223C0010A"), ct);
                var setup = await Receive(client, ct);
                Assert.Equal("02F08032010000000100080000F0000001000103C0", Convert.ToHexString(setup.AsSpan(4)));
                await Reply(client, setup, [0xF0, 0, 0, 1, 0, 1, (byte)(pdu >> 8), (byte)pdu], [], ct);
                return client;
            }
            catch { client.Dispose(); throw; }
        }

        public static async Task Read(TcpClient socket, byte area, int db, int bitOffset, byte[] value, CancellationToken ct,
            bool bit = false, bool wrongId = false, bool refused = false)
        {
            var request = await Variable(socket, 4, area, db, bitOffset, value.Length, bit, ct);
            Assert.Equal(31, request.Length);
            if (wrongId) request[12]++;
            var size = bit ? 1 : value.Length * 8;
            byte[] data = refused ? [5, 0, 0, 0] :
                [0xFF, (byte)(bit ? 3 : 4), (byte)(size >> 8), (byte)size, .. value];
            await Reply(socket, request, [4, 1], data, ct);
        }

        public static async Task Write(TcpClient socket, int bitOffset, byte[] value, CancellationToken ct,
            bool bit = false, byte status = 0xFF)
        {
            var request = await Variable(socket, 5, 0x84, 1, bitOffset, value.Length, bit, ct);
            Assert.Equal(35 + value.Length, request.Length);
            Assert.Equal(0, request[31]);
            Assert.Equal(bit ? 3 : 4, request[32]);
            Assert.Equal(bit ? 1 : value.Length * 8, Word(request, 33));
            Assert.Equal(value, request[35..]);
            await Reply(socket, request, [5, 1], [status], ct);
        }

        private static async Task<byte[]> Variable(TcpClient socket, int function, byte area, int db, int offset,
            int count, bool bit, CancellationToken ct)
        {
            var request = await Receive(socket, ct);
            Assert.Equal("02F08032010000", Convert.ToHexString(request.AsSpan(4, 7)));
            Assert.Equal(14, Word(request, 13));
            Assert.Equal(request.Length - 31, Word(request, 15));
            Assert.Equal(function, request[17]);
            Assert.Equal("01120A10", Convert.ToHexString(request.AsSpan(18, 4)));
            Assert.Equal(bit ? 1 : 2, request[22]);
            Assert.Equal(count, Word(request, 23));
            Assert.Equal(db, Word(request, 25));
            Assert.Equal(area, request[27]);
            Assert.Equal(offset, request[28] * 65536 + Word(request, 29));
            return request;
        }

        private static int Word(byte[] message, int i) => BinaryPrimitives.ReadUInt16BigEndian(message.AsSpan(i));

        private static async Task<byte[]> Receive(TcpClient socket, CancellationToken ct)
        {
            var header = new byte[4];
            await socket.GetStream().ReadExactlyAsync(header, ct);
            Assert.Equal(3, header[0]);
            Assert.Equal(0, header[1]);
            var packet = new byte[Word(header, 2)];
            header.CopyTo(packet, 0);
            await socket.GetStream().ReadExactlyAsync(packet.AsMemory(4), ct);
            return packet;
        }

        private static async Task Reply(TcpClient socket, byte[] request, byte[] parameters, byte[] data, CancellationToken ct)
        {
            var length = 19 + parameters.Length + data.Length;
            byte[] packet = [
                3, 0, (byte)(length >> 8), (byte)length, 2, 0xF0, 0x80,
                0x32, 3, 0, 0, request[11], request[12], 0, (byte)parameters.Length,
                (byte)(data.Length >> 8), (byte)data.Length, 0, 0, .. parameters, .. data
            ];
            await socket.GetStream().WriteAsync(packet.AsMemory(0, 2), ct);
            await socket.GetStream().WriteAsync(packet.AsMemory(2), ct);
        }
    }
}
