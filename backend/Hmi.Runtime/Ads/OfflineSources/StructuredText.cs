using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Hmi.Runtime.Ads;

internal sealed partial class OfflineCatalog
{
    private readonly record struct Token(string Text, string? Leading = null, string? Trailing = null)
    {
        internal bool Is(string text) => Text.Equals(text, StringComparison.OrdinalIgnoreCase);
    }

    private static readonly Regex Spaces = new(@"\s+", Syntax);
    private static readonly Regex DisabledDeclaration = new(
        @"\A[\p{L}_][\p{L}\p{Nd}_]*(?:\s*,\s*[\p{L}_][\p{L}\p{Nd}_]*)*(?:\s+AT\s*%\S+)?\s*:\s*[\p{L}_][^;\r\n]*;", Syntax);
    private static readonly Regex Location = new(@"\A%[IQM][XBWDL]?(\*|\d+(\.\d+)*)\z", Syntax);
    private int tokenCount;

    internal void ReadSource(XElement root, string extension)
    {
        var kind = extension switch { ".TCGVL" => "GVL", ".TCPOU" => "POU", _ => "DUT" };
        var ns = root.Name.Namespace;
        if (root.Name.LocalName != "TcPlcObject")
            throw new InvalidDataException("源码需要 TcPlcObject 格式。");
        var objects = root.Elements(ns + kind).ToArray();
        if (objects.Length == 0) throw new InvalidDataException($"源码缺少 {kind} 声明。");
        foreach (var obj in objects)
        {
            var name = Name((string?)obj.Attribute("Name"));
            var declarations = obj.Elements(ns + "Declaration").ToArray();
            if (declarations.Length != 1 || declarations[0].HasElements)
                throw new InvalidDataException("源码需要唯一的声明文本。");
            var tokens = Lex(declarations[0].Value);
            if (tokens.Count == 0) throw new InvalidDataException("源码中没有声明。");
            if (kind == "DUT")
            {
                ReadDut(name, tokens);
                continue;
            }
            var global = kind == "GVL";
            var program = tokens[0].Is("PROGRAM");
            if (!global)
            {
                if (tokens[0].Is("FUNCTION")) continue; // Function locals have no persistent instance.
                if (!program && !tokens[0].Is("FUNCTION_BLOCK"))
                {
                    Warn($"无法识别 {name} 的程序声明，已跳过。");
                    continue;
                }
                if (tokens.Count < 2 || !tokens[1].Is(name))
                    throw new InvalidDataException("程序或功能块名称与声明不一致。");
            }
            var members = ReadBlocks(tokens, global);
            if (program || global)
                AddGroup(name, global ? "GVL" : "PROGRAM", members, tokens[0].Leading);
            else
                Define(name, new PlcType("FUNCTION_BLOCK", members));
        }
    }

    private void ReadDut(string name, List<Token> tokens)
    {
        if (tokens.Count < 5 || !tokens[0].Is("TYPE") || !tokens[1].Is(name) || !tokens[2].Is(":"))
            throw new InvalidDataException("DUT 类型名称或声明格式无效。");
        var end = tokens.FindIndex(t => t.Is("END_TYPE"));
        if (end < 4 || tokens.Skip(end + 1).Any(t => !t.Is(";")))
            throw new InvalidDataException("DUT 需要唯一且完整的 TYPE 声明。");

        if (tokens[3].Is("STRUCT"))
        {
            var close = tokens.FindIndex(4, t => t.Is("END_STRUCT"));
            if (close < 0 || close >= end) throw new InvalidDataException("结构体缺少 END_STRUCT。");
            var fields = new List<Field>();
            ReadFields(tokens, 4, close, fields);
            Define(name, new PlcType("STRUCT", fields));
        }
        else if (tokens[3].Is("UNION") || tokens[3].Text.StartsWith('('))
        {
            Warn($"暂不展开联合体或枚举 {name}。");
            Define(name, new PlcType(tokens[3].Is("(") ? "ENUM" : "UNION"));
        }
        else
        {
            var last = tokens.FindIndex(3, t => t.Is(";") || t.Is(":=") || t.Is("END_TYPE"));
            Define(name, TypeFromTokens(tokens, 3, last));
        }
    }

    private List<Field> ReadBlocks(List<Token> tokens, bool global)
    {
        var fields = new List<Field>();
        var index = global ? 0 : 2;
        while (index < tokens.Count)
        {
            var keyword = tokens[index++].Text.ToUpperInvariant();
            if (keyword is ";" or "END_PROGRAM" or "END_FUNCTION_BLOCK") continue;
            if (global ? keyword != "VAR_GLOBAL" : keyword != "VAR" && !keyword.StartsWith("VAR_", StringComparison.Ordinal))
                throw new InvalidDataException("无法识别变量区声明或程序继承关系。");
            var end = tokens.FindIndex(index, t => t.Is("END_VAR"));
            if (end < 0) throw new InvalidDataException("变量区缺少 END_VAR。");
            var constant = false;
            while (index < end && tokens[index].Text.ToUpperInvariant() is "CONSTANT" or "RETAIN" or "PERSISTENT" or "NON_RETAIN")
            {
                constant |= tokens[index].Is("CONSTANT");
                index++;
            }
            if (constant || keyword is not ("VAR" or "VAR_INPUT" or "VAR_OUTPUT" or "VAR_GLOBAL"))
                Warn($"已跳过{(constant ? "常量" : keyword)}声明，无法确认独立的变量地址。");
            else
                ReadFields(tokens, index, end, fields);
            index = end + 1;
        }
        return fields;
    }

