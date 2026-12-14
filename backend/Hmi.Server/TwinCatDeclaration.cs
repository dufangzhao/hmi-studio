using System.Text;
using static Hmi.Server.TwinCatFormat;

namespace Hmi.Server;

// Reads one simple Structured Text declaration block without interpreting expressions.
internal sealed class TwinCatDeclaration(string text, Func<int, string, TagSheetException> error, CancellationToken ct)
{
    private int _position;
    private int _line = 1;
    private bool End => _position == text.Length;

    public IEnumerable<TwinCatVariable> Read()
    {
        SkipTrivia();
        if (Take("{"))
        {
            SkipTrivia();
            if (!ReadWord().Equals("attribute", StringComparison.OrdinalIgnoreCase))
                throw error(_line, "仅支持 qualified_only 属性。");
            SkipTrivia();
            if (!Take("'qualified_only'", StringComparison.OrdinalIgnoreCase))
                throw error(_line, "仅支持 qualified_only 属性。");
            SkipTrivia();
            if (!Take("}")) throw error(_line, "qualified_only 属性未结束。");
            SkipTrivia();
        }
        if (!ReadWord().Equals("VAR_GLOBAL", StringComparison.OrdinalIgnoreCase))
            throw error(_line, "需要一个简单的 VAR_GLOBAL 声明块。");
        SkipTrivia(sameLine: true);

        var description = new StringBuilder();
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            SkipTrivia(description);
            var line = _line;
            var name = ReadWord();
            if (name.Equals("END_VAR", StringComparison.OrdinalIgnoreCase)) break;
            if (End && name.Length == 0) throw error(line, "VAR_GLOBAL 缺少 END_VAR。");
            if (!IsIdentifier(name) || IsReserved(name))
                throw error(line, "只支持单一变量声明及受支持的基本类型。");
            TagSheetException BadVariable(string message) =>
                error(line, name.Length <= 128 ? $"变量「{name}」{message}" : message);

            SkipTrivia(description);
            if (!Take(":")) throw BadVariable("需要单一声明，不能同时声明多个变量或指定存储地址。");
            SkipTrivia(description);
            var type = ReadWord();
            SkipTrivia(description);
            string? initial = null;
            if (Take(":="))
            {
                SkipTrivia(description);
                var start = _position;
                while (!End && !char.IsWhiteSpace(text[_position]) && text[_position] != ';' &&
                    !At("//") && !At("(*"))
                {
                    Advance();
                    CheckTokenLength(_position - start);
                }
                initial = text[start.._position];
                SkipTrivia(description);
            }
            if (!Take(";"))
                throw BadVariable("含不受支持的类型、存储修饰或初始值表达式，或缺少声明末尾分号。");
            SkipTrivia(description, sameLine: true);
            yield return new(name, type, initial, description.Length == 0 ? null : description.ToString(), line);
            description.Clear();
        }

        SkipTrivia();
        if (Take(";")) SkipTrivia();
        if (!End) throw error(_line, "END_VAR 后还有无法识别的声明或程序内容。");
    }

    private string ReadWord()
    {
        var start = _position;
        while (!End && IsNameChar(text[_position]))
        {
            Advance();
            CheckTokenLength(_position - start);
        }
        return text[start.._position];
    }

    private void SkipTrivia(StringBuilder? description = null, bool sameLine = false)
    {
        while (!End)
        {
            if (char.IsWhiteSpace(text[_position]))
            {
                if (sameLine && text[_position] is '\r' or '\n') return;
                Advance();
                continue;
            }
            var line = _line;
            if (Take("//"))
            {
                var start = _position;
                while (!End && text[_position] is not ('\r' or '\n')) Advance();
                AppendComment(description, start, _position);
            }
            else if (Take("(*"))
            {
                var start = _position;
                var depth = 1;
                while (depth > 0 && !End)
                {
                    if (Take("(*")) depth++;
                    else if (Take("*)")) depth--;
                    else Advance();
                }
                if (depth != 0) throw error(line, "块注释没有结束。");
                AppendComment(description, start, _position - 2);
                if (sameLine && line != _line) return;
            }
            else return;
        }
    }

    private void AppendComment(StringBuilder? description, int start, int end)
    {
        if (description is null || start == end) return;
        if (description.Length > 0) description.Append('\n');
        CheckTokenLength(description.Length + end - start);
        description.Append(text, start, end - start);
    }

    private static void CheckTokenLength(int length)
    {
        if (length > TagSheetParser.MaxCellLength) throw TagSheetParser.Limit("变量字段超过 8192 个字符。");
    }

    private bool At(string token, StringComparison comparison = StringComparison.Ordinal) =>
        text.AsSpan(_position).StartsWith(token, comparison);

    private bool Take(string token, StringComparison comparison = StringComparison.Ordinal)
    {
        if (!At(token, comparison)) return false;
        ct.ThrowIfCancellationRequested();
        _position += token.Length;
        return true;
    }

    private void Advance()
    {
        if ((_position & 1023) == 0) ct.ThrowIfCancellationRequested();
        var character = text[_position++];
        if (character == '\r' || character == '\n' && (_position < 2 || text[_position - 2] != '\r')) _line++;
    }
}
