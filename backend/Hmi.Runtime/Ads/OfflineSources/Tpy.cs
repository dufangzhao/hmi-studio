using System.Globalization;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Hmi.Runtime.Ads;

internal sealed partial class OfflineCatalog
{
    private static readonly Regex SymbolPath = new(
        @"\A\.?[\p{L}_][\p{L}\p{Nd}_]*(\.[\p{L}_][\p{L}\p{Nd}_]*|\[-?\d+(,-?\d+)*\])*\z",
        RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    internal OfflineSymbolSet ReadTpy(XElement root)
    {
        var ns = root.Name.Namespace;
        if (root.Name.LocalName != "PlcProjectInfo")
            throw new InvalidDataException("需要包含 PlcProjectInfo 的 TPY 符号文件。");

        var declaredTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var data in root.Elements(ns + "DataTypes").Elements(ns + "DataType"))
        {
            cancellation.ThrowIfCancellationRequested();
            var name = RequiredText(data, "Name");
            if (!declaredTypes.Add(name)) throw new InvalidDataException("TPY 中的类型定义重复。");
            var type = ReadTpyType(data, name);
            // TPY may repeat the full ARRAY declaration as the DataType name.
            if (ArrayType.IsMatch(name))
            {
                var declared = ParseType(name);
                var element = type.Element ?? type;
                if (type.Members != null || type.Reference || element.Reference ||
                    !declared.Element!.Text.Equals(element.Text, StringComparison.OrdinalIgnoreCase) ||
                    (type.Dimensions is not null && !declared.Dimensions!.SequenceEqual(type.Dimensions)))
                    throw new InvalidDataException("TPY 数组定义与类型名称不一致。");
                continue;
            }
            if (type.Text == name && type.Members is null && type.Dimensions is null && !type.Reference)
            {
                if (!Hmi.Core.AdsTypeMapper.Map(name).Supported) Warn($"TPY 未提供类型 {name} 的成员。");
                continue;
            }
            Define(name, type);
        }

        var symbols = Single(root, "Symbols") ?? throw new InvalidDataException("TPY 缺少符号清单。");
        var groups = new Dictionary<string, List<Field>>(StringComparer.OrdinalIgnoreCase);
        var count = 0;
        foreach (var symbol in symbols.Elements())
        {
            cancellation.ThrowIfCancellationRequested();
            if (symbol.Name != ns + "Symbol")
            {
                Warn("TPY 符号清单中存在未识别的条目。");
                continue;
            }
            var path = RequiredText(symbol, "Name");
            if (!SymbolPath.IsMatch(path)) throw new InvalidDataException("TPY 中的变量路径无效。");
            // Keep the leading dot of a TwinCAT 2 global. Other dots delimit real path segments.
            var level = roots;
            var start = 0;
            for (var dot = path.IndexOf('.', 1); dot >= 0; dot = path.IndexOf('.', start))
            {
                var prefix = path[..dot];
                if (!groups.TryGetValue(prefix, out var children))
                {
                    if (groups.Count >= MaxNodes) throw TooManyNodes();
                    children = [];
                    groups.Add(prefix, children);
                    level.Add(new Field(path[start..dot], new PlcType("", children)));
                }
                level = children;
                start = dot + 1;
            }
            if (++count > MaxNodes) throw TooManyNodes();
            level.Add(new Field(path[start..], ReadTpyType(symbol), Comment(Single(symbol, "Comment")?.Value),
                Index(symbol, "IGroup"), Index(symbol, "IOffset")));
        }
        if (count == 0 || count != root.Descendants().Count(e => e.Name.LocalName == "Symbol"))
            throw new InvalidDataException("TPY 缺少有效符号或含不支持的符号位置。");
        return Build("tpy", Single(root, "ProjectInfo") is { } info ? Single(info, "Name")?.Value.Trim() : null);
    }

    private PlcType ReadTpyType(XElement item, string? declaredName = null)
    {
        var ns = item.Name.Namespace;
        var members = new List<Field>();
        foreach (var member in item.Elements(ns + "SubItem"))
        {
            cancellation.ThrowIfCancellationRequested();
            members.Add(new Field(Name(RequiredText(member, "Name")), ReadTpyType(member),
                Comment(Single(member, "Comment")?.Value)));
        }
        var typeField = Single(item, "Type");
        var baseType = Single(item, "BaseType");
        if (typeField is not null && baseType is not null)
            throw new InvalidDataException("TPY 声明存在多个类型。");
        typeField ??= baseType;
        var type = typeField is null ? null : RequiredText(item, typeField.Name.LocalName);
        if (typeField?.Attributes().Any(a => a.Name.LocalName is "PointerTo" or "Pointer" or "ReferenceTo" or "Reference"
            && a.Value is not ("0" or "false")) == true)
            return new PlcType(type!, Reference: true);
        if (members.Count > 0)
        {
            CheckMembers(members);
            if (item.Element(ns + "ArrayInfo") != null) throw new InvalidDataException("TPY 同一类型混用了结构成员与数组。");
            return new PlcType(type ?? declaredName ?? "STRUCT", members);
        }
        if (item.Element(ns + "EnumInfo") != null)
        {
            Warn("TPY 枚举类型不直接绑定。");
            return new PlcType("ENUM");
        }
        var value = ParseType(type ?? declaredName ?? throw new InvalidDataException("TPY 变量缺少类型。"));
        var dimensions = item.Elements(ns + "ArrayInfo").Select(d =>
        {
            var hasLBound = Single(d, "LBound") is not null;
            if (hasLBound && Single(d, "LowerBound") is not null)
                throw new InvalidDataException("TPY 数组重复声明了起始下标。");
            var lower = Integer(RequiredText(d, hasLBound ? "LBound" : "LowerBound"));
            var count = Integer(RequiredText(d, "Elements"));
            return Dimension(lower, (long)lower + count - 1);
        }).ToArray();
        if (dimensions.Length == 0) return value;
        if (value.Dimensions is null) return ArrayOf(dimensions, value);
        if (!dimensions.SequenceEqual(value.Dimensions))
            throw new InvalidDataException("TPY 声明和数组边界不一致。");
        return value;
    }

    private static uint? Index(XElement symbol, string field)
    {
        if (Single(symbol, field) is not { } element) return null;
        var value = element.Value.Trim();
        var hex = value.StartsWith("0x", StringComparison.OrdinalIgnoreCase);
        if (uint.TryParse(hex ? value[2..] : value, hex ? NumberStyles.HexNumber : NumberStyles.None,
                CultureInfo.InvariantCulture, out var number)) return number;
        throw new InvalidDataException("TPY 地址索引无效。");
    }

    private static XElement? Single(XElement parent, string localName)
    {
        var elements = parent.Elements(parent.Name.Namespace + localName).Take(2).ToArray();
        if (elements.Length > 1) throw new InvalidDataException($"XML 中的 {localName} 重复。");
        return elements.FirstOrDefault();
    }

    private static string RequiredText(XElement parent, string localName)
    {
        if (Single(parent, localName) is not { HasElements: false } element ||
            element.Value.Trim() is not { Length: > 0 and <= MaxTypeLength } text)
            throw new InvalidDataException($"XML 中的 {localName} 缺失或无效。");
        return text;
    }
}
