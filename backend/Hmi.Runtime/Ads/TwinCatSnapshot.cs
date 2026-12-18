using Hmi.Core;

namespace Hmi.Runtime.Ads;

public sealed record TwinCatSnapshotNode(string? ParentPath, AdsSymbolNode Node);

public sealed record TwinCatSnapshot(
    string Origin,
    string? PlcProject,
    uint? SymbolVersion,
    bool Complete,
    IReadOnlyList<string> Warnings,
    IReadOnlyList<TwinCatSnapshotNode> Nodes);

public static partial class AdsSymbolTreeBuilder
{
    internal const int MaxSymbolText = 1024;
    internal const int MaxArrayRank = 16;

    // A full comparison must not use the paged, filtered browse API. Walk each edge once,
    // including unbindable leaves, and put each parent before its children.
    public static TwinCatSnapshot BuildSnapshot(OfflineSymbolSet source, CancellationToken ct) =>
        BuildSnapshot(source.Roots, source.Origin, ct, source.PlcProject, null, source.Complete, source.Warnings);

    internal static TwinCatSnapshot BuildSnapshot(IReadOnlyList<AdsRawSymbol> roots, string origin, CancellationToken ct,
        string? plcProject, uint? symbolVersion, bool complete, IReadOnlyList<string> warnings)
    {
        ct.ThrowIfCancellationRequested();
        var nodes = new List<TwinCatSnapshotNode>();
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var ancestors = new HashSet<AdsRawSymbol>(ReferenceEqualityComparer.Instance);
        var partialTree = false;
        // Repeated array templates can multiply the same comment or path many thousands of times.
        long textBudget = 8 * 1024 * 1024;
        foreach (var root in roots)
            Visit(ResolveRoot(root), null, null, 0);

        var messages = new List<string>(warnings);
        var hasUserLeaves = nodes.Any(entry => !entry.Node.IsSystem && !entry.Node.HasChildren);
        if (!hasUserLeaves)
            messages.Add("没有读取到用户变量，无法确认已有变量是否缺失。");
        else if (partialTree)
            messages.Add("部分变量的成员未能完整展开，无法确认已有变量是否缺失。");
        ct.ThrowIfCancellationRequested();
        return new(origin, plcProject, symbolVersion, complete && hasUserLeaves && !partialTree, messages, nodes);

        void Visit(ResolvedNode current, string? parentPath, string? arrayComment, int depth, bool throughPointer = false)
        {
            ct.ThrowIfCancellationRequested();
            if (nodes.Count >= HardMaxNodes || depth > MaxRecursionDepth)
                throw new InvalidDataException($"变量树最多允许 {HardMaxNodes} 个节点和 {MaxRecursionDepth} 层子节点。");

            var raw = current.Raw;
            if (current.SymbolPath.Length > MaxSymbolText || current.Name.Length > MaxSymbolText ||
                raw.RawType.Length > MaxSymbolText || ProjectValidator.IsBlankTagId(current.SymbolPath))
                throw new InvalidDataException($"变量路径不能为空，路径、名称和类型各限 {MaxSymbolText} 个字符。");
            if (!paths.Add(ProjectValidator.TrimBlankText(current.SymbolPath)))
                throw new InvalidDataException("变量树包含重复路径，请检查同名变量和模块。");

            var arrayCount = raw.ArrayDimensions is { Count: > 0 } dims ? ValidateDimensions(dims) : 0;
            var recursive = raw.IsRecursive || !ancestors.Add(raw);
            var node = ToSymbolNode(current, true, HardMaxArrayExpand, forceRecursive: recursive);
            throughPointer |= raw.IsPointerOrReference;
            if (throughPointer && !recursive)
            {
                // A TMC may describe the target of a pointer. None of its members is an ADS address.
                var hasMembers = HasAnyChildren(raw);
                node = node with
                {
                    CanBind = false, HmiType = null, StringLength = null, IsBitString = false,
                    HasChildren = hasMembers, ChildCount = hasMembers ? CountDirectChildren(raw) : null,
                    RejectReason = "指针、引用及其成员不能直接绑定。"
                };
            }
            if (node.Comment is null && arrayComment is not null)
                node = node with { Comment = arrayComment };
            textBudget -= node.SymbolPath.Length + node.Name.Length + node.RawType.Length +
                (node.Comment?.Length ?? 0) + (parentPath?.Length ?? 0) + (node.RejectReason?.Length ?? 0);
            if (textBudget < 0)
                throw new InvalidDataException("变量树展开后的路径和注释总量超限。");
            nodes.Add(new(parentPath, node));

            if (recursive)
            {
                partialTree = true;
                return;
            }
            if ((raw.IsContainer && !node.HasChildren) || (arrayCount > 0 && node.ChildCount != arrayCount) ||
                (arrayCount == 0 && (raw.ArrayElementTemplate is not null || IsDeclaredArray(raw.RawType))) ||
                (!node.HasChildren && (string.IsNullOrWhiteSpace(raw.RawType) || raw.HasUnresolvedType)))
                partialTree = true;

            if (raw.Children is { Count: > 0 })
            {
                HashSet<string>? indices = arrayCount == 0 ? null : new(StringComparer.Ordinal);
                foreach (var child in raw.Children)
                {
                    var resolved = ResolveChild(current, child);
                    if (indices is not null)
                    {
                        var path = resolved.SymbolPath;
                        if (!path.StartsWith(node.SymbolPath + "[", StringComparison.OrdinalIgnoreCase) ||
                            !path.EndsWith(']') ||
                            !TryParseMatchingSubscript(path.AsSpan(node.SymbolPath.Length + 1, path.Length - node.SymbolPath.Length - 2),
                                raw.ArrayDimensions!, out var index) || !indices.Add(index))
                            throw new InvalidDataException("数组成员的路径或下标不符合声明。");
                    }
                    Visit(resolved, node.SymbolPath, arrayCount > 0 ? node.Comment : null, depth + 1, throughPointer);
                }
            }
            else if (arrayCount > 0 && raw.ArrayElementTemplate is not null)
            {
                foreach (var element in EnumerateArrayElements(current, arrayCount))
                    Visit(element, node.SymbolPath, node.Comment, depth + 1, throughPointer);
            }
            ancestors.Remove(raw);
        }
    }

    private static bool IsDeclaredArray(string type) =>
        type.Equals("ARRAY", StringComparison.OrdinalIgnoreCase) ||
        type.StartsWith("ARRAY[", StringComparison.OrdinalIgnoreCase) ||
        type.StartsWith("ARRAY ", StringComparison.OrdinalIgnoreCase);

    internal static int ValidateDimensions(IReadOnlyList<AdsArrayDimension> dimensions)
    {
        if (dimensions.Count > MaxArrayRank)
            throw new InvalidDataException($"数组维度不能超过 {MaxArrayRank}。");
        var total = 1;
        foreach (var dim in dimensions)
        {
            if (dim.ElementCount <= 0 || (long)dim.LowerBound + dim.ElementCount - 1 > int.MaxValue)
                throw new InvalidDataException("数组的下标或元素数量无效。");
            if (total > HardMaxArrayExpand / dim.ElementCount)
                throw new InvalidDataException($"每个数组最多可展开 {HardMaxArrayExpand} 个元素。");
            total *= dim.ElementCount;
        }
        return total;
    }
}
