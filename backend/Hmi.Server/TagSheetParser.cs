using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Serialization;
using System.Xml;
using ExcelDataReader;
using ExcelDataReader.Exceptions;

namespace Hmi.Server;

internal sealed record ParsedTagSheet(string[] Sheets, int SheetIndex, List<ParsedTagRow> Rows, List<string> Warnings,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SourceKind = null);
internal sealed record ParsedTagRow(int RowNumber, object?[] Cells);
internal sealed record TagSheetSelection(string[] Sheets, int SheetIndex);
internal sealed class TagSheetException(int status, string code, string message, TagSheetSelection? selection = null) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    public TagSheetSelection? Selection { get; } = selection;
}

internal static partial class TagSheetParser
{
    public const int MaxFileBytes = 10 * 1024 * 1024;
    private const int MaxInflatedBytes = 64 * 1024 * 1024;
    internal const int MaxRows = 10_000;
    private const int MaxColumns = 128;
    private const int MaxCells = 500_000;
    internal const int MaxCellLength = 8192;
    internal const int MaxTextLength = 10 * 1024 * 1024;
    private static readonly Encoding StrictUtf8 = new UTF8Encoding(false, throwOnInvalidBytes: true);
    private static readonly Encoding StrictChinese = CodePagesEncodingProvider.Instance.GetEncoding(54936,
        EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback)!;

    static TagSheetParser() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    public static ParsedTagSheet Parse(byte[] buffer, int length, string extension, int sheetIndex, string encoding, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (length > MaxFileBytes) throw Limit("文件不能超过 10 MiB。请拆成多个小表格。");
        extension = extension.ToLowerInvariant();
        if (extension is ".xml" or ".tcgvl")
        {
            if (encoding != "auto")
                throw new TagSheetException(400, "INVALID_IMPORT_ENCODING", "TwinCAT 变量文件请使用自动编码。");
            using var input = new CancellableWorkbookStream(buffer, length, ct);
            return ParseTwinCat(input, extension == ".tcgvl", sheetIndex, ct);
        }
        if (encoding is not ("auto" or "utf-8" or "gb18030") || extension != ".csv" && encoding != "auto")
            throw new TagSheetException(400, "INVALID_IMPORT_ENCODING", "CSV 编码可选自动、UTF-8 或 GB18030。");
        if (extension == ".csv")
            return ParseCsv(buffer.AsSpan(0, length), sheetIndex, encoding, ct);

        try
        {
            using var input = new CancellableWorkbookStream(buffer, length, ct);
            if (extension == ".xlsx")
            {
                CheckOpenXmlArchive(input, ct);
                input.Position = 0;
            }
            else CheckBinaryContainer(buffer.AsSpan(0, length));
            var configuration = new ExcelReaderConfiguration { SinglePassMode = true, FallbackEncoding = StrictChinese };
            using var workbook = extension == ".xlsx"
                ? ExcelReaderFactory.CreateOpenXmlReader(input, configuration)
                : ExcelReaderFactory.CreateBinaryReader(input, configuration);
            return ReadWorkbook(workbook, sheetIndex, ct);
        }
        catch (Exception error) when (error is ExcelReaderException or InvalidDataException or IOException or XmlException
            or ArgumentException or OverflowException or IndexOutOfRangeException or FormatException
            or InvalidOperationException or NotSupportedException)
        {
            ct.ThrowIfCancellationRequested();
            throw InvalidWorkbook();
        }
    }

