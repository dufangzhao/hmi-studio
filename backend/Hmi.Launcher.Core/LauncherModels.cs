using System.Text.Json.Serialization;

namespace Hmi.Launcher.Core;

public enum ServerMode
{
    Dev,
    Production,
}

public enum BindScope
{
    Localhost,
    Lan,
    Custom,
}

public enum CloseWindowAction
{
    Ask,
    MinimizeToTray,
    StopAndExit,
}

public sealed record LauncherProfile
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N")[..12];
    public string Name { get; init; } = "本地开发";
    public string ProjectDir { get; init; } = Path.Combine("projects", "blank");
    public BindScope BindScope { get; init; } = BindScope.Localhost;
    public int Port { get; init; } = 5179;
    public string CustomUrls { get; init; } = "http://127.0.0.1:5179";
    public ServerMode Mode { get; init; } = ServerMode.Dev;
    public bool RequireAuthForRead { get; init; }
    public bool AllowLiveControl { get; init; }
    public List<string> S7Targets { get; init; } = [];
    public List<string> ModbusTargets { get; init; } = [];
    public List<string> AdsTargets { get; init; } = [];
    public bool AutoOpenBrowser { get; init; } = true;
    public string ManifestsPath { get; init; } = "";
    public string DbPath { get; init; } = "";
    public string AiConfigPath { get; init; } = "";
    public string WebRootPath { get; init; } = "";

    [JsonIgnore]
    public string EffectiveUrls => BindScope switch
    {
        BindScope.Localhost => $"http://127.0.0.1:{Port}",
        BindScope.Lan => $"http://0.0.0.0:{Port}",
        BindScope.Custom => string.IsNullOrWhiteSpace(CustomUrls)
            ? $"http://127.0.0.1:{Port}"
            : CustomUrls.Trim(),
        _ => $"http://127.0.0.1:{Port}",
    };

    [JsonIgnore]
    public string BrowserUrl => ComputeBrowserUrl(EffectiveUrls, Port);

    public static string ComputeBrowserUrl(string urls, int fallbackPort)
    {
        var first = (urls ?? "")
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .FirstOrDefault();
        if (string.IsNullOrWhiteSpace(first))
            return $"http://127.0.0.1:{fallbackPort}/";

        var normalized = first
            .Replace("://0.0.0.0", "://127.0.0.1", StringComparison.OrdinalIgnoreCase)
            .Replace("://*", "://127.0.0.1", StringComparison.OrdinalIgnoreCase)
            .Replace("://+", "://127.0.0.1", StringComparison.OrdinalIgnoreCase)
            .Replace("://[::]", "://127.0.0.1", StringComparison.OrdinalIgnoreCase);

        if (!Uri.TryCreate(normalized, UriKind.Absolute, out var uri))
            return $"http://127.0.0.1:{fallbackPort}/";

        var builder = new UriBuilder(uri);
        if (string.IsNullOrEmpty(builder.Path))
            builder.Path = "/";
        return builder.Uri.ToString();
    }

    public static LauncherProfile CreateDefault(string? projectDir = null) => new()
    {
        Id = "default-dev",
        Name = "本地开发",
        ProjectDir = string.IsNullOrWhiteSpace(projectDir) ? Path.Combine("projects", "blank") : projectDir,
        BindScope = BindScope.Localhost,
        Port = 5179,
        CustomUrls = "http://127.0.0.1:5179",
        Mode = ServerMode.Dev,
        RequireAuthForRead = false,
        AllowLiveControl = false,
        AutoOpenBrowser = true,
    };

    public LauncherProfile DeepClone() => this with
    {
        S7Targets = [.. S7Targets],
        ModbusTargets = [.. ModbusTargets],
        AdsTargets = [.. AdsTargets],
    };

    public bool ConfigEquals(LauncherProfile? other)
    {
        if (other is null) return false;
        return string.Equals(ProjectDir.Trim(), other.ProjectDir.Trim(), StringComparison.OrdinalIgnoreCase)
            && BindScope == other.BindScope
            && Port == other.Port
            && string.Equals(CustomUrls.Trim(), other.CustomUrls.Trim(), StringComparison.OrdinalIgnoreCase)
            && Mode == other.Mode
            && RequireAuthForRead == other.RequireAuthForRead
            && AllowLiveControl == other.AllowLiveControl
            && SequenceEqualsOrdinal(S7Targets, other.S7Targets)
            && SequenceEqualsOrdinal(ModbusTargets, other.ModbusTargets)
            && SequenceEqualsOrdinal(AdsTargets, other.AdsTargets)
            && string.Equals(ManifestsPath.Trim(), other.ManifestsPath.Trim(), StringComparison.OrdinalIgnoreCase)
            && string.Equals(DbPath.Trim(), other.DbPath.Trim(), StringComparison.OrdinalIgnoreCase)
            && string.Equals(AiConfigPath.Trim(), other.AiConfigPath.Trim(), StringComparison.OrdinalIgnoreCase)
            && string.Equals(WebRootPath.Trim(), other.WebRootPath.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    private static bool SequenceEqualsOrdinal(IReadOnlyList<string> left, IReadOnlyList<string> right)
    {
        if (left.Count != right.Count) return false;
        for (var i = 0; i < left.Count; i++)
        {
            if (!string.Equals(left[i].Trim(), right[i].Trim(), StringComparison.OrdinalIgnoreCase))
                return false;
        }
        return true;
    }
}

public sealed record LauncherSettings
{
    public int SchemaVersion { get; init; } = 1;
    public string ActiveProfileId { get; init; } = "default-dev";
    public CloseWindowAction CloseAction { get; init; } = CloseWindowAction.Ask;
    public List<LauncherProfile> Profiles { get; init; } = [LauncherProfile.CreateDefault()];
}