    private static void ReadFields(List<Token> tokens, int start, int end, List<Field> fields)
    {
        while (start < end)
        {
            var stop = tokens.FindIndex(start, end - start, t => t.Is(";"));
            if (stop < 0) throw new InvalidDataException("变量声明缺少分号。");
            if (stop == start)
            {
                start++;
                continue;
            }

            var colon = tokens.FindIndex(start, stop - start, t => t.Is(":"));
            if (colon <= start) throw new InvalidDataException("变量声明缺少名称或类型。");
            var init = tokens.FindIndex(colon + 1, stop - colon - 1, t => t.Is(":="));
            var type = TypeFromTokens(tokens, colon + 1, init < 0 ? stop : init);
            if (type.Text.ToUpperInvariant() is "STRUCT" or "UNION" or "END_STRUCT" or "END_UNION")
                throw new InvalidDataException("请将内联复合类型单独声明为 DUT。");
            var comment = AppendComment(tokens[start].Leading, tokens[stop].Leading);
            comment = AppendComment(comment, tokens[stop].Trailing);
            var cursor = start;
            while (true)
            {
                if (cursor >= colon) throw new InvalidDataException("变量列表中缺少名称。");
                fields.Add(new Field(Name(tokens[cursor++].Text), type, comment));
                if (fields.Count > MaxNodes) throw TooManyNodes();
                if (cursor == colon) break;
                if (tokens[cursor].Is("AT") && cursor + 2 == colon && Location.IsMatch(tokens[cursor + 1].Text)) break;
                if (!tokens[cursor++].Is(",")) throw new InvalidDataException("无法识别变量名或 AT 地址声明。");
            }
            start = stop + 1;
        }
    }

    private static string? AppendComment(string? previous, string? text) =>
        string.IsNullOrEmpty(text) ? previous : Comment(previous == null ? text : previous + "\n" + text);

    private static PlcType TypeFromTokens(List<Token> tokens, int start, int end)
    {
        if (end <= start || end - start > MaxTypeLength)
            throw new InvalidDataException("变量类型缺失或过长。");
        var type = string.Join(' ', tokens.GetRange(start, end - start).Select(t => t.Text));
        return ParseType(type);
    }

    // Tokenize declarations only. Never treat a comment, string initializer or implementation as code.
    private List<Token> Lex(string source)
    {
        var tokens = new List<Token>();
        string? leading = null;
        var sameLine = false;
        var i = 0;
        while (i < source.Length)
        {
            if ((i & 4095) == 0) cancellation.ThrowIfCancellationRequested();
            var c = source[i];
            if (char.IsWhiteSpace(c))
            {
                if (c is '\n' or '\r') sameLine = false;
                i++;
                continue;
            }
            if (Pair('/', '/') || Pair('(', '*'))
            {
                var lineComment = c == '/';
                i += 2;
                var begin = i;
                if (lineComment)
                {
                    while (i < source.Length && source[i] is not ('\r' or '\n')) i++;
                }
                else
                {
                    var level = 1;
                    while (i < source.Length && level > 0)
                    {
                        if (Pair('(', '*')) { level++; i += 2; }
                        else if (Pair('*', ')')) { level--; i += 2; }
                        else i++;
                    }
                    if (level != 0) throw new InvalidDataException("源码注释没有结束。");
                }
                var text = source[begin..(lineComment ? i : i - 2)].Trim();
                // Disabled declarations often sit immediately before the next live variable.
                if (DisabledDeclaration.IsMatch(text))
                {
                    leading = null;
                    continue;
                }
                if (sameLine && tokens.Count > 0 && tokens[^1].Is(";"))
                    tokens[^1] = tokens[^1] with { Trailing = AppendComment(tokens[^1].Trailing, text) };
                else
                    leading = AppendComment(leading, text);
                continue;
            }
            if (c == '{')
            {
                var close = source.IndexOf('}', i + 1);
                if (close < 0) throw new InvalidDataException("源码属性没有结束。");
                var pragma = Spaces.Replace(source[(i + 1)..close].Trim(), " ");
                if (!pragma.Equals("attribute 'qualified_only'", StringComparison.OrdinalIgnoreCase))
                {
                    if (!pragma.StartsWith("attribute ", StringComparison.OrdinalIgnoreCase) ||
                        pragma.Contains("'hide", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("无法静态判断条件编译或隐藏声明。");
                    Warn("存在未解释的源码属性，请核对实际发布的变量。");
                }
                i = close + 1;
                continue;
            }

            var start = i;
            string token;
            if (c is '\'' or '"')
            {
                i++;
                while (i < source.Length && source[i] != c)
                    i += source[i] == '$' ? 2 : 1;
                if (i >= source.Length) throw new InvalidDataException("字符串声明没有结束。");
                i++;
                token = source[start..i];
            }
            else if (Pair(':', '='))
            {
                token = ":=";
                i += 2;
            }
            else if (c is ':' or ';' or ',')
                token = source[i++].ToString();
            else
            {
                while (i < source.Length && !char.IsWhiteSpace(source[i]) && (i == start || source[i] != '%') &&
                    source[i] is not (':' or ';' or ',' or '{' or '\'' or '"') && !Pair('(', '*') && !Pair('/', '/')) i++;
                token = source[start..i];
            }
            if (++tokenCount > 500_000) throw new InvalidDataException("源码声明过多。");
            tokens.Add(new Token(token, leading));
            leading = null;
            sameLine = true;
        }
        return tokens;

        bool Pair(char left, char right) => i + 1 < source.Length && source[i] == left && source[i + 1] == right;
    }
}
