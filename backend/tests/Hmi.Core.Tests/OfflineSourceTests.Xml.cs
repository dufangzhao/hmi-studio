using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed partial class OfflineSourceTests
{
    [Fact]
    public void ReadsTpyStructuresArraysAndUnqualifiedSymbols()
    {
        var result = Parse(Upload("Bench.TPY", """
            <PlcProjectInfo>
              <ProjectInfo><Name>Bench</Name></ProjectInfo>
              <DataTypes>
                <DataType><Name>Row</Name>
                  <SubItem><Name>Speed</Name><Type>REAL</Type><Comment>转速 / Speed</Comment></SubItem>
                  <SubItem><Name>Bits</Name><Type>ARRAY [0..1] OF BIT</Type></SubItem>
                </DataType>
                <DataType><Name>Grid</Name><Type>Row</Type>
                  <ArrayInfo><LBound>1</LBound><Elements>2</Elements></ArrayInfo>
                  <ArrayInfo><LBound>-1</LBound><Elements>2</Elements></ArrayInfo>
                </DataType>
              </DataTypes>
              <Symbols>
                <Symbol><Name>MAIN.motor</Name><Type>Grid</Type><Comment>驱动</Comment></Symbol>
                <Symbol><Name>.Ready</Name><Type>BOOL</Type><IGroup>0x4020</IGroup><IOffset>7</IOffset></Symbol>
              </Symbols>
            </PlcProjectInfo>
            """));
        Assert.Equal("tpy", result.Origin);
        Assert.Equal("Bench", result.PlcProject);
        var nodes = Nodes(result);
        Assert.True(nodes["MAIN"].HasChildren);
        Assert.False(nodes["MAIN"].CanBind);
        Assert.Equal("驱动", nodes["MAIN.motor"].Comment);
        Assert.Equal("[1..2,-1..0]", nodes["MAIN.motor"].ArrayBounds);
        Assert.Equal("转速 / Speed", nodes["MAIN.motor[1,-1].Speed"].Comment);
        Assert.Equal("BIT", nodes["MAIN.motor[2,0].Bits[0]"].RawType);
        Assert.Equal(0x4020u, nodes[".Ready"].SourceIndexGroup);
        Assert.Equal(7u, nodes[".Ready"].SourceIndexOffset);
        Assert.Equal(13, nodes.Values.Count(n => n.CanBind));
    }

    [Fact]
    public void TpyDoesNotTreatIndirectAddressesAsReadableScalars()
    {
        var set = Parse(Upload("Refs.tpy", """
            <PlcProjectInfo><Symbols>
              <Symbol><Name>MAIN.input</Name><Type PointerTo="1">REAL</Type></Symbol>
              <Symbol><Name>MAIN.value</Name><Type>REAL</Type></Symbol>
              <Symbol><Name>.list.bits</Name><Type>BOOL</Type><ArrayInfo><LowerBound>0</LowerBound><Elements>2</Elements></ArrayInfo></Symbol>
            </Symbols></PlcProjectInfo>
            """));
        Assert.False(set.Complete);
        var nodes = Nodes(set);
        Assert.False(nodes["MAIN.input"].CanBind);
        Assert.True(nodes["MAIN.value"].CanBind);
        Assert.True(nodes[".list.bits[1]"].CanBind);
    }

    [Fact]
    public void TpyNeverGuessesMissingMembersOrRecursesIndefinitely()
    {
        var set = Parse(Upload("Input.tpy", """
            <PlcProjectInfo>
              <DataTypes><DataType><Name>Loop</Name><SubItem><Name>back</Name><Type>Loop</Type></SubItem></DataType></DataTypes>
              <Symbols>
                <Symbol><Name>.g</Name><Type>Loop</Type></Symbol>
                <Symbol><Name>.t</Name><Type>Unknown</Type></Symbol>
              </Symbols>
            </PlcProjectInfo>
            """));
        Assert.False(set.Complete);
        var nodes = Nodes(set);
        Assert.False(nodes[".g.back"].CanBind);
        Assert.False(nodes[".t"].CanBind);
        Assert.DoesNotContain(nodes.Values, n => n.CanBind);
    }

    [Theory]
    [InlineData("<Symbol><Name>x</Name></Symbol>")]
    [InlineData("<Symbol><Name>x</Name><Type>INT</Type><Type>WORD</Type></Symbol>")]
    [InlineData("<Symbol><Name>x</Name><Type><nested>INT</nested></Type></Symbol>")]
    [InlineData("<Symbol><Name>x</Name><Type>INT</Type><ArrayInfo><LBound>2147483647</LBound><Elements>2</Elements></ArrayInfo></Symbol>")]
    [InlineData("<Symbol><Name>x</Name><Type>INT</Type><ArrayInfo><LBound>0</LBound><LowerBound>1</LowerBound><Elements>2</Elements></ArrayInfo></Symbol>")]
    [InlineData("<Symbol><Name>x</Name><Type>INT</Type></Symbol><Symbol><Name>X</Name><Type>BOOL</Type></Symbol>")]
    public void RefusesAmbiguousTpy(string symbols) =>
        Assert.Throws<InvalidDataException>(() => Parse(Upload("bad.tpy",
            $"<PlcProjectInfo><Symbols>{symbols}</Symbols></PlcProjectInfo>")));

    [Fact]
    public void KeepsStatusDescriptionsWithColonsAndSemicolons()
    {
        var nodes = Nodes(Parse(Gvl("""
            Mode : INT; // 0: 停机; 1: 运行
            (* previous AT %IW0 : WORD; *)
            // 模式: 0 表示本地; 1 表示远程
            Source : INT;
            """)));
        Assert.Equal("0: 停机; 1: 运行", nodes["Group.Mode"].Comment);
        Assert.Equal("模式: 0 表示本地; 1 表示远程", nodes["Group.Source"].Comment);
    }

    [Fact]
    public void PlcOpenResolvesDerivedTypesGlobalTablesAndProgramInstances()
    {
        var set = Parse(Upload("Demo.xml", """
            <project xmlns="http://www.plcopen.org/xml/tc6_0200">
              <contentHeader name="Demo"/>
              <types>
                <dataTypes>
                  <dataType name="Probe"><baseType><struct>
                    <variable name="id"><type><string length="20"/></type></variable>
                    <variable name="temperature"><type><LREAL/></type>
                      <documentation><xhtml xmlns="http://www.w3.org/1999/xhtml">温度 &#x2103;</xhtml></documentation>
                    </variable>
                  </struct></baseType></dataType>
                </dataTypes>
                <pous>
                  <pou name="Control" pouType="program"><interface><localVars>
                    <variable name="drive"><type><derived name="FB_Motor"/></type></variable>
                  </localVars></interface></pou>
                  <pou name="FB_Motor" pouType="functionBlock"><interface>
                    <inputVars><variable name="run"><type><BOOL/></type></variable></inputVars>
                    <outputVars><variable name="data"><type><derived name="Probe"/></type></variable></outputVars>
                  </interface></pou>
                </pous>
              </types>
              <instances><configurations><configuration name="Test"><resource name="Demo">
                <task name="Slow"><pouInstance name="MAIN" typeName="Control"/></task>
                <globalVars name="GVL">
                  <variable name="matrix"><type><array>
                    <dimension lower="0" upper="1"/><dimension lower="1" upper="3"/>
                    <baseType><derived name="Probe"/></baseType>
                  </array></type></variable>
                </globalVars>
              </resource></configuration></configurations></instances>
            </project>
            """));
        Assert.Equal("xml", set.Origin);
        Assert.Equal("Demo", set.PlcProject);
        Assert.False(set.Complete);
        var nodes = Nodes(set);
        Assert.Equal("温度 ℃", nodes["MAIN.drive.data.temperature"].Comment);
        Assert.True(nodes["MAIN.drive.run"].CanBind);
        Assert.Equal("[0..1,1..3]", nodes["GVL.matrix"].ArrayBounds);
        Assert.Equal(20, nodes["GVL.matrix[0,1].id"].StringLength);
        Assert.Equal("LREAL", nodes["GVL.matrix[1,3].temperature"].RawType);
        Assert.Equal(15, nodes.Values.Count(n => n.CanBind));
    }

    [Theory]
    [InlineData("TwinCAT-BCDEMO.xml")]
    [InlineData("From-HMI.xml")]
    [InlineData("BCDEMO.TcGVL")]
    public void ReadsExchangeSamplesOnceWithoutReparsingInterfaceText(string file)
    {
        var content = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", file));
        var nodes = Nodes(Parse(new OfflineInputFile(file, content)));
        Assert.Equal("模拟温度 [℃]", nodes["BCDEMO.Temp"].Comment);
        Assert.Equal(4, nodes.Values.Count(n => n.CanBind));
    }

    [Fact]
    public void RejectsDeepXmlAndUnknownFormats()
    {
        var deep = string.Concat(Enumerable.Repeat("<n>", 70)) + string.Concat(Enumerable.Repeat("</n>", 70));
        Assert.Throws<InvalidDataException>(() => Parse(Upload("file.xml", deep)));
        Assert.Throws<InvalidDataException>(() => Parse(Upload("file.xml", "<project><unknown/></project>")));
        Assert.Throws<InvalidDataException>(() => Parse(Upload("file.tpy", "<root/>")));
        Assert.Throws<InvalidDataException>(() => Parse(Upload("file.TcPOU", "<TcPlcObject><GVL/></TcPlcObject>")));
    }
}
