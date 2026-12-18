using System.IO.Pipelines;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Hmi.Runtime.Ads;
using Hmi.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class TwinCatSnapshotApiTests
{
    private const string FilesUrl = "/api/tags/import/twincat-symbols";
    private const string AdsUrl = "/api/ads/snapshot";
    private static readonly object Target = new { amsNetId = "local", adsPort = 851 };
    private static readonly byte[] Example = Encoding.UTF8.GetBytes(OfflineTmcTests.Example);
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task RequiresDevelopmentEngineerAndChecksOnlineTargetBeforeConnecting()
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var guest = Client(app);
        await BothDenied(guest, HttpStatusCode.Unauthorized);
        await Login(guest, "operator", "op123");
        await BothDenied(guest, HttpStatusCode.Forbidden);
        using var engineer = Client(app);
        await Login(engineer, "engineer", "eng123");
        using var blocked = await engineer.PostAsJsonAsync(AdsUrl, new { amsNetId = "local", adsPort = 852 }, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, blocked.StatusCode);
        Assert.Equal("ADS_TARGET_NOT_ALLOWED", (await ReadJson(blocked)).GetProperty("code").GetString());
        foreach (var body in new object[]
        {
            new { amsNetId = "local" },
            new { amsNetId = "local", adsPort = 851, timeoutMs = 199 },
            new { amsNetId = "local", adsPort = 851, timeoutMs = 30001 },
            new { amsNetId = "local", adsPort = 851, parentPath = "MAIN" }
        })
        {
            using var invalid = await engineer.PostAsJsonAsync(AdsUrl, body, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }

        using var production = new SampleProject();
        await using var prod = await StartServer(production, ads, "production");
        using var admin = Client(prod);
        await Login(admin, "admin", ProductionPassword);
        await BothDenied(admin, HttpStatusCode.Forbidden);
        Assert.Equal(0, ads.Created);

        static async Task BothDenied(HttpClient client, HttpStatusCode expected)
        {
            using var upload = await Upload(client, ("a.tmc", "a.tmc", Example));
            using var online = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
            Assert.Equal(expected, upload.StatusCode);
            Assert.Equal(expected, online.StatusCode);
        }
    }

    [Fact]
    public async Task FileImportPreservesPathsAndDoesNotCallAdsOrChangeTheProject()
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var upload = await Upload(client, ("应用.TMC", "工程/应用.TMC", Example));
        Assert.Equal(HttpStatusCode.OK, upload.StatusCode);
        var result = await ReadJson(upload);
        Assert.True(result.GetProperty("complete").GetBoolean());
        Assert.Equal("tmc", result.GetProperty("origin").GetString());
        Assert.Equal("Demo", result.GetProperty("plcProject").GetString());
        Assert.False(result.TryGetProperty("symbolVersion", out _));
        var speed = result.GetProperty("nodes").EnumerateArray().Single(e =>
            e.GetProperty("node").GetProperty("symbolPath").GetString() == "MAIN.axes.drive.cells[2,1].speed");
        Assert.Equal("MAIN.axes.drive.cells[2,1]", speed.GetProperty("parentPath").GetString());
        Assert.Equal("  速度 [m/s]  ", speed.GetProperty("node").GetProperty("comment").GetString());

        const string gvl = """
            <TcPlcObject><GVL Name="GVL"><Declaration><![CDATA[{attribute 'qualified_only'}
            VAR_GLOBAL
              axis : ST_Axis;
            END_VAR
            ]]></Declaration></GVL></TcPlcObject>
            """;
        const string dut = """
            <TcPlcObject><DUT Name="ST_Axis"><Declaration><![CDATA[TYPE ST_Axis :
            STRUCT
              speed : LREAL;
            END_STRUCT
            END_TYPE
            ]]></Declaration></DUT></TcPlcObject>
            """;
        using var source = await Upload(client,
            ("GVL.TcGVL", "Project/Variables/GVL.TcGVL", Encoding.UTF8.GetBytes(gvl)),
            ("ST_Axis.TcDUT", "Project/Types/ST_Axis.TcDUT", Encoding.UTF8.GetBytes(dut)));
        Assert.Equal(HttpStatusCode.OK, source.StatusCode);
        var declarations = await ReadJson(source);
        Assert.Equal("source", declarations.GetProperty("origin").GetString());
        Assert.False(declarations.GetProperty("complete").GetBoolean());
        Assert.Contains(declarations.GetProperty("nodes").EnumerateArray(),
            e => e.GetProperty("node").GetProperty("symbolPath").GetString() == "GVL.axis.speed");
        Assert.Equal(original.Tags.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
        Assert.Equal(original.Screens["main"].Bytes, File.ReadAllBytes(fixture.PathFor(SampleProject.ScreenFile)));
        Assert.Equal(0, ads.Created);
    }

    [Fact]
    public async Task RejectsUnpairedNamesTraversalDuplicatePathsMixedSourcesAndDtd()
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "admin", "admin123");
        foreach (var path in new[] { null, "other.tmc", "../a.tmc", "/a.tmc", @"..\a.tmc", "C:/a.tmc", "P/../a.tmc", "P//a.tmc" })
        {
            using var response = await Upload(client, ("a.tmc", path, Example));
            await Invalid(response, "INVALID_IMPORT_REQUEST");
        }
        using var duplicate = await Upload(client, ("a.TcGVL", "Dir/a.TcGVL", Example), ("A.TcGVL", "dir/A.TcGVL", Example));
        await Invalid(duplicate, "INVALID_IMPORT_REQUEST");
        using var mixed = await Upload(client, ("a.tmc", "a.tmc", Example), ("a.tpy", "a.tpy", Example));
        await Invalid(mixed, "INVALID_IMPORT_REQUEST");
        using var project = await Upload(client, ("a.plcproj", "a.plcproj", Example));
        await Invalid(project, "INVALID_IMPORT_REQUEST");
        using var zip = await Upload(client, ("a.zip", "a.zip", Example));
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, zip.StatusCode);
        using var dtd = await Upload(client, ("a.tmc", "a.tmc", Encoding.UTF8.GetBytes(
            "<!DOCTYPE TcModuleClass [<!ENTITY test SYSTEM 'file:///private-value'>]>" + OfflineTmcTests.Example)));
        await Invalid(dtd, "INVALID_TWINCAT_FILE");
        Assert.DoesNotContain("private-value", await dtd.Content.ReadAsStringAsync(Ct));
        Assert.Equal(0, ads.Created);

        static async Task Invalid(HttpResponseMessage response, string code)
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var error = await ReadJson(response);
            Assert.Equal(code, error.GetProperty("code").GetString());
            Assert.False(string.IsNullOrWhiteSpace(error.GetProperty("message").GetString()));
            Assert.False(error.TryGetProperty("nodes", out _));
        }
    }

    [Fact]
    public async Task AbortingAPartiallyReceivedFileCancelsTheServerReader()
    {
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var pipe = new Pipe();
        var context = new DefaultHttpContext { RequestAborted = cancel.Token };
        context.Request.ContentType = "multipart/form-data; boundary=partial";
        await using var stream = pipe.Reader.AsStream();
        context.Request.Body = stream;
        await pipe.Writer.WriteAsync(
            "--partial\r\nContent-Disposition: form-data; name=\"files\"; filename=\"a.tmc\"\r\n\r\n<TcModuleClass>"u8.ToArray(), Ct);
        var pending = TwinCatUpload.ReadAsync(context.Request);
        Assert.False(pending.IsCompleted);
        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        await pipe.Writer.CompleteAsync();
    }

    [Fact]
    public async Task CountsFileBytesAcrossPartsIncludingChunkedUploadsAndLimitsFileCount()
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var exact = new byte[16 * 1024 * 1024];
        Example.CopyTo(exact, 0);
        exact.AsSpan(Example.Length).Fill((byte)' ');
        using var ok = await Upload(client, ("a.tmc", "a.tmc", exact));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        using var request = new HttpRequestMessage(HttpMethod.Post, FilesUrl)
        {
            Content = Form(("a.TcGVL", "a.TcGVL", exact), ("b.TcDUT", "b.TcDUT", [1]))
        };
        request.Headers.TransferEncodingChunked = true;
        using var tooLarge = await client.SendAsync(request, Ct);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, tooLarge.StatusCode);
        Assert.Equal("TAG_IMPORT_LIMIT", (await ReadJson(tooLarge)).GetProperty("code").GetString());
        using var many = await Upload(client, Enumerable.Range(0, 257)
            .Select(i => ($"{i}.TcGVL", (string?)$"{i}.TcGVL", new byte[] { 1 })).ToArray());
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, many.StatusCode);
        Assert.Equal(0, ads.Created);
    }

    [Fact]
    public async Task OnlineLoadsOneUnfilteredTreeAndRejectsVersionChanges()
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var response = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal((1, 1, 1), (ads.Created, ads.Loads, ads.Disposed));
        var json = await ReadJson(response);
        Assert.Equal("ads-online", json.GetProperty("origin").GetString());
        Assert.Equal(7u, json.GetProperty("symbolVersion").GetUInt32());
        Assert.True(json.GetProperty("complete").GetBoolean());
        var nodes = json.GetProperty("nodes").EnumerateArray().Select(n => n.GetProperty("node")).ToArray();
        var entries = nodes.ToDictionary(node => node.GetProperty("symbolPath").GetString()!);
        Assert.True(entries["Global_Version.flag"].GetProperty("isSystem").GetBoolean());
        Assert.False(entries["GVL.counter"].GetProperty("canBind").GetBoolean());
        Assert.Equal("[1..501]", entries["GVL.arr"].GetProperty("arrayBounds").GetString());
        Assert.Equal("float32", entries["GVL.arr[501]"].GetProperty("hmiType").GetString());
        Assert.Equal("原始注释", entries["GVL.arr[1]"].GetProperty("comment").GetString());
        Assert.Equal(0x4020, entries["GVL.counter"].GetProperty("sourceIndexGroup").GetInt32());

        ads.VersionAfterLoad = 8;
        using var changed = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
        Assert.Equal(HttpStatusCode.BadGateway, changed.StatusCode);
        Assert.Equal("HMI_ADS_SYMBOLS_CHANGED", (await ReadJson(changed)).GetProperty("code").GetString());
        Assert.Equal(2, ads.Loads);
        ads.Version = ads.VersionAfterLoad = null;
        using var unverified = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
        Assert.False((await ReadJson(unverified)).GetProperty("complete").GetBoolean());
        ads.Version = ads.VersionAfterLoad = 9;
        foreach (var incomplete in new AdsRawSymbol[][]
        {
            [],
            [new("a", "a", "FB_Test", IsContainer: true)],
            [new("a", "a", "Missing") { HasUnresolvedType = true }],
            [new("a", "a", "ARRAY", ArrayDimensions: [new(1, 3)], Children: [new("a[1]", "[1]", "INT")])],
            [new("a", "a", "INT", IsRecursive: true)]
        })
        {
            ads.Roots = incomplete;
            using var partial = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
            var result = await ReadJson(partial);
            Assert.False(result.GetProperty("complete").GetBoolean());
            Assert.NotEmpty(result.GetProperty("warnings").EnumerateArray());
        }
        ads.Roots = [new("a", "a", "REAL"), new("A", "A", "REAL")];
        using var ambiguous = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
        Assert.Equal(HttpStatusCode.BadGateway, ambiguous.StatusCode);
        ads.Roots = [new("a", "a", "ARRAY", ArrayDimensions: [new(1, 1)], Children: [new("a[0]", "[0]", "INT")])];
        using var wrongIndex = await client.PostAsJsonAsync(AdsUrl, Target, Ct);
        Assert.Equal(HttpStatusCode.BadGateway, wrongIndex.StatusCode);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OnlineCancellationAndTimeoutStopTheReadAndDisposeTheClient(bool abort)
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds { Block = true };
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var pending = client.PostAsJsonAsync(AdsUrl,
            new { amsNetId = "local", adsPort = 851, timeoutMs = abort ? 30000 : 200 }, cancel.Token);
        await ads.Started.Task.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        if (abort)
        {
            await cancel.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => { using var _ = await pending; });
        }
        else
        {
            using var response = await pending.WaitAsync(TimeSpan.FromSeconds(5), Ct);
            Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
            Assert.Equal("HMI_ADS_TIMEOUT", (await ReadJson(response)).GetProperty("code").GetString());
        }
        await ads.Released.Task.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        Assert.Equal(1, ads.Loads);
        Assert.Equal(1, ads.Disposed);
    }

    [Fact]
    public async Task ValidatesSavesAndReloadsSourceEvidenceOnAdsAndSimulatorTags()
    {
        using var fixture = new SampleProject();
        var ads = new FakeAds();
        await using var app = await StartServer(fixture, ads);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var before = await client.GetAsync("/api/tags", Ct);
        var original = fixture.Snapshot().Tags.Data;
        var meta = new TagSourceMeta("tmc", "MAIN.axes.drive.cells[2,1].speed", "LREAL", "Demo",
            "  速度 [m/s]  ", "2026-12-17T12:00:00.000Z", Status: "active", ArrayBounds: "[1..2,-1..1]");
        var preserved = original.Tags.Single(t => t.Id == "temperature") with { SourceMeta = meta };
        var online = new TagDefinition("signal", "设备速度", "float64", "ro", "beckhoff",
            Address: new(Ads: new(meta.SymbolPath, meta.RawType)),
            SourceMeta: new("ads-online", meta.SymbolPath, meta.RawType, SymbolVersion: 7, Status: "missing"));
        var catalog = original with
        {
            Devices = [.. original.Devices, new("beckhoff", "beckhoff-ads", false, Ads: new("local"))],
            Tags = [.. original.Tags.Where(t => t.Id != preserved.Id), preserved, online]
        };
        using var validate = await client.PostAsJsonAsync("/api/tags/validate", new { catalog }, HmiJson.Options, Ct);
        Assert.True((await ReadJson(validate)).GetProperty("valid").GetBoolean());
        using var request = new HttpRequestMessage(HttpMethod.Put, "/api/tags")
        {
            Content = JsonContent.Create(catalog, options: HmiJson.Options)
        };
        request.Headers.IfMatch.Add(before.Headers.ETag!);
        using var saved = await client.SendAsync(request, Ct);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        using var reloaded = await client.GetAsync("/api/tags", Ct);
        Assert.Equal(saved.Headers.ETag, reloaded.Headers.ETag);
        var tags = (await ReadJson(reloaded)).GetProperty("tags").EnumerateArray().ToArray();
        Assert.False(tags[0].TryGetProperty("sourceMeta", out _));
        Assert.Equal("missing", tags[^1].GetProperty("sourceMeta").GetProperty("status").GetString());
        Assert.False(tags[^1].GetProperty("sourceMeta").TryGetProperty("plcProject", out _));
        Assert.Equal(meta.SymbolPath, tags[^1].GetProperty("address").GetProperty("ads").GetProperty("symbolPath").GetString());
        var disk = fixture.Snapshot().Tags.Data;
        Assert.Equal(meta, disk.Tags[^2].SourceMeta);
        Assert.Equal(preserved.History, disk.Tags[^2].History);
        Assert.Equal(preserved.Alarm, disk.Tags[^2].Alarm);
        Assert.Equal(online.SourceMeta, disk.Tags[^1].SourceMeta);
        Assert.Equal(0, ads.Created);
    }

    [Fact]
    public void SchemaRejectsInventedOrMalformedEvidence()
    {
        var minimal = new TagSourceMeta("source", "GVL.value", "BOOL");
        foreach (var invalid in new[]
        {
            minimal with { Origin = "manual" }, minimal with { SymbolPath = " " }, minimal with { RawType = "" },
            minimal with { Status = "good" }, minimal with { SyncedAt = "yesterday" }
        })
        {
            var catalog = new TagCatalog("1.0", [new("sim", "simulator", true)],
                [new("value", "值", "bool", "ro", "sim", SourceMeta: invalid)]);
            var bytes = JsonSerializer.SerializeToUtf8Bytes(catalog, HmiJson.Options);
            Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        }
    }

    private static async Task<RunningApp> StartServer(SampleProject fixture, FakeAds factory, string mode = "dev")
    {
        var args = new List<string>(fixture.ServerArgs(mode)) { "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json") };
        if (mode == "production") args.AddRange(["--HMI_ADMIN_PASSWORD", ProductionPassword]);
        var app = HmiApplication.Build([.. args], services =>
        {
            services.AddSingleton<IAdsReadOnlyClientFactory>(factory);
            services.AddSingleton(new AdsTargets("local:851"));
        });
        try
        {
            await app.StartAsync(Ct);
            return new RunningApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static async Task<HttpResponseMessage> Upload(HttpClient client, params (string Name, string? Path, byte[] Bytes)[] files)
    {
        using var form = Form(files);
        return await client.PostAsync(FilesUrl, form, Ct);
    }

    private static MultipartFormDataContent Form(params (string Name, string? Path, byte[] Bytes)[] files)
    {
        var form = new MultipartFormDataContent();
        foreach (var (name, path, bytes) in files)
        {
            form.Add(new ByteArrayContent(bytes), "files", name);
            if (path is not null) form.Add(new StringContent(path), "paths");
        }
        return form;
    }

    private sealed class FakeAds : IAdsReadOnlyClientFactory
    {
        public int Created;
        public int Disposed;
        public int Loads;
        public uint? Version = 7;
        public uint? VersionAfterLoad = 7;
        public bool Block;
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Released { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public IReadOnlyList<AdsRawSymbol> Roots =
        [
            new("GVL", "GVL", "", IsContainer: true, Children:
            [
                new("counter", "counter", "LINT", IndexGroup: 0x4020),
                new("arr", "arr", "ARRAY", ArrayDimensions: [new(1, 501)], ArrayElementTemplate: new("", "", "REAL"),
                    Comment: "原始注释")
            ]),
            new("Global_Version.flag", "flag", "BOOL")
        ];

        public IAdsReadOnlyClient Create()
        {
            Created++;
            return new Reader(this);
        }

        private sealed class Reader(FakeAds owner) : IAdsReadOnlyClient
        {
            private bool _loaded;

            public Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
            {
                Assert.Equal(new AdsEndpoint("local", 851), endpoint);
                return Task.CompletedTask;
            }

            public Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct) =>
                Task.FromResult(new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, _loaded ? owner.VersionAfterLoad : owner.Version));

            public async Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
            {
                _loaded = true;
                owner.Loads++;
                owner.Started.TrySetResult();
                if (owner.Block) await Task.Delay(Timeout.Infinite, ct);
                return owner.Roots;
            }

            public ValueTask DisposeAsync()
            {
                owner.Disposed++;
                owner.Released.TrySetResult();
                return ValueTask.CompletedTask;
            }

            public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(IReadOnlyList<string> paths, CancellationToken ct) =>
                throw new NotSupportedException();
            public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct) => throw new NotSupportedException();
            public Task<AdsSumReadResult> SumHandleReadAsync(IReadOnlyList<AdsHandleReadRequest> requests, CancellationToken ct) =>
                throw new NotSupportedException();
        }
    }
}
