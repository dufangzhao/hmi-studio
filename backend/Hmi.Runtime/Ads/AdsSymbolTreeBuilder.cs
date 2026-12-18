using System.Globalization;
using Hmi.Core;

namespace Hmi.Runtime.Ads;

public sealed record AdsArrayDimension(int LowerBound, int ElementCount)
{
    public int UpperBound => LowerBound + Math.Max(0, ElementCount) - 1;
}

/// <summary>
/// Transport-agnostic raw ADS symbol node. Can be produced either by <see cref="TwinCatAdsReadOnlyClient"/>
/// from TwinCAT's <c>ISymbolCollection</c> or constructed directly in offline unit tests.
/// </summary>
public sealed record AdsRawSymbol(
    string SymbolPath,
    string Name,
    string RawType,
    IReadOnlyList<AdsRawSymbol>? Children = null,
    IReadOnlyList<AdsArrayDimension>? ArrayDimensions = null,
    AdsRawSymbol? ArrayElementTemplate = null,
    string? Comment = null,
    int? ByteSize = null,
    uint? IndexGroup = null,
    uint? IndexOffset = null,
    bool IsContainer = false,
    bool IsRecursive = false,
    bool IsPointerOrReference = false)
{
    // Missing SDK type information is different from a known scalar that we cannot bind.
    internal bool HasUnresolvedType { get; init; }
}

public sealed record AdsSymbolQuery(
    string? ParentPath = null,
    string? Search = null,
    bool ExcludeSystemVars = true,
    int MaxNodes = AdsSymbolTreeBuilder.DefaultMaxNodes,
    bool ExpandArrays = false,
    int MaxArrayExpand = AdsSymbolTreeBuilder.DefaultMaxArrayExpand);

public sealed record AdsSymbolNode(
    string SymbolPath,
    string Name,
    string RawType,
    string? HmiType,
    bool CanBind,
    string? RejectReason,
    bool HasChildren,
    string? ArrayBounds,
    bool IsSystem,
    bool IsBitString = false,
    int? StringLength = null,
    string? Comment = null,
    uint? SourceIndexGroup = null,
    uint? SourceIndexOffset = null,
    int? ChildCount = null,
    bool Truncated = false);

public sealed record AdsSymbolTreeResult(
    IReadOnlyList<AdsSymbolNode> Nodes,
    int TotalCount,
    int VisibleCount,
    int SystemHiddenCount,
    int BindableCount,
    bool Truncated,
    string? ParentPath = null);

/// <summary>
/// Builds lazily-expandable, cycle-safe, system-filtered, and type-adjudicated ADS symbol views
/// supporting deep struct/FB nesting, <c>qualified_only</c> namespaces, and 1-based / multi-dimensional arrays.
/// </summary>
public static partial class AdsSymbolTreeBuilder
{
    public const int DefaultMaxNodes = 500;
    public const int HardMaxNodes = 10_000;
    public const int DefaultMaxArrayExpand = 100;
    public const int HardMaxArrayExpand = 10_000;
    public const int MaxRecursionDepth = 32;

    private static readonly string[] SystemSegments =
    [
        "TwinCAT_SystemInfoVarList",
        "TwinCAT_LicenseInfoVarList",
        "TwinCAT_PreventOnlineChangeGvl",
        "LREAL_CONST",
        "Global_Version",
        "_TaskInfo",
        "_AppInfo",
    ];

