using System.Text.Json;
using Hmi.Runtime;
using Hmi.Server;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class EquipmentTests
{
    private const string Popup = "screens/popup.json";
    private const string Local = " 允许,操作 ";
    private static readonly SaveActor Engineer = new(new(1, "engineer", HmiRoles.Engineer), "", false);
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static byte[] Bytes<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value, HmiJson.Options);
    private static readonly EquipmentDefinition Switch = new("qf-1", "一号开关", "breaker-qf",
        new Dictionary<string, string> { ["status"] = Status, ["cmdClose"] = Close, ["cmdOpen"] = Open });

    private static ProjectSnapshot Setup(SampleProject f, bool linked = true, bool emptyBundle = false)
    {
        var original = f.Snapshot();
        var widget = EntryConditionTests.WithEntrySlots(Bundle.Widgets.Single(w => w.Id == "breaker"));
        f.Save(BundleFile, Bundle with { Widgets = emptyBundle ? [] :
            [widget with { Id = Switch.Kind }, widget with { Id = "switch-pair" }] });
        f.Save("project.json", original.Project.Data with
        {
            Equipment = linked ? [Switch] : null,
            Screens = [.. original.Project.Data.Screens, new("popup", "副操作台", Popup, "popup")]
        });
        f.Save("tags.json", original.Tags.Data with { Tags = [.. original.Tags.Data.Tags,
            new(Local, "本地许可", "bool", "ro", "sim", InitialValue: ToJson(false))] });
        var node = Node("qf", "switch-pair", Switch.Bindings,
            new Dictionary<string, JsonElement> { ["simulationFeedback"] = ToJson("bound") })
            with { EquipmentId = linked ? Switch.Id : null, OperationMode = "monitor" };
        f.Save(ScreenFile, Screen with { Nodes = [node], Edges = [] });
        f.Save(Popup, Screen with { Id = "popup", Edges = [],
            Nodes = [node with { WidgetId = Switch.Kind, OperationMode = null }] });
        var load = f.Load();
        Assert.DoesNotContain(load.Report.Diagnostics, d => d.Severity == "error" && !(emptyBundle && d.Code == "HMI004"));
        return load.Snapshot!;
    }

    private static ProjectSession Session(SampleProject f, SqliteDatabase db) =>
        new(f.Root, f.Manifests, "dev", f.Load(), new SqliteAuditStore(db), new SqliteHistorianStore(db),
            new SqliteAlarmStore(db), NullLogger<ProjectSession>.Instance, new(null), new(null), db);

    private static WriteCommand Request(ProjectSnapshot p, string screen = "main", string command = Close) =>
        new(command, ToJson(true), true, screen, "qf", ExpectedTagsEtag: p.Tags.Etag,
            ExpectedScreenRevision: p.Screens[screen].Data.Revision);

    private static Task<WriteResult> Write(ProjectSession session, WriteCommand command) =>
        session.WriteAsync(command, null, null, Engineer.Principal, Ct);

    private static void Reject(IResult result, string code)
    {
        Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result).StatusCode);
        Assert.Contains(code, JsonSerializer.Serialize(Assert.IsAssignableFrom<IValueHttpResult>(result).Value));
    }

    [Fact]
    public async Task ProjectReadIncludesOnlyStandardBindingsAcrossScreensAndManualEntries()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        var sample = Bundle.Widgets.Single(w => w.Id == "power");
        f.Save(BundleFile, Bundle with { Widgets = [.. p.Widgets.Data.Widgets, sample,
            sample with { Id = "push-button", TagSlots = new Dictionary<string, TagSlot>
                { ["interlock"] = new("禁止", ["bool"], "read", false) } },
            sample with { Id = "vfd-converter", TagSlots = new Dictionary<string, TagSlot>
                { ["running"] = new("运行", ["bool"], "read", false), ["simStart"] = new("启动", ["bool"], "read", false) } }] });
        f.Edit(ScreenFile, page =>
        {
            page["nodes"]![0]!["props"]!["label"] = "主开关";
            page["nodes"]![0]!["tagBindings"]!["entryPermit1"] = Local;
            page["nodes"]![0]!["tagBindings"]!["interlock"] = Interlock;
        });
        f.Save(Popup, Screen with { Id = "popup", Edges = [], Nodes = [
            Node("qf", Switch.Kind, Switch.Bindings),
            Node("power", "power"),
            Node("empty", "push-button", new Dictionary<string, string> { ["interlock"] = Interlock }),
            Node("vfd", "vfd-converter", new Dictionary<string, string> { ["running"] = Status, ["simStart"] = Local })
        ] });
        Assert.True(f.Load().Report.Valid);
        // Invoke the route with an in-memory response. No server, background service or socket is started.
        await using var app = HmiApplication.Build(f.ServerArgs("dev"));
        using var scope = app.Services.CreateScope();
        var endpoint = Assert.Single(((IEndpointRouteBuilder)app).DataSources.SelectMany(s => s.Endpoints)
            .OfType<RouteEndpoint>(), e => e.RoutePattern.RawText == "/api/project" &&
                e.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods.Contains("GET"));
        var context = new DefaultHttpContext { RequestServices = scope.ServiceProvider, RequestAborted = Ct };
        using var body = new MemoryStream();
        context.Response.Body = body;
        context.Request.Method = "GET";
        await endpoint.RequestDelegate!(context);
        using var json = JsonDocument.Parse(body.ToArray());
        var uses = json.RootElement.GetProperty("equipmentUses").EnumerateArray().ToArray();
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
        Assert.Equal(3, uses.Length);
        var main = Assert.Single(uses, u => u.GetProperty("screenId").GetString() == "main");
        Assert.Equal(Switch.Id, main.GetProperty("equipmentId").GetString());
        Assert.Equal("主开关", main.GetProperty("label").GetString());
        Assert.Equal("switch-pair", main.GetProperty("widgetId").GetString());
        Assert.True(JsonElement.DeepEquals(ToJson(Switch.Bindings), main.GetProperty("tagBindings")));
        Assert.All(uses.Where(u => u.GetProperty("screenId").GetString() == "popup"),
            u => Assert.False(u.TryGetProperty("equipmentId", out _)));
        var drive = Assert.Single(uses, u => u.GetProperty("nodeId").GetString() == "vfd");
        Assert.True(JsonElement.DeepEquals(ToJson(new { running = Status }), drive.GetProperty("tagBindings")));
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task MonitorRequiresAVerifiedEntryAndLeavesTheOtherSwitchOperable(bool linked, bool emptyBundle)
    {
        using var f = new SampleProject();
        var p = Setup(f, linked, emptyBundle);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        Assert.True(CommandConditions.For(p).EntryProtectedCommands.SetEquals([Close, Open]));
        Assert.Empty(CommandConditions.ScreenBlocks(p));
        foreach (var tag in new[] { Close, Open })
        {
            var request = Request(p, command: tag);
            foreach (var rejected in new[] { request, request with { NodeId = null, ScreenId = null },
                         request with { ScreenId = "popup", ExpectedScreenRevision = null },
                         request with { ScreenId = "popup", ExpectedTagsEtag = "stale" } })
                Assert.Equal("STALE_NODE_BINDING", (await Write(session, rejected)).Code);
            Reject(await session.SetAsync(new(tag, ToJson(true)), Engineer), "WRITE_POLICY_REQUIRED");
            Assert.False((await session.CaptureAsync(true)).Values![tag].Value.GetBoolean());
            Assert.True((await Write(session, request with { ScreenId = "popup" })).Ok);
            Assert.Equal(tag == Close, (await session.CaptureAsync(true)).Values![Status].Value.GetBoolean());
        }
        var records = (await new SqliteAuditStore(db).QueryAsync(new(Action: "command.write"), Ct)).Items;
        Assert.Equal(8, records.Count(x => x.Result == "rejected_stale_binding"));
        Assert.Equal(2, records.Count(x => x.Result == "ok" && x.ScreenId == "popup"));
    }

    [Theory]
    [InlineData("monitor")]
    [InlineData("conditional")]
    [InlineData(null)]
    public async Task LocalPermitStaysOnItsEntryAndLegacyInhibitStillAppliesEverywhere(string? mode)
    {
        using var f = new SampleProject();
        var initial = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var page = initial.Screens["main"];
        var node = page.Data.Nodes[0] with { OperationMode = mode,
            TagBindings = new Dictionary<string, string>(Switch.Bindings) { ["entryPermit1"] = Local, ["interlock"] = Interlock } };
        var saved = await session.SaveAsync("main", Bytes(page.Data with { Nodes = [node] }), page.Etag, false, Engineer);
        Assert.IsType<ScreenResponse>(saved);
        var p = f.Snapshot();
        Assert.Equal(Local, p.Screens["main"].Data.Nodes[0].TagBindings["entryPermit1"]);
        Assert.Equal(Interlock, Assert.Single(CommandConditions.ScreenBlocks(p)[Close]));
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, Request(initial))).Code);
        Assert.Equal(mode == "monitor" ? "STALE_NODE_BINDING" : "BLOCKED_INTERLOCK",
            (await Write(session, Request(p))).Code);
        Assert.True((await Write(session, Request(p, "popup"))).Ok);
        await session.SetAsync(new(Local, ToJson(true)), Engineer);
        Assert.Equal(mode != "monitor", (await Write(session, Request(p))).Ok);
        await session.SetAsync(new(Interlock, ToJson(true)), Engineer);
        Assert.Equal(Interlock, (await Write(session, Request(p, "popup", Open))).InterlockTag);
    }

    [Fact]
    public async Task SavingEquipmentPublishesChangedPopupAndMainScreenEvenBeforeFileWatcher()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var notices = new List<RealtimeNotice>();
        session.Notice += notices.Add;
        foreach (var file in p.Screens.Values)
            f.Save(file.File, file.Data with { Revision = file.Data.Revision + 1,
                Nodes = [file.Data.Nodes[0] with { OperationMode = "operate" }] });
        var changed = p.Project.Data with { Equipment = [Switch with { Name = "改名" }] };
        await session.SaveProjectAsync(Bytes(changed), p.Project.Etag, Engineer);
        Assert.Equal("改名", Assert.Single(f.Snapshot().Project.Data.Equipment!).Name);
        var pages = notices.Where(n => n.Type == "project_reloaded")
            .Select(n => JsonSerializer.SerializeToElement(n.Payload, HmiJson.Options))
            .Where(payload => payload.GetProperty("scope").GetString() == "screen").ToArray();
        Assert.Equal(p.Screens.Count, pages.Length);
        foreach (var (id, file) in p.Screens)
        {
            var page = Assert.Single(pages, x => x.GetProperty("screenId").GetString() == id);
            Assert.Equal(file.Data.Revision + 1, page.GetProperty("revision").GetInt64());
            Assert.NotEqual(file.Etag, page.GetProperty("etag").GetString());
        }
    }

    [Fact]
    public async Task ProjectEditOnlyAllowsRenameWhileUsedEvenIfItChangesTheScreenIndex()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var before = p.Project;
        Task<IResult> Save(ProjectDefinition next) => session.SaveProjectAsync(Bytes(next), before.Etag, Engineer);
        Reject(await Save(before.Data with { Equipment = null }), "HMI_EQUIPMENT");
        Reject(await Save(before.Data with { Equipment = [Switch with { Kind = "switch-pair" }] }), "HMI_EQUIPMENT");
        Reject(await Save(before.Data with { Equipment = [Switch with { Bindings =
            new Dictionary<string, string>(Switch.Bindings) { ["cmdClose"] = Open } }] }), "HMI_EQUIPMENT");
        f.Save("screens/other.json", Screen with { Id = "other", Nodes = [], Edges = [] });
        Reject(await Save(before.Data with { Equipment = [], DefaultScreen = "other",
            Screens = [new("other", "另一页", "screens/other.json")] }), "HMI_EQUIPMENT");
        Assert.Equal(before.Etag, f.Snapshot().Project.Etag);
        await Save(before.Data with { Equipment = [Switch with { Name = "改名" }] });
        var saved = f.Snapshot();
        Assert.Equal("改名", Assert.Single(saved.Project.Data.Equipment!).Name);
        Assert.Equal(p.Screens["main"].Etag, saved.Screens["main"].Etag);
        Assert.Single((await new SqliteAuditStore(db).QueryAsync(new(Action: "project.update"), Ct)).Items);
    }

    [Fact]
    public async Task BadLinksAndModesFailScreenSaveTagPreviewAndRuntimeEvenWhenAlreadyOnDisk()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var page = p.Screens["main"];
        var node = page.Data.Nodes[0] with { OperationMode = "operate" };
        var broken = node with { TagBindings = new Dictionary<string, string>(Switch.Bindings) { ["cmdClose"] = Open } };
        foreach (var bad in new[] { broken, node with { EquipmentId = "missing" },
                     node with { WidgetId = "push-button" }, node with { OperationMode = "conditional" },
                     node with { TagBindings = new Dictionary<string, string>(Switch.Bindings) { ["entryPermit1"] = Local } },
                     node with { WidgetId = "vfd-converter", EquipmentId = null } })
        {
            var draft = Bytes(page.Data with { Nodes = [bad] });
            Reject(await session.SaveAsync("main", draft, page.Etag, true, Engineer), "INVALID_SCREEN");
            var report = await session.ValidateTagCandidateAsync(p.Tags.Bytes, draft, Ct);
            Assert.Contains(report.Diagnostics, d => d.File == "draftScreen" && d.Code is "HMI_EQUIPMENT" or "HMI001");
            var edited = page with { Data = page.Data with { Nodes = [bad] } };
            Assert.Contains(ProjectValidator.ValidateScreen(p, edited),
                d => d.Code is "HMI_EQUIPMENT" or "HMI_OPERATION_MODE");
        }
        Assert.Equal(page.Etag, f.Snapshot().Screens["main"].Etag);
        f.Save(ScreenFile, page.Data with { Nodes = [broken] });
        var damaged = Session(f, db);
        Assert.False((await damaged.ValidateTagCandidateAsync(p.Tags.Bytes, page.Bytes, Ct)).Valid);
        Reject(await damaged.SaveTagsAsync(p.Tags.Bytes, p.Tags.Etag, Engineer), "HMI_EQUIPMENT");
        Assert.Equal("STALE_NODE_BINDING", (await Write(damaged, Request(p, command: Open))).Code);
        Assert.False((await damaged.CaptureAsync(true)).Values![Open].Value.GetBoolean());
        Assert.True((await Write(damaged, Request(p, "popup", Open))).Ok);
    }

    [Fact]
    public async Task UnusedEquipmentStillProtectsItsExactTagAndDoesNotChangePermissions()
    {
        using var f = new SampleProject();
        var p = Setup(f, linked: false);
        var button = new EquipmentDefinition("b", "启动", "push-button",
            new Dictionary<string, string> { ["cmd"] = Open, ["feedback"] = Local });
        f.Save("project.json", p.Project.Data with { Equipment = [button] });
        f.Save(ScreenFile, Screen with { Nodes = [], Edges = [] });
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var saved = f.Snapshot();
        Assert.Empty(CommandConditions.For(saved).EntryProtectedCommands);
        Assert.DoesNotContain(EquipmentCatalog.Uses(saved), u => u.EquipmentId == button.Id);
        var catalog = p.Tags.Data;
        foreach (var (problem, code) in new[] { ("missing", "HMI006"), ("trimmed", "HMI006"),
                     ("type", "HMI007"), ("writeOnly", "HMI008"), ("readOnly", "HMI008") })
        {
            var next = catalog with
            {
                Tags = catalog.Tags.Where(t => problem != "missing" || t.Id != Local).Select(t => (problem, t.Id) switch
                {
                    ("trimmed", Local) => t with { Id = t.Id.Trim() },
                    ("type", Local) => t with { DataType = "int16", InitialValue = ToJson(0) },
                    ("writeOnly", Local) => t with { Access = "wo" },
                    ("readOnly", Open) => t with { Access = "ro" },
                    _ => t
                }).ToArray()
            };
            var bytes = Bytes(next);
            var report = await session.ValidateTagCandidateAsync(bytes, null, Ct);
            Assert.Contains(report.Diagnostics, d => d.File == "project.json" && d.Code == code);
            Assert.Contains(ProjectValidator.ValidateTags(saved, ProjectLoader.Parse<TagCatalog>(bytes, "tags.json")),
                d => d.File == "project.json" && d.Code == code);
            Reject(await session.SaveTagsAsync(bytes, p.Tags.Etag, Engineer), code);
        }
        Assert.Equal(p.Tags.Etag, f.Snapshot().Tags.Etag);
        var disk = f.Snapshot();
        f.Save("tags.json", catalog with { Tags = catalog.Tags.Where(t => t.Id != Local).ToArray() });
        var damaged = Session(f, db);
        Reject(await damaged.SaveTagsAsync(f.Snapshot().Tags.Bytes, f.Snapshot().Tags.Etag, Engineer), "HMI006");
        Assert.IsType<TagCatalogResponse>(await damaged.SaveTagsAsync(disk.Tags.Bytes, f.Snapshot().Tags.Etag, Engineer));
    }

    [Fact]
    public async Task SwitchSignalOwnershipAndSingleCoilAreCheckedBeforeProjectSave()
    {
        using var f = new SampleProject();
        var p = Setup(f, linked: false);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        Task<IResult> Save(params EquipmentDefinition[] items) =>
            session.SaveProjectAsync(Bytes(p.Project.Data with { Equipment = items }), p.Project.Etag, Engineer);
        var another = new EquipmentDefinition("qf-2", "二号", "earth-switch",
            new Dictionary<string, string> { ["status"] = Local });
        Reject(await Save(Switch, another with { Id = Switch.Id }), "HMI003");
        Reject(await Save(Switch, another with { Kind = Switch.Kind, Name = " " + Switch.Name + " " }), "HMI003");
        Reject(await Save(Switch, another with { Bindings = new Dictionary<string, string> { ["status"] = Status } }),
            "HMI_EQUIPMENT");
        Reject(await Save(Switch, another with { Bindings = new Dictionary<string, string>
            { ["status"] = Local, ["cmdOpen"] = Close } }), "HMI_EQUIPMENT");
        Assert.Equal(p.Project.Etag, f.Snapshot().Project.Etag);
        var single = Switch with { Bindings = new Dictionary<string, string>(Switch.Bindings) { ["cmdOpen"] = Close } };
        await Save(single, another with { Name = Switch.Name });
        Assert.Equal(2, f.Snapshot().Project.Data.Equipment!.Count);
    }

    [Theory]
    [InlineData("toggle-switch", "state", "cmd")]
    [InlineData("selector-switch", "position", "cmd")]
    [InlineData("numeric-input", "cmd", "value")]
    [InlineData("push-button", "cmd", "feedback")]
    [InlineData("vfd-converter", "running", "simStart")]
    public void EachKindChecksRequiredSlotsTypesAndDirectionsWithoutAManifest(string kind, string required, string other)
    {
        using var f = new SampleProject();
        var p = Setup(f, linked: false, emptyBundle: true);
        var numeric = kind is "selector-switch" or "numeric-input";
        var bindings = new Dictionary<string, string> { [required] = required == "cmd" ? Close : Status };
        if (kind is "toggle-switch" or "selector-switch") bindings.Add("cmd", Close);
        var item = new EquipmentDefinition("unit", "设备", kind, bindings);
        var supplied = p.Project.Data with { Equipment = [item] };
        var catalog = p.Tags.Data with { Tags = p.Tags.Data.Tags.Select(t => numeric && t.Id is Status or Close
            ? t with { DataType = "int32", InitialValue = ToJson(0) } : t).ToArray() };
        var valid = p with { Project = ProjectLoader.Parse<ProjectDefinition>(Bytes(supplied), "project.json"),
            Tags = p.Tags with { Data = catalog } };
        Assert.Empty(EquipmentCatalog.For(valid).Errors);
        var missing = new Dictionary<string, string>(bindings) { [other] = Close };
        missing.Remove(required);
        Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<ProjectDefinition>(
            Bytes(supplied with { Equipment = [item with { Bindings = missing }] }), "project.json"));
        var wrong = catalog with { Tags = catalog.Tags.Select(t => t.Id == bindings[required]
            ? t with { DataType = "string" } : t).ToArray() };
        Assert.Contains(EquipmentCatalog.For(valid with { Tags = p.Tags with { Data = wrong } }).Errors, d => d.Code == "HMI007");
    }

    [Fact]
    public async Task RemovingMonitorWithoutARevisionCannotUnlockRawWritesOrTheSimulator()
    {
        using var f = new SampleProject();
        var p = Setup(f, linked: false);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var request = Request(p);
        var raw = request with { NodeId = null, ScreenId = null, ExpectedScreenRevision = null };
        f.Edit(ScreenFile, page => page["nodes"]![0]!.AsObject().Remove("operationMode"));
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, raw)).Code);
        Reject(await session.SetAsync(new(Close, ToJson(true)), Engineer), "WRITE_POLICY_REQUIRED");
        Assert.True((await Write(session, Request(p, "popup"))).Ok);
        var changed = f.Snapshot().Screens["main"];
        Assert.IsType<ScreenResponse>(await session.SaveAsync("main", changed.Bytes, changed.Etag, false, Engineer));
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        Assert.True((await Write(session, Request(f.Snapshot()))).Ok);
        f.Edit(ScreenFile, page => page["nodes"]![0]!["operationMode"] = "conditional");
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, raw)).Code);
        Reject(await session.SetAsync(new(Open, ToJson(true)), Engineer), "WRITE_POLICY_REQUIRED");
    }

    [Fact]
    public async Task PendingDiskChangesCannotExcuseBrokenLinksDuringSaveOrDuplication()
    {
        using var f = new SampleProject();
        var p = Setup(f);
        using var db = new SqliteDatabase(f.Root);
        var session = Session(f, db);
        var page = p.Screens["main"];
        foreach (var preview in new[] { true, false })
            Reject(await session.DuplicateScreenAsync("main", new("copy", "副本", PrefixReplace: new(Close, Open, DryRun: preview)),
                p.Project.Etag, Engineer), "HMI_EQUIPMENT");
        Assert.False(File.Exists(f.PathFor("screens/copy.json")));
        f.Save("project.json", p.Project.Data with { Equipment = null });
        var conflict = await session.SaveAsync("main", page.Bytes, page.Etag, true, Engineer);
        Assert.Equal(409, Assert.IsAssignableFrom<IStatusCodeHttpResult>(conflict).StatusCode);
        Reject(await session.SaveTagsAsync(p.Tags.Bytes, p.Tags.Etag, Engineer), "HMI_EQUIPMENT");
        Assert.Equal(page.Etag, f.Snapshot().Screens["main"].Etag);
    }
}
