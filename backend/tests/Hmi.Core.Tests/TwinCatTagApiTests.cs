using System.Net;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Hmi.Server;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.TwinCatTagSheetTests;

namespace Hmi.Core.Tests;

public sealed class TwinCatTagApiTests
{
    private const string ParseUrl = "/api/tags/import/parse";
    private const string ExportUrl = "/api/tags/export/plcopen";
    private const string ExchangeRequest = """
        {"groupName":"BCDEMO","variables":[
          {"name":"Run","dataType":"bool","description":"模拟风机运行","initialValue":false},
          {"name":"Temp","dataType":"float32","description":"模拟温度 [℃]","initialValue":25},
          {"name":"Speed","dataType":"uint16","description":"模拟转速 [rpm]","initialValue":1500},
          {"name":"Count","dataType":"uint32","description":"模拟累计件数 [件]","initialValue":123456}
        ]}
        """;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task NativeFilesAndDownloadWorkOverKestrelWithoutSavingOrAuditing()
    {
        using var fixture = new SampleProject();
        await using var app = await StartIsolated(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var original = fixture.Snapshot().Tags;
        var screen = File.ReadAllBytes(fixture.PathFor(SampleProject.ScreenFile));
        using var before = await client.GetAsync("/api/tags", Ct);
        var values = (await ReadJson(before)).GetProperty("values");
        var auditCount = AuditCount(fixture);

        foreach (var (file, format) in new[] { ("TwinCAT-BCDEMO.xml", "plcopen"), ("BCDEMO.TcGVL", "tcgvl") })
        {
            using var response = await Upload(client, file, Fixture(file));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var sheet = await ReadJson(response);
            Assert.Equal(format, sheet.GetProperty("sourceKind").GetString());
            Assert.Equal("BCDEMO.Temp", sheet.GetProperty("rows")[2].GetProperty("cells")[0].GetString());
            Assert.Equal("25.0", sheet.GetProperty("rows")[2].GetProperty("cells")[4].GetString());
        }
        using var download = await Export(client, ExchangeRequest);
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("application/xml", download.Content.Headers.ContentType?.MediaType);
        Assert.Equal("attachment", download.Content.Headers.ContentDisposition?.DispositionType);
        Assert.Equal("TwinCAT-BCDEMO.xml", download.Content.Headers.ContentDisposition?.FileNameStar);
        var bytes = await download.Content.ReadAsByteArrayAsync(Ct);
        var xml = XDocument.Parse(Encoding.UTF8.GetString(bytes));
        using var reference = new MemoryStream(Fixture("From-HMI.xml"));
        var expected = XDocument.Load(reference);
        Assert.Equal(expected.Root!.Name, xml.Root!.Name);
        // Compare the complete variable-table subtree against the independently XAE-tested fixture.
        var expectedTable = Assert.Single(expected.Descendants(TwinCatFormat.PlcOpen + "globalVars"));
        var actualTable = Assert.Single(xml.Descendants(TwinCatFormat.PlcOpen + "globalVars"));
        Assert.True(XNode.DeepEquals(expectedTable, actualTable), actualTable.ToString());
        Assert.Equal(new[] { "fileHeader", "contentHeader", "types", "instances", "addData" },
            xml.Root.Elements().Select(element => element.Name.LocalName));
        Assert.Empty(xml.Descendants(TwinCatFormat.PlcOpen + "pou"));
        Assert.Empty(xml.Descendants(TwinCatFormat.PlcOpen + "configuration"));
        using var roundTrip = await Upload(client, "reimport.XML", bytes);
        Assert.Equal(HttpStatusCode.OK, roundTrip.StatusCode);
        Assert.Equal("模拟温度 [℃]", (await ReadJson(roundTrip)).GetProperty("rows")[2].GetProperty("cells")[1].GetString());

        using var csv = await Upload(client, "old.csv", "信号编号,信号名称\n001,旧表"u8.ToArray());
        using var xls = await Upload(client, "old.xls", Fixture("tag-import.xls"));
        foreach (var response in new[] { csv, xls })
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.False((await ReadJson(response)).TryGetProperty("sourceKind", out _));
        }
        using var after = await client.GetAsync("/api/tags", Ct);
        Assert.Equal(before.Headers.ETag, after.Headers.ETag);
        Assert.True(JsonElement.DeepEquals(values, (await ReadJson(after)).GetProperty("values")));
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
        Assert.Equal(screen, File.ReadAllBytes(fixture.PathFor(SampleProject.ScreenFile)));
        Assert.Equal(auditCount, AuditCount(fixture));
    }

