using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class RuntimeTests
{
    private static readonly AuthPrincipal Operator = new(1, "operator", HmiRoles.Operator);

    [Fact]
    public async Task ConfirmedWritesUpdateFeedbackAndAppendAudit()
    {
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));

        Assert.Equal("uncertain", store.Get("temperature")!.Quality);
        Assert.Equal("simulated", store.Get(Status)!.Quality);
        Assert.False(store.Get(Status)!.Value.GetBoolean());

        var batches = new List<IReadOnlyList<TagRuntimeValue>>();
        store.Changed += batches.Add;
        var close = await gateway.WriteAsync(project, new(Close, ToJson(true), true, Actor: "untrusted"), principal: Operator);
        Assert.True(close.Ok);
        Assert.False(close.OldValue!.Value.GetBoolean());
        Assert.True(close.NewValue!.Value.GetBoolean());
        Assert.True(store.Get(Status)!.Value.GetBoolean());
        Assert.Equal(2, Assert.Single(batches).Count);
        var before = File.ReadAllBytes(fixture.AuditPath);

        var reopened = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));
        var open = await reopened.WriteAsync(project, new(Open, ToJson(true), true), "127.0.0.1", principal: Operator);
        Assert.True(open.Ok);
        Assert.False(store.Get(Status)!.Value.GetBoolean());
        Assert.True(File.ReadAllBytes(fixture.AuditPath).AsSpan().StartsWith(before));
        var events = ReadAudit(fixture.AuditPath);
        Assert.Equal(new[] { close.RequestId, open.RequestId }, events.Select(item => item.RequestId));
        Assert.Equal("operator", events[0].Actor);
        Assert.Equal("127.0.0.1", events[1].ClientIp);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AuditFailureRestoresCommandAndFeedback(bool commandWasMissing)
    {
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        var catalog = project.Tags.Data;
        driver.Configure(commandWasMissing ? catalog with { Tags = catalog.Tags.Where(tag => tag.Id != Close).ToArray() }
            : catalog, enabled: true);
        driver.Set(catalog.Tags.Single(tag => tag.Id == Status), ToJson(false), "bad");
        var before = store.Snapshot();
        var audit = new FailingAuditSink();
        var gateway = new CommandGateway(store, driver, audit);

        var error = await Assert.ThrowsAsync<AuditWriteException>(() => gateway.WriteAsync(project, new(Close, ToJson(true), true), principal: Operator));
        Assert.IsType<IOException>(error.InnerException);
        Assert.Equal(audit.Entry!.RequestId, error.RequestId);
        Assert.Equal("ok", audit.Entry.Result);
        var after = store.Snapshot();
        Assert.Equal(before.Count, after.Count);
        Assert.All(before, pair => Assert.Same(pair.Value, after[pair.Key]));
    }

    private sealed class FailingAuditSink : IAuditSink
    {
        public AuditEntry? Entry { get; private set; }

        public ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default)
        {
            Entry = entry;
            return ValueTask.FromException(new IOException("Audit storage is unavailable."));
        }
    }

    [Theory]
    [InlineData("not-confirmed", "CONFIRMATION_REQUIRED", "rejected_validation")]
    [InlineData("readonly", "READ_ONLY", "rejected_validation")]
    [InlineData("wrong-type", "INVALID_VALUE", "rejected_validation")]
    [InlineData("missing-tag", "UNKNOWN_TAG", "rejected_validation")]
    [InlineData("active", "BLOCKED_INTERLOCK", "blocked_interlock")]
    [InlineData("bad-quality", "BLOCKED_INTERLOCK", "blocked_interlock")]
    [InlineData("uncertain-quality", "BLOCKED_INTERLOCK", "blocked_interlock")]
    [InlineData("unknown-interlock", "BLOCKED_INTERLOCK", "blocked_interlock")]
    public async Task RejectionIsAuditedWithoutWriting(string scenario, string code, string outcome)
    {
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));
        var gate = project.Tags.Data.Tags.Single(tag => tag.Id == Interlock);
        if (scenario is "active" or "bad-quality" or "uncertain-quality")
            driver.Set(gate, ToJson(scenario == "active"), scenario switch
            {
                "bad-quality" => "bad", "uncertain-quality" => "uncertain", _ => "good"
            });
        var command = new WriteCommand(scenario switch { "readonly" => Status, "missing-tag" => "unknown", _ => Close },
            scenario == "wrong-type" ? ToJson(42) : ToJson(true), scenario != "not-confirmed",
            InterlockTag: scenario == "unknown-interlock" ? "missing" : null);
        var result = await gateway.WriteAsync(project, command, principal: Operator);
        Assert.False(result.Ok);
        Assert.Equal(code, result.Code);
        Assert.Equal(outcome, result.Result);
        if (outcome == "blocked_interlock")
            Assert.Equal(command.InterlockTag ?? Interlock, result.InterlockTag);
        Assert.False(store.Get(Close)!.Value.GetBoolean());
        Assert.False(store.Get(Status)!.Value.GetBoolean());
        var audit = Assert.Single(ReadAudit(fixture.AuditPath));
        Assert.Equal(result.RequestId, audit.RequestId);
        Assert.Equal(code, audit.Code);
    }

    [Fact]
    public async Task NodeWriteStillChecksCurrentInterlockWhenRequestOmitsIt()
    {
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        driver.Set(project.Tags.Data.Tags.Single(tag => tag.Id == Interlock), ToJson(true), "good");
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));

        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true, "main", "qf"), principal: Operator);

        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Equal(Interlock, result.InterlockTag);
        Assert.False(store.Get(Status)!.Value.GetBoolean());
    }

    [Theory]
    [InlineData("main", null, null)]
    [InlineData(null, "qf", null)]
    [InlineData("missing", "qf", null)]
    [InlineData("main", "missing", null)]
    [InlineData("main", "qf", "old.interlock")]
    public async Task InvalidNodeContextIsRejected(string? screenId, string? nodeId, string? interlockTag)
    {
        using var fixture = new SampleProject();
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));

        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true, screenId, nodeId, interlockTag), principal: Operator);

        Assert.Equal("STALE_NODE_BINDING", result.Code);
        Assert.False(store.Get(Status)!.Value.GetBoolean());
    }

    [Fact]
    public async Task RemovedNodeInterlockRejectsStaleInterlockTag()
    {
        using var fixture = new SampleProject();
        var updatedNodes = Screen.Nodes.Select(node => node.Id == "qf"
            ? node with
            {
                TagBindings = node.TagBindings.Where(binding => binding.Key != "interlock")
                    .ToDictionary(binding => binding.Key, binding => binding.Value)
            }
            : node).ToArray();
        fixture.Save(ScreenFile, Screen with { Nodes = updatedNodes });
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));

        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true, "main", "qf", Interlock), principal: Operator);

        Assert.False(result.Ok);
        Assert.Equal("rejected_stale_binding", result.Result);
        Assert.Equal("STALE_NODE_BINDING", result.Code);
        Assert.False(store.Get(Status)!.Value.GetBoolean());
        var lines = await File.ReadAllLinesAsync(fixture.AuditPath, TestContext.Current.CancellationToken);
        Assert.Single(lines);
        Assert.Contains(result.RequestId, lines[0], StringComparison.Ordinal);
        Assert.Contains("rejected_stale_binding", lines[0], StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("dynamic-write", "cmd1", true)]
    [InlineData("static-read", "cmd1", false)]
    [InlineData("unknown-widget", "cmd1", false)]
    [InlineData("empty-bundle", "cmd1", true)]
    [InlineData("empty-bundle", "status", false)]
    [InlineData("empty-bundle", "interlock", false)]
    public async Task NodeWriteResolvesTheConfiguredSlotDirection(string configuration, string slot, bool allowed)
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with
        {
            Tags = catalog.Tags.Select(tag => tag.Id == Close ? tag with { Access = "rw" } : tag).ToArray()
        });
        var manifest = Bundle.Widgets.Single(widget => widget.Id == "breaker");
        var node = Node("qf", "breaker", new Dictionary<string, string> { [slot] = Close });
        fixture.Save(ScreenFile, Screen with { Nodes = [node], Edges = [] });
        var dynamicWrite = new TagSlot("Command", ["bool"], "write", false);
        fixture.Save(BundleFile, Bundle with
        {
            Widgets = configuration switch
            {
                "empty-bundle" => [],
                "unknown-widget" => Bundle.Widgets.Where(widget => widget.Id != manifest.Id).ToArray(),
                _ => [manifest with
                {
                    TagSlots = configuration == "static-read"
                        ? new Dictionary<string, TagSlot> { [slot] = dynamicWrite with { Direction = "read" } }
                        : new Dictionary<string, TagSlot>(),
                    DynamicSlots = new Dictionary<string, TagSlot> { ["^cmd[0-9]+$"] = dynamicWrite }
                }]
            }
        });
        var project = fixture.Snapshot();
        var store = new InMemoryTagStore();
        var driver = new SimulatorDriver(store);
        driver.Configure(project.Tags.Data, enabled: true);
        var gateway = new CommandGateway(store, driver, new JsonlAuditSink(fixture.AuditPath));

        var result = await gateway.WriteAsync(project, new(Close, ToJson(true), true, "main", "qf"), principal: Operator);

        Assert.Equal(allowed, result.Ok);
        Assert.Equal(allowed ? null : "STALE_NODE_BINDING", result.Code);
        Assert.Equal(allowed, store.Get(Status)!.Value.GetBoolean());
    }

    [Fact]
    public async Task ConcurrentAuditAppendsPreserveCompleteRecords()
    {
        using var fixture = new SampleProject();
        var first = new JsonlAuditSink(fixture.AuditPath);
        var second = new JsonlAuditSink(fixture.AuditPath);
        var events = Enumerable.Range(0, 40).Select(index => new AuditEntry(index, "tester", "", "", "command.write",
            Close, index.ToString(), "ok", ToJson(false), ToJson(true), null, null, "并发写入", null, null, HmiJson.Null, null));
        await Task.WhenAll(events.Select(item => (item.TsMs % 2 == 0 ? first : second).AppendAsync(item).AsTask()));
        var lines = ReadAudit(fixture.AuditPath);
        Assert.Equal(40, lines.Select(line => line.RequestId).Distinct().Count());
        Assert.All(lines, line => Assert.Equal("并发写入", line.Reason));
    }

    private static AuditEntry[] ReadAudit(string path) => File.ReadLines(path)
        .Select(line => JsonSerializer.Deserialize<AuditEntry>(line, HmiJson.Options)!).ToArray();
}
