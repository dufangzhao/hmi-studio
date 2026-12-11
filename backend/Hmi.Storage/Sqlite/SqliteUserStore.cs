using System.Security.Cryptography;
using Hmi.Core;
using Microsoft.Data.Sqlite;
using static Hmi.Storage.Sqlite.SqliteQueries;

namespace Hmi.Storage.Sqlite;

public sealed class SqliteUserStore(SqliteDatabase database) : IUserStore
{
    private const string Columns = "id, username, role, is_active, created_at_ms";
    private static readonly Lazy<string> DummyHash = new(() => HashPassword(Convert.ToHexString(RandomNumberGenerator.GetBytes(32))));

    public async ValueTask<bool> BootstrapAsync(IReadOnlyList<NewUser> users, long nowMs, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        using (var connection = database.Open())
            if (HasUsers(connection)) return false;

        var seed = users.Select(user => (User: user, Hash: HashPassword(user.Password))).ToArray();
        return await database.WriteAsync((connection, transaction) =>
        {
            if (HasUsers(connection, transaction)) return false;
            foreach (var (user, hash) in seed)
                if (Insert(connection, transaction, user, hash, nowMs) is null)
                    throw new InvalidOperationException("Duplicate bootstrap username.");
            return true;
        }, ct);
    }

    public ValueTask<IReadOnlyList<UserSummary>> ListAsync(CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        using var connection = database.Open();
        using var command = Command(connection, $"SELECT {Columns} FROM users ORDER BY username");
        using var reader = command.ExecuteReader();
        var users = new List<UserSummary>();
        while (reader.Read()) users.Add(User(reader));
        return ValueTask.FromResult<IReadOnlyList<UserSummary>>(users);
    }

    public ValueTask RejectActiveCredentialsAsync(IReadOnlyList<NewUser> credentials, CancellationToken ct = default)
    {
        using var connection = database.Open();
        using var transaction = connection.BeginTransaction(deferred: true);
        foreach (var credential in credentials)
        {
            ct.ThrowIfCancellationRequested();
            using var command = Command(connection, "SELECT password_hash FROM users WHERE username=$name AND is_active=1",
                transaction, ("$name", credential.Username));
            if (command.ExecuteScalar() is string hash && VerifyPassword(credential.Password, hash))
                throw new InvalidOperationException($"Production startup refused: active account '{credential.Username}' still uses a development demo password. Rotate the password or deactivate the account before restarting.");
        }
        return ValueTask.CompletedTask;
    }

    public ValueTask<UserSummary?> CreateAsync(NewUser user, long nowMs, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var hash = HashPassword(user.Password);
        return database.WriteAsync((connection, transaction) => Insert(connection, transaction, user, hash, nowMs), ct);
    }

    public ValueTask<UserUpdateResult> UpdateAsync(long id, UserUpdate update, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var passwordHash = update.Password is { } password ? HashPassword(password) : null;
        return database.WriteAsync((connection, transaction) =>
        {
            UserSummary before;
            using (var select = Command(connection, $"SELECT {Columns} FROM users WHERE id=$id", transaction, ("$id", id)))
            using (var row = select.ExecuteReader())
            {
                if (!row.Read()) return new UserUpdateResult("not_found");
                before = User(row);
            }

            var next = before with { Role = update.Role ?? before.Role, IsActive = update.IsActive ?? before.IsActive };
            if (!HmiRoles.IsValid(next.Role)) throw new ArgumentException("Unknown user role.", nameof(update));
            if (before is { Role: HmiRoles.Admin, IsActive: true } && next is not { Role: HmiRoles.Admin, IsActive: true })
            {
                using var others = Command(connection,
                    "SELECT EXISTS(SELECT 1 FROM users WHERE role='admin' AND is_active=1 AND id<>$id)",
                    transaction, ("$id", id));
                if ((long)others.ExecuteScalar()! == 0) return new UserUpdateResult("last_admin");
            }
            if (before == next && passwordHash is null && update.IsActive != false)
                return new UserUpdateResult("ok", before);

            using var change = Command(connection, """
                UPDATE users SET role=$role, is_active=$active, password_hash=COALESCE($password, password_hash) WHERE id=$id;
                DELETE FROM user_sessions WHERE user_id=$id;
                """, transaction, ("$role", next.Role), ("$active", next.IsActive), ("$password", passwordHash), ("$id", id));
            change.ExecuteNonQuery();
            return new UserUpdateResult("ok", next, SessionsRevoked: true);
        }, ct);
    }

    public async ValueTask<AuthPrincipal?> LoginAsync(string username, string password, string token, long nowMs, long expiresMs,
        string clientIp, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        string? storedHash;
        using (var connection = database.Open())
        using (var select = Command(connection, "SELECT password_hash FROM users WHERE username=$name AND is_active=1",
            null, ("$name", username)))
            storedHash = (string?)select.ExecuteScalar();

        var verified = VerifyPassword(password, storedHash ?? DummyHash.Value);
        return await database.WriteAsync((connection, transaction) =>
        {
            AuthPrincipal? principal = null;
            if (verified && storedHash is not null)
            {
                // Re-check the credential under the write transaction after the expensive hash computation.
                using var select = Command(connection, """
                    SELECT id, username, role FROM users WHERE username=$name AND password_hash=$hash AND is_active=1
                    """, transaction, ("$name", username), ("$hash", storedHash));
                using var row = select.ExecuteReader();
                if (row.Read()) principal = Principal(row);
            }
            if (principal is not null)
            {
                using var insert = Command(connection, """
                    DELETE FROM user_sessions WHERE expires_at_ms <= $now;
                    INSERT INTO user_sessions(token_hash, user_id, expires_at_ms, created_at_ms)
                    VALUES ($token, $id, $expires, $now);
                    """, transaction, ("$token", SessionToken.Hash(token)), ("$id", principal.Id), ("$expires", expiresMs), ("$now", nowMs));
                insert.ExecuteNonQuery();
            }
            SqliteAuditStore.Append(connection, transaction, SessionAudit(nowMs, principal, clientIp, "auth.login"));
            return principal;
        }, ct);
    }

