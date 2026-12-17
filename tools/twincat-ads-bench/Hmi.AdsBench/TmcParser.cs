using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hmi.Runtime.Ads;

namespace Hmi.AdsBench;

public sealed record TmcParseSummary(
    IReadOnlyList<AdsRawSymbol> Roots,
    int DataTypeCount,
    int DataAreaSymbolCount,
    int RawLeafCount,
    int SystemRawLeafCount,
    int UserRawLeafCount,
    int MaxNestingDepth,
    IReadOnlyDictionary<string, int> RawLeafTypeDistribution);

/// <summary>
/// Read-only TwinCAT 3 .tmc parser producing the real nested <see cref="AdsRawSymbol"/> model
/// used by <see cref="AdsSymbolTreeBuilder"/>: nested STRUCT/FB members, 1-based and multi-dimensional
/// arrays (<c>LowerBound</c>/<c>Elements</c>), qualified GVL paths and primitive raw types.
/// </summary>
public static class TmcParser
{
    private sealed record TmcArrayDim(int LowerBound, int Elements)
    {
        public AdsArrayDimension ToAds() => new(LowerBound, Elements);
    }

    private sealed record TmcMember(string Name, string Type, IReadOnlyList<TmcArrayDim> ArrayDims, string? Comment, int? ByteSize);

    private sealed record TmcDataType(string Name, string? BaseType, IReadOnlyList<TmcArrayDim> ArrayDims,
        IReadOnlyList<TmcMember> Members, int? ByteSize);

    private sealed record TmcSymbol(string Name, string BaseType, IReadOnlyList<TmcArrayDim> ArrayDims,
        string? Comment, int? ByteSize);

    public static TmcParseSummary Parse(string path)
    {
        var settings = new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
        };
        XDocument document;
        using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (var reader = XmlReader.Create(stream, settings))
            document = XDocument.Load(reader, LoadOptions.None);

        var root = document.Root ?? throw new InvalidDataException("TMC document has no root element.");
        var dataTypesElement = root.Element("DataTypes")
            ?? throw new InvalidDataException("TMC document has no DataTypes section.");

        var dataTypes = new Dictionary<string, TmcDataType>(StringComparer.Ordinal);
        foreach (var element in dataTypesElement.Elements("DataType"))
        {
            var name = ChildText(element, "Name");
            if (name.Length == 0) continue;
            var dataType = new TmcDataType(
                name,
                NullIfEmpty(ChildText(element, "BaseType")),
                ParseArrayDimensions(element),
                ParseMembers(element),
                ParseByteSize(element));
            if (!dataTypes.TryAdd(name, dataType))
                throw new InvalidDataException("TMC contains duplicate DataType names.");
        }

        var symbols = new List<TmcSymbol>();
        var modules = root.Element("Modules");
        if (modules is not null)
        {
            foreach (var module in modules.Elements("Module"))
            {
                var dataAreas = module.Element("DataAreas");
                if (dataAreas is null) continue;
                foreach (var area in dataAreas.Elements("DataArea"))
                {
                    foreach (var symbolElement in area.Elements("Symbol"))
                    {
                        var name = ChildText(symbolElement, "Name");
                        var baseType = ChildText(symbolElement, "BaseType");
                        if (name.Length == 0 || baseType.Length == 0) continue;
                        symbols.Add(new TmcSymbol(
                            name,
                            baseType,
                            ParseArrayDimensions(symbolElement),
                            NullIfEmpty(ChildText(symbolElement, "Comment")),
                            ParseByteSize(symbolElement)));
                    }
                }
            }
        }

        var builder = new TreeBuilder(dataTypes);
        var roots = new List<AdsRawSymbol>();
        foreach (var group in symbols
                     .GroupBy(symbol => RootSegment(symbol.Name), StringComparer.Ordinal)
                     .OrderBy(group => group.Key, StringComparer.Ordinal))
        {
            var rootName = group.Key;
            var children = group
                .OrderBy(symbol => symbol.Name, StringComparer.Ordinal)
                .Select(builder.BuildTopLevelSymbol)
                .ToList();
            roots.Add(new AdsRawSymbol(rootName, rootName, rootName, Children: children, IsContainer: true));
        }

