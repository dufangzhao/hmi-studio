using System.Diagnostics;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Hmi.Core;

namespace Hmi.Ai;

public sealed record AiConnectionResult(bool Ok,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? StatusCode,
    long LatencyMs, [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Model, string Message);

public sealed class AiProviderException(string message, int? statusCode = null) : Exception(message)
{
    public int? StatusCode { get; } = statusCode;
}

public sealed class OpenAiChatClient(HttpClient httpClient)
{
    public async Task<AiConnectionResult> TestConnectionAsync(AiConfig config,
        CancellationToken cancellationToken = default)
    {
        var start = Stopwatch.GetTimestamp();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(config.TimeoutSec));
        var model = config.Redact(config.Model);
        try
        {
            var result = await SendAsync(config, new
            {
                config.Model,
                messages = new[] { new { role = "user", content = "Reply with OK." } },
                max_tokens = 16
            }, deadline.Token);
            return new(true, result.StatusCode, Elapsed(), model, "Connection successful.");
        }
        catch (AiProviderException error) { return new(false, error.StatusCode, Elapsed(), model, error.Message); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new(false, null, Elapsed(), model, "AI provider request timed out.");
        }

        long Elapsed() => (long)Stopwatch.GetElapsedTime(start).TotalMilliseconds;
    }

    internal async Task<ProviderMessage> CompleteAsync(AiConfig config, IReadOnlyList<ProviderMessage> messages,
        IReadOnlyList<ProviderTool> tools, CancellationToken cancellationToken)
    {
        var result = await SendAsync(config, new
        {
            config.Model, config.Temperature, messages, tools, tool_choice = "auto"
        }, cancellationToken);
        return result.Message;
    }

    private async Task<(ProviderMessage Message, int StatusCode)> SendAsync(AiConfig config, object payload,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, config.BaseUrl + "/chat/completions")
        {
            Content = JsonContent.Create(payload, options: HmiJson.Options)
        };
        if (config.ApiKey is { } key) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        int? status = null;
        try
        {
            using var response = await httpClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead,
                cancellationToken);
            status = (int)response.StatusCode;
            if (!response.IsSuccessStatusCode)
                throw new AiProviderException($"AI provider returned HTTP {status}.", status);
            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            using var document = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken);
            var message = ReadMessage(document.RootElement);
            return (message, status.Value);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException
                                      or IndexOutOfRangeException)
        {
            throw new AiProviderException("AI provider returned an invalid chat completion.", status);
        }
        catch (Exception error) when (error is HttpRequestException or IOException)
        {
            throw new AiProviderException("Unable to communicate with the AI provider.", status);
        }
    }

    private static ProviderMessage ReadMessage(JsonElement root)
    {
        var message = root.GetProperty("choices")[0].GetProperty("message");
        var content = message.TryGetProperty("content", out var text) ? text.GetString() : null;
        List<ProviderCall>? calls = null;
        if (message.TryGetProperty("tool_calls", out var toolCalls) && toolCalls.ValueKind != JsonValueKind.Null)
        {
            calls = [];
            foreach (var call in toolCalls.EnumerateArray())
            {
                var type = ReadRequiredString(call, "type");
                var function = call.GetProperty("function");
                var arguments = function.TryGetProperty("arguments", out var value) && value.ValueKind == JsonValueKind.String
                    ? value.GetString()! : "";
                calls.Add(new(ReadRequiredString(call, "id"), type,
                    new(ReadRequiredString(function, "name"), arguments)));
            }
        }
        if (content is null && calls is not { Count: > 0 }) throw new JsonException();
        return new("assistant", content, calls is { Count: > 0 } ? calls : null);
    }

    private static string ReadRequiredString(JsonElement value, string property) =>
        value.GetProperty(property).GetString() is { Length: > 0 } text ? text : throw new JsonException();
}

internal sealed record ProviderMessage(string Role,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Content,
    [property: JsonPropertyName("tool_calls")] IReadOnlyList<ProviderCall>? ToolCalls = null,
    [property: JsonPropertyName("tool_call_id")] string? ToolCallId = null);

internal sealed record ProviderCall(string Id, string Type, ProviderInvocation Function);
internal sealed record ProviderInvocation(string Name, string Arguments);
internal sealed record ProviderTool(string Type, ProviderFunction Function);
internal sealed record ProviderFunction(string Name, string Description, JsonElement Parameters);
