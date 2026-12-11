using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class TelemetryRuntimeTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly AuthPrincipal Operator = new(1, "operator", HmiRoles.Operator);

    [Fact]
    public async Task HistorianHonorsIntervalCovQualityAndRetentionPerTag()
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var store = new SqliteHistorianStore(database);
        var clock = new ManualTime();
        var collector = new HistorianCollector(store, clock);
        var start = clock.GetUtcNow().ToUnixTimeMilliseconds();
        var cov = Point("cov", history: new(true, "cov", Deadband: 2, RetentionDays: 1));
        var interval = Point("interval", history: new(true, "interval", IntervalSec: 5));
        var catalog = Catalog(cov, interval);

        await store.AppendBatchAsync([new("cov", ToJson(0), "good", start - 86_400_001),
            new("cov", ToJson(1), "good", start - 86_400_000),
            new("interval", ToJson(2), "good", start - 86_400_001),
            new("interval", ToJson(3), "good", start - 91 * 86_400_000L)], Token);
        await collector.PruneNowAsync(catalog, Token);
        Assert.Equal(start - 86_400_000, Assert.Single(await store.QueryAsync("cov", 0, start, 10, Token)).TsMs);
        Assert.Equal(start - 86_400_001, Assert.Single(await store.QueryAsync("interval", 0, start, 10, Token)).TsMs);

        await Take(0, 10);
        await Take(1, 11);
        await Take(1, 12);
        await Take(1, 12, "bad");
        await Take(2, 12, "bad");
        var covPoints = await store.QueryAsync("cov", start, long.MaxValue, 10, Token);
        Assert.Equal(new long[] { 0, 2000, 3000 }, covPoints.Select(point => point.TsMs - start));
        Assert.Equal(new double[] { 10, 12, 12 }, covPoints.Select(point => point.Value.GetDouble()));
        Assert.Equal(new[] { "good", "good", "bad" }, covPoints.Select(point => point.Quality));
        var intervalPoints = await store.QueryAsync("interval", start, long.MaxValue, 10, Token);
        Assert.Equal(new long[] { 0, 5000 }, intervalPoints.Select(point => point.TsMs - start));

        async Task Take(int elapsed, int value, string quality = "good")
        {
            clock.Advance(elapsed);
            await collector.SampleAsync(catalog, new Dictionary<string, TagRuntimeValue>
            {
                ["cov"] = new("cov", ToJson(value), quality, 1),
                ["interval"] = new("interval", ToJson(value), quality, 1)
            }, Token);
        }
    }

    [Theory]
    [InlineData("h", 90, 80, 79.9)]
    [InlineData("l", 10, 20, 20.1)]
    public async Task ZeroDeadbandKeepsEqualityActiveUntilStrictRecovery(string rule, double excursion, double limit, double recovery)
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var config = new AlarmConfig(true, H: rule == "h" ? limit : null, L: rule == "l" ? limit : null, Deadband: 0);
        var catalog = Catalog(Point("analog", config));
        var store = new SqliteAlarmStore(database);
        var engine = new AlarmEngine(store, new ManualTime());

        await Set(excursion);
        var raised = Assert.Single(await engine.SnapshotAsync(Token));
        Assert.Equal(rule, raised.RuleType);
        await Set(limit);
        await Set(limit);
        Assert.Equal(raised, Assert.Single(await engine.SnapshotAsync(Token)));
        await Set(recovery);
        await Set(recovery);
        var returned = Assert.Single(await store.QueryAsync(new("history"), Token));
        Assert.Equal(raised.Id, returned.Id);
        Assert.Equal("returned_unack", returned.State);

        Task Set(double value) => engine.EvaluateAsync(catalog,
            new Dictionary<string, TagRuntimeValue> { ["analog"] = new("analog", ToJson(value), "good", 0) }, Token);
    }

    [Theory]
    [InlineData("tag")]
    [InlineData("limit")]
    [InlineData("onState")]
    public async Task RemovedAlarmRuleRetiresOnUnusableSampleAndDoesNotOccupyRuleAfterRestart(string removed)
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var store = new SqliteAlarmStore(database);
        var clock = new ManualTime();
        var engine = new AlarmEngine(store, clock);
        var detection = removed == "onState" ? Point("alarm", new(true, OnState: true), "bool") :
            Point("alarm", new(true, H: 80));
        var catalog = Catalog(detection);
        var altered = removed == "tag" ? Catalog() :
            Catalog(detection with { Alarm = detection.Alarm! with { OnState = null, H = null } });
        var value = removed == "onState" ? ToJson(true) : ToJson(90);
        var samples = new Dictionary<string, TagRuntimeValue> { ["alarm"] = new("alarm", value, "good", 0) };

        await engine.EvaluateAsync(catalog, samples, Token);
        var oldId = Assert.Single(await engine.SnapshotAsync(Token)).Id;
        clock.Advance(1);
        samples["alarm"] = samples["alarm"] with { Quality = "bad" };
        await engine.EvaluateAsync(altered, samples, Token);
        var retired = Assert.Single(await store.ListActiveAsync(Token));
        Assert.Equal("returned_unack", retired.State);
        Assert.Equal(clock.GetUtcNow().ToUnixTimeMilliseconds(), retired.ReturnedAtMs);

        var restarted = new AlarmEngine(store, clock);
        Assert.Equal(oldId, Assert.Single(await restarted.SnapshotAsync(Token)).Id);
        samples["alarm"] = samples["alarm"] with { Quality = "good" };
        await restarted.EvaluateAsync(catalog, samples, Token);
        var fresh = Assert.Single(await restarted.SnapshotAsync(Token), alarm => alarm.State == "active_unack");
        Assert.NotEqual(oldId, fresh.Id);
        Assert.Equal("cleared", (await restarted.AckAsync(oldId, Operator, "", Token))?.State);
        await restarted.EvaluateAsync(catalog, samples, Token);
        Assert.Equal(fresh.Id, Assert.Single(await restarted.SnapshotAsync(Token)).Id);
    }

    [Fact]
    public async Task DisablingRuleResetsPendingDelay()
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var clock = new ManualTime();
        var engine = new AlarmEngine(new SqliteAlarmStore(database), clock);
        var tag = Point("alarm", new(true, H: 80, DelaySec: 2));
        var enabled = Catalog(tag);
        var disabled = Catalog(tag with { Alarm = tag.Alarm! with { Enabled = false } });
        var samples = new Dictionary<string, TagRuntimeValue> { ["alarm"] = new("alarm", ToJson(90), "good", 0) };
        await engine.EvaluateAsync(enabled, samples, Token);
        clock.Advance(1);
        await engine.EvaluateAsync(disabled, samples, Token);
        clock.Advance(2);
        await engine.EvaluateAsync(enabled, samples, Token);
        Assert.Empty(await engine.SnapshotAsync(Token));
        clock.Advance(2);
        await engine.EvaluateAsync(enabled, samples, Token);
        Assert.Equal("active_unack", Assert.Single(await engine.SnapshotAsync(Token)).State);
    }

    [Theory]
    [InlineData("hh", 100, 97, 95)]
    [InlineData("h", 80, 77, 75)]
    [InlineData("l", 20, 23, 25)]
    [InlineData("ll", 10, 13, 15)]
    public async Task AnalogLimitsUseHysteresisAndProtectActiveAlarmsOnBadQuality(
        string rule, double limit, double insideBand, double recovery)
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var config = new AlarmConfig(true, Hh: 100, H: 80, L: 20, Ll: 10, Deadband: 5, Priority: "medium");
        var catalog = Catalog(Point("analog", config));
        var store = new SqliteAlarmStore(database);
        var engine = new AlarmEngine(store, new ManualTime());

        await Set(limit);
        var alarm = Assert.Single(await engine.SnapshotAsync(Token), item => item.RuleType == rule);
        Assert.Equal("active_unack", alarm.State);
        Assert.Equal(limit, alarm.Threshold);
        Assert.Equal(rule is "hh" or "ll" ? "high" : "medium", alarm.Priority);
        await Set(insideBand);
        Assert.Equal("active_unack", (await Read()).State);
        foreach (var quality in new[] { "bad", "uncertain" })
        {
            await Set(recovery, quality);
            Assert.Equal("active_unack", (await Read()).State);
        }
        await Set(recovery);
        var returned = await Read();
        Assert.Equal("returned_unack", returned.State);
        Assert.NotNull(returned.ReturnedAtMs);
        var confirmed = await engine.AckAsync(alarm.Id, Operator, "127.0.0.1", Token);
        Assert.Equal("cleared", confirmed?.State);
        Assert.Equal("operator", confirmed?.AckedBy);
        Assert.DoesNotContain(await engine.SnapshotAsync(Token), item => item.Id == alarm.Id);

        Task Set(double value, string quality = "good") => engine.EvaluateAsync(catalog,
            new Dictionary<string, TagRuntimeValue> { ["analog"] = new("analog", ToJson(value), quality, 0) }, Token);
        async Task<AlarmEvent> Read() =>
            Assert.Single(await store.QueryAsync(new("history"), Token), item => item.Id == alarm.Id);
    }

    [Theory]
    [InlineData("bad")]
    [InlineData("uncertain")]
    public async Task DiscreteDelayResetsOnRecoveryOrLostQualityAndRestoresAcrossDatabaseReopen(string unusable)
    {
        using var project = new SampleProject();
        var catalog = Catalog(Point("switch", new(true, OnState: true, DelaySec: 2), "bool"));
        var clock = new ManualTime();
        long id;

        using (var database = new SqliteDatabase(project.Root))
        {
            var engine = new AlarmEngine(new SqliteAlarmStore(database), clock);
            await Set(engine, false);
            await Set(engine, true);
            clock.Advance(1);
            await Set(engine, false);
            await Set(engine, true);
            clock.Advance(1);
            await Set(engine, true, unusable);
            clock.Advance(3);
            await Set(engine, true, unusable);
            Assert.Empty(await engine.SnapshotAsync(Token));
            await Set(engine, true);
            clock.Advance(1);
            await Set(engine, true);
            Assert.Empty(await engine.SnapshotAsync(Token));
            clock.Advance(1);
            await Set(engine, true);
            var raised = Assert.Single(await engine.SnapshotAsync(Token));
            Assert.Equal("di_state", raised.RuleType);
            Assert.Equal("active_unack", raised.State);
            id = raised.Id;
        }

        using var reopened = new SqliteDatabase(project.Root);
        var alarms = new SqliteAlarmStore(reopened);
        var restored = new AlarmEngine(alarms, clock);
        Assert.Equal(id, Assert.Single(await restored.SnapshotAsync(Token)).Id);
        await Set(restored, true);
        clock.Advance(3);
        await Set(restored, true);
        Assert.Equal(id, Assert.Single(await alarms.QueryAsync(new("history"), Token)).Id);
        var ack = await restored.AckAsync(id, Operator, "", Token);
        Assert.Equal("active_ack", ack?.State);
        Assert.NotNull(ack?.AckedAtMs);
        await Set(restored, false);
        Assert.Empty(await restored.SnapshotAsync(Token));
        var cleared = Assert.Single(await alarms.QueryAsync(new("history"), Token));
        Assert.Equal("cleared", cleared.State);
        Assert.NotNull(cleared.ReturnedAtMs);
        var audit = new SqliteAuditStore(reopened);
        Assert.Equal("operator", Assert.Single((await audit.QueryAsync(new(Action: "alarm.ack"), Token)).Items).Actor);

        Task Set(AlarmEngine engine, bool value, string quality = "good") => engine.EvaluateAsync(catalog,
            new Dictionary<string, TagRuntimeValue> { ["switch"] = new("switch", ToJson(value), quality, 0) }, Token);
    }

    private static TagCatalog Catalog(params TagDefinition[] points) =>
        new(HmiJson.SchemaVersion, [new("sim", "simulator", true)], points);

    private static TagDefinition Point(string id, AlarmConfig? alarm = null, string type = "float64", HistoryConfig? history = null) =>
        new(id, id, type, "ro", "sim", Alarm: alarm, History: history);

    private sealed class ManualTime : TimeProvider
    {
        private readonly DateTimeOffset _origin = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
        private long _ticks;
        public override DateTimeOffset GetUtcNow() => _origin.AddTicks(_ticks);
        public override long GetTimestamp() => _ticks;
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public void Advance(int seconds) => _ticks += TimeSpan.FromSeconds(seconds).Ticks;
    }
}
