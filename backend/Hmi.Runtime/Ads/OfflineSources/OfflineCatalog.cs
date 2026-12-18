using System.Globalization;
using System.Text.RegularExpressions;
using Hmi.Core;

namespace Hmi.Runtime.Ads;

internal sealed partial class OfflineCatalog
{
    // Collect declarations before expanding instances. A DUT or FB definition alone is not an ADS address.
    private sealed record Field(string Name, PlcType Type, string? Comment = null, uint? Group = null, uint? Offset = null);
    private sealed record PlcType(string Text, List<Field>? Members = null,
        AdsArrayDimension[]? Dimensions = null, PlcType? Element = null, bool Reference = false);

    private readonly List<Field> roots = [];
    private readonly Dictionary<string, PlcType> types = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<string> warnings = [];
    private readonly HashSet<string> paths = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> resolving = new(StringComparer.OrdinalIgnoreCase);
    private int expandedCharacters;

    private const int MaxTypeLength = 512;
    private const int MaxNodes = AdsSymbolTreeBuilder.HardMaxNodes;
    private const int MaxDepth = AdsSymbolTreeBuilder.MaxRecursionDepth;
    private const RegexOptions Syntax = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking;
    private static readonly Regex ArrayType = new(@"\AARRAY\s*\[([^\]]+)\]\s*OF\s+(.+)\z", Syntax);
    private static readonly Regex StringType = new(@"\A(W?STRING)\s*(?:\(\s*(?<size>\d+)\s*\)|\[\s*(?<size>\d+)\s*\])\z", Syntax);
    private static readonly Regex Identifier = new(@"\A[\p{L}_][\p{L}\p{Nd}_]*\z", Syntax);

    internal void Warn(string message)
    {
        if (warnings.Count >= 50 || warnings.Contains(message)) return;
        warnings.Add(warnings.Count == 49 ? "其余解析提示已省略。" : message);
    }

    private static string Name(string? value)
    {
        if (value is not { Length: > 0 and <= 255 } || !Identifier.IsMatch(value))
            throw new InvalidDataException("变量、分组或类型缺少有效名称。");
        return value;
    }

    private static string? Comment(string? value)
    {
        value = value?.Trim();
        if (value?.Length > 8192) throw new InvalidDataException("变量注释过长。");
        return string.IsNullOrEmpty(value) ? null : value;
    }

    private static void CheckMembers(List<Field> members)
    {
        if (members.Count > MaxNodes) throw TooManyNodes();
        if (members.Select(m => m.Name).Distinct(StringComparer.OrdinalIgnoreCase).Count() != members.Count)
            throw new InvalidDataException("同一分组中有重复变量，名称不区分大小写。");
    }

    private void Define(string name, PlcType type)
    {
        if (type.Members is not null) CheckMembers(type.Members);
        if (types.Count >= MaxNodes || !types.TryAdd(name, type) || AdsTypeMapper.Map(name).Supported)
            throw new InvalidDataException("类型定义重复、数量超限或与基本类型重名。");
    }

    private void AddGroup(string name, string kind, List<Field> fields, string? comment = null)
    {
        CheckMembers(fields);
        roots.Add(new Field(name, new PlcType(kind, fields), comment));
    }

