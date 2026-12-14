using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using Hmi.Server;

namespace Hmi.Core.Tests;

public sealed class TwinCatTagExportTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void WritesOnlyTypedValuesAndEscapedTextWithAbsentInitialValueOmitted()
    {
        const string text = "中文 [℃]\r\n<variable name=\"injected\"> & ]]> END_VAR";
        using var document = JsonSerializer.SerializeToDocument(new
        {
            groupName = "CON",
            variables = new object[]
            {
                new { name = "_Temp", dataType = "float32", description = text, initialValue = 25.0 },
                new { name = "Run", dataType = "bool", initialValue = true },
                new { name = "WordValue", dataType = "int16", initialValue = -32768 },
                new { name = "Unsigned", dataType = "uint16", initialValue = 65535 },
                new { name = "SignedWide", dataType = "int32", initialValue = -2147483648L },
                new { name = "UnsignedWide", dataType = "uint32", initialValue = 4294967295L },
                new { name = "WideFloat", dataType = "float64", initialValue = 1e200 },
                new { name = "NoValue", dataType = "bool" }
            }
        });
        var (xml, name) = TwinCatTagExport.Write(document.RootElement, Ct);
        Assert.Equal("TwinCAT-CON.xml", name);
        var source = Encoding.UTF8.GetString(xml);
        Assert.Contains("encoding=\"utf-8\"", source);
        Assert.Contains("&lt;variable", source);
        Assert.Contains("&amp;", source);
        Assert.DoesNotContain("<![CDATA[", source);
        Assert.DoesNotContain("<variable name=\"injected\">", source);
        Assert.Equal(8, XDocument.Parse(source).Descendants(TwinCatFormat.PlcOpen + "variable").Count());
        var sheet = TagSheetParser.Parse(xml, xml.Length, ".xml", 0, "auto", Ct);
        Assert.Equal(text, sheet.Rows[1].Cells[1]);
        Assert.Equal(new object?[] { "REAL", "BOOL", "INT", "UINT", "DINT", "UDINT", "LREAL", "BOOL" },
            sheet.Rows.Skip(1).Select(row => row.Cells[3]).ToArray());
        Assert.Equal(new object?[] { "25.0", "TRUE", "-32768", "65535", "-2147483648", "4294967295", "1.0E+200", null },
            sheet.Rows.Skip(1).Select(row => row.Cells[4]).ToArray());
    }

    [Theory]
    [InlineData("G.X", """{"name":"X","dataType":"int16"}""", "变量表名称")]
    [InlineData("VAR_GLOBAL", """{"name":"X","dataType":"int16"}""", "变量表名称")]
    [InlineData("Trailing_", """{"name":"X","dataType":"int16"}""", "变量表名称")]
    [InlineData("G", """{"name":"Two__Words","dataType":"bool"}""", "第 1 个变量")]
    [InlineData("G", """{"name":"9Points","dataType":"bool"}""", "第 1 个变量")]
    [InlineData("G", """{"name":"iF","dataType":"bool"}""", "第 1 个变量")]
    [InlineData("G", """{"name":"Mv","dataType":"bool"},{"name":"mV","dataType":"bool"}""", "第 2 个变量「mV」")]
    [InlineData("G", """{"name":"X","dataType":"string"}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"bool","address":"private-address"}""", "第 1 个变量")]
    [InlineData("G", """{"name":"X","dataType":"bool","description":"\u0000"}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"bool","initialValue":null}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"bool","initialValue":0}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"int16","initialValue":32768}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"uint16","initialValue":-1}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"uint32","initialValue":4294967295.00000000000000000000001}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"float32","initialValue":3.5e38}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"float64","initialValue":1e309}""", "第 1 个变量「X」")]
    [InlineData("G", """{"name":"X","dataType":"float64","initialValue":1e-400}""", "第 1 个变量「X」")]
    [InlineData("G", "", "至少选择一个")]
    public void RejectsInvalidExportDefinitionsWithObjectLocation(string group, string variables, string where)
    {
        using var document = JsonDocument.Parse($$"""{"groupName":"{{group}}","variables":[{{variables}}]}""");
        var error = Assert.Throws<TagSheetException>(() => TwinCatTagExport.Write(document.RootElement, Ct));
        Assert.Equal(400, error.Status);
        Assert.Equal("INVALID_TWINCAT_EXPORT", error.Code);
        Assert.Contains(where, error.Message);
        Assert.DoesNotContain("private-address", error.Message);
    }

    [Fact]
    public void ExportAppliesTextRowAndOutputSizeLimitsAndObservesCancellation()
    {
        var root = JsonSerializer.SerializeToElement(new
        {
            groupName = "G",
            variables = Enumerable.Range(1, 10_000).Select(n => new { name = $"V{n}", dataType = "bool" })
        });
        Assert.Contains("9,999", Assert.Throws<TagSheetException>(() => TwinCatTagExport.Write(root, Ct)).Message);
        var text = new string('A', 8193);
        var variable = JsonSerializer.SerializeToElement(new { groupName = "G", variables = new[] { new { name = "Text", dataType = "bool", description = text } } });
        Assert.Contains("8192", Assert.Throws<TagSheetException>(() => TwinCatTagExport.Write(variable, Ct)).Message);
        var escaped = new string('&', 8192);
        var output = JsonSerializer.SerializeToElement(new
        {
            groupName = "G",
            variables = Enumerable.Range(1, 256).Select(n => new { name = $"V{n}", dataType = "bool", description = escaped })
        }, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
        Assert.Contains("XML 超过 10 MiB", Assert.Throws<TagSheetException>(() => TwinCatTagExport.Write(output, Ct)).Message);
        using var canceled = new CancellationTokenSource();
        canceled.Cancel();
        Assert.Throws<OperationCanceledException>(() => TwinCatTagExport.Write(variable, canceled.Token));
    }
}
