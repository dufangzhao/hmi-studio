using System.Security.Cryptography;
using Microsoft.AspNetCore.WebUtilities;
using Hmi.Storage;

namespace Hmi.Server;

internal sealed class AuthService(IUserStore users, IConfiguration configuration, ILogger<AuthService> logger) : IHostedService
{
    public const string CookieName = "hmi_session";
    private static readonly TimeSpan SessionLifetime = TimeSpan.FromHours(12);
    private static readonly NewUser[] DemoUsers =
    [
        new("admin", "admin123", HmiRoles.Admin),
        new("engineer", "eng123", HmiRoles.Engineer),
        new("operator", "op123", HmiRoles.Operator),
        new("viewer", "view123", HmiRoles.Viewer)
    ];
    private readonly SemaphoreSlim _sessionGate = new(1, 1);
    private event Action<long?, string?>? SessionRevoked;

    public bool Development => (configuration["HMI_MODE"] ?? "dev") == "dev";
    public IReadOnlyList<string>? QuickAccounts => Development ? DemoUsers.Select(user => user.Role).ToArray() : null;

    public async Task StartAsync(CancellationToken cancellationToken)
    {
        var password = configuration["HMI_ADMIN_PASSWORD"];
        if (!Development && password is { Length: < 8 })
            throw new InvalidOperationException("HMI_ADMIN_PASSWORD must have at least 8 characters in production.");
        var demo = Development && password is null;
        var generated = !Development && password is null;
        if (generated) password = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(15));
        var created = await users.BootstrapAsync(demo ? DemoUsers : [new("admin", password!, HmiRoles.Admin)],
            Now(), cancellationToken);
        if (!Development)
            await users.RejectActiveCredentialsAsync(DemoUsers, cancellationToken);

        if (created && demo)
            logger.LogWarning("Development accounts created (admin/admin123, engineer/eng123, operator/op123, viewer/view123).");
        if (created && generated)
            logger.LogWarning("Initial production password for admin: {BootstrapPassword}", password);
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public async Task<AuthSession?> LoginAsync(LoginRequest login, HttpContext context)
    {
        var now = DateTimeOffset.UtcNow;
        var expires = now.Add(SessionLifetime);
        var token = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var user = await users.LoginAsync(login.Username!.Trim(), login.Password!, token, now.ToUnixTimeMilliseconds(),
            expires.ToUnixTimeMilliseconds(), HmiAccess.ClientIp(context), context.RequestAborted);
        return user is null ? null : new(user, token, expires);
    }

    public ValueTask<AuthPrincipal?> ResolveAsync(HttpContext context, CancellationToken ct) =>
        RequestToken(context.Request) is { } token
            ? users.ResolveSessionAsync(token, Now(), ct)
            : ValueTask.FromResult<AuthPrincipal?>(null);

    public async ValueTask LogoutAsync(HttpContext context)
    {
        if (RequestToken(context.Request) is not { } token) return;
        await _sessionGate.WaitAsync(context.RequestAborted);
        try
        {
            await users.LogoutAsync(token, Now(), HmiAccess.ClientIp(context), context.RequestAborted);
            SessionRevoked?.Invoke(null, SessionToken.Hash(token));
        }
        finally { _sessionGate.Release(); }
    }

    public async ValueTask<UserUpdateResult> UpdateUserAsync(long id, UserUpdate update, CancellationToken ct)
    {
        await _sessionGate.WaitAsync(ct);
        try
        {
            var result = await users.UpdateAsync(id, update, ct);
            if (result.SessionsRevoked) SessionRevoked?.Invoke(id, null);
            return result;
        }
        finally { _sessionGate.Release(); }
    }

    public async ValueTask<SessionWatch?> WatchSessionAsync(HttpContext context, CancellationTokenSource revoked,
        CancellationToken ct)
    {
        if (RequestToken(context.Request) is not { } token) return null;
        await _sessionGate.WaitAsync(ct);
        try
        {
            // Recheck the handshake credential while registering, so it cannot miss a concurrent revocation or expiry.
            var active = await users.ResolveActiveSessionAsync(token, Now(), ct);
            var after = Now();
            if (active is null || after >= active.ExpiresAtMs) return null;
            var watch = new SessionWatch(this, users, active.Principal.Id, token, SessionToken.Hash(token), active.ExpiresAtMs, revoked);
            SessionRevoked += watch.OnRevoked;
            watch.ArmExpiry(after);
            return watch;
        }
        finally { _sessionGate.Release(); }
    }

    public async ValueTask WaitForRevocationAsync(CancellationToken ct)
    {
        // Do not send a frame while a session deletion is committing and its notification is pending.
        await _sessionGate.WaitAsync(ct);
        _sessionGate.Release();
    }

    internal sealed class SessionWatch(AuthService owner, IUserStore store, long userId, string token, string tokenHash, long expiresAtMs,
        CancellationTokenSource revoked) : IAsyncDisposable
    {
        private long _expiresAtMs = expiresAtMs;

        public void ArmExpiry(long nowMs)
        {
            var remaining = Math.Max(0, _expiresAtMs - nowMs);
            if (remaining > int.MaxValue - 1) return;
            try { revoked.CancelAfter(TimeSpan.FromMilliseconds(remaining)); }
            catch (ObjectDisposedException) { }
        }

        public void OnRevoked(long? id, string? hash)
        {
            if (id != userId && hash != tokenHash) return;
            try { revoked.Cancel(); }
            catch (ObjectDisposedException) { }
        }

        public async ValueTask EnsureActiveAsync(CancellationToken ct)
        {
            await owner.WaitForRevocationAsync(ct);
            var now = Now();
            if (now >= _expiresAtMs)
            {
                try { revoked.Cancel(); }
                catch (ObjectDisposedException) { }
                ct.ThrowIfCancellationRequested();
            }
            var active = await store.ResolveActiveSessionAsync(token, now, ct);
            var after = Now();
            if (active is null || after >= active.ExpiresAtMs)
            {
                try { revoked.Cancel(); }
                catch (ObjectDisposedException) { }
                ct.ThrowIfCancellationRequested();
                return;
            }
            if (active.ExpiresAtMs < _expiresAtMs)
            {
                _expiresAtMs = active.ExpiresAtMs;
                ArmExpiry(after);
            }
        }

        public async ValueTask DisposeAsync()
        {
            await owner._sessionGate.WaitAsync();
            try { owner.SessionRevoked -= OnRevoked; }
            finally { owner._sessionGate.Release(); }
        }
    }

    public static CookieOptions Cookie(HttpRequest request, DateTimeOffset? expires = null) => new()
    {
        HttpOnly = true, SameSite = SameSiteMode.Lax, Path = "/", Secure = request.IsHttps, Expires = expires,
        IsEssential = true
    };

    private static string? RequestToken(HttpRequest request)
    {
        var supplied = request.Headers.Authorization.ToString();
        var token = supplied.Length == 0 ? request.Cookies[CookieName] :
            supplied.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? supplied[7..].Trim() : null;
        return token is { Length: 43 } && token.All(character => char.IsAsciiLetterOrDigit(character) ||
            character is '-' or '_') ? token : null;
    }

    private static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}

internal sealed record LoginRequest(string? Username, string? Password);
internal sealed record AuthSession(AuthPrincipal User, string Token, DateTimeOffset Expires);
