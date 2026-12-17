using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using Hmi.Runtime.Ads;
using Hmi.Server;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class AdsEndpointsTests
{
    private const string TestUrl = "/api/ads/test";
    private const string SymbolsUrl = "/api/ads/symbols";
    private const string PreviewUrl = "/api/tags/import/ads-preview";
    private const string ProductionPassword = "ads-endpoints-production-admin";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AdsEndpointsEnforceAuthenticationRoleAndDevelopmentMode()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        server.SetSymbols(SampleSymbols());
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartAsync(fixture, factory, new AdsTargets("local:851"));
        var previewBody = PreviewBody();

        foreach (var (user, password, expected) in new (string?, string, HttpStatusCode)[]
        {
            (null, "", HttpStatusCode.Unauthorized),
            ("viewer", "view123", HttpStatusCode.Forbidden),
            ("operator", "op123", HttpStatusCode.Forbidden),
            ("engineer", "eng123", HttpStatusCode.OK),
            ("admin", "admin123", HttpStatusCode.OK)
        })
        {
            using var client = app.CreateClient();
            if (user is not null) await Login(client, user, password);
            using var test = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct);
            using var symbols = await client.PostAsJsonAsync(SymbolsUrl, new { amsNetId = "local", adsPort = 851 }, Ct);
            using var preview = await client.PostAsJsonAsync(PreviewUrl, previewBody, Ct);
            Assert.Equal(expected, test.StatusCode);
            Assert.Equal(expected, symbols.StatusCode);
            Assert.Equal(expected, preview.StatusCode);
        }

        using var productionFixture = new SampleProject();
        var productionFactory = new TestAdsClientFactory(new TestAdsServer());
        await using var production = await StartAsync(productionFixture, productionFactory, new AdsTargets("local:851"),
            "production");
        using var admin = production.CreateClient();
        await Login(admin, "admin", ProductionPassword);
        using var prodTest = await admin.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct);
        using var prodSymbols = await admin.PostAsJsonAsync(SymbolsUrl, new { amsNetId = "local", adsPort = 851 }, Ct);
        using var prodPreview = await admin.PostAsJsonAsync(PreviewUrl, PreviewBody(), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, prodTest.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, prodSymbols.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, prodPreview.StatusCode);
        Assert.Equal(0, productionFactory.CreateCount);
    }

    [Fact]
    public async Task AdsTargetAllowlistBlocksBeforeCreatingAnyClient()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        var factory = new TestAdsClientFactory(server);
        await using (var blocked = await StartAsync(fixture, factory, new AdsTargets(null, localAmsNetId: "5.12.34.56.1.1")))
        {
            using var client = blocked.CreateClient();
            await Login(client, "engineer", "eng123");
            foreach (var url in new[] { TestUrl, SymbolsUrl })
            {
                using var response = await client.PostAsJsonAsync(url, new { amsNetId = "local", adsPort = 851 }, Ct);
                Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
                var error = await ReadJson(response);
                Assert.Equal("ADS_TARGET_NOT_ALLOWED", error.GetProperty("code").GetString());
                Assert.Contains(AdsTargets.EnvironmentVariableName, error.GetProperty("message").GetString());
            }
            Assert.Equal(0, factory.CreateCount);
        }

        await using (var allowed = await StartAsync(fixture, factory,
            new AdsTargets("local:851", localAmsNetId: "5.12.34.56.1.1")))
        {
            using var client = allowed.CreateClient();
            await Login(client, "engineer", "eng123");
            var invalidTarget = new[]
            {
                new { amsNetId = "127.0.0.1.1", adsPort = 851 },
                new { amsNetId = "LOCAL", adsPort = 851 },
                new { amsNetId = "local", adsPort = 0 },
                new { amsNetId = "local", adsPort = 65536 }
            };
            foreach (var target in invalidTarget)
            {
                using var test = await client.PostAsJsonAsync(TestUrl, target, Ct);
                Assert.Equal(HttpStatusCode.BadRequest, test.StatusCode);
                Assert.Equal("INVALID_ADS_TARGET", (await ReadJson(test)).GetProperty("code").GetString());
                using var symbols = await client.PostAsJsonAsync(SymbolsUrl, target, Ct);
                Assert.Equal(HttpStatusCode.BadRequest, symbols.StatusCode);
                Assert.Equal("INVALID_ADS_TARGET", (await ReadJson(symbols)).GetProperty("code").GetString());
            }
            Assert.Equal(0, factory.CreateCount);

            foreach (var target in new object[]
                     {
                         new { amsNetId = "192.168.10.20.1.1", adsPort = 851 },
                         new { amsNetId = "local", adsPort = 852 }
                     })
            {
                using var test = await client.PostAsJsonAsync(TestUrl, target, Ct);
                Assert.Equal(HttpStatusCode.Forbidden, test.StatusCode);
                Assert.Equal("ADS_TARGET_NOT_ALLOWED", (await ReadJson(test)).GetProperty("code").GetString());
                using var symbols = await client.PostAsJsonAsync(SymbolsUrl, target, Ct);
                Assert.Equal(HttpStatusCode.Forbidden, symbols.StatusCode);
                Assert.Equal("ADS_TARGET_NOT_ALLOWED", (await ReadJson(symbols)).GetProperty("code").GetString());
            }
            Assert.Equal(0, factory.CreateCount);

            using var badMaxNodes = await client.PostAsJsonAsync(SymbolsUrl,
                new { amsNetId = "local", adsPort = 851, maxNodes = 0 }, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, badMaxNodes.StatusCode);
            Assert.Equal("INVALID_ADS_QUERY", (await ReadJson(badMaxNodes)).GetProperty("code").GetString());
            using var badArray = await client.PostAsJsonAsync(SymbolsUrl,
                new { amsNetId = "local", adsPort = 851, maxArrayExpand = -1 }, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, badArray.StatusCode);
            Assert.Equal("INVALID_ADS_QUERY", (await ReadJson(badArray)).GetProperty("code").GetString());
            using var fractionalMax = await client.PostAsync(SymbolsUrl,
                new StringContent("""{"amsNetId":"local","adsPort":851,"maxNodes":1.5}""", Encoding.UTF8,
                    "application/json"), Ct);
            Assert.Equal(HttpStatusCode.BadRequest, fractionalMax.StatusCode);
            Assert.Equal("INVALID_ADS_QUERY", (await ReadJson(fractionalMax)).GetProperty("code").GetString());
            using var badTimeoutTest = await client.PostAsJsonAsync(TestUrl,
                new { amsNetId = "local", adsPort = 851, timeoutMs = 199 }, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, badTimeoutTest.StatusCode);
            using var badTimeoutSymbols = await client.PostAsJsonAsync(SymbolsUrl,
                new { amsNetId = "local", adsPort = 851, timeoutMs = 30001 }, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, badTimeoutSymbols.StatusCode);
            using var duplicateProperty = await client.PostAsync(TestUrl,
                new StringContent("""{"amsNetId":"local","adsPort":851,"adsPort":852}""", Encoding.UTF8,
                    "application/json"), Ct);
            Assert.Equal(HttpStatusCode.BadRequest, duplicateProperty.StatusCode);
            Assert.Equal(0, factory.CreateCount);

            using var okTest = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "127.0.0.1.1.1", adsPort = 851 }, Ct);
            Assert.Equal(HttpStatusCode.OK, okTest.StatusCode);
            using var okSymbols = await client.PostAsJsonAsync(SymbolsUrl, new { amsNetId = "local", adsPort = 851 }, Ct);
            Assert.Equal(HttpStatusCode.OK, okSymbols.StatusCode);
            Assert.Equal(2, factory.CreateCount);
        }
    }

    [Fact]
    public async Task ProgramWiresLocalAmsNetIdIntoAdsTargetAllowlist()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        server.SetSymbols(SampleSymbols());
        var factory = new TestAdsClientFactory(server);
        var resolvedLocal = AdsTargets.TryResolveLocalAmsNetId();
        await using var app = await StartWithFactoryAsync(fixture, factory, targets: null,
            commandLineAdsTargets: "local:851");
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        var allowed = new List<object>
        {
            new { amsNetId = "local", adsPort = 851 },
            new { amsNetId = "127.0.0.1.1.1", adsPort = 851 }
        };
        if (!string.IsNullOrWhiteSpace(resolvedLocal))
            allowed.Add(new { amsNetId = resolvedLocal, adsPort = 851 });
        foreach (var target in allowed)
        {
            using var test = await client.PostAsJsonAsync(TestUrl, target, Ct);
            Assert.Equal(HttpStatusCode.OK, test.StatusCode);
            Assert.True((await ReadJson(test)).GetProperty("reachable").GetBoolean());
            using var symbols = await client.PostAsJsonAsync(SymbolsUrl, target, Ct);
            Assert.Equal(HttpStatusCode.OK, symbols.StatusCode);
        }
        var createdForAllowed = factory.CreateCount;
        Assert.True(createdForAllowed > 0);

        var forbidden = new List<object>
        {
            new { amsNetId = "local", adsPort = 852 },
            new { amsNetId = "10.1.2.3.1.1", adsPort = 851 }
        };
        if (!string.IsNullOrWhiteSpace(resolvedLocal))
            forbidden.Add(new { amsNetId = resolvedLocal, adsPort = 852 });
        foreach (var target in forbidden)
        {
            using var test = await client.PostAsJsonAsync(TestUrl, target, Ct);
            Assert.Equal(HttpStatusCode.Forbidden, test.StatusCode);
            Assert.Equal("ADS_TARGET_NOT_ALLOWED", (await ReadJson(test)).GetProperty("code").GetString());
            using var symbols = await client.PostAsJsonAsync(SymbolsUrl, target, Ct);
            Assert.Equal(HttpStatusCode.Forbidden, symbols.StatusCode);
            Assert.Equal("ADS_TARGET_NOT_ALLOWED", (await ReadJson(symbols)).GetProperty("code").GetString());
        }
        Assert.Equal(createdForAllowed, factory.CreateCount);
    }

    [Fact]
    public async Task AdsTestReportsConnectionStateCountAndFailureDiagnostics()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        server.SetState(new AdsDeviceStateInfo(AdsStateKind.Run, 5, 7, SymbolVersion: 3));
        server.SetSymbols(SampleSymbols());
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartAsync(fixture, factory, new AdsTargets("local:851"));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        using (var response = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.True(body.GetProperty("reachable").GetBoolean());
            Assert.Equal("local", body.GetProperty("amsNetId").GetString());
            Assert.Equal(851, body.GetProperty("adsPort").GetInt32());
            Assert.Equal("Run", body.GetProperty("adsState").GetString());
            Assert.Equal(5, body.GetProperty("rawAdsState").GetInt32());
            Assert.Equal(7, body.GetProperty("deviceState").GetInt32());
            Assert.Equal(3u, body.GetProperty("symbolVersion").GetUInt32());
            Assert.Equal(3, body.GetProperty("symbolCountEstimate").GetInt32());
            Assert.True(body.GetProperty("latencyMs").GetInt64() >= 0);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("diagnostic").ValueKind);
            Assert.Equal(TimeSpan.FromMilliseconds(2000), server.LastTimeout);
            Assert.Equal(1, factory.CreateCount);
            Assert.Equal(1, server.DisposeCount);
        }

        using (var response = await client.PostAsJsonAsync(TestUrl,
                     new { amsNetId = "local", adsPort = 851, timeoutMs = 1500 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(TimeSpan.FromMilliseconds(1500), server.LastTimeout);
        }

        server.SetSymbolsFailure(new AdsClientException("HMI_ADS_SYMBOLS_FAILED", "symbols unavailable"));
        using (var degraded = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, degraded.StatusCode);
            var body = await ReadJson(degraded);
            Assert.True(body.GetProperty("reachable").GetBoolean());
            Assert.Equal("Run", body.GetProperty("adsState").GetString());
            Assert.Equal(JsonValueKind.Null, body.GetProperty("symbolCountEstimate").ValueKind);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("diagnostic").ValueKind);
        }
        server.ClearFailures();

        server.SetConnectFailure(new AdsClientException("HMI_ADS_CONNECT_FAILED", "无法连接到 ADS 目标「local:851」。"));
        using (var failed = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, failed.StatusCode);
            var body = await ReadJson(failed);
            Assert.False(body.GetProperty("reachable").GetBoolean());
            Assert.Equal("local", body.GetProperty("amsNetId").GetString());
            Assert.Equal(851, body.GetProperty("adsPort").GetInt32());
            Assert.Equal(JsonValueKind.Null, body.GetProperty("adsState").ValueKind);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("rawAdsState").ValueKind);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("deviceState").ValueKind);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("symbolVersion").ValueKind);
            Assert.Equal(JsonValueKind.Null, body.GetProperty("symbolCountEstimate").ValueKind);
            Assert.True(body.GetProperty("latencyMs").GetInt64() >= 0);
            var diagnostic = body.GetProperty("diagnostic");
            Assert.Equal("HMI_ADS_CONNECT_FAILED", diagnostic.GetProperty("code").GetString());
            Assert.Contains("local:851", diagnostic.GetProperty("message").GetString());
        }
        Assert.Equal(factory.CreateCount, server.DisposeCount);

        server.SetConnectFailure(new TimeoutException("ADS timed out"));
        using (var timedOut = await client.PostAsJsonAsync(TestUrl, new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, timedOut.StatusCode);
            var body = await ReadJson(timedOut);
            Assert.False(body.GetProperty("reachable").GetBoolean());
            Assert.Equal("HMI_ADS_TIMEOUT", body.GetProperty("diagnostic").GetProperty("code").GetString());
        }
        server.ClearFailures();
    }

    [Fact]
    public async Task AdsSymbolsFiltersNestsSearchesArraysAndReportsDisconnects()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        server.SetState(new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 9));
        server.SetSymbols(SampleSymbols());
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartAsync(fixture, factory, new AdsTargets("local:851"));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        using (var response = await client.PostAsJsonAsync(SymbolsUrl, new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("Run", body.GetProperty("adsState").GetString());
            Assert.Equal(9u, body.GetProperty("symbolVersion").GetUInt32());
            Assert.Equal(3, body.GetProperty("totalCount").GetInt32());
            Assert.Equal(2, body.GetProperty("visibleCount").GetInt32());
            Assert.Equal(1, body.GetProperty("systemHiddenCount").GetInt32());
            Assert.Equal(JsonValueKind.Null, body.GetProperty("parentPath").ValueKind);
            var nodes = body.GetProperty("nodes").EnumerateArray().ToArray();
            Assert.DoesNotContain(nodes, node => node.GetProperty("symbolPath").GetString() == "TwinCAT_SystemInfoVarList");
            var main = nodes.Single(node => node.GetProperty("symbolPath").GetString() == "MAIN");
            Assert.True(main.GetProperty("hasChildren").GetBoolean());
            Assert.Equal(2, main.GetProperty("childCount").GetInt32());
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, excludeSystemVars = false }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal(3, body.GetProperty("visibleCount").GetInt32());
            Assert.Equal(0, body.GetProperty("systemHiddenCount").GetInt32());
            var system = body.GetProperty("nodes").EnumerateArray()
                .Single(node => node.GetProperty("symbolPath").GetString() == "TwinCAT_SystemInfoVarList");
            Assert.True(system.GetProperty("isSystem").GetBoolean());
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, parentPath = "MAIN.PoseObserver_1.Stage1" }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("MAIN.PoseObserver_1.Stage1", body.GetProperty("parentPath").GetString());
            Assert.Equal(1, body.GetProperty("totalCount").GetInt32());
            var node = Assert.Single(body.GetProperty("nodes").EnumerateArray());
            Assert.Equal("MAIN.PoseObserver_1.Stage1.Speed", node.GetProperty("symbolPath").GetString());
            Assert.Equal("DINT", node.GetProperty("rawType").GetString());
            Assert.Equal("int32", node.GetProperty("hmiType").GetString());
            Assert.True(node.GetProperty("canBind").GetBoolean());
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, parentPath = "MAIN.mat" }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal(4, body.GetProperty("totalCount").GetInt32());
            var paths = body.GetProperty("nodes").EnumerateArray()
                .Select(node => node.GetProperty("symbolPath").GetString()).ToArray();
            Assert.Equal(new[] { "MAIN.mat[1,1]", "MAIN.mat[1,2]", "MAIN.mat[2,1]", "MAIN.mat[2,2]" }, paths);
            Assert.All(body.GetProperty("nodes").EnumerateArray(), node =>
            {
                Assert.Equal("REAL", node.GetProperty("rawType").GetString());
                Assert.Equal("float32", node.GetProperty("hmiType").GetString());
                Assert.True(node.GetProperty("canBind").GetBoolean());
            });
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, parentPath = "MAIN" }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var arrayNode = (await ReadJson(response)).GetProperty("nodes").EnumerateArray()
                .Single(node => node.GetProperty("symbolPath").GetString() == "MAIN.mat");
            Assert.Equal("[1..2,1..2]", arrayNode.GetProperty("arrayBounds").GetString());
            Assert.False(arrayNode.GetProperty("canBind").GetBoolean());
            Assert.True(arrayNode.GetProperty("hasChildren").GetBoolean());
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, search = "temp" }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            var node = Assert.Single(body.GetProperty("nodes").EnumerateArray());
            Assert.Equal("GVL.Temp", node.GetProperty("symbolPath").GetString());
            Assert.Equal("float64", node.GetProperty("hmiType").GetString());
        }

        using (var response = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851, parentPath = "GVL" }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var nodes = (await ReadJson(response)).GetProperty("nodes").EnumerateArray().ToArray();
            foreach (var rawType in new[] { "LINT", "ULINT", "LWORD" })
            {
                var node = nodes.Single(item => item.GetProperty("rawType").GetString() == rawType);
                Assert.False(node.GetProperty("canBind").GetBoolean());
                Assert.False(node.TryGetProperty("hmiType", out _));
                Assert.Contains(rawType, node.GetProperty("rejectReason").GetString());
            }
        }

        server.SetConnectFailure(new AdsClientException("HMI_ADS_CONNECT_FAILED", "无法连接到目标。"));
        using (var disconnected = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.BadGateway, disconnected.StatusCode);
            var error = await ReadJson(disconnected);
            Assert.Equal("HMI_ADS_CONNECT_FAILED", error.GetProperty("code").GetString());
            Assert.Contains("无法连接", error.GetProperty("message").GetString());
        }
        server.SetConnectFailure(new AdsClientException("HMI_ADS_SYMBOLS_FAILED", "加载符号表失败。"));
        using (var failedRead = await client.PostAsJsonAsync(SymbolsUrl,
                     new { amsNetId = "local", adsPort = 851 }, Ct))
        {
            Assert.Equal(HttpStatusCode.BadGateway, failedRead.StatusCode);
            Assert.Equal("HMI_ADS_SYMBOLS_FAILED", (await ReadJson(failedRead)).GetProperty("code").GetString());
        }
        server.ClearFailures();
    }

    [Fact]
    public async Task AdsPreviewPreservesExistingConflictsUnsupportedAndSavesCleanCatalog()
    {
        using var fixture = CreatePreviewFixture();
        var server = new TestAdsServer();
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartAsync(fixture, factory, new AdsTargets(null));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        var originalBytes = File.ReadAllBytes(fixture.PathFor("tags.json"));
        var auditBefore = AuditCount(fixture);
        var request = new
        {
            deviceId = "ads1",
            defaultGroup = " 新增组 ",
            selectedSymbols = new object[]
            {
                new { symbolPath = "  gvl.temp  ", rawType = "lreal", name = "试图改名", comment = "不应覆盖" },
                new { symbolPath = "GVL.Counter", rawType = "DINT" },
                new
                {
                    symbolPath = "GVL.NewSpeed", rawType = "REAL", name = "  ", comment = " 新转速 ",
                    sourceIndexGroup = 404u, sourceIndexOffset = 8u
                },
                new { symbolPath = "MAIN.Axis[1].Position", rawType = "LREAL" },
                new { symbolPath = "temperature", rawType = "REAL" },
                new { symbolPath = "GVL.TEMP", rawType = "REAL" },
                new { symbolPath = "GVL.BigCount", rawType = "LINT" },
                new { symbolPath = "MAIN.StructValue", rawType = "STRUCT" },
                new { symbolPath = "MAIN.Text", rawType = "STRING(16)", stringLength = 32 }
            }
        };
        using var response = await client.PostAsJsonAsync(PreviewUrl, request, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal("ads1", body.GetProperty("deviceId").GetString());
        var summary = body.GetProperty("summary");
        Assert.Equal(8, summary.GetProperty("total").GetInt32());
        Assert.Equal(3, summary.GetProperty("createCount").GetInt32());
        Assert.Equal(1, summary.GetProperty("preservedCount").GetInt32());
        Assert.Equal(1, summary.GetProperty("conflictCount").GetInt32());
        Assert.Equal(3, summary.GetProperty("unsupportedCount").GetInt32());

        var items = body.GetProperty("items").EnumerateArray().ToArray();
        var preserved = items.Single(item => item.GetProperty("status").GetString() == "existing_preserved");
        Assert.Equal("gvl.temp", preserved.GetProperty("symbolPath").GetString());
        Assert.Equal("LREAL", preserved.GetProperty("rawType").GetString());
        Assert.Equal("float64", preserved.GetProperty("hmiType").GetString());
        Assert.Equal("ads.temp", preserved.GetProperty("tagId").GetString());
        Assert.Equal(1, preserved.GetProperty("screenRefsCount").GetInt32());
        Assert.Equal(PreservedFieldNames, preserved.GetProperty("preservedFields").EnumerateArray()
            .Select(field => field.GetString()).ToArray());
        var preservedTag = preserved.GetProperty("tag");
        Assert.Equal("ads.temp", preservedTag.GetProperty("id").GetString());
        Assert.Equal("凝露温度", preservedTag.GetProperty("name").GetString());
        Assert.Equal("温度组", preservedTag.GetProperty("group").GetString());
        Assert.Equal("rw", preservedTag.GetProperty("access").GetString());
        Assert.Equal("℃", preservedTag.GetProperty("unit").GetString());
        Assert.Equal("0.0", preservedTag.GetProperty("format").GetString());
        Assert.Equal(20.5, preservedTag.GetProperty("initialValue").GetDouble());
        Assert.Equal("uncertain", preservedTag.GetProperty("initialQuality").GetString());
        Assert.Equal("float64", preservedTag.GetProperty("dataType").GetString());
        Assert.Equal("ads1", preservedTag.GetProperty("deviceId").GetString());
        var alarm = preservedTag.GetProperty("alarm");
        Assert.True(alarm.GetProperty("enabled").GetBoolean());
        Assert.Equal(80, alarm.GetProperty("hh").GetDouble());
        Assert.Equal(70, alarm.GetProperty("h").GetDouble());
        Assert.Equal(10, alarm.GetProperty("l").GetDouble());
        Assert.Equal(5, alarm.GetProperty("ll").GetDouble());
        Assert.Equal("high", alarm.GetProperty("priority").GetString());
        var history = preservedTag.GetProperty("history");
        Assert.True(history.GetProperty("enabled").GetBoolean());
        Assert.Equal("interval", history.GetProperty("mode").GetString());
        Assert.Equal(5, history.GetProperty("intervalSec").GetDouble());
        var preservedAds = preservedTag.GetProperty("address").GetProperty("ads");
        Assert.Equal("gvl.temp", preservedAds.GetProperty("symbolPath").GetString());
        Assert.Equal("LREAL", preservedAds.GetProperty("rawType").GetString());
        Assert.Equal(100u, preservedAds.GetProperty("sourceIndexGroup").GetUInt32());
        Assert.Equal(20u, preservedAds.GetProperty("sourceIndexOffset").GetUInt32());

        Assert.Single(items, item => item.GetProperty("symbolPath").GetString() == "gvl.temp");

        var conflict = items.Single(item => item.GetProperty("status").GetString() == "type_conflict");
        Assert.Equal("GVL.Counter", conflict.GetProperty("symbolPath").GetString());
        Assert.Equal("int16", conflict.GetProperty("existingDataType").GetString());
        Assert.Equal("int32", conflict.GetProperty("incomingHmiType").GetString());
        Assert.False(string.IsNullOrWhiteSpace(conflict.GetProperty("reason").GetString()));
        Assert.Equal("ads.counter", conflict.GetProperty("tagId").GetString());
        Assert.Equal(0, conflict.GetProperty("screenRefsCount").GetInt32());
        var conflictTag = conflict.GetProperty("tag");
        Assert.Equal("计数器", conflictTag.GetProperty("name").GetString());
        Assert.Equal("int16", conflictTag.GetProperty("dataType").GetString());
        Assert.Equal("INT", conflictTag.GetProperty("address").GetProperty("ads").GetProperty("rawType").GetString());

        var speed = items.Single(item => item.GetProperty("symbolPath").GetString() == "GVL.NewSpeed");
        Assert.Equal("create", speed.GetProperty("status").GetString());
        Assert.Equal("float32", speed.GetProperty("hmiType").GetString());
        Assert.Equal("GVL.NewSpeed", speed.GetProperty("tagId").GetString());
        Assert.Equal(0, speed.GetProperty("screenRefsCount").GetInt32());
        var speedTag = speed.GetProperty("tag");
        Assert.Equal("ro", speedTag.GetProperty("access").GetString());
        Assert.Equal("新转速", speedTag.GetProperty("name").GetString());
        Assert.Equal("新增组", speedTag.GetProperty("group").GetString());
        Assert.Equal("float32", speedTag.GetProperty("dataType").GetString());
        Assert.Equal("ads1", speedTag.GetProperty("deviceId").GetString());
        Assert.False(speedTag.TryGetProperty("unit", out _));
        Assert.False(speedTag.TryGetProperty("alarm", out _));
        Assert.False(speedTag.TryGetProperty("history", out _));
        var speedAds = speedTag.GetProperty("address").GetProperty("ads");
        Assert.Equal("GVL.NewSpeed", speedAds.GetProperty("symbolPath").GetString());
        Assert.Equal("REAL", speedAds.GetProperty("rawType").GetString());
        Assert.Equal(404u, speedAds.GetProperty("sourceIndexGroup").GetUInt32());
        Assert.Equal(8u, speedAds.GetProperty("sourceIndexOffset").GetUInt32());

        var fallbackName = items.Single(item => item.GetProperty("symbolPath").GetString() == "MAIN.Axis[1].Position");
        Assert.Equal("create", fallbackName.GetProperty("status").GetString());
        Assert.Equal("Position", fallbackName.GetProperty("tag").GetProperty("name").GetString());

        var idCollision = items.Single(item => item.GetProperty("symbolPath").GetString() == "temperature");
        Assert.Equal("create", idCollision.GetProperty("status").GetString());
        Assert.Equal("ads1.temperature", idCollision.GetProperty("tagId").GetString());

        foreach (var unsupported in items.Where(item => item.GetProperty("status").GetString() == "unsupported"))
        {
            Assert.False(unsupported.TryGetProperty("tagId", out _));
            Assert.False(unsupported.TryGetProperty("tag", out _));
            Assert.False(string.IsNullOrWhiteSpace(unsupported.GetProperty("reason").GetString()));
            Assert.Equal(0, unsupported.GetProperty("screenRefsCount").GetInt32());
        }
        Assert.Contains(items, item => item.GetProperty("rawType").GetString() == "LINT" &&
            item.GetProperty("reason").GetString()!.Contains("LINT"));
        Assert.Contains(items, item => item.GetProperty("rawType").GetString() == "STRUCT" &&
            item.GetProperty("reason").GetString()!.Contains("结构体"));
        Assert.Contains(items, item => item.GetProperty("symbolPath").GetString() == "MAIN.Text" &&
            item.GetProperty("reason").GetString()!.Contains("stringLength"));

        var candidateTags = body.GetProperty("candidateTags").EnumerateArray().ToArray();
        Assert.Equal(4, candidateTags.Length);
        Assert.Equal(new[] { "ads.temp", "GVL.NewSpeed", "MAIN.Axis[1].Position", "ads1.temperature" },
            candidateTags.Select(tag => tag.GetProperty("id").GetString()).ToArray());
        Assert.DoesNotContain(candidateTags, tag => tag.GetProperty("id").GetString() == "ads.counter");

        Assert.Equal(originalBytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
        Assert.Equal(auditBefore, AuditCount(fixture));
        Assert.Equal(0, factory.CreateCount);
        Assert.Equal(originalBytes, fixture.Snapshot().Tags.Bytes);

        var catalog = JsonNode.Parse(originalBytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        foreach (var candidate in candidateTags)
        {
            var node = JsonNode.Parse(candidate.GetRawText())!;
            var id = node["id"]!.GetValue<string>();
            var existingIndex = tags.Select((tag, index) => (tag, index))
                .FirstOrDefault(item => item.tag!["id"]!.GetValue<string>() == id).index;
            if (existingIndex >= 0 && existingIndex < tags.Count &&
                tags[existingIndex]!["id"]!.GetValue<string>() == id)
                tags[existingIndex] = node;
            else
                tags.Add(node);
        }
        using (var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags")
               {
                   Content = new StringContent(catalog.ToJsonString(), Encoding.UTF8, "application/json")
               })
        {
            put.Headers.TryAddWithoutValidation("If-Match", $"\"{fixture.Snapshot().Tags.Etag}\"");
            using var saved = await client.SendAsync(put, Ct);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
            var savedBody = await ReadJson(saved);
            var savedTags = savedBody.GetProperty("tags").EnumerateArray().ToArray();
            var savedSpeed = savedTags.Single(tag => tag.GetProperty("id").GetString() == "GVL.NewSpeed");
            Assert.Equal("ro", savedSpeed.GetProperty("access").GetString());
            Assert.Equal("新转速", savedSpeed.GetProperty("name").GetString());
            var savedPreserved = savedTags.Single(tag => tag.GetProperty("id").GetString() == "ads.temp");
            Assert.Equal("凝露温度", savedPreserved.GetProperty("name").GetString());
            Assert.Equal("℃", savedPreserved.GetProperty("unit").GetString());
            Assert.Equal("rw", savedPreserved.GetProperty("access").GetString());
            Assert.Equal("high", savedPreserved.GetProperty("alarm").GetProperty("priority").GetString());
            Assert.True(savedPreserved.GetProperty("history").GetProperty("enabled").GetBoolean());
        }
    }

    [Theory]
    [InlineData("connect")]
    [InlineData("state")]
    [InlineData("symbols")]
    public async Task AdsTestAndSymbolsApplyTimeoutDeadlineToHungClientCalls(string hangAt)
    {
        using var fixture = new SampleProject();
        var factory = new HangingAdsClientFactory(hangAt);
        await using var app = await StartWithFactoryAsync(fixture, factory, new AdsTargets("local:851"));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        var testClock = Stopwatch.StartNew();
        using var test = await client.PostAsJsonAsync(TestUrl,
            new { amsNetId = "local", adsPort = 851, timeoutMs = 200 }, Ct);
        testClock.Stop();
        Assert.Equal(HttpStatusCode.OK, test.StatusCode);
        var testBody = await ReadJson(test);
        Assert.False(testBody.GetProperty("reachable").GetBoolean());
        Assert.Equal("HMI_ADS_TIMEOUT", testBody.GetProperty("diagnostic").GetProperty("code").GetString());
        Assert.True(testClock.Elapsed < TimeSpan.FromSeconds(5), $"Test endpoint took {testClock.Elapsed}.");

        var symbolsClock = Stopwatch.StartNew();
        using var symbols = await client.PostAsJsonAsync(SymbolsUrl,
            new { amsNetId = "local", adsPort = 851, timeoutMs = 200 }, Ct);
        symbolsClock.Stop();
        Assert.Equal(HttpStatusCode.BadGateway, symbols.StatusCode);
        Assert.Equal("HMI_ADS_TIMEOUT", (await ReadJson(symbols)).GetProperty("code").GetString());
        Assert.True(symbolsClock.Elapsed < TimeSpan.FromSeconds(5), $"Symbols endpoint took {symbolsClock.Elapsed}.");
        Assert.Equal(2, factory.CreateCount);
    }

    [Fact]
    public async Task AdsSymbolsTreatsExplicitNullOptionalIntegersAsDefaults()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        server.SetSymbols(SampleSymbols());
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartWithFactoryAsync(fixture, factory, new AdsTargets("local:851"));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        using var content = new StringContent(
            """{"amsNetId":"local","adsPort":851,"maxNodes":null,"maxArrayExpand":null,"excludeSystemVars":false}""",
            Encoding.UTF8, "application/json");
        using var response = await client.PostAsync(SymbolsUrl, content, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal(3, body.GetProperty("visibleCount").GetInt32());
        Assert.Equal(0, body.GetProperty("systemHiddenCount").GetInt32());
        Assert.Equal(3, body.GetProperty("nodes").GetArrayLength());
    }

    [Fact]
    public async Task AdsEndpointsRejectOversizedAndOutOfDecimalRequestsWithStructuredErrors()
    {
        using var fixture = new SampleProject();
        var server = new TestAdsServer();
        var factory = new TestAdsClientFactory(server);
        await using var app = await StartWithFactoryAsync(fixture, factory, new AdsTargets("local:851"));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        foreach (var url in new[] { TestUrl, SymbolsUrl, PreviewUrl })
        {
            using var content = new ByteArrayContent(new byte[TagSheetParser.MaxFileBytes + 1]);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var response = await client.PostAsync(url, content, Ct);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
            Assert.Equal("TAG_IMPORT_LIMIT", (await ReadJson(response)).GetProperty("code").GetString());
        }

        var badNumbers = new (string Url, string Json, string ExpectedCode)[]
        {
            (TestUrl, """{"amsNetId":"local","adsPort":851,"timeoutMs":1e40}""", "INVALID_ADS_REQUEST"),
            (TestUrl, """{"amsNetId":"local","adsPort":1e40}""", "INVALID_ADS_REQUEST"),
            (SymbolsUrl, """{"amsNetId":"local","adsPort":851,"timeoutMs":1e40}""", "INVALID_ADS_REQUEST"),
            (SymbolsUrl, """{"amsNetId":"local","adsPort":851,"maxNodes":1e40}""", "INVALID_ADS_QUERY"),
            (SymbolsUrl, """{"amsNetId":"local","adsPort":851,"maxArrayExpand":1e40}""", "INVALID_ADS_QUERY")
        };
        foreach (var (url, json, expectedCode) in badNumbers)
        {
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var response = await client.PostAsync(url, content, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.Equal(expectedCode, (await ReadJson(response)).GetProperty("code").GetString());
        }

        var largeIntervalCatalog = """
            {"deviceId":"ads1","catalog":{"schemaVersion":"1.0","devices":[
              {"id":"ads1","protocol":"beckhoff-ads","enabled":true,"pollIntervalMs":1e40,
               "ads":{"amsNetId":"local","adsPort":851}}],"tags":[]},"selectedSymbols":[]}
            """;
        using (var content = new StringContent(largeIntervalCatalog, Encoding.UTF8, "application/json"))
        using (var response = await client.PostAsync(PreviewUrl, content, Ct))
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("INVALID_TAG_VALIDATION", body.GetProperty("code").GetString());
            var diagnostic = Assert.Single(body.GetProperty("diagnostics").EnumerateArray());
            Assert.Equal("HMI001", diagnostic.GetProperty("code").GetString());
            Assert.Equal("/devices/0/pollIntervalMs", diagnostic.GetProperty("path").GetString());
        }

        var largeIntegerInitial = """
            {"deviceId":"ads1","catalog":{"schemaVersion":"1.0","devices":[
              {"id":"ads1","protocol":"beckhoff-ads","enabled":true,
               "ads":{"amsNetId":"local","adsPort":851}}],"tags":[
              {"id":"t1","name":"Large","dataType":"int32","access":"ro","deviceId":"ads1","initialValue":1e40}]},
             "selectedSymbols":[]}
            """;
        using (var content = new StringContent(largeIntegerInitial, Encoding.UTF8, "application/json"))
        using (var response = await client.PostAsync(PreviewUrl, content, Ct))
        {
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("INVALID_TAG_VALIDATION", body.GetProperty("code").GetString());
            var diagnostic = Assert.Single(body.GetProperty("diagnostics").EnumerateArray());
            Assert.Equal("HMI001", diagnostic.GetProperty("code").GetString());
            Assert.Equal("/tags/0/initialValue", diagnostic.GetProperty("path").GetString());
        }

        var largeFloatInitial = """
            {"deviceId":"ads1","catalog":{"schemaVersion":"1.0","devices":[
              {"id":"ads1","protocol":"beckhoff-ads","enabled":true,
               "ads":{"amsNetId":"local","adsPort":851}}],"tags":[
              {"id":"t1","name":"Large","dataType":"float64","access":"ro","deviceId":"ads1","initialValue":1e40}]},
             "selectedSymbols":[]}
            """;
        using (var content = new StringContent(largeFloatInitial, Encoding.UTF8, "application/json"))
        using (var response = await client.PostAsync(PreviewUrl, content, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        Assert.Equal(0, factory.CreateCount);
    }

    [Fact]
    public async Task AdsPreviewUsesCatalogOverrideAndRejectsInvalidDevicesOrCatalog()
    {
        using var fixture = new SampleProject();
        var factory = new TestAdsClientFactory(new TestAdsServer());
        await using var app = await StartAsync(fixture, factory, new AdsTargets(null));
        using var client = app.CreateClient();
        await Login(client, "engineer", "eng123");

        var catalog = new
        {
            schemaVersion = "1.0",
            devices = new object[]
            {
                new
                {
                    id = "ads-override", protocol = "beckhoff-ads", enabled = true,
                    ads = new { amsNetId = "local", adsPort = 851 }
                }
            },
            tags = new object[]
            {
                new
                {
                    id = "custom.existing", name = "自定义温度", dataType = "float64", access = "ro",
                    deviceId = "ads-override", address = new { ads = new { symbolPath = "GVL.Temp", rawType = "LREAL" } }
                }
            }
        };
        using (var response = await client.PostAsJsonAsync(PreviewUrl, new
               {
                   deviceId = "ads-override",
                   catalog,
                   selectedSymbols = new object[]
                   {
                       new { symbolPath = "GVL.Temp", rawType = "LREAL" },
                       new { symbolPath = "GVL.New", rawType = "REAL" }
                   }
               }, Ct))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal("ads-override", body.GetProperty("deviceId").GetString());
            var summary = body.GetProperty("summary");
            Assert.Equal(2, summary.GetProperty("total").GetInt32());
            Assert.Equal(1, summary.GetProperty("preservedCount").GetInt32());
            Assert.Equal(1, summary.GetProperty("createCount").GetInt32());
            var items = body.GetProperty("items").EnumerateArray().ToArray();
            var preserved = items.Single(item => item.GetProperty("status").GetString() == "existing_preserved");
            Assert.Equal(0, preserved.GetProperty("screenRefsCount").GetInt32());
            Assert.Equal("自定义温度", preserved.GetProperty("tag").GetProperty("name").GetString());
            var created = items.Single(item => item.GetProperty("status").GetString() == "create");
            Assert.Equal("ads-override", created.GetProperty("tag").GetProperty("deviceId").GetString());
        }

        using (var invalidCatalog = await client.PostAsJsonAsync(PreviewUrl, new
               {
                   deviceId = "ads-override",
                   catalog = new { schemaVersion = "1.0", devices = "invalid", tags = Array.Empty<object>() },
                   selectedSymbols = Array.Empty<object>()
               }, Ct))
        {
            Assert.Equal(HttpStatusCode.BadRequest, invalidCatalog.StatusCode);
            Assert.Equal("INVALID_TAG_VALIDATION", (await ReadJson(invalidCatalog)).GetProperty("code").GetString());
        }

        using (var missingDevice = await client.PostAsJsonAsync(PreviewUrl, new
               {
                   deviceId = "missing",
                   selectedSymbols = Array.Empty<object>()
               }, Ct))
        {
            Assert.Equal(HttpStatusCode.BadRequest, missingDevice.StatusCode);
            Assert.Equal("INVALID_ADS_PREVIEW", (await ReadJson(missingDevice)).GetProperty("code").GetString());
        }

        using (var wrongProtocol = await client.PostAsJsonAsync(PreviewUrl, new
               {
                   deviceId = "sim",
                   selectedSymbols = Array.Empty<object>()
               }, Ct))
        {
            Assert.Equal(HttpStatusCode.BadRequest, wrongProtocol.StatusCode);
            Assert.Equal("INVALID_ADS_PREVIEW", (await ReadJson(wrongProtocol)).GetProperty("code").GetString());
        }
        Assert.Equal(0, factory.CreateCount);
    }

    private static object PreviewBody() => new
    {
        deviceId = "ads-auth",
        catalog = new
        {
            schemaVersion = "1.0",
            devices = new object[]
            {
                new
                {
                    id = "ads-auth", protocol = "beckhoff-ads", enabled = true,
                    ads = new { amsNetId = "local", adsPort = 851 }
                }
            },
            tags = Array.Empty<object>()
        },
        selectedSymbols = new object[] { new { symbolPath = "GVL.Value", rawType = "LREAL" } }
    };

    private static readonly string[] PreservedFieldNames =
    [
        "id", "name", "group", "access", "unit", "format", "initialValue", "initialQuality", "alarm", "history"
    ];

    private static SampleProject CreatePreviewFixture()
    {
        var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags.Data;
        var device = new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 500,
            Ads: new AdsDevice("local", 851, TimeoutMs: 2000));
        var existingTemperature = new TagDefinition(
            Id: "ads.temp",
            Name: "凝露温度",
            DataType: "float64",
            Access: "rw",
            DeviceId: "ads1",
            Group: "温度组",
            Unit: "℃",
            Format: "0.0",
            InitialValue: ToJson(20.5),
            InitialQuality: "uncertain",
            Address: new TagAddress(Ads: new AdsAddress("GVL.Temp", "LREAL",
                SourceIndexGroup: 100u, SourceIndexOffset: 20u)),
            Alarm: new AlarmConfig(true, Hh: 80, H: 70, L: 10, Ll: 5, Deadband: 0.5, DelaySec: 2, Priority: "high"),
            History: new HistoryConfig(true, "interval", 5, 0.1, 30));
        var existingCounter = new TagDefinition(
            Id: "ads.counter",
            Name: "计数器",
            DataType: "int16",
            Access: "ro",
            DeviceId: "ads1",
            Group: "计数",
            Unit: "次",
            Address: new TagAddress(Ads: new AdsAddress("GVL.Counter", "INT",
                SourceIndexGroup: 101u, SourceIndexOffset: 4u)));
        fixture.Save("tags.json", new TagCatalog(
            original.SchemaVersion,
            [.. original.Devices, device],
            [.. original.Tags, existingTemperature, existingCounter]));
        var screen = SampleProject.Screen;
        var nodes = screen.Nodes.Select(node => node.Id == "image"
            ? node with
            {
                TagBindings = new Dictionary<string, string>(node.TagBindings, StringComparer.Ordinal)
                {
                    ["temp1"] = "ads.temp"
                }
            }
            : node).ToArray();
        fixture.Save(SampleProject.ScreenFile, screen with { Nodes = nodes });
        var load = fixture.Load();
        Assert.True(load.Report.Valid,
            string.Join("; ", load.Report.Diagnostics.Select(item => $"{item.Code}:{item.Path}:{item.Message}")));
        return fixture;
    }

    private static IReadOnlyList<AdsRawSymbol> SampleSymbols() =>
    [
        new AdsRawSymbol("TwinCAT_SystemInfoVarList", "TwinCAT_SystemInfoVarList", "TwinCAT_SystemInfoVarList",
            Children: [new AdsRawSymbol("TwinCAT_SystemInfoVarList._AppInfo", "_AppInfo", "ST_AppInfo")],
            IsContainer: true),
        new AdsRawSymbol("GVL", "GVL", "GVL",
            Children:
            [
                new AdsRawSymbol("GVL.Temp", "Temp", "LREAL", Comment: "温度"),
                new AdsRawSymbol("GVL.Flag", "Flag", "BOOL"),
                new AdsRawSymbol("GVL.BigCount", "BigCount", "LINT"),
                new AdsRawSymbol("GVL.ULCount", "ULCount", "ULINT"),
                new AdsRawSymbol("GVL.LWord", "LWord", "LWORD"),
                new AdsRawSymbol("GVL.Word", "Word", "WORD"),
                new AdsRawSymbol("GVL.Text", "Text", "STRING(16)")
            ],
            IsContainer: true),
        new AdsRawSymbol("MAIN", "MAIN", "MAIN",
            Children:
            [
                new AdsRawSymbol("MAIN.PoseObserver_1", "PoseObserver_1", "ST_PoseObserver",
                    Children:
                    [
                        new AdsRawSymbol("MAIN.PoseObserver_1.Value", "Value", "REAL"),
                        new AdsRawSymbol("MAIN.PoseObserver_1.Stage1", "Stage1", "ST_Stage1",
                            Children: [new AdsRawSymbol("MAIN.PoseObserver_1.Stage1.Speed", "Speed", "DINT")],
                            IsContainer: true)
                    ],
                    IsContainer: true),
                new AdsRawSymbol("MAIN.mat", "mat", "ARRAY[1..2,1..2] OF REAL",
                    ArrayDimensions: [new AdsArrayDimension(1, 2), new AdsArrayDimension(1, 2)],
                    ArrayElementTemplate: new AdsRawSymbol("", "", "REAL"),
                    IsContainer: true)
            ],
            IsContainer: true)
    ];

    private static async Task<TestApp> StartWithFactoryAsync(SampleProject fixture, IAdsReadOnlyClientFactory factory,
        AdsTargets? targets, string? commandLineAdsTargets = null, string mode = "dev")
    {
        var args = new List<string>(fixture.ServerArgs(mode))
        {
            "--HMI_AI_CONFIG_PATH", fixture.PathFor(mode == "production" ? "ai-production.json" : "ai.json")
        };
        if (mode == "production")
        {
            args.Add("--HMI_ADMIN_PASSWORD");
            args.Add(ProductionPassword);
        }
        if (commandLineAdsTargets is not null)
            args.Add($"--HMI_ADS_TARGETS={commandLineAdsTargets}");
        var app = HmiApplication.Build([.. args], services =>
        {
            services.AddSingleton<IAdsReadOnlyClientFactory>(factory);
            if (targets is not null) services.AddSingleton<AdsTargets>(targets);
        });
        try
        {
            await app.StartAsync(Ct);
            return new TestApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static async Task<TestApp> StartAsync(SampleProject fixture, TestAdsClientFactory factory,
        AdsTargets targets, string mode = "dev")
    {
        var args = new List<string>(fixture.ServerArgs(mode))
        {
            "--HMI_AI_CONFIG_PATH", fixture.PathFor(mode == "production" ? "ai-production.json" : "ai.json")
        };
        if (mode == "production")
        {
            args.Add("--HMI_ADMIN_PASSWORD");
            args.Add(ProductionPassword);
        }
        var app = HmiApplication.Build([.. args], services =>
        {
            services.AddSingleton<IAdsReadOnlyClientFactory>(factory);
            services.AddSingleton(targets);
        });
        try
        {
            await app.StartAsync(Ct);
            return new TestApp(app);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private static async Task Login(HttpClient client, string username, string password)
    {
        using var response = await client.PostAsJsonAsync("/api/auth/login", new { username, password }, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<JsonElement>(Ct);

    private static long AuditCount(SampleProject fixture)
    {
        using var connection = fixture.OpenDatabase();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT count(*) FROM audit_logs";
        return (long)command.ExecuteScalar()!;
    }

    private sealed class TestApp(WebApplication app) : IAsyncDisposable
    {
        public Uri Address => new(Assert.Single(app.Urls));
        public HttpClient CreateClient() => new() { BaseAddress = Address };

        public async ValueTask DisposeAsync()
        {
            try { await app.StopAsync(CancellationToken.None); }
            finally { await app.DisposeAsync(); }
        }
    }

    private sealed class HangingAdsClientFactory(string hangAt) : IAdsReadOnlyClientFactory
    {
        public int CreateCount { get; private set; }

        public IAdsReadOnlyClient Create()
        {
            CreateCount++;
            return new HangingAdsClient(hangAt);
        }
    }

    private sealed class HangingAdsClient(string hangAt) : IAdsReadOnlyClient
    {
        public async Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
        {
            if (hangAt == "connect") await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            ct.ThrowIfCancellationRequested();
        }

        public async Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
        {
            if (hangAt == "state") await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            ct.ThrowIfCancellationRequested();
            return new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
        }

        public async Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
        {
            if (hangAt == "symbols") await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            ct.ThrowIfCancellationRequested();
            return SampleSymbols();
        }

        public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
            IReadOnlyList<string> symbolPaths, CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public Task<AdsSumReadResult> SumHandleReadAsync(IReadOnlyList<AdsHandleReadRequest> requests,
            CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class TestAdsClientFactory(TestAdsServer server) : IAdsReadOnlyClientFactory
    {
        public int CreateCount => server.CreateCount;

        public IAdsReadOnlyClient Create()
        {
            server.OnCreate();
            return new TestAdsClient(server);
        }
    }

    private sealed class TestAdsServer
    {
        private readonly object _gate = new();
        private AdsDeviceStateInfo _state = new(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
        private IReadOnlyList<AdsRawSymbol> _symbols = [];
        private Exception? _connectFailure;
        private Exception? _stateFailure;
        private Exception? _symbolsFailure;
        private TimeSpan? _lastTimeout;
        private int _disposeCount;

        public int CreateCount { get; private set; }
        public int DisposeCount { get { lock (_gate) return _disposeCount; } }
        public TimeSpan? LastTimeout { get { lock (_gate) return _lastTimeout; } }

        public void SetState(AdsDeviceStateInfo state)
        {
            lock (_gate)
            {
                _state = state;
                _stateFailure = null;
            }
        }

        public void SetSymbols(IReadOnlyList<AdsRawSymbol> symbols)
        {
            lock (_gate)
            {
                _symbols = symbols;
                _symbolsFailure = null;
            }
        }

        public void SetConnectFailure(Exception failure)
        {
            lock (_gate) _connectFailure = failure;
        }

        public void SetSymbolsFailure(Exception failure)
        {
            lock (_gate) _symbolsFailure = failure;
        }

        public void ClearFailures()
        {
            lock (_gate)
            {
                _connectFailure = null;
                _stateFailure = null;
                _symbolsFailure = null;
            }
        }

        public void OnCreate()
        {
            lock (_gate) CreateCount++;
        }

        public void OnDispose()
        {
            lock (_gate) _disposeCount++;
        }

        public void RecordConnect(TimeSpan timeout)
        {
            lock (_gate)
            {
                _lastTimeout = timeout;
                if (_connectFailure is not null) throw _connectFailure;
            }
        }

        public AdsDeviceStateInfo ReadState()
        {
            lock (_gate)
            {
                if (_stateFailure is not null) throw _stateFailure;
                return _state;
            }
        }

        public IReadOnlyList<AdsRawSymbol> LoadSymbols()
        {
            lock (_gate)
            {
                if (_symbolsFailure is not null) throw _symbolsFailure;
                return _symbols;
            }
        }
    }

    private sealed class TestAdsClient(TestAdsServer server) : IAdsReadOnlyClient
    {
        private bool _disposed;

        public Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            server.RecordConnect(timeout);
            return Task.CompletedTask;
        }

        public Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            return Task.FromResult(server.ReadState());
        }

        public Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            return Task.FromResult(server.LoadSymbols());
        }

        public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
            IReadOnlyList<string> symbolPaths, CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public Task<AdsSumReadResult> SumHandleReadAsync(IReadOnlyList<AdsHandleReadRequest> requests,
            CancellationToken ct) =>
            throw new NotSupportedException("The ADS HTTP endpoints are strictly read-only.");

        public ValueTask DisposeAsync()
        {
            if (_disposed) return ValueTask.CompletedTask;
            _disposed = true;
            server.OnDispose();
            return ValueTask.CompletedTask;
        }
    }
}
