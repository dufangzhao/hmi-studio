using Microsoft.Data.Sqlite;

namespace Hmi.Storage.Sqlite;

public sealed class SqliteDatabase : IDisposable
{
    private readonly string _connectionString;
    private readonly SemaphoreSlim _writer = new(1, 1);

    public SqliteDatabase(string projectDirectory, string? path = null)
    {
        Path = System.IO.Path.GetFullPath(path ?? System.IO.Path.Combine(projectDirectory, ".hmi-runtime", "hmi.db"));
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path)!);
        _connectionString = new SqliteConnectionStringBuilder { DataSource = Path, DefaultTimeout = 5 }.ToString();

        try
        {
            using var connection = Open();
            using var transaction = connection.BeginTransaction();
            using var command = SqliteQueries.Command(connection, Schema, transaction);
            command.ExecuteNonQuery();
            transaction.Commit();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public string Path { get; }

    internal SqliteConnection Open()
    {
        var connection = new SqliteConnection(_connectionString);
        try
        {
            connection.Open();
            using var pragmas = SqliteQueries.Command(connection, """
                PRAGMA busy_timeout=5000;
                PRAGMA synchronous=NORMAL;
                PRAGMA foreign_keys=ON;
                PRAGMA recursive_triggers=ON;
                """);
            pragmas.ExecuteNonQuery();
            using var wal = SqliteQueries.Command(connection, "PRAGMA journal_mode=WAL;");
            if (!string.Equals((string?)wal.ExecuteScalar(), "wal", StringComparison.OrdinalIgnoreCase))
                throw new IOException("The HMI database could not enter WAL mode.");
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    internal async ValueTask<T> WriteAsync<T>(Func<SqliteConnection, SqliteTransaction, T> write, CancellationToken ct)
    {
        await _writer.WaitAsync(ct);
        try
        {
            using var connection = Open();
            using var transaction = connection.BeginTransaction();
            var result = write(connection, transaction);
            transaction.Commit();
            return result;
        }
        finally { _writer.Release(); }
    }

    public void Dispose()
    {
        using var connection = new SqliteConnection(_connectionString);
        SqliteConnection.ClearPool(connection);
        _writer.Dispose();
    }

    private const string Schema = """
        CREATE TABLE IF NOT EXISTS tag_history (
            ts_utc_ms INTEGER NOT NULL, tag_id TEXT NOT NULL, val_num REAL, val_text TEXT,
            quality TEXT NOT NULL, PRIMARY KEY (tag_id, ts_utc_ms)
        );
        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts_utc_ms INTEGER NOT NULL,
            actor TEXT NOT NULL, role TEXT NOT NULL, client_ip TEXT NOT NULL, action TEXT NOT NULL,
            target_screen TEXT, target_node TEXT, tag_id TEXT NOT NULL, old_value TEXT,
            new_value TEXT NOT NULL, interlock_tag TEXT, interlock_state TEXT, interlock_quality TEXT,
            result TEXT NOT NULL, reason TEXT, request_id TEXT NOT NULL, code TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs (ts_utc_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_tag_ts ON audit_logs (tag_id, ts_utc_ms DESC);
        CREATE TRIGGER IF NOT EXISTS trg_audit_no_update BEFORE UPDATE ON audit_logs
        BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;
        CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete BEFORE DELETE ON audit_logs
        BEGIN SELECT RAISE(ABORT, 'audit_logs is append-only'); END;

        CREATE TABLE IF NOT EXISTS alarm_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, tag_id TEXT NOT NULL, rule_type TEXT NOT NULL,
            priority TEXT NOT NULL, state TEXT NOT NULL, trigger_value TEXT, threshold REAL,
            raised_at_ms INTEGER NOT NULL, acked_at_ms INTEGER, acked_by TEXT, returned_at_ms INTEGER, message TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_alarm_state_ts ON alarm_events (state, raised_at_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_alarm_tag_state ON alarm_events (tag_id, rule_type, state);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_alarm_one_active_rule ON alarm_events (tag_id, rule_type)
            WHERE state IN ('active_unack', 'active_ack');

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
            role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS user_sessions (
            token_hash TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at_ms INTEGER NOT NULL, created_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON user_sessions (expires_at_ms);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id);
        """;
}
