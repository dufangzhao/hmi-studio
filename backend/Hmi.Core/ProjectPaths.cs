namespace Hmi.Core;

public static class ProjectPaths
{
    public static StringComparer Comparer { get; } =
        OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public static string? Resolve(string root, string? relative)
    {
        if (string.IsNullOrEmpty(relative)) return null;
        // Validate both separator styles so the same project is portable across hosts.
        var parts = relative.Split('/', '\\');
        if (parts.Any(part => part is "" or "." or ".." || part.EndsWith('.') || part.EndsWith(' ') ||
                              part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || part.Contains(':')))
            return null;

        try
        {
            root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
            var prefix = Path.EndsInDirectorySeparator(root) ? root : root + Path.DirectorySeparatorChar;
            var fullPath = Path.GetFullPath(Path.Combine(root, Path.Combine(parts)));
            if (fullPath.Length <= prefix.Length || !Comparer.Equals(fullPath[..prefix.Length], prefix))
                return null;

            var current = root;
            foreach (var part in parts.Prepend(""))
            {
                if (part.Length > 0) current = Path.Combine(current, part);
                // Reject reparse points along the entire relative path, including dangling links.
                try
                {
                    if (File.GetAttributes(current).HasFlag(FileAttributes.ReparsePoint)) return null;
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }

            return fullPath;
        }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException
                                      or NotSupportedException)
        {
            return null;
        }
    }

    public static string? Asset(string projectDirectory, string? relative) =>
        Resolve(projectDirectory, "assets/" + relative);

    public static string DefaultManifestsPath(string projectDirectory)
    {
        string? fallback = null;
        foreach (var start in new[] { Environment.CurrentDirectory, projectDirectory })
        {
            for (var folder = new DirectoryInfo(start); folder is not null; folder = folder.Parent)
            {
                var schemas = Path.Combine(folder.FullName, "schemas");
                var candidate = Path.Combine(schemas, "widget-manifests.bundle.json");
                if (File.Exists(candidate)) return candidate;
                if (File.Exists(Path.Combine(schemas, "widget-manifest.schema.json"))) fallback ??= candidate;
            }
        }
        return fallback ?? Path.GetFullPath("schemas/widget-manifests.bundle.json");
    }
}
