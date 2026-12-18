using System.Xml;
using System.Xml.Linq;

namespace Hmi.Runtime.Ads;

/// <summary>Read only the uploaded project, without evaluating MSBuild or PLC code.</summary>
public static class OfflineSourceParser
{
    public static OfflineSymbolSet Parse(IReadOnlyList<OfflineInputFile> files, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (files is not { Count: > 0 and <= 256 })
            throw new InvalidDataException("请提供 1 到 256 个离线工程文件。");

        var uploads = new Dictionary<string, OfflineInputFile>(StringComparer.OrdinalIgnoreCase);
        OfflineInputFile? project = null;
        long bytes = 0;
        foreach (var file in files)
        {
            if (file?.Content is not { Length: > 0 } || (bytes += file.Content.Length) > 16 * 1024 * 1024)
                throw new InvalidDataException("文件不能为空，合计不能超过 16 MiB。");
            ValidatePath(file.Path);
            if (!uploads.TryAdd(file.Path, file))
                throw new InvalidDataException("上传的相对路径重复。");

            switch (Extension(file.Path))
            {
                case ".TCDUT" or ".TCGVL" or ".TCPOU":
                case ".TPY" or ".XML" when files.Count == 1:
                    break;
                case ".PLCPROJ" when project is null:
                    project = file;
                    break;
                default:
                    throw new InvalidDataException("文件类型或组合无效。只允许一个工程清单，TPY 和 PLCopen XML 请单独上传。");
            }
        }

        var catalog = new OfflineCatalog(cancellationToken);
        switch (Extension(files[0].Path))
        {
            case ".TPY":
                return catalog.ReadTpy(catalog.ReadXml(files[0]));
            case ".XML":
                return catalog.ReadPlcOpen(catalog.ReadXml(files[0]));
        }

        catalog.Warn("源码只能列出静态声明，不能据此确认变量已发布或已删除。");
        string? projectName = null;
        IEnumerable<OfflineInputFile> sources = files;
        if (project is not null)
        {
            var root = catalog.ReadXml(project);
            var ns = root.Name.Namespace;
            if (root.Name.LocalName != "Project")
                throw new InvalidDataException("需要 PLC 工程清单 Project。");
            projectName = root.Elements(ns + "PropertyGroup").Elements(ns + "Name").FirstOrDefault()?.Value.Trim();
            sources = SelectSources(root, project.Path, uploads, catalog);
        }
        else
            catalog.Warn("没有工程清单，无法排除未参与编译的源码。");

        foreach (var source in sources)
            catalog.ReadSource(catalog.ReadXml(source), Extension(source.Path));
        return catalog.Build("source", projectName);
    }

    private static string Extension(string path) => Path.GetExtension(path).ToUpperInvariant();

    private static void ValidatePath(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Length > 1024 ||
            path.IndexOfAny(['\\', ':', '*', '?', '"', '<', '>', '|', '%', '$', ';']) >= 0 ||
            path.Any(char.IsControl) ||
            path.Split('/').Any(p => p.Length is 0 or > 255 || p.EndsWith('.') || p.Trim() != p))
            throw new InvalidDataException("请使用有效的工程内相对路径，不能包含盘符、空目录或上级目录。");
    }

    private static List<OfflineInputFile> SelectSources(XElement root, string path,
        Dictionary<string, OfflineInputFile> uploads, OfflineCatalog catalog)
    {
        var directory = path[..(path.LastIndexOf('/') + 1)];
        var ns = root.Name.Namespace;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var selected = new List<OfflineInputFile>();
        foreach (var item in root.Elements(ns + "ItemGroup").Elements(ns + "Compile"))
        {
            var include = ((string?)item.Attribute("Include") ?? "").Replace('\\', '/');
            if (include.StartsWith("./", StringComparison.Ordinal)) include = include[2..];
            ValidatePath(include);
            var key = directory + include;
            if (!seen.Add(key))
                throw new InvalidDataException("工程清单重复引用同一文件。");
            if (Extension(include) == ".TCTTO")
            {
                catalog.Warn("未读取任务调度文件，只解析变量声明。");
                continue;
            }
            if (Extension(include) is not (".TCDUT" or ".TCGVL" or ".TCPOU"))
                throw new InvalidDataException("工程清单包含不支持的源码文件类型。");

            var excluded = item.Elements(ns + "ExcludeFromBuild").ToArray();
            if (excluded.Length > 1 || excluded.Any(x => !bool.TryParse(x.Value, out _)) ||
                item.Attribute("Condition") != null || item.Parent?.Attribute("Condition") != null ||
                excluded.Any(x => x.Attribute("Condition") != null))
                throw new InvalidDataException("无法静态确定清单中的编译条件。");
            if (excluded.Length == 1 && bool.Parse(excluded[0].Value)) continue;
            if (!uploads.TryGetValue(key, out var source))
                throw new InvalidDataException("工程清单引用了未上传的源码，请保留相对目录并补齐文件。");
            selected.Add(source);
        }
        if (selected.Count == 0) throw new InvalidDataException("工程清单中没有可读取的源码。");
        if (uploads.Keys.Any(p => p != path && !seen.Contains(p)))
            catalog.Warn("已忽略工程清单没有列出的源码。");
        return selected;
    }
}

internal sealed partial class OfflineCatalog(CancellationToken cancellation)
{
    private int xmlNodes;

    internal XElement ReadXml(OfflineInputFile file)
    {
        var settings = new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            MaxCharactersInDocument = 16 * 1024 * 1024,
            IgnoreComments = true,
            IgnoreProcessingInstructions = true
        };
        using var input = new MemoryStream(file.Content, writable: false);
        try
        {
            using (var guard = XmlReader.Create(input, settings))
            {
                while (guard.Read())
                {
                    cancellation.ThrowIfCancellationRequested();
                    xmlNodes += 1 + guard.AttributeCount;
                    if (guard.Depth > 64 || xmlNodes > 500_000)
                        throw new InvalidDataException("离线 XML 的嵌套层数或节点总数超限。");
                }
            }
            input.Position = 0;
            using var reader = XmlReader.Create(input, settings);
            return XElement.Load(reader, LoadOptions.PreserveWhitespace);
        }
        catch (XmlException e)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new InvalidDataException($"无法读取第 {e.LineNumber} 行的 XML，请检查编码、格式及禁用的 DTD 声明。");
        }
    }
}