    public ValueTask<AuthPrincipal?> ResolveSessionAsync(string token, long nowMs, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        using var connection = database.Open();
        return ValueTask.FromResult(FindSession(connection, null, SessionToken.Hash(token), nowMs)?.Principal);
    }

    public ValueTask<ActiveSession?> ResolveActiveSessionAsync(string token, long nowMs, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        using var connection = database.Open();
        return ValueTask.FromResult(FindSession(connection, null, SessionToken.Hash(token), nowMs));
    }

    public async ValueTask LogoutAsync(string token, long nowMs, string clientIp, CancellationToken ct = default)
    {
        var hash = SessionToken.Hash(token);
        await database.WriteAsync((connection, transaction) =>
        {
            var principal = FindSession(connection, transaction, hash, nowMs)?.Principal;
            using var delete = Command(connection, "DELETE FROM user_sessions WHERE token_hash=$token OR expires_at_ms<=$now",
                transaction, ("$token", hash), ("$now", nowMs));
            delete.ExecuteNonQuery();
            if (principal is not null)
                SqliteAuditStore.Append(connection, transaction, SessionAudit(nowMs, principal, clientIp, "auth.logout"));
            return true;
        }, ct);
    }

    private static ActiveSession? FindSession(SqliteConnection connection, SqliteTransaction? transaction, string hash, long nowMs)
    {
        using var command = Command(connection, """
            SELECT users.id, users.username, users.role, user_sessions.expires_at_ms FROM user_sessions
            JOIN users ON users.id=user_sessions.user_id
            WHERE token_hash=$token AND expires_at_ms>$now AND users.is_active=1
            """, transaction, ("$token", hash), ("$now", nowMs));
        using var row = command.ExecuteReader();
        return row.Read() ? new ActiveSession(Principal(row), row.GetInt64(3)) : null;
    }

    private static bool HasUsers(SqliteConnection connection, SqliteTransaction? transaction = null)
    {
        using var query = Command(connection, "SELECT EXISTS(SELECT 1 FROM users)", transaction);
        return (long)query.ExecuteScalar()! != 0;
    }

    private static UserSummary? Insert(SqliteConnection connection, SqliteTransaction transaction, NewUser user, string hash, long nowMs)
    {
        if (!HmiRoles.IsValid(user.Role)) throw new ArgumentException("Unknown user role.", nameof(user));
        using var command = Command(connection, """
            INSERT INTO users(username, password_hash, role, created_at_ms) VALUES ($name, $hash, $role, $now)
            ON CONFLICT(username) DO NOTHING RETURNING
            """ + " " + Columns, transaction, ("$name", user.Username), ("$hash", hash), ("$role", user.Role), ("$now", nowMs));
        using var row = command.ExecuteReader();
        return row.Read() ? User(row) : null;
    }

    private static UserSummary User(SqliteDataReader row) =>
        new(row.GetInt64(0), row.GetString(1), row.GetString(2), row.GetBoolean(3), row.GetInt64(4));

    private static AuthPrincipal Principal(SqliteDataReader row) => new(row.GetInt64(0), row.GetString(1), row.GetString(2));

    private static AuditEntry SessionAudit(long now, AuthPrincipal? principal, string ip, string action) =>
        new(now, principal?.Username ?? "anonymous", principal?.Role ?? "anonymous", ip, action, "",
            Guid.NewGuid().ToString("N"), principal is null ? "rejected_auth" : "ok", HmiJson.Null, HmiJson.Null);

    private const int Iterations = 100_000;
    private const string Algorithm = "pbkdf2-sha256";
    private static string HashPassword(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, Iterations, HashAlgorithmName.SHA256, 32);
        return FormattableString.Invariant($"{Algorithm}${Iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}");
    }

    private static bool VerifyPassword(string password, string encoded)
    {
        var parts = encoded.Split('$');
        if (parts.Length != 4 || parts[0] != Algorithm || !int.TryParse(parts[1], out var iterations) || iterations < Iterations)
            return false;
        Span<byte> salt = stackalloc byte[16];
        Span<byte> hash = stackalloc byte[32];
        if (!Convert.TryFromBase64String(parts[2], salt, out var saltSize) || saltSize != salt.Length ||
            !Convert.TryFromBase64String(parts[3], hash, out var hashSize) || hashSize != hash.Length)
            return false;

        Span<byte> actual = stackalloc byte[32];
        Rfc2898DeriveBytes.Pbkdf2(password, salt, actual, iterations, HashAlgorithmName.SHA256);
        return CryptographicOperations.FixedTimeEquals(hash, actual);
    }
}