    private static int Integer(string? text)
    {
        if (!int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n))
            throw new InvalidDataException("数组边界需要明确的整数。");
        return n;
    }

    private static AdsArrayDimension Dimension(int lower, long upper)
    {
        var width = upper - lower + 1;
        if (width is <= 0 or > AdsSymbolTreeBuilder.HardMaxArrayExpand || upper > int.MaxValue)
            throw new InvalidDataException("数组边界无效或元素过多。");
        return new AdsArrayDimension(lower, (int)width);
    }

    private static PlcType ArrayOf(AdsArrayDimension[] dimensions, PlcType element, string? text = null)
    {
        if (dimensions.Length == 0) throw new InvalidDataException("数组缺少维度。");
        AdsSymbolTreeBuilder.ValidateDimensions(dimensions);
        text ??= $"ARRAY{AdsSymbolTreeBuilder.FormatArrayBounds(dimensions)} OF {element.Text}";
        if (text.Length > MaxTypeLength) throw new InvalidDataException("数组类型过长。");
        return new PlcType(text, Dimensions: dimensions, Element: element);
    }

    private static PlcType ParseType(string text, int depth = 0)
    {
        text = text.Trim();
        if (text.Length is 0 or > MaxTypeLength || depth > MaxDepth)
            throw new InvalidDataException("变量类型缺失、过长或嵌套过深。");

        if (ArrayType.Match(text) is { Success: true } match)
        {
            var dimensions = match.Groups[1].Value.Split(',').Select(range =>
            {
                var ends = range.Split("..");
                if (ends.Length != 2) throw new InvalidDataException("数组上下界格式无效。");
                return Dimension(Integer(ends[0]), Integer(ends[1]));
            }).ToArray();
            return ArrayOf(dimensions, ParseType(match.Groups[2].Value, depth + 1), text);
        }

        if (StringType.Match(text) is { Success: true } sized)
            return new PlcType($"{sized.Groups[1].Value}({sized.Groups["size"].Value})");
        return new PlcType(text, Reference: text.StartsWith("POINTER TO ", StringComparison.OrdinalIgnoreCase) ||
                                            text.StartsWith("REFERENCE TO ", StringComparison.OrdinalIgnoreCase));
    }

    internal OfflineSymbolSet Build(string origin, string? project)
    {
        if (project?.Length > 255 || project?.Any(char.IsControl) == true)
            throw new InvalidDataException("工程名称无效。");
        if (roots.Count == 0)
            Warn("没有找到变量实例。单独的类型、函数或功能块定义不产生可绑定地址。");
        var result = roots.Select(f => Expand(f, f.Name, 0)).ToArray();
        cancellation.ThrowIfCancellationRequested();
        return new OfflineSymbolSet(origin, string.IsNullOrWhiteSpace(project) ? null : project, result, warnings.Count == 0, warnings);
    }

    private static InvalidDataException TooManyNodes() => new("展开后的变量树超过允许的节点或文本总量。");

    private AdsRawSymbol Expand(Field field, string path, int depth)
    {
        cancellation.ThrowIfCancellationRequested();
        if (depth > MaxDepth || path.Length > AdsSymbolTreeBuilder.MaxSymbolText)
            throw new InvalidDataException("变量路径过长或类型嵌套过深。");
        expandedCharacters += path.Length + field.Type.Text.Length + (field.Comment?.Length ?? 0);
        if (paths.Count >= MaxNodes || expandedCharacters > 8 * 1024 * 1024) throw TooManyNodes();
        if (!paths.Add(path)) throw new InvalidDataException("变量路径重复，名称不区分大小写。");
        return Resolve(field, field.Type, path, depth);
    }

    private AdsRawSymbol Resolve(Field field, PlcType type, string path, int depth)
    {
        var raw = new AdsRawSymbol(path, field.Name, field.Type.Text, Comment: field.Comment,
            IndexGroup: field.Group, IndexOffset: field.Offset);
        if (type.Reference)
        {
            Warn("指针和引用不展开，也不允许绑定。");
            return raw with { IsPointerOrReference = true };
        }
        if (type.Members is { } fields)
        {
            var members = fields.Select(m => Expand(m, $"{path}.{m.Name}", depth + 1)).ToArray();
            return raw with { Children = members, IsContainer = true };
        }
        if (type.Dimensions is { } dimensions)
        {
            var children = new List<AdsRawSymbol>();
            var indices = new int[dimensions.Length];
            ExpandDimension(0);
            return raw with { ArrayDimensions = dimensions, Children = children, IsContainer = true };

            void ExpandDimension(int axis)
            {
                if (axis == dimensions.Length)
                {
                    var suffix = "[" + string.Join(',', indices.Select(i => i.ToString(CultureInfo.InvariantCulture))) + "]";
                    var item = new Field(field.Name + suffix, type.Element!, field.Comment);
                    children.Add(Expand(item, path + suffix, depth + 1));
                    return;
                }
                var dim = dimensions[axis];
                for (var i = 0; i < dim.ElementCount; i++)
                {
                    indices[axis] = dim.LowerBound + i;
                    ExpandDimension(axis + 1);
                }
            }
        }
        if (types.TryGetValue(type.Text, out var definition))
        {
            if (resolving.Count >= MaxDepth) throw new InvalidDataException("类型引用嵌套过深。");
            if (!resolving.Add(type.Text))
            {
                Warn($"类型 {type.Text} 存在递归引用，已停止展开。");
                return raw with { IsRecursive = true };
            }
            var resolved = Resolve(field, definition, path, depth);
            resolving.Remove(type.Text);
            return resolved;
        }
        // Do not silently substitute an alias, enum or unknown type with an assumed storage type.
        if (!AdsTypeMapper.Map(raw.RawType).Supported)
            Warn($"类型 {raw.RawType} 未定义或暂不支持直接绑定。");
        return raw;
    }
}
