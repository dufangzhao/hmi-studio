namespace Hmi.Launcher.Core;

public sealed record BuiltServerLaunch(
    IReadOnlyList<string> Arguments,
    string WorkingDirectory,
    string EffectiveUrls,
    string BrowserUrl,
    string ResolvedProjectDir,
    string? ResolvedWebRoot,
    string? ResolvedManifestsPath);

public static class ServerCommandBuilder
{
    public static BuiltServerLaunch Build(LauncherProfile profile, LauncherRuntimePaths paths, bool includeServePrefix = true)
    {
        var projectDir = paths.ResolveProjectDirectory(profile.ProjectDir);
        var webRoot = paths.ResolveWebRoot(profile.WebRootPath);
        var manifests = paths.ResolveManifestsPath(profile.ManifestsPath);
        var effectiveUrls = profile.EffectiveUrls;
        var modeText = profile.Mode == ServerMode.Production ? "production" : "dev";

        var args = new List<string>(16);
        if (includeServePrefix)
            args.Add("--serve");

        args.Add($"--urls={effectiveUrls}");
        args.Add($"--HMI_PROJECT_DIR={projectDir}");

        if (!string.IsNullOrWhiteSpace(webRoot))
            args.Add($"--webroot={webRoot}");

        if (!string.IsNullOrWhiteSpace(manifests))
            args.Add($"--HMI_MANIFESTS_PATH={manifests}");

        args.Add($"--HMI_MODE={modeText}");
        args.Add($"--HMI_REQUIRE_AUTH_FOR_READ={(profile.Mode == ServerMode.Production && profile.RequireAuthForRead ? "true" : "false")}");

        // Explicitly pass every security flag so ambient host environment variables cannot leak permissions.
        args.Add($"--HMI_ALLOW_LIVE_CONTROL={(profile.AllowLiveControl ? "true" : "false")}");
        args.Add($"--HMI_S7_TARGETS={JoinTargets(profile.S7Targets)}");
        args.Add($"--HMI_MODBUS_TCP_TARGETS={JoinTargets(profile.ModbusTargets)}");
        args.Add($"--HMI_ADS_TARGETS={JoinTargets(profile.AdsTargets)}");

        if (!string.IsNullOrWhiteSpace(profile.DbPath))
            args.Add($"--HMI_DB_PATH={paths.ResolveOptionalPath(profile.DbPath)}");

        if (!string.IsNullOrWhiteSpace(profile.AiConfigPath))
            args.Add($"--HMI_AI_CONFIG_PATH={paths.ResolveOptionalPath(profile.AiConfigPath)}");

        // Avoid Windows EventLog write errors under non-elevated user accounts.
        args.Add("--Logging:EventLog:LogLevel:Default=None");

        return new BuiltServerLaunch(
            Arguments: args,
            WorkingDirectory: paths.BaseDirectory,
            EffectiveUrls: effectiveUrls,
            BrowserUrl: LauncherProfile.ComputeBrowserUrl(effectiveUrls, profile.Port),
            ResolvedProjectDir: projectDir,
            ResolvedWebRoot: webRoot,
            ResolvedManifestsPath: manifests);
    }

    private static string JoinTargets(IEnumerable<string> targets) =>
        string.Join(',', targets
            .Select(t => t.Trim())
            .Where(t => !string.IsNullOrEmpty(t))
            .Distinct(StringComparer.OrdinalIgnoreCase));
}
