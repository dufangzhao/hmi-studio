using System.IO.Compression;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Server;

// A portable project is the indexed configuration and its images. Runtime state,
// site credentials, the widget bundle, logs, and editor backups stay on the server.
internal sealed class WorkspaceArchive
{
    public const int MaxZipBytes = 24 * 1024 * 1024;
    private const int MaxExpandedBytes = 64 * 1024 * 1024;
    private const int MaxFiles = 2048;
    private readonly Dictionary<string, byte[]> _files = new(StringComparer.OrdinalIgnoreCase);
    private int _size;

    public static bool Simulated(TagCatalog tags) =>
        tags.Devices.All(d => !d.Enabled || d.Protocol == "simulator");

    public static WorkspaceArchive Blank(string? initialScreenTitle = null)
    {
        var title = string.IsNullOrWhiteSpace(initialScreenTitle) ? "主画面" : initialScreenTitle.Trim();
        var project = new ProjectDefinition("1.0", "blank", "空白工程", "main", "engineering-light", "simulator",
            [new("main", title, "screens/main.json", "screen")]);
        var screen = new ScreenDefinition("1.0", "main", title, 1,
            new(1920, 1080, 10, "--hmi-bg-canvas"), [], []);
        var tags = new TagCatalog("1.0", [new("sim-1", "simulator", true, 500)], []);
        var package = new WorkspaceArchive();
        package.Add("project.json", JsonSerializer.SerializeToUtf8Bytes(project, HmiJson.Options));
        package.Add("tags.json", JsonSerializer.SerializeToUtf8Bytes(tags, HmiJson.Options));
        package.Add("screens/main.json", JsonSerializer.SerializeToUtf8Bytes(screen, HmiJson.Options));
        return package;
    }

    public static WorkspaceArchive Capture(ProjectSnapshot project)
    {
        var package = new WorkspaceArchive();
        package.Add("project.json", project.Project.Bytes);
        package.Add("tags.json", project.Tags.Bytes);
        foreach (var screen in project.Screens.Values)
            package.Add(screen.File.Replace('\\', '/'), screen.ContentBytes);

        var assets = ProjectPaths.Resolve(project.Directory, "assets") ?? throw InvalidPath();
        if (!Directory.Exists(assets)) return package;
        var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint,
            IgnoreInaccessible = false, MaxRecursionDepth = 32 };
        foreach (var path in Directory.EnumerateFiles(assets, "*", options))
        {
            var name = Path.GetRelativePath(project.Directory, path).Replace('\\', '/');
            if (!AssetEndpoints.IsSupportedImage(name)) continue;
            if (ProjectPaths.Resolve(project.Directory, name) is not { } safePath) throw InvalidPath();
            using var file = File.OpenRead(safePath);
            package.ReadFile(name, file, file.Length);
        }
        return package;
    }

    public static WorkspaceArchive Import(Stream input)
    {
        var package = new WorkspaceArchive();
        using var zip = new ZipArchive(input, ZipArchiveMode.Read);
        if (zip.Entries.Count > MaxFiles) throw InvalidSize();
        foreach (var entry in zip.Entries)
        {
            // Directory records carry no content and never control filesystem operations.
            if (entry.FullName.EndsWith('/') && entry.Length == 0) continue;
            using var stream = entry.Open();
            package.ReadFile(entry.FullName, stream, entry.Length);
        }
        return package;
    }

    private void ReadFile(string name, Stream stream, long length)
    {
        if (length <= 0 || length > MaxExpandedBytes - _size ||
            length > (name.StartsWith("assets/", StringComparison.Ordinal) ? 5 : 16) * 1024 * 1024) throw InvalidSize();
        var bytes = new byte[(int)length];
        stream.ReadExactly(bytes);
        if (stream.ReadByte() != -1) throw InvalidSize();
        Add(name, bytes);
    }

    private void Add(string name, byte[] bytes)
    {
        if (_files.Count >= MaxFiles || bytes.Length > MaxExpandedBytes - _size ||
            bytes.Length > 16 * 1024 * 1024) throw InvalidSize();
        if (name.Length > 360 || name.Contains('\\') || name.Contains(':') ||
            name.Split('/').Any(part => part is "" or "." or ".." || part.StartsWith('.') ||
                part.EndsWith(' ') || part.EndsWith('.') || part.Any(char.IsControl))) throw InvalidPath();
        if (name.StartsWith("assets/", StringComparison.Ordinal))
        {
            if (!AssetEndpoints.IsSupportedImage(name) ||
                !AssetEndpoints.ValidateAssetBytes(Path.GetExtension(name), bytes).Valid)
                throw new InvalidDataException("备份中包含不支持的图片或图片内容不安全。");
        }
        else if (name is not ("project.json" or "tags.json") && !ScreenFile(name)) throw InvalidPath();
        if (!_files.TryAdd(name, bytes)) throw new InvalidDataException("备份中存在重复的文件名。");
        _size += bytes.Length;
    }

    private static bool ScreenFile(string name) => name.StartsWith("screens/", StringComparison.Ordinal) &&
        name.EndsWith(".json", StringComparison.Ordinal) && !name.Contains('\\');

    public ProjectDefinition Materialize(string stage, string id, string? name, string manifests)
    {
        if (!_files.TryGetValue("project.json", out var bytes) || !_files.ContainsKey("tags.json"))
            throw new InvalidDataException("缺少工程文件或点表。");
        var source = ProjectLoader.Parse<ProjectDefinition>(bytes, "project.json").Data;
        var definition = source with { Id = id, Name = name ?? source.Name };
        if (definition.DataSourceMode != "simulator" || definition.Screens.Any(e => !ScreenFile(e.File)) ||
            !_files.Keys.Where(ScreenFile).ToHashSet(StringComparer.Ordinal).SetEquals(definition.Screens.Select(s => s.File)))
            throw new InvalidDataException("只能使用仿真工程，备份画面必须与工程目录一致。");

        Directory.CreateDirectory(stage);
        foreach (var (file, content) in _files)
        {
            var path = ProjectPaths.Resolve(stage, file) ?? throw InvalidPath();
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            output.Write(file == "project.json" ? JsonSerializer.SerializeToUtf8Bytes(definition, HmiJson.Options) : content);
        }
        var load = ProjectLoader.Load(stage, manifests);
        if (load.Snapshot is null || !load.Report.Valid) throw new ProjectFileException(load.Report.Diagnostics);
        if (!Simulated(load.Snapshot.Tags.Data)) throw new InvalidDataException("请先停用真实设备，再导入仿真工程。");
        return definition;
    }

    public byte[] Export()
    {
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, true))
        {
            foreach (var (name, content) in _files)
            {
                using var stream = zip.CreateEntry(name, CompressionLevel.Fastest).Open();
                stream.Write(content);
            }
        }
        if (buffer.Length > MaxZipBytes) throw InvalidSize();
        return buffer.ToArray();
    }

    private static InvalidDataException InvalidPath() => new("备份只允许包含工程、点表、画面和图片文件，且路径必须安全。");
    private static InvalidDataException InvalidSize() => new("工程备份超过限制，或包含无效文件。压缩包最多 24 MB，展开后最多 64 MB。");
}
