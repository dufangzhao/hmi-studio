using System.Text.Json;
using Hmi.Core;
using Microsoft.Data.Sqlite;
using static Hmi.Storage.Sqlite.SqliteQueries;

namespace Hmi.Storage.Sqlite;

public sealed class SqliteHistorianStore(SqliteDatabase database) : IHistorianStore
{
    public async ValueTask AppendBatchAsync(IReadOnlyList<TagRuntimeValue> samples, CancellationToken cancellationToken = default)
    {
        if (samples.Count == 0) return;
        await database.WriteAsync((connection, transaction) =>
        {
            using var command = Command(connection, """
                INSERT INTO tag_history(ts_utc_ms, tag_id, val_num, val_text, quality)
                VALUES ($ts, $tag, $number, $text, $quality)
                ON CONFLICT(tag_id, ts_utc_ms) DO UPDATE SET
                    val_num=excluded.val_num, val_text=excluded.val_text, quality=excluded.quality;
                """, transaction, ("$ts", 0L), ("$tag", ""), ("$number", null), ("$text", null), ("$quality", ""));
            command.Prepare();
            foreach (var sample in samples)
            {
                cancellationToken.ThrowIfCancellationRequested();
                command.Parameters["$ts"].Value = sample.TsMs;
                command.Parameters["$tag"].Value = sample.Id;
                // Keep the numeric column available for extrema; val_text carries non-numeric JSON values.
                var numeric = Number(sample.Value);
                command.Parameters["$number"].Value = (object?)numeric ?? DBNull.Value;
                command.Parameters["$text"].Value = numeric is null ? JsonText(sample.Value) : DBNull.Value;
                command.Parameters["$quality"].Value = sample.Quality;
                command.ExecuteNonQuery();
            }
            return true;
        }, cancellationToken);
    }

