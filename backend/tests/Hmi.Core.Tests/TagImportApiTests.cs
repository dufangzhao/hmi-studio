using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Server;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class TagImportApiTests
{
    private const string ParseUrl = "/api/tags/import/parse";
    private const string ValidateUrl = "/api/tags/validate";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task WorkbookCellErrorReportsSheetChoicesAndOnlyValidSheetReturnsRows()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var workbook = TagSheetParserTests.MakeXlsx(
            """
            <row r="1"><c r="A1" t="inlineStr"><is><t>导入说明</t></is></c></row>
            <row r="2"><c r="B2" t="e"><v>#N/A</v></c></row>
            """, secondRows: """
            <row r="1"><c r="A1" t="inlineStr"><is><t>信号编号</t></is></c><c r="B1" t="inlineStr"><is><t>信号名称</t></is></c></row>
            <row r="2"><c r="A2" t="inlineStr"><is><t>'001</t></is></c><c r="B2" t="inlineStr"><is><t>只改单引号点</t></is></c></row>
            """, firstName: "说明", secondName: "正式点表");

        using var rejected = await Upload(client, "two-sheets.xlsx", workbook);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var error = await ReadJson(rejected);
        Assert.Equal("INVALID_TAG_CELL", error.GetProperty("code").GetString());
        Assert.False(error.TryGetProperty("rows", out _));

        using var accepted = await Upload(client, "two-sheets.xlsx", workbook, sheetIndex: 1);
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
        var payload = await ReadJson(accepted);
        Assert.Equal(1, payload.GetProperty("sheetIndex").GetInt32());
        Assert.Equal("'001", payload.GetProperty("rows")[1].GetProperty("cells")[0].GetString());

        Assert.Equal(new[] { "说明", "正式点表" }, error.GetProperty("sheets").EnumerateArray().Select(sheet => sheet.GetString()));
        Assert.Equal(0, error.GetProperty("sheetIndex").GetInt32());
        Assert.Contains("工作表「说明」第 2 行第 2 列", error.GetProperty("message").GetString());
        Assert.Contains("#N/A", error.GetProperty("message").GetString());
    }

    [Fact]
    public async Task ChecksAuthenticationRoleAndDevelopmentModeOnBothRoutes()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Json;
        await using (var dev = await Start(fixture))
        {
            foreach (var (username, password, status) in new (string?, string, HttpStatusCode)[]
            {
                (null, "", HttpStatusCode.Unauthorized),
                ("viewer", "view123", HttpStatusCode.Forbidden),
                ("operator", "op123", HttpStatusCode.Forbidden),
                ("engineer", "eng123", HttpStatusCode.OK),
                ("admin", "admin123", HttpStatusCode.OK)
            })
            {
                using var client = Client(dev);
                if (username is not null) await Login(client, username, password);
                using var parsed = await Upload(client, "table.csv", "001"u8.ToArray());
                using var validated = await client.PostAsJsonAsync(ValidateUrl, new { catalog }, Ct);
                Assert.Equal(status, parsed.StatusCode);
                Assert.Equal(status, validated.StatusCode);
            }
        }

        using var productionFixture = new SampleProject();
        const string productionPassword = "isolated-test-password";
        await using var production = await Start(productionFixture, "production", "--HMI_ADMIN_PASSWORD", productionPassword);
        using var admin = Client(production);
        await Login(admin, "admin", productionPassword);
        using var prodParse = await Upload(admin, "table.csv", "001"u8.ToArray());
        using var prodValidate = await admin.PostAsJsonAsync(ValidateUrl, new { catalog }, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, prodParse.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, prodValidate.StatusCode);
    }

    [Fact]
    public async Task RealKestrelParsesThreeFormatsAndValidationHasNoProjectRuntimeOrAuditEffects()
    {
        using var fixture = new SampleProject();
        await using var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        await app.StartAsync(Ct);
        using var client = new HttpClient { BaseAddress = new Uri(Assert.Single(app.Urls)) };
        await Login(client, "engineer", "eng123");
        var session = app.Services.GetRequiredService<ProjectSession>();
        var notices = new ConcurrentQueue<RealtimeNotice>();
        session.Notice += notices.Enqueue;
        var before = await session.CaptureAsync(includeValues: true);
        var files = ProjectFiles(fixture);
        var audit = AuditCount(fixture);

        foreach (var (name, bytes, header) in new[]
        {
            ("tags.xlsx", TagSheetParserTests.MakeXlsx(), 3),
            ("tags.xls", TagSheetParserTests.MakeXls(), 3),
            ("tags.csv", Encoding.UTF8.GetBytes(TagSheetParserTests.Csv), 2)
        })
        {
            using var response = await Upload(client, name, bytes);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var payload = await ReadJson(response);
            var rows = payload.GetProperty("rows");
            Assert.Equal(header, rows[header - 1].GetProperty("rowNumber").GetInt32());
            var data = rows[header].GetProperty("cells");
            Assert.Equal("001", data[0].GetString());
            Assert.Equal(JsonValueKind.Null, data[1].ValueKind);
            Assert.Contains(name.EndsWith(".csv") ? "油温" : "温度", data[2].GetString());
        }

        using var empty = await Upload(client, "tags.xlsx", TagSheetParserTests.MakeXlsx(), sheetIndex: 1);
        Assert.Equal(HttpStatusCode.OK, empty.StatusCode);
        Assert.Empty((await ReadJson(empty)).GetProperty("rows").EnumerateArray());

        var catalog = Candidate(before.Project.Tags.Json);
        var tags = catalog["tags"]!.AsArray();
        tags[0]!["access"] = "wo"; // Read binding.
        tags[1]!["access"] = "ro"; // Write binding.
        tags.RemoveAt(2); // Referenced deletion.
        tags[^1]!["dataType"] = "int16"; // Dynamic slot needs a floating-point signal.
        var draft = Screen with
        {
            Nodes = [.. Screen.Nodes, Node("draft-image", "equipment-image",
                new Dictionary<string, string> { ["temp2"] = "temperature" })]
        };

        using var preview = await client.PostAsJsonAsync(ValidateUrl, new { catalog, draftScreen = draft }, HmiJson.Options, Ct);
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var report = (await ReadJson(preview)).Deserialize<DiagnosticsReport>(HmiJson.Options)!;
        Assert.Equal(5, report.ErrorCount);
        Assert.Contains(report.Diagnostics, item => item.Code == "HMI006" && item.Message.Contains(Open));
        Assert.Contains(report.Diagnostics, item => item.Code == "HMI007" && item.File == ScreenFile &&
            item.Path == "/nodes/3/tagBindings/temp1" && item.Message.Contains("temperature") && item.Message.Contains("image"));
        Assert.Contains(report.Diagnostics, item => item.Code == "HMI007" && item.File == "draftScreen" &&
            item.Message.Contains("draft-image") && item.Message.Contains("main"));
        Assert.Contains(report.Diagnostics, item => item.Code == "HMI008" && item.Path.EndsWith("/cmdClose") && item.Message.Contains("写"));
        Assert.Contains(report.Diagnostics, item => item.Code == "HMI008" && item.Path.EndsWith("/status") && item.Message.Contains("读"));
        var after = await session.CaptureAsync(includeValues: true);
        Assert.Same(before.Project, after.Project);
        Assert.True(JsonElement.DeepEquals(ToJson(before.Values), ToJson(after.Values)));
        Assert.Equal(audit, AuditCount(fixture));
        Assert.Empty(notices);
        Assert.Equal(files, ProjectFiles(fixture));
    }

    [Fact]
    public async Task MalformedAndOversizedRequestsReturnUsableErrorsWithoutEchoingUpload()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        const string name = "private-upload-name.xlsx";
        const string payload = "private-cell-bytes";
        using var invalid = await Upload(client, name, Encoding.UTF8.GetBytes(payload));
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        var error = await invalid.Content.ReadAsStringAsync(Ct);
        Assert.Contains("INVALID_TAG_WORKBOOK", error);
        Assert.DoesNotContain(payload, error);
        Assert.DoesNotContain(name, error);

        using var unsupported = await Upload(client, "table.xlsm", []);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
        using var huge = await Upload(client, "table.csv", new byte[TagSheetParser.MaxFileBytes + 1]);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, huge.StatusCode);
        Assert.Equal("TAG_IMPORT_LIMIT", (await ReadJson(huge)).GetProperty("code").GetString());
        using var misplaced = await Upload(client, "table.csv", "id"u8.ToArray(), sheetIndex: 1);
        Assert.Equal(HttpStatusCode.BadRequest, misplaced.StatusCode);
        using var missing = await client.PostAsJsonAsync(ValidateUrl, new { values = new { } }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        using var invalidCatalog = await client.PostAsJsonAsync(ValidateUrl,
            new { catalog = new { schemaVersion = "1.0", tags = Array.Empty<object>(), devices = Array.Empty<object>(), values = new { } } }, Ct);
        Assert.Equal(HttpStatusCode.OK, invalidCatalog.StatusCode);
        Assert.False((await ReadJson(invalidCatalog)).GetProperty("valid").GetBoolean());
    }

    [Fact]
    public async Task PutRechecksSavedScreensBeforeWatcherAndRetainsConflictAuditAndRefreshSemantics()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with { Tags = [.. catalog.Tags, new("spare", "Spare", "bool", "ro", "sim")] });
        await using var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        await app.StartAsync(Ct);
        var watcher = app.Services.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<ProjectWatcher>().Single();
        // Simulate a screen write that the watcher has not published to the live session yet.
        await watcher.StopAsync(Ct);
        using var client = new HttpClient { BaseAddress = new Uri(Assert.Single(app.Urls)) };
        await Login(client, "engineer", "eng123");
        var session = app.Services.GetRequiredService<ProjectSession>();
        var notices = new ConcurrentQueue<RealtimeNotice>();
        session.Notice += notices.Enqueue;
        var before = fixture.Snapshot().Tags;
        var audit = AuditCount(fixture);
        fixture.Edit(ScreenFile, json =>
        {
            json["nodes"]![1]!["tagBindings"]!["status"] = "spare";
            json["nodes"]![1]!["tagBindings"]!["interlock"] = "temperature"; // Older error unrelated to the candidate.
        });
        Assert.Equal(Status, (await session.CaptureAsync()).Project.Screens["main"].Data.Nodes[1].TagBindings["status"]);

        var candidate = Candidate(before.Json);
        candidate["tags"]!.AsArray()[^1]!["dataType"] = "int16";
        using var rejected = await Put(client, candidate, before.Etag);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var blocking = Assert.Single((await ReadJson(rejected)).GetProperty("diagnostics").EnumerateArray());
        Assert.Equal("HMI007", blocking.GetProperty("code").GetString());
        Assert.Contains("spare", blocking.GetProperty("message").GetString());
        Assert.Equal(before.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
        Assert.Equal(audit, AuditCount(fixture));
        Assert.Empty(notices);

        candidate["tags"]!.AsArray()[^1]!["dataType"] = "bool";
        candidate["tags"]!.AsArray()[^1]!["name"] = "备用信号";
        using var saved = await Put(client, candidate, before.Etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        Assert.NotEqual($"\"{before.Etag}\"", saved.Headers.ETag!.Tag);
        using var conflict = await Put(client, Candidate(before.Json), before.Etag);
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        Assert.Equal(saved.Headers.ETag.Tag.Trim('"'), (await ReadJson(conflict)).GetProperty("currentEtag").GetString());
        Assert.Equal("备用信号", fixture.Snapshot().Tags.Data.Tags[^1].Name);
        Assert.Equal(audit + 1, AuditCount(fixture));
        using var log = await client.GetAsync("/api/audit?action=tags.save", Ct);
        Assert.Equal("engineer", Assert.Single((await ReadJson(log)).GetProperty("items").EnumerateArray()).GetProperty("actor").GetString());
        Assert.Equal("project_reloaded", Assert.Single(notices).Type);
        Assert.Empty(Directory.GetFiles(fixture.Root, "*.bak"));
    }

    [Fact]
    public async Task AddressAdviceStaysInPreviewAndRecognizableNewErrorsBlockSave()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json => json["tags"]![0]!["address"] =
            JsonNode.Parse("""{"s7":{"spec":"DB1.DBX0.8"}}""")); // Inherited address must not block unrelated changes.
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var before = fixture.Snapshot().Tags;
        var candidate = Candidate(before.Json);
        var temperature = candidate["tags"]!.AsArray()[^1]!;
        temperature["address"] = JsonNode.Parse("""{"s7":{"spec":"M100_Motor"},"modbus":{"area":"holdingRegister","offset":5}}""");
        using var preview = await client.PostAsJsonAsync(ValidateUrl, new { catalog = candidate }, Ct);
        var report = (await ReadJson(preview)).Deserialize<DiagnosticsReport>(HmiJson.Options)!;
        Assert.True(report.Valid);
        Assert.Equal(2, report.WarningCount);
        using var saved = await Put(client, candidate, before.Etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        using var runtime = await client.GetAsync("/api/diagnostics", Ct);
        Assert.Equal(0, (await ReadJson(runtime)).GetProperty("warningCount").GetInt32());

        temperature["address"]!["s7"]!["spec"] = "DB1.DBX0.9";
        using var rejected = await Put(client, candidate, saved.Headers.ETag!.Tag.Trim('"'));
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var item = Assert.Single((await ReadJson(rejected)).GetProperty("diagnostics").EnumerateArray());
        Assert.Equal("HMI011", item.GetProperty("code").GetString());
        Assert.EndsWith("/address/s7/spec", item.GetProperty("path").GetString());
    }

    private static JsonObject Candidate(JsonElement catalog) => JsonNode.Parse(catalog.GetRawText())!.AsObject();

    private static async Task<HttpResponseMessage> Upload(HttpClient client, string name, byte[] bytes, int? sheetIndex = null)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(bytes), "file", name);
        if (sheetIndex is { } index) form.Add(new StringContent(index.ToString(System.Globalization.CultureInfo.InvariantCulture)), "sheetIndex");
        return await client.PostAsync(ParseUrl, form, Ct);
    }

    private static async Task<HttpResponseMessage> Put(HttpClient client, JsonObject catalog, string etag)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(catalog) };
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        return await client.SendAsync(request, Ct);
    }

    private static int AuditCount(SampleProject fixture)
    {
        using var connection = fixture.OpenDatabase();
        using var query = connection.CreateCommand();
        query.CommandText = "SELECT count(*) FROM audit_logs";
        return Convert.ToInt32(query.ExecuteScalar());
    }

    private static (string Path, string Hash)[] ProjectFiles(SampleProject fixture) =>
        Directory.EnumerateFiles(fixture.Root, "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(fixture.Root, path))
            .Where(path => !path.StartsWith(".hmi-runtime", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal)
            .Select(path => (path, ProjectLoader.Hash(File.ReadAllBytes(fixture.PathFor(path)))))
            .ToArray();
}
