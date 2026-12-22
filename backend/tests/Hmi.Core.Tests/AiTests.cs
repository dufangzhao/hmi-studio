using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Ai;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class AiTests
{
    private const string Secret = "sk-test-wp2b1-secret";
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AgentValidatesAndRepairsAgainstTheUnsavedDraftAndCreatesExactDiff()
    {
        using var fixture = new SampleProject();
        var path = fixture.PathFor(ScreenFile);
        var original = await File.ReadAllBytesAsync(path, Token);
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("https://ai.test/v1///", Secret, "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var draft = Screen with
        {
            Title = "Unsaved title",
            Nodes = [.. Screen.Nodes, Node("local-only", "power")]
        };
        var good = draft with
        {
            Nodes = [draft.Nodes[0], draft.Nodes[1] with { X = 90 }, draft.Nodes[2], Node("new-image", "equipment-image"),
                draft.Nodes[4]],
            Edges = [draft.Edges[0] with { Label = "Updated" }, draft.Edges[1],
                Edge("new-feed", "bus", "p2", "new-image", "in")]
        };
        var invalid = good with { Nodes = [.. good.Nodes, Node("bad", "missing-widget")] };
        var draftJson = Serialize(draft);
        var goodJson = JsonNode.Parse(Serialize(good).GetRawText())!.AsObject();
        // A JSON object's property order and equivalent numeric spelling do not modify a node.
        var source = goodJson["nodes"]![0]!.AsObject();
        source.Remove("x");
        source["x"] = JsonNode.Parse("10.0");

        using var handler = new ScriptedProvider(
            request =>
            {
                Assert.Equal("https://ai.test/v1/chat/completions", request.Url.AbsoluteUri);
                Assert.Equal("Bearer " + Secret, request.Authorization);
                Assert.Equal("auto", request.Body.GetProperty("tool_choice").GetString());
                Assert.Equal(0.2, request.Body.GetProperty("temperature").GetDouble());
                var definitions = request.Body.GetProperty("tools").EnumerateArray().ToArray();
                Assert.All(definitions, tool => Assert.Equal("function", tool.GetProperty("type").GetString()));
                Assert.Equal(new[] { "get_project_overview", "get_screen", "list_widgets", "list_tags", "find_tag_refs",
                    "validate_screen_draft", "propose_screen_patch", "propose_tags_patch" },
                    definitions.Select(tool => tool.GetProperty("function").GetProperty("name").GetString()));
                var messages = request.Body.GetProperty("messages");
                var prompt = messages[0].GetProperty("content").GetString()!;
                Assert.Equal("system", messages[0].GetProperty("role").GetString());
                Assert.Contains("HMI Authoring Skill", prompt);
                Assert.Contains("HMI Widget Authoring Skill", prompt);
                Assert.Contains("HMI 控件速查表", prompt);
                var widgetTool = Assert.Single(definitions, tool =>
                    tool.GetProperty("function").GetProperty("name").GetString() == "list_widgets");
                Assert.Contains("style", widgetTool.GetProperty("function").GetProperty("description").GetString());
                Assert.Contains("validate_screen_draft", prompt);
                Assert.Contains("0 errors", prompt);
                Assert.Contains("\"screenId\":\"main\"", prompt);
                Assert.Contains("\"selectedNodeId\":\"qf\"", prompt);
                Assert.Contains("\"nodeCount\":5", prompt);
                var context = ParseScreenContext(prompt);
                Assert.Equal("qf", context.GetProperty("selectedNodeId").GetString());
                var selected = context.GetProperty("selectedNode");
                Assert.Equal(new[] { "screenId", "nodeId", "widgetId", "label", "tagBindings" },
                    selected.EnumerateObject().Select(property => property.Name));
                Assert.Equal("main", selected.GetProperty("screenId").GetString());
                Assert.Equal("qf", selected.GetProperty("nodeId").GetString());
                Assert.Equal("breaker", selected.GetProperty("widgetId").GetString());
                Assert.Equal("1QF", selected.GetProperty("label").GetString());
                Assert.Equal(4, selected.GetProperty("tagBindings").EnumerateObject().Count());
                return Call("read", "get_screen", new { screenId = "main" });
            },
            request =>
            {
                var result = LastToolResult(request.Body, "read");
                Assert.True(JsonElement.DeepEquals(draftJson, result.GetProperty("data")));
                return Call("tags", "list_tags", new { group = "power", query = "STATUS", limit = 1 });
            },
            request =>
            {
                var result = LastToolResult(request.Body, "tags").GetProperty("data");
                Assert.Equal(1, result.GetProperty("total").GetInt32());
                Assert.Equal(Status, Assert.Single(result.GetProperty("tags").EnumerateArray()).GetProperty("id").GetString());
                return Calls(RawCall("bad-json", "validate_screen_draft", "{broken arguments"));
            },
            request =>
            {
                var result = LastToolResult(request.Body, "bad-json");
                Assert.False(result.GetProperty("ok").GetBoolean());
                Assert.Equal("INVALID_TOOL_ARGUMENTS", result.GetProperty("data").GetProperty("code").GetString());
                return Call("invalid", "validate_screen_draft", new { screen = invalid });
            },
            request =>
            {
                var result = LastToolResult(request.Body, "invalid").GetProperty("data");
                Assert.False(result.GetProperty("valid").GetBoolean());
                Assert.Equal(1, result.GetProperty("errorCount").GetInt32());
                Assert.Equal("HMI004", Assert.Single(result.GetProperty("diagnostics").EnumerateArray()).GetProperty("code").GetString());
                return Call("validate", "validate_screen_draft", new { screen = goodJson });
            },
            request =>
            {
                Assert.True(LastToolResult(request.Body, "validate").GetProperty("ok").GetBoolean());
                return Call("propose", "propose_screen_patch", new { summary = "Adjust feed", screen = goodJson });
            },
            request =>
            {
                Assert.True(LastToolResult(request.Body, "propose").GetProperty("ok").GetBoolean());
                return Reply("Draft ready. " + Secret);
            });
        using var http = new HttpClient(handler);
        var agent = new HmiAgentService(new OpenAiChatClient(http));
        var chat = await agent.ChatAsync(config, fixture.Snapshot(), new([new("user", "Edit this screen")],
            "main", "qf", draftJson), Token);
        Assert.Equal(7, handler.RequestCount);
        Assert.Equal("Draft ready. ****", chat.Reply);
        Assert.Equal(new[] { true, true, false, false, true, true }, chat.ToolCalls.Select(trace => trace.Ok));
        var proposal = Assert.IsType<ScreenProposal>(chat.ScreenProposal);
        Assert.True(proposal.Valid);
        Assert.Empty(proposal.Diagnostics);
        Assert.Equal("main", proposal.ScreenId);
        Assert.Equal("Unsaved title", proposal.Screen.GetProperty("title").GetString());
        Assert.Equal(new[] { "new-image" }, proposal.Diff.AddedNodes);
        Assert.Equal(new[] { "qf" }, proposal.Diff.ModifiedNodes);
        Assert.Equal(new[] { "image" }, proposal.Diff.RemovedNodes);
        Assert.Equal(new[] { "new-feed" }, proposal.Diff.AddedEdges);
        Assert.Equal(new[] { "up" }, proposal.Diff.ModifiedEdges);
        Assert.Equal(new[] { "fanout" }, proposal.Diff.RemovedEdges);
        Assert.Null(chat.TagsProposal);
        Assert.Equal(original, await File.ReadAllBytesAsync(path, Token));
    }

    [Fact]
    public async Task SelectedNodeDetailPrefersTheDraftForRenamedAndDraftOnlyNodes()
    {
        using var fixture = new SampleProject();
        var original = await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token);
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        // The disk copy of qf is labelled "1QF" with four bindings; the draft renames it and keeps two.
        var draft = Screen with
        {
            Nodes =
            [
                Screen.Nodes[0],
                Screen.Nodes[1] with
                {
                    Props = new Dictionary<string, JsonElement> { ["label"] = ToJson("草稿1QF") },
                    TagBindings = new Dictionary<string, string> { ["status"] = Status, ["interlock"] = Interlock }
                },
                Node("T01", "breaker",
                    new Dictionary<string, string> { ["status"] = Status, ["cmdClose"] = Close },
                    new Dictionary<string, JsonElement> { ["label"] = ToJson("1号主变") })
            ]
        };

        var renamed = await ReadScreenContextAsync(fixture, config, draft, "qf");
        Assert.Equal("qf", renamed.GetProperty("selectedNodeId").GetString());
        var renamedNode = renamed.GetProperty("selectedNode");
        Assert.Equal("qf", Assert.Single(renamed.GetProperty("selectedNodeIds").EnumerateArray()).GetString());
        Assert.True(JsonElement.DeepEquals(renamedNode, Assert.Single(renamed.GetProperty("selectedNodes").EnumerateArray())));
        Assert.Equal(new[] { "screenId", "nodeId", "widgetId", "label", "tagBindings" },
            renamedNode.EnumerateObject().Select(property => property.Name));
        Assert.Equal("main", renamedNode.GetProperty("screenId").GetString());
        Assert.Equal("qf", renamedNode.GetProperty("nodeId").GetString());
        Assert.Equal("breaker", renamedNode.GetProperty("widgetId").GetString());
        Assert.Equal("草稿1QF", renamedNode.GetProperty("label").GetString());
        var renamedBindings = renamedNode.GetProperty("tagBindings");
        Assert.Equal(2, renamedBindings.EnumerateObject().Count());
        Assert.Equal(Status, renamedBindings.GetProperty("status").GetString());
        Assert.Equal(Interlock, renamedBindings.GetProperty("interlock").GetString());

        var draftOnly = await ReadScreenContextAsync(fixture, config, draft, "T01");
        Assert.Equal(3, draftOnly.GetProperty("nodeCount").GetInt32());
        Assert.Equal("T01", draftOnly.GetProperty("selectedNodeId").GetString());
        var draftNode = draftOnly.GetProperty("selectedNode");
        Assert.Equal("T01", draftNode.GetProperty("nodeId").GetString());
        Assert.Equal("breaker", draftNode.GetProperty("widgetId").GetString());
        Assert.Equal("1号主变", draftNode.GetProperty("label").GetString());
        var draftBindings = draftNode.GetProperty("tagBindings");
        Assert.Equal(2, draftBindings.EnumerateObject().Count());
        Assert.Equal(Status, draftBindings.GetProperty("status").GetString());
        Assert.Equal(Close, draftBindings.GetProperty("cmdClose").GetString());
        Assert.Equal(original, await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token));
    }

    [Theory]
    [InlineData("text-only", "文本名称")]
    [InlineData("bom-label", "GATE-TRIM")]
    [InlineData("nel-label", "\u0085设备\u0085")]
    [InlineData("widget-name", "断路器 (QF)")]
    [InlineData("unbound", "未绑定")]
    [InlineData("widget-id", "ghost-widget")]
    public async Task SelectedNodeLabelFallsBackToTextWidgetNameAndWidgetId(string nodeId, string expected)
    {
        using var fixture = new SampleProject();
        fixture.Edit(BundleFile, json =>
        {
            var breaker = json["widgets"]!.AsArray()
                .Single(widget => widget!["id"]!.GetValue<string>() == "breaker")!;
            breaker["name"] = "断路器 (QF)";
        });
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var draft = Screen with
        {
            Nodes =
            [
                Node("text-only", "breaker",
                    props: new Dictionary<string, JsonElement> { ["label"] = ToJson(" \uFEFF "), ["text"] = ToJson("\uFEFF文本名称 ") }),
                Node("bom-label", "breaker",
                    props: new Dictionary<string, JsonElement> { ["label"] = ToJson("\uFEFFGATE-TRIM\uFEFF") }),
                Node("nel-label", "breaker",
                    props: new Dictionary<string, JsonElement> { ["label"] = ToJson("\u0085设备\u0085") }),
                Node("widget-name", "breaker"),
                Node("unbound", "breaker", props: new Dictionary<string, JsonElement> { ["label"] = ToJson("未绑定") }),
                Node("widget-id", "ghost-widget")
            ]
        };

        var context = await ReadScreenContextAsync(fixture, config, draft, nodeId);

        Assert.Equal(nodeId, context.GetProperty("selectedNodeId").GetString());
        var selected = context.GetProperty("selectedNode");
        Assert.Equal(nodeId, selected.GetProperty("nodeId").GetString());
        Assert.Equal(expected, selected.GetProperty("label").GetString());
        var bindings = selected.GetProperty("tagBindings");
        Assert.Equal(JsonValueKind.Object, bindings.ValueKind);
        Assert.Empty(bindings.EnumerateObject());
    }

    [Fact]
    public async Task MissingRemovedDuplicateAndCrossScreenSelectionsNeverSubstituteAnotherTarget()
    {
        using var fixture = new SampleProject();
        const string otherFile = "screens/other.json";
        var other = Screen with { Id = "other", Title = "Other", Nodes = [Node("T01", "breaker")] };
        fixture.Save(otherFile, other);
        fixture.Edit("project.json", json => json["screens"]!.AsArray().Add(new JsonObject
        {
            ["id"] = other.Id, ["title"] = other.Title, ["file"] = otherFile
        }));
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var removed = Screen with { Nodes = Screen.Nodes.Where(node => node.Id != "image").ToArray() };
        var duplicate = Screen with { Nodes = [.. Screen.Nodes, Node("dup", "breaker"), Node("dup", "busbar")] };

        AssertUntargeted(await ReadScreenContextAsync(fixture, config, null, null));
        AssertUntargeted(await ReadScreenContextAsync(fixture, config, null, "   "));
        AssertUntargeted(await ReadScreenContextAsync(fixture, config, null, "missing"));
        AssertUntargeted(await ReadScreenContextAsync(fixture, config, removed, "image"));
        AssertUntargeted(await ReadScreenContextAsync(fixture, config, duplicate, "dup"));
        // T01 exists only on the other screen and must not be resolved from there.
        AssertUntargeted(await ReadScreenContextAsync(fixture, config, null, "T01"));

        static void AssertUntargeted(JsonElement context)
        {
            Assert.Equal("main", context.GetProperty("screenId").GetString());
            Assert.False(context.TryGetProperty("selectedNodeId", out _));
            Assert.False(context.TryGetProperty("selectedNode", out _));
            Assert.DoesNotContain("selectedNode", context.GetRawText(), StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task ChatRouteSendsAllPickedDraftNodesInRequestOrderWithoutASingularTarget()
    {
        using var fixture = new SampleProject();
        JsonElement context = default;
        await using var provider = await StartProviderAsync(body =>
        {
            context = ParseScreenContext(body.GetProperty("messages")[0].GetProperty("content").GetString()!);
            return new { role = "assistant", content = "Ready." };
        });
        await using var app = await StartConfiguredChat(fixture, provider);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var draft = Screen with
        {
            Nodes =
            [
                Node("T01", "breaker", new Dictionary<string, string> { ["cmdClose"] = Close },
                    new Dictionary<string, JsonElement> { ["label"] = ToJson("1号主变") }),
                Node("qf", "breaker", new Dictionary<string, string> { ["interlock"] = Interlock },
                    new Dictionary<string, JsonElement> { ["label"] = ToJson("草稿1QF") })
            ]
        };

        using var response = await client.PostAsJsonAsync("/api/ai/chat", new
        {
            messages = new[] { new { role = "user", content = "Update both elements" } },
            screenId = "main",
            currentDraftScreen = Serialize(draft),
            selectedNodeIds = new[] { "qf", "T01" }
        }, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False(context.TryGetProperty("selectedNodeId", out _));
        Assert.False(context.TryGetProperty("selectedNode", out _));
        Assert.Equal(new[] { "qf", "T01" }, context.GetProperty("selectedNodeIds").EnumerateArray().Select(id => id.GetString()));
        var nodes = context.GetProperty("selectedNodes");
        Assert.Equal(2, nodes.GetArrayLength());
        for (var index = 0; index < 2; index++)
        {
            var expected = draft.Nodes[1 - index];
            Assert.Equal(expected.Id, nodes[index].GetProperty("nodeId").GetString());
            Assert.Equal(expected.Props["label"].GetString(), nodes[index].GetProperty("label").GetString());
            Assert.True(JsonElement.DeepEquals(Serialize(expected.TagBindings), nodes[index].GetProperty("tagBindings")));
        }
    }

    [Fact]
    public async Task SelectedNodeIdsIgnoreRepeatedMissingBlankAndAmbiguousIds()
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var draft = Screen with
        {
            Nodes = [Node("qf", "breaker"), Node("dup", "breaker"), Node("dup", "busbar"), Node("T01", "breaker")]
        };
        var context = await ReadScreenContextAsync(fixture, await store.ResolveAsync(null, Token), draft, "T01",
            selectedNodeIds: [null!, " ", "missing", "image", "dup", "t01", "qf", "qf"]);

        Assert.Equal("qf", context.GetProperty("selectedNodeId").GetString());
        Assert.Equal("qf", Assert.Single(context.GetProperty("selectedNodeIds").EnumerateArray()).GetString());
        var selected = Assert.Single(context.GetProperty("selectedNodes").EnumerateArray());
        Assert.Equal("qf", selected.GetProperty("nodeId").GetString());
        Assert.True(JsonElement.DeepEquals(context.GetProperty("selectedNode"), selected));
    }

    [Fact]
    public async Task EmptySelectedNodeIdsOverrideLegacySelection()
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var context = await ReadScreenContextAsync(fixture, await store.ResolveAsync(null, Token), null, "qf",
            selectedNodeIds: []);
        Assert.DoesNotContain("selectedNode", context.GetRawText(), StringComparison.Ordinal);
    }

    private static async Task<JsonElement> ReadScreenContextAsync(SampleProject fixture, AiConfig config,
        ScreenDefinition? draft, string? selectedNodeId, string[]? selectedNodeIds = null)
    {
        JsonElement context = default;
        using var handler = new ScriptedProvider(request =>
        {
            var messages = request.Body.GetProperty("messages");
            Assert.Equal("system", messages[0].GetProperty("role").GetString());
            context = ParseScreenContext(messages[0].GetProperty("content").GetString()!);
            return Reply("Ready.");
        });
        using var http = new HttpClient(handler);
        var agent = new HmiAgentService(new OpenAiChatClient(http));
        var response = await agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "Update the selected element")], "main", selectedNodeId,
                draft is null ? null : Serialize(draft), SelectedNodeIds: selectedNodeIds), Token);
        Assert.Equal("Ready.", response.Reply);
        Assert.Equal(1, handler.RequestCount);
        Assert.Equal(JsonValueKind.Object, context.ValueKind);
        return context;
    }

    private static JsonElement ParseScreenContext(string prompt)
    {
        const string marker = "Current screen context: ";
        var index = prompt.LastIndexOf(marker, StringComparison.Ordinal);
        Assert.True(index >= 0, "The prompt must include the current screen context.");
        using var document = JsonDocument.Parse(prompt[(index + marker.Length)..]);
        return document.RootElement.Clone();
    }

    [Fact]
    public async Task TagProposalsValidateUpsertsAndProtectSavedAndUnsavedBindings()
    {
        using var fixture = new SampleProject();
        var snapshot = fixture.Snapshot();
        var original = await File.ReadAllBytesAsync(fixture.PathFor("tags.json"), Token);
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var newTag = new TagDefinition("voltage", "Voltage", "float64", "ro", "sim");
        var renamed = snapshot.Tags.Data.Tags.Single(tag => tag.Id == Status) with { Name = "Switch feedback" };
        var healthy = await Propose(new { summary = "Upsert meter tag", upsertTags = new[] { newTag, renamed } });
        Assert.True(healthy.Valid);
        Assert.Equal(new[] { "voltage" }, healthy.Diff.AddedTags);
        Assert.Equal(new[] { Status }, healthy.Diff.ModifiedTags);
        Assert.Empty(healthy.Diff.RemovedTags);
        Assert.True(JsonElement.DeepEquals(snapshot.Tags.Json.GetProperty("devices"), healthy.TagsCatalog.GetProperty("devices")));

        var invalid = await Propose(new { summary = "Bad tag", upsertTags = new[] { newTag with { Access = "invalid" } } });
        Assert.False(invalid.Valid);
        Assert.Contains(invalid.Diagnostics, diagnostic => diagnostic.Code == "HMI001");

        var blocked = await Propose(new { summary = "Delete live binding", removeTagIds = new[] { Status } });
        Assert.False(blocked.Valid);
        Assert.Equal(new[] { Status }, blocked.Diff.RemovedTags);
        Assert.Contains(blocked.Diagnostics, diagnostic => diagnostic.Code == "HMI006" && diagnostic.Message.Contains("main/qf/status"));

        var newBinding = Screen with
        {
            Nodes = [.. Screen.Nodes, Node("draft-qf", "breaker", new Dictionary<string, string> { ["status"] = Interlock })]
        };
        var draftBlocked = await Propose(new { summary = "Delete draft binding", removeTagIds = new[] { Interlock } },
            Serialize(newBinding));
        Assert.False(draftBlocked.Valid);
        Assert.Contains(draftBlocked.Diagnostics, diagnostic => diagnostic.Code == "HMI006" &&
            diagnostic.Message.Contains("main/draft-qf/status"));
        var brokenLink = Screen with { Nodes = [Node("draft-equipment", "breaker-qf",
            new Dictionary<string, string> { ["status"] = Status }) with { EquipmentId = "missing" }] };
        var renamedWithBrokenDraft = await Propose(new { summary = "Rename with unresolved equipment",
            upsertTags = new[] { renamed } }, Serialize(brokenLink));
        Assert.False(renamedWithBrokenDraft.Valid);
        Assert.Contains(renamedWithBrokenDraft.Diagnostics, d => d.Code == "HMI_EQUIPMENT");
        Assert.Equal(original, await File.ReadAllBytesAsync(fixture.PathFor("tags.json"), Token));

        async Task<TagsProposal> Propose(object args, JsonElement? draft = null)
        {
            using var handler = new ScriptedProvider(
                request =>
                {
                    Assert.Null(request.Authorization);
                    return Call("propose", "propose_tags_patch", args);
                },
                request =>
                {
                    LastToolResult(request.Body, "propose");
                    return Reply("Prepared.");
                });
            using var http = new HttpClient(handler);
            var agent = new HmiAgentService(new OpenAiChatClient(http));
            var response = await agent.ChatAsync(config, snapshot, new([new("user", "Update tag catalog")],
                "main", CurrentDraftScreen: draft), Token);
            var proposal = Assert.IsType<TagsProposal>(response.TagsProposal);
            Assert.Equal(snapshot.Tags.Etag, proposal.BaseEtag);
            Assert.Equal(proposal.Valid, Assert.Single(response.ToolCalls).Ok);
            return proposal;
        }
    }

    [Fact]
    public async Task ToolBudgetCountsIndividualCallsAndRejectsUnknownTools()
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model", MaxToolSteps: 2), Token);
        using var handler = new ScriptedProvider(
            _ => Call("unknown", "unavailable", new { }),
            request =>
            {
                var unknown = LastToolResult(request.Body, "unknown");
                Assert.Equal("UNKNOWN_TOOL", unknown.GetProperty("data").GetProperty("code").GetString());
                return Calls(RawCall("allowed", "propose_screen_patch", Serialize(new { summary = "Review", screen = Screen }).GetRawText()),
                    RawCall("over-limit", "list_widgets", "{}"), RawCall("over-limit-2", "list_widgets", "{}"));
            });
        using var http = new HttpClient(handler);
        var agent = new HmiAgentService(new OpenAiChatClient(http));
        var result = await agent.ChatAsync(await store.ResolveAsync(null, Token), fixture.Snapshot(),
            new([new("user", "Read repeatedly")], "main"), Token);
        Assert.Equal(2, handler.RequestCount);
        Assert.Collection(result.ToolCalls,
            unknown => Assert.False(unknown.Ok),
            proposal => Assert.True(proposal.Ok));
        Assert.True(result.ScreenProposal?.Valid);
        Assert.Contains("上限", result.Reply);
    }

    [Theory]
    [InlineData("https://ai.test/v1", true)]
    [InlineData("HTTPS://AI.TEST:443/v1///", true)]
    [InlineData("https://other.test/v1", false)]
    [InlineData("https://ai.test:444/v1", false)]
    [InlineData("http://ai.test:443/v1", false)]
    [InlineData("https://ai.test/V1", false)]
    [InlineData("https://ai.test/v1/other", false)]
    public async Task ConfigSaveRetainsKeyOnlyForTheSameNormalizedEndpoint(string baseUrl, bool retainsKey)
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("https://ai.test/v1", Secret, "initial"), Token);

        var saved = await store.SaveAsync(new(baseUrl, ApiKey: " ", Model: "changed", Temperature: 0.4), Token);

        Assert.Equal(retainsKey, saved.HasApiKey);
        Assert.Equal("changed", saved.Model);
        Assert.Equal(0.4, saved.Temperature);
    }

    [Theory]
    [InlineData("projects")]
    [InlineData("PrOjEcTs")]
    [InlineData("projects/group")]
    [InlineData("projects/a/projects/b")]
    [InlineData("external")]
    public async Task DefaultConfigPathKeepsKeysOutsideProjectDirectories(string relativeParent)
    {
        using var workspace = new SampleProject();
        var parent = workspace.PathFor(relativeParent);
        var project = Directory.CreateDirectory(Path.Combine(parent, "sample")).FullName;
        using var store = new AiConfigStore(project + Path.DirectorySeparatorChar);
        await store.SaveAsync(new("https://ai.test/v1", Secret, "initial"), Token);

        var topSegment = relativeParent.Split('/')[0];
        var isWorkspaceProject = topSegment.Equals("projects", StringComparison.OrdinalIgnoreCase);
        var expected = isWorkspaceProject ? workspace.PathFor(".hmi-runtime/ai-config.json") :
            Path.Combine(parent, ".hmi-runtime", "sample-ai-config.json");
        Assert.True(File.Exists(expected));
        Assert.Empty(Directory.EnumerateFiles(isWorkspaceProject ? workspace.PathFor(topSegment) : project, "*ai-config.json",
            SearchOption.AllDirectories));

        if (isWorkspaceProject) return;
        var otherProject = Directory.CreateDirectory(Path.Combine(parent, "another-sample")).FullName;
        using var otherStore = new AiConfigStore(otherProject);
        Assert.False((await otherStore.GetMaskedView(Token)).Configured);
        await otherStore.SaveAsync(new("https://ai.test/v1", Model: "other"), Token);
        Assert.True(File.Exists(Path.Combine(parent, ".hmi-runtime", "another-sample-ai-config.json")));
        Assert.Equal("initial", (await store.GetMaskedView(Token)).Model);
    }

    [Fact]
    public async Task ConfigAndConnectionTestUseMaskedResponsesAndNeverPersistProbeOverrides()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartProviderAsync();
        var configPath = fixture.PathFor("private/ai.json");
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var empty = await GetConfig();
        Assert.False(empty.GetProperty("configured").GetBoolean());
        Assert.Equal(JsonValueKind.Null, empty.GetProperty("baseUrl").ValueKind);
        Assert.Equal(0.2, empty.GetProperty("temperature").GetDouble());
        Assert.Equal(8, empty.GetProperty("maxToolSteps").GetInt32());
        Assert.Equal(60, empty.GetProperty("timeoutSec").GetInt32());
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;
        var saved = await SaveConfig(new { baseUrl = address, model = "with-key", apiKey = Secret });
        Assert.True(saved.GetProperty("configured").GetBoolean());
        Assert.True(saved.GetProperty("hasApiKey").GetBoolean());
        Assert.Equal("****", saved.GetProperty("apiKeyMasked").GetString());
        Assert.True(JsonElement.DeepEquals(saved, await GetConfig()));
        Assert.True((await SaveConfig(new { apiKey = "" })).GetProperty("hasApiKey").GetBoolean());
        Assert.True((await SaveConfig(new { temperature = 0.4 })).GetProperty("hasApiKey").GetBoolean());
        Assert.True(File.Exists(configPath));
        Assert.False(File.Exists(fixture.PathFor(".hmi-runtime/ai-config.json")));
        Assert.False(File.Exists(Path.Combine(Path.GetDirectoryName(fixture.Root)!, ".hmi-runtime",
            Path.GetFileName(fixture.Root) + "-ai-config.json")));
        Assert.Empty(Directory.GetFiles(Path.GetDirectoryName(configPath)!, "*.tmp"));

        foreach (var bad in new object[]
        {
            new { baseUrl = "file:///etc/passwd" }, new { baseUrl = "ftp://host/path" },
            new { baseUrl = "https://" }, new { baseUrl = "https://host\t/path" },
            new { baseUrl = "https://host:99999" }, new { temperature = 2.1 },
            new { maxToolSteps = 13 }, new { timeoutSec = 9 }, new { model = " " }
        })
        {
            using var rejected = await client.PutAsJsonAsync("/api/ai/config", bad, Token);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equal("INVALID_AI_CONFIG", (await ReadJson(rejected)).GetProperty("code").GetString());
        }

        using (var probe = await client.PostAsync("/api/ai/test", null, Token))
        {
            var result = await CheckProbe(probe, true, 200);
            Assert.Equal("with-key", result.GetProperty("model").GetString());
        }
        foreach (var (model, status) in new[] { ("reject", 429), ("non-json", 200) })
        {
            using var probe = await client.PostAsJsonAsync("/api/ai/test", new { model }, Token);
            var result = await CheckProbe(probe, false, status);
            Assert.Equal(model, result.GetProperty("model").GetString());
        }
        Assert.Equal("with-key", (await GetConfig()).GetProperty("model").GetString());

        var cleared = await SaveConfig(new { model = "no-key", clearApiKey = true, apiKey = Secret });
        Assert.False(cleared.GetProperty("hasApiKey").GetBoolean());
        Assert.Equal(JsonValueKind.Null, cleared.GetProperty("apiKeyMasked").ValueKind);
        Assert.DoesNotContain(Secret, await File.ReadAllTextAsync(configPath, Token));
        using (var probe = await client.PostAsync("/api/ai/test", null, Token))
            await CheckProbe(probe, true, 200);

        async Task<JsonElement> GetConfig()
        {
            using var response = await client.GetAsync("/api/ai/config", Token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            return await CheckMasked(response);
        }

        async Task<JsonElement> SaveConfig(object value)
        {
            using var response = await client.PutAsJsonAsync("/api/ai/config", value, Token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return await CheckMasked(response);
        }
    }

    [Fact]
    public async Task ChangingProviderEndpointDoesNotForwardTheSavedKey()
    {
        using var fixture = new SampleProject();
        await using var originalProvider = await StartProviderAsync();
        var newProviderRequests = 0;
        await using var newProvider = await StartProviderAsync(_ =>
        {
            Interlocked.Increment(ref newProviderRequests);
            return new { role = "assistant", content = "OK" };
        });
        var configPath = fixture.PathFor("ai.json");
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var originalUrl = new Uri(originalProvider.Address, "/v1").AbsoluteUri;
        var newUrl = new Uri(newProvider.Address, "/v1").AbsoluteUri;

        using var create = await client.PutAsJsonAsync("/api/ai/config",
            new { baseUrl = originalUrl, model = "with-key", apiKey = Secret }, Token);
        Assert.Equal(HttpStatusCode.OK, create.StatusCode);
        using var edit = await client.PutAsJsonAsync("/api/ai/config", new { model = "updated", temperature = 0.4 }, Token);
        Assert.Equal(HttpStatusCode.OK, edit.StatusCode);
        var saved = await CheckMasked(edit);
        Assert.True(saved.GetProperty("hasApiKey").GetBoolean());
        Assert.Equal("updated", saved.GetProperty("model").GetString());
        Assert.Equal(0.4, saved.GetProperty("temperature").GetDouble());

        // The local provider returns 401 if the no-key request carries Authorization.
        var switchEndpoint = new { baseUrl = newUrl, model = "no-key" };
        using var temporaryProbe = await client.PostAsJsonAsync("/api/ai/test", switchEndpoint, Token);
        await CheckProbe(temporaryProbe, true, 200);
        Assert.Equal(1, Volatile.Read(ref newProviderRequests));
        using var get = await client.GetAsync("/api/ai/config", Token);
        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        Assert.True(JsonElement.DeepEquals(saved, await CheckMasked(get)));
        using var originalProbe = await client.PostAsync("/api/ai/test", null, Token);
        await CheckProbe(originalProbe, true, 200);

        using var update = await client.PutAsJsonAsync("/api/ai/config", switchEndpoint, Token);
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var updated = await CheckMasked(update);
        Assert.Equal(newUrl, updated.GetProperty("baseUrl").GetString());
        Assert.False(updated.GetProperty("hasApiKey").GetBoolean());
        Assert.DoesNotContain(Secret, await File.ReadAllTextAsync(configPath, Token));
        using var updatedProbe = await client.PostAsync("/api/ai/test", null, Token);
        await CheckProbe(updatedProbe, true, 200);
        Assert.Equal(2, Volatile.Read(ref newProviderRequests));
    }

    [Theory]
    [InlineData("""{"query":"\uD800"}""")]
    [InlineData("""{"\uD800":"value"}""")]
    public async Task MalformedUnicodeToolArgumentsReturnStructuredError(string arguments)
    {
        using var fixture = new SampleProject();
        await using var provider = await StartProviderAsync(request =>
        {
            if (request.GetProperty("messages").GetArrayLength() == 2)
                return new { role = "assistant", tool_calls = new[] { RawCall("bad-unicode", "list_tags", arguments) } };
            var result = LastToolResult(request, "bad-unicode");
            Assert.False(result.GetProperty("ok").GetBoolean());
            Assert.Equal("INVALID_TOOL_ARGUMENTS", result.GetProperty("data").GetProperty("code").GetString());
            return new { role = "assistant", content = "Handled." };
        });
        await using var app = await StartConfiguredChat(fixture, provider);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/chat", new AiChatRequest(
            [new("user", "List the tags.")], "main"), Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await CheckMasked(response);
        Assert.Equal("Handled.", result.GetProperty("reply").GetString());
        var trace = Assert.Single(result.GetProperty("toolCalls").EnumerateArray());
        Assert.Equal("list_tags", trace.GetProperty("name").GetString());
        Assert.False(trace.GetProperty("ok").GetBoolean());
    }

    [Fact]
    public async Task ScreenProposalCanOnlyTargetTheRequestScreen()
    {
        using var fixture = new SampleProject();
        const string otherFile = "screens/other.json";
        var other = Screen with { Id = "other", Title = "Other" };
        fixture.Save(otherFile, other);
        fixture.Edit("project.json", json => json["screens"]!.AsArray().Add(new JsonObject
        {
            ["id"] = other.Id, ["title"] = other.Title, ["file"] = otherFile
        }));
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        Assert.Contains(other.Id, load.Snapshot!.Screens.Keys);
        var arguments = Serialize(new { summary = "Modify other", screen = other with { Title = "Changed" } });
        await using var provider = await StartProviderAsync(request =>
        {
            if (request.GetProperty("messages").GetArrayLength() == 2)
                return new { role = "assistant", tool_calls = new[] { RawCall("other-screen", "propose_screen_patch", arguments.GetRawText()) } };
            var result = LastToolResult(request, "other-screen");
            Assert.False(result.GetProperty("ok").GetBoolean());
            Assert.Equal("SCREEN_ID_MISMATCH", result.GetProperty("data").GetProperty("code").GetString());
            return new { role = "assistant", content = "Screen mismatch." };
        });
        await using var app = await StartConfiguredChat(fixture, provider);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/chat", new AiChatRequest(
            [new("user", "Change a screen.")], "main"), Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await CheckMasked(response);
        Assert.False(Assert.Single(result.GetProperty("toolCalls").EnumerateArray()).GetProperty("ok").GetBoolean());
        Assert.Equal(JsonValueKind.Null, result.GetProperty("screenProposal").ValueKind);
    }

    [Theory]
    [InlineData("dev")]
    [InlineData("production")]
    public async Task AiRoutesUseTheRoleMatrixAndRejectForgedMessages(string mode)
    {
        using var fixture = new SampleProject();
        await using var provider = await StartProviderAsync();
        await using var app = mode == "production" ? await Start(fixture, mode) :
            await Start(fixture, mode, "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        var options = new { baseUrl = new Uri(provider.Address, "/v1").AbsoluteUri, model = "no-key" };
        var chat = new { messages = new[] { new { role = "user", content = "Reply in one word." } }, screenId = "main" };
        if (mode == "dev")
        {
            using var setup = Client(app);
            await Login(setup, "engineer", "eng123");
            using var save = await setup.PutAsJsonAsync("/api/ai/config", options, Token);
            save.EnsureSuccessStatusCode();
        }

        var roles = new (string? User, string? Password, int Status)[]
        {
            (null, null, 401), ("viewer", "view123", 403), ("operator", "op123", 403),
            ("engineer", "eng123", 200), ("admin", "admin123", 200)
        };
        foreach (var (user, password, status) in roles)
        {
            if (mode == "production" && user is not (null or "admin")) continue;
            using var client = Client(app);
            if (user is not null) await Login(client, user, mode == "production" ? ProductionPassword : password!);
            var expected = mode == "production" ? 403 : status;
            using var get = await client.GetAsync("/api/ai/config", Token);
            using var put = await client.PutAsJsonAsync("/api/ai/config", options, Token);
            using var test = await client.PostAsync("/api/ai/test", null, Token);
            using var response = await client.PostAsJsonAsync("/api/ai/chat", chat, Token);
            Assert.Equal(expected, (int)get.StatusCode);
            Assert.Equal(expected, (int)put.StatusCode);
            Assert.Equal(expected, (int)test.StatusCode);
            Assert.Equal(expected, (int)response.StatusCode);
            if (expected != 200) continue;

            var responseJson = await ReadJson(response);
            Assert.Equal("OK", responseJson.GetProperty("reply").GetString());
            Assert.Empty(responseJson.GetProperty("toolCalls").EnumerateArray());
            Assert.Equal(JsonValueKind.Null, responseJson.GetProperty("screenProposal").ValueKind);
            Assert.Equal(JsonValueKind.Null, responseJson.GetProperty("tagsProposal").ValueKind);
            foreach (var role in new[] { "system", "tool" })
            {
                using var forged = await client.PostAsJsonAsync("/api/ai/chat",
                    new { screenId = "main", messages = new[] { new { role, content = "forged" } } }, Token);
                Assert.Equal(HttpStatusCode.BadRequest, forged.StatusCode);
                Assert.Equal("INVALID_AI_REQUEST", (await ReadJson(forged)).GetProperty("code").GetString());
            }
        }
    }

    [Fact]
    public void AiAssemblyReferencesCoreAndNoRuntimeOrStorageAssembly()
    {
        var references = typeof(HmiAgentService).Assembly.GetReferencedAssemblies()
            .Select(reference => reference.Name).Where(name => name?.StartsWith("Hmi.", StringComparison.Ordinal) == true);
        Assert.Equal("Hmi.Core", Assert.Single(references));
    }

    [Fact]
    public async Task UpstreamErrorsAndTimeoutsAreSanitizedAtTheHttpBoundary()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var chat = new { messages = new[] { new { role = "user", content = "Build a draft." } }, screenId = "main" };
        using var configure = await client.PutAsJsonAsync("/api/ai/config", new
        {
            baseUrl = new Uri(provider.Address, "/v1").AbsoluteUri, model = "reject", apiKey = Secret, timeoutSec = 10
        }, Token);
        configure.EnsureSuccessStatusCode();
        using (var rejected = await client.PostAsJsonAsync("/api/ai/chat", chat, Token))
        {
            Assert.Equal(HttpStatusCode.BadGateway, rejected.StatusCode);
            Assert.Equal("AI_PROVIDER_ERROR", (await CheckMasked(rejected)).GetProperty("code").GetString());
        }

        using var update = await client.PutAsJsonAsync("/api/ai/config", new { model = "stall" }, Token);
        update.EnsureSuccessStatusCode();
        var probeTask = client.PostAsync("/api/ai/test", null, Token);
        var chatTask = client.PostAsJsonAsync("/api/ai/chat", chat, Token);
        await Task.WhenAll(probeTask, chatTask);
        using var probe = await probeTask;
        using var timedOut = await chatTask;
        Assert.Equal(HttpStatusCode.OK, probe.StatusCode);
        var probeResult = await CheckMasked(probe);
        Assert.False(probeResult.GetProperty("ok").GetBoolean());
        Assert.Equal(JsonValueKind.Null, probeResult.GetProperty("statusCode").ValueKind);
        Assert.Equal(HttpStatusCode.GatewayTimeout, timedOut.StatusCode);
        Assert.Equal("AI_TIMEOUT", (await CheckMasked(timedOut)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task SelectedModelOverridesEveryProviderStepOnlyForThatRequest()
    {
        using var fixture = new SampleProject();
        var configPath = fixture.PathFor("ai.json");
        using var store = new AiConfigStore(fixture.Root, configPath);
        await store.SaveAsync(new("http://ai.test", Secret, "saved-model"), Token);
        var savedBytes = await File.ReadAllBytesAsync(configPath, Token);
        var config = await store.ResolveAsync(null, Token);
        var models = new List<string?>();
        using var handler = new ScriptedProvider(
            request =>
            {
                models.Add(request.Body.GetProperty("model").GetString());
                Assert.Equal("Bearer " + Secret, request.Authorization);
                return Call("read", "get_screen", new { screenId = "main" });
            },
            request =>
            {
                models.Add(request.Body.GetProperty("model").GetString());
                return Reply("Selected model done.");
            });
        var agent = new HmiAgentService(new OpenAiChatClient(new HttpClient(handler)));

        var response = await agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "Use the selected model")], "main", Model: "  selected-model  "), Token);

        Assert.Equal(new string?[] { "selected-model", "selected-model" }, models);
        Assert.Equal("Selected model done.", response.Reply);
        Assert.Equal(savedBytes, await File.ReadAllBytesAsync(configPath, Token));
        Assert.Equal("saved-model", (await store.GetMaskedView(Token)).Model);

        using var savedHandler = new ScriptedProvider(request =>
        {
            Assert.Equal("saved-model", request.Body.GetProperty("model").GetString());
            return Reply("Saved model done.");
        });
        var second = await new HmiAgentService(new OpenAiChatClient(new HttpClient(savedHandler))).ChatAsync(
            await store.ResolveAsync(null, Token), fixture.Snapshot(),
            new([new("user", "Use the saved model")], "main"), Token);
        Assert.Equal("Saved model done.", second.Reply);
        Assert.Equal(1, savedHandler.RequestCount);
        Assert.Equal(savedBytes, await File.ReadAllBytesAsync(configPath, Token));
    }

    [Fact]
    public async Task ChatRouteAcceptsModelAndAttachmentsWithoutChangingSavedConfiguration()
    {
        using var fixture = new SampleProject();
        var bodies = new List<JsonElement>();
        await using var provider = await StartProviderAsync(body =>
        {
            bodies.Add(body.Clone());
            return new { role = "assistant", content = "Attachment accepted." };
        });
        var configPath = fixture.PathFor("ai.json");
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;
        using (var store = new AiConfigStore(fixture.Root, configPath))
            await store.SaveAsync(new(address, Secret, "saved-model"), Token);
        var savedBytes = await File.ReadAllBytesAsync(configPath, Token);
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        const string encoded = "iVBORw0KGgo=";

        using (var response = await client.PostAsJsonAsync("/api/ai/chat", new
               {
                   messages = new[] { new { role = "user", content = "Describe it" } },
                   screenId = "main",
                   model = "picked-model",
                   attachments = new[] { new { name = "shot.png", mediaType = "image/png", dataBase64 = encoded } }
               }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("Attachment accepted.", (await ReadJson(response)).GetProperty("reply").GetString());
        }

        var first = Assert.Single(bodies);
        Assert.Equal("picked-model", first.GetProperty("model").GetString());
        var parts = first.GetProperty("messages")[1].GetProperty("content").EnumerateArray().ToArray();
        Assert.Equal(2, parts.Length);
        Assert.Equal("Describe it", parts[0].GetProperty("text").GetString());
        Assert.Equal("image_url", parts[1].GetProperty("type").GetString());
        Assert.Equal("data:image/png;base64," + encoded,
            parts[1].GetProperty("image_url").GetProperty("url").GetString());
        Assert.Equal(savedBytes, await File.ReadAllBytesAsync(configPath, Token));
        using (var config = await client.GetAsync("/api/ai/config", Token))
            Assert.Equal("saved-model", (await ReadJson(config)).GetProperty("model").GetString());

        using (var response = await client.PostAsJsonAsync("/api/ai/chat", new
               {
                   messages = new[] { new { role = "user", content = "Now without a pick" } }, screenId = "main"
               }, Token))
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(2, bodies.Count);
        Assert.Equal("saved-model", bodies[1].GetProperty("model").GetString());
    }

    [Fact]
    public async Task AttachmentsAreSentOnceOnlyWithTheFinalUserMessage()
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        const string png = "iVBORw0KGgo=";
        const string pdf = "JVBERi0xLjQ=";
        const string csv = "id,name\n1,foo";
        var attachments = new[]
        {
            new AiChatAttachment("shot.png", "image/png", png),
            new AiChatAttachment("report.pdf", "application/pdf", pdf),
            new AiChatAttachment("data.csv", "text/csv", Convert.ToBase64String(Encoding.UTF8.GetBytes(csv)))
        };
        var filesBefore = Directory.GetFiles(fixture.Root, "*", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal).ToArray();
        using var handler = new ScriptedProvider(
            request =>
            {
                AssertAttachmentHistory(request.Body, png, pdf, csv);
                return Call("read", "get_screen", new { screenId = "main" });
            },
            request =>
            {
                var messages = request.Body.GetProperty("messages");
                AssertAttachmentHistory(request.Body, png, pdf, csv);
                Assert.Equal(6, messages.GetArrayLength());
                Assert.Equal("assistant", messages[4].GetProperty("role").GetString());
                Assert.Equal("tool", messages[5].GetProperty("role").GetString());
                Assert.Equal(JsonValueKind.String, messages[5].GetProperty("content").ValueKind);
                return Reply("Reviewed attachments.");
            });
        var agent = new HmiAgentService(new OpenAiChatClient(new HttpClient(handler)));

        var response = await agent.ChatAsync(config, fixture.Snapshot(), new(
            [new("user", "First question"), new("assistant", "First answer"), new("user", "Second question")],
            "main", Attachments: attachments), Token);

        Assert.Equal("Reviewed attachments.", response.Reply);
        Assert.Equal(2, handler.RequestCount);
        Assert.Equal(filesBefore, Directory.GetFiles(fixture.Root, "*", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal).ToArray());

        static void AssertAttachmentHistory(JsonElement body, string png, string pdf, string csv)
        {
            var messages = body.GetProperty("messages");
            Assert.True(messages.GetArrayLength() >= 4);
            var system = messages[0];
            Assert.Equal("system", system.GetProperty("role").GetString());
            Assert.Equal(JsonValueKind.String, system.GetProperty("content").ValueKind);
            Assert.DoesNotContain(csv, system.GetProperty("content").GetString(), StringComparison.Ordinal);
            Assert.Equal("First question", messages[1].GetProperty("content").GetString());
            Assert.Equal(JsonValueKind.String, messages[1].GetProperty("content").ValueKind);
            Assert.Equal(JsonValueKind.String, messages[2].GetProperty("content").ValueKind);

            var parts = messages[3].GetProperty("content").EnumerateArray().ToArray();
            Assert.Equal(4, parts.Length);
            Assert.Equal("text", parts[0].GetProperty("type").GetString());
            Assert.Equal("Second question", parts[0].GetProperty("text").GetString());
            Assert.Equal("data:image/png;base64," + png,
                parts[1].GetProperty("image_url").GetProperty("url").GetString());
            Assert.Equal("report.pdf", parts[2].GetProperty("file").GetProperty("filename").GetString());
            Assert.Equal("data:application/pdf;base64," + pdf,
                parts[2].GetProperty("file").GetProperty("file_data").GetString());
            Assert.Equal("File: data.csv\n" + csv, parts[3].GetProperty("text").GetString());
            Assert.Equal(JsonValueKind.Array, messages[3].GetProperty("content").ValueKind);
            for (var index = 4; index < messages.GetArrayLength(); index++)
            {
                Assert.NotEqual(JsonValueKind.Array, messages[index].TryGetProperty("content", out var content)
                    ? content.ValueKind : JsonValueKind.Null);
            }
            var raw = body.GetRawText();
            Assert.Equal(1, Occurrences(raw, "data:image/png;base64," + png));
            Assert.Equal(1, Occurrences(raw, "data:application/pdf;base64," + pdf));
            Assert.Equal(1, Occurrences(raw, "id,name\\n1,foo"));
        }

        static int Occurrences(string text, string value)
        {
            var count = 0;
            for (var index = text.IndexOf(value, StringComparison.Ordinal); index >= 0;
                 index = text.IndexOf(value, index + value.Length, StringComparison.Ordinal)) count++;
            return count;
        }
    }

    [Fact]
    public async Task OnlyAttachmentsIsAllowedAndStillRequiresAFinalUserMessage()
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var attachment = new AiChatAttachment("shot.png", "image/png", "iVBORw0KGgo=");
        using var handler = new ScriptedProvider(request =>
        {
            var messages = request.Body.GetProperty("messages");
            var parts = messages[messages.GetArrayLength() - 1].GetProperty("content")
                .EnumerateArray().ToArray();
            var image = Assert.Single(parts);
            Assert.Equal("image_url", image.GetProperty("type").GetString());
            return Reply("Image received.");
        });
        var agent = new HmiAgentService(new OpenAiChatClient(new HttpClient(handler)));

        var response = await agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "")], "main", Attachments: [attachment]), Token);
        Assert.Equal("Image received.", response.Reply);
        Assert.Equal(1, handler.RequestCount);

        await Assert.ThrowsAsync<AiChatInputException>(() => agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "  ")], "main"), Token));
        await Assert.ThrowsAsync<AiChatInputException>(() => agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "Question"), new("assistant", "Answer")], "main",
                Attachments: [attachment]), Token));
        Assert.Equal(1, handler.RequestCount);
    }

    [Theory]
    [InlineData("shot.png", "image/png", "image_url")]
    [InlineData("SHOT.PNG", "image/png", "image_url")]
    [InlineData("shot.jpg", "image/jpeg", "image_url")]
    [InlineData("shot.jpeg", "image/jpeg", "image_url")]
    [InlineData("shot.webp", "image/webp", "image_url")]
    [InlineData("report.pdf", "application/pdf", "file")]
    [InlineData("notes.txt", "text/plain", "text")]
    [InlineData("notes.md", "text/markdown", "text")]
    [InlineData("data.csv", "text/csv", "text")]
    [InlineData("data.json", "application/json", "text")]
    [InlineData("trace.log", "text/plain", "text")]
    public async Task SupportedAttachmentExtensionsUseTheirCanonicalWireFormat(string fileName,
        string mediaType, string partType)
    {
        using var fixture = new SampleProject();
        using var store = new AiConfigStore(fixture.Root, fixture.PathFor("ai.json"));
        await store.SaveAsync(new("http://ai.test", Model: "fixture-model"), Token);
        var config = await store.ResolveAsync(null, Token);
        var encoded = mediaType switch
        {
            "image/png" => "iVBORw0KGgo=",
            "image/jpeg" => Convert.ToBase64String([0xFF, 0xD8, 0xFF, 0xE0]),
            "image/webp" => Convert.ToBase64String("RIFF\x04\0\0\0WEBP"u8),
            "application/pdf" => Convert.ToBase64String("%PDF-1.4"u8),
            _ => Convert.ToBase64String("hello"u8)
        };
        using var handler = new ScriptedProvider(request =>
        {
            var parts = request.Body.GetProperty("messages")[1].GetProperty("content")
                .EnumerateArray().ToArray();
            Assert.Equal(2, parts.Length);
            Assert.Equal("text", parts[0].GetProperty("type").GetString());
            Assert.Equal("See file", parts[0].GetProperty("text").GetString());
            var part = parts[1];
            Assert.Equal(partType, part.GetProperty("type").GetString());
            switch (partType)
            {
                case "image_url":
                    Assert.Equal($"data:{mediaType};base64,{encoded}",
                        part.GetProperty("image_url").GetProperty("url").GetString());
                    break;
                case "file":
                    Assert.Equal(fileName, part.GetProperty("file").GetProperty("filename").GetString());
                    Assert.Equal($"data:{mediaType};base64,{encoded}",
                        part.GetProperty("file").GetProperty("file_data").GetString());
                    break;
                default:
                    Assert.Equal($"File: {fileName}\nhello", part.GetProperty("text").GetString());
                    break;
            }
            return Reply("OK");
        });
        var agent = new HmiAgentService(new OpenAiChatClient(new HttpClient(handler)));

        var response = await agent.ChatAsync(config, fixture.Snapshot(),
            new([new("user", "See file")], "main",
                Attachments: [new AiChatAttachment(fileName, mediaType, encoded)]), Token);
        Assert.Equal("OK", response.Reply);
        Assert.Equal(1, handler.RequestCount);
    }

    [Fact]
    public async Task InvalidModelAndAttachmentRequestsAreRejectedBeforeTheProvider()
    {
        using var fixture = new SampleProject();
        var providerCalls = 0;
        await using var provider = await StartProviderAsync(_ =>
        {
            Interlocked.Increment(ref providerCalls);
            return new { role = "assistant", content = "OK" };
        });
        await using var app = await StartConfiguredChat(fixture, provider);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        const string png = "iVBORw0KGgo=";
        var user = new { role = "user", content = "Question" };
        var assistant = new { role = "assistant", content = "Answer" };
        var pngPart = new { name = "shot.png", mediaType = "image/png", dataBase64 = png };
        var oversized = Convert.ToBase64String(new byte[5 * 1024 * 1024 + 1]);
        var largeText = Convert.ToBase64String(Encoding.UTF8.GetBytes(new string('a', 256 * 1024 + 1)));
        var invalidUtf8 = Convert.ToBase64String(new byte[] { 0x2E, 0xFF, 0x2E });
        var largePng = new byte[3_670_016];
        Convert.FromBase64String(png).CopyTo(largePng, 0);
        var totalPiece = Convert.ToBase64String(largePng);

        var cases = new (string Label, object Body, string Expected)[]
        {
            ("too many", new { messages = new[] { user }, screenId = "main", attachments = Enumerable.Range(0, 5)
                .Select(_ => pngPart).ToArray() }, "at most 4"),
            ("missing name", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { mediaType = "image/png", dataBase64 = png } } }, ".name is required"),
            ("missing media type", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.png", dataBase64 = png } } }, "mediaType is required"),
            ("path name", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "../shot.png", mediaType = "image/png", dataBase64 = png } } },
                "plain file name"),
            ("unsupported extension", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.gif", mediaType = "image/gif", dataBase64 = png } } },
                "must end with one of"),
            ("mislabelled file", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.pdf", mediaType = "application/pdf", dataBase64 = png } } },
                "content does not match"),
            ("media type mismatch", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.png", mediaType = "application/pdf", dataBase64 = png } } },
                "mediaType must be"),
            ("data url prefix", new { messages = new[] { user }, screenId = "main",
                attachments = new object[]
                    { new { name = "shot.png", mediaType = "image/png", dataBase64 = "data:image/png;base64," + png } } },
                "Base64"),
            ("base64 whitespace", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.png", mediaType = "image/png", dataBase64 = "iVBO Rw0K" } } },
                "Base64"),
            ("invalid base64", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.png", mediaType = "image/png", dataBase64 = "%%%=" } } },
                "Base64"),
            ("empty content", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "shot.png", mediaType = "image/png", dataBase64 = "" } } },
                "required"),
            ("oversized file", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "big.png", mediaType = "image/png", dataBase64 = oversized } } },
                "5 MiB"),
            ("oversized text", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "big.txt", mediaType = "text/plain", dataBase64 = largeText } } },
                "256 KiB"),
            ("invalid utf8 text", new { messages = new[] { user }, screenId = "main",
                attachments = new object[] { new { name = "bad.txt", mediaType = "text/plain", dataBase64 = invalidUtf8 } } },
                "UTF-8"),
            ("oversized total", new { messages = new[] { user }, screenId = "main", attachments = new object[]
            {
                new { name = "a.png", mediaType = "image/png", dataBase64 = totalPiece },
                new { name = "b.png", mediaType = "image/png", dataBase64 = totalPiece },
                new { name = "c.png", mediaType = "image/png", dataBase64 = totalPiece }
            } }, "10 MiB"),
            ("attachment after assistant", new { messages = new object[] { user, assistant }, screenId = "main",
                attachments = new object[] { pngPart } }, "final user message"),
            ("null attachment", new { messages = new[] { user }, screenId = "main",
                attachments = new object?[] { null } }, "must be an object"),
            ("blank model", new { messages = new[] { user }, screenId = "main", model = "   " }, "must not be blank"),
            ("control character model", new { messages = new[] { user }, screenId = "main", model = "bad\nmodel" },
                "control characters")
        };

        foreach (var (label, body, expected) in cases)
        {
            using var response = await client.PostAsJsonAsync("/api/ai/chat", body, Token);
            Assert.True(response.StatusCode == HttpStatusCode.BadRequest, label);
            var error = await ReadJson(response);
            Assert.True(error.GetProperty("code").GetString() == "INVALID_AI_REQUEST", label);
            Assert.Contains(expected, error.GetProperty("message").GetString()!, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(0, Volatile.Read(ref providerCalls));
        }
    }

    private static async Task<RunningApp> StartConfiguredChat(SampleProject fixture, RunningApp provider)
    {
        var configPath = fixture.PathFor("ai.json");
        using var store = new AiConfigStore(fixture.Root, configPath);
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;
        await store.SaveAsync(new(address, Secret, "with-key"), Token);
        return await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
    }

    private static async Task<JsonElement> CheckProbe(HttpResponseMessage response, bool ok, int status)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await CheckMasked(response);
        Assert.Equal(ok, result.GetProperty("ok").GetBoolean());
        Assert.Equal(status, result.GetProperty("statusCode").GetInt32());
        Assert.True(result.GetProperty("latencyMs").GetInt64() >= 0);
        Assert.False(string.IsNullOrWhiteSpace(result.GetProperty("message").GetString()));
        return result;
    }

    private static async Task<JsonElement> CheckMasked(HttpResponseMessage response)
    {
        var result = await ReadJson(response);
        Assert.False(result.TryGetProperty("apiKey", out _));
        Assert.DoesNotContain(Secret, result.GetRawText());
        return result;
    }

    private static async Task<RunningApp> StartProviderAsync(Func<JsonElement, object>? complete = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        app.MapPost("/v1/chat/completions", async (HttpContext context) =>
        {
            using var payload = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            var body = payload.RootElement;
            var model = body.GetProperty("model").GetString();
            var expectedHeader = model == "no-key" ? "" : "Bearer " + Secret;
            if (context.Request.Headers.Authorization.ToString() != expectedHeader ||
                (model == "no-key" && context.Request.Headers.ContainsKey("Authorization")))
                return Results.StatusCode(401);
            if (body.TryGetProperty("max_tokens", out var maxTokens) && maxTokens.GetInt32() != 16)
                return Results.StatusCode(400);
            if (model == "reject") return Results.Text(Secret, statusCode: 429);
            if (model == "non-json") return Results.Text(Secret);
            if (model == "stall")
                await Task.Delay(Timeout.InfiniteTimeSpan, context.RequestAborted);
            var message = complete?.Invoke(body) ?? new { role = "assistant", content = "OK" };
            return Results.Json(CompletionBody(message));
        });
        try
        {
            await app.StartAsync(Token);
            return new(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static JsonElement LastToolResult(JsonElement payload, string id)
    {
        var messages = payload.GetProperty("messages");
        var tool = messages[messages.GetArrayLength() - 1];
        Assert.Equal("tool", tool.GetProperty("role").GetString());
        Assert.Equal(id, tool.GetProperty("tool_call_id").GetString());
        var assistant = messages[messages.GetArrayLength() - 2];
        Assert.Equal("assistant", assistant.GetProperty("role").GetString());
        Assert.Equal(id, assistant.GetProperty("tool_calls")[0].GetProperty("id").GetString());
        using var result = JsonDocument.Parse(tool.GetProperty("content").GetString()!);
        return result.RootElement.Clone();
    }

    private static HttpResponseMessage Calls(params object[] calls) =>
        Completion(new { role = "assistant", content = (string?)null, tool_calls = calls });
    private static HttpResponseMessage Reply(string text) => Completion(new { role = "assistant", content = text });
    private static HttpResponseMessage Call(string id, string name, object args) =>
        Calls(RawCall(id, name, Serialize(args).GetRawText()));
    private static object RawCall(string id, string name, string arguments) =>
        new { id, type = "function", function = new { name, arguments } };
    private static HttpResponseMessage Completion(object message) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(JsonSerializer.Serialize(CompletionBody(message)),
            Encoding.UTF8, "application/json")
    };
    private static object CompletionBody(object message) => new { choices = new[] { new { message } } };

    private static JsonElement Serialize<T>(T value) => JsonSerializer.SerializeToElement(value, HmiJson.Options);
    private sealed record ProviderRequest(Uri Url, string? Authorization, JsonElement Body);

    private sealed class ScriptedProvider(params Func<ProviderRequest, HttpResponseMessage>[] script) : HttpMessageHandler
    {
        public int RequestCount { get; private set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var index = RequestCount++;
            Assert.True(index < script.Length, "The agent exceeded the scripted request count.");
            Assert.Equal(HttpMethod.Post, request.Method);
            using var document = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken));
            return script[index](new(request.RequestUri!, request.Headers.Authorization?.ToString(), document.RootElement));
        }
    }
}
