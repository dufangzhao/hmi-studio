using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class SimulatedSwitchTests
{
    private const string Position = "Panel.Position ";
    private static readonly AuthPrincipal Operator = new(1, "operator", HmiRoles.Operator);

    // Close and Open also have a legacy .status sibling. It must not change when a
    // different feedback signal is bound or when manual simulation is selected.
    private static ProjectSnapshot Setup(SampleProject fixture, string mode, bool single = false)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        var position = catalog.Tags.Single(t => t.Id == Status) with { Id = Position };
        fixture.Save("tags.json", catalog with { Tags = [.. catalog.Tags, position, position with { Id = Position.Trim() }] });
        fixture.Save(BundleFile, Bundle with
        {
            Widgets = Bundle.Widgets.Select(w => w.Id == "breaker" ? w with { Id = "breaker-qf" } : w).ToArray()
        });
        fixture.Edit(ScreenFile, screen =>
        {
            var qf = screen["nodes"]![1]!;
            qf["widgetId"] = "breaker-qf";
            qf["props"]!["simulationFeedback"] = mode;
            qf["tagBindings"]!["status"] = Position;
            if (single) qf["tagBindings"]!["cmdOpen"] = Close;
        });
        return fixture.Snapshot();
    }

    private static WriteCommand Command(ProjectSnapshot project, string tag = Close, bool value = true) =>
        new(tag, ToJson(value), true, "main", "qf", Interlock,
            ExpectedTagsEtag: project.Tags.Etag, ExpectedScreenRevision: project.Screens["main"].Data.Revision);

    private static (CommandGateway Gateway, InMemoryTagStore Store) Start(ProjectSnapshot project, IAuditSink audit)
    {
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        return (new CommandGateway(store, driver, audit), store);
    }

    [Theory]
    [InlineData("rw")]
    [InlineData("ro")]
    public async Task LegacySuffixCannotDriveAnotherSwitchCommand(string access)
    {
        using var fixture = new SampleProject();
        var tags = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", tags with
        {
            Tags = [.. tags.Tags.Select(t => t.Id == Status ? t with { Access = access } : t),
                new("other.blocked", "Blocked", "bool", "ro", "sim", InitialValue: ToJson(true))]
        });
        fixture.Save(ScreenFile, Screen with
        {
            Nodes = [.. Screen.Nodes, Node("protected", "breaker", new Dictionary<string, string>
            {
                ["cmdClose"] = Status, ["interlock"] = "other.blocked", ["status"] = Interlock,
            })]
        });
        var project = fixture.Snapshot();
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var before = store.Get(Status);
        Assert.True((await gateway.WriteAsync(project, Command(project), principal: Operator)).Ok);
        Assert.Same(before, store.Get(Status));
        Assert.True(store.Get(Close)!.Value.GetBoolean());
        Assert.True(store.Get("other.blocked")!.Value.GetBoolean());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task BoundUsesOnlyExactSavedPositionForSingleAndDualCoils(bool single)
    {
        using var fixture = new SampleProject();
        var project = Setup(fixture, "bound", single);
        Assert.True(fixture.Load().Report.Valid);
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var batches = new List<IReadOnlyList<TagRuntimeValue>>();
        store.Changed += batches.Add;
        var result = await gateway.WriteAsync(project, Command(project), principal: Operator);
        Assert.True(result.Ok);
        Assert.True(store.Get(Position)!.Value.GetBoolean());
        Assert.Equal(result.TsMs, store.Get(Position)!.TsMs);
        Assert.Equal([Close, Position], Assert.Single(batches).Select(v => v.Id).ToArray());
        Assert.False(store.Get(Position.Trim())!.Value.GetBoolean());
        Assert.False(store.Get(Status)!.Value.GetBoolean());
        var open = single ? Command(project, Close, false) : Command(project, Open);
        Assert.True((await gateway.WriteAsync(project, open, principal: Operator)).Ok);
        Assert.False(store.Get(Position)!.Value.GetBoolean());
        Assert.Equal(2, batches.Count);
    }

    [Fact]
    public async Task ManualDoesNotInferFeedbackEvenForUnscopedWrites()
    {
        using var fixture = new SampleProject();
        var project = Setup(fixture, "manual");
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var before = store.Get(Position);
        Assert.True((await gateway.WriteAsync(project, Command(project), principal: Operator)).Ok);
        Assert.True((await gateway.WriteAsync(project, new(Close, ToJson(true), true), principal: Operator)).Ok);
        Assert.True(store.Get(Close)!.Value.GetBoolean());
        Assert.False(store.Get(Status)!.Value.GetBoolean());
        Assert.Same(before, store.Get(Position));
    }

    [Theory]
    [InlineData("manual")]
    [InlineData("bound")]
    [InlineData("legacy")]
    public async Task UnscopedWriteCannotChangeCommandOnPausedSource(string mode)
    {
        using var fixture = new SampleProject();
        Setup(fixture, mode);
        var tags = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", tags with
        {
            Devices = [.. tags.Devices, new("paused", "simulator", false)],
            Tags = tags.Tags.Select(t => t.Id == Close ? t with { DeviceId = "paused" } : t).ToArray()
        });
        var project = fixture.Snapshot();
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var before = store.Snapshot();
        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true), principal: Operator);
        Assert.False(result.Ok);
        Assert.Equal("INVALID_SIMULATION_FEEDBACK", result.Code);
        Assert.All(before, pair => Assert.Same(pair.Value, store.Get(pair.Key)));
        Assert.Contains(result.RequestId, File.ReadAllText(fixture.AuditPath));
    }

    [Theory]
    [InlineData("stale-screen", "STALE_NODE_BINDING")]
    [InlineData("stale-catalog", "STALE_NODE_BINDING")]
    [InlineData("unconfirmed", "CONFIRMATION_REQUIRED")]
    [InlineData("invalid-mode", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("interlock-as-feedback", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("disabled-source", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("disabled-manual", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("disabled-manual-command", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("writable-feedback", "INVALID_SIMULATION_FEEDBACK")]
    [InlineData("false-pulse", "INVALID_VALUE")]
    [InlineData("locked", "BLOCKED_INTERLOCK")]
    public async Task InvalidOrStaleMappingsNeverWrite(string scenario, string expected)
    {
        using var fixture = new SampleProject();
        Setup(fixture, scenario switch
        {
            "invalid-mode" => "bad",
            "disabled-manual" or "disabled-manual-command" => "manual",
            _ => "bound"
        });
        if (scenario is "disabled-source" or "disabled-manual")
            fixture.Edit("tags.json", c => c["devices"]![0]!["enabled"] = false);
        if (scenario == "disabled-manual-command")
        {
            var tags = fixture.Snapshot().Tags.Data;
            fixture.Save("tags.json", tags with
            {
                Devices = [.. tags.Devices, new("paused", "simulator", false)],
                Tags = tags.Tags.Select(t => t.Id == Close ? t with { DeviceId = "paused" } : t).ToArray()
            });
        }
        if (scenario == "locked") fixture.Edit("tags.json", c => c["tags"]![3]!["initialValue"] = true);
        if (scenario == "writable-feedback") fixture.Edit("tags.json", c => c["tags"]![5]!["access"] = "rw");
        if (scenario == "interlock-as-feedback")
            fixture.Edit(ScreenFile, s => s["nodes"]![1]!["tagBindings"]!["status"] = Interlock);
        var project = fixture.Snapshot();
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var before = store.Snapshot();
        var command = Command(project);
        command = scenario switch
        {
            "stale-screen" => command with { ExpectedScreenRevision = 2 },
            "stale-catalog" => command with { ExpectedTagsEtag = null },
            "unconfirmed" => command with { Confirmed = false },
            "false-pulse" => command with { Value = ToJson(false) },
            _ => command
        };
        var result = await gateway.WriteAsync(project, command, principal: Operator);
        Assert.False(result.Ok);
        Assert.Equal(expected, result.Code);
        Assert.All(before, pair => Assert.Same(pair.Value, store.Get(pair.Key)));
        Assert.Contains(result.RequestId, File.ReadAllText(fixture.AuditPath));
        if (expected == "INVALID_SIMULATION_FEEDBACK")
            Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Path.EndsWith("/props/simulationFeedback"));
    }

    [Theory]
    [InlineData("bad")]
    [InlineData("uncertain")]
    public async Task AutomaticFeedbackCannotMaskAnUnavailableSignal(string quality)
    {
        using var fixture = new SampleProject();
        Setup(fixture, "bound");
        fixture.Edit("tags.json", c => c["tags"]![5]!["initialQuality"] = quality);
        var project = fixture.Snapshot();
        var (gateway, store) = Start(project, new JsonlAuditSink(fixture.AuditPath));
        var before = store.Get(Position);
        Assert.True((await gateway.WriteAsync(project, Command(project), principal: Operator)).Ok);
        Assert.Same(before, store.Get(Position));
    }

    [Fact]
    public async Task FailedAuditRestoresBothValues()
    {
        using var fixture = new SampleProject();
        var project = Setup(fixture, "bound");
        var (gateway, store) = Start(project, new BrokenAudit());
        var before = store.Snapshot();
        await Assert.ThrowsAsync<AuditWriteException>(() => gateway.WriteAsync(project, Command(project), principal: Operator));
        Assert.All(before, pair => Assert.Same(pair.Value, store.Get(pair.Key)));
    }

    private sealed class BrokenAudit : IAuditSink
    {
        public ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default) =>
            ValueTask.FromException(new IOException("Simulated audit failure"));
    }
}
