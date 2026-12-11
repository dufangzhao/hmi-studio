using Microsoft.Data.Sqlite;
using static Hmi.Storage.Sqlite.SqliteQueries;

namespace Hmi.Storage.Sqlite;

public sealed class SqliteAuditStore(SqliteDatabase database) : IAuditSink, IAuditReader
{
    public async ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default) =>
        await database.WriteAsync((connection, transaction) => Append(connection, transaction, entry), cancellationToken);

    internal static int Append(SqliteConnection connection, SqliteTransaction transaction, AuditEntry entry)
    {
        using var command = Command(connection, """
            INSERT INTO audit_logs(ts_utc_ms, actor, role, client_ip, action, target_screen, target_node, tag_id,
                old_value, new_value, interlock_tag, interlock_state, interlock_quality, result, reason, request_id, code)
            VALUES ($ts, $actor, $role, $ip, $action, $screen, $node, $tag, $old, $new,
                $interlock, $state, $quality, $result, $reason, $request, $code)
            """, transaction, ("$ts", entry.TsMs), ("$actor", entry.Actor), ("$role", entry.Role),
            ("$ip", entry.ClientIp), ("$action", entry.Action), ("$screen", entry.ScreenId), ("$node", entry.NodeId),
            ("$tag", entry.TagId), ("$old", JsonText(entry.OldValue)), ("$new", JsonText(entry.NewValue)),
            ("$interlock", entry.InterlockTag), ("$state", JsonText(entry.InterlockValue)), ("$quality", entry.InterlockQuality),
            ("$result", entry.Result), ("$reason", entry.Reason), ("$request", entry.RequestId), ("$code", entry.Code));
        return command.ExecuteNonQuery();
    }

    public ValueTask<AuditQueryPage> QueryAsync(AuditQuery filter, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var connection = database.Open();
        using var transaction = connection.BeginTransaction(deferred: true);
        var predicates = new List<string>();
        var parameters = new List<(string, object?)>();
        Filter("ts_utc_ms >= $from", "$from", filter.FromMs);
        Filter("ts_utc_ms <= $to", "$to", filter.ToMs);
        Filter("actor = $actor", "$actor", filter.Actor);
        Filter("tag_id = $tag", "$tag", filter.TagId);
        Filter("action = $action", "$action", filter.Action);
        Filter("result = $result", "$result", filter.Result);
        var where = predicates.Count == 0 ? "" : " WHERE " + string.Join(" AND ", predicates);

        using var count = Command(connection, "SELECT COUNT(*) FROM audit_logs" + where, transaction, parameters.ToArray());
        var total = (long)count.ExecuteScalar()!;
        parameters.Add(("$limit", filter.Limit));
        parameters.Add(("$offset", filter.Offset));
        using var command = Command(connection, """
            SELECT ts_utc_ms, actor, role, client_ip, action, tag_id, request_id, result, old_value, new_value,
                   target_screen, target_node, reason, code, interlock_tag, interlock_state, interlock_quality
            FROM audit_logs
            """ + where + " ORDER BY ts_utc_ms DESC, id DESC LIMIT $limit OFFSET $offset",
            transaction, parameters.ToArray());
        using var reader = command.ExecuteReader();
        var items = new List<AuditEntry>();
        while (reader.Read())
        {
            cancellationToken.ThrowIfCancellationRequested();
            items.Add(new(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetString(7),
                reader.Json(8), reader.Json(9), reader.Text(10), reader.Text(11), reader.Text(12), reader.Text(13),
                reader.Text(14), reader.Json(15), reader.Text(16)));
        }
        return ValueTask.FromResult(new AuditQueryPage(items, total));

        void Filter(string predicate, string name, object? value)
        {
            if (value is null) return;
            predicates.Add(predicate);
            parameters.Add((name, value));
        }
    }
}
