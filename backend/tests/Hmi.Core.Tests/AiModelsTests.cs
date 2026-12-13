using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class AiModelsTests
{
    private const string Secret = "sk-test-models-secret";
    private static CancellationToken Token => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ModelsCanBeListedBeforeAnyConfigurationIsSaved()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        var configPath = fixture.PathFor("private/ai-models.json");
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;

        using (var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = address, apiKey = Secret
        }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            Assert.Equal(["default-model"], Models(await ReadSanitized(response)));
        }

        // Saving still requires a model; listing never weakens that rule.
        using (var save = await client.PutAsJsonAsync("/api/ai/config", new { baseUrl = address }, Token))
        {
            Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
            Assert.Equal("INVALID_AI_CONFIG", (await ReadSanitized(save)).GetProperty("code").GetString());
        }
        Assert.False(File.Exists(configPath));
        Assert.False(Directory.Exists(Path.GetDirectoryName(configPath)!));

        var request = Assert.Single(provider.Requests);
        Assert.Equal("GET", request.Method);
        Assert.Equal("/v1/models", request.Path);
        Assert.Equal("Bearer " + Secret, request.Authorization);
        Assert.Equal("", request.Cookie);
    }

    [Fact]
    public async Task KeylessLocalProviderIsQueriedWithoutAnAuthorizationHeader()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/keyless").AbsoluteUri
        }, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["default-model"], Models(await ReadSanitized(response)));
        Assert.Equal("", Assert.Single(provider.Requests).Authorization);
        Assert.False(File.Exists(fixture.PathFor("ai.json")));
    }

    [Fact]
    public async Task ModelListKeepsProviderOrderAndDropsBlankDuplicateAndInvalidIds()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/ordered").AbsoluteUri, apiKey = Secret
        }, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["zeta/model", "alpha", "Zeta/Model"], Models(await ReadSanitized(response)));
    }

    [Fact]
    public async Task EmptyModelListIsASuccessfulResponse()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/empty").AbsoluteUri, apiKey = Secret
        }, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Empty(Models(await ReadSanitized(response)));
    }

    [Fact]
    public async Task MalformedListsAndUpstreamErrorsAreSanitized()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        foreach (var (scenario, message) in new[]
                 {
                     ("missing", "AI provider returned an invalid model list."),
                     ("bad", "AI provider returned an invalid model list."),
                     ("reject", "AI provider returned HTTP 401.")
                 })
        {
            using var response = await client.PostAsJsonAsync("/api/ai/models", new
            {
                baseUrl = new Uri(provider.Address, "/" + scenario).AbsoluteUri, apiKey = Secret
            }, Token);
            Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
            var body = await ReadSanitized(response);
            Assert.Equal("AI_PROVIDER_ERROR", body.GetProperty("code").GetString());
            Assert.Equal(message, body.GetProperty("message").GetString());
        }
    }

    [Fact]
    public async Task StoredConfigurationWithoutAModelCanStillBeQueried()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        var configPath = fixture.PathFor("private/ai.json");
        Directory.CreateDirectory(Path.GetDirectoryName(configPath)!);
        await File.WriteAllTextAsync(configPath, JsonSerializer.Serialize(new
        {
            baseUrl = new Uri(provider.Address, "/v1").AbsoluteUri, apiKey = Secret, timeoutSec = 25
        }), Token);
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using (var response = await client.PostAsync("/api/ai/models", null, Token))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(["default-model"], Models(await ReadSanitized(response)));
        }
        Assert.Equal("Bearer " + Secret, Assert.Single(provider.Requests).Authorization);
        using (var saved = JsonDocument.Parse(await File.ReadAllTextAsync(configPath, Token)))
            Assert.False(saved.RootElement.TryGetProperty("model", out _));

        // Test and chat still require a model; listing only relaxes its own resolution.
        using var probe = await client.PostAsync("/api/ai/test", null, Token);
        Assert.Equal(HttpStatusCode.BadRequest, probe.StatusCode);
        Assert.Equal("INVALID_AI_CONFIG", (await ReadSanitized(probe)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task SavedKeyIsReusedOnlyForTheSameEndpointAndCanBeClearedPerQuery()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var other = await StartModelsProviderAsync();
        var configPath = fixture.PathFor("private/ai.json");
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", configPath);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;

        using (var save = await client.PutAsJsonAsync("/api/ai/config",
                   new { baseUrl = address, model = "saved-model", apiKey = Secret, timeoutSec = 25 }, Token))
            Assert.Equal(HttpStatusCode.OK, save.StatusCode);
        var savedBytes = await File.ReadAllBytesAsync(configPath, Token);

        using (var same = await client.PostAsJsonAsync("/api/ai/models", new { baseUrl = address }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, same.StatusCode);
            Assert.Equal("Bearer " + Secret, Assert.Single(provider.Requests).Authorization);
        }
        using (var trailingSlash = await client.PostAsJsonAsync("/api/ai/models", new { baseUrl = address + "///" }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, trailingSlash.StatusCode);
            Assert.Equal("Bearer " + Secret, provider.Requests[1].Authorization);
        }

        var otherAddress = new Uri(other.Address, "/v1").AbsoluteUri;
        using (var changed = await client.PostAsJsonAsync("/api/ai/models", new { baseUrl = otherAddress }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
            Assert.Equal("", Assert.Single(other.Requests).Authorization);
        }
        Assert.Equal(2, provider.Requests.Length);

        using (var cleared = await client.PostAsJsonAsync("/api/ai/models",
                   new { baseUrl = address, clearApiKey = true, apiKey = Secret }, Token))
        {
            Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
            Assert.Equal("", provider.Requests[2].Authorization);
        }

        Assert.Equal(savedBytes, await File.ReadAllBytesAsync(configPath, Token));
        using var config = await client.GetAsync("/api/ai/config", Token);
        var view = await ReadSanitized(config);
        Assert.True(view.GetProperty("hasApiKey").GetBoolean());
        Assert.Equal("saved-model", view.GetProperty("model").GetString());
        Assert.Equal(25, view.GetProperty("timeoutSec").GetInt32());
    }

    [Fact]
    public async Task InvalidRequestsAreRejectedBeforeAnyProviderCall()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var address = new Uri(provider.Address, "/v1").AbsoluteUri;

        foreach (var (body, code) in new (object Body, string Code)[]
                 {
                     (new { baseUrl = "file:///etc/passwd" }, "INVALID_AI_CONFIG"),
                     (new { baseUrl = "https://host\t/path" }, "INVALID_AI_CONFIG"),
                     (new { baseUrl = address, timeoutSec = 9 }, "INVALID_AI_CONFIG"),
                     (new { baseUrl = address, timeoutSec = 181 }, "INVALID_AI_CONFIG")
                 })
        {
            using var response = await client.PostAsJsonAsync("/api/ai/models", body, Token);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.Equal(code, (await ReadSanitized(response)).GetProperty("code").GetString());
        }

        using (var malformed = await client.PostAsync("/api/ai/models",
                   new StringContent("{", Encoding.UTF8, "application/json"), Token))
        {
            Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
            Assert.Equal("INVALID_AI_REQUEST", (await ReadSanitized(malformed)).GetProperty("code").GetString());
        }
        using (var wrongContentType = await client.PostAsync("/api/ai/models",
                   new StringContent("{\"baseUrl\":\"http://ai.test/v1\"}", Encoding.UTF8, "text/plain"), Token))
        {
            Assert.Equal(HttpStatusCode.BadRequest, wrongContentType.StatusCode);
            Assert.Equal("INVALID_AI_REQUEST", (await ReadSanitized(wrongContentType)).GetProperty("code").GetString());
        }
        Assert.Empty(provider.Requests);
    }

    [Fact]
    public async Task ProviderRedirectsAreNotFollowed()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/redirect").AbsoluteUri, apiKey = Secret
        }, Token);

        Assert.Equal(HttpStatusCode.BadGateway, response.StatusCode);
        var body = await ReadSanitized(response);
        Assert.Equal("AI_PROVIDER_ERROR", body.GetProperty("code").GetString());
        Assert.Equal("AI provider returned HTTP 302.", body.GetProperty("message").GetString());
        Assert.Single(provider.Requests);
    }

    [Fact]
    public async Task ProviderCookiesAreNeverSentBack()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var address = new Uri(provider.Address, "/cookie").AbsoluteUri;

        foreach (var _ in Enumerable.Range(0, 2))
        {
            using var response = await client.PostAsJsonAsync("/api/ai/models", new
            {
                baseUrl = address, apiKey = Secret
            }, Token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        Assert.All(provider.Requests, request => Assert.Equal("", request.Cookie));
    }

    [Fact]
    public async Task UpstreamTimeoutReturnsGatewayTimeout()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/stall").AbsoluteUri, apiKey = Secret, timeoutSec = 10
        }, Token);

        Assert.Equal(HttpStatusCode.GatewayTimeout, response.StatusCode);
        Assert.Equal("AI_TIMEOUT", (await ReadSanitized(response)).GetProperty("code").GetString());
        await provider.Aborted.WaitAsync(TimeSpan.FromSeconds(10), Token);
    }

    [Fact]
    public async Task CancellationAbortsTheProviderRequest()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var cancellation = new CancellationTokenSource();

        var request = client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/stall").AbsoluteUri, apiKey = Secret
        }, cancellation.Token);
        await provider.Started.WaitAsync(TimeSpan.FromSeconds(10), Token);
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request);
        await provider.Aborted.WaitAsync(TimeSpan.FromSeconds(10), Token);
    }

    [Fact]
    public async Task ModelIdsThatEchoTheApiKeyAreNotReturned()
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        using var response = await client.PostAsJsonAsync("/api/ai/models", new
        {
            baseUrl = new Uri(provider.Address, "/leak").AbsoluteUri, apiKey = Secret
        }, Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["safe-model"], Models(await ReadSanitized(response)));
    }

    [Theory]
    [InlineData("dev")]
    [InlineData("production")]
    public async Task ModelsRouteUsesTheRoleMatrixAndDevOnlyMode(string mode)
    {
        using var fixture = new SampleProject();
        await using var provider = await StartModelsProviderAsync();
        await using var app = mode == "production" ? await Start(fixture, mode) :
            await Start(fixture, mode, "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        var body = new { baseUrl = new Uri(provider.Address, "/v1").AbsoluteUri, apiKey = Secret };
        var roles = new (string? User, string? Password, int Status)[]
        {
            (null, null, 401), ("viewer", "view123", 403), ("operator", "op123", 403),
            ("engineer", "eng123", 200), ("admin", "admin123", 200)
        };
        foreach (var (user, password, status) in roles)
        {
            if (mode == "production" && user is not (null or "admin")) continue;
            using var client = Client(app);
            if (user is not null) await Login(client, user, mode == "production" ? ProductionPassword : password!);
            var expected = mode == "production" ? 403 : status;
            using var response = await client.PostAsJsonAsync("/api/ai/models", body, Token);
            Assert.Equal(expected, (int)response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            if (expected == 200) Assert.Equal(["default-model"], Models(await ReadSanitized(response)));
        }
        Assert.Equal(mode == "production" ? 0 : 2, provider.Requests.Length);
    }

    private static string[] Models(JsonElement body) =>
        [.. body.GetProperty("models").EnumerateArray().Select(value => value.GetString()!)];

    private static async Task<JsonElement> ReadSanitized(HttpResponseMessage response)
    {
        var raw = await response.Content.ReadAsStringAsync(Token);
        Assert.DoesNotContain(Secret, raw);
        return JsonSerializer.Deserialize<JsonElement>(raw);
    }

    private sealed record CapturedRequest(string Method, string Path, string Authorization, string Cookie);

    private sealed class ModelsProvider(WebApplication app, ConcurrentQueue<CapturedRequest> requests,
        TaskCompletionSource started, TaskCompletionSource aborted) : IAsyncDisposable
    {
        public Uri Address => new(Assert.Single(app.Urls));
        public CapturedRequest[] Requests => [.. requests];
        public Task Started => started.Task;
        public Task Aborted => aborted.Task;

        public async ValueTask DisposeAsync()
        {
            try { await app.StopAsync(CancellationToken.None); }
            finally { await app.DisposeAsync(); }
        }
    }

    private static async Task<ModelsProvider> StartModelsProviderAsync()
    {
        var requests = new ConcurrentQueue<CapturedRequest>();
        var started = new TaskCompletionSource();
        var aborted = new TaskCompletionSource();
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        app.MapGet("/{scenario}/models", async (HttpContext context, string scenario) =>
        {
            requests.Enqueue(new(context.Request.Method, context.Request.Path.Value ?? "",
                context.Request.Headers.Authorization.ToString(), context.Request.Headers.Cookie.ToString()));
            switch (scenario)
            {
                case "stall":
                    started.TrySetResult();
                    try { await Task.Delay(Timeout.InfiniteTimeSpan, context.RequestAborted); }
                    finally { aborted.TrySetResult(); }
                    return Results.Empty;
                case "reject":
                    return Results.Text(Secret, statusCode: 401);
                case "bad":
                    return Results.Text(Secret);
                case "missing":
                    return Results.Json(new { objectType = "list" });
                case "empty":
                    return Results.Json(new { data = Array.Empty<object>() });
                case "ordered":
                    return Results.Json(new
                    {
                        data = new object[]
                        {
                            new { id = "  zeta/model  " }, new { id = "alpha" }, new { id = "" }, new { id = "alpha" },
                            new { id = "Zeta/Model" }, new { name = "no-id" }, new { id = 42 }
                        }
                    });
                case "redirect":
                    return Results.Redirect("/v1/models", permanent: false);
                case "cookie":
                    context.Response.Headers.SetCookie = "hmi_probe=1; Path=/";
                    return Results.Json(new { data = new[] { new { id = "cookie-model" } } });
                case "leak":
                    return Results.Json(new { data = new[] { new { id = Secret }, new { id = "safe-model" } } });
                default:
                    return Results.Json(new { data = new[] { new { id = "default-model" } } });
            }
        });
        try
        {
            await app.StartAsync(Token);
            return new(app, requests, started, aborted);
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }
}