        var leafCount = 0;
        var systemLeafCount = 0;
        var userLeafCount = 0;
        var maxDepth = 0;
        var typeCounts = new SortedDictionary<string, int>(StringComparer.Ordinal);
        foreach (var rootSymbol in roots)
            WalkLeaves(rootSymbol, rootSymbol.SymbolPath, isTemplate: false, isRoot: true);

        return new TmcParseSummary(
            roots,
            dataTypes.Count,
            symbols.Count,
            leafCount,
            systemLeafCount,
            userLeafCount,
            maxDepth,
            new SortedDictionary<string, int>(typeCounts, StringComparer.Ordinal));

        void WalkLeaves(AdsRawSymbol node, string path, bool isTemplate, bool isRoot = false)
        {
            if (node.ArrayDimensions is { Count: > 0 } dims && node.ArrayElementTemplate is { } template)
            {
                foreach (var indexText in EnumerateIndices(dims))
                {
                    var elementPath = $"{path}[{indexText}]";
                    if (HasStructure(template))
                        WalkLeaves(template, elementPath, isTemplate: true);
                    else
                        RecordLeaf(elementPath, template.RawType);
                }
                return;
            }

            if (node.Children is { Count: > 0 } children)
            {
                foreach (var child in children)
                {
                    var childPath = ResolveLeafPath(path, child, isTemplate, isRoot);
                    WalkLeaves(child, childPath, isTemplate);
                }
                return;
            }

            RecordLeaf(path, node.RawType);
        }

        void RecordLeaf(string leafPath, string rawType)
        {
            leafCount++;
            var isSystem = AdsSymbolTreeBuilder.IsSystemSymbol(leafPath);
            if (isSystem) systemLeafCount++;
            else userLeafCount++;

            if (!isSystem)
                maxDepth = Math.Max(maxDepth, leafPath.Count(ch => ch == '.'));

            typeCounts[rawType] = typeCounts.GetValueOrDefault(rawType) + 1;
        }

        static bool HasStructure(AdsRawSymbol symbol) =>
            symbol.ArrayDimensions is { Count: > 0 } || symbol.Children is { Count: > 0 };

