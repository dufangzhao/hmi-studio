using System.Text.Json;
using System.Text.Json.Serialization;
using Hmi.Core;

namespace Hmi.Ai;

public sealed record AiConfigUpdate(string? BaseUrl = null, string? ApiKey = null, string? Model = null,
    double? Temperature = null, int? MaxToolSteps = null, int? TimeoutSec = null, bool ClearApiKey = false)
{
    public override string ToString() => nameof(AiConfigUpdate);
}

public sealed record AiConfigView(bool Configured,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? BaseUrl,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Model,
    double Temperature, int MaxToolSteps, int TimeoutSec, bool HasApiKey,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ApiKeyMasked);

public sealed class AiConfigurationException(string message) : Exception(message);

public sealed class AiModelsConfig
{
    public string BaseUrl { get; }
    public int TimeoutSec { get; }
    internal string? ApiKey { get; }

    internal AiModelsConfig(string baseUrl, string? apiKey, int timeoutSec)
    {
        BaseUrl = baseUrl;
        ApiKey = apiKey;
        TimeoutSec = timeoutSec;
    }
}

public sealed class AiConfig
{
    public const double DefaultTemperature = 0.2;
    public const int DefaultMaxToolSteps = 8;
    public const int DefaultTimeoutSec = 60;

    public string BaseUrl { get; }
    public string Model { get; }
    public double Temperature { get; }
    public int MaxToolSteps { get; }
    public int TimeoutSec { get; }
    internal string? ApiKey { get; }

    internal AiConfig(string baseUrl, string? apiKey, string model, double temperature, int maxToolSteps, int timeoutSec)
    {
        BaseUrl = baseUrl;
        ApiKey = apiKey;
        Model = model;
        Temperature = temperature;
        MaxToolSteps = maxToolSteps;
        TimeoutSec = timeoutSec;
    }

    internal bool ContainsKey(string text) => ApiKey is { } key && text.Contains(key, StringComparison.Ordinal);
    internal string Redact(string text) => ApiKey is { } key ? text.Replace(key, "****", StringComparison.Ordinal) : text;

    // A per-request model selection overrides every completion step of that request only.
    internal AiConfig WithModel(string model) =>
        new(BaseUrl, ApiKey, model, Temperature, MaxToolSteps, TimeoutSec);
}

public sealed class AiConfigStore : IDisposable
{
    private readonly string _path;
    private readonly SemaphoreSlim _saveLock = new(1, 1);

    public AiConfigStore(string projectDirectory, string? configPath = null) =>
        _path = configPath is null ? DefaultConfigPath(projectDirectory) : Path.GetFullPath(configPath);

    private static string DefaultConfigPath(string projectDirectory)
    {
        var project = new DirectoryInfo(projectDirectory);
        DirectoryInfo? projectsRoot = null;
        for (var ancestor = project.Parent; ancestor is not null; ancestor = ancestor.Parent)
        {
            if (ancestor.Name.Equals("projects", StringComparison.OrdinalIgnoreCase))
                projectsRoot = ancestor;
        }
        if (projectsRoot?.Parent is { } workspace)
            return Path.Combine(workspace.FullName, ".hmi-runtime", "ai-config.json");
        if (project.Parent is { } parent && !project.Name.Equals(".hmi-runtime", StringComparison.OrdinalIgnoreCase))
            return Path.Combine(parent.FullName, ".hmi-runtime", project.Name + "-ai-config.json");
        throw new ArgumentException("Set HMI_AI_CONFIG_PATH to a file outside the project directory.", nameof(projectDirectory));
    }

    public async Task<AiConfigView> GetMaskedView(CancellationToken cancellationToken = default) =>
        Mask(await ReadAsync(cancellationToken));