    public static AdsSymbolTreeResult Build(IReadOnlyList<AdsRawSymbol> roots, AdsSymbolQuery? query = null)
    {
        query ??= new AdsSymbolQuery();
        var maxNodes = Math.Clamp(query.MaxNodes, 1, HardMaxNodes);
        var maxArrayExpand = Math.Clamp(query.MaxArrayExpand, 1, HardMaxArrayExpand);
        var parentPath = NormalizeQueryText(query.ParentPath);
        var search = NormalizeQueryText(query.Search);

        LocatedNode? parentMatch = null;
        if (parentPath is not null)
        {
            parentMatch = FindByPath(roots, parentPath);
            if (parentMatch is null)
                return new AdsSymbolTreeResult([], 0, 0, 0, 0, false, parentPath);
        }

        if (search is not null)
            return BuildSearch(roots, parentMatch, parentPath, search, query.ExcludeSystemVars, maxNodes, query.ExpandArrays, maxArrayExpand);

        return BuildLevel(roots, parentMatch, parentPath, query.ExcludeSystemVars, maxNodes, query.ExpandArrays, maxArrayExpand);
    }

    private static string? NormalizeQueryText(string? value) =>
        value is null || ProjectValidator.IsBlankTagId(value) ? null : ProjectValidator.TrimBlankText(value);

    public static IReadOnlyList<AdsSymbolNode> FlattenBindableLeaves(
        IReadOnlyList<AdsRawSymbol> roots,
        bool excludeSystemVars = true,
        bool expandArrays = true,
        int maxNodes = HardMaxNodes,
        int maxArrayExpand = HardMaxArrayExpand)
    {
        var effectiveMaxNodes = Math.Clamp(maxNodes, 1, HardMaxNodes);
        var effectiveMaxArray = Math.Clamp(maxArrayExpand, 1, HardMaxArrayExpand);
        var results = new List<AdsSymbolNode>();
        var activeRefs = new HashSet<AdsRawSymbol>(ReferenceEqualityComparer.Instance);
        var activePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var root in roots)
        {
            if (results.Count >= effectiveMaxNodes) break;
            var resolved = ResolveRoot(root);
            WalkLeaves(resolved, 0, excludeSystemVars, expandArrays, effectiveMaxNodes, effectiveMaxArray, activeRefs, activePaths, results);
        }

