using System.Text;
using Hmi.Server;

namespace Hmi.Core.Tests;

public sealed class TwinCatTagSheetTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("TwinCAT-BCDEMO.xml", ".XML", "plcopen")]
    [InlineData("BCDEMO.TcGVL", ".TcGVL", "tcgvl")]
    [InlineData("From-HMI.xml", ".xml", "plcopen")]
    public void ReadsActualExchangeSamples(string file, string extension, string kind)
    {
        var sheet = Parse(Fixture(file), extension);
        Assert.Equal(kind, sheet.SourceKind);
        Assert.Equal(new[] { "BCDEMO" }, sheet.Sheets);
        Assert.Equal(0, sheet.SheetIndex);
        Assert.Equal(5, sheet.Rows.Count);
        Assert.Equal(new object?[] { "信号编号", "信号名称", "分组", "数据类型", "初始值" }, sheet.Rows[0].Cells);
        var spacing = file == "From-HMI.xml" ? "" : " ";
        Assert.Equal(new object?[] { "BCDEMO.Run", spacing + "模拟风机运行", "BCDEMO", "BOOL", "FALSE" }, sheet.Rows[1].Cells);
        Assert.Equal(new object?[] { "BCDEMO.Temp", spacing + "模拟温度 [℃]", "BCDEMO", "REAL", "25.0" }, sheet.Rows[2].Cells);
        Assert.Equal(new object?[] { "BCDEMO.Speed", spacing + "模拟转速 [rpm]", "BCDEMO", "UINT", "1500" }, sheet.Rows[3].Cells);
        Assert.Equal("BCDEMO.Count", sheet.Rows[4].Cells[0]);
        Assert.Equal("123456", sheet.Rows[4].Cells[4]);
    }

    [Fact]
    public void SelectsOnlyRequestedStructuredTableEvenWhenTableNamesRepeat()
    {
        const string xml = """
            <p:project xmlns:p="http://www.plcopen.org/xml/tc6_0200">
              <p:types><p:pous><p:pou><p:body><p:globalVars name="ProgramOnly"/></p:body></p:pou></p:pous></p:types>
              <p:addData>
                <p:data name="uncorrelated"><p:globalVars name="NotTheVendorExtension"/></p:data>
                <p:data name="http://www.3s-software.com/plcopenxml/globalvars">
                  <p:globalVars name="GroupA"><p:variable name="Numbers"><p:type><p:array/></p:type></p:variable></p:globalVars>
                  <p:globalVars name="GroupA"><p:variable name="MixedCase"><p:type><p:BOOL/></p:type></p:variable></p:globalVars>
                </p:data>
              </p:addData>
            </p:project>
            """;
        var error = Assert.Throws<TagSheetException>(() => Parse(xml));
        Assert.Equal("INVALID_TWINCAT_VARIABLE", error.Code);
        Assert.Equal(new[] { "GroupA", "GroupA" }, error.Selection!.Sheets);
        Assert.Equal(0, error.Selection.SheetIndex);
        Assert.Contains("Numbers", error.Message);
        Assert.Contains("第 6 行", error.Message);

        var other = Parse(xml, sheetIndex: 1);
        Assert.Equal(1, other.SheetIndex);
        Assert.Equal(new object?[] { "GroupA.MixedCase", null, "GroupA", "BOOL", null }, Assert.Single(other.Rows.Skip(1)).Cells);
        Assert.Equal("INVALID_SHEET_INDEX", Assert.Throws<TagSheetException>(() => Parse(xml, sheetIndex: 2)).Code);
    }

    [Theory]
    [InlineData("<orphan/>")]
    [InlineData("<variable name='X' address='%IX0.0'><type><BOOL/></type></variable>")]
    [InlineData("<variable name='X'><type><BOOL/><INT/></type></variable>")]
    [InlineData("<variable name='X'><type><BOOL/></type><initialValue><simpleValue value='FALSE'/><arrayValue/></initialValue></variable>")]
    [InlineData("<variable name='X'><type><INT/></type><initialValue><simpleValue value='1 + 2'/></initialValue></variable>")]
    [InlineData("<variable name='X'><type><INT/></type><initialValue><simpleValue value=''/></initialValue></variable>")]
    [InlineData("<variable name='X'><type><BOOL/></type></variable><variable name='x'><type><BOOL/></type></variable>")]
    public void StructuredTableRejectsUnrecognizedDeclarations(string body)
    {
        var failure = Assert.Throws<TagSheetException>(() => Parse(PlcOpen(Table("GroupA", body))));
        Assert.Equal(400, failure.Status);
        Assert.Equal("INVALID_TWINCAT_VARIABLE", failure.Code);
        Assert.Equal(new[] { "GroupA" }, failure.Selection!.Sheets);
    }

    [Fact]
    public void TcGvlHandlesMultilineAndInlineCommentsWithoutSplittingOnTheirContents()
    {
        var sheet = Parse(Gvl("""
            { attribute 'qualified_only' }
            var_global
            (*保留中文; (*嵌套注释*) [℃]*)
            MinVal
              : int := -32768; (*行内说明*)
            MaxVal : UINT := 65535; Next : DINT := +2147483647;
            Wide : LREAL := -1.25e+150;
            Count : UDINT := 4294967295;
            Running : bool := fAlSe;
            Unspecified : REAL;
            end_var
            """), ".tcgvl");
        Assert.Equal(new object?[] { "Mixed.MinVal", "保留中文; (*嵌套注释*) [℃]\n行内说明", "Mixed", "int", "-32768" },
            sheet.Rows[1].Cells);
        Assert.Equal(new object?[] { "-32768", "65535", "+2147483647", "-1.25e+150", "4294967295", "fAlSe", null },
            sheet.Rows.Skip(1).Select(row => row.Cells[4]).ToArray());
    }

    [Theory]
    [InlineData("X : INT := 32768;")]
    [InlineData("X : UINT := -1;")]
    [InlineData("X : DINT := -2147483649;")]
    [InlineData("X : UDINT := 4294967296;")]
    [InlineData("X : REAL := 1e39;")]
    [InlineData("X : LREAL := 1e309;")]
    [InlineData("X : LREAL := 1e-400;")]
    [InlineData("X : BOOL := 2;")]
    [InlineData("X : INT := 1+2;")]
    [InlineData("X : INT := 1 + 2;")]
    [InlineData("X : INT := Foo(2);")]
    [InlineData("X : REAL := ;")]
    [InlineData("X : CustomStruct;")]
    [InlineData("X : ARRAY[1..2] OF INT;")]
    [InlineData("X : STRING := 'text; VAR_GLOBAL';")]
    [InlineData("X AT %IX0.0 : BOOL;")]
    [InlineData("RETAIN X : BOOL;")]
    [InlineData("X, Y : BOOL;")]
    [InlineData("X : BOOL; x : BOOL;")]
    [InlineData("X : BOOL; (*unfinished")]
    public void TcGvlRejectsWholeTableWhenADeclarationIsUnsupported(string declaration)
    {
        var failure = Assert.Throws<TagSheetException>(() =>
            Parse(Gvl($"VAR_GLOBAL\nGood : BOOL;\n{declaration}\nEND_VAR"), ".tcgvl"));
        Assert.Equal("INVALID_TWINCAT_VARIABLE", failure.Code);
        Assert.Contains("声明第 3 行", failure.Message);
        Assert.DoesNotContain(declaration, failure.Message);
    }

    [Theory]
    [InlineData("")]
    [InlineData("<Config path='internal-path'/>")]
    [InlineData("<project xmlns='http://www.plcopen.org/xml/tc6_0200'><instances><configurations><globalVars name='Wrong'/></configurations></instances></project>")]
    [InlineData("<!DOCTYPE project SYSTEM 'file:///internal-path'><project/>")]
    [InlineData("<!DOCTYPE project [<!ENTITY x 'secret-marker'>]><project>&x;</project>")]
    [InlineData("<project><bad-password></project>")]
    public void NonTargetXmlOrMalformedContainersFailWithoutReflectingRawInput(string xml)
    {
        var failure = Assert.Throws<TagSheetException>(() => Parse(xml));
        Assert.Equal("INVALID_TWINCAT_FILE", failure.Code);
        Assert.Null(failure.Selection);
        foreach (var marker in new[] { "internal-path", "bad-password", "secret-marker" })
            Assert.DoesNotContain(marker, failure.Message);
    }

    [Fact]
    public void ImportBoundsFilesXmlDepthTablesNodesRowsAndText()
    {
        const string variable = "<variable name='X'><type><BOOL/></type></variable>";
        var oversizedFile = new byte[TagSheetParser.MaxFileBytes + 1];
        AssertLimit(() => Parse(oversizedFile, ".xml"));
        AssertLimit(() => Parse(PlcOpen(string.Concat(Enumerable.Repeat(Table("G", variable), 257)))));
        AssertLimit(() => Parse(PlcOpen(Table("G", string.Concat(
            Enumerable.Range(1, 10_000).Select(n => variable.Replace("'X'", $"'V{n}'")))))));
        AssertLimit(() => Parse(PlcOpen(Table("G", string.Concat(Enumerable.Repeat("<x>", 65)) +
            string.Concat(Enumerable.Repeat("</x>", 65))))));
        AssertLimit(() => Parse(PlcOpen(Table("G", string.Concat(Enumerable.Repeat("<x a='1'/>", 250_000))))));
        AssertLimit(() => Parse(Gvl($"VAR_GLOBAL\nX : BOOL; //{new string('文', 8193)}\nEND_VAR"), ".tcgvl"));
        AssertLimit(() => Parse(PlcOpen(Table(new string('G', 4096), string.Concat(
            Enumerable.Range(1, 1300).Select(n => variable.Replace("'X'", $"'V{n}'")))))));

        static void AssertLimit(Action input)
        {
            var error = Assert.Throws<TagSheetException>(input);
            Assert.Equal(413, error.Status);
            Assert.Equal("TAG_IMPORT_LIMIT", error.Code);
        }
    }

    [Fact]
    public void NativeFormatsUseAutoEncodingAndPropagateCancellation()
    {
        var input = Fixture("BCDEMO.TcGVL");
        var error = Assert.Throws<TagSheetException>(() => TagSheetParser.Parse(input, input.Length, ".tcgvl", 0, "utf-8", Ct));
        Assert.Equal("INVALID_IMPORT_ENCODING", error.Code);
        using var canceled = new CancellationTokenSource();
        canceled.Cancel();
        Assert.Throws<OperationCanceledException>(() => TagSheetParser.Parse(input, input.Length, ".tcgvl", 0, "auto", canceled.Token));
    }

    internal static byte[] Fixture(string name) => File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", name));

    internal static string PlcOpen(string tables) =>
        $"""<project xmlns="http://www.plcopen.org/xml/tc6_0200"><addData><data name="http://www.3s-software.com/plcopenxml/globalvars">{tables}</data></addData></project>""";

    internal static string Table(string name, string body) => $"""<globalVars name="{name}">{body}</globalVars>""";

    private static string Gvl(string declaration) =>
        $"""<TcPlcObject><GVL Name="Mixed"><Declaration><![CDATA[{declaration}]]></Declaration></GVL></TcPlcObject>""";

    private static ParsedTagSheet Parse(string xml, string extension = ".xml", int sheetIndex = 0) =>
        Parse(Encoding.UTF8.GetBytes(xml), extension, sheetIndex);

    private static ParsedTagSheet Parse(byte[] bytes, string extension, int sheetIndex = 0) =>
        TagSheetParser.Parse(bytes, bytes.Length, extension, sheetIndex, "auto", Ct);
}
