using Microsoft.Data.Sqlite;
using static Hmi.Storage.Sqlite.SqliteQueries;

namespace Hmi.Storage.Sqlite;

public sealed class SqliteAlarmStore(SqliteDatabase database) : IAlarmStore
{
    private const string Select = """
        SELECT id, tag_id, rule_type, priority, state, raised_at_ms, trigger_value, threshold,
               acked_at_ms, acked_by, returned_at_ms, message FROM alarm_events
        """;

    public ValueTask<long> InsertAsync(AlarmEvent alarm, CancellationToken cancellationToken = default) =>
        database.WriteAsync((connection, transaction) =>
        {
            using var command = Command(connection, """
                INSERT INTO alarm_events(tag_id, rule_type, priority, state, raised_at_ms, trigger_value, threshold, message)
                VALUES ($tag, $rule, $priority, $state, $raised, $value, $threshold, $message)
                RETURNING id
                """, transaction, ("$tag", alarm.TagId), ("$rule", alarm.RuleType), ("$priority", alarm.Priority),
                ("$state", alarm.State), ("$raised", alarm.RaisedAtMs), ("$value", JsonText(alarm.TriggerValue)),
                ("$threshold", alarm.Threshold), ("$message", alarm.Message ?? ""));
            return (long)command.ExecuteScalar()!;
        }, cancellationToken);

    public async ValueTask UpdateStateAsync(AlarmEvent alarm, CancellationToken cancellationToken = default) =>
        await database.WriteAsync((connection, transaction) => Update(connection, transaction, alarm), cancellationToken);

    public async ValueTask AcknowledgeAsync(IReadOnlyList<AlarmAcknowledgement> changes, CancellationToken cancellationToken = default)
    {
        if (changes.Count == 0) return;
        await database.WriteAsync((connection, transaction) =>
        {
            foreach (var change in changes)
            {
                Update(connection, transaction, change.Alarm);
                SqliteAuditStore.Append(connection, transaction, change.Audit);
            }
            return true;
        }, cancellationToken);
    }

    public ValueTask<IReadOnlyList<AlarmEvent>> ListActiveAsync(CancellationToken cancellationToken = default) =>
        ReadAsync(Select + " WHERE state <> 'cleared' ORDER BY raised_at_ms DESC, id DESC", cancellationToken);

    public ValueTask<IReadOnlyList<AlarmEvent>> QueryAsync(AlarmQuery filter, CancellationToken cancellationToken = default)
    {
        var scope = filter.Scope == "active" ? "state <> 'cleared' AND " : "";
        return ReadAsync(Select + " WHERE " + scope + """
            ($priority IS NULL OR priority=$priority) AND ($tag IS NULL OR tag_id=$tag)
            AND ($id IS NULL OR id=$id) AND ($state IS NULL OR state=$state)
            AND ($from IS NULL OR raised_at_ms >= $from) AND ($to IS NULL OR raised_at_ms <= $to)
            AND ($filter IS NULL OR instr(lower(tag_id), lower($filter)) > 0
                                 OR instr(lower(message), lower($filter)) > 0)
            ORDER BY raised_at_ms DESC, id DESC LIMIT $limit
            """.Insert(0, " "), cancellationToken, ("$priority", filter.Priority), ("$tag", filter.TagId),
            ("$filter", filter.GroupFilter), ("$limit", filter.Limit), ("$id", filter.Id), ("$state", filter.State),
            ("$from", filter.FromMs), ("$to", filter.ToMs));
    }

    private ValueTask<IReadOnlyList<AlarmEvent>> ReadAsync(string sql, CancellationToken ct,
        params (string, object?)[] parameters)
    {
        ct.ThrowIfCancellationRequested();
        using var connection = database.Open();
        using var command = Command(connection, sql, null, parameters);
        using var reader = command.ExecuteReader();
        var alarms = new List<AlarmEvent>();
        while (reader.Read())
        {
            ct.ThrowIfCancellationRequested();
            alarms.Add(new(reader.GetInt64(0), reader.GetString(1), reader.GetString(2), reader.GetString(3),
                reader.GetString(4), reader.GetInt64(5), reader.Json(6), reader.Real(7),
                reader.Integer(8), reader.Text(9), reader.Integer(10), reader.Text(11)));
        }
        return ValueTask.FromResult<IReadOnlyList<AlarmEvent>>(alarms);
    }

    private static int Update(SqliteConnection connection, SqliteTransaction transaction, AlarmEvent alarm)
    {
        using var command = Command(connection, """
            UPDATE alarm_events SET state=$state, acked_at_ms=$acked, acked_by=$actor, returned_at_ms=$returned
            WHERE id=$id AND (
                (state='active_unack' AND $state IN ('active_ack', 'returned_unack'))
                OR (state IN ('active_ack', 'returned_unack') AND $state='cleared')
            )
            """, transaction, ("$state", alarm.State), ("$acked", alarm.AckedAtMs), ("$actor", alarm.AckedBy),
            ("$returned", alarm.ReturnedAtMs), ("$id", alarm.Id));
        if (command.ExecuteNonQuery() != 1)
            throw new InvalidOperationException("The alarm no longer permits this state transition.");
        return 1;
    }
}
