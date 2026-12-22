using System.Text.Json;
using Hmi.Runtime;
using Hmi.Server;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class EntryConditionTests
{
    private const string Remote = " local,remote ";
    private const string Ready = "ready";
    private const string Trip = "trip";
    private const string Stop = "stop";
    private const string PopupFile = "screens/popup.json";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly SaveActor Engineer = new(new(1, "engineer", HmiRoles.Engineer), "", false);

    internal static WidgetManifest WithEntrySlots(WidgetManifest widget) => widget with
    {
        DynamicSlots = new Dictionary<string, TagSlot>
        {
            ["^entryPermit[1-8]$"] = new("许可", ["bool"], "read", false),
            ["^entryBlock[1-8]$"] = new("禁止", ["bool"], "read", false)
        }
    };

    // The two screens intentionally use the same node ID, commands and manual feedback.
    private static ProjectSnapshot Setup(SampleProject f, bool emptyBundle = false)
    {
        var initial = f.Snapshot();
        var tags = initial.Tags.Data;
        TagDefinition Signal(string id, bool value) => new(id, id, "bool", "ro", "sim", InitialValue: ToJson(value));
        f.Save("tags.json", tags with { Tags = [
            .. tags.Tags.Select(t => t.Id == Status ? t with { Access = "rw" } : t),
            Signal(Remote, true), Signal(Ready, true), Signal(Trip, false), Signal(Stop, false)] });
        var widget = WithEntrySlots(Bundle.Widgets.Single(w => w.Id == "breaker")) with { Id = "breaker-qf" };
        f.Save(BundleFile, Bundle with { Widgets = emptyBundle ? [] : [widget] });
        var bindings = new Dictionary<string, string> { ["cmdClose"] = Close, ["cmdOpen"] = Open, ["status"] = Status };
        var b = Node("qf", widget.Id, bindings, new Dictionary<string, JsonElement> { ["simulationFeedback"] = ToJson("manual") });
        var a = b with { TagBindings = new Dictionary<string, string>(bindings)
        {
            ["entryPermit1"] = Remote, ["entryPermit8"] = Ready, ["entryBlock1"] = Trip, ["entryBlock8"] = Stop
        } };
        f.Save(ScreenFile, Screen with { Nodes = [a], Edges = [] });
        f.Save(PopupFile, Screen with { Id = "popup", Nodes = [b], Edges = [] });
        f.Save("project.json", initial.Project.Data with
        {
            Screens = [.. initial.Project.Data.Screens, new("popup", "副操作台", PopupFile, "popup")]
        });
        Assert.DoesNotContain(f.Load().Report.Diagnostics, d => d.Severity == "error" && !(emptyBundle && d.Code == "HMI004"));
        return f.Snapshot();
    }

    private static ProjectSession Session(SampleProject f, SqliteDatabase db) =>
        new(f.Root, f.Manifests, "dev", f.Load(), new SqliteAuditStore(db), new SqliteHistorianStore(db),
            new SqliteAlarmStore(db), NullLogger<ProjectSession>.Instance, new(null), new(null), db);

    private static WriteCommand Command(ProjectSnapshot p, string screen = "main", string id = Close) =>
        new(id, ToJson(true), true, screen, "qf", ExpectedTagsEtag: p.Tags.Etag, ExpectedScreenRevision: Screen.Revision);

    private static Task<WriteResult> Write(ProjectSession session, WriteCommand command) =>
        session.WriteAsync(command, null, null, Engineer.Principal, Ct);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OnlyTheSelectedEntryChecksItsSignalsAndNeitherCommandCanBeWrittenDirectly(bool emptyBundle)
    {
        using var f = new SampleProject();
        var p = Setup(f, emptyBundle);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        Assert.Empty(CommandConditions.ScreenBlocks(p));
        Assert.True(CommandConditions.For(p).EntryProtectedCommands.SetEquals([Close, Open]));
        Assert.Equal("entryPermit1", Assert.Single(TagRefFinder.Find(p, Remote).NodeRefs).SlotKey);
        async Task Set(string id, bool value, string quality = "simulated")
        {
            var response = await session.SetAsync(new(id, ToJson(value), quality), Engineer);
            Assert.Equal(200, Assert.IsAssignableFrom<IStatusCodeHttpResult>(response).StatusCode);
        }

        var request = Command(p);
        foreach (var stale in new[] { request with { ScreenId = null, NodeId = null, ExpectedScreenRevision = null },
                     request with { NodeId = "missing" }, request with { ExpectedScreenRevision = null },
                     request with { ExpectedTagsEtag = null }, request with { ScreenId = "popup", ExpectedScreenRevision = 1 },
                     request with { InterlockTag = Trip } })
            Assert.Equal("STALE_NODE_BINDING", (await Write(session, stale)).Code);
        foreach (var id in new[] { Close, Open })
        {
            var rejected = await session.SetAsync(new(id, ToJson(true)), Engineer);
            Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(rejected).StatusCode);
            Assert.Contains("WRITE_POLICY_REQUIRED", JsonSerializer.Serialize(Assert.IsAssignableFrom<IValueHttpResult>(rejected).Value));
        }
        await Set(Status, true);
        Assert.True((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());

        foreach (var (id, expected, quality) in new[] { (Remote, true, "simulated"), (Ready, true, "simulated"),
                     (Trip, false, "simulated"), (Stop, false, "simulated"), (Stop, false, "bad"), (Ready, true, "uncertain") })
        {
            await Set(id, quality == "simulated" ? !expected : expected, quality);
            foreach (var command in new[] { Close, Open })
            {
                var denied = await Write(session, Command(p, "main", command));
                Assert.Equal("BLOCKED_INTERLOCK", denied.Code);
                Assert.Equal(id, denied.InterlockTag);
                Assert.Equal(quality, denied.InterlockQuality);
                var records = (await new SqliteAuditStore(db).QueryAsync(new(Action: "command.write"), Ct)).Items;
                var entry = Assert.Single(records, item => item.RequestId == denied.RequestId);
                Assert.Equal(("main", "qf", id, quality), (entry.ScreenId, entry.NodeId, entry.InterlockTag, entry.InterlockQuality));
                Assert.True((await Write(session, Command(p, "popup", command))).Ok);
            }
            await Set(id, expected);
        }
        Assert.True((await Write(session, request)).Ok);
        Assert.True((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
    }

    [Fact]
    public async Task LegacyScreenBlocksAndPointTableConditionsStillApplyAtBothEntries()
    {
        using var f = new SampleProject();
        var initial = Setup(f);
        f.Edit(ScreenFile, page => page["nodes"]![0]!["tagBindings"]!["interlock"] = Interlock);
        f.Save("tags.json", initial.Tags.Data with { Tags = initial.Tags.Data.Tags.Select(t =>
            t.Id == Close ? t with { Permissives = [Ready], Interlocks = [Stop] } : t).ToArray() });
        var project = f.Snapshot();
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        Assert.Equal(Interlock, Assert.Single(CommandConditions.ScreenBlocks(project)[Close]));
        foreach (var (id, blocked) in new[] { (Ready, false), (Stop, true), (Interlock, true) })
        {
            await session.SetAsync(new(id, ToJson(blocked)), Engineer);
            foreach (var screen in new[] { "main", "popup" })
                Assert.Equal(id, (await Write(session, Command(project, screen))).InterlockTag);
            var other = await Write(session, Command(project, "popup", Open));
            Assert.Equal(id != Interlock, other.Ok);
            await session.SetAsync(new(id, ToJson(!blocked)), Engineer);
        }
        Assert.True((await Write(session, Command(project, "popup"))).Ok);
    }

    [Fact]
    public async Task AReadBindingOrNavigationButtonCannotStandInForASecondWriteButtonWithoutManifests()
    {
        using var f = new SampleProject();
        f.Save(BundleFile, Bundle with { Widgets = [] });
        var tags = f.Snapshot().Tags.Data;
        f.Save("tags.json", tags with { Tags = tags.Tags.Select(t =>
            t.Id is Close or Status ? t with { Access = "rw" } : t).ToArray() });
        var b = Node("button", "push-button", new Dictionary<string, string> { ["cmd"] = Close });
        f.Save(ScreenFile, Screen with { Edges = [], Nodes = [
            Node("qf", "push-button", new Dictionary<string, string>
                { ["cmd"] = Close, ["entryPermit1"] = Interlock, ["feedback"] = Status }), b,
            Node("indicator", "toggle-switch", new Dictionary<string, string> { ["state"] = Close }),
            b with { Id = "nav", Props = new Dictionary<string, JsonElement> { ["action"] = ToJson("navigate") } }
        ] });
        var project = f.Snapshot();
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var request = Command(project);
        Assert.Equal(Close, Assert.Single(CommandConditions.For(project).EntryProtectedCommands));
        Assert.Equal(Interlock, (await Write(session, request)).InterlockTag);
        foreach (var node in new[] { "indicator", "nav" })
            Assert.Equal("STALE_NODE_BINDING", (await Write(session, request with { NodeId = node })).Code);
        Assert.True((await Write(session, request with { NodeId = "button" })).Ok);
        await session.SetAsync(new(Status, ToJson(true)), Engineer);
        Assert.True((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
    }

    [Fact]
    public async Task LegacyFeedbackCannotWriteAnotherButtonsEntryCondition()
    {
        using var f = new SampleProject();
        var project = f.Snapshot().Project.Data;
        f.Save("project.json", project with { Screens = [.. project.Screens, new("popup", "副操作台", PopupFile, "popup")] });
        f.Save(BundleFile, Bundle with { Widgets = [] });
        f.Save(ScreenFile, Screen with { Edges = [], Nodes =
            [Node("qf", "push-button", new Dictionary<string, string> { ["cmd"] = Close })] });
        f.Save(PopupFile, Screen with { Id = "popup", Edges = [], Nodes =
            [Node("qf", "push-button", new Dictionary<string, string> { ["cmd"] = Open, ["entryPermit1"] = Status })] });
        var p = f.Snapshot();
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        Assert.True((await Write(session, Command(p))).Ok);
        Assert.False((await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
        Assert.Equal(Status, (await Write(session, Command(p, "popup", Open))).InterlockTag);
        await session.SetAsync(new(Status, ToJson(true)), Engineer);
        Assert.True((await Write(session, Command(p, "popup", Open))).Ok);
    }

    [Fact]
    public async Task RemovingAConditionWithoutChangingRevisionCannotAuthorizeAnOldConfirmation()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var request = Command(p);
        await session.SetAsync(new(Stop, ToJson(true)), Engineer);
        Assert.Equal(Stop, (await Write(session, request)).InterlockTag);
        f.Edit(ScreenFile, page => page["nodes"]![0]!["tagBindings"]!["entryBlock8"] = "missing");
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request with { ScreenId = "popup" })).Code);
        f.Edit(ScreenFile, page => page["nodes"]![0]!["tagBindings"]!.AsObject().Remove("entryBlock8"));
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        f.Edit(ScreenFile, page => page["revision"] = Screen.Revision + 1);
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        Assert.True((await Write(session, request with { ExpectedScreenRevision = Screen.Revision + 1 })).Ok);
    }

    [Theory]
    [InlineData("missing", "HMI006")]
    [InlineData("duplicate", "HMI006")]
    [InlineData("type", "HMI007")]
    [InlineData("rw", "HMI008")]
    [InlineData("wo", "HMI008")]
    [InlineData("permit", "HMI_INTERLOCK_TARGET")]
    [InlineData("block", "HMI_INTERLOCK_TARGET")]
    [InlineData("paused", null)]
    [InlineData("foreign", null)]
    public async Task BrokenBindingsDoNotBorrowAnotherEntrysPermission(string change, string? diagnostic)
    {
        using var f = new SampleProject();
        var p = Setup(f, emptyBundle: true);
        var catalog = p.Tags.Data;
        var tags = catalog.Tags.Select(t => (t.Id, change) switch
        {
            (Stop, "rw" or "wo") => t with { Access = change },
            (Stop, "type") => t with { DataType = "int16", InitialValue = ToJson(0) },
            (Stop, "paused" or "foreign") => t with { DeviceId = "other" },
            (Close, "permit") => t with { Permissives = [Stop] },
            (Close, "block") => t with { Interlocks = [Ready] },
            _ => t
        }).Where(t => change != "missing" || t.Id != Stop).ToList();
        if (change == "duplicate") tags.Add(tags.Single(t => t.Id == Stop));
        var candidate = p.Tags with { Data = catalog with
        {
            Devices = [.. catalog.Devices, new("other", change == "foreign" ? "modbus-tcp" : "simulator", change != "paused")],
            Tags = tags
        } };
        var proposed = p with { Tags = candidate };
        if (diagnostic is not null)
        {
            Assert.Contains(ProjectValidator.ValidateTagCandidate(p, candidate, ct: Ct).Diagnostics,
                d => d.Code == diagnostic && d.Path.Contains("/entry"));
            Assert.Contains(ProjectValidator.ValidateScreen(proposed, proposed.Screens["main"]),
                d => d.Code == diagnostic && d.Path.Contains("/entry"));
        }
        var values = new InMemoryTagStore();
        var driver = new SimulatorDriver(values);
        driver.Configure(catalog, true);
        // Retain a valid old reading to ensure the saved definition is checked independently.
        var gateway = new CommandGateway(values, driver, new JsonlAuditSink(f.AuditPath));
        var result = await gateway.WriteAsync(proposed, Command(p), principal: Engineer.Principal);
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.False(values.Get(Close)!.Value.GetBoolean());
        if (change is not ("permit" or "block"))
            Assert.True((await gateway.WriteAsync(proposed, Command(p, "popup"), principal: Engineer.Principal)).Ok);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BothSavesCheckReferencesAndCrossScreenConflicts(bool emptyBundle)
    {
        using var f = new SampleProject();
        var p = Setup(f, emptyBundle);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        static byte[] Bytes<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value, HmiJson.Options);
        static void Check(IResult result, string code)
        {
            Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result).StatusCode);
            Assert.Contains(code, JsonSerializer.Serialize(Assert.IsAssignableFrom<IValueHttpResult>(result).Value));
        }
        var tags = p.Tags.Data;
        var removed = tags with { Tags = tags.Tags.Where(t => t.Id != Stop).ToArray() };
        Check(await session.SaveTagsAsync(Bytes(removed), p.Tags.Etag, Engineer), "HMI006");
        var writable = tags with { Tags = tags.Tags.Select(t => t.Id == Stop ? t with { Access = "rw" } : t).ToArray() };
        Check(await session.SaveTagsAsync(Bytes(writable), p.Tags.Etag, Engineer), "HMI008");
        var readOnly = tags with { Tags = tags.Tags.Select(t => t.Id == Open ? t with { Access = "ro" } : t).ToArray() };
        Check(await session.SaveTagsAsync(Bytes(readOnly), p.Tags.Etag, Engineer), "HMI008");
        Assert.Equal(p.Tags.Etag, f.Snapshot().Tags.Etag);

        var popup = p.Screens["popup"];
        var b = Assert.Single(popup.Data.Nodes);
        ScreenDefinition Bind(string slot, string id) => popup.Data with { Nodes = [b with {
            TagBindings = new Dictionary<string, string>(b.TagBindings) { [slot] = id } }] };
        // The same condition with opposite meanings at A and B is fine, but an old
        // common inhibit at B would also apply to A and conflict with its permit.
        Check(await session.SaveAsync("popup", Bytes(Bind("interlock", Ready)), popup.Etag, false, Engineer),
            "HMI_INTERLOCK_TARGET");
        foreach (var badKey in new[] { "entryPermit0", "entryBlock9", "entryPermit01", "EntryBlock1", "entryBlock1\n" })
            Check(await session.SaveAsync("popup", Bytes(Bind(badKey, Ready)), popup.Etag, false, Engineer), "HMI001");
        Check(await session.SaveAsync("popup", Bytes(Bind("entryBlock1", " \uFEFF ")), popup.Etag, false, Engineer), "HMI006");
        Check(await session.SaveAsync("popup", Bytes(Bind("entryBlock1", Close)), popup.Etag, false, Engineer),
            "HMI_INTERLOCK_TARGET");
        Assert.Equal(popup.Etag, f.Snapshot().Screens["popup"].Etag);
        await session.SaveAsync("popup", Bytes(Bind("entryBlock1", Ready)), popup.Etag, false, Engineer);
        var saved = f.Snapshot();
        Assert.NotEqual(popup.Etag, saved.Screens["popup"].Etag);
        Assert.True((await Write(session, Command(saved))).Ok);
        var second = Command(saved, "popup") with { ExpectedScreenRevision = popup.Data.Revision + 1 };
        Assert.Equal(Ready, (await Write(session, second)).InterlockTag);
    }

    [Fact]
    public void AddressChangesAndDraftScreensCheckPhysicalAliasesEvenWithoutABundle()
    {
        using var f = new SampleProject();
        var p = Setup(f, emptyBundle: true) with { LocalAmsNetId = "1.2.3.4.5.6" };
        var tags = p.Tags.Data;
        var candidate = p.Tags with { Data = tags with
        {
            Devices = [.. tags.Devices, new("host", "beckhoff-ads", true, Ads: new(p.LocalAmsNetId)),
                new("alias", "beckhoff-ads", true, Ads: new("127.0.0.1.1.1"))],
            Tags = tags.Tags.Select(t => t.Id switch
            {
                Ready => t with { DeviceId = "host", Address = new(Ads: new("GVL.Enable", "BOOL")) },
                Trip => t with { DeviceId = "alias", Address = new(Ads: new("gvl.enable", "BOOL")) },
                _ => t
            }).ToArray()
        } };
        var draft = p.Screens["main"];
        var without = p with { Screens = new Dictionary<string, ProjectFile<ScreenDefinition>> { ["popup"] = p.Screens["popup"] } };
        Assert.True(ProjectValidator.ValidateTagCandidate(without, candidate, ct: Ct).Valid);
        Assert.Contains(ProjectValidator.ValidateTagCandidate(without, candidate, draft, ct: Ct).Diagnostics,
            d => d.Code == "HMI_INTERLOCK_TARGET");
        Assert.Contains(ProjectValidator.ValidateTagCandidate(p, candidate, ct: Ct).Diagnostics,
            d => d.Code == "HMI_INTERLOCK_TARGET");
        Assert.Contains(ProjectValidator.ValidateScreen(p with { Tags = candidate }, draft),
            d => d.Code == "HMI_INTERLOCK_TARGET");
    }
}
