using System.Text;
using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed partial class OfflineSourceTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static OfflineInputFile Upload(string path, string content) => new(path, Encoding.UTF8.GetBytes(content));
    private static OfflineInputFile Gvl(string declaration, string path = "Group.TcGVL", string name = "Group") =>
        Upload(path, $"""
            <TcPlcObject><GVL Name="{name}"><Declaration><![CDATA[
            VAR_GLOBAL
            {declaration}
            END_VAR
            ]]></Declaration></GVL></TcPlcObject>
            """);

    private static OfflineInputFile Dut(string name, string body) =>
        Upload(name + ".TcDUT", $"""
            <TcPlcObject><DUT Name="{name}"><Declaration><![CDATA[
            TYPE {name} : {body} END_TYPE
            ]]></Declaration></DUT></TcPlcObject>
            """);

    private static OfflineInputFile Pou(string name, string declaration) =>
        Upload(name + ".TcPOU", $"""
            <TcPlcObject><POU Name="{name}"><Declaration><![CDATA[{declaration}]]></Declaration>
              <Implementation><ST>VAR fake : BOOL; END_VAR</ST></Implementation>
            </POU></TcPlcObject>
            """);

    private static OfflineSymbolSet Parse(params OfflineInputFile[] files) => OfflineSourceParser.Parse(files, Ct);

    private static Dictionary<string, AdsSymbolNode> Nodes(OfflineSymbolSet set)
    {
        var snapshot = AdsSymbolTreeBuilder.BuildSnapshot(set, Ct);
        var nodes = new Dictionary<string, AdsSymbolNode>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in snapshot.Nodes)
        {
            if (entry.ParentPath != null) Assert.True(nodes.ContainsKey(entry.ParentPath));
            nodes.Add(entry.Node.SymbolPath, entry.Node);
        }
        return nodes;
    }

    [Fact]
    public void ResolvesIncludedDeclarationsRelativeToProjectAndPreservesRealIndices()
    {
        var set = Parse(
            Gvl("fake : INT;", "Workspace/Unused.TcGVL", "Unused"),
            Gvl("unused : INT;", "Workspace/Old.TcGVL", "Legacy"),
            Upload("Workspace/Demo.plcproj", """
                <Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
                  <PropertyGroup><Name>Bench</Name></PropertyGroup>
                  <ItemGroup>
                    <Compile Include=".\程序\MAIN.TcPOU"/>
                    <Compile Include="IO/Pump.TcPOU"/>
                    <Compile Include="Types\Signal.TcDUT"/>
                    <Compile Include="Types\Rows.TcDUT"/>
                    <Compile Include="Old.TcGVL"><ExcludeFromBuild>true</ExcludeFromBuild></Compile>
                    <Compile Include="MainTask.TcTTO"/>
                  </ItemGroup>
                </Project>
                """),
            Pou("MAIN", "PROGRAM MAIN VAR motor : Pump; END_VAR") with { Path = "Workspace/程序/main.TcPOU" },
            Pou("Pump", """
                FUNCTION_BLOCK Pump
                VAR_INPUT start, stop : BOOL; END_VAR
                VAR_OUTPUT values : Rows; END_VAR
                VAR internalValue : WORD; END_VAR
                VAR_TEMP temporary : REAL; END_VAR
                """) with { Path = "Workspace/IO/Pump.TcPOU" },
            Dut("Rows", "ARRAY [1..2, 0..1]OF Signal;") with { Path = "Workspace/Types/Rows.TcDUT" },
            Dut("Signal", """
                STRUCT
                    Value : LREAL := 0; // 温度 [℃]
                    Labels : ARRAY [-1..0] OF STRING(12);
                END_STRUCT
                """) with { Path = "Workspace/Types/Signal.TcDUT" });

        Assert.Equal("source", set.Origin);
        Assert.Equal("Bench", set.PlcProject);
        Assert.False(set.Complete);
        Assert.Equal("MAIN", Assert.Single(set.Roots).SymbolPath);
        var nodes = Nodes(set);
        Assert.Equal("[1..2,0..1]", nodes["MAIN.motor.values"].ArrayBounds);
        Assert.Equal("温度 [℃]", nodes["MAIN.motor.values[1,0].Value"].Comment);
        Assert.Equal("float64", nodes["MAIN.motor.values[2,1].Value"].HmiType);
        Assert.Equal(12, nodes["MAIN.motor.values[2,0].Labels[-1]"].StringLength);
        Assert.True(nodes["MAIN.motor.values[1,1].Labels[0]"].CanBind);
        Assert.True(nodes["MAIN.motor.start"].CanBind);
        Assert.True(nodes["MAIN.motor.stop"].CanBind);
        Assert.Equal("WORD", nodes["MAIN.motor.internalValue"].RawType);
        Assert.DoesNotContain("MAIN.motor.temporary", nodes.Keys);
        Assert.Equal(15, nodes.Values.Count(n => n.CanBind));
    }

    [Fact]
    public void ReadsQualifiedGlobalsAndIgnoresCommentedCodeAndQuotedDelimiters()
    {
        var set = Parse(Upload("Globals.TcGVL", """
            <TcPlcObject><GVL Name="Line"><Declaration><![CDATA[
            {attribute 'qualified_only'}
            VAR_GLOBAL
              (* disabled : INT; (* inner *) stillDisabled : BOOL; *)
              // another : WORD;
              run AT%Q* : BOOL; (* 运行 / Run *)
              counter AT %MW12 : UDINT;
              // 速度
              // Speed
              speed : REAL := 1.0; (* rpm *)
              title : STRING(35) := 'END_VAR; $' // ignored (* text *)'; // 名称
              pairs : ARRAY[0..1] OF INT := [1,2]; // 编号
            END_VAR
            VAR_GLOBAL CONSTANT hidden : BOOL; END_VAR
            ]]></Declaration></GVL></TcPlcObject>
            """));

        Assert.False(set.Complete);
        Assert.Null(set.PlcProject);
        var nodes = Nodes(set);
        Assert.Equal("运行 / Run", nodes["Line.run"].Comment);
        Assert.Null(nodes["Line.counter"].Comment);
        Assert.Null(nodes["Line.counter"].SourceIndexOffset);
        Assert.Equal("速度\nSpeed\nrpm", nodes["Line.speed"].Comment);
        Assert.Equal("名称", nodes["Line.title"].Comment);
        Assert.Equal("编号", nodes["Line.pairs[0]"].Comment);
        Assert.Equal(6, nodes.Values.Count(n => n.CanBind));
    }

    [Fact]
    public void ResolvesCrossFileTypesWithoutManifestAndReportsUnknownsAndCycles()
    {
        var set = Parse(Gvl("p : First; ok : BOOL;"),
            Dut("Second", "STRUCT previous : First; v : REAL; END_STRUCT"),
            Dut("First", "STRUCT item : Second; missing : Unresolved; addr : POINTER TO REAL; END_STRUCT"));
        var nodes = Nodes(set);
        Assert.False(set.Complete);
        Assert.Contains(set.Warnings, w => w.Contains("递归"));
        Assert.Contains(set.Warnings, w => w.Contains("Unresolved"));
        Assert.False(nodes["Group.p.item.previous"].CanBind);
        Assert.False(nodes["Group.p.missing"].CanBind);
        Assert.Equal("Unresolved", nodes["Group.p.missing"].RawType);
        Assert.False(nodes["Group.p.addr"].CanBind);
        Assert.True(nodes["Group.p.item.v"].CanBind);
        Assert.True(nodes["Group.ok"].CanBind);
    }

    [Fact]
    public void DefinitionsAloneNeverCreateAddresses()
    {
        foreach (var definition in new[]
        {
            Dut("Point", "STRUCT v : REAL; END_STRUCT"),
            Pou("Unit", "FUNCTION_BLOCK Unit VAR_INPUT v : REAL; END_VAR"),
            Pou("Calc", "FUNCTION Calc : REAL VAR_INPUT v : REAL; END_VAR")
        })
        {
            var set = Parse(definition);
            Assert.False(set.Complete);
            Assert.NotEmpty(set.Warnings);
            Assert.Empty(set.Roots);
        }
        var main = Parse(Pou("Main", "PROGRAM Main VAR x : LREAL; END_VAR"));
        Assert.True(Nodes(main)["Main.x"].CanBind);
    }

    [Theory]
    [InlineData("../Group.TcGVL")]
    [InlineData("a/../../Group.TcGVL")]
    [InlineData(@"..\Group.TcGVL")]
    [InlineData(@"D:\Group.TcGVL")]
    [InlineData("//host/share/Group.TcGVL")]
    [InlineData("/Group.TcGVL")]
    [InlineData("a//Group.TcGVL")]
    [InlineData("a/%2e%2e/Group.TcGVL")]
    [InlineData("x:Group.TcGVL")]
    [InlineData("*.TcGVL")]
    [InlineData("group.cs")]
    public void RefusesInvalidNamesInUploadsAndManifest(string path)
    {
        Assert.Throws<InvalidDataException>(() => Parse(Gvl("v : INT;", path)));
        Assert.Throws<InvalidDataException>(() => Parse(Gvl("v : INT;"), Manifest(path)));
    }

    private static OfflineInputFile Manifest(string path) => Upload("App.plcproj",
        $"""<Project><ItemGroup><Compile Include="{path}"/></ItemGroup></Project>""");

    [Fact]
    public void NeverSearchesByBaseNameAndRejectsDuplicateOrAmbiguousInputs()
    {
        var group = Gvl("a : BOOL;");
        Assert.Throws<InvalidDataException>(() => Parse(group, Manifest("sub/Group.TcGVL")));
        Assert.Throws<InvalidDataException>(() => Parse(group, group with { Path = "group.TCGVL" }));
        Assert.Throws<InvalidDataException>(() => Parse(group, group with { Path = "other.TcGVL" }));
        Assert.Throws<InvalidDataException>(() => Parse(group, Manifest("Group.TcGVL"), Manifest("Group.TcGVL") with { Path = "Two.plcproj" }));
        Assert.Throws<InvalidDataException>(() => Parse(group, Upload("a.xml", "<project/>")));
        Assert.Throws<InvalidDataException>(() => Parse(Gvl("a : INT; A : BOOL;")));
        Assert.Throws<InvalidDataException>(() => Parse(group, Dut("Pair", "INT;"), Dut("pair", "BOOL;") with { Path = "b.TcDUT" }));
        Assert.Throws<InvalidDataException>(() => Parse(group, Upload("app.plcproj", """
            <Project><ItemGroup><Compile Include="Group.TcGVL"/><Compile Include="GROUP.tcGVL"/></ItemGroup></Project>
            """)));
        Assert.Throws<InvalidDataException>(() => Parse(Gvl("(* not closed")));
        Assert.Throws<InvalidDataException>(() => Parse(Gvl("{IF DEFINED(TEST)} v : BOOL; {END_IF}")));
    }

    [Theory]
    [InlineData("ARRAY [1..0] OF INT")]
    [InlineData("ARRAY [0..2147483647] OF BOOL")]
    [InlineData("ARRAY [-2147483648..2147483647] OF REAL")]
    [InlineData("ARRAY [0..99,0..100] OF INT")]
    [InlineData("ARRAY [1..200] OF ARRAY [1..200] OF INT")]
    [InlineData("ARRAY [1..Count] OF INT")]
    public void RejectsInvalidOrExcessiveExpansion(string type) =>
        Assert.Throws<InvalidDataException>(() => Parse(Gvl($"items : {type};")));

    [Fact]
    public void LimitsNestedTypesAndPreservesCancellation()
    {
        var chain = Enumerable.Range(0, 40).Select(i => Dut($"T{i}", $"STRUCT next : T{i + 1}; END_STRUCT"));
        Assert.Throws<InvalidDataException>(() => Parse([Gvl("x : T0;"), .. chain]));
        Assert.Throws<OperationCanceledException>(() => OfflineSourceParser.Parse([Gvl("x : BOOL;")], new CancellationToken(true)));
    }

    [Theory]
    [InlineData("Bad.TcGVL")]
    [InlineData("Bad.plcproj")]
    [InlineData("Bad.xml")]
    [InlineData("Bad.tpy")]
    public void RejectsDtdBeforeInspectingDeclarations(string file)
    {
        var invalid = Upload(file, """
            <!DOCTYPE project [<!ENTITY test SYSTEM "file:///invalid/forbidden">]>
            <project>&test;</project>
            """);
        var error = Assert.Throws<InvalidDataException>(() => Parse(invalid));
        Assert.Contains("DTD", error.Message);
    }
}
