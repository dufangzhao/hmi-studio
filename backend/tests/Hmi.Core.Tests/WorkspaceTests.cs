using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Hmi.Core;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class WorkspaceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly byte[] PngHeader = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D];

    [Fact]
    public async Task BlankDraft_PublishReadOnlyVersion_CopyRestoresPublishedSnapshot()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var rootFiles = RootFiles(fixture);
        var root = await ReadProject(client, "");
        Assert.Equal("demo", root.Project.GetProperty("id").GetString());
        Assert.True(root.Body.GetProperty("workspaceEnabled").GetBoolean());
        Assert.Equal("dev", root.Body.GetProperty("mode").GetString());
        Assert.Empty((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray());

        var name = "空白工程-" + Guid.NewGuid().ToString("N")[..8];
        var created = await CreateWorkspace(client, name, "blank");
        var workspaceId = SummaryId(created);
        Assert.Equal(name, created.GetProperty("name").GetString());
        Assert.Empty(created.GetProperty("versions").EnumerateArray());

        var draft = await ReadProject(client, $"?workspace={workspaceId}");
        Assert.Equal("dev", draft.Body.GetProperty("mode").GetString());
        Assert.True(draft.Body.GetProperty("workspaceEnabled").GetBoolean());
        Assert.Equal(name, draft.Project.GetProperty("name").GetString());
        Assert.Equal("simulator", draft.Project.GetProperty("dataSourceMode").GetString());
        var screenId = draft.Project.GetProperty("defaultScreen").GetString()!;
        Assert.False(string.IsNullOrWhiteSpace(screenId));
        Assert.NotEmpty(Directory.EnumerateFiles(workspaceRoot, "project.json", SearchOption.AllDirectories));

        await SaveDraftTitle(client, workspaceId, screenId, "发布前草稿标题");
        Assert.Equal("发布前草稿标题", (await ReadScreen(client, screenId, $"?workspace={workspaceId}")).Screen["title"]!.GetValue<string>());
        var tagId = await FirstTagId(client, $"?workspace={workspaceId}");

        // An unknown workspace must never fall through to the host project, screens, tags or assets.
        var rootScreenId = root.Project.GetProperty("defaultScreen").GetString()!;
        var rootScreen = await ReadScreen(client, rootScreenId, "");
        var missing = Guid.NewGuid().ToString("N");
        await AssertMissingWorkspace(client, $"/api/project?workspace={missing}");
        await AssertMissingWorkspace(client, $"/api/screens/{rootScreenId}?workspace={missing}");
        await AssertMissingWorkspace(client, $"/api/tags?workspace={missing}");
        await AssertMissingWorkspace(client, $"/api/trend-analysis?tagId=temperature&from=0&to=1&workspace={missing}");
        await AssertMissingWorkspace(client, $"/api/assets/device.svg?workspace={missing}");
        var rootEdit = JsonNode.Parse(rootScreen.Screen.ToJsonString())!.AsObject();
        rootEdit["title"] = "错误工作区不应写入根";
        using (var rejectedRootSave = await PutScreen(client, rootScreenId, $"?workspace={missing}", rootEdit, rootScreen.Etag))
            Assert.Equal(HttpStatusCode.NotFound, rejectedRootSave.StatusCode);
        using (var missingExport = await client.GetAsync($"/api/workspaces/{missing}/export", Token))
        {
            Assert.Equal(HttpStatusCode.NotFound, missingExport.StatusCode);
            await AssertError(missingExport);
        }

        var (versionId, createdAt) = await Publish(client, workspaceId);
        using var ack = await client.PostAsJsonAsync($"/api/alarms/ack-selected?workspace={workspaceId}&version={versionId}",
            new { ids = new[] { 1 } }, Token);
        Assert.Equal(HttpStatusCode.Forbidden, ack.StatusCode);
        Assert.NotEqual(workspaceId, versionId);
        var listed = Assert.Single((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId);
        var version = Assert.Single(listed.GetProperty("versions").EnumerateArray());
        Assert.Equal(versionId, version.GetProperty("id").GetString());
        Assert.Equal(createdAt, version.GetProperty("createdAt").GetInt64());

        // Later draft edits must not change the published snapshot.
        await SaveDraftTitle(client, workspaceId, screenId, "发布后草稿修改");
        var versionProject = await ReadProject(client, $"?workspace={workspaceId}&version={versionId}");
        Assert.Equal("production", versionProject.Body.GetProperty("mode").GetString());
        var versionScreen = await ReadScreen(client, screenId, $"?workspace={workspaceId}&version={versionId}");
        Assert.Equal("发布前草稿标题", versionScreen.Screen["title"]!.GetValue<string>());

        var editedVersion = JsonNode.Parse(versionScreen.Screen.ToJsonString())!.AsObject();
        editedVersion["title"] = "不应写入";
        using (var rejectedSave = await PutScreen(client, screenId, $"?workspace={workspaceId}&version={versionId}", editedVersion, versionScreen.Etag))
            Assert.Equal(HttpStatusCode.Forbidden, rejectedSave.StatusCode);
        using (var rejectedSimulator = await client.PostAsJsonAsync(
                   $"/api/simulator/set?workspace={workspaceId}&version={versionId}",
                   new { tagId, value = true }, Token))
            Assert.Equal(HttpStatusCode.Forbidden, rejectedSimulator.StatusCode);
        using (var rejectedCommand = await client.PostAsJsonAsync(
                   $"/api/commands/write?workspace={workspaceId}&version={versionId}",
                   new { tagId, value = true, confirmed = true }, Token))
            Assert.Equal(HttpStatusCode.Forbidden, rejectedCommand.StatusCode);
        Assert.Equal("发布前草稿标题", (await ReadScreen(client, screenId, $"?workspace={workspaceId}&version={versionId}")).Screen["title"]!.GetValue<string>());

        var copyName = "恢复工程-" + Guid.NewGuid().ToString("N")[..8];
        var copied = await CopyWorkspace(client, workspaceId, copyName, versionId);
        var copyId = SummaryId(copied);
        Assert.NotEqual(workspaceId, copyId);
        Assert.Equal(copyName, copied.GetProperty("name").GetString());
        Assert.Empty(copied.GetProperty("versions").EnumerateArray());
        var copyDraft = await ReadProject(client, $"?workspace={copyId}");
        Assert.Equal("dev", copyDraft.Body.GetProperty("mode").GetString());
        Assert.Equal(copyName, copyDraft.Project.GetProperty("name").GetString());
        var copyScreenId = copyDraft.Project.GetProperty("defaultScreen").GetString()!;
        var copyScreen = await ReadScreen(client, copyScreenId, $"?workspace={copyId}");
        Assert.Equal("发布前草稿标题", copyScreen.Screen["title"]!.GetValue<string>());
        await SaveDraftTitle(client, copyId, copyScreenId, "恢复后可编辑");
        Assert.Equal("发布前草稿标题", (await ReadScreen(client, screenId, $"?workspace={workspaceId}&version={versionId}")).Screen["title"]!.GetValue<string>());

        AssertRootUnchanged(fixture, rootFiles, root.Body);
    }

    [Fact]
    public async Task WorkspaceAccess_IsIsolatedByOwner_AndRejectsAnonymousOrLowPrivilege()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var engineer = Client(app);
        await Login(engineer, "engineer", "eng123");

        var name = "隔离工程-" + Guid.NewGuid().ToString("N")[..8];
        var created = await CreateWorkspace(engineer, name, "blank");
        var workspaceId = SummaryId(created);
        var draft = await ReadProject(engineer, $"?workspace={workspaceId}");
        var screenId = draft.Project.GetProperty("defaultScreen").GetString()!;
        await SaveDraftTitle(engineer, workspaceId, screenId, "隔离草稿");
        using (var upload = await UploadAsset(engineer, $"?workspace={workspaceId}", "private.png", PngHeader))
            Assert.True(upload.StatusCode is HttpStatusCode.OK or HttpStatusCode.Created, $"Asset upload failed: {(int)upload.StatusCode}");
        var ownerScreen = await ReadScreen(engineer, screenId, $"?workspace={workspaceId}");

        using (var anonymous = Client(app))
        {
            foreach (var url in new[]
                     {
                         "/api/workspaces", $"/api/project?workspace={workspaceId}", $"/api/screens/{screenId}?workspace={workspaceId}",
                         $"/api/tags?workspace={workspaceId}", $"/api/assets?workspace={workspaceId}", $"/api/workspaces/{workspaceId}/export"
                     })
            {
                using var response = await anonymous.GetAsync(url, Token);
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            }
            using (var response = await anonymous.PostAsJsonAsync("/api/workspaces", new { name = "匿名工程", template = "blank" }, Token))
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            using (var response = await anonymous.PostAsync($"/api/workspaces/{workspaceId}/publish", null, Token))
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            using (var response = await PutScreen(anonymous, screenId, $"?workspace={workspaceId}", ownerScreen.Screen, ownerScreen.Etag))
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        }

        foreach (var (user, password) in new[] { ("operator", "op123"), ("viewer", "view123") })
        {
            using var low = Client(app);
            await Login(low, user, password);
            using (var response = await low.GetAsync("/api/workspaces", Token))
                Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            using (var response = await low.PostAsJsonAsync("/api/workspaces", new { name = "低权限工程", template = "blank" }, Token))
                Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            foreach (var url in new[] { $"/api/project?workspace={workspaceId}", $"/api/screens/{screenId}?workspace={workspaceId}",
                         $"/api/tags?workspace={workspaceId}", $"/api/assets?workspace={workspaceId}", $"/api/workspaces/{workspaceId}/export" })
            {
                using var response = await low.GetAsync(url, Token);
                Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            }
            using (var response = await PutScreen(low, screenId, $"?workspace={workspaceId}", ownerScreen.Screen, ownerScreen.Etag))
                Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }

        // Another account, even admin, cannot read, modify, publish, copy or export the owner's project.
        using var admin = Client(app);
        await Login(admin, "admin", "admin123");
        Assert.DoesNotContain((await ReadWorkspaces(admin)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId);
        foreach (var url in new[]
                 {
                     $"/api/project?workspace={workspaceId}", $"/api/screens/{screenId}?workspace={workspaceId}",
                     $"/api/tags?workspace={workspaceId}", $"/api/diagnostics?workspace={workspaceId}",
                     $"/api/trend-analysis?tagId=temperature&from=0&to=1&workspace={workspaceId}",
                     $"/api/assets?workspace={workspaceId}", $"/api/assets/private.png?workspace={workspaceId}",
                     $"/api/workspaces/{workspaceId}/export"
                 })
        {
            using var response = await admin.GetAsync(url, Token);
            Assert.True(response.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Forbidden,
                $"{url} returned {(int)response.StatusCode}");
            await AssertError(response);
        }
        using (var response = await admin.PostAsync($"/api/workspaces/{workspaceId}/publish", null, Token))
        {
            Assert.True(response.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Forbidden);
            await AssertError(response);
        }
        using (var response = await admin.PostAsJsonAsync($"/api/workspaces/{workspaceId}/copy", new { name = "盗用工程" }, Token))
        {
            Assert.True(response.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Forbidden);
            await AssertError(response);
        }
        using (var response = await PutScreen(admin, screenId, $"?workspace={workspaceId}", ownerScreen.Screen, ownerScreen.Etag))
        {
            Assert.True(response.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Forbidden);
            await AssertError(response);
        }

        var listed = Assert.Single((await ReadWorkspaces(engineer)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId);
        Assert.Equal(name, listed.GetProperty("name").GetString());
        Assert.Empty(listed.GetProperty("versions").EnumerateArray());
        Assert.Equal("隔离草稿", (await ReadScreen(engineer, screenId, $"?workspace={workspaceId}")).Screen["title"]!.GetValue<string>());
        using (var asset = await engineer.GetAsync($"/api/assets/private.png?workspace={workspaceId}", Token))
            Assert.Equal(HttpStatusCode.OK, asset.StatusCode);
        Assert.DoesNotContain((await ReadWorkspaces(admin)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId || item.GetProperty("name").GetString() == "盗用工程");
    }

    [Fact]
    public async Task ExportImport_UsesProjectWhitelist_CreatesNewProject_AndRejectsTraversalArchives()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var name = "导出工程-" + Guid.NewGuid().ToString("N")[..8];
        var created = await CreateWorkspace(client, name, "blank");
        var workspaceId = SummaryId(created);
        var draft = await ReadProject(client, $"?workspace={workspaceId}");
        var screenId = draft.Project.GetProperty("defaultScreen").GetString()!;
        await SaveDraftTitle(client, workspaceId, screenId, "导出草稿标题");
        using (var upload = await UploadAsset(client, $"?workspace={workspaceId}", "export-check.png", PngHeader))
            Assert.True(upload.StatusCode is HttpStatusCode.OK or HttpStatusCode.Created, $"Asset upload failed: {(int)upload.StatusCode}");

        // Place database, audit, backup and credential decoys beside the workspace project files.
        var projectDirectory = FindWorkspaceDirectory(workspaceRoot, name);
        foreach (var decoy in new[]
                 {
                     "secret.key", ".env", "users.db", "cookies.txt", "backup/project.json.bak",
                     "run/audit.jsonl", "history/history.db", ".hmi-runtime/ai-config.json"
                 })
        {
            var path = Path.Combine(projectDirectory, decoy.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            if (!File.Exists(path)) File.WriteAllText(path, "not-exported");
        }

        var draftZip = await Export(client, workspaceId, null);
        Assert.Contains(AssertWhitelistedZip(draftZip), entry => entry == "assets/export-check.png");
        var (versionId, _) = await Publish(client, workspaceId);
        var versionZip = await Export(client, workspaceId, versionId);
        Assert.Contains(AssertWhitelistedZip(versionZip), entry => entry == "assets/export-check.png");

        var importName = "导入工程-" + Guid.NewGuid().ToString("N")[..8];
        var imported = await Import(client, draftZip, importName);
        var importedId = SummaryId(imported);
        Assert.NotEqual(workspaceId, importedId);
        Assert.Equal(importName, imported.GetProperty("name").GetString());
        Assert.Empty(imported.GetProperty("versions").EnumerateArray());
        var importedDraft = await ReadProject(client, $"?workspace={importedId}");
        Assert.Equal("dev", importedDraft.Body.GetProperty("mode").GetString());
        Assert.Equal(importName, importedDraft.Project.GetProperty("name").GetString());
        var importedScreenId = importedDraft.Project.GetProperty("defaultScreen").GetString()!;
        Assert.Equal("导出草稿标题", (await ReadScreen(client, importedScreenId, $"?workspace={importedId}")).Screen["title"]!.GetValue<string>());
        using (var asset = await client.GetAsync($"/api/assets/export-check.png?workspace={importedId}", Token))
            Assert.Equal(HttpStatusCode.OK, asset.StatusCode);

        var beforeCount = (await ReadWorkspaces(client)).GetProperty("projects").GetArrayLength();
        foreach (var entry in new[] { "../escape.txt", "..\\escape.txt", "/abs-escape.txt", "screens/../../escape.txt" })
        {
            using var response = await ImportRaw(client, AddZipEntry(draftZip, entry), "恶意导入");
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            await AssertError(response);
        }
        Assert.Equal(beforeCount, (await ReadWorkspaces(client)).GetProperty("projects").GetArrayLength());
        Assert.Empty(Directory.EnumerateFiles(temp.Root, "*escape*", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task WorkspaceFeature_IsEnabledByDefaultForDevSimulationProject()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var response = await client.GetAsync("/api/project", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var project = await ReadJson(response);
        Assert.True(project.GetProperty("workspaceEnabled").GetBoolean());
        Assert.Equal(JsonValueKind.Array, (await ReadWorkspaces(client)).GetProperty("projects").ValueKind);
    }

    [Fact]
    public async Task CreateBlankWorkspace_UsesInitialScreenTitle_AndReturnsDefaultScreenAndScreens()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var name = "初始画面工程-" + Guid.NewGuid().ToString("N")[..8];
        var created = await CreateWorkspace(client, name, "blank", "配电总览");
        var workspaceId = SummaryId(created);
        Assert.Equal("main", created.GetProperty("defaultScreen").GetString());
        var createdScreen = Assert.Single(created.GetProperty("screens").EnumerateArray());
        Assert.Equal("main", createdScreen.GetProperty("id").GetString());
        Assert.Equal("配电总览", createdScreen.GetProperty("title").GetString());
        Assert.Equal("screen", createdScreen.GetProperty("kind").GetString());

        var draft = await ReadProject(client, $"?workspace={workspaceId}");
        Assert.Equal("main", draft.Project.GetProperty("defaultScreen").GetString());
        var (screen, _) = await ReadScreen(client, "main", $"?workspace={workspaceId}");
        Assert.Equal("配电总览", screen["title"]!.GetValue<string>());

        var listed = Assert.Single((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId);
        Assert.Equal("main", listed.GetProperty("defaultScreen").GetString());
        var listedScreen = Assert.Single(listed.GetProperty("screens").EnumerateArray());
        Assert.Equal("main", listedScreen.GetProperty("id").GetString());
        Assert.Equal("配电总览", listedScreen.GetProperty("title").GetString());
        Assert.Equal("screen", listedScreen.GetProperty("kind").GetString());
    }

    [Fact]
    public async Task WorkspaceList_ReportsAllScreensAndPopupKinds()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var name = "多画面工程-" + Guid.NewGuid().ToString("N")[..8];
        var created = await CreateWorkspace(client, name, "blank");
        var workspaceId = SummaryId(created);
        var draft = await ReadProject(client, $"?workspace={workspaceId}");
        var etag = draft.Etag;
        etag = await CreateScreen(client, $"?workspace={workspaceId}", etag, "overview", "配电总览", "screen");
        await CreateScreen(client, $"?workspace={workspaceId}", etag, "popup-detail", "明细弹窗", "popup");

        var listed = Assert.Single((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray(),
            item => item.GetProperty("id").GetString() == workspaceId);
        Assert.Equal("main", listed.GetProperty("defaultScreen").GetString());
        var screens = listed.GetProperty("screens").EnumerateArray()
            .ToDictionary(item => item.GetProperty("id").GetString()!, item => item);
        Assert.Equal(3, screens.Count);
        Assert.Equal(("主画面", "screen"), (screens["main"].GetProperty("title").GetString(),
            screens["main"].GetProperty("kind").GetString()));
        Assert.Equal(("配电总览", "screen"), (screens["overview"].GetProperty("title").GetString(),
            screens["overview"].GetProperty("kind").GetString()));
        Assert.Equal(("明细弹窗", "popup"), (screens["popup-detail"].GetProperty("title").GetString(),
            screens["popup-detail"].GetProperty("kind").GetString()));
    }

    [Fact]
    public async Task CreateBlankWorkspace_RejectsInvalidInitialScreenTitle_WithoutResidue()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        int EntryCount() => Directory.Exists(workspaceRoot)
            ? Directory.EnumerateFileSystemEntries(workspaceRoot, "*", SearchOption.AllDirectories).Count()
            : 0;
        var before = EntryCount();
        var invalidTitles = new[]
        {
            "配电\n总览",
            "配电\t总览",
            new string('画', 101)
        };
        foreach (var title in invalidTitles)
        {
            var name = "非法画面工程-" + Guid.NewGuid().ToString("N")[..8];
            using var response = await client.PostAsJsonAsync("/api/workspaces",
                new { name, template = "blank", initialScreenTitle = title }, Token);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var error = await ReadJson(response);
            Assert.Equal("WORKSPACE_INVALID", error.GetProperty("code").GetString());
            Assert.False(string.IsNullOrWhiteSpace(error.GetProperty("message").GetString()));
        }
        Assert.Equal(before, EntryCount());
        Assert.Empty((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray());
    }

    [Fact]
    public async Task CreateBlankWorkspace_DefaultsToMainScreenTitle_WhenInitialTitleMissingOrBlank()
    {
        using var fixture = new SampleProject();
        using var temp = new TempTree();
        var workspaceRoot = Directory.CreateDirectory(Path.Combine(temp.Root, "workspaces")).FullName;
        await using var app = await Start(fixture, "dev", "--HMI_WORKSPACE_ROOT", workspaceRoot);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        foreach (var (name, initialScreenTitle) in new[]
                 {
                     ("默认画面工程-" + Guid.NewGuid().ToString("N")[..8], (string?)null),
                     ("空白画面工程-" + Guid.NewGuid().ToString("N")[..8], "   ")
                 })
        {
            var created = await CreateWorkspace(client, name, "blank", initialScreenTitle);
            var workspaceId = SummaryId(created);
            Assert.Equal("main", created.GetProperty("defaultScreen").GetString());
            var createdScreen = Assert.Single(created.GetProperty("screens").EnumerateArray());
            Assert.Equal("main", createdScreen.GetProperty("id").GetString());
            Assert.Equal("主画面", createdScreen.GetProperty("title").GetString());
            Assert.Equal("screen", createdScreen.GetProperty("kind").GetString());

            var (screen, _) = await ReadScreen(client, "main", $"?workspace={workspaceId}");
            Assert.Equal("主画面", screen["title"]!.GetValue<string>());
            var listed = Assert.Single((await ReadWorkspaces(client)).GetProperty("projects").EnumerateArray(),
                item => item.GetProperty("id").GetString() == workspaceId);
            Assert.Equal("main", listed.GetProperty("defaultScreen").GetString());
            var listedScreen = Assert.Single(listed.GetProperty("screens").EnumerateArray());
            Assert.Equal("主画面", listedScreen.GetProperty("title").GetString());
            Assert.Equal("screen", listedScreen.GetProperty("kind").GetString());
        }
    }

    private static Dictionary<string, byte[]> RootFiles(SampleProject fixture) =>
        new[] { "project.json", "tags.json", SampleProject.ScreenFile, "assets/device.svg" }
            .ToDictionary(path => path, path => File.ReadAllBytes(fixture.PathFor(path)));

    private static void AssertRootUnchanged(SampleProject fixture, IReadOnlyDictionary<string, byte[]> before, JsonElement root)
    {
        foreach (var (path, bytes) in before)
            Assert.Equal(bytes, File.ReadAllBytes(fixture.PathFor(path)));
        Assert.Equal("demo", root.GetProperty("project").GetProperty("id").GetString());
        Assert.Equal("main", root.GetProperty("project").GetProperty("defaultScreen").GetString());
    }

    private static async Task<(JsonElement Body, JsonElement Project, string Etag)> ReadProject(HttpClient client, string query)
    {
        using var response = await client.GetAsync("/api/project" + query, Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJson(response);
        return (body, body.GetProperty("project"), body.GetProperty("projectEtag").GetString()!);
    }

    private static async Task<JsonElement> ReadWorkspaces(HttpClient client)
    {
        using var response = await client.GetAsync("/api/workspaces", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal(JsonValueKind.Array, body.GetProperty("projects").ValueKind);
        return body;
    }

    private static async Task<JsonElement> CreateWorkspace(HttpClient client, string name, string template,
        string? initialScreenTitle = null)
    {
        var payload = new Dictionary<string, object?> { ["name"] = name, ["template"] = template };
        if (initialScreenTitle is not null) payload["initialScreenTitle"] = initialScreenTitle;
        using var response = await client.PostAsJsonAsync("/api/workspaces", payload, Token);
        await EnsureSuccess(response, "Create workspace");
        return await ReadJson(response);
    }

    private static async Task<string> CreateScreen(HttpClient client, string query, string projectEtag,
        string id, string title, string kind)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/screens" + query)
        {
            Content = JsonContent.Create(new
            {
                id,
                title,
                kind,
                width = kind == "popup" ? 560 : 1440,
                height = kind == "popup" ? 540 : 900,
                popup = kind == "popup" ? new { width = 560, height = 540, closeOnBackdrop = true } : null
            })
        };
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{projectEtag}\"");
        using var response = await client.SendAsync(request, Token);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await ReadJson(response)).GetProperty("projectEtag").GetString()!;
    }

    private static async Task<JsonElement> CopyWorkspace(HttpClient client, string workspaceId, string name, string? versionId = null)
    {
        var payload = new Dictionary<string, object?> { ["name"] = name };
        if (versionId is not null) payload["version"] = versionId;
        using var response = await client.PostAsJsonAsync($"/api/workspaces/{workspaceId}/copy", payload, Token);
        await EnsureSuccess(response, "Copy workspace");
        return await ReadJson(response);
    }

    private static async Task<(string Id, long CreatedAt)> Publish(HttpClient client, string workspaceId)
    {
        using var response = await client.PostAsync($"/api/workspaces/{workspaceId}/publish", null, Token);
        await EnsureSuccess(response, "Publish workspace");
        var body = await ReadJson(response);
        var id = body.GetProperty("id").GetString()!;
        Assert.Matches("^[0-9a-f]{32}$", id);
        var createdAt = body.GetProperty("createdAt").GetInt64();
        Assert.InRange(createdAt, 1_600_000_000_000L, DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds());
        return (id, createdAt);
    }

    private static async Task<byte[]> Export(HttpClient client, string workspaceId, string? versionId)
    {
        var query = versionId is null ? "" : $"?version={versionId}";
        using var response = await client.GetAsync($"/api/workspaces/{workspaceId}/export{query}", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsByteArrayAsync(Token);
    }

    private static async Task<JsonElement> Import(HttpClient client, byte[] zipBytes, string? name)
    {
        using var response = await ImportRaw(client, zipBytes, name);
        await EnsureSuccess(response, "Import workspace");
        return await ReadJson(response);
    }

    private static async Task<HttpResponseMessage> ImportRaw(HttpClient client, byte[] zipBytes, string? name)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(zipBytes), "file", "workspace.zip");
        if (name is not null) form.Add(new StringContent(name), "name");
        return await client.PostAsync("/api/workspaces/import", form, Token);
    }

    private static async Task<HttpResponseMessage> UploadAsset(HttpClient client, string query, string fileName, byte[] bytes)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(bytes), "file", fileName);
        return await client.PostAsync("/api/assets/upload" + query, form, Token);
    }

    private static async Task<(JsonObject Screen, string Etag)> ReadScreen(HttpClient client, string screenId, string query)
    {
        using var response = await client.GetAsync($"/api/screens/{Uri.EscapeDataString(screenId)}{query}", Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var etag = response.Headers.ETag?.Tag ?? throw new InvalidOperationException("Screen response is missing an ETag.");
        var screen = JsonNode.Parse(await response.Content.ReadAsStringAsync(Token))!.AsObject();
        return (screen, etag);
    }

    private static async Task<HttpResponseMessage> PutScreen(HttpClient client, string screenId, string query, JsonNode body, string etag)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/screens/{Uri.EscapeDataString(screenId)}{query}")
        {
            Content = JsonContent.Create(body)
        };
        request.Headers.TryAddWithoutValidation("If-Match", etag);
        return await client.SendAsync(request, Token);
    }

    private static async Task SaveDraftTitle(HttpClient client, string workspaceId, string screenId, string title)
    {
        var query = $"?workspace={workspaceId}";
        var (screen, etag) = await ReadScreen(client, screenId, query);
        screen["title"] = title;
        using var response = await PutScreen(client, screenId, query, screen, etag);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(title, (await ReadJson(response)).GetProperty("title").GetString());
    }

    private static async Task<string> FirstTagId(HttpClient client, string query)
    {
        using var response = await client.GetAsync("/api/tags" + query, Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJson(response);
        return body.GetProperty("tags").EnumerateArray()
            .Select(tag => tag.GetProperty("id").GetString())
            .FirstOrDefault(id => !string.IsNullOrWhiteSpace(id)) ?? SampleProject.Status;
    }

    private static async Task AssertMissingWorkspace(HttpClient client, string url)
    {
        using var response = await client.GetAsync(url, Token);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        await AssertError(response);
    }

    private static async Task AssertError(HttpResponseMessage response)
    {
        var error = await ReadJson(response);
        Assert.False(string.IsNullOrWhiteSpace(error.GetProperty("code").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(error.GetProperty("message").GetString()));
    }

    private static string SummaryId(JsonElement summary)
    {
        var id = summary.GetProperty("id").GetString()!;
        Assert.Matches("^[0-9a-f]{32}$", id);
        return id;
    }

    private static async Task EnsureSuccess(HttpResponseMessage response, string operation)
    {
        if (response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Created) return;
        var body = await response.Content.ReadAsStringAsync(Token);
        Assert.Fail($"{operation} returned {(int)response.StatusCode}: {body}");
    }

    private static string FindWorkspaceDirectory(string workspaceRoot, string name)
    {
        foreach (var file in Directory.EnumerateFiles(workspaceRoot, "project.json", SearchOption.AllDirectories))
        {
            try
            {
                using var document = JsonDocument.Parse(File.ReadAllBytes(file));
                if (document.RootElement.TryGetProperty("name", out var value) && value.GetString() == name)
                    return Path.GetDirectoryName(file)!;
            }
            catch (IOException) { }
            catch (JsonException) { }
        }
        throw new InvalidOperationException($"Workspace project '{name}' was not found under '{workspaceRoot}'.");
    }

    private static string[] AssertWhitelistedZip(byte[] zipBytes)
    {
        using var archive = new ZipArchive(new MemoryStream(zipBytes), ZipArchiveMode.Read);
        var names = archive.Entries
            .Where(entry => !string.IsNullOrEmpty(entry.Name))
            .Select(entry => entry.FullName.Replace('\\', '/'))
            .ToArray();
        Assert.NotEmpty(names);
        Assert.All(names, name =>
        {
            Assert.False(name.StartsWith('/'), name);
            Assert.DoesNotContain(name.Split('/'), part => part == "..");
        });
        var prefix = names.All(name => name.Contains('/')) ? names[0].Split('/')[0] + "/" : "";
        if (prefix.Length > 0 && names.Any(name => !name.StartsWith(prefix, StringComparison.Ordinal))) prefix = "";
        var relative = names.Select(name => prefix.Length > 0 ? name[prefix.Length..] : name).ToArray();
        Assert.Contains("project.json", relative);
        Assert.Contains("tags.json", relative);
        Assert.Contains(relative, name => Regex.IsMatch(name, @"^screens/[^/]+\.json$"));
        Assert.All(relative, name => Assert.Matches(@"^(?:project\.json|tags\.json|screens/[^/]+\.json|assets/.+)$", name));
        return relative;
    }

    private static byte[] AddZipEntry(byte[] zipBytes, string entryName)
    {
        using var stream = new MemoryStream();
        stream.Write(zipBytes);
        using (var archive = new ZipArchive(stream, ZipArchiveMode.Update, leaveOpen: true))
        {
            var entry = archive.CreateEntry(entryName);
            using var writer = new StreamWriter(entry.Open());
            writer.Write("escape");
        }
        return stream.ToArray();
    }

    private sealed class TempTree : IDisposable
    {
        public TempTree()
        {
            Root = Path.Combine(AppContext.BaseDirectory, "hmi-workspace-tests-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Root);
        }

        public string Root { get; }

        public void Dispose()
        {
            try
            {
                var target = Path.GetFullPath(Root);
                var expected = Path.Combine(AppContext.BaseDirectory, Path.GetFileName(Root));
                if (ProjectPaths.Comparer.Equals(target, expected) &&
                    Path.GetFileName(target).StartsWith("hmi-workspace-tests-", StringComparison.Ordinal) &&
                    Directory.Exists(target))
                    Directory.Delete(target, recursive: true);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
