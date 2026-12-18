using System.Text;
using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class OfflineTmcTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    internal const string Example = """
        <TcModuleClass xmlns="urn:tc">
          <DataTypes>
            <DataType><Name>Number</Name><BaseType>lreal</BaseType></DataType>
            <DataType><Name>State</Name><BaseType>INT</BaseType><EnumInfo><Text>Run</Text><Enum>1</Enum></EnumInfo></DataType>
            <DataType><Name>ST_Cell</Name>
              <SubItem><Name>speed</Name><Type>Number</Type><Comment>  速度 [m/s]  </Comment></SubItem>
              <SubItem><Name>flags</Name><Type>WORD</Type><ArrayInfo><LBound>1</LBound><Elements>3</Elements></ArrayInfo></SubItem>
              <SubItem><Name>mode</Name><Type>State</Type></SubItem>
            </DataType>
            <DataType><Name>Matrix</Name><BaseType>ST_Cell</BaseType>
              <ArrayInfo><LBound>1</LBound><Elements>2</Elements></ArrayInfo>
              <ArrayInfo><LBound>-1</LBound><Elements>3</Elements></ArrayInfo>
            </DataType>
            <DataType><Name>FB_Drive</Name><SubItem><Name>cells</Name><Type>Matrix</Type></SubItem></DataType>
          </DataTypes>
          <Modules><Module><Name>Demo</Name><DataAreas>
            <DataArea><Symbol><Name>MAIN.axes.drive</Name><BaseType>FB_Drive</BaseType></Symbol></DataArea>
            <DataArea><Symbols>
              <Symbol><Name>MAIN.text</Name><BaseType>STRING(16)</BaseType><Comment>说明</Comment>
                <ArrayInfo><LBound>1</LBound><Elements>2</Elements></ArrayInfo></Symbol>
              <Symbol><Name>MAIN.count</Name><BaseType>ULINT</BaseType></Symbol>
              <Symbol><Name>MAIN.ref</Name><BaseType PointerTo="1">ST_Cell</BaseType></Symbol>
              <Symbol><Name>LREAL_CONST.DEFAULT</Name><BaseType>LREAL</BaseType></Symbol>
              <Symbol><Name>unqualified</Name><BaseType>BIT</BaseType></Symbol>
            </Symbols></DataArea>
          </DataAreas></Module></Modules>
        </TcModuleClass>
        """;

    [Fact]
    public void ExpandsTypeAndInstanceArraysWithRealParentsAndOriginalComments()
    {
        var result = Read(Example);
        Assert.True(result.Complete);
        Assert.Empty(result.Warnings);
        Assert.Equal("tmc", result.Origin);
        Assert.Equal("Demo", result.PlcProject);
        Assert.Null(result.SymbolVersion);

        var seen = new Dictionary<string, AdsSymbolNode>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in result.Nodes)
        {
            if (entry.ParentPath is { } parent) Assert.True(seen[parent].HasChildren);
            seen.Add(entry.Node.SymbolPath, entry.Node);
        }
        Assert.Equal(3, result.Nodes.Count(item => item.ParentPath is null));
        Assert.True(seen["unqualified"].CanBind);
        Assert.True(seen["LREAL_CONST.DEFAULT"].IsSystem);
        Assert.True(seen["LREAL_CONST.DEFAULT"].CanBind);
        Assert.Equal("说明", seen["MAIN.text[2]"].Comment);
        Assert.Equal(16, seen["MAIN.text[1]"].StringLength);
        Assert.False(seen["MAIN.count"].CanBind);
        Assert.NotNull(seen["MAIN.count"].RejectReason);
        Assert.False(seen["MAIN.ref.speed"].CanBind);
        Assert.False(seen["MAIN.ref.flags[3]"].CanBind);

        const string matrix = "MAIN.axes.drive.cells";
        Assert.Equal("[1..2,-1..1]", seen[matrix].ArrayBounds);
        Assert.Equal(6, seen[matrix].ChildCount);
        const string cell = matrix + "[2,1]";
        var speed = seen[cell + ".speed"];
        Assert.Equal("  速度 [m/s]  ", speed.Comment);
        Assert.Equal("LREAL", speed.RawType);
        Assert.Equal("float64", speed.HmiType);
        Assert.True(speed.CanBind);
        Assert.Equal("State", seen[cell + ".mode"].RawType);
        Assert.False(seen[cell + ".mode"].CanBind);
        Assert.Equal("[1..3]", seen[cell + ".flags"].ArrayBounds);
        Assert.True(seen[matrix + "[1,-1].flags[1]"].IsBitString);
        Assert.Equal(cell, Assert.Single(result.Nodes, n => n.Node == speed).ParentPath);
        Assert.DoesNotContain(matrix + "[0,0]", seen.Keys);
    }

    [Fact]
    public void BindableLeavesFitExistingAdsAddressesAndMissingStatusDoesNotChangeTheReadPlan()
    {
        using var fixture = new SampleProject();
        var snapshot = Read(Example);
        var tags = snapshot.Nodes.Select(n => n.Node).Where(n => n.CanBind && !n.IsSystem)
            .Select(n => new TagDefinition(n.SymbolPath, n.Name, n.HmiType!, "ro", "plc",
                Address: new(Ads: new(n.SymbolPath, n.RawType, n.StringLength)),
                SourceMeta: new(snapshot.Origin, n.SymbolPath, n.RawType, snapshot.PlcProject, n.Comment, Status: "active")))
            .ToArray();
        var existing = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", existing with
        {
            Devices = [.. existing.Devices, new("plc", "beckhoff-ads", true, Ads: new("local"))],
            Tags = [.. existing.Tags, .. tags]
        });
        // Only compile the plan in memory. No host, polling service or ADS client is started.
        fixture.Edit("project.json", p => p["dataSourceMode"] = "live");
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var targets = new AdsTargets("local:851");
        var before = new AdsPollingPlan(load.Snapshot!, targets);
        var device = Assert.Single(before.Devices);
        Assert.Equal(tags.Length, device.Points.Count);
        Assert.Contains(device.Points, p => p.SymbolPath == "MAIN.text[2]" && p.ReadByteLength == 17);
        Assert.Contains(device.Points, p => p.SymbolPath == "MAIN.axes.drive.cells[2,1].speed" && p.RawType == "LREAL");
        fixture.Edit("tags.json", c => c["tags"]!.AsArray()[^1]!["sourceMeta"]!["status"] = "missing");
        var after = new AdsPollingPlan(fixture.Snapshot(), targets, before);
        Assert.Same(device, Assert.Single(after.Devices));
        Assert.Equal(tags.Length, after.ContinuingTags(before).Count());
    }

    [Fact]
    public void RejectsAmbiguousOrMalformedDeclarationsAndUnsafeXml()
    {
        foreach (var xml in new[]
        {
            "<!DOCTYPE TcModuleClass [<!ENTITY test SYSTEM 'file:///forbidden'>]>" + Example,
            "<TcModuleClass><Modules/></TcModuleClass>",
            "<project/>", "<TcModuleClass>",
            Example.Replace("<Name>MAIN.count</Name>", "<Name>main.TEXT</Name>"),
            Example.Replace("<Name>MAIN.count</Name>", "<Name>MAIN..count</Name>"),
            Example.Replace("<Name>Number</Name>", "<Name>ST_CELL</Name>"),
            Example.Replace("<Type>Matrix</Type>", ""),
            Example.Replace("<BaseType>BIT</BaseType>", "<BaseType>BIT</BaseType><BaseType>BOOL</BaseType>"),
            Example.Replace("<DataTypes>", "<Ignored><Symbol/></Ignored><DataTypes>"),
            Example.Replace("<Elements>3</Elements>", "<Elements>0</Elements>"),
            Example.Replace("<LBound>1</LBound>", "<LBound>2147483647</LBound>"),
            Example.Replace("<LBound>-1</LBound>", "<LBound>?</LBound>"),
            Example.Replace("<Elements>3</Elements>", "<Elements>2147483647</Elements>"),
            Example.Replace("<Name>Demo</Name>", string.Concat(Enumerable.Repeat("<X>", 65)) +
                string.Concat(Enumerable.Repeat("</X>", 65)))
        })
            Assert.Throws<InvalidDataException>(() => Read(xml));
    }

    [Fact]
    public void PreservesPartialEvidenceWithoutClaimingACompleteTree()
    {
        var recursive = Read(Example.Replace("<Type>Matrix</Type>", "<Type>FB_Drive</Type>"));
        Assert.False(recursive.Complete);
        Assert.NotEmpty(recursive.Warnings);
        Assert.Contains(recursive.Nodes, n => n.Node.SymbolPath == "MAIN.axes.drive.cells" && !n.Node.CanBind);
        var missingType = Read(Example.Replace("<Type>Matrix</Type>", "<Type>MissingType</Type>"));
        Assert.False(missingType.Complete);
        Assert.NotEmpty(missingType.Warnings);
        Assert.Contains(missingType.Nodes, n => n.Node.RawType == "MissingType" && !n.Node.CanBind);
        Assert.Contains(missingType.Nodes, n => n.Node.SymbolPath == "MAIN.text[1]" && n.Node.CanBind);

        var incomplete = new OfflineSymbolSet("source", null, [new("flag", "flag", "BOOL")], false, ["缺少声明"]);
        var snapshot = AdsSymbolTreeBuilder.BuildSnapshot(incomplete, Ct);
        Assert.False(snapshot.Complete);
        Assert.Equal("缺少声明", Assert.Single(snapshot.Warnings));
    }

    [Fact]
    public void BoundsNestedExpansionAndRepeatedTextBeforeReturningAnyNodes()
    {
        var many = Example.Replace("<Elements>2</Elements>", "<Elements>1000</Elements>");
        Assert.Throws<InvalidDataException>(() => Read(many));
        var repeated = Example.Replace("<Elements>2</Elements>", "<Elements>100</Elements>")
            .Replace("速度 [m/s]", new string('a', 32_000));
        Assert.Throws<InvalidDataException>(() => Read(repeated));
        var boundary = Read(Example.Replace("<LBound>-1</LBound>", "<LBound>2147483645</LBound>"));
        Assert.Contains(boundary.Nodes, n => n.Node.SymbolPath == "MAIN.axes.drive.cells[2,2147483647].speed");
    }

    [Fact]
    public void HonorsCancellationDuringBothParsingAndTreeExpansion()
    {
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        var input = new OfflineInputFile("demo.tmc", Encoding.UTF8.GetBytes(Example));
        Assert.Throws<OperationCanceledException>(() => TmcSymbolParser.Parse(input, cancelled.Token));
        var source = TmcSymbolParser.Parse(input, Ct);
        Assert.Throws<OperationCanceledException>(() => AdsSymbolTreeBuilder.BuildSnapshot(source, cancelled.Token));
    }

    private static TwinCatSnapshot Read(string xml) =>
        AdsSymbolTreeBuilder.BuildSnapshot(TmcSymbolParser.Parse(new("demo.tmc", Encoding.UTF8.GetBytes(xml)), Ct), Ct);
}
