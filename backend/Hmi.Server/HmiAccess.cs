using Hmi.Storage;

namespace Hmi.Server;

internal static class HmiAccess
{
    public static AuthPrincipal? Principal(this HttpContext context) => context.Features.Get<AuthPrincipal>();

    public static string ClientIp(HttpContext context) => context.Connection.RemoteIpAddress?.ToString() ?? "";

    public static T RequireRole<T>(this T endpoint, string minimum, bool devOnly = false)
        where T : IEndpointConventionBuilder => endpoint.WithMetadata(new RequiredRole(minimum, devOnly));

    public static async Task AuthorizeAsync(HttpContext context, RequestDelegate next, AuthService auth, WorkspaceService workspaces)
    {
        var principal = await auth.ResolveAsync(context, context.RequestAborted);
        context.Features.Set(principal);
        var path = context.Request.Path;
        var scoped = (path.StartsWithSegments("/api") || path.StartsWithSegments("/ws")) &&
            !path.StartsWithSegments("/api/workspaces") &&
            (context.Request.Query.ContainsKey("workspace") || context.Request.Query.ContainsKey("version"));
        var required = context.GetEndpoint()?.Metadata.GetMetadata<RequiredRole>();
        if ((scoped || required is not null) && principal is null)
        {
            context.Response.StatusCode = 401;
            return;
        }
        if (required is not null && (!HmiRoles.Allows(principal?.Role, required.Minimum) ||
            required.DevOnly && !auth.Development && !scoped))
        {
            context.Response.StatusCode = 403;
            return;
        }
        // A scoped request must be admitted by the owner and route checks before any
        // handler runs. A bad workspace/version can never fall through to the host.
        if (scoped) await workspaces.DispatchAsync(context, next, principal!);
        else await next(context);
    }

    public static SaveActor SaveActor(HttpContext context) => new(context.Principal()!, ClientIp(context),
        context.Request.Headers["X-Hmi-Action"] == "ai.apply");

    private sealed record RequiredRole(string Minimum, bool DevOnly);
}
