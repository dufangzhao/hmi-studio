using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Hmi.Core;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class AuthoringRegressionTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("write", false, false, HttpStatusCode.OK)]
    [InlineData("write", false, true, HttpStatusCode.Conflict)]
    [InlineData("write", true, false, HttpStatusCode.Conflict)]
    [InlineData("navigate", true, true, HttpStatusCode.Conflict)]
    [InlineData("open-popup", false, false, HttpStatusCode.Conflict)]
    public async Task ButtonRejectsAnOldActionOrOppositeValue(string action, bool configured, bool submitted, HttpStatusCode expected)
    {
        using var fixture = new SampleProject();
        var button = new WidgetManifest("1.0", "push-button", "1.0.0", "命令按钮", "control", "composite",
            new(96, 36), true, false, new Dictionary<string, WidgetProperty>(), new Dictionary<string, TagSlot>
        {
            ["cmd"] = new("操作指令", ["bool"], "write", false),
        }, [], new("none"), []);
        fixture.Save(BundleFile, Bundle with { Widgets = [.. Bundle.Widgets, button] });
        fixture.Edit(ScreenFile, screen =>
        {
            screen["nodes"]!.AsArray().Add(JsonSerializer.SerializeToNode(
                Node("button", "push-button", new Dictionary<string, string> { ["cmd"] = Close },
                    new Dictionary<string, JsonElement> { ["action"] = ToJson(action), ["writeValue"] = ToJson(configured) }),
                HmiJson.Options));
        });
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "operator", "op123");
        using var response = await client.PostAsJsonAsync("/api/commands/write", new
        {
            screenId = "main", nodeId = "button", tagId = Close, value = submitted, confirmed = true,
        }, Token);
        Assert.Equal(expected, response.StatusCode);
        var result = await ReadJson(response);
        if (expected == HttpStatusCode.Conflict)
            Assert.Equal("STALE_NODE_BINDING", result.GetProperty("code").GetString());
        using var log = await client.GetAsync("/api/audit?action=command.write", Token);
        var entry = Assert.Single((await ReadJson(log)).GetProperty("items").EnumerateArray());
        Assert.Equal(result.GetProperty("requestId").GetString(), entry.GetProperty("requestId").GetString());
        Assert.Equal(result.GetProperty("result").GetString(), entry.GetProperty("result").GetString());
    }

    [Fact]
    public async Task RoundTripBackupWithAnImageLargerThanTheDefaultFormBuffer()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var image = new byte[128 * 1024];
        new Random(12).NextBytes(image);
        new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }.CopyTo(image, 0);
        using var upload = new MultipartFormDataContent();
        upload.Add(new ByteArrayContent(image), "file", "large.png");
        using var uploaded = await client.PostAsync("/api/assets/upload", upload, Token);
        uploaded.EnsureSuccessStatusCode();
        using var created = await client.PostAsJsonAsync("/api/workspaces", new { name = "源工程", template = "current" }, Token);
        created.EnsureSuccessStatusCode();
        var id = (await ReadJson(created)).GetProperty("id").GetString();
        var zip = await client.GetByteArrayAsync($"/api/workspaces/{id}/export", Token);
        Assert.True(zip.Length > 65536);
        using var import = new MultipartFormDataContent();
        import.Add(new ByteArrayContent(zip), "file", "large.zip");
        using var restored = await client.PostAsync("/api/workspaces/import", import, Token);
        restored.EnsureSuccessStatusCode();
        var copy = (await ReadJson(restored)).GetProperty("id").GetString();
        Assert.NotEqual(id, copy);
        Assert.Equal(image, await client.GetByteArrayAsync($"/api/assets/large.png?workspace={copy}", Token));
    }

    [Fact]
    public async Task HistorySearchCannotMatchAcrossTagAndMessageBeforeRowLimit()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        fixture.ExecuteSql("""
            INSERT INTO alarm_events(tag_id,rule_type,priority,state,trigger_value,raised_at_ms,message)
            VALUES ('older','high','critical','cleared','1',100,'WT01 温度高');
            WITH RECURSIVE recent(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM recent WHERE n < 200)
            INSERT INTO alarm_events(tag_id,rule_type,priority,state,trigger_value,raised_at_ms,message)
            SELECT 'WT01','high','critical','cleared','1',100+n,'温度高' FROM recent;
            """);
        using var client = Client(app);
        using var response = await client.GetAsync(
            "/api/alarms?scope=history&priority=critical&limit=200&groupFilter=" + Uri.EscapeDataString("wt01 温度"), Token);
        response.EnsureSuccessStatusCode();
        var row = Assert.Single((await ReadJson(response)).GetProperty("alarms").EnumerateArray());
        Assert.Equal("older", row.GetProperty("tagId").GetString());
    }

    [Fact]
    public async Task FilterHistoryBeforeTakingLatestRows()
    {
        using var fixture = new SampleProject();
        await using var app = await Start(fixture);
        fixture.ExecuteSql("""
            INSERT INTO alarm_events(tag_id,rule_type,priority,state,trigger_value,raised_at_ms,message)
            VALUES ('WT01.Temp','high','critical','cleared','1',100,'齿轮箱温度高'),
                   ('WT02.Temp','high','critical','cleared','1',200,'轴温高'),
                   ('WT01.Speed','high','low','cleared','1',300,'转速提示');
            """);
        using var client = Client(app);
        foreach (var filter in new[] { "wt01", "齿轮箱" })
        {
            using var response = await client.GetAsync(
                "/api/alarms?scope=history&priority=critical&limit=1&groupFilter=" + Uri.EscapeDataString(filter), Token);
            var row = Assert.Single((await ReadJson(response)).GetProperty("alarms").EnumerateArray());
            Assert.Equal("WT01.Temp", row.GetProperty("tagId").GetString());
        }
        using var literal = await client.GetAsync("/api/alarms?scope=history&groupFilter=%25", Token);
        Assert.Empty((await ReadJson(literal)).GetProperty("alarms").EnumerateArray());
    }
}
