using System.Text;

namespace Hmi.Server;

internal static partial class TagSheetParser
{
    private enum CsvField { Start, Text, Quoted, AfterQuote }

    private static ParsedTagSheet ParseCsv(ReadOnlySpan<byte> bytes, int sheetIndex, string encoding, CancellationToken ct)
    {
        if (sheetIndex != 0) throw InvalidSheet();
        var warnings = new List<string>();
        string text;
        try
        {
            if (bytes.StartsWith("\uFEFF"u8))
            {
                if (encoding == "gb18030") throw InvalidEncoding();
                text = StrictUtf8.GetString(bytes[3..]);
            }
            else if (encoding == "gb18030") text = StrictChinese.GetString(bytes);
            else
            {
                try { text = StrictUtf8.GetString(bytes); }
                catch (DecoderFallbackException) when (encoding == "auto")
                {
                    text = StrictChinese.GetString(bytes);
                    warnings.Add("已尝试用 GB18030 读取 CSV。若中文显示有误，请选择文件的编码或将原表另存为 UTF-8 CSV。");
                }
            }
        }
        catch (DecoderFallbackException) { throw InvalidEncoding(); }

        var rows = new List<ParsedTagRow>();
        var cells = new List<object?>();
        var field = new StringBuilder();
        var state = CsvField.Start;
        var budget = new SheetBudget();
        for (var index = 0; index < text.Length; index++)
        {
            if ((index & 4095) == 0) ct.ThrowIfCancellationRequested();
            var character = text[index];
            if (char.IsControl(character) && character is not ('\r' or '\n' or '\t'))
                throw new TagSheetException(400, "INVALID_TAG_CSV", "文件包含无法读取的字符。请将原表另存为 CSV。");

            if (state == CsvField.Quoted)
            {
                if (character == '"') state = CsvField.AfterQuote;
                else Append(character);
                continue;
            }
            if (character is ',' or '\r' or '\n')
            {
                EndField();
                if (character != ',')
                {
                    if (character == '\r' && index + 1 < text.Length && text[index + 1] == '\n') index++;
                    EndRow();
                }
                continue;
            }
            if (character == '"')
            {
                if (state == CsvField.Text) throw InvalidQuotes();
                if (state == CsvField.AfterQuote) Append('"');
                state = CsvField.Quoted;
                continue;
            }
            if (state == CsvField.AfterQuote) throw InvalidQuotes();
            state = CsvField.Text;
            Append(character);
        }
        if (state == CsvField.Quoted) throw InvalidQuotes();
        if (cells.Count > 0 || state != CsvField.Start)
        {
            EndField();
            EndRow();
        }
        ct.ThrowIfCancellationRequested();
        return new(["CSV"], 0, rows, warnings);

        void Append(char character)
        {
            if (field.Length >= MaxCellLength)
                throw Limit($"第 {rows.Count + 1} 行第 {cells.Count + 1} 列超过 8192 个字符。");
            field.Append(character);
        }

        void EndField()
        {
            var row = rows.Count + 1;
            var column = cells.Count + 1;
            budget.CheckShape(row, column);
            var value = state == CsvField.Start ? null : field.ToString();
            budget.Add(value, row, column);
            cells.Add(value);
            field.Clear();
            state = CsvField.Start;
        }

        void EndRow()
        {
            rows.Add(new(rows.Count + 1, cells.ToArray()));
            cells.Clear();
        }

        TagSheetException InvalidQuotes() => new(400, "INVALID_TAG_CSV",
            $"第 {rows.Count + 1} 条记录第 {cells.Count + 1} 列的引号格式不正确。请检查引号或重新导出 CSV。");
    }

    private static TagSheetException InvalidEncoding() => new(400, "INVALID_IMPORT_ENCODING",
        "CSV 的编码无法读取。请选择正确的编码，或将原表另存为 UTF-8 CSV。");
}
