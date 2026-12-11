using System.Security.Cryptography;
using System.Text;

namespace Hmi.Storage;

public static class HmiRoles
{
    public const string Viewer = "viewer";
    public const string Operator = "operator";
    public const string Engineer = "engineer";
    public const string Admin = "admin";

    public static bool IsValid(string? role) => Rank(role) > 0;
    public static bool Allows(string? role, string minimum) => IsValid(minimum) && Rank(role) >= Rank(minimum);

    private static int Rank(string? role) => role switch
    {
        Viewer => 1, Operator => 2, Engineer => 3, Admin => 4, _ => 0
    };
}

public sealed record AuthPrincipal(long Id, string Username, string Role);
public sealed record ActiveSession(AuthPrincipal Principal, long ExpiresAtMs);
public sealed record UserSummary(long Id, string Username, string Role, bool IsActive, long CreatedAtMs);
public sealed record NewUser(string Username, string Password, string Role);
public sealed record UserUpdate(string? Role = null, bool? IsActive = null, string? Password = null);
public sealed record UserUpdateResult(string Outcome, UserSummary? User = null, bool SessionsRevoked = false);

public static class SessionToken
{
    public static string Hash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
}

public interface IUserStore
{
    ValueTask<bool> BootstrapAsync(IReadOnlyList<NewUser> users, long nowMs, CancellationToken ct = default);
    ValueTask RejectActiveCredentialsAsync(IReadOnlyList<NewUser> credentials, CancellationToken ct = default);
    ValueTask<IReadOnlyList<UserSummary>> ListAsync(CancellationToken ct = default);
    ValueTask<UserSummary?> CreateAsync(NewUser user, long nowMs, CancellationToken ct = default);
    ValueTask<UserUpdateResult> UpdateAsync(long id, UserUpdate update, CancellationToken ct = default);
    ValueTask<AuthPrincipal?> LoginAsync(string username, string password, string token, long nowMs, long expiresMs,
        string clientIp, CancellationToken ct = default);
    ValueTask<AuthPrincipal?> ResolveSessionAsync(string token, long nowMs, CancellationToken ct = default);
    ValueTask<ActiveSession?> ResolveActiveSessionAsync(string token, long nowMs, CancellationToken ct = default);
    ValueTask LogoutAsync(string token, long nowMs, string clientIp, CancellationToken ct = default);
}
