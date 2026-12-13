using System.IO.Compression;
using System.Text;
using Hmi.Server;

namespace Hmi.Core.Tests;

public sealed class TagSheetParserTests
{
    internal const string Csv = "\uFEFF标题\r\n编号,,名称,读数,开关\r\n001,,\"油温, A\r\n第二行\",0,否\r\n\r\n001,,\"引号\"\"原样\"";

    [Theory]
    [InlineData("auto", true)]
    [InlineData("gb18030", true)]
    [InlineData("auto", false)]
    [InlineData("utf-8", false)]
    public void CsvKeepsLogicalRecordsAndText(string encoding, bool chineseCodePage)
    {
        var bytes = chineseCodePage
            ? CodePagesEncodingProvider.Instance.GetEncoding(54936)!.GetBytes(Csv[1..])
            : Encoding.UTF8.GetBytes(Csv);
        var sheet = Parse(bytes, ".csv", encoding: encoding);
        Assert.Equal(["CSV"], sheet.Sheets);
        Assert.Equal(0, sheet.SheetIndex);
        Assert.Equal([1, 2, 3, 4, 5], sheet.Rows.Select(row => row.RowNumber));
        Assert.Equal(["编号", null, "名称", "读数", "开关"], sheet.Rows[1].Cells);
        Assert.Equal(["001", null, "油温, A\r\n第二行", "0", "否"], sheet.Rows[2].Cells);
        Assert.Null(Assert.Single(sheet.Rows[3].Cells));
        Assert.Equal(["001", null, "引号\"原样"], sheet.Rows[4].Cells);
        Assert.Equal(chineseCodePage && encoding == "auto", sheet.Warnings.Count != 0);
    }

    [Fact]
    public void CsvLeavesBothPlainAndExportedCellsUntouchedForTheImportWizard()
    {
        var plain = Parse(Encoding.UTF8.GetBytes("信号编号,信号名称\r\n001,原点\r\n'001,另一个点\r\n\" ００１ \","), ".csv");
        Assert.Equal(new[] { "001", "'001", " ００１ " }, plain.Rows.Skip(1).Select(row => Assert.IsType<string>(row.Cells[0])));

        var guarded = Parse(Encoding.UTF8.GetBytes("信号编号,信号名称,HMI CSV v1 文本保护 · 信号编号\r\nHMI文本:001,原点,HMI文本:001\r\n'001,手填,"), ".csv");
        Assert.Equal(new object?[] { "HMI文本:001", "原点", "HMI文本:001" }, guarded.Rows[1].Cells);
        Assert.Equal(new object?[] { "'001", "手填", null }, guarded.Rows[2].Cells);
    }

    [Theory]
    [InlineData(".xlsx")]
    [InlineData(".xls")]
    public void ExcelKeepsSparseRowsAndNativeTypesAndCanSelectAnEmptySheet(string extension)
    {
        var bytes = extension == ".xlsx" ? MakeXlsx() : MakeXls();
        var sheet = Parse(bytes, extension);
        Assert.Equal(["点表", "空表"], sheet.Sheets);
        Assert.Equal("编号", sheet.Rows.Single(row => row.RowNumber == 3).Cells[0]);
        var data = sheet.Rows.Single(row => row.RowNumber == 4).Cells;
        Assert.Equal("001", data[0]);
        Assert.Null(data[1]);
        Assert.Equal("温度", data[2]);
        Assert.Equal(0d, Convert.ToDouble(data[3]));
        Assert.Equal(false, data[4]);
        Assert.All(sheet.Rows.Single(row => row.RowNumber == 5).Cells, Assert.Null);
        Assert.Equal("001", sheet.Rows.Single(row => row.RowNumber == 6).Cells[0]);
        Assert.NotEmpty(sheet.Warnings);
        if (extension == ".xlsx") Assert.Equal(42d, Convert.ToDouble(data[5]));

        Assert.Empty(Parse(bytes, extension, index: 1).Rows);
        Assert.Equal("INVALID_SHEET_INDEX", Assert.Throws<TagSheetException>(() => Parse(bytes, extension, index: 2)).Code);
    }

