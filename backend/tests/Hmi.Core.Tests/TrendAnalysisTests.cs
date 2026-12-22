using System.Net;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class TrendAnalysisTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task OrderedFullResolutionSeriesKeepRawIdsBoundariesAndInvalidSamples()
    {
        using var fixture = new SampleProject();
        const string id = " 温度,+/% ";
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with { Tags = [.. catalog.Tags,
            new(id, "温度", "float64", "ro", "sim", Unit: "℃"),
            new("wo", "给定", "int16", "wo", "sim")] });
        var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        await using var running = new RunningApp(app);
        var store = app.Services.GetRequiredService<IHistorianStore>();
        // A history-enabled tag is pruned at startup according to its retention period.
        var start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 60_000;
        await store.AppendBatchAsync([.. Enumerable.Range(0, 1205).Reverse().Select(i =>
            new TagRuntimeValue(id, ToJson(i), i == 301 ? "bad" : "good", start + i)),
            new("temperature", ToJson(0), "simulated", start + 25)], Ct);
        await app.StartAsync(Ct);
        using var client = Client(running);
        var path = $"/api/trend-analysis?tagId={Uri.EscapeDataString(id)}&tagId=temperature";
        using var reply = await client.GetAsync(path + $"&from={start+1}&to={start+1201}", Ct);
        reply.EnsureSuccessStatusCode();
        Assert.True(reply.Headers.CacheControl?.NoStore);
        var body = await ReadJson(reply);
        Assert.Equal(fixture.Snapshot().Tags.Etag, body.GetProperty("tagsEtag").GetString());
        var series = body.GetProperty("series");
        Assert.Equal(id, series[0].GetProperty("tagId").GetString());
        Assert.Equal("℃", series[0].GetProperty("unit").GetString());
        var points = series[0].GetProperty("points");
        Assert.Equal(1201, points.GetArrayLength());
        Assert.Equal(start + 1, points[0].GetProperty("tsMs").GetInt64());
        Assert.Equal(start + 1201, points[1200].GetProperty("tsMs").GetInt64());
        Assert.Equal("bad", points[300].GetProperty("quality").GetString());
        Assert.Equal(301, points[300].GetProperty("value").GetDouble());
        Assert.Equal(0, Assert.Single(series[1].GetProperty("points").EnumerateArray()).GetProperty("value").GetDouble());
        var empty = await ReadJson(await client.GetAsync(path + "&from=1300&to=1300", Ct));
        Assert.All(empty.GetProperty("series").EnumerateArray(), s => Assert.Empty(s.GetProperty("points").EnumerateArray()));

        foreach (var query in new[] { "from=1&to=2", "tagId=wo&from=1&to=2", "tagId=temperature&from=2&to=1",
            "tagId=missing&from=1&to=2", $"tagId={Status}&from=1&to=2", "tagId=temperature&to=2",
            "tagId=temperature&tagId=temperature&from=0&to=100", "tagId=%20&from=1&to=2",
            string.Join("&", Enumerable.Range(1, 9).Select(n => $"tagId=counter{n}")) + "&from=1&to=2" })
        {
            using var rejected = await client.GetAsync("/api/trend-analysis?" + query, Ct);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        }
    }

    [Fact]
    public async Task LimitAppliesToCombinedRecordCountWithoutTruncatingOrDownsampling()
    {
        using var fixture = new SampleProject();
        await using var app = HmiApplication.Build(fixture.ServerArgs("dev"));
        var store = app.Services.GetRequiredService<IHistorianStore>();
        const int n = IHistorianStore.MaxAnalysisSamples;
        var sample = ToJson(1);
        await store.AppendBatchAsync(Enumerable.Range(0, n + 1)
            .Select(i => new TagRuntimeValue(i % 2 == 0 ? "a" : "b", sample, "good", i)).ToArray(), Ct);
        var full = store.ReadSamples(["a", "b"], 0, n - 1, Ct);
        Assert.NotNull(full);
        Assert.Equal(n, full.Sum(points => points.Count));
        Assert.Null(store.ReadSamples(["b", "a"], 0, n, Ct));
    }
}
