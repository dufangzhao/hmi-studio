using System.Text.Json;
using Hmi.Ai;
using Hmi.Core;
using Hmi.Storage;
using Microsoft.AspNetCore.Http.Features;

namespace Hmi.Server;

internal static class AiEndpoints
{
    public static void AddHmiAi(this IServiceCollection services, string directory, string? configPath)
    {
        services.AddSingleton(_ => new AiConfigStore(directory,
            string.IsNullOrWhiteSpace(configPath) ? null : configPath));
        services.AddSingleton(_ => new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false
        }) { Timeout = Timeout.InfiniteTimeSpan });
        services.AddSingleton<OpenAiChatClient>();
        services.AddSingleton<HmiAgentService>();
    }

    public static async Task ProtectModeAsync(HttpContext context, RequestDelegate next, string mode)
    {
        if (context.Request.Path.StartsWithSegments("/api/ai"))
        {
            context.Response.Headers.CacheControl = "no-store";
            if (mode != "dev")
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
        }
        await next(context);
    }

    public static void MapAi(this RouteGroupBuilder api)
    {
        var group = api.MapGroup("/ai").RequireRole(HmiRoles.Engineer, devOnly: true);
        group.MapGet("/config", (AiConfigStore store, CancellationToken token) =>
            ExecuteAsync(async () => Results.Ok(await store.GetMaskedView(token)), token));
        group.MapPut("/config", (HttpContext context, AiConfigStore store, CancellationToken token) =>
            ExecuteAsync(async () => Results.Ok(await store.SaveAsync(await ReadAsync<AiConfigUpdate>(context), token)), token));
        group.MapPost("/test", (HttpContext context, AiConfigStore store, OpenAiChatClient client, CancellationToken token) =>
            ExecuteAsync(async () =>
            {
                var update = context.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody == true
                    ? await ReadAsync<AiConfigUpdate>(context) : null;
                var config = await store.ResolveAsync(update, token);
                return Results.Ok(await client.TestConnectionAsync(config, token));
            }, token));
        group.MapPost("/models", (HttpContext context, AiConfigStore store, OpenAiChatClient client, CancellationToken token) =>
            ExecuteAsync(async () =>
            {
                var update = context.Features.Get<IHttpRequestBodyDetectionFeature>()?.CanHaveBody == true
                    ? await ReadAsync<AiConfigUpdate>(context) : null;
                var config = await store.ResolveModelsAsync(update, token);
                return Results.Ok(new AiModelsResult(await client.ListModelsAsync(config, token)));
            }, token));
        group.MapPost("/chat", (HttpContext context, AiConfigStore store, ProjectSession session,
            HmiAgentService agent, CancellationToken token) => ExecuteAsync(async () =>
            {
                var request = await ReadAsync<AiChatRequest>(context);
                HmiAgentService.ValidateRequest(request);
                var config = await store.ResolveAsync(null, token);
                var snapshot = await session.CaptureAsync();
                return Results.Ok(await agent.ChatAsync(config, snapshot.Project, request, token));
            }, token));
    }

    private static async Task<T> ReadAsync<T>(HttpContext context) where T : class
    {
        if (!context.Request.HasJsonContentType()) throw new JsonException();
        return await JsonSerializer.DeserializeAsync<T>(context.Request.Body, HmiJson.Options, context.RequestAborted)
            ?? throw new JsonException();
    }

    private static async Task<IResult> ExecuteAsync(Func<Task<IResult>> operation, CancellationToken requestAborted)
    {
        try { return await operation(); }
        catch (JsonException) { return Error(400, "INVALID_AI_REQUEST", "Expected a valid JSON request."); }
        catch (AiChatInputException error)
        {
            return Results.BadRequest(new { code = "INVALID_AI_REQUEST", message = error.Message, error.Diagnostics });
        }
        catch (AiConfigurationException error) { return Error(400, "INVALID_AI_CONFIG", error.Message); }
        catch (AiProviderException error) { return Error(502, "AI_PROVIDER_ERROR", error.Message); }
        catch (OperationCanceledException) when (!requestAborted.IsCancellationRequested)
        {
            return Error(504, "AI_TIMEOUT", "The AI request timed out.");
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException && error is not BadHttpRequestException)
        {
            return Error(500, "AI_CONFIG_IO_ERROR", "Unable to access AI configuration storage.");
        }
    }

    private static IResult Error(int status, string code, string message) =>
        Results.Json(new { code, message }, statusCode: status);
}
