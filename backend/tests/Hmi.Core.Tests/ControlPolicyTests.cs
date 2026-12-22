using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Hmi.Runtime;
using Hmi.Runtime.Modbus;
using Hmi.Storage;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ControlPolicyTests
{
    private const string Remote = " remote,1 ";
    private const string Ready = "ready";
    private const string Trip = "trip";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ProjectSnapshot Configure(SampleProject f)
    {
        var catalog = f.Snapshot().Tags.Data;
        var commands = catalog.Tags.Select(t => t.Id switch
        {
            Close => t with { MinWriteRole = "engineer", Permissives = [Remote, Ready], Interlocks = [Trip] },
            Open => t with { MinWriteRole = "operator", Permissives = [Remote] },
            _ => t
        });
        f.Save("tags.json", catalog with { Tags = [.. commands,
            new(Remote, "远方许可", "bool", "ro", "sim", InitialValue: ToJson(true)),
            new(Ready, "设备就绪", "bool", "ro", "sim", InitialValue: ToJson(true)),
            new(Trip, "保护动作", "bool", "ro", "sim", InitialValue: ToJson(false))] });
        return f.Snapshot();
    }

    [Fact]
    public async Task RolesConditionsAndAuditApplyEvenWithoutTheScreen()
    {
        using var f = new SampleProject();
        var snapshot = Configure(f);
        Assert.True(f.Load().Report.Valid);
        await using var app = await Start(f);
        using var editor = Client(app);
        using var op = Client(app);
        await Login(editor, "engineer", "eng123");
        await Login(op, "operator", "op123");
        async Task<JsonElement> Send(HttpClient client, string id, int status, string? etag = null, bool raw = false)
        {
            using var response = await client.PostAsJsonAsync("/api/commands/write", new
            {
                tagId = id, value = true, confirmed = true, actor = "admin",
                screenId = raw ? null : "main", nodeId = raw ? null : "qf",
                expectedTagsEtag = etag ?? snapshot.Tags.Etag, expectedScreenRevision = Screen.Revision
            }, Ct);
            Assert.Equal(status, (int)response.StatusCode);
            return await ReadJson(response);
        }
        async Task Set(string id, bool value, string quality = "simulated")
        {
            using var result = await editor.PostAsJsonAsync("/api/simulator/set", new { tagId = id, value, quality }, Ct);
            result.EnsureSuccessStatusCode();
        }
        Assert.Equal("FORBIDDEN", (await Send(op, Close, 403, raw: true)).GetProperty("code").GetString());
        Assert.Equal("STALE_NODE_BINDING", (await Send(editor, Close, 409, "stale")).GetProperty("code").GetString());
        using var direct = await editor.PostAsJsonAsync("/api/simulator/set", new { tagId = Close, value = true }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, direct.StatusCode);
        await Set(Remote, false);
        var denied = await Send(editor, Close, 409, raw: true);
        Assert.Equal(Remote, denied.GetProperty("interlockTag").GetString());
        await Send(op, Open, 409);
        await Set(Remote, true, "uncertain");
        await Send(editor, Close, 409);
        await Set(Remote, true);
        await Set(Ready, true, "bad");
        Assert.Equal(Ready, (await Send(editor, Close, 409)).GetProperty("interlockTag").GetString());
        await Set(Ready, true);
        await Set(Trip, true);
        await Send(op, Open, 200);
        Assert.Equal(Trip, (await Send(editor, Close, 409)).GetProperty("interlockTag").GetString());
        await Set(Trip, false);
        await Set(Interlock, true);
        Assert.Equal(Interlock, (await Send(editor, Close, 409, raw: true)).GetProperty("interlockTag").GetString());
        var values = (await ReadJson(await editor.GetAsync("/api/tags", Ct))).GetProperty("values");
        Assert.False(values.GetProperty(Close).GetProperty("value").GetBoolean());
        await Set(Interlock, false);
        await Send(editor, Close, 200);
        var entries = (await ReadJson(await editor.GetAsync("/api/audit?action=command.write", Ct))).GetProperty("items");
        Assert.Equal(10, entries.GetArrayLength());
        var entry = entries.EnumerateArray().Single(e => e.GetProperty("requestId").GetString() == denied.GetProperty("requestId").GetString());
        Assert.Equal(Remote, entry.GetProperty("interlockTag").GetString());
        Assert.Equal("engineer", entry.GetProperty("actor").GetString());
        using var forged = await op.PostAsJsonAsync("/api/commands/write", new
        {
            tagId = Close, value = true, confirmed = true, minWriteRole = "operator", permissives = Array.Empty<string>()
        }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, forged.StatusCode);
        Assert.Equal("INVALID_COMMAND", (await ReadJson(forged)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task ScreenOnlyInhibitIsProjectedAndBlocksSimulatorOverride()
    {
        using var f = new SampleProject();
        await using var app = await Start(f);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var policy = (await ReadJson(await client.GetAsync("/api/project", Ct))).GetProperty("screenInterlocks");
        Assert.Equal(Interlock, Assert.Single(policy.GetProperty(Close).EnumerateArray()).GetString());
        Assert.Equal(Interlock, Assert.Single(policy.GetProperty(Open).EnumerateArray()).GetString());
        using var blocked = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Close, value = true }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, blocked.StatusCode);
        using var allowed = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Interlock, value = true }, Ct);
        allowed.EnsureSuccessStatusCode();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScreenInhibitProtectsCommandsButLeavesManualPositionEditable(bool emptyBundle)
    {
        using var f = new SampleProject();
        var catalog = f.Snapshot().Tags.Data;
        f.Save("tags.json", catalog with { Tags = catalog.Tags.Select(t =>
            t.Id == Status ? t with { Access = "rw" } : t).ToArray() });
        f.Save(BundleFile, Bundle with { Widgets = emptyBundle ? [] : Bundle.Widgets.Select(w =>
            w.Id == "breaker" ? w with { Id = "breaker-qf" } : w).ToArray() });
        f.Save(ScreenFile, Screen with { Nodes = Screen.Nodes.Select(n => n.Id == "qf"
            ? n with { WidgetId = "breaker-qf", Props = new Dictionary<string, JsonElement>
                { ["simulationFeedback"] = ToJson("manual") } } : n).ToArray() });
        await using var app = await Start(f);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var policy = (await ReadJson(await client.GetAsync("/api/project", Ct))).GetProperty("screenInterlocks");
        Assert.False(policy.TryGetProperty(Status, out _));
        Assert.Equal(Interlock, Assert.Single(policy.GetProperty(Close).EnumerateArray()).GetString());
        using var position = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value = true }, Ct);
        position.EnsureSuccessStatusCode();
        using var command = await client.PostAsJsonAsync("/api/simulator/set", new { tagId = Close, value = true }, Ct);
        Assert.Equal("WRITE_POLICY_REQUIRED", (await ReadJson(command)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task RemovingRequirementsCannotAuthorizeAStalePushButtonConfirmation()
    {
        using var f = new SampleProject();
        var original = Configure(f);
        var button = Node("button", "push-button", new Dictionary<string,string> { ["cmd"] = Close });
        f.Save(ScreenFile, Screen with { Nodes = [button], Edges = [] });
        f.Save(BundleFile, Bundle with { Widgets = [] });
        f.Save("tags.json", original.Tags.Data with {
            Tags = original.Tags.Data.Tags.Select(t => t.Id == Close ? t with { MinWriteRole = null, Permissives = null } : t).ToArray() });
        var project = f.Snapshot();
        var values = new InMemoryTagStore();
        var driver = new SimulatorDriver(values);
        driver.Configure(project.Tags.Data, true);
        var gateway = new CommandGateway(values, driver, new JsonlAuditSink(f.AuditPath));
        var stale = new WriteCommand(Close, ToJson(true), true, "main", "button", ExpectedTagsEtag: original.Tags.Etag,
            ExpectedScreenRevision: Screen.Revision);
        var actor = new AuthPrincipal(1, "engineer", HmiRoles.Engineer);
        Assert.Equal("STALE_NODE_BINDING", (await gateway.WriteAsync(project, stale, principal: actor)).Code);
        Assert.False(values.Get(Close)!.Value.GetBoolean());
        Assert.True((await gateway.WriteAsync(project, stale with { ExpectedTagsEtag = project.Tags.Etag }, principal: actor)).Ok);
    }

    [Theory]
    [InlineData("ABCD", 0, true)]
    [InlineData("ABCD", 1, false)]
    [InlineData("BADC", 8, true)]
    [InlineData("BADC", 0, false)]
    [InlineData("DCBA", 8, true)]
    [InlineData("CDAB", 8, false)]
    public void RegisterBooleanConditionsDistinguishWireBits(string order, int bit, bool same)
    {
        var devices = new Dictionary<string, DeviceDefinition>
        {
            ["mb"] = new("mb", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502))
        };
        TagDefinition Field(string id, int position, string byteOrder) => new(id, id, "bool", "ro", "mb",
            Address: new(Modbus: new("holdingRegister", 9, byteOrder) { BitOffset = position, RawType = "uint16" }));
        var a = Field("a", 0, "ABCD");
        var b = Field("b", bit, order);
        Assert.Equal(same, CommandConditions.SameSignal(a, b, devices, null));
        var data = new TagCatalog("1.0", [devices["mb"]], [a, b]);
        var file = new ProjectFile<TagCatalog>("tags.json", data, ToJson(data), [], "test");
        var block = new ModbusReadBlock(devices["mb"], ModbusMapping.FromCatalog(file).ToArray(), file.File);
        var values = ModbusValueDecoder.Decode(block, [0, 1]);
        Assert.True(values[0].Value.GetBoolean());
        Assert.Equal(same, values[1].Value.GetBoolean());
    }

    [Theory]
    [InlineData("wo")]
    [InlineData("rw")]
    public async Task RepurposingACommandAsRemoteDoesNotCarryItsLastTrueValue(string previousAccess)
    {
        using var f = new SampleProject();
        var next = Configure(f);
        var previous = next.Tags.Data with { Tags = next.Tags.Data.Tags.Select(t =>
            t.Id == Remote ? t with { Access = previousAccess, InitialValue = ToJson(false) } : t).ToArray() };
        var updated = next.Tags.Data with { Tags = next.Tags.Data.Tags.Select(t =>
            t.Id == Remote ? t with { InitialValue = ToJson(false) } : t).ToArray() };
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(previous, true);
        driver.Set(previous.Tags.Single(t => t.Id == Remote), ToJson(true), "simulated");
        driver.Configure(updated, true, previous);
        Assert.False(store.Get(Remote)!.Value.GetBoolean());
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(f.AuditPath));
        var result = await gateway.WriteAsync(next with { Tags = next.Tags with { Data = updated } },
            new(Close, ToJson(true), true, ExpectedTagsEtag: next.Tags.Etag), principal: new(1, "admin", HmiRoles.Admin));
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Equal(Remote, result.InterlockTag);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("writeable")]
    [InlineData("disabled")]
    [InlineData("conflict")]
    [InlineData("self")]
    public async Task InvalidPositiveConditionsFailClosed(string scenario)
    {
        using var f = new SampleProject();
        var catalog = Configure(f).Tags.Data;
        f.Save("tags.json", catalog with {
            Devices = [.. catalog.Devices, new("paused", "simulator", false)],
            Tags = catalog.Tags.Select(t => (t.Id, scenario) switch
            {
                (Remote, "writeable") => t with { Access = "rw" },
                (Remote, "disabled") => t with { DeviceId = "paused" },
                (Close, "missing") => t with { Permissives = ["unknown"] },
                (Close, "self") => t with { Permissives = [Close] },
                (Close, "conflict") => t with { Interlocks = [Remote] },
                _ => t
            }).ToArray() });
        var project = f.Snapshot();
        if (scenario != "disabled") Assert.False(f.Load().Report.Valid);
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(f.AuditPath));
        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true, ExpectedTagsEtag: project.Tags.Etag),
            principal: new AuthPrincipal(1, "admin", HmiRoles.Admin));
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.False(store.Get(Close)!.Value.GetBoolean());
    }
}