        return results;
    }

    public static bool IsSystemSymbol(string? symbolPath, string? name = null)
    {
        if (HasSystemSegment(symbolPath)) return true;
        if (!string.IsNullOrEmpty(name) && HasSystemSegment(name)) return true;
        return false;
    }

    public static string? FormatArrayBounds(IReadOnlyList<AdsArrayDimension>? dimensions)
    {
        if (dimensions is null || dimensions.Count == 0) return null;
        var parts = new string[dimensions.Count];
        for (var i = 0; i < dimensions.Count; i++)
        {
            var dim = dimensions[i];
            parts[i] = string.Create(CultureInfo.InvariantCulture, $"{dim.LowerBound}..{dim.UpperBound}");
        }
        return "[" + string.Join(',', parts) + "]";
    }

    private static AdsSymbolTreeResult BuildLevel(
        IReadOnlyList<AdsRawSymbol> roots,
        LocatedNode? parentMatch,
        string? parentPath,
        bool excludeSystemVars,
        int maxNodes,
        bool expandArrays,
        int maxArrayExpand)
    {
        if (parentMatch is not { } located)
        {
            var nodes = new List<AdsSymbolNode>();
            var systemHidden = 0;
            var bindable = 0;
            var truncated = false;

            foreach (var root in roots)
            {
                var resolved = ResolveRoot(root);
                if (excludeSystemVars && resolved.IsSystem)
                {
                    systemHidden++;
                    continue;
                }
                if (nodes.Count >= maxNodes)
                {
                    truncated = true;
                    continue;
                }

                var node = ToSymbolNode(resolved, expandArrays, maxArrayExpand);
                nodes.Add(node);
                if (node.CanBind) bindable++;
            }

            return new AdsSymbolTreeResult(nodes, roots.Count, nodes.Count, systemHidden, bindable, truncated, null);
        }

        var parentNode = located.Node;
        if (parentNode.Raw.IsRecursive || parentNode.Raw.IsPointerOrReference)
            return new AdsSymbolTreeResult([], 0, 0, 0, 0, false, parentPath);

        var isArray = IsArrayNode(parentNode.Raw);
        var limit = isArray && !expandArrays ? Math.Min(maxNodes, maxArrayExpand) : maxNodes;
        var totalChildren = CountDirectChildren(parentNode.Raw);

        var levelNodes = new List<AdsSymbolNode>();
        var hidden = 0;
        var bindableCount = 0;
        var levelTruncated = false;

        if (parentNode.Raw.Children is { Count: > 0 } explicitChildren)
        {
            foreach (var rawChild in explicitChildren)
            {
                var child = ResolveChild(parentNode, rawChild);
                if (excludeSystemVars && child.IsSystem)
                {
                    hidden++;
                    continue;
                }
                if (levelNodes.Count >= limit)
                {
                    levelTruncated = true;
                    continue;
                }

                var isCyclic = child.Raw.IsRecursive ||
                               located.AncestorRefs.Contains(child.Raw) ||
                               (child.SymbolPath.Length > 0 && located.AncestorPaths.Contains(child.SymbolPath));
                var node = ToSymbolNode(child, expandArrays, maxArrayExpand, forceRecursive: isCyclic);
                levelNodes.Add(node);
                if (node.CanBind) bindableCount++;
            }
        }
        else if (isArray && parentNode.Raw.ArrayElementTemplate is not null)
        {
            if (excludeSystemVars && parentNode.IsSystem)
            {
                hidden = totalChildren;
            }
            else
            {
                var children = EnumerateDirectChildren(parentNode, limit, out var enumerationTruncated);
                foreach (var child in children)
                {
                    if (excludeSystemVars && child.IsSystem)
                    {
                        hidden++;
                        continue;
                    }
                    if (levelNodes.Count >= limit)
                    {
                        levelTruncated = true;
                        continue;
                    }

                    var isCyclic = child.Raw.IsRecursive ||
                                   located.AncestorRefs.Contains(child.Raw) ||
                                   (child.SymbolPath.Length > 0 && located.AncestorPaths.Contains(child.SymbolPath));
                    var node = ToSymbolNode(child, expandArrays, maxArrayExpand, forceRecursive: isCyclic);
                    levelNodes.Add(node);
                    if (node.CanBind) bindableCount++;
                }

                if (enumerationTruncated) levelTruncated = true;
            }
        }

        return new AdsSymbolTreeResult(levelNodes, totalChildren, levelNodes.Count, hidden, bindableCount, levelTruncated, parentPath);
    }

    private static AdsSymbolTreeResult BuildSearch(
        IReadOnlyList<AdsRawSymbol> roots,
        LocatedNode? parentMatch,
        string? parentPath,
        string search,
        bool excludeSystemVars,
        int maxNodes,
        bool expandArrays,
        int maxArrayExpand)
    {
        var nodes = new List<AdsSymbolNode>();
        var totalMatched = 0;
        var systemHidden = 0;
        var bindable = 0;
        var truncated = false;
        var activeRefs = new HashSet<AdsRawSymbol>(ReferenceEqualityComparer.Instance);
        var activePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        if (parentMatch is { } located)
        {
            var parentNode = located.Node;
            if (!parentNode.Raw.IsRecursive && !parentNode.Raw.IsPointerOrReference)
            {
                foreach (var ancestorRef in located.AncestorRefs) activeRefs.Add(ancestorRef);
                foreach (var ancestorPath in located.AncestorPaths) activePaths.Add(ancestorPath);

                var limit = IsArrayNode(parentNode.Raw) && !expandArrays ? maxArrayExpand : HardMaxArrayExpand;
                var directChildren = EnumerateDirectChildren(parentNode, limit, out var enumTruncated);
                foreach (var child in directChildren)
                {
                    VisitSearch(child, 1);
                }
                if (enumTruncated) truncated = true;
            }
        }
        else
        {
            foreach (var root in roots)
                VisitSearch(ResolveRoot(root), 0);
        }

        return new AdsSymbolTreeResult(nodes, totalMatched, nodes.Count, systemHidden, bindable, truncated, parentPath);

        void VisitSearch(ResolvedNode current, int depth)
        {
            if (excludeSystemVars && current.IsSystem)
            {
                systemHidden++;
                return;
            }

            var isCyclic = current.Raw.IsRecursive || depth > MaxRecursionDepth ||
                           activeRefs.Contains(current.Raw) ||
                           (current.SymbolPath.Length > 0 && activePaths.Contains(current.SymbolPath));

            var isArray = IsArrayNode(current.Raw);
            var totalArrayElements = isArray ? ComputeArrayElementCount(current.Raw) : 0;
            var arrayFolded = isArray && !expandArrays && totalArrayElements > maxArrayExpand;

            var matches = current.SymbolPath.Contains(search, StringComparison.OrdinalIgnoreCase) ||
                          current.Raw.RawType.Contains(search, StringComparison.OrdinalIgnoreCase);

            if (matches)
            {
                totalMatched++;
                if (nodes.Count < maxNodes)
                {
                    var node = ToSymbolNode(current, expandArrays, maxArrayExpand, forceRecursive: isCyclic);
                    if (arrayFolded) node = node with { Truncated = true };
                    nodes.Add(node);
                    if (node.CanBind) bindable++;
                }
                else
                {
                    truncated = true;
                }
            }

            if (isCyclic || current.Raw.IsPointerOrReference || depth >= MaxRecursionDepth) return;
            if (!HasAnyChildren(current.Raw)) return;

            if (arrayFolded)
            {
                truncated = true;
                return;
            }

            activeRefs.Add(current.Raw);
            if (current.SymbolPath.Length > 0) activePaths.Add(current.SymbolPath);
            try
            {
                var childCap = isArray ? (expandArrays ? HardMaxArrayExpand : maxArrayExpand) : HardMaxNodes;
                var directChildren = EnumerateDirectChildren(current, childCap, out var enumTruncated);
                foreach (var child in directChildren)
                {
                    VisitSearch(child, depth + 1);
                }
                if (enumTruncated) truncated = true;
            }
            finally
            {
                activeRefs.Remove(current.Raw);
                if (current.SymbolPath.Length > 0) activePaths.Remove(current.SymbolPath);
            }
        }
    }

    private static void WalkLeaves(
        ResolvedNode current,
        int depth,
        bool excludeSystemVars,
        bool expandArrays,
        int maxNodes,
        int maxArrayExpand,
        HashSet<AdsRawSymbol> activeRefs,
        HashSet<string> activePaths,
        List<AdsSymbolNode> results)
    {
        if (results.Count >= maxNodes) return;
        if (excludeSystemVars && current.IsSystem) return;
        if (current.Raw.IsRecursive || current.Raw.IsPointerOrReference || depth > MaxRecursionDepth) return;
        if (activeRefs.Contains(current.Raw) || (current.SymbolPath.Length > 0 && activePaths.Contains(current.SymbolPath))) return;

        if (!HasAnyChildren(current.Raw) && !current.Raw.IsContainer)
        {
            var node = ToSymbolNode(current, expandArrays, maxArrayExpand);
            if (node.CanBind) results.Add(node);
            return;
        }

        if (depth >= MaxRecursionDepth) return;
        var isArray = IsArrayNode(current.Raw);
        if (isArray && !expandArrays && ComputeArrayElementCount(current.Raw) > maxArrayExpand) return;

        activeRefs.Add(current.Raw);
        if (current.SymbolPath.Length > 0) activePaths.Add(current.SymbolPath);
        try
        {
            var cap = isArray ? (expandArrays ? HardMaxArrayExpand : maxArrayExpand) : HardMaxNodes;
            foreach (var child in EnumerateDirectChildren(current, cap, out _))
            {
                if (results.Count >= maxNodes) break;
                WalkLeaves(child, depth + 1, excludeSystemVars, expandArrays, maxNodes, maxArrayExpand, activeRefs, activePaths, results);
            }
        }
        finally
        {
            activeRefs.Remove(current.Raw);
            if (current.SymbolPath.Length > 0) activePaths.Remove(current.SymbolPath);
        }
    }

    private static AdsSymbolNode ToSymbolNode(ResolvedNode resolved, bool expandArrays, int maxArrayExpand, bool forceRecursive = false)
    {
        var raw = resolved.Raw;
        var isRecursive = raw.IsRecursive || forceRecursive;
        var hasChildren = !isRecursive && !raw.IsPointerOrReference && HasAnyChildren(raw);
        var arrayBounds = FormatArrayBounds(raw.ArrayDimensions);
        int? childCount = hasChildren ? CountDirectChildren(raw) : null;
        var truncated = !isRecursive && IsArrayNode(raw) && !expandArrays && ComputeArrayElementCount(raw) > maxArrayExpand;

        if (raw.IsPointerOrReference)
        {
            return new AdsSymbolNode(
                resolved.SymbolPath, resolved.Name, raw.RawType, null,
                CanBind: false,
                RejectReason: "不支持指针或引用类型，无法直接绑定。",
                HasChildren: false,
                ArrayBounds: arrayBounds,
                IsSystem: resolved.IsSystem,
                Comment: raw.Comment,
                SourceIndexGroup: raw.IndexGroup,
                SourceIndexOffset: raw.IndexOffset);
        }

        if (isRecursive)
        {
            return new AdsSymbolNode(
                resolved.SymbolPath, resolved.Name, raw.RawType, null,
                CanBind: false,
                RejectReason: "检测到递归循环符号，已停止展开且不可绑定。",
                HasChildren: false,
                ArrayBounds: arrayBounds,
                IsSystem: resolved.IsSystem,
                Comment: raw.Comment,
                SourceIndexGroup: raw.IndexGroup,
                SourceIndexOffset: raw.IndexOffset);
        }

        if (hasChildren || raw.IsContainer || raw.ArrayDimensions is { Count: > 0 })
        {
            return new AdsSymbolNode(
                resolved.SymbolPath, resolved.Name, raw.RawType, null,
                CanBind: false,
                RejectReason: hasChildren ? null : "该分组下没有可读取的子变量。",
                HasChildren: hasChildren,
                ArrayBounds: arrayBounds,
                IsSystem: resolved.IsSystem,
                Comment: raw.Comment,
                SourceIndexGroup: raw.IndexGroup,
                SourceIndexOffset: raw.IndexOffset,
                ChildCount: childCount,
                Truncated: truncated);
        }

        var mapping = AdsTypeMapper.Map(raw.RawType);
        return new AdsSymbolNode(
            resolved.SymbolPath,
            resolved.Name,
            mapping.Supported ? mapping.NormalizedRawType : raw.RawType,
            mapping.HmiType,
            CanBind: mapping.Supported,
            RejectReason: mapping.RejectReason,
            HasChildren: false,
            ArrayBounds: arrayBounds,
            IsSystem: resolved.IsSystem,
            IsBitString: mapping.IsBitString,
            StringLength: mapping.StringLength,
            Comment: raw.Comment,
            SourceIndexGroup: raw.IndexGroup,
            SourceIndexOffset: raw.IndexOffset);
    }

    private static LocatedNode? FindByPath(IReadOnlyList<AdsRawSymbol> roots, string targetPath)
    {
        var activeRefs = new HashSet<AdsRawSymbol>(ReferenceEqualityComparer.Instance);
        var activePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var root in roots)
        {
            var found = FindRecursive(ResolveRoot(root), targetPath, 0, activeRefs, activePaths);
            if (found is not null) return found;
        }
        return null;
    }

    private static LocatedNode? FindRecursive(
        ResolvedNode current,
        string targetPath,
        int depth,
        HashSet<AdsRawSymbol> activeRefs,
        HashSet<string> activePaths)
    {
        if (string.Equals(current.SymbolPath, targetPath, StringComparison.OrdinalIgnoreCase))
        {
            var refs = new HashSet<AdsRawSymbol>(activeRefs, ReferenceEqualityComparer.Instance) { current.Raw };
            var paths = new HashSet<string>(activePaths, StringComparer.OrdinalIgnoreCase);
            if (current.SymbolPath.Length > 0) paths.Add(current.SymbolPath);
            return new LocatedNode(current, refs, paths);
        }

        if (depth >= MaxRecursionDepth || current.Raw.IsRecursive || current.Raw.IsPointerOrReference)
            return null;

        if (activeRefs.Contains(current.Raw) || (current.SymbolPath.Length > 0 && activePaths.Contains(current.SymbolPath)))
            return null;

        activeRefs.Add(current.Raw);
        if (current.SymbolPath.Length > 0) activePaths.Add(current.SymbolPath);
        try
        {
            // Fast path: direct subscript resolution for template-backed arrays (e.g. MAIN.BigArr[5000].x).
            if (current.Raw.ArrayDimensions is { Count: > 0 } dims &&
                current.Raw.ArrayElementTemplate is { } template &&
                (current.Raw.Children is null || current.Raw.Children.Count == 0) &&
                targetPath.StartsWith(current.SymbolPath + "[", StringComparison.OrdinalIgnoreCase))
            {
                var closeBracket = targetPath.IndexOf(']', current.SymbolPath.Length + 1);
                if (closeBracket > current.SymbolPath.Length + 1 &&
                    (closeBracket + 1 == targetPath.Length || targetPath[closeBracket + 1] is '.' or '['))
                {
                    var subscriptSpan = targetPath.AsSpan(current.SymbolPath.Length + 1, closeBracket - current.SymbolPath.Length - 1);
                    if (TryParseMatchingSubscript(subscriptSpan, dims, out var canonicalSubscript))
                    {
                        var elementPath = $"{current.SymbolPath}[{canonicalSubscript}]";
                        var elementName = $"{current.Name}[{canonicalSubscript}]";
                        var normalizedTarget = closeBracket + 1 == targetPath.Length
                            ? elementPath
                            : elementPath + targetPath[(closeBracket + 1)..];
                        var elementNode = new ResolvedNode(template, elementPath, elementName, IsFromTemplate: true,
                            current.IsSystem || IsSystemSymbol(elementPath, elementName));
                        return FindRecursive(elementNode, normalizedTarget, depth + 1, activeRefs, activePaths);
                    }
                }
                return null;
            }

            if (current.Raw.Children is { Count: > 0 } children)
            {
                // First pass: prefer prefix-matching children for O(depth) lookup.
                foreach (var child in children)
                {
                    var resolved = ResolveChild(current, child);
                    if (string.Equals(resolved.SymbolPath, targetPath, StringComparison.OrdinalIgnoreCase))
                    {
                        var refs = new HashSet<AdsRawSymbol>(activeRefs, ReferenceEqualityComparer.Instance) { resolved.Raw };
                        var paths = new HashSet<string>(activePaths, StringComparer.OrdinalIgnoreCase);
                        if (resolved.SymbolPath.Length > 0) paths.Add(resolved.SymbolPath);
                        return new LocatedNode(resolved, refs, paths);
                    }

                    if (IsPathPrefix(targetPath, resolved.SymbolPath))
                    {
                        var nested = FindRecursive(resolved, targetPath, depth + 1, activeRefs, activePaths);
                        if (nested is not null) return nested;
                    }
                }

                // Fallback pass: support synthetic container hierarchies where child path does not share parent prefix.
                foreach (var child in children)
                {
                    var resolved = ResolveChild(current, child);
                    if (IsPathPrefix(targetPath, resolved.SymbolPath)) continue;
                    var nested = FindRecursive(resolved, targetPath, depth + 1, activeRefs, activePaths);
                    if (nested is not null) return nested;
                }
            }
        }
        finally
        {
            activeRefs.Remove(current.Raw);
            if (current.SymbolPath.Length > 0) activePaths.Remove(current.SymbolPath);
        }

        return null;
    }

    private static bool TryParseMatchingSubscript(
        ReadOnlySpan<char> subscript,
        IReadOnlyList<AdsArrayDimension> dims,
        out string canonical)
    {
        canonical = "";
        var parsed = new int[dims.Count];
        var dimIndex = 0;
        var pos = 0;

        while (pos <= subscript.Length)
        {
            var comma = subscript[pos..].IndexOf(',');
            var token = comma < 0 ? subscript[pos..] : subscript.Slice(pos, comma);
            token = token.Trim();

            if (dimIndex >= dims.Count || !int.TryParse(token, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value))
                return false;

            var dim = dims[dimIndex];
            if (dim.ElementCount <= 0 || value < dim.LowerBound || value > dim.UpperBound)
                return false;

            parsed[dimIndex++] = value;
            if (comma < 0) break;
            pos += comma + 1;
        }

        if (dimIndex != dims.Count) return false;
        canonical = string.Join(',', parsed.Select(v => v.ToString(CultureInfo.InvariantCulture)));
        return true;
    }

    private static bool IsPathPrefix(string fullPath, string candidatePrefix)
    {
        if (candidatePrefix.Length == 0 || fullPath.Length <= candidatePrefix.Length) return false;
        if (!fullPath.StartsWith(candidatePrefix, StringComparison.OrdinalIgnoreCase)) return false;
        var next = fullPath[candidatePrefix.Length];
        return next is '.' or '[';
    }

    private static ResolvedNode ResolveRoot(AdsRawSymbol raw)
    {
        var path = raw.SymbolPath;
        var name = string.IsNullOrEmpty(raw.Name) ? ExtractShortName(path) : raw.Name;
        return new ResolvedNode(raw, path, name, IsFromTemplate: false, IsSystemSymbol(path, name));
    }

    private static ResolvedNode ResolveChild(ResolvedNode parent, AdsRawSymbol child)
    {
        var name = string.IsNullOrEmpty(child.Name) ? ExtractShortName(child.SymbolPath) : child.Name;
        string path;
        if (parent.IsFromTemplate || string.IsNullOrEmpty(child.SymbolPath) ||
            string.Equals(child.SymbolPath, name, StringComparison.Ordinal))
        {
            path = string.IsNullOrEmpty(parent.SymbolPath)
                ? name
                : name.StartsWith('[') ? $"{parent.SymbolPath}{name}" : $"{parent.SymbolPath}.{name}";
        }
        else
        {
            path = child.SymbolPath;
        }

        var isSystem = parent.IsSystem || IsSystemSymbol(path, name);
        return new ResolvedNode(child, path, name, parent.IsFromTemplate, isSystem);
    }

    private static List<ResolvedNode> EnumerateDirectChildren(ResolvedNode parent, int limit, out bool truncated)
    {
        truncated = false;
        var raw = parent.Raw;

        if (raw.Children is { Count: > 0 } explicitChildren)
        {
            var count = Math.Min(explicitChildren.Count, limit);
            truncated = explicitChildren.Count > limit;
            var list = new List<ResolvedNode>(count);
            for (var i = 0; i < count; i++)
                list.Add(ResolveChild(parent, explicitChildren[i]));
            return list;
        }

        if (raw.ArrayDimensions is { Count: > 0 } && raw.ArrayElementTemplate is not null)
        {
            var total = ComputeArrayElementCount(raw);
            var take = (int)Math.Min(total, limit);
            truncated = total > limit;
            return EnumerateArrayElements(parent, take).ToList();
        }

        return [];
    }

    private static IEnumerable<ResolvedNode> EnumerateArrayElements(ResolvedNode parent, int take)
    {
        var dims = parent.Raw.ArrayDimensions!;
        var indices = dims.Select(d => d.LowerBound).ToArray();
        for (var item = 0; item < take; item++)
        {
            var idxText = FormatIndices(indices);
            var elementPath = $"{parent.SymbolPath}[{idxText}]";
            var elementName = $"{parent.Name}[{idxText}]";
            yield return new ResolvedNode(parent.Raw.ArrayElementTemplate!, elementPath, elementName,
                IsFromTemplate: true, parent.IsSystem || IsSystemSymbol(elementPath, elementName));

            // Advance the last dimension first. Test before incrementing to allow Int32.MaxValue.
            for (var d = dims.Count - 1; d >= 0; d--)
            {
                if (indices[d] < dims[d].UpperBound)
                {
                    indices[d]++;
                    break;
                }
                indices[d] = dims[d].LowerBound;
            }
        }
    }

    private static string FormatIndices(int[] indices)
    {
        if (indices.Length == 1) return indices[0].ToString(CultureInfo.InvariantCulture);
        return string.Join(',', indices.Select(i => i.ToString(CultureInfo.InvariantCulture)));
    }

    private static bool IsArrayNode(AdsRawSymbol raw) => raw.ArrayDimensions is { Count: > 0 };

    private static bool HasAnyChildren(AdsRawSymbol raw)
    {
        if (raw.Children is { Count: > 0 }) return true;
        if (raw.ArrayDimensions is { Count: > 0 } && raw.ArrayElementTemplate is not null && ComputeArrayElementCount(raw) > 0)
            return true;
        return false;
    }

    private static int CountDirectChildren(AdsRawSymbol raw)
    {
        if (raw.Children is { Count: > 0 }) return raw.Children.Count;
        if (raw.ArrayDimensions is { Count: > 0 } && raw.ArrayElementTemplate is not null)
        {
            var count = ComputeArrayElementCount(raw);
            return count >= int.MaxValue ? int.MaxValue : (int)count;
        }
        return 0;
    }

    private static long ComputeArrayElementCount(AdsRawSymbol raw)
    {
        if (raw.Children is { Count: > 0 }) return raw.Children.Count;
        if (raw.ArrayDimensions is not { Count: > 0 } dims) return 0;

        long total = 1;
        foreach (var dim in dims)
        {
            if (dim.ElementCount <= 0) return 0;
            if (total > int.MaxValue / dim.ElementCount) return int.MaxValue;
            total *= dim.ElementCount;
        }
        return total;
    }

    private static bool HasSystemSegment(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return false;
        foreach (var rawSegment in path.Split('.', StringSplitOptions.RemoveEmptyEntries))
        {
            var bracket = rawSegment.IndexOf('[');
            var segment = bracket >= 0 ? rawSegment[..bracket] : rawSegment;
            if (segment.Length == 0) continue;

            if (segment.StartsWith("__", StringComparison.Ordinal)) return true;
            foreach (var systemName in SystemSegments)
                if (string.Equals(segment, systemName, StringComparison.OrdinalIgnoreCase))
                    return true;
        }
        return false;
    }

    private static string ExtractShortName(string path)
    {
        if (string.IsNullOrEmpty(path)) return "";
        var dot = path.LastIndexOf('.');
        return dot >= 0 && dot < path.Length - 1 ? path[(dot + 1)..] : path;
    }

    private readonly record struct ResolvedNode(
        AdsRawSymbol Raw,
        string SymbolPath,
        string Name,
        bool IsFromTemplate,
        bool IsSystem);

    private readonly record struct LocatedNode(
        ResolvedNode Node,
        HashSet<AdsRawSymbol> AncestorRefs,
        HashSet<string> AncestorPaths);
}
