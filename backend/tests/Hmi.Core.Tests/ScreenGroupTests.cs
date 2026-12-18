using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ScreenGroupTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public void LegacyScreenWithoutGroupIdReadsAndWritesBack()
    {
        using var fixture = new SampleProject();
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var screen = load.Snapshot!.Screens["main"].Data;
        Assert.All(screen.Nodes, node => Assert.Null(node.GroupId));

        fixture.Save(ScreenFile, screen);
        var reloaded = fixture.Load();
        Assert.True(reloaded.Report.Valid);
        Assert.All(reloaded.Snapshot!.Screens["main"].Data.Nodes, node => Assert.Null(node.GroupId));
        using var document = JsonDocument.Parse(File.ReadAllText(fixture.PathFor(ScreenFile)));
        Assert.All(document.RootElement.GetProperty("nodes").EnumerateArray(),
            node => Assert.False(node.TryGetProperty("groupId", out _)));
    }

    [Fact]
    public void GroupIdsRoundTripThroughLoaderAndSerializer()
    {
        using var fixture = new SampleProject();
        fixture.Edit(ScreenFile, json =>
        {
            json["nodes"]![0]!["groupId"] = "group-a";
            json["nodes"]![1]!["groupId"] = "group-a";
        });
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var screen = load.Snapshot!.Screens["main"].Data;
        Assert.Equal("group-a", screen.Nodes[0].GroupId);
        Assert.Equal("group-a", screen.Nodes[1].GroupId);
        Assert.Null(screen.Nodes[2].GroupId);

        var bytes = JsonSerializer.SerializeToUtf8Bytes(screen, HmiJson.Options);
        var reparsed = ProjectLoader.Parse<ScreenDefinition>(bytes, ScreenFile);
        Assert.Equal("group-a", reparsed.Data.Nodes[0].GroupId);
        Assert.Equal("group-a", reparsed.Data.Nodes[1].GroupId);
        Assert.Null(reparsed.Data.Nodes[2].GroupId);
    }

    [Theory]
    [InlineData("\"\"")]
    [InlineData("\"   \"")]
    [InlineData("\"\\t\\n\"")]
    [InlineData("123")]
    [InlineData("null")]
    public void BlankOrNonStringGroupIdIsRejected(string literal)
    {
        using var fixture = new SampleProject();
        fixture.Edit(ScreenFile, json => json["nodes"]![0]!["groupId"] = JsonNode.Parse(literal));
        var report = fixture.Load().Report;
        Assert.False(report.Valid);
        Assert.Contains(report.Diagnostics, diagnostic => diagnostic is
            { Code: "HMI001", Severity: "error", Path: "/nodes/0/groupId" });
    }

    [Fact]
    public async Task SavedScreenPreservesGroupIdsAndRejectsBlankValue()
    {
        using var fixture = new SampleProject();
        await using var app = await ApiTests.Start(fixture);
        using var client = ApiTests.Client(app);
        await ApiTests.Login(client, "engineer", "eng123");
        using var original = await client.GetAsync("/api/screens/main", Token);
        var edit = JsonNode.Parse(await original.Content.ReadAsStringAsync(Token))!.AsObject();
        edit["nodes"]![0]!["groupId"] = "group-1";
        edit["nodes"]![1]!["groupId"] = "group-1";
        using var saved = await Put(edit, original.Headers.ETag!.Tag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var savedJson = await ApiTests.ReadJson(saved);
        Assert.Equal("group-1", savedJson.GetProperty("nodes")[0].GetProperty("groupId").GetString());
        var reloaded = fixture.Snapshot().Screens["main"].Data;
        Assert.Equal("group-1", reloaded.Nodes[0].GroupId);
        Assert.Equal("group-1", reloaded.Nodes[1].GroupId);
        Assert.Null(reloaded.Nodes[2].GroupId);

        edit["revision"] = reloaded.Revision;
        edit["nodes"]![0]!["groupId"] = "  ";
        var unchanged = await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token);
        using var invalid = await Put(edit, saved.Headers.ETag!.Tag);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        var details = await ApiTests.ReadJson(invalid);
        Assert.Equal("INVALID_SCREEN", details.GetProperty("code").GetString());
        Assert.Contains(details.GetProperty("diagnostics").EnumerateArray(), diagnostic =>
            diagnostic.GetProperty("code").GetString() == "HMI001" &&
            diagnostic.GetProperty("path").GetString() == "/nodes/0/groupId");
        Assert.Equal(unchanged, await File.ReadAllBytesAsync(fixture.PathFor(ScreenFile), Token));

        async Task<HttpResponseMessage> Put(JsonObject body, string etag)
        {
            using var request = new HttpRequestMessage(HttpMethod.Put, "/api/screens/main")
            {
                Content = JsonContent.Create(body)
            };
            request.Headers.TryAddWithoutValidation("If-Match", etag);
            return await client.SendAsync(request, Token);
        }
    }
}
