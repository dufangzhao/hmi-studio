using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ConnectionPointsTests
{
    private const string ValidPoints = """[{"id":"p1","side":"top","offset":0.25},{"id":"p2","side":"top","offset":0.75}]""";
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("equipment-image", "terminal", "deenergized")]
    [InlineData("state-equipment", "terminal", "deenergized")]
    [InlineData("equipment-image", "conductor", "energized")]
    [InlineData("equipment-image", "none", null)]
    public void ValidCustomPortsKeepExistingRoleAndIdentity(string widgetId, string role, string? secondPortState)
    {
        using var fixture = new SampleProject();
        SaveCustomScreen(fixture, ValidPoints, widgetId, role);
        var project = fixture.Snapshot();
        Assert.Empty(ProjectValidator.Validate(project).Diagnostics);
        var topology = new TopologySolver().Solve(project.Screens["main"].Data, project.Widgets.Data,
            new Dictionary<string, TagRuntimeValue>());

        if (secondPortState is null)
        {
            Assert.DoesNotContain("image:p1", topology.Ports.Keys);
            Assert.DoesNotContain("image:p2", topology.Ports.Keys);
        }
        else
        {
            Assert.Equal("energized", topology.Ports["image:p1"]);
            Assert.Equal(secondPortState, topology.Ports["image:p2"]);
            Assert.Equal(secondPortState, topology.Ports["bus:p1"]);
            Assert.DoesNotContain("image:in", topology.Ports.Keys);
        }
    }

    [Theory]
    [InlineData("null", "HMI001", "")]
    [InlineData("{}", "HMI001", "")]
    [InlineData("""[{"id":"p1","side":"top"}]""", "HMI001", "/0")]
    [InlineData("""[{"id":"p1","side":"top","offset":0,"electrical":false}]""", "HMI001", "/0")]
    [InlineData("""[{"id":"p01","side":"top","offset":0}]""", "HMI001", "/0/id")]
    [InlineData("""[{"id":"p1\n","side":"top","offset":0}]""", "HMI001", "/0/id")]
    [InlineData("""[{"id":"p1","side":"north","offset":0}]""", "HMI001", "/0/side")]
    [InlineData("""[{"id":"p1","side":"top","offset":"0.5"}]""", "HMI001", "/0/offset")]
    [InlineData("""[{"id":"p1","side":"top","offset":1.1}]""", "HMI001", "/0/offset")]
    [InlineData("""[{"id":"p1","side":"top","offset":1e400}]""", "HMI001", "/0/offset")]
    [InlineData("""[{"id":"p1","side":"top","offset":0.5},{"id":"p1","side":"bottom","offset":0.5}]""", "HMI003", "/1/id")]
    [InlineData("""[{"id":"p1","side":"top","offset":0.5},{"id":"p2","side":"top","offset":0.5}]""", "HMI001", "/1/offset")]
    [InlineData("""[{"id":"p1","side":"top","offset":-0},{"id":"p2","side":"left","offset":0}]""", "HMI001", "/1/offset")]
    [InlineData("""[{"id":"p1","side":"right","offset":1},{"id":"p2","side":"bottom","offset":1}]""", "HMI001", "/1/offset")]
    public void InvalidListsCannotFallBackToLegacyPorts(string points, string code, string path)
    {
        using var fixture = new SampleProject();
        SaveCustomScreen(fixture, points);
        var project = fixture.Snapshot();
        var report = ProjectValidator.Validate(project);
        Assert.Contains(report.Diagnostics, diagnostic => diagnostic.Code == code &&
            diagnostic.Path == "/nodes/1/props/connectionPoints" + path);
        var topology = new TopologySolver().Solve(project.Screens["main"].Data, project.Widgets.Data,
            new Dictionary<string, TagRuntimeValue>());
        Assert.All(topology.Ports.Keys, key => Assert.False(key.StartsWith("image:", StringComparison.Ordinal)));
    }

    [Fact]
    public void EmptyListsAndMissingIdsDoNotCreateReferencedPorts()
    {
        using var fixture = new SampleProject();
        SaveCustomScreen(fixture, "[]");
        var report = ProjectValidator.Validate(fixture.Snapshot());
        Assert.Equal(new[] { "/edges/0/target", "/edges/1/source" },
            report.Diagnostics.Where(diagnostic => diagnostic.Code == "HMI009").Select(diagnostic => diagnostic.Path));

        fixture.Edit(ScreenFile, screen => screen["edges"] = new JsonArray());
        Assert.Empty(ProjectValidator.Validate(fixture.Snapshot()).Diagnostics);
    }

    [Fact]
    public void BusbarsRejectCustomDeviceFieldsAndStillResolveLegacyReferences()
    {
        using var fixture = new SampleProject();
        Assert.Empty(ProjectValidator.Validate(fixture.Snapshot()).Diagnostics);
        fixture.Edit(ScreenFile, screen => screen["nodes"]![2]!["props"]!["connectionPoints"] = new JsonArray());
        var report = ProjectValidator.Validate(fixture.Snapshot());
        var diagnostic = Assert.Single(report.Diagnostics);
        Assert.Equal("HMI001", diagnostic.Code);
        Assert.Equal("/nodes/2/props/connectionPoints", diagnostic.Path);
    }

    [Fact]
    public async Task StoragePreservesPointsAndEdgesAndRejectsAnInvalidOrDanglingEdit()
    {
        using var fixture = new SampleProject();
        SaveCustomScreen(fixture, ValidPoints);
        await using var app = await ApiTests.Start(fixture);
        using var client = ApiTests.Client(app);
        await ApiTests.Login(client, "engineer", "eng123");
        using var original = await client.GetAsync("/api/screens/main", Token);
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        var points = edit["nodes"]![1]!["props"]!["connectionPoints"]!.AsArray();
        points[0]!["side"] = "left";
        points[0]!["offset"] = 0.5;
        using var saved = await Put(edit, original.Headers.ETag!.Tag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var reloaded = fixture.Snapshot().Screens["main"];
        Assert.True(JsonElement.DeepEquals(JsonSerializer.SerializeToElement(points), reloaded.Data.Nodes[1].Props["connectionPoints"]));
        Assert.Equal("p1", reloaded.Data.Edges[0].Target.PortId);
        Assert.Equal("p2", reloaded.Data.Edges[1].Source.PortId);

        edit["revision"] = reloaded.Data.Revision;
        var unchanged = await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token);
        points[1]!["offset"] = 1.1;
        using var invalid = await Put(edit, saved.Headers.ETag!.Tag);
        await AssertInvalid(invalid, "HMI001");
        points.RemoveAt(1);
        using var dangling = await Put(edit, saved.Headers.ETag.Tag);
        await AssertInvalid(dangling, "HMI009");
        Assert.Equal(unchanged, await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token));

        async Task<HttpResponseMessage> Put(JsonObject body, string etag)
        {
            using var request = new HttpRequestMessage(HttpMethod.Put, "/api/screens/main") { Content = JsonContent.Create(body) };
            request.Headers.TryAddWithoutValidation("If-Match", etag);
            return await client.SendAsync(request, Token);
        }

        static async Task AssertInvalid(HttpResponseMessage response, string diagnosticCode)
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var details = await ApiTests.ReadJson(response);
            Assert.Equal("INVALID_SCREEN", details.GetProperty("code").GetString());
            Assert.Contains(details.GetProperty("diagnostics").EnumerateArray(), diagnostic =>
                diagnostic.GetProperty("code").GetString() == diagnosticCode);
        }
    }

    private static void SaveCustomScreen(SampleProject fixture, string points, string widget = "equipment-image", string role = "terminal")
    {
        var image = Bundle.Widgets.Single(item => item.Id == "equipment-image");
        var stateEquipment = image with { Id = "state-equipment", Topology = new("terminal") };
        fixture.Save(BundleFile, Bundle with { Widgets = [.. Bundle.Widgets, stateEquipment] });
        using var json = JsonDocument.Parse(points);
        fixture.Save(ScreenFile, Screen with
        {
            Nodes = [Screen.Nodes[0], Node("image", widget, props: new Dictionary<string, JsonElement>
            {
                ["enabledPorts"] = ToJson(new[] { "in" }), ["connectionPoints"] = json.RootElement.Clone(),
                ["topologyRole"] = ToJson(role),
            }), Screen.Nodes[2]],
            Edges = [Edge("feed", "source", "out", "image", "p1"), Edge("load", "image", "p2", "bus", "p1")],
        });
    }
}
