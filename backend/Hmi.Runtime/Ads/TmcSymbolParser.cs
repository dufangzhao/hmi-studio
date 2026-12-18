using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hmi.Core;

namespace Hmi.Runtime.Ads;

/// <summary>Reads declarations from an uploaded TwinCAT module. Never resolves a filename or an XML resource.</summary>
public static class TmcSymbolParser
{
    public const int MaxFileBytes = 16 * 1024 * 1024;

    public static OfflineSymbolSet Parse(OfflineInputFile file, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (file.Content.Length > MaxFileBytes)
            throw new InvalidDataException("TMC 文件不能超过 16 MiB。");

        var root = ReadXml(file.Content, ct);
        if (root.Name.LocalName != "TcModuleClass")
            throw new InvalidDataException("需要包含 TcModuleClass 的 TwinCAT 编译文件。");
        var ns = root.Name.Namespace;
        var types = new Dictionary<string, XElement>(StringComparer.OrdinalIgnoreCase);
        foreach (var type in root.Elements(ns + "DataTypes").Elements(ns + "DataType"))
        {
            ct.ThrowIfCancellationRequested();
            if (!types.TryAdd(RequiredText(type, "Name"), type))
                throw new InvalidDataException("TMC 文件存在同名类型，无法确定变量类型。");
        }

        var modules = root.Elements(ns + "Modules").Elements(ns + "Module").ToArray();
        var areas = modules.Elements(ns + "DataAreas").Elements(ns + "DataArea");
        var declarations = new Declarations(ns, types, ct);
        var roots = new List<AdsRawSymbol>();
        var groups = new Dictionary<string, List<AdsRawSymbol>>(StringComparer.OrdinalIgnoreCase);
        var count = 0;
        foreach (var area in areas)
        {
            foreach (var symbol in area.Elements(ns + "Symbol").Concat(area.Elements(ns + "Symbols").Elements(ns + "Symbol")))
            {
                ct.ThrowIfCancellationRequested();
                var path = RequiredText(symbol, "Name");
                var level = roots;
                var start = path.StartsWith('.') ? 1 : 0;
                var depth = 0;
                for (var dot = path.IndexOf('.', start); dot >= 0; dot = path.IndexOf('.', start))
                {
                    if (++depth > AdsSymbolTreeBuilder.MaxRecursionDepth)
                        throw new InvalidDataException("TMC 变量分组嵌套过深。");
                    if (dot == start)
                        throw new InvalidDataException("变量路径中有空分组。");
                    var prefix = path[..dot];
                    if (!groups.TryGetValue(prefix, out var children))
                    {
                        if (groups.Count >= AdsSymbolTreeBuilder.HardMaxNodes)
                            throw new InvalidDataException("TMC 变量分组过多。");
                        children = [];
                        groups.Add(prefix, children);
                        level.Add(new(prefix, path[start..dot], "", Children: children, IsContainer: true));
                    }
                    level = children;
                    start = dot + 1;
                }
                if (start == path.Length)
                    throw new InvalidDataException("变量路径缺少名称。");
                level.Add(declarations.Instance(symbol, "BaseType", path, path[start..]));
                count++;
            }
        }

        // Unexpected layouts must not turn a partial export into evidence of deletion.
        if (count == 0 || count != root.Descendants().Count(x => x.Name.LocalName == "Symbol"))
            throw new InvalidDataException("未找到完整的 TMC 数据区变量，请检查 Modules 和 DataAreas。");
        var project = modules.Length == 1 ? Field(modules[0], "Name")?.Value.Trim() : null;
        if (project?.Length > AdsSymbolTreeBuilder.MaxSymbolText)
            throw new InvalidDataException("TMC 工程名称过长。");
        var warnings = declarations.Warnings;
        return new("tmc", string.IsNullOrEmpty(project) ? null : project, roots, warnings.Count == 0, warnings);
    }