    public ValueTask<IReadOnlyList<HistoryPoint>> QueryAsync(string tagId, long fromMs, long toMs, int maxPoints,
        CancellationToken cancellationToken = default)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(maxPoints, IHistorianStore.MinPoints);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(maxPoints, IHistorianStore.MaxPoints);
        cancellationToken.ThrowIfCancellationRequested();
        using var connection = database.Open();
        using var transaction = connection.BeginTransaction(deferred: true);
        const string where = "WHERE tag_id=$tag AND ts_utc_ms BETWEEN $from AND $to";
        (string, object?)[] parameters = [("$tag", tagId), ("$from", fromMs), ("$to", toMs)];
        using var count = Command(connection, "SELECT COUNT(*), MIN(ts_utc_ms), MAX(ts_utc_ms) FROM tag_history " + where,
            transaction, parameters);
        long total, start, end;
        using (var stats = count.ExecuteReader())
        {
            stats.Read();
            total = stats.GetInt64(0);
            if (total == 0) return ValueTask.FromResult<IReadOnlyList<HistoryPoint>>([]);
            start = stats.GetInt64(1);
            end = stats.GetInt64(2);
        }
        using var command = Command(connection, "SELECT ts_utc_ms, val_num, val_text, quality FROM tag_history " +
            where + " ORDER BY ts_utc_ms", transaction, parameters);
        using var reader = command.ExecuteReader();
        var points = total <= maxPoints ? ReadAll(reader, cancellationToken) :
            Downsample(reader, start, end, maxPoints, cancellationToken);
        return ValueTask.FromResult<IReadOnlyList<HistoryPoint>>(points);
    }

    public IReadOnlyList<IReadOnlyList<HistoryPoint>>? ReadSamples(IReadOnlyList<string> ids, long fromMs, long toMs,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var connection = database.Open();
        using var transaction = connection.BeginTransaction(deferred: true);
        var remaining = IHistorianStore.MaxAnalysisSamples;
        var series = new List<IReadOnlyList<HistoryPoint>>(ids.Count);
        foreach (var id in ids)
        {
            using var command = Command(connection, """
                SELECT ts_utc_ms, val_num, val_text, quality FROM tag_history
                WHERE tag_id=$id AND ts_utc_ms BETWEEN $from AND $to
                ORDER BY ts_utc_ms LIMIT $limit
                """, transaction, ("$id", id), ("$from", fromMs), ("$to", toMs), ("$limit", remaining + 1));
            using var reader = command.ExecuteReader();
            var points = ReadAll(reader, cancellationToken);
            remaining -= points.Count;
            if (remaining < 0) return null;
            series.Add(points);
        }
        return series;
    }

    public ValueTask<int> PruneOlderThanAsync(string tagId, long cutoffUtcMs, CancellationToken cancellationToken = default) =>
        database.WriteAsync((connection, transaction) =>
        {
            using var command = Command(connection, "DELETE FROM tag_history WHERE tag_id=$tag AND ts_utc_ms<$cutoff",
                transaction, ("$tag", tagId), ("$cutoff", cutoffUtcMs));
            return command.ExecuteNonQuery();
        }, cancellationToken);

    private static List<HistoryPoint> ReadAll(SqliteDataReader reader, CancellationToken ct)
    {
        var points = new List<HistoryPoint>();
        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            points.Add(Point(reader));
        }
        return points;
    }

    private static List<HistoryPoint> Downsample(SqliteDataReader reader, long start, long end, int maxPoints, CancellationToken ct)
    {
        reader.Read();
        var first = Point(reader);
        var points = new List<HistoryPoint> { first };
        // Reserve two slots for the endpoints and two per bucket for extrema or a gap.
        var buckets = (maxPoints - 2) / 2;
        var span = (decimal)end - start;
        var bucket = -1;
        HistoryPoint? min = null, max = null, bucketFirst = null, bucketLast = null;
        HistoryPoint? firstGap = null, lastGap = null;
        double? low = null, high = null;

        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            var point = Point(reader);
            if (point.TsMs == end)
            {
                Flush();
                points.Add(point);
                break;
            }
            var next = (int)(((decimal)point.TsMs - start) * buckets / span);
            if (next != bucket)
            {
                Flush();
                bucket = next;
                bucketFirst = point;
            }
            bucketLast = point;
            if (!HmiJson.IsUsableQuality(point.Quality) || point.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
            {
                firstGap ??= point;
                lastGap = point;
                continue;
            }
            // After the first gap, an interior valid run may have missing data on both sides.
            if (firstGap is not null) continue;
            if (Number(point.Value) is not { } number) continue;
            if (low is null || number < low) { min = point; low = number; }
            if (high is null || number >= high) { max = point; high = number; }
        }
        return points;

        void Flush()
        {
            if (bucketFirst is null) return;
            if (firstGap is null)
            {
                var a = min ?? bucketFirst;
                var b = max ?? bucketLast!;
                if (a.TsMs > b.TsMs) (a, b) = (b, a);
                points.Add(a);
                if (a.TsMs != b.TsMs) points.Add(b);
            }
            else if (bucketFirst.TsMs < firstGap.TsMs)
            {
                // Use one sample before all gaps. Omitting the rest leaves the gap
                // between this sample and the next retained valid run.
                points.Add(FurthestFromZero() ?? bucketFirst);
                points.Add(firstGap);
            }
            else
            {
                points.Add(firstGap);
                // A valid tail after the final gap can safely join the following bucket.
                var tail = bucketLast!.TsMs > lastGap!.TsMs ? bucketLast : lastGap;
                if (tail.TsMs != firstGap.TsMs) points.Add(tail);
            }
            min = max = bucketFirst = bucketLast = null;
            firstGap = lastGap = null;
            low = high = null;
        }

        HistoryPoint? FurthestFromZero() => low is { } minimum && high is { } maximum && Math.Abs(minimum) >= Math.Abs(maximum)
            ? min : max;
    }

    private static HistoryPoint Point(SqliteDataReader reader) => new(reader.GetInt64(0),
        reader.Real(1) is { } number ? JsonSerializer.SerializeToElement(number) : reader.Json(2), reader.GetString(3));

    private static double? Number(JsonElement value) =>
        value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number) && double.IsFinite(number) ? number : null;
}