    [Fact]
    public void RejectsMalformedFilesAndReportsLimitsWithoutPartialSuccess()
    {
        Assert.Empty(Parse([], ".csv").Rows);
        Assert.Throws<TagSheetException>(() => Parse([0xFF], ".csv", encoding: "utf-8"));
        Assert.Throws<TagSheetException>(() => Parse(Encoding.UTF8.GetBytes("编号,\"未闭合"), ".csv"));
        Assert.Throws<TagSheetException>(() => Parse("wrong file"u8.ToArray(), ".xlsx"));
        Assert.Throws<TagSheetException>(() => Parse("wrong file"u8.ToArray(), ".xls"));
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(new byte[TagSheetParser.MaxFileBytes + 1], ".csv")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(Encoding.UTF8.GetBytes(new string(',', 128)), ".csv")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(Encoding.UTF8.GetBytes(new string('x', 8193)), ".csv")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(Encoding.UTF8.GetBytes(
            string.Concat(Enumerable.Repeat("x\n", 10_001))), ".csv")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(Encoding.UTF8.GetBytes(
            string.Concat(Enumerable.Repeat(string.Join(',', Enumerable.Repeat("a", 100)) + "\n", 5001))), ".csv")).Status);

        var archiveBomb = MakeXlsx(extra: archive =>
        {
            using var entry = archive.CreateEntry("xl/large.bin").Open();
            var chunk = new byte[1024 * 1024];
            for (var index = 0; index < 65; index++) entry.Write(chunk);
        });
        Assert.True(archiveBomb.Length < TagSheetParser.MaxFileBytes);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(archiveBomb, ".xlsx")).Status);
        var allocationBomb = MakeXlsx(extra: archive => WriteEntry(archive, "xl/sharedStrings.xml",
            """<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" uniqueCount="2147483647"/>"""));
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(allocationBomb, ".xlsx")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(MakeXlsx(
            """<row r="10001"><c r="A10001"><v>0</v></c></row>"""), ".xlsx")).Status);
        Assert.Equal(413, Assert.Throws<TagSheetException>(() => Parse(MakeXlsx(
            """<row r="1"><c r="DY1"><v>0</v></c></row>"""), ".xlsx")).Status);
    }

    [Fact]
    public void HonoursCancellationBeforeReadingEitherFormat()
    {
        var bytes = MakeXlsx();
        var cancelled = new CancellationToken(canceled: true);
        Assert.Throws<OperationCanceledException>(() => TagSheetParser.Parse(bytes, bytes.Length, ".xlsx", 0, "auto", cancelled));
        Assert.Throws<OperationCanceledException>(() => TagSheetParser.Parse(bytes, bytes.Length, ".csv", 0, "auto", cancelled));
    }

    private static ParsedTagSheet Parse(byte[] bytes, string extension, int index = 0, string encoding = "auto") =>
        TagSheetParser.Parse(bytes, bytes.Length, extension, index, encoding, TestContext.Current.CancellationToken);

    // Synthetic Excel 97–2003 BIFF8 generated with xlwt. No site data.
    internal static byte[] MakeXls() => File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", "tag-import.xls"));

    internal static byte[] MakeXlsx(string? rows = null, Action<ZipArchive>? extra = null,
        string? secondRows = null, string firstName = "点表", string secondName = "空表")
    {
        rows ??= """
            <row r="3"><c r="A3" t="inlineStr"><is><t>编号</t></is></c><c r="C3" t="inlineStr"><is><t>名称</t></is></c></row>
            <row r="4"><c r="A4" t="inlineStr"><is><t>001</t></is></c><c r="C4" t="inlineStr"><is><t>温度</t></is></c>
              <c r="D4"><v>0</v></c><c r="E4" t="b"><v>0</v></c><c r="F4"><f>1+1</f><v>42</v></c></row>
            <row r="6"><c r="A6" t="inlineStr"><is><t>001</t></is></c></row>
            """;

        using var bytes = new MemoryStream();
        using (var archive = new ZipArchive(bytes, ZipArchiveMode.Create, leaveOpen: true))
        {
            WriteEntry(archive, "[Content_Types].xml", """
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                </Types>
                """);
            WriteEntry(archive, "_rels/.rels", """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
                </Relationships>
                """);
            WriteEntry(archive, "xl/workbook.xml", $"""
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                  <sheets><sheet name="{firstName}" sheetId="1" r:id="rId1"/><sheet name="{secondName}" sheetId="2" r:id="rId2"/></sheets>
                </workbook>
                """);
            WriteEntry(archive, "xl/_rels/workbook.xml.rels", """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
                  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
                </Relationships>
                """);
            WriteEntry(archive, "xl/worksheets/sheet1.xml",
                $"""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>""");
            WriteEntry(archive, "xl/worksheets/sheet2.xml",
                $"""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{secondRows}</sheetData></worksheet>""");
            extra?.Invoke(archive);
        }
        return bytes.ToArray();
    }

    private static void WriteEntry(ZipArchive archive, string path, string contents)
    {
        using var writer = new StreamWriter(archive.CreateEntry(path).Open(), new UTF8Encoding(false));
        writer.Write(contents);
    }
}