    [Fact]
    public async Task ReportsSelectableErrorsAndRespectsBoundsOnTheHttpRoutes()
    {
        using var fixture = new SampleProject();
        await using var app = await StartIsolated(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        const string sensitiveLiteral = "PrivateFunction(Password123)";
        var xml = PlcOpen(Table("Bad", $"<variable name='V'><type><INT/></type><initialValue><simpleValue value='{sensitiveLiteral}'/></initialValue></variable>") +
            Table("Good", "<variable name='V'><type><BOOL/></type></variable>"));
        var bytes = Encoding.UTF8.GetBytes(xml);
        using var rejected = await Upload(client, "variables.xml", bytes);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var failure = await ReadJson(rejected);
        Assert.Equal("INVALID_TWINCAT_VARIABLE", failure.GetProperty("code").GetString());
        Assert.Equal(new[] { "Bad", "Good" }, failure.GetProperty("sheets").EnumerateArray().Select(sheet => sheet.GetString()));
        Assert.Equal(0, failure.GetProperty("sheetIndex").GetInt32());
        Assert.False(failure.TryGetProperty("rows", out _));
        Assert.DoesNotContain(sensitiveLiteral, failure.GetRawText());
        using var selected = await Upload(client, "variables.xml", bytes, 1);
        Assert.Equal(HttpStatusCode.OK, selected.StatusCode);
        Assert.Equal(JsonValueKind.Null, (await ReadJson(selected)).GetProperty("rows")[1].GetProperty("cells")[4].ValueKind);

        using var wrongXml = await Upload(client, "internal-config.xml", "<configuration auth='a-private-payload'/>"u8.ToArray());
        Assert.Equal(HttpStatusCode.BadRequest, wrongXml.StatusCode);
        var wrongFile = await ReadJson(wrongXml);
        Assert.Equal("INVALID_TWINCAT_FILE", wrongFile.GetProperty("code").GetString());
        Assert.DoesNotContain("a-private-payload", wrongFile.GetRawText());
        using var tooLarge = await Upload(client, "large.xml", new byte[TagSheetParser.MaxFileBytes + 1]);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, tooLarge.StatusCode);
        Assert.Equal("TAG_IMPORT_LIMIT", (await ReadJson(tooLarge)).GetProperty("code").GetString());

        using var export = await Export(client, """{"groupName":"G","variables":[{"name":"Run","dataType":"bool","initialValue":"hidden-source"}]}""");
        Assert.Equal(HttpStatusCode.BadRequest, export.StatusCode);
        var exportError = await ReadJson(export);
        Assert.Equal("INVALID_TWINCAT_EXPORT", exportError.GetProperty("code").GetString());
        Assert.Contains("Run", exportError.GetProperty("message").GetString());
        Assert.DoesNotContain("hidden-source", exportError.GetRawText());
        using var invalidUnicode = await Export(client, """{"groupName":"G","variables":[{"name":"Run","dataType":"bool","description":"\uD800"}]}""");
        Assert.Equal("INVALID_TWINCAT_EXPORT", (await ReadJson(invalidUnicode)).GetProperty("code").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, invalidUnicode.StatusCode);
        using var oversized = await Export(client, new string(' ', TagSheetParser.MaxFileBytes + 1));
        Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);
        Assert.Equal("INVALID_TWINCAT_EXPORT", (await ReadJson(oversized)).GetProperty("code").GetString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExportEnforcesTheJsonByteLimitWithAndWithoutContentLength(bool chunked)
    {
        using var fixture = new SampleProject();
        await using var app = await StartIsolated(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        if (chunked) client.DefaultRequestHeaders.TransferEncodingChunked = true;

        // Trailing JSON whitespace changes the byte count without changing the exported variables.
        var padding = TagSheetParser.MaxFileBytes - Encoding.UTF8.GetByteCount(ExchangeRequest);
        var atLimit = ExchangeRequest.PadRight(ExchangeRequest.Length + padding);
        using var download = await Export(client, atLimit);
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("application/xml", download.Content.Headers.ContentType?.MediaType);

        using var oversized = await Export(client, atLimit + " ");
        Assert.Equal(HttpStatusCode.BadRequest, oversized.StatusCode);
        var error = await ReadJson(oversized);
        Assert.Equal("INVALID_TWINCAT_EXPORT", error.GetProperty("code").GetString());
        Assert.Equal("变量表请求不能超过 10 MiB。", error.GetProperty("message").GetString());
    }

    [Fact]
    public async Task BothEndpointsRequireTheCurrentEngineerOrAdminSessionInDevelopment()
    {
        using var fixture = new SampleProject();
        await using (var app = await StartIsolated(fixture))
        {
            foreach (var (user, password, status) in new (string?, string, HttpStatusCode)[]
            {
                (null, "", HttpStatusCode.Unauthorized),
                ("viewer", "view123", HttpStatusCode.Forbidden),
                ("operator", "op123", HttpStatusCode.Forbidden),
                ("engineer", "eng123", HttpStatusCode.OK),
                ("admin", "admin123", HttpStatusCode.OK)
            })
            {
                using var client = Client(app);
                if (user is not null) await Login(client, user, password);
                await Verify(client, status);
                if (user == "engineer")
                {
                    using var logout = await client.PostAsync("/api/auth/logout", null, Ct);
                    logout.EnsureSuccessStatusCode();
                    await Verify(client, HttpStatusCode.Unauthorized);
                }
            }
        }
        using var production = new SampleProject();
        await using var productionApp = await StartIsolated(production, "production");
        using var admin = Client(productionApp);
        await Login(admin, "admin", ProductionPassword);
        await Verify(admin, HttpStatusCode.Forbidden);

        static async Task Verify(HttpClient client, HttpStatusCode expected)
        {
            using var upload = await Upload(client, "variables.TcGVL", Fixture("BCDEMO.TcGVL"));
            using var export = await Export(client, ExchangeRequest);
            Assert.Equal(expected, upload.StatusCode);
            Assert.Equal(expected, export.StatusCode);
        }
    }

    [Fact]
    public async Task CancelingAnIncompleteMultipartUploadLeavesTheCatalogUsable()
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        await using var app = await StartIsolated(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var canceled = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        using var part = new IncompleteUpload();
        var pending = client.PostAsync(ParseUrl, part, canceled.Token);
        await part.Started.Task.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        await canceled.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => { using var response = await pending; });

        using var next = await Upload(client, "next.xml", Fixture("TwinCAT-BCDEMO.xml"));
        Assert.Equal(HttpStatusCode.OK, next.StatusCode);
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
    }

    private sealed class IncompleteUpload : HttpContent
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public IncompleteUpload() => Headers.ContentType = new("multipart/form-data") { Parameters = { new("boundary", "test-boundary") } };

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            SerializeToStreamAsync(stream, context, CancellationToken.None);

        protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken)
        {
            await stream.WriteAsync("--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"test.xml\"\r\n\r\n<project>"u8.ToArray(),
                cancellationToken);
            await stream.FlushAsync(cancellationToken);
            Started.TrySetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        }

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }

    private static Task<RunningApp> StartIsolated(SampleProject fixture, string mode = "dev")
    {
        string[] options = ["--HMI_AI_CONFIG_PATH", fixture.PathFor(".hmi-runtime/ai-config.json")];
        if (mode == "production") options = [.. options, "--HMI_ADMIN_PASSWORD", ProductionPassword];
        return Start(fixture, mode, options);
    }

    private static async Task<HttpResponseMessage> Upload(HttpClient client, string file, byte[] bytes, int sheetIndex = 0)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(bytes), "file", file);
        form.Add(new StringContent(sheetIndex.ToString(System.Globalization.CultureInfo.InvariantCulture)), "sheetIndex");
        form.Add(new StringContent("auto"), "encoding");
        return await client.PostAsync(ParseUrl, form, Ct);
    }

    private static async Task<HttpResponseMessage> Export(HttpClient client, string json)
    {
        using var request = new StringContent(json, Encoding.UTF8, "application/json");
        return await client.PostAsync(ExportUrl, request, Ct);
    }

    private static long AuditCount(SampleProject fixture)
    {
        using var connection = fixture.OpenDatabase();
        using var query = connection.CreateCommand();
        query.CommandText = "SELECT count(*) FROM audit_logs";
        return (long)query.ExecuteScalar()!;
    }
}