    private static ParsedTagSheet ReadWorkbook(IExcelDataReader workbook, int sheetIndex, CancellationToken ct)
    {
        const int maxSheets = 256;
        if (workbook.ResultsCount > maxSheets) throw Limit("工作簿不能超过 256 个工作表。请拆分后再导入。");
        var sheets = new List<string>();
        var rows = new List<ParsedTagRow>();
        var warnings = new List<string>();
        var budget = new SheetBudget();
        (int Row, int Column, CellError Error)? invalidCell = null;
        bool numeric = false, date = false;
        do
        {
            ct.ThrowIfCancellationRequested();
            if (workbook.Name is not { } name) throw InvalidWorkbook();
            if (name.Length > MaxCellLength) throw Limit("工作表名称过长。");
            sheets.Add(name);
            if (sheets.Count - 1 != sheetIndex) continue;

            while (invalidCell is null && workbook.Read())
            {
                ct.ThrowIfCancellationRequested();
                var row = workbook.Depth + 1;
                budget.CheckShape(row, workbook.FieldCount);
                var cells = new object?[workbook.FieldCount];
                for (var column = 0; column < cells.Length; column++)
                {
                    if (workbook.GetCellError(column) is { } cellError)
                    {
                        // Finish listing worksheet names so the caller can choose a different sheet.
                        invalidCell = (row, column + 1, cellError);
                        break;
                    }
                    var value = workbook.GetValue(column);
                    if (value is double number && !double.IsFinite(number)) throw InvalidWorkbook();
                    numeric |= value is int or double;
                    date |= value is DateTime or DateTimeOffset or TimeSpan;
                    cells[column] = value switch
                    {
                        DateTime timestamp => timestamp.ToString("O", CultureInfo.InvariantCulture),
                        DateTimeOffset timestamp => timestamp.ToString("O", CultureInfo.InvariantCulture),
                        TimeSpan duration => duration.ToString("c", CultureInfo.InvariantCulture),
                        null or string or bool or int or double => value,
                        _ => throw InvalidWorkbook()
                    };
                    budget.Add(cells[column], row, column + 1);
                }
                if (invalidCell is null) rows.Add(new(row, cells));
            }
        } while (workbook.NextResult());

        ct.ThrowIfCancellationRequested();
        if (sheetIndex < 0 || sheetIndex >= sheets.Count) throw InvalidSheet();
        if (invalidCell is { } cell)
            throw new TagSheetException(400, "INVALID_TAG_CELL",
                $"工作表「{sheets[sheetIndex]}」第 {cell.Row} 行第 {cell.Column} 列有 Excel 错误值 {ExcelErrorText(cell.Error)}。请修正该单元格或选择其他工作表。",
                new(sheets.ToArray(), sheetIndex));
        if (budget.NonEmpty == 0) rows.Clear();
        if (numeric)
            warnings.Add("表中有 Excel 数值单元格。若它们代表信号编号或地址，请核对前导零和长数字，并将原表的相应列设为文本。");
        if (date)
            warnings.Add("表中的日期、时间和时长已按标准文本显示。请核对这些列是否用于点表。");
        return new(sheets.ToArray(), sheetIndex, rows, warnings);
    }

    private static string ExcelErrorText(CellError error) => error switch
    {
        CellError.NULL => "#NULL!",
        CellError.DIV0 => "#DIV/0!",
        CellError.VALUE => "#VALUE!",
        CellError.REF => "#REF!",
        CellError.NAME => "#NAME?",
        CellError.NUM => "#NUM!",
        CellError.NA => "#N/A",
        CellError.GETTING_DATA => "#GETTING_DATA",
        _ => error.ToString()
    };

    private static void CheckOpenXmlArchive(Stream input, CancellationToken ct)
    {
        using var archive = new ZipArchive(input, ZipArchiveMode.Read, leaveOpen: true);
        if (archive.Entries.Count > 4096) throw Limit("工作簿包含过多文件。请另存需要导入的工作表。");
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var buffer = new byte[64 * 1024];
        long declared = 0, inflated = 0;
        foreach (var entry in archive.Entries)
        {
            ct.ThrowIfCancellationRequested();
            if (!paths.Add(entry.FullName.Replace('\\', '/'))) throw InvalidWorkbook();
            if (entry.Length > MaxInflatedBytes - declared) throw InflatedLimit();
            declared += entry.Length;

            // ZIP directory sizes can lie. Count actual decompressed bytes before handing the package to ExcelDataReader.
            using var stream = entry.Open();
            int read;
            long entryBytes = 0;
            while ((read = stream.Read(buffer)) > 0)
            {
                ct.ThrowIfCancellationRequested();
                inflated += read;
                if (inflated > MaxInflatedBytes) throw InflatedLimit();
                entryBytes += read;
            }
            if (entryBytes != entry.Length) throw InvalidWorkbook();
            if (Path.GetExtension(entry.FullName) is ".xml" or ".rels")
                CheckOpenXmlPart(entry, ct);
        }
    }

    private static void CheckOpenXmlPart(ZipArchiveEntry entry, CancellationToken ct)
    {
        using var stream = entry.Open();
        using var reader = XmlReader.Create(stream, new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            MaxCharactersInDocument = MaxInflatedBytes
        });
        var root = reader.MoveToContent() == XmlNodeType.Element ? reader.LocalName : "";
        if (root == "sst" && int.TryParse(reader.GetAttribute("uniqueCount"), out var unique) && unique > MaxCells)
            throw Limit("工作簿的共享文本过多。请另存需要导入的工作表。");