        static string ResolveLeafPath(string parentPath, AdsRawSymbol child, bool isTemplate, bool isRoot)
        {
            if (!isTemplate && !string.IsNullOrEmpty(child.SymbolPath))
                return child.SymbolPath;
            var name = string.IsNullOrEmpty(child.SymbolPath) ? child.Name : child.SymbolPath;
            if (name.StartsWith('[')) return parentPath + name;
            return parentPath.Length == 0 ? name : $"{parentPath}.{name}";
        }
    }

    private static IEnumerable<string> EnumerateIndices(IReadOnlyList<TmcArrayDim> dims) =>
        EnumerateIndices(dims.Select(dim => new AdsArrayDimension(dim.LowerBound, dim.Elements)).ToArray());

    private static IEnumerable<string> EnumerateIndices(IReadOnlyList<AdsArrayDimension> dims)
    {
        if (dims.Count == 0 || dims.Any(dim => dim.ElementCount <= 0)) yield break;
        var indices = new int[dims.Count];
        for (var i = 0; i < dims.Count; i++) indices[i] = dims[i].LowerBound;
        var total = 1L;
        foreach (var dim in dims)
        {
            total *= dim.ElementCount;
            if (total > int.MaxValue) throw new InvalidDataException("Array element count is too large.");
        }

        for (var item = 0; item < total; item++)
        {
            yield return string.Join(',', indices.Select(i => i.ToString(CultureInfo.InvariantCulture)));
            for (var d = dims.Count - 1; d >= 0; d--)
            {
                indices[d]++;
                if (indices[d] <= dims[d].UpperBound) break;
                indices[d] = dims[d].LowerBound;
            }
        }
    }

    private static IReadOnlyList<TmcArrayDim> ParseArrayDimensions(XElement element) =>
        element.Elements("ArrayInfo")
            .Select(info =>
            {
                var lower = ParseInt(info.Element("LBound")?.Value, 0);
                var count = ParseInt(info.Element("Elements")?.Value, 0);
                return new TmcArrayDim(lower, count);
            })
            .ToArray();

    private static IReadOnlyList<TmcMember> ParseMembers(XElement dataType) =>
        dataType.Elements("SubItem")
            .Select(member =>
            {
                var name = ChildText(member, "Name");
                var type = ChildText(member, "Type");
                return new TmcMember(
                    name,
                    type,
                    ParseArrayDimensions(member),
                    NullIfEmpty(ChildText(member, "Comment")),
                    ParseByteSize(member));
            })
            .Where(member => member.Name.Length > 0 && member.Type.Length > 0)
            .ToArray();

    private static string ChildText(XElement element, string name) =>
        element.Element(name)?.Value.Trim() ?? "";

    private static string? NullIfEmpty(string value) => value.Length == 0 ? null : value;

    private static int ParseInt(string? text, int fallback) =>
        int.TryParse((text ?? "").Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
            ? value
            : fallback;

    private static int? ParseByteSize(XElement element)
    {
        var text = element.Element("BitSize")?.Value;
        if (!int.TryParse((text ?? "").Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var bits) ||
            bits <= 0)
            return null;
        return (bits + 7) / 8;
    }

    private static string RootSegment(string name)
    {
        var dot = name.IndexOf('.');
        return dot > 0 ? name[..dot] : name;
    }

    private static string LastSegment(string name)
    {
        var dot = name.LastIndexOf('.');
        return dot >= 0 && dot < name.Length - 1 ? name[(dot + 1)..] : name;
    }

    private sealed class TreeBuilder(IReadOnlyDictionary<string, TmcDataType> dataTypes)
    {
        public AdsRawSymbol BuildTopLevelSymbol(TmcSymbol symbol) =>
            BuildInstance(symbol.Name, LastSegment(symbol.Name), symbol.BaseType, symbol.ArrayDims,
                symbol.Comment, symbol.ByteSize, new HashSet<string>(StringComparer.Ordinal));

        private AdsRawSymbol BuildInstance(string fullPath, string name, string typeName,
            IReadOnlyList<TmcArrayDim> instanceArrayDims, string? comment, int? byteSize, HashSet<string> activeTypes)
        {
            if (instanceArrayDims.Count > 0)
            {
                var template = BuildTemplate(typeName, activeTypes);
                return new AdsRawSymbol(fullPath, name, typeName,
                    ArrayDimensions: ToAds(instanceArrayDims),
                    ArrayElementTemplate: template,
                    Comment: comment,
                    ByteSize: byteSize,
                    IsContainer: true);
            }

            if (dataTypes.TryGetValue(typeName, out var dataType))
            {
                if (dataType.ArrayDims.Count > 0)
                {
                    var baseType = dataType.BaseType
                        ?? throw new InvalidDataException($"Array data type '{typeName}' has no BaseType.");
                    if (!activeTypes.Add(typeName))
                        return new AdsRawSymbol(fullPath, name, typeName, Comment: comment, ByteSize: byteSize,
                            IsContainer: true, IsRecursive: true);
                    try
                    {
                        var template = BuildTemplate(baseType, activeTypes);
                        return new AdsRawSymbol(fullPath, name, typeName,
                            ArrayDimensions: ToAds(dataType.ArrayDims),
                            ArrayElementTemplate: template,
                            Comment: comment,
                            ByteSize: byteSize,
                            IsContainer: true);
                    }
                    finally { activeTypes.Remove(typeName); }
                }

                if (dataType.Members.Count > 0)
                {
                    if (!activeTypes.Add(typeName))
                        return new AdsRawSymbol(fullPath, name, typeName, Comment: comment, ByteSize: byteSize,
                            IsContainer: true, IsRecursive: true);
                    try
                    {
                        var children = BuildMembers(dataType.Members, fullPath, activeTypes);
                        return new AdsRawSymbol(fullPath, name, typeName,
                            Children: children,
                            Comment: comment,
                            ByteSize: byteSize,
                            IsContainer: true);
                    }
                    finally { activeTypes.Remove(typeName); }
                }

                return BuildScalar(fullPath, name, dataType.BaseType ?? typeName, comment, byteSize);
            }

            return BuildScalar(fullPath, name, typeName, comment, byteSize);
        }

        private List<AdsRawSymbol> BuildMembers(IReadOnlyList<TmcMember> members, string parentPath,
            HashSet<string> activeTypes)
        {
            var result = new List<AdsRawSymbol>(members.Count);
            foreach (var member in members)
            {
                var path = $"{parentPath}.{member.Name}";
                if (member.ArrayDims.Count > 0)
                {
                    var template = BuildTemplate(member.Type, activeTypes);
                    result.Add(new AdsRawSymbol(path, member.Name, member.Type,
                        ArrayDimensions: ToAds(member.ArrayDims),
                        ArrayElementTemplate: template,
                        Comment: member.Comment,
                        ByteSize: member.ByteSize,
                        IsContainer: true));
                    continue;
                }

                result.Add(BuildInstance(path, member.Name, member.Type, [], member.Comment, member.ByteSize, activeTypes));
            }
            return result;
        }

        private AdsRawSymbol BuildTemplate(string typeName, HashSet<string> activeTypes)
        {
            if (dataTypes.TryGetValue(typeName, out var dataType))
            {
                if (!activeTypes.Add(typeName))
                {
                    return new AdsRawSymbol("", "", typeName, IsContainer: true, IsRecursive: true);
                }
                try
                {
                    if (dataType.ArrayDims.Count > 0)
                    {
                        var baseType = dataType.BaseType
                            ?? throw new InvalidDataException($"Array data type '{typeName}' has no BaseType.");
                        var template = BuildTemplate(baseType, activeTypes);
                        return new AdsRawSymbol("", "", typeName,
                            ArrayDimensions: ToAds(dataType.ArrayDims),
                            ArrayElementTemplate: template,
                            ByteSize: dataType.ByteSize,
                            IsContainer: true);
                    }

                    if (dataType.Members.Count > 0)
                    {
                        var children = dataType.Members.Select(member =>
                        {
                            if (member.ArrayDims.Count > 0)
                            {
                                var template = BuildTemplate(member.Type, activeTypes);
                                return new AdsRawSymbol(member.Name, member.Name, member.Type,
                                    ArrayDimensions: ToAds(member.ArrayDims),
                                    ArrayElementTemplate: template,
                                    Comment: member.Comment,
                                    ByteSize: member.ByteSize,
                                    IsContainer: true);
                            }

                            var memberTemplate = BuildTemplate(member.Type, activeTypes);
                            return memberTemplate with
                            {
                                SymbolPath = member.Name,
                                Name = member.Name,
                                Comment = member.Comment ?? memberTemplate.Comment,
                                ByteSize = member.ByteSize ?? memberTemplate.ByteSize,
                            };
                        }).ToArray();
                        return new AdsRawSymbol("", "", typeName,
                            Children: children,
                            ByteSize: dataType.ByteSize,
                            IsContainer: true);
                    }

                    return new AdsRawSymbol("", "", dataType.BaseType ?? typeName,
                        ByteSize: dataType.ByteSize,
                        IsContainer: false);
                }
                finally { activeTypes.Remove(typeName); }
            }

            return new AdsRawSymbol("", "", typeName, IsContainer: false);
        }

        private static AdsRawSymbol BuildScalar(string path, string name, string rawType, string? comment, int? byteSize) =>
            new(path, name, rawType, Comment: comment, ByteSize: byteSize, IsContainer: false);

        private static IReadOnlyList<AdsArrayDimension> ToAds(IReadOnlyList<TmcArrayDim> dims) =>
            dims.Select(dim => dim.ToAds()).ToArray();
    }
}
