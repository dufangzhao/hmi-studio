using System.Text.Json.Serialization;
using Hmi.Storage;

namespace Hmi.Server;

internal static class AuthEndpoints
{
    public static void MapAuth(this RouteGroupBuilder api)
    {
        var auth = api.MapGroup("/auth");
        auth.MapPost("/login", async (LoginRequest request, HttpContext context, AuthService service) =>
        {
            if (!ValidUsername(request.Username) || !ValidPassword(request.Password)) return Results.Unauthorized();
            var session = await service.LoginAsync(request, context);
            if (session is null) return Results.Unauthorized();
            context.Response.Cookies.Append(AuthService.CookieName, session.Token, AuthService.Cookie(context.Request, session.Expires));
            var token = context.Request.Headers["X-Hmi-Return-Token"] == "1" ? session.Token : null;
            return Results.Ok(new { user = session.User, token });
        });
        auth.MapPost("/logout", async (HttpContext context, AuthService service) =>
        {
            await service.LogoutAsync(context);
            context.Response.Cookies.Delete(AuthService.CookieName, AuthService.Cookie(context.Request));
            return Results.NoContent();
        });
        auth.MapGet("/me", (HttpContext context, AuthService service) =>
            Results.Ok(new AuthStatus(context.Principal() is not null, context.Principal(), service.QuickAccounts)));

        var users = api.MapGroup("/users").RequireRole(HmiRoles.Admin);
        users.MapGet("", async (IUserStore store, CancellationToken ct) => Results.Ok(await store.ListAsync(ct)));
        users.MapPost("", async (NewUser request, IUserStore store, CancellationToken ct) =>
        {
            if (!ValidUsername(request.Username) || !ValidPassword(request.Password) || !HmiRoles.IsValid(request.Role))
                return InvalidUser();
            var created = await store.CreateAsync(request with { Username = request.Username.Trim() },
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ct);
            return created is null
                ? Results.Conflict(new { code = "USERNAME_EXISTS", message = "The username is already in use." })
                : Results.Created($"/api/users/{created.Id}", created);
        });
        users.MapPatch("/{id:long}", async (long id, UserUpdate request, AuthService service, CancellationToken ct) =>
        {
            if (request.Role is not null && !HmiRoles.IsValid(request.Role) ||
                request.Password is not null && !ValidPassword(request.Password))
                return InvalidUser();
            var result = await service.UpdateUserAsync(id, request, ct);
            return result.Outcome switch
            {
                "ok" => Results.Ok(result.User),
                "last_admin" => Results.Conflict(new { code = "LAST_ACTIVE_ADMIN", message = "At least one active admin is required." }),
                _ => Results.NotFound()
            };
        });
    }

    private static IResult InvalidUser() =>
        Results.BadRequest(new { code = "INVALID_USER", message = "Check the username, password and role." });

    private static bool ValidUsername(string? name) =>
        name?.Trim() is { Length: >= 1 and <= 64 } normalized && !normalized.Any(char.IsControl);

    private static bool ValidPassword(string? password) => password is { Length: >= 1 and <= 1024 };

    private sealed record AuthStatus(bool Authenticated,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] AuthPrincipal? User,
        IReadOnlyList<string>? DevQuickAccounts);
}
