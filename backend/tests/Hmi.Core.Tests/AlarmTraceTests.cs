using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class AlarmTraceTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task FilterOccurrenceBeforeLimitAndKeepExactBoundaries()
    {
        using var f = new SampleProject();
        await using var app = await Start(f);
        using var client = Client(app);
        f.ExecuteSql("""
            INSERT INTO alarm_events(tag_id,rule_type,priority,state,trigger_value,raised_at_ms,message)
            VALUES ('A','h','high','cleared','81',100,'油温高'),
                   ('A','h','high','active_ack','82',200,'油温高'),
                   ('A','h','high','cleared','83',300,'油温高');
            """);
        async Task<JsonElement> Find(string filter)
        {
            using var res = await client.GetAsync("/api/alarms?scope=history&limit=1&" + filter, Ct);
            res.EnsureSuccessStatusCode();
            return Assert.Single((await ReadJson(res)).GetProperty("alarms").EnumerateArray());
        }
        var row = await Find("from=100&to=200&state=cleared&priority=high&groupFilter=A");
        Assert.Equal(100, row.GetProperty("raisedAtMs").GetInt64());
        Assert.Equal(100, (await Find("id=" + row.GetProperty("id").GetInt64())).GetProperty("raisedAtMs").GetInt64());
        Assert.Equal(300, (await Find("from=300&to=300")).GetProperty("raisedAtMs").GetInt64());
        foreach (var invalid in new[] { "from=200&to=199", "state=none", "id=0" })
            Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/alarms?" + invalid, Ct)).StatusCode);
    }

    [Fact]
    public async Task ScopedAcknowledgementNeverAcknowledgesALaterOccurrenceOrHiddenAlarm()
    {
        using var f = new SampleProject();
        await using var app = await Start(f);
        using var editor = Client(app);
        await Login(editor, "engineer", "eng123");
        async Task Set(bool value)
        {
            using var res = await editor.PostAsJsonAsync("/api/simulator/set", new { tagId = Status, value }, Ct);
            res.EnsureSuccessStatusCode();
        }
        async Task<JsonElement[]> Events()
        {
            using var res = await editor.GetAsync("/api/alarms?scope=history", Ct);
            return (await ReadJson(res)).GetProperty("alarms").EnumerateArray().ToArray();
        }
        await Set(true);
        var first = Assert.Single(await Events()).GetProperty("id").GetInt64();
        await Set(false);
        await Set(true);
        var second = (await Events()).Single(e => e.GetProperty("id").GetInt64() != first).GetProperty("id").GetInt64();
        const string url = "/api/alarms/ack-selected";
        var selection = new { ids = new[] { first, first, long.MaxValue } };
        using var reader = Client(app);
        Assert.Equal(HttpStatusCode.Unauthorized, (await reader.PostAsJsonAsync(url, selection, Ct)).StatusCode);
        await Login(reader, "viewer", "view123");
        Assert.Equal(HttpStatusCode.Forbidden, (await reader.PostAsJsonAsync(url, selection, Ct)).StatusCode);
        using var op = Client(app);
        await Login(op, "operator", "op123");
        foreach (var ids in new[] { Array.Empty<long>(), [0L, first], new long[1001] })
            Assert.Equal(HttpStatusCode.BadRequest, (await op.PostAsJsonAsync(url, new { ids }, Ct)).StatusCode);
        var result = await ReadJson(await op.PostAsJsonAsync(url, selection, Ct));
        Assert.Equal(1, result.GetProperty("count").GetInt32());
        var ack = Assert.Single(result.GetProperty("alarms").EnumerateArray());
        Assert.Equal("operator", ack.GetProperty("ackedBy").GetString());
        Assert.Equal("cleared", ack.GetProperty("state").GetString());
        Assert.Equal(0, (await ReadJson(await op.PostAsJsonAsync(url, selection, Ct))).GetProperty("count").GetInt32());
        var remaining = (await Events()).Single(e => e.GetProperty("id").GetInt64() == second);
        Assert.Equal("active_unack", remaining.GetProperty("state").GetString());
        var audit = await ReadJson(await op.GetAsync("/api/audit?action=alarm.ack", Ct));
        Assert.Equal(1, audit.GetProperty("total").GetInt32());
    }
}