        var sharedStrings = 0;
        var rowNumber = 0;
        var columnNumber = 0;
        do
        {
            ct.ThrowIfCancellationRequested();
            if (reader.Depth > 128) throw InvalidWorkbook();
            if (reader.NodeType != XmlNodeType.Element) continue;
            if (root == "sst" && reader.Depth == 1 && reader.LocalName == "si" && ++sharedStrings > MaxCells)
                throw Limit("工作簿的共享文本过多。请另存需要导入的工作表。");
            if (root == "Relationships" && reader.LocalName == "Relationship" &&
                reader.GetAttribute("Target") is { } target && target.EndsWith(".bin", StringComparison.OrdinalIgnoreCase) &&
                reader.GetAttribute("Type")?.Split('/')[^1] is "officeDocument" or "worksheet" or "styles" or "sharedStrings")
                throw InvalidWorkbook();
            if (root != "worksheet") continue;
            if (reader.LocalName == "row" && reader.Depth == 2)
            {
                if (reader.GetAttribute("r") is { } number)
                {
                    if (!int.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out var nextRow) ||
                        nextRow <= rowNumber || nextRow > 1_048_576) throw InvalidWorkbook();
                    rowNumber = nextRow;
                }
                else if (++rowNumber > 1_048_576) throw InvalidWorkbook();
                columnNumber = 0;
            }
            // The decoder allocates row space from column references. Reject out-of-grid cells
            // and ambiguous or out-of-order positions before they can be lost or mislabelled.
            if (reader.LocalName == "c" && reader.Depth == 3)
            {
                if (reader.GetAttribute("r") is not { } location)
                {
                    if (++columnNumber > 16_384) throw InvalidWorkbook();
                    continue;
                }
                var letters = 0;
                var column = 0;
                while (letters < location.Length && location[letters] is >= 'A' and <= 'Z')
                {
                    column = column * 26 + location[letters++] - 'A' + 1;
                    if (column > 16_384) throw InvalidWorkbook();
                }
                if (column <= columnNumber || !int.TryParse(location.AsSpan(letters), NumberStyles.None,
                    CultureInfo.InvariantCulture, out var row) || row != rowNumber) throw InvalidWorkbook();
                columnNumber = column;
            }
        } while (reader.Read());
    }

    private static void CheckBinaryContainer(ReadOnlySpan<byte> bytes)
    {
        // Raw BIFF files have no compound header. The library validates their signature.
        if (bytes.Length < 8 || BinaryPrimitives.ReadUInt64LittleEndian(bytes) != 0xE11AB1A1E011CFD0) return;
        if (bytes.Length < 512) throw InvalidWorkbook();
        var sectorShift = BinaryPrimitives.ReadUInt16LittleEndian(bytes[30..]);
        var miniShift = BinaryPrimitives.ReadUInt16LittleEndian(bytes[32..]);
        if (sectorShift is not (9 or 12) || miniShift != 6) throw InvalidWorkbook();
        var sectorSize = 1 << sectorShift;
        var sectorCount = bytes.Length / sectorSize - 1;
        var maxFatCount = sectorCount / (sectorSize / 4) + 2;
        var fatCount = BinaryPrimitives.ReadInt32LittleEndian(bytes[44..]);
        var difCount = BinaryPrimitives.ReadInt32LittleEndian(bytes[72..]);
        // Bound the sector geometry the library uses for allocations, even when the file header lies.
        if (fatCount < 1 || fatCount > maxFatCount || difCount < 0 ||
            difCount > Math.Max(0, (maxFatCount - 109 + sectorSize / 4 - 2) / (sectorSize / 4 - 1)))
            throw InvalidWorkbook();
    }

    private static TagSheetException InflatedLimit() => Limit("工作簿展开后不能超过 64 MiB。请另存需要导入的工作表。");

    private static TagSheetException InvalidWorkbook() =>
        new(400, "INVALID_TAG_WORKBOOK", "无法读取 Excel 工作簿。请检查文件能否正常打开，并保存为未加密的 .xlsx 或 .xls。");

    private static TagSheetException InvalidSheet() =>
        new(400, "INVALID_SHEET_INDEX", "所选工作表不存在，请重新选择。");

    internal static TagSheetException Limit(string message) => new(413, "TAG_IMPORT_LIMIT", message);

    private sealed class SheetBudget
    {
        private int _textLength;
        public int NonEmpty { get; private set; }

        public void CheckShape(int row, int columns)
        {
            if (row > MaxRows) throw Limit("单个工作表最多可读取 10,000 行，请拆分后再导入。");
            if (columns > MaxColumns) throw Limit($"第 {row} 行超出 128 列，请只保留需要导入的列。");
        }

        public void Add(object? value, int row, int column)
        {
            if (value is null) return;
            if (++NonEmpty > MaxCells) throw Limit("单个工作表不能超过 500,000 个非空单元格。");
            if (value is not string text) return;
            if (text.Length > MaxCellLength) throw Limit($"第 {row} 行第 {column} 列超过 8192 个字符。");
            _textLength += text.Length;
            if (_textLength > MaxTextLength) throw Limit("工作表的文本总量过大，请拆分后再导入。");
        }
    }

    private sealed class CancellableWorkbookStream(byte[] buffer, int length, CancellationToken ct)
        : MemoryStream(buffer, 0, length, writable: false)
    {
        public override int Read(byte[] buffer, int offset, int count)
        {
            ct.ThrowIfCancellationRequested();
            return base.Read(buffer, offset, count);
        }

        public override int Read(Span<byte> buffer)
        {
            ct.ThrowIfCancellationRequested();
            return base.Read(buffer);
        }

        public override int ReadByte()
        {
            ct.ThrowIfCancellationRequested();
            return base.ReadByte();
        }
    }
}