    public async Task<AiConfigView> SaveAsync(AiConfigUpdate update, CancellationToken cancellationToken = default)
    {
        await _saveLock.WaitAsync(cancellationToken);
        try
        {
            var config = await ResolveAsync(update, cancellationToken);
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            var temporary = _path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            var options = new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.Write,
                Options = FileOptions.Asynchronous
            };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            try
            {
                await using (var stream = new FileStream(temporary, options))
                {
                    await JsonSerializer.SerializeAsync(stream, new
                    {
                        config.BaseUrl, config.ApiKey, config.Model, config.Temperature, config.MaxToolSteps, config.TimeoutSec
                    }, HmiJson.Options, cancellationToken);
                    await stream.FlushAsync(cancellationToken);
                    stream.Flush(flushToDisk: true);
                }
                cancellationToken.ThrowIfCancellationRequested();
                File.Move(temporary, _path, overwrite: true);
            }
            finally
            {
                File.Delete(temporary);
            }
            return Mask(config);
        }
        finally { _saveLock.Release(); }
    }

    // Resolve a connection test's overrides without persisting them.
    public async Task<AiConfig> ResolveAsync(AiConfigUpdate? update, CancellationToken cancellationToken = default)
    {
        var current = await ReadAsync(cancellationToken);
        if (update is not null) return Merge(update, current);
        return current ?? throw new AiConfigurationException("Configure an AI provider first.");
    }

    // Resolve a model-list query without requiring or persisting a model.
    public async Task<AiModelsConfig> ResolveModelsAsync(AiConfigUpdate? update,
        CancellationToken cancellationToken = default)
    {
        var saved = await ReadUpdateAsync(cancellationToken);
        if (update is null && saved is null) throw new AiConfigurationException("Configure an AI provider first.");
        var effective = update ?? saved!;
        var baseUrl = effective.BaseUrl ?? saved?.BaseUrl;
        var endpoint = ResolveEndpoint(baseUrl);
        var apiKey = ResolveApiKey(effective, saved?.ApiKey, saved?.BaseUrl, endpoint);
        var timeoutSec = effective.TimeoutSec ?? saved?.TimeoutSec ?? AiConfig.DefaultTimeoutSec;
        if (timeoutSec is < 10 or > 180) throw new AiConfigurationException("timeoutSec must be between 10 and 180.");
        return new(baseUrl!.TrimEnd('/'), apiKey, timeoutSec);
    }

    private async Task<AiConfig?> ReadAsync(CancellationToken cancellationToken) =>
        await ReadUpdateAsync(cancellationToken) is { } saved ? Merge(saved, null) : null;

    private async Task<AiConfigUpdate?> ReadUpdateAsync(CancellationToken cancellationToken)
    {
        try
        {
            await using var stream = new FileStream(_path, FileMode.Open, FileAccess.Read,
                FileShare.Read | FileShare.Delete, bufferSize: 4096, FileOptions.Asynchronous);
            var saved = await JsonSerializer.DeserializeAsync<AiConfigUpdate>(stream, HmiJson.Options, cancellationToken);
            return saved ?? throw new AiConfigurationException("Invalid stored AI configuration.");
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
        catch (JsonException) { throw new AiConfigurationException("Invalid stored AI configuration."); }
    }

    private static AiConfig Merge(AiConfigUpdate update, AiConfig? current)
    {
        var baseUrl = update.BaseUrl ?? current?.BaseUrl;
        var endpoint = ResolveEndpoint(baseUrl);
        var model = (update.Model ?? current?.Model)?.Trim();
        var temperature = update.Temperature ?? current?.Temperature ?? AiConfig.DefaultTemperature;
        var maxToolSteps = update.MaxToolSteps ?? current?.MaxToolSteps ?? AiConfig.DefaultMaxToolSteps;
        var timeoutSec = update.TimeoutSec ?? current?.TimeoutSec ?? AiConfig.DefaultTimeoutSec;

        if (string.IsNullOrEmpty(model)) throw new AiConfigurationException("model is required.");
        var apiKey = ResolveApiKey(update, current?.ApiKey, current?.BaseUrl, endpoint);
        if (!double.IsFinite(temperature) || temperature is < 0 or > 2)
            throw new AiConfigurationException("temperature must be between 0 and 2.");
        if (maxToolSteps is < 1 or > 12) throw new AiConfigurationException("maxToolSteps must be between 1 and 12.");
        if (timeoutSec is < 10 or > 180) throw new AiConfigurationException("timeoutSec must be between 10 and 180.");
        return new(baseUrl!.TrimEnd('/'), apiKey, model, temperature, maxToolSteps, timeoutSec);
    }

    private static Uri ResolveEndpoint(string? baseUrl)
    {
        if (baseUrl is null || baseUrl.Any(ch => char.IsWhiteSpace(ch) || char.IsControl(ch) || ch == '\\') ||
            !Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) || !uri.IsWellFormedOriginalString() ||
            uri.Scheme is not ("http" or "https") || string.IsNullOrEmpty(uri.Host) ||
            !string.IsNullOrEmpty(uri.UserInfo) || baseUrl.Contains('?') || baseUrl.Contains('#'))
            throw new AiConfigurationException("baseUrl must be an absolute HTTP(S) URL with a host and no credentials, query, or fragment.");
        return uri;
    }

    private static string? ResolveApiKey(AiConfigUpdate update, string? savedKey, string? savedBaseUrl, Uri endpoint)
    {
        var apiKey = update.ClearApiKey ? null : update.ApiKey?.Trim();
        if (!update.ClearApiKey && string.IsNullOrEmpty(apiKey))
            apiKey = savedKey is { Length: > 0 } oldKey && savedBaseUrl is not null &&
                     SameEndpoint(endpoint, new Uri(savedBaseUrl)) ? oldKey : null;
        if (apiKey?.Any(char.IsControl) == true) throw new AiConfigurationException("apiKey contains invalid characters.");
        return apiKey;
    }

    private static bool SameEndpoint(Uri target, Uri saved) =>
        target.Scheme.Equals(saved.Scheme, StringComparison.OrdinalIgnoreCase) &&
        target.IdnHost.Equals(saved.IdnHost, StringComparison.OrdinalIgnoreCase) && target.Port == saved.Port &&
        target.AbsolutePath.TrimEnd('/').Equals(saved.AbsolutePath.TrimEnd('/'), StringComparison.Ordinal);

    private static AiConfigView Mask(AiConfig? config) => config is null
        ? new(false, null, null, AiConfig.DefaultTemperature, AiConfig.DefaultMaxToolSteps, AiConfig.DefaultTimeoutSec,
            false, null)
        : new(true, config.Redact(config.BaseUrl), config.Redact(config.Model), config.Temperature, config.MaxToolSteps,
            config.TimeoutSec, config.ApiKey is not null, config.ApiKey is null ? null : "****");

    public void Dispose() => _saveLock.Dispose();
}
