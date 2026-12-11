using System.Security.Cryptography;
using System.Text;
using Hmi.Core;
using Hmi.Storage;
using Hmi.Storage.Sqlite;
using Microsoft.Data.Sqlite;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class PersistenceTests
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task DatabaseUsesWalAndRejectsAuditMutation()
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        using var connection = database.Open();
        using var command = connection.CreateCommand();
        Assert.Equal("wal", Run("PRAGMA journal_mode;"));
        Assert.Equal(1L, Run("PRAGMA synchronous;"));
        Assert.Equal(5000L, Run("PRAGMA busy_timeout;"));
        Assert.Equal(1L, Run("PRAGMA foreign_keys;"));
        Assert.Equal(5L, Run("""
            SELECT COUNT(*) FROM sqlite_master WHERE type='table'
            AND name IN ('tag_history','audit_logs','alarm_events','users','user_sessions')
            """));

        var audit = new SqliteAuditStore(database);
        await audit.AppendAsync(Entry(10, "one", "ok"), Token);
        await audit.AppendAsync(Entry(20, "two", "ok"), Token);
        await audit.AppendAsync(Entry(30, "three", "ok"), Token);
        await audit.AppendAsync(Entry(30, "four", "rejected_validation"), Token);
        var before = await audit.QueryAsync(new(), Token);
        foreach (var sql in new[]
        {
            "UPDATE audit_logs SET actor='forged';",
            "DELETE FROM audit_logs;"
        })
        {
            var error = Assert.Throws<SqliteException>(() => Run(sql));
            Assert.Contains("append-only", error.Message);
        }
        var after = await audit.QueryAsync(new(), Token);
        Assert.Equal(before.Total, after.Total);
        Assert.Equal(before.Items.Select(item => (item.RequestId, item.Actor, item.Result)),
            after.Items.Select(item => (item.RequestId, item.Actor, item.Result)));

        var page = await audit.QueryAsync(new(10, 30, "operator", Close, "command.write", "ok", Limit: 1, Offset: 1), Token);
        Assert.Equal(3, page.Total);
        Assert.Equal("two", Assert.Single(page.Items).RequestId);

        object? Run(string sql)
        {
            command.CommandText = sql;
            return command.ExecuteScalar();
        }

        static AuditEntry Entry(long ts, string request, string result) =>
            new(ts, "operator", HmiRoles.Operator, "127.0.0.1", "command.write", Close, request, result,
                HmiJson.Null, ToJson(true));
    }

    [Fact]
    public async Task PasswordsAreSaltedAndOnlyTheSessionTokenDigestIsStored()
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var users = new SqliteUserStore(database);
        const string password = "fixture-password";
        Assert.True(await users.BootstrapAsync([new("admin", password, HmiRoles.Admin),
            new("viewer", password, HmiRoles.Viewer)], 1, Token));
        Assert.False(await users.BootstrapAsync([new("other", password, HmiRoles.Admin)], 1, Token));
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        Assert.Null(await users.LoginAsync("admin", "wrong", token, 2, 10, "", Token));
        var principal = await users.LoginAsync("admin", password, token, 2, 10, "", Token);
        Assert.NotNull(principal);

        using (var connection = database.Open())
        using (var command = connection.CreateCommand())
        {
            command.CommandText = "SELECT password_hash FROM users ORDER BY username;";
            using var rows = command.ExecuteReader();
            var salts = new HashSet<string>();
            while (rows.Read())
            {
                var fields = rows.GetString(0).Split('$');
                Assert.Equal(4, fields.Length);
                Assert.Equal("pbkdf2-sha256", fields[0]);
                Assert.True(int.TryParse(fields[1], out var iterations) && iterations >= 100_000);
                Assert.True(salts.Add(fields[2]));
                var salt = Convert.FromBase64String(fields[2]);
                Assert.Equal(16, salt.Length);
                Assert.Equal(Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, 32),
                    Convert.FromBase64String(fields[3]));
            }
            Assert.Equal(2, salts.Count);
            rows.Close();
            command.CommandText = "SELECT token_hash FROM user_sessions;";
            Assert.Equal(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))), command.ExecuteScalar());
        }

        Assert.Equal(principal, await users.ResolveSessionAsync(token, 9, Token));
        Assert.Null(await users.ResolveSessionAsync(token, 10, Token));
        await users.LogoutAsync(token, 9, "", Token);
        Assert.Null(await users.ResolveSessionAsync(token, 9, Token));
        Assert.Equal("last_admin", (await users.UpdateAsync(principal.Id, new(IsActive: false), Token)).Outcome);
        Assert.Equal("last_admin", (await users.UpdateAsync(principal.Id, new(Role: HmiRoles.Viewer), Token)).Outcome);
    }

    [Fact]
    public async Task DownsamplingKeepsBucketExtremaAndChronologicalEndpoints()
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var history = new SqliteHistorianStore(database);
        TagRuntimeValue[] samples = [.. Enumerable.Range(0, 101).Select(index => new TagRuntimeValue("2AH.U",
            ToJson(index switch { 11 => 1000, 17 => -1000, 75 => 800, 92 => -800, _ => 0 }), "good", index))];
        await history.AppendBatchAsync(samples, Token);
        var reduced = await history.QueryAsync("2AH.U", 0, 100, 8, Token);
        Assert.InRange(reduced.Count, 6, 8);
        Assert.Equal(0, reduced[0].TsMs);
        Assert.Equal(100, reduced[^1].TsMs);
        Assert.Equal(reduced.Select(point => point.TsMs).Order().Distinct(), reduced.Select(point => point.TsMs));
        foreach (var index in new[] { 11, 17, 75, 92 })
            Assert.Contains(reduced, point => point.TsMs == index && point.Value.GetDouble() == samples[index].Value.GetDouble());

        for (var limit = 4; limit <= 10; limit++)
            Assert.InRange((await history.QueryAsync("2AH.U", 0, 100, limit, Token)).Count, 2, limit);
        var exact = await history.QueryAsync("2AH.U", 10, 12, 10, Token);
        Assert.Equal(new long[] { 10, 11, 12 }, exact.Select(point => point.TsMs));
    }

    [Theory]
    [InlineData(4)]
    [InlineData(5)]
    [InlineData(6)]
    [InlineData(10)]
    public async Task LongHistoryPreservesGlobalAndBucketExtremaWithinBudget(int budget)
    {
        using var project = new SampleProject();
        using var database = new SqliteDatabase(project.Root);
        var history = new SqliteHistorianStore(database);
        const int end = 20_000;
        int[] extremes = [101, 112, 5101, 5112, 10101, 10112, 15101, 15112];
        TagRuntimeValue[] samples = [.. Enumerable.Range(0, end + 1).Select(index => new TagRuntimeValue("analog",
            ToJson(index switch
            {
                101 => 100, 112 => -70, 5101 => 90, 5112 => -60,
                10101 => 60, 10112 => -50, 15101 => 70, 15112 => -80, _ => 0
            }), "good", index))];
        await history.AppendBatchAsync(samples, Token);
        var points = await history.QueryAsync("analog", 0, end, budget, Token);
        Assert.InRange(points.Count, 4, budget);
        Assert.Equal(0, points[0].TsMs);
        Assert.Equal(end, points[^1].TsMs);
        Assert.Equal(points.Select(point => point.TsMs).Order().Distinct(), points.Select(point => point.TsMs));
        var expected = budget switch { 10 => extremes, 6 => [101, 112, 15101, 15112], _ => [101, 15112] };
        foreach (var index in expected)
            Assert.Contains(points, point => point.TsMs == index && point.Value.GetDouble() == samples[index].Value.GetDouble());
    }
}
