using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class Phase12ScreenAssetTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ScreenLifecycle_CreateDuplicatePrefixReplaceDeleteAndAudit()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        // 1. GET /api/project includes projectEtag and ETag header
        using var projectResp = await client.GetAsync("/api/project", Token);
        Assert.Equal(HttpStatusCode.OK, projectResp.StatusCode);
        Assert.NotNull(projectResp.Headers.ETag);
        var projectJson = await ReadJson(projectResp);
        var etag = projectJson.GetProperty("projectEtag").GetString()!;
        Assert.False(string.IsNullOrWhiteSpace(etag));

        // 2. POST /api/screens creates a popup screen
        using var createReq = new HttpRequestMessage(HttpMethod.Post, "/api/screens")
        {
            Content = JsonContent.Create(new
            {
                id = "popup-vfd-1",
                title = "变频器 1# 控制",
                kind = "popup",
                width = 560,
                height = 540,
                popup = new { width = 560, height = 540, closeOnBackdrop = true }
            })
        };
        createReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        using var createResp = await client.SendAsync(createReq, Token);
        Assert.Equal(HttpStatusCode.Created, createResp.StatusCode);
        var createdBody = await ReadJson(createResp);
        etag = createdBody.GetProperty("projectEtag").GetString()!;
        Assert.Equal("popup-vfd-1", createdBody.GetProperty("screen").GetProperty("id").GetString());

        // 3. Dry-run duplicate with prefix replacement
        using var previewResp = await client.PostAsJsonAsync("/api/screens/main/duplicate", new
        {
            newId = "main-copy",
            newTitle = "主画面副本",
            prefixReplace = new { from = "QF1.", to = "QF2.", includeLabels = true, dryRun = true }
        }, Token);
        Assert.Equal(HttpStatusCode.OK, previewResp.StatusCode);
        var previewBody = await ReadJson(previewResp);
        Assert.True(previewBody.GetProperty("dryRun").GetBoolean());

        // 4. Actual duplicate popup-vfd-1 -> popup-vfd-2
        using var dupReq = new HttpRequestMessage(HttpMethod.Post, "/api/screens/popup-vfd-1/duplicate")
        {
            Content = JsonContent.Create(new
            {
                newId = "popup-vfd-2",
                newTitle = "变频器 2# 控制",
                kind = "popup",
                prefixReplace = new { from = "VFD1.", to = "VFD2.", includeLabels = true, dryRun = false }
            })
        };
        dupReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        using var dupResp = await client.SendAsync(dupReq, Token);
        Assert.Equal(HttpStatusCode.Created, dupResp.StatusCode);
        var dupBody = await ReadJson(dupResp);
        etag = dupBody.GetProperty("projectEtag").GetString()!;

        // 5. Cannot delete default screen
        using var delDefaultReq = new HttpRequestMessage(HttpMethod.Delete, "/api/screens/main");
        delDefaultReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        using var delDefaultResp = await client.SendAsync(delDefaultReq, Token);
        Assert.Equal(HttpStatusCode.BadRequest, delDefaultResp.StatusCode);

        // 6. Delete popup-vfd-2 succeeds
        using var delPopupReq = new HttpRequestMessage(HttpMethod.Delete, "/api/screens/popup-vfd-2");
        delPopupReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        using var delPopupResp = await client.SendAsync(delPopupReq, Token);
        Assert.Equal(HttpStatusCode.OK, delPopupResp.StatusCode);

        // 7. Audit records screen.create, screen.duplicate, screen.delete
        var audit = await ReadJson(await client.GetAsync("/api/audit", Token));
        var actions = audit.GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("action").GetString())
            .ToArray();
        Assert.Contains("screen.create", actions);
        Assert.Contains("screen.duplicate", actions);
        Assert.Contains("screen.delete", actions);
    }

    [Fact]
    public async Task AssetUpload_RejectsUnsafeSvgAndAcceptsValidPngAndDeletesSafely()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        // 1. Unsafe SVG with <script> is rejected with 400 UNSAFE_SVG
        using (var unsafeForm = new MultipartFormDataContent())
        {
            var svgBytes = Encoding.UTF8.GetBytes("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>");
            unsafeForm.Add(new ByteArrayContent(svgBytes), "file", "evil.svg");
            using var resp = await client.PostAsync("/api/assets/upload", unsafeForm, Token);
            Assert.Equal(HttpStatusCode.BadRequest, resp.StatusCode);
            var body = await ReadJson(resp);
            Assert.Equal("UNSAFE_SVG", body.GetProperty("code").GetString());
        }

        // 2. Valid minimal PNG header succeeds
        var pngBytes = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D };
        using (var pngForm = new MultipartFormDataContent())
        {
            pngForm.Add(new ByteArrayContent(pngBytes), "file", "test-icon.png");
            using var resp = await client.PostAsync("/api/assets/upload", pngForm, Token);
            Assert.Equal(HttpStatusCode.Created, resp.StatusCode);
            var body = await ReadJson(resp);
            Assert.Equal("test-icon.png", body.GetProperty("item").GetProperty("path").GetString());
        }

        // 3. GET /api/assets lists the uploaded PNG
        var list = await ReadJson(await client.GetAsync("/api/assets", Token));
        Assert.Contains(list.GetProperty("items").EnumerateArray(),
            item => item.GetProperty("path").GetString() == "test-icon.png");

        // 4. DELETE /api/assets/test-icon.png removes it and audits
        using var delResp = await client.DeleteAsync("/api/assets/test-icon.png", Token);
        Assert.Equal(HttpStatusCode.OK, delResp.StatusCode);
    }

    [Fact]
    public async Task ProjectValidation_RejectsPopupAsDefaultScreen()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var projectBody = await ReadJson(await client.GetAsync("/api/project", Token));
        var etag = projectBody.GetProperty("projectEtag").GetString()!;

        using var createReq = new HttpRequestMessage(HttpMethod.Post, "/api/screens")
        {
            Content = JsonContent.Create(new { id = "popup-only", title = "弹窗", kind = "popup", width = 400, height = 300 })
        };
        createReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        var created = await ReadJson(await client.SendAsync(createReq, Token));
        etag = created.GetProperty("projectEtag").GetString()!;

        // Try setting defaultScreen to popup-only
        var updatedProject = new
        {
            schemaVersion = "1.0",
            id = "sample",
            name = "Sample",
            defaultScreen = "popup-only",
            defaultTheme = "engineering-light",
            dataSourceMode = "simulator",
            screens = new object[]
            {
                new { id = "main", title = "Main", file = "screens/main.json" },
                new { id = "popup-only", title = "弹窗", file = "screens/popup-only.json", kind = "popup" }
            }
        };
        using var putReq = new HttpRequestMessage(HttpMethod.Put, "/api/project")
        {
            Content = JsonContent.Create(updatedProject)
        };
        putReq.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        using var putResp = await client.SendAsync(putReq, Token);
        Assert.Equal(HttpStatusCode.BadRequest, putResp.StatusCode);
    }
}
