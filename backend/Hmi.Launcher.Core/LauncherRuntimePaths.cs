namespace Hmi.Launcher.Core;

public sealed class LauncherRuntimePaths
{
    public string BaseDirectory { get; }
    public string DataDirectory { get; }
    public string ProfilesFilePath { get; }
    public string LogsDirectory { get; }
    public bool IsPortable { get; }

    public LauncherRuntimePaths(string? baseDirectory = null, string? dataDirectory = null)
    {
        BaseDirectory = Path.GetFullPath(ResolveWorkspaceOrAppRoot(baseDirectory ?? AppContext.BaseDirectory));
        if (!string.IsNullOrWhiteSpace(dataDirectory))
        {
            DataDirectory = Path.GetFullPath(dataDirectory);
            IsPortable = false;
        }
        else
        {
            var portableDir = Path.Combine(BaseDirectory, ".launcher");
            if (Directory.Exists(portableDir))
            {
                DataDirectory = portableDir;
                IsPortable = true;
            }
            else
            {
                var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                var preferred = string.IsNullOrWhiteSpace(localAppData)
                    ? portableDir
                    : Path.Combine(localAppData, "HmiPlatform");

                if (CanWriteDirectory(preferred))
                {
                    DataDirectory = preferred;
                    IsPortable = string.Equals(preferred, portableDir, StringComparison.OrdinalIgnoreCase);
                }
                else
                {
                    DataDirectory = portableDir;
                    IsPortable = true;
                }
            }
        }

        ProfilesFilePath = Path.Combine(DataDirectory, "launcher-profiles.json");
        LogsDirectory = Path.Combine(DataDirectory, "logs");
    }

    public string ResolveProjectDirectory(string configuredPath)
    {
        var trimmed = (configuredPath ?? "").Trim();
        if (string.IsNullOrEmpty(trimmed))
            return Path.Combine(BaseDirectory, "projects", "blank");
        if (Path.IsPathRooted(trimmed))
            return Path.GetFullPath(trimmed);
        return Path.GetFullPath(Path.Combine(BaseDirectory, trimmed));
    }

    public string? ResolveWebRoot(string? overridePath = null)
    {
        if (!string.IsNullOrWhiteSpace(overridePath))
            return ResolveOptionalPath(overridePath);

        string[] candidates =
        [
            Path.Combine(BaseDirectory, "wwwroot"),
            Path.Combine(BaseDirectory, "frontend", "dist"),
            Path.Combine(BaseDirectory, "backend", "Hmi.Server", "wwwroot"),
        ];

        foreach (var candidate in candidates)
        {
            if (File.Exists(Path.Combine(candidate, "index.html")))
                return Path.GetFullPath(candidate);
        }

        return null;
    }

    public string? ResolveManifestsPath(string? overridePath = null)
    {
        if (!string.IsNullOrWhiteSpace(overridePath))
            return ResolveOptionalPath(overridePath);

        var candidate = Path.Combine(BaseDirectory, "schemas", "widget-manifests.bundle.json");
        return File.Exists(candidate) ? Path.GetFullPath(candidate) : null;
    }

    public string ResolveOptionalPath(string path)
    {
        var trimmed = path.Trim();
        return Path.IsPathRooted(trimmed)
            ? Path.GetFullPath(trimmed)
            : Path.GetFullPath(Path.Combine(BaseDirectory, trimmed));
    }

    public IReadOnlyList<DiscoveredProject> DiscoverBundledProjects()
    {
        var projectsRoot = Path.Combine(BaseDirectory, "projects");
        if (!Directory.Exists(projectsRoot)) return [];

        var results = new List<DiscoveredProject>();
        foreach (var dir in Directory.GetDirectories(projectsRoot).OrderBy(d => d, StringComparer.OrdinalIgnoreCase))
        {
            var projectJson = Path.Combine(dir, "project.json");
            if (!File.Exists(projectJson)) continue;
            var relative = Path.GetRelativePath(BaseDirectory, dir);
            var summary = ProjectInspector.Inspect(dir);
            results.Add(new DiscoveredProject(relative, dir, summary.Name ?? Path.GetFileName(dir), summary.ScreenCount));
        }

        return results;
    }

    private static string ResolveWorkspaceOrAppRoot(string start)
    {
        var full = Path.GetFullPath(start);
        // Packaged layout: schemas + wwwroot sit directly next to the executable
        if (File.Exists(Path.Combine(full, "schemas", "widget-manifests.bundle.json")) ||
            Directory.Exists(Path.Combine(full, "wwwroot")))
        {
            return full;
        }

        // Source-tree dev layout: walk upward from bin/Debug|Release/net10.0-windows to repo root
        for (var dir = new DirectoryInfo(full); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "schemas", "widget-manifests.bundle.json")) &&
                Directory.Exists(Path.Combine(dir.FullName, "projects")))
            {
                return dir.FullName;
            }
        }

        return full;
    }

    private static bool CanWriteDirectory(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
            var probe = Path.Combine(path, $".write-probe-{Guid.NewGuid():N}.tmp");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}

public sealed record DiscoveredProject(string RelativePath, string FullPath, string DisplayName, int ScreenCount);
