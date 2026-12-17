using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class AdsSymbolTreeBuilderTests
{
    [Fact]
    public void ExpandableGroupsStructsAndArraysHaveNoRejectionReason()
    {
        var trial = new AdsRawSymbol("HmiTrial", "HmiTrial", "", IsContainer: true, Children:
        [
            new AdsRawSymbol("HmiTrial.Axis", "Axis", "ST_Axis", IsContainer: true, Children:
            [
                new AdsRawSymbol("HmiTrial.Axis.Position", "Position", "LREAL")
            ]),
            new AdsRawSymbol("HmiTrial.Values", "Values", "ARRAY[1..2] OF REAL",
                ArrayDimensions: [new(1, 2)], ArrayElementTemplate: new("", "", "REAL"))
        ]);

        var root = Assert.Single(AdsSymbolTreeBuilder.Build([trial]).Nodes);
        var groups = AdsSymbolTreeBuilder.Build([trial], new AdsSymbolQuery(ParentPath: "HmiTrial"));
        Assert.Equal(2, groups.VisibleCount);
        Assert.All(groups.Nodes.Prepend(root), node =>
        {
            Assert.True(node.HasChildren);
            Assert.False(node.CanBind);
            Assert.Null(node.RejectReason);
        });
    }

    [Fact]
    public void CompilerGroupsAreCountedWhenHiddenAndVisibleOnRequest()
    {
        AdsRawSymbol[] roots =
        [
            new("TwinCAT_PreventOnlineChangeGvl", "TwinCAT_PreventOnlineChangeGvl", "", IsContainer: true),
            new("LREAL_CONST", "LREAL_CONST", "", IsContainer: true),
            new("LREAL_CONST_USER", "LREAL_CONST_USER", "LREAL")
        ];
        var filtered = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ExcludeSystemVars: true));
        Assert.Equal(2, filtered.SystemHiddenCount);
        Assert.Equal("LREAL_CONST_USER", Assert.Single(filtered.Nodes).SymbolPath);

        var all = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ExcludeSystemVars: false));
        Assert.Equal(0, all.SystemHiddenCount);
        Assert.Equal(3, all.VisibleCount);
        Assert.Contains(all.Nodes, node => node.SymbolPath == "TwinCAT_PreventOnlineChangeGvl" && node.IsSystem);
        Assert.Contains(all.Nodes, node => node.SymbolPath == "LREAL_CONST" && node.IsSystem);
    }

    [Fact]
    public void SupportsDeeplyNestedSixPlusLevelStructsAndFunctionBlocks()
    {
        var leaf = new AdsRawSymbol(
            "MAIN.PoseObserver_1.Stage1.Stage2.Stage3.Stage4.Stage5.fEstimate",
            "fEstimate",
            "LREAL",
            Comment: "6th-level pose estimate",
            IndexGroup: 0x4020,
            IndexOffset: 128);

        var root = new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
        [
            new AdsRawSymbol("MAIN.PoseObserver_1", "PoseObserver_1", "FB_PoseObserver", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.PoseObserver_1.Stage1", "Stage1", "ST_Stage1", IsContainer: true, Children:
                [
                    new AdsRawSymbol("MAIN.PoseObserver_1.Stage1.Stage2", "Stage2", "ST_Stage2", IsContainer: true, Children:
                    [
                        new AdsRawSymbol("MAIN.PoseObserver_1.Stage1.Stage2.Stage3", "Stage3", "ST_Stage3", IsContainer: true, Children:
                        [
                            new AdsRawSymbol("MAIN.PoseObserver_1.Stage1.Stage2.Stage3.Stage4", "Stage4", "ST_Stage4", IsContainer: true, Children:
                            [
                                new AdsRawSymbol("MAIN.PoseObserver_1.Stage1.Stage2.Stage3.Stage4.Stage5", "Stage5", "ST_Stage5", IsContainer: true, Children: [leaf])
                            ])
                        ])
                    ])
                ])
            ])
        ]);

        var level1 = AdsSymbolTreeBuilder.Build([root], new AdsSymbolQuery(ParentPath: "MAIN"));
        var observer = Assert.Single(level1.Nodes);
        Assert.False(observer.CanBind);
        Assert.True(observer.HasChildren);
        Assert.Equal("MAIN.PoseObserver_1", observer.SymbolPath);

        var deepest = AdsSymbolTreeBuilder.Build(
            [root],
            new AdsSymbolQuery(ParentPath: "MAIN.PoseObserver_1.Stage1.Stage2.Stage3.Stage4.Stage5"));
        var leafNode = Assert.Single(deepest.Nodes);
        Assert.True(leafNode.CanBind);
        Assert.False(leafNode.HasChildren);
        Assert.Equal("LREAL", leafNode.RawType);
        Assert.Equal("float64", leafNode.HmiType);
        Assert.Equal("6th-level pose estimate", leafNode.Comment);
        Assert.Equal(0x4020u, leafNode.SourceIndexGroup);
        Assert.Equal(128u, leafNode.SourceIndexOffset);

        var flattened = AdsSymbolTreeBuilder.FlattenBindableLeaves([root]);
        var flatLeaf = Assert.Single(flattened);
        Assert.Equal(leaf.SymbolPath, flatLeaf.SymbolPath);
    }

    [Fact]
    public void PreservesQualifiedOnlyGvlNamespaceAndMetadata()
    {
        var roots = new[]
        {
            new AdsRawSymbol("GVL_Drive", "GVL_Drive", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("GVL_Drive.SpeedRef", "SpeedRef", "LREAL", Comment: "Speed setpoint"),
                new AdsRawSymbol("GVL_Drive.StatusWord", "StatusWord", "WORD", Comment: "Drive status bitmask"),
                new AdsRawSymbol("GVL_Drive.StationName", "StationName", "STRING(64)")
            ])
        };

        var rootView = AdsSymbolTreeBuilder.Build(roots);
        var gvl = Assert.Single(rootView.Nodes);
        Assert.Equal("GVL_Drive", gvl.SymbolPath);
        Assert.False(gvl.CanBind);
        Assert.True(gvl.HasChildren);
        Assert.Equal(3, gvl.ChildCount);

        var children = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "GVL_Drive"));
        Assert.Equal(3, children.VisibleCount);
        Assert.Equal(3, children.BindableCount);
        Assert.Contains(children.Nodes, n => n.SymbolPath == "GVL_Drive.SpeedRef" && n.HmiType == "float64" && !n.IsBitString);
        Assert.Contains(children.Nodes, n => n.SymbolPath == "GVL_Drive.StatusWord" && n.HmiType == "uint16" && n.IsBitString);
        Assert.Contains(children.Nodes, n => n.SymbolPath == "GVL_Drive.StationName" && n.HmiType == "string" && n.StringLength == 64);
    }

    [Fact]
    public void SupportsOneBasedAndMultiDimensionalArraysAndNestedStructArrays()
    {
        var matrixTemplate = new AdsRawSymbol("", "", "REAL");
        var structTemplate = new AdsRawSymbol("", "", "ST_Axis", IsContainer: true, Children:
        [
            new AdsRawSymbol("fPos", "fPos", "LREAL"),
            new AdsRawSymbol("Mat", "Mat", "ARRAY[1..2,1..3] OF REAL",
                ArrayDimensions: [new(1, 2), new(1, 3)],
                ArrayElementTemplate: matrixTemplate,
                IsContainer: true)
        ]);

        var roots = new[]
        {
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.arr", "arr", "ARRAY[1..3] OF INT",
                    ArrayDimensions: [new(1, 3)],
                    ArrayElementTemplate: new AdsRawSymbol("", "", "INT"),
                    IsContainer: true),
                new AdsRawSymbol("MAIN.mat", "mat", "ARRAY[1..2,1..3] OF REAL",
                    ArrayDimensions: [new(1, 2), new(1, 3)],
                    ArrayElementTemplate: matrixTemplate,
                    IsContainer: true),
                new AdsRawSymbol("MAIN.Axes", "Axes", "ARRAY[1..2] OF ST_Axis",
                    ArrayDimensions: [new(1, 2)],
                    ArrayElementTemplate: structTemplate,
                    IsContainer: true),
                new AdsRawSymbol("MAIN.Jagged", "Jagged", "ARRAY[1..2] OF ARRAY[1..2] OF BOOL",
                    ArrayDimensions: [new(1, 2)],
                    ArrayElementTemplate: new AdsRawSymbol("", "", "ARRAY[1..2] OF BOOL",
                        ArrayDimensions: [new(1, 2)],
                        ArrayElementTemplate: new AdsRawSymbol("", "", "BOOL"),
                        IsContainer: true),
                    IsContainer: true)
            ])
        };

        var mainLevel = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN"));
        var arrNode = Assert.Single(mainLevel.Nodes, n => n.SymbolPath == "MAIN.arr");
        Assert.False(arrNode.CanBind);
        Assert.True(arrNode.HasChildren);
        Assert.Equal("[1..3]", arrNode.ArrayBounds);
        Assert.Equal(3, arrNode.ChildCount);

        var arrItems = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.arr"));
        Assert.Equal(["MAIN.arr[1]", "MAIN.arr[2]", "MAIN.arr[3]"], arrItems.Nodes.Select(n => n.SymbolPath).ToArray());
        Assert.All(arrItems.Nodes, n =>
        {
            Assert.True(n.CanBind);
            Assert.Equal("int16", n.HmiType);
        });

        var matNode = Assert.Single(mainLevel.Nodes, n => n.SymbolPath == "MAIN.mat");
        Assert.Equal("[1..2,1..3]", matNode.ArrayBounds);
        Assert.Equal(6, matNode.ChildCount);

        var matItems = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.mat"));
        Assert.Equal(
            ["MAIN.mat[1,1]", "MAIN.mat[1,2]", "MAIN.mat[1,3]", "MAIN.mat[2,1]", "MAIN.mat[2,2]", "MAIN.mat[2,3]"],
            matItems.Nodes.Select(n => n.SymbolPath).ToArray());

        // Drill into template-backed array of structs -> nested 2D array -> direct element
        var axis2 = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.Axes[2]"));
        Assert.Equal(["MAIN.Axes[2].fPos", "MAIN.Axes[2].Mat"], axis2.Nodes.Select(n => n.SymbolPath).ToArray());

        var axis2Mat = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.Axes[2].Mat"));
        Assert.Contains(axis2Mat.Nodes, n => n.SymbolPath == "MAIN.Axes[2].Mat[1,2]" && n.CanBind && n.HmiType == "float32");

        // Jagged array lookup
        var jagged1 = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.Jagged[1]"));
        Assert.Equal(["MAIN.Jagged[1][1]", "MAIN.Jagged[1][2]"], jagged1.Nodes.Select(n => n.SymbolPath).ToArray());

        // Out-of-bounds subscript returns empty safely
        var outOfBounds = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.Axes[3]"));
        Assert.Empty(outOfBounds.Nodes);
    }

    [Fact]
    public void LargeArrayRespectsLazyLoadCapAndFastPathSubscriptResolution()
    {
        var bigElementTemplate = new AdsRawSymbol("", "", "ST_Sample", IsContainer: true, Children:
        [
            new AdsRawSymbol("Val", "Val", "REAL")
        ]);
        var roots = new[]
        {
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.BigBuf", "BigBuf", "ARRAY[1..5000] OF ST_Sample",
                    ArrayDimensions: [new(1, 5000)],
                    ArrayElementTemplate: bigElementTemplate,
                    IsContainer: true)
            ])
        };

        var mainChildren = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN"));
        var bigBuf = Assert.Single(mainChildren.Nodes);
        Assert.True(bigBuf.Truncated);
        Assert.Equal(5000, bigBuf.ChildCount);

        // Lazy expand without ExpandArrays stops at MaxArrayExpand (default 100)
        var capped = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.BigBuf"));
        Assert.Equal(5000, capped.TotalCount);
        Assert.Equal(100, capped.VisibleCount);
        Assert.True(capped.Truncated);
        Assert.Equal("MAIN.BigBuf[1]", capped.Nodes[0].SymbolPath);
        Assert.Equal("MAIN.BigBuf[100]", capped.Nodes[^1].SymbolPath);

        // Explicit ExpandArrays=true honors MaxNodes
        var expanded = AdsSymbolTreeBuilder.Build(
            roots,
            new AdsSymbolQuery(ParentPath: "MAIN.BigBuf", ExpandArrays: true, MaxNodes: 300));
        Assert.Equal(300, expanded.VisibleCount);
        Assert.True(expanded.Truncated);
        Assert.Equal("MAIN.BigBuf[300]", expanded.Nodes[^1].SymbolPath);

        // Fast-path subscript resolution works even beyond MaxArrayExpand
        var direct = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.BigBuf[4200]"));
        var val = Assert.Single(direct.Nodes);
        Assert.Equal("MAIN.BigBuf[4200].Val", val.SymbolPath);
        Assert.True(val.CanBind);
        Assert.Equal("float32", val.HmiType);
    }

    [Fact]
    public void ProtectsAgainstCyclesAndPointersWithoutInfiniteRecursion()
    {
        var cycleChildren = new List<AdsRawSymbol>();
        var nodeA = new AdsRawSymbol("MAIN.NodeA", "NodeA", "ST_Node", Children: cycleChildren, IsContainer: true);
        var nodeB = new AdsRawSymbol("MAIN.NodeA.Next", "Next", "ST_Node", Children: [nodeA], IsContainer: true);
        cycleChildren.Add(nodeB);

        var roots = new[]
        {
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                nodeA,
                new AdsRawSymbol("MAIN.pDrive", "pDrive", "POINTER TO ST_Drive", IsPointerOrReference: true),
                new AdsRawSymbol("MAIN.SelfRef", "SelfRef", "ST_Self", IsContainer: true, IsRecursive: true),
                new AdsRawSymbol("MAIN.OkVal", "OkVal", "DINT")
            ])
        };

        var main = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN"));
        var ptr = Assert.Single(main.Nodes, n => n.SymbolPath == "MAIN.pDrive");
        Assert.False(ptr.CanBind);
        Assert.False(ptr.HasChildren);
        Assert.Contains("指针", ptr.RejectReason);

        var recursive = Assert.Single(main.Nodes, n => n.SymbolPath == "MAIN.SelfRef");
        Assert.False(recursive.CanBind);
        Assert.False(recursive.HasChildren);
        Assert.Contains("递归", recursive.RejectReason);

        // Expanding MAIN.NodeA.Next detects ancestor cycle back to nodeA
        var nextChildren = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.NodeA.Next"));
        var backRef = Assert.Single(nextChildren.Nodes);
        Assert.False(backRef.CanBind);
        Assert.False(backRef.HasChildren);
        Assert.Contains("递归", backRef.RejectReason);

        // Search and FlattenBindableLeaves both terminate and return valid leaves
        var search = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(Search: "Node"));
        Assert.NotEmpty(search.Nodes);

        var leaves = AdsSymbolTreeBuilder.FlattenBindableLeaves(roots);
        var okLeaf = Assert.Single(leaves);
        Assert.Equal("MAIN.OkVal", okLeaf.SymbolPath);
    }

    [Fact]
    public void FiltersAndCountsSystemVariablesWhileKeepingUserVariables()
    {
        var roots = new[]
        {
            new AdsRawSymbol("TwinCAT_SystemInfoVarList", "TwinCAT_SystemInfoVarList", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("TwinCAT_SystemInfoVarList._TaskInfo", "_TaskInfo", "ARRAY[1..1] OF PlcTaskSystemInfo", IsContainer: true)
            ]),
            new AdsRawSymbol("__System", "__System", "", IsContainer: true),
            new AdsRawSymbol("Global_Version", "Global_Version", "", IsContainer: true),
            new AdsRawSymbol("_TaskInfo[1]", "_TaskInfo[1]", "PlcTaskSystemInfo", IsContainer: true),
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.fbAxis", "fbAxis", "FB_Axis", IsContainer: true, Children:
                [
                    new AdsRawSymbol("MAIN.fbAxis.__VTABLE", "__VTABLE", "DWORD"),
                    new AdsRawSymbol("MAIN.fbAxis.fPos", "fPos", "LREAL")
                ]),
                new AdsRawSymbol("MAIN._userCounter", "_userCounter", "UDINT")
            ])
        };

        var filteredRoot = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ExcludeSystemVars: true));
        Assert.Equal(5, filteredRoot.TotalCount);
        Assert.Equal(1, filteredRoot.VisibleCount);
        Assert.Equal(4, filteredRoot.SystemHiddenCount);
        Assert.Equal("MAIN", Assert.Single(filteredRoot.Nodes).SymbolPath);

        var unfilteredRoot = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ExcludeSystemVars: false));
        Assert.Equal(5, unfilteredRoot.VisibleCount);
        Assert.Equal(0, unfilteredRoot.SystemHiddenCount);
        Assert.Equal(4, unfilteredRoot.Nodes.Count(n => n.IsSystem));
        Assert.Single(unfilteredRoot.Nodes, n => !n.IsSystem);

        // Nested __VTABLE inside user FB is filtered, while single-underscore user var stays visible
        var fbFiltered = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN.fbAxis", ExcludeSystemVars: true));
        Assert.Equal(2, fbFiltered.TotalCount);
        Assert.Equal(1, fbFiltered.SystemHiddenCount);
        Assert.Equal("MAIN.fbAxis.fPos", Assert.Single(fbFiltered.Nodes).SymbolPath);

        var mainChildren = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "MAIN", ExcludeSystemVars: true));
        Assert.Contains(mainChildren.Nodes, n => n.SymbolPath == "MAIN._userCounter" && !n.IsSystem && n.CanBind);
    }

    [Theory]
    [InlineData("\uFEFF")]
    [InlineData("\u0085")]
    public void BlankBomOrNelParentPathAndSearchBehaveAsUnset(string blank)
    {
        var roots = new[]
        {
            new AdsRawSymbol("GVL", "GVL", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("GVL.Temp", "Temp", "LREAL"),
                new AdsRawSymbol("GVL.Flag", "Flag", "BOOL")
            ]),
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.Value", "Value", "DINT")
            ])
        };

        var baseline = AdsSymbolTreeBuilder.Build(roots);
        Assert.Null(baseline.ParentPath);
        Assert.Equal(["GVL", "MAIN"], baseline.Nodes.Select(node => node.SymbolPath).ToArray());

        var byParent = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: blank));
        Assert.Null(byParent.ParentPath);
        Assert.Equal(baseline.Nodes.Select(node => node.SymbolPath), byParent.Nodes.Select(node => node.SymbolPath));
        Assert.Equal(baseline.TotalCount, byParent.TotalCount);
        Assert.Equal(baseline.VisibleCount, byParent.VisibleCount);

        var bySearch = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(Search: blank));
        Assert.Equal(baseline.Nodes.Select(node => node.SymbolPath), bySearch.Nodes.Select(node => node.SymbolPath));
        Assert.Equal(baseline.TotalCount, bySearch.TotalCount);
        Assert.Equal(baseline.VisibleCount, bySearch.VisibleCount);
    }

    [Fact]
    public void TrimsBomAndNelPaddingFromParentPathAndSearch()
    {
        var roots = new[]
        {
            new AdsRawSymbol("GVL", "GVL", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("GVL.Temp", "Temp", "LREAL"),
                new AdsRawSymbol("GVL.Flag", "Flag", "BOOL")
            ]),
            new AdsRawSymbol("MAIN", "MAIN", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("MAIN.Value", "Value", "DINT")
            ])
        };

        var parent = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(ParentPath: "\uFEFF\u0085 GVL \u0085\uFEFF"));
        Assert.Equal("GVL", parent.ParentPath);
        Assert.Equal(["GVL.Temp", "GVL.Flag"], parent.Nodes.Select(node => node.SymbolPath).ToArray());

        var search = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(Search: "\uFEFF\u0085 temp \u0085\uFEFF"));
        var match = Assert.Single(search.Nodes);
        Assert.Equal("GVL.Temp", match.SymbolPath);
    }

    [Fact]
    public void SearchesByPathOrRawTypeAndExplicitlyRejects64BitAndCompositeTypes()
    {
        var roots = new[]
        {
            new AdsRawSymbol("GVL", "GVL", "", IsContainer: true, Children:
            [
                new AdsRawSymbol("GVL.Temp", "Temp", "LREAL"),
                new AdsRawSymbol("GVL.Timestamp64", "Timestamp64", "LINT"),
                new AdsRawSymbol("GVL.Counter64", "Counter64", "ULINT"),
                new AdsRawSymbol("GVL.Mask64", "Mask64", "LWORD"),
                new AdsRawSymbol("GVL.Delay", "Delay", "TIME"),
                new AdsRawSymbol("GVL.EmptyStruct", "EmptyStruct", "ST_Empty", IsContainer: true),
                new AdsRawSymbol("GVL.WideText", "WideText", "WSTRING(32)"),
                new AdsRawSymbol("GVL.Status", "Status", "BOOL")
            ])
        };

        var gvl = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(ParentPath: "GVL"));
        Assert.Equal(8, gvl.VisibleCount);
        Assert.Equal(2, gvl.BindableCount); // Temp (LREAL) and Status (BOOL)

        foreach (var unsupported64 in new[] { "GVL.Timestamp64", "GVL.Counter64", "GVL.Mask64" })
        {
            var node = Assert.Single(gvl.Nodes, n => n.SymbolPath == unsupported64);
            Assert.False(node.CanBind);
            Assert.Null(node.HmiType);
            Assert.Contains("53", node.RejectReason);
        }

        var emptyStruct = Assert.Single(gvl.Nodes, n => n.SymbolPath == "GVL.EmptyStruct");
        Assert.False(emptyStruct.CanBind);
        Assert.Null(emptyStruct.HmiType);
        Assert.Equal("该分组下没有可读取的子变量。", emptyStruct.RejectReason);

        var delay = Assert.Single(gvl.Nodes, n => n.SymbolPath == "GVL.Delay");
        Assert.False(delay.CanBind);
        Assert.Contains("TIME", delay.RejectReason);

        // Search by symbol path (case-insensitive)
        var byPath = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(Search: "temp"));
        var tempMatch = Assert.Single(byPath.Nodes);
        Assert.Equal("GVL.Temp", tempMatch.SymbolPath);
        Assert.True(tempMatch.CanBind);

        // Search by rawType
        var byType = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(Search: "ulint"));
        var ulintMatch = Assert.Single(byType.Nodes);
        Assert.Equal("GVL.Counter64", ulintMatch.SymbolPath);
        Assert.False(ulintMatch.CanBind);

        // MaxNodes truncation in search
        var cappedSearch = AdsSymbolTreeBuilder.Build(roots, new AdsSymbolQuery(Search: "GVL.", MaxNodes: 3));
        Assert.Equal(8, cappedSearch.TotalCount);
        Assert.Equal(3, cappedSearch.VisibleCount);
        Assert.True(cappedSearch.Truncated);
    }
}
