using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public class TagRefsApiTests
{
    private const string RefsUrl = "/api/tags/refs";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task QueriesExactIdsAndKeepsTheLegacyPath()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        string[] ids = [".", "..", "a/b", "a+b", "a b", "%2F", "/", " 001 ", "001"];
        fixture.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags, .. ids.Select(id => new TagDefinition(id, id, "float64", "ro", "sim"))]
        });
        fixture.Save(ScreenFile, Screen with
        {
            Nodes = [.. Screen.Nodes, .. ids.Select((id, index) => Node($"refs-{index}", "equipment-image",
                new Dictionary<string, string> { ["temp1"] = id }))]
        });
        Assert.True(fixture.Load().Report.Valid);
        await using var app = await Start(fixture);
        using var client = Client(app);

        foreach (var (id, index) in ids.Select((id, index) => (id, index)))
        {
            var encoded = Uri.EscapeDataString(id);
            await AssertReference($"{RefsUrl}?tagId={encoded}", id, $"refs-{index}");
            if (id is not ("." or ".."))
                await AssertReference($"/api/tags/{encoded}/refs?tagId=..", id, $"refs-{index}");
        }
        // URLSearchParams encodes spaces as + and encodes literal plus signs separately.
        await AssertReference($"{RefsUrl}?tagId=+001+", " 001 ", "refs-7");
        await AssertReference($"{RefsUrl}?tagId=a+b", "a b", "refs-4");

        foreach (var query in new[] { "", "?id=001", "?tagId=", "?tagId=+%09+", "?tagId=001&tagId=..", "?tagId=001&tagId=" })
        {
            using var response = await client.GetAsync(RefsUrl + query, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("INVALID_TAG_REFS_QUERY", body.GetProperty("code").GetString());
            Assert.False(body.TryGetProperty("nodeRefs", out _));
        }
        foreach (var id in new[] { "001 ", "A+B", "%252F", "%ZZ" })
        {
            using var response = await client.GetAsync($"{RefsUrl}?tagId={Uri.EscapeDataString(id)}", Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal(id, body.GetProperty("tagId").GetString());
            Assert.Empty(body.GetProperty("nodeRefs").EnumerateArray());
        }

        async Task AssertReference(string url, string id, string nodeId)
        {
            using var response = await client.GetAsync(url, Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal(id, body.GetProperty("tagId").GetString());
            var reference = Assert.Single(body.GetProperty("nodeRefs").EnumerateArray());
            Assert.Equal("main", reference.GetProperty("screenId").GetString());
            Assert.Equal(nodeId, reference.GetProperty("nodeId").GetString());
            Assert.Equal("temp1", reference.GetProperty("slotKey").GetString());
        }
    }

    [Fact]
    public async Task QueryFollowsTheExistingReadPolicy()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_REQUIRE_AUTH_FOR_READ", "true");
        using var viewer = Client(app);
        string[] paths = [$"{RefsUrl}?tagId={Status}", $"/api/tags/{Status}/refs"];
        foreach (var path in paths)
        {
            using var response = await viewer.GetAsync(path, Ct);
            Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        }

        using var admin = Client(app);
        await Login(admin, "admin", ProductionPassword);
        const string viewerPassword = "fixture-production-viewer";
        using var created = await admin.PostAsJsonAsync("/api/users",
            new { username = "viewer", password = viewerPassword, role = "viewer" }, Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        await Login(viewer, "viewer", viewerPassword);

        using var query = await viewer.GetAsync(paths[0], Ct);
        using var legacy = await viewer.GetAsync(paths[1], Ct);
        Assert.Equal(HttpStatusCode.OK, query.StatusCode);
        Assert.Equal(HttpStatusCode.OK, legacy.StatusCode);
        Assert.True(JsonElement.DeepEquals(await ReadJson(legacy), await ReadJson(query)));
    }
}
