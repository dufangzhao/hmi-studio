using System.Text.Json;
using Hmi.Runtime;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using Microsoft.Data.Sqlite;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ModbusHistoryTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ShortGapSurvivesSameMillisecondRecoveryAndFailedHistoryWrite(bool rejectGap)
    {
        using var fixture = new SampleProject();
        using var database = new SqliteDatabase(fixture.Root, fixture.DatabasePath);
        var historian = new SqliteHistorianStore(database);
        var clock = new SameMillisecond();
        var collector = new HistorianCollector(historian, clock);
        var start = clock.GetUtcNow().ToUnixTimeMilliseconds();
        TagDefinition tag = new("reading", "Reading", "uint16", "ro", "bench", History: new(true, "interval", 60));
        await Sample(ToJson(25), "good");

        if (rejectGap)
        {
            fixture.ExecuteSql("""
                CREATE TRIGGER fail_gap BEFORE INSERT ON tag_history
                WHEN NEW.quality='bad' BEGIN SELECT RAISE(ABORT, 'test historian failure'); END;
                """);
            await Assert.ThrowsAsync<SqliteException>(() => Sample(HmiJson.Null, "bad"));
            fixture.ExecuteSql("DROP TRIGGER fail_gap;");
        }
        else await Sample(HmiJson.Null, "bad");

        await Sample(ToJson(25), "good");
        await Sample(ToJson(26), "good");
        var points = await historian.QueryAsync("reading", start, long.MaxValue, 10, Ct);
        Assert.Equal(new[] { start, start + 1, start + 2 }, points.Select(point => point.TsMs));
        Assert.Equal(new[] { "good", "bad", "good" }, points.Select(point => point.Quality));
        Assert.Equal(JsonValueKind.Null, points[1].Value.ValueKind);
        Assert.Equal(25, points[2].Value.GetInt32());

        Task Sample(JsonElement value, string quality) => collector.SampleLiveAsync([tag], new Dictionary<string, TagRuntimeValue>
        {
            [tag.Id] = new(tag.Id, value, quality, start)
        }, fullCatalog: false, Ct);
    }

    [Fact]
    public async Task LiveHistorySkipsResamplingTheSameReadingAndStableChangeSamples()
    {
        using var fixture = new SampleProject();
        using var database = new SqliteDatabase(fixture.Root, fixture.DatabasePath);
        var historian = new SqliteHistorianStore(database);
        var clock = new SameMillisecond();
        var collector = new HistorianCollector(historian, clock);
        TagDefinition interval = new("interval", "Interval", "uint16", "ro", "bench", History: new(true, "interval", 1));
        TagDefinition cov = interval with { Id = "change", History = new(true, "cov") };
        var values = new Dictionary<string, TagRuntimeValue>
        {
            [interval.Id] = new(interval.Id, ToJson(25), "good", 1), [cov.Id] = new(cov.Id, ToJson(25), "good", 1)
        };
        await collector.SampleLiveAsync([interval, cov], values, fullCatalog: false, Ct);
        clock.Advance();
        values[cov.Id] = values[cov.Id] with { TsMs = 2 }; // Same value on a new read.
        await collector.SampleLiveAsync([interval, cov], values, fullCatalog: true, Ct);
        Assert.Single(await historian.QueryAsync(interval.Id, 0, long.MaxValue, 10, Ct));
        Assert.Single(await historian.QueryAsync(cov.Id, 0, long.MaxValue, 10, Ct));

        values[interval.Id] = values[interval.Id] with { TsMs = 2 };
        values[cov.Id] = values[cov.Id] with { TsMs = 3, Value = ToJson(26) };
        await collector.SampleLiveAsync([interval, cov], values, fullCatalog: false, Ct);
        Assert.Equal(2, (await historian.QueryAsync(interval.Id, 0, long.MaxValue, 10, Ct)).Count);
        Assert.Equal(2, (await historian.QueryAsync(cov.Id, 0, long.MaxValue, 10, Ct)).Count);
    }

    [Fact]
    public async Task CompressedHistoryRetainsSingleGapAndExtremaInCleanBuckets()
    {
        using var fixture = new SampleProject();
        using var database = new SqliteDatabase(fixture.Root, fixture.DatabasePath);
        var historian = new SqliteHistorianStore(database);
        var samples = Enumerable.Range(0, 101).Select(index => index == 45
            ? new TagRuntimeValue("reading", HmiJson.Null, "bad", index)
            : new TagRuntimeValue("reading", ToJson(index switch { 11 => 1000, 17 => -1000, 75 => 800, 92 => -800, _ => 0 }),
                "good", index)).ToArray();
        await historian.AppendBatchAsync(samples, Ct);
        var points = await historian.QueryAsync("reading", 0, 100, 8, Ct);
        Assert.Contains(points, point => point is { TsMs: 45, Quality: "bad" } && point.Value.ValueKind == JsonValueKind.Null);
        foreach (var time in new[] { 11, 17, 75, 92 })
            Assert.Contains(points, point => point.TsMs == time && point.Value.GetDouble() == samples[time].Value.GetDouble());
        AssertNoFalseLines(samples, points, 8);
    }

    [Fact]
    public async Task DenseMixedQualityNeverConnectsAcrossOmittedGapsEvenAtMinimumLimit()
    {
        using var fixture = new SampleProject();
        using var database = new SqliteDatabase(fixture.Root, fixture.DatabasePath);
        var historian = new SqliteHistorianStore(database);
        var samples = Enumerable.Range(0, 180).Select(index => (index % 12) switch
        {
            2 or 5 => new TagRuntimeValue("reading", HmiJson.Null, "bad", index),
            7 => new TagRuntimeValue("reading", ToJson(99999), "uncertain", index), // Older histories can carry invalid numerics.
            8 => new TagRuntimeValue("reading", HmiJson.Null, "good", index),
            _ => new TagRuntimeValue("reading", ToJson(index), "good", index)
        }).ToArray();
        await historian.AppendBatchAsync(samples, Ct);
        foreach (var limit in new[] { 4, 5, 8, 12, 50, 180 })
        {
            var points = await historian.QueryAsync("reading", 0, 179, limit, Ct);
            AssertNoFalseLines(samples, points, limit);
        }
    }

    private static void AssertNoFalseLines(TagRuntimeValue[] original, IReadOnlyList<HistoryPoint> points, int limit)
    {
        Assert.InRange(points.Count, 3, limit);
        Assert.Equal(original[0].TsMs, points[0].TsMs);
        Assert.Equal(original[^1].TsMs, points[^1].TsMs);
        Assert.Equal(points.Select(point => point.TsMs).Order().Distinct(), points.Select(point => point.TsMs));
        foreach (var (left, right) in points.Zip(points.Skip(1)))
            if (Usable(left.Quality, left.Value) && Usable(right.Quality, right.Value))
                Assert.DoesNotContain(original, point => left.TsMs < point.TsMs && point.TsMs < right.TsMs &&
                    !Usable(point.Quality, point.Value));
    }

    private static bool Usable(string quality, JsonElement value) => HmiJson.IsUsableQuality(quality) &&
        value.ValueKind != JsonValueKind.Null;

    private sealed class SameMillisecond : TimeProvider
    {
        private readonly DateTimeOffset _start = new(2026, 12, 14, 1, 2, 3, TimeSpan.Zero);
        private long _ticks;
        public override DateTimeOffset GetUtcNow() => _start.AddTicks(_ticks);
        public override long GetTimestamp() => _ticks;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public void Advance() => _ticks += TimeSpan.TicksPerSecond;
    }
}