    private static XElement ReadXml(byte[] bytes, CancellationToken ct)
    {
        var settings = new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            MaxCharactersInDocument = MaxFileBytes,
            IgnoreComments = true,
            IgnoreProcessingInstructions = true
        };
        try
        {
            using var input = new MemoryStream(bytes, writable: false);
            using (var guard = XmlReader.Create(input, settings))
            {
                var nodes = 0;
                while (guard.Read())
                {
                    ct.ThrowIfCancellationRequested();
                    nodes += 1 + guard.AttributeCount;
                    if (guard.Depth > 64 || nodes > 500_000)
                        throw new InvalidDataException("TMC XML 超过 64 层或 500000 个节点。");
                }
            }
            input.Position = 0;
            using var reader = XmlReader.Create(input, settings);
            var root = XElement.Load(reader, LoadOptions.PreserveWhitespace);
            ct.ThrowIfCancellationRequested();
            return root;
        }
        catch (XmlException error)
        {
            ct.ThrowIfCancellationRequested();
            throw new InvalidDataException($"TMC XML 第 {error.LineNumber} 行无法读取。请检查格式并移除 DTD。", error);
        }
    }

    private static XElement? Field(XElement parent, string name)
    {
        var matches = parent.Elements(parent.Name.Namespace + name).Take(2).ToArray();
        if (matches.Length > 1 || matches is [{ HasElements: true }])
            throw new InvalidDataException($"TMC 的 {name} 字段有重复或嵌套内容。");
        return matches.FirstOrDefault();
    }

    private static string RequiredText(XElement element, string name)
    {
        var text = Field(element, name)?.Value.Trim();
        if (string.IsNullOrEmpty(text) || text.Length > AdsSymbolTreeBuilder.MaxSymbolText || text.Any(char.IsControl))
            throw new InvalidDataException($"TMC 的 {name} 字段为空、过长或含控制字符。");
        return text;
    }

    private static AdsArrayDimension[] Dimensions(XElement declaration)
    {
        var infos = declaration.Elements(declaration.Name.Namespace + "ArrayInfo")
            .Take(AdsSymbolTreeBuilder.MaxArrayRank + 1);
        var dimensions = infos.Select(info =>
        {
            var lower = Field(info, "LBound")?.Value;
            var alternative = Field(info, "LowerBound")?.Value;
            if ((lower is not null && alternative is not null) ||
                !int.TryParse(lower ?? alternative, NumberStyles.Integer, CultureInfo.InvariantCulture, out var start) ||
                !int.TryParse(Field(info, "Elements")?.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var count))
                throw new InvalidDataException("TMC 数组缺少有效的下界或元素数量。");
            return new AdsArrayDimension(start, count);
        }).ToArray();
        if (dimensions.Length > 0) AdsSymbolTreeBuilder.ValidateDimensions(dimensions);
        return dimensions;
    }

    private sealed class Declarations(XNamespace ns, Dictionary<string, XElement> types, CancellationToken ct)
    {
        // Store a relative template once per type. Only the bounded snapshot traversal expands instances.
        private readonly Dictionary<string, AdsRawSymbol> _templates = new(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> _active = new(StringComparer.OrdinalIgnoreCase);
        private int _declarationCount;
        public List<string> Warnings { get; } = [];

        public AdsRawSymbol Instance(XElement declaration, string typeField, string path, string name)
        {
            ct.ThrowIfCancellationRequested();
            if (++_declarationCount > AdsSymbolTreeBuilder.HardMaxNodes)
                throw new InvalidDataException("TMC 变量和成员声明过多。");
            if (declaration.Element(ns + "SubItem") is not null)
                throw new InvalidDataException("不支持内嵌的 TMC 成员定义，请使用带 DataTypes 的编译文件。");
            var typeName = RequiredText(declaration, typeField);
            var reference = declaration.Element(ns + typeField)!;
            var template = Resolve(reference, typeName);
            var dimensions = Dimensions(declaration);
            if (dimensions.Length > 0)
                template = ArrayTemplate(typeName, dimensions, template);
            return template with
            {
                SymbolPath = path,
                Name = name,
                Comment = Field(declaration, "Comment")?.Value
            };
        }

        private AdsRawSymbol Resolve(XElement reference, string name)
        {
            ct.ThrowIfCancellationRequested();
            var pointer = reference.Attributes().Any(a => (a.Name.LocalName is "PointerTo" or "ReferenceTo" or "Pointer" or "Reference")
                    && a.Value is not ("0" or "false")) ||
                name.StartsWith("POINTER TO ", StringComparison.OrdinalIgnoreCase) ||
                name.StartsWith("REFERENCE TO ", StringComparison.OrdinalIgnoreCase);
            if (!pointer) return ResolveType(name);
            // Retain a referenced structure's declared fields for inspection only.
            var target = types.ContainsKey(name) ? ResolveType(name) : new AdsRawSymbol("", "", name);
            return target with { IsPointerOrReference = true };
        }

        private AdsRawSymbol ResolveType(string name)
        {
            if (_templates.TryGetValue(name, out var template)) return template;
            if (!types.TryGetValue(name, out var type))
            {
                if (Warnings.Count == 0 && !IsKnownLeaf(name))
                    Warnings.Add($"未找到类型「{name}」的完整定义，无法确认已有变量是否缺失。");
                return new("", "", name);
            }
            if (_active.Count >= AdsSymbolTreeBuilder.MaxRecursionDepth)
                throw new InvalidDataException("TMC 类型嵌套过深。");
            if (!_active.Add(name))
                return new("", "", name, IsRecursive: true);
            try
            {
                var dimensions = Dimensions(type);
                var baseType = Field(type, "BaseType");
                if (type.Element(ns + "SubItem") is not null)
                {
                    if (dimensions.Length != 0 || baseType is not null)
                        throw new InvalidDataException("TMC 类型同时声明成员和基础类型，无法确定完整结构。");
                    var children = new List<AdsRawSymbol>();
                    foreach (var member in type.Elements(ns + "SubItem"))
                    {
                        var memberName = RequiredText(member, "Name");
                        children.Add(Instance(member, "Type", memberName, memberName));
                    }
                    template = new("", "", name, Children: children, IsContainer: true);
                }
                else if (type.Element(ns + "EnumInfo") is not null)
                {
                    // A named enum is not a directly supported ADS scalar. Keep its declared name.
                    if (dimensions.Length > 0)
                        throw new InvalidDataException("TMC 枚举和数组不能共用同一个类型声明。");
                    template = new("", "", name);
                }
                else if (baseType is not null)
                {
                    var element = Resolve(baseType, RequiredText(type, "BaseType"));
                    template = dimensions.Length == 0 ? element : ArrayTemplate(name, dimensions, element);
                }
                else
                {
                    throw new InvalidDataException("TMC 类型缺少成员或基础类型。");
                }
                _templates.Add(name, template);
                return template;
            }
            finally { _active.Remove(name); }
        }

        private static AdsRawSymbol ArrayTemplate(string name, AdsArrayDimension[] dimensions, AdsRawSymbol element) =>
            new("", "", name, ArrayDimensions: dimensions, ArrayElementTemplate: element, IsContainer: true);

        // Known but unbindable scalar types do not imply that a structure was omitted.
        private static bool IsKnownLeaf(string name) => AdsTypeMapper.Map(name).Supported ||
            name.ToUpperInvariant() is "LINT" or "ULINT" or "LWORD" or "WSTRING" or "TIME" or "LTIME" or
                "DATE" or "DT" or "DATE_AND_TIME" or "TOD" or "TIME_OF_DAY" or "LDATE" or "LDT" or "LTOD" or
                "OTCID" or "ITCOMOBJECTSERVER" || name.StartsWith("WSTRING(", StringComparison.OrdinalIgnoreCase);
    }
}
