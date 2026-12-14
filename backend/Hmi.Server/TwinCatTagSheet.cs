using System.Xml;
using System.Xml.Linq;
using static Hmi.Server.TwinCatFormat;

namespace Hmi.Server;

internal static partial class TagSheetParser
{
    private const int MaxSheets = 256;
    private const int MaxTwinCatDepth = 64;

    private static ParsedTagSheet ParseTwinCat(Stream input, bool tcgvl, int sheetIndex, CancellationToken ct)
    {
        var xml = ReadTwinCatXml(input, ct);
        var ns = tcgvl ? XNamespace.None : PlcOpen;
        if (xml.Name != (tcgvl ? ns + "TcPlcObject" : ns + "project"))
            throw InvalidTwinCatFile(tcgvl ? "需要 TcPlcObject/GVL 变量文件。" : "需要 PLCopen tc6_0200 项目 XML。");

        var candidates = tcgvl ? xml.Elements("GVL") :
            xml.Elements(ns + "addData").Elements(ns + "data")
                .Where(data => (string?)data.Attribute("name") == GlobalVarsData)
                .Elements(ns + "globalVars");
        var tables = candidates.Take(MaxSheets + 1).ToArray();
        if (tables.Length == 0) throw InvalidTwinCatFile("未找到可定位的结构化全局变量表。");
        if (tables.Length > MaxSheets) throw Limit("文件最多可包含 256 个全局变量表。");
        var sheets = new string[tables.Length];
        for (var index = 0; index < tables.Length; index++)
        {
            ct.ThrowIfCancellationRequested();
            var name = (string?)tables[index].Attribute(tcgvl ? "Name" : "name");
            if (name?.Length > MaxCellLength) throw Limit("变量表名称超过 8192 个字符。");
            if (!IsIdentifier(name)) throw InvalidTwinCatFile($"第 {Line(tables[index])} 行的变量表缺少有效名称。");
            sheets[index] = name!;
        }
        if (sheetIndex < 0 || sheetIndex >= sheets.Length) throw InvalidSheet();

        var table = tables[sheetIndex];
        var group = sheets[sheetIndex];
        var selection = new TagSheetSelection(sheets, sheetIndex);
        TagSheetException Error(int line, string message) => new(400, "INVALID_TWINCAT_VARIABLE",
            $"变量表「{Label(group)}」（第 {sheetIndex + 1} 个表）{(tcgvl ? "声明" : "XML")}第 {line} 行：{message}", selection);
        var variables = tcgvl ? ReadGvl(table, Error, ct) : ReadPlcOpen(table, Error, ct);
        var rows = new List<ParsedTagRow>();
        var budget = new SheetBudget();
        AddRow(["信号编号", "信号名称", "分组", "数据类型", "初始值"]);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var variable in variables)
        {
            ct.ThrowIfCancellationRequested();
            if (variable.Name?.Length > MaxCellLength || variable.Type.Length > MaxCellLength ||
                variable.InitialValue?.Length > MaxCellLength)
                throw Limit("变量名称、类型或初始值超过 8192 个字符。");
            if (!IsIdentifier(variable.Name) || IsReserved(variable.Name!))
                throw Error(variable.Line, "变量名称缺失或无效。");
            if (!names.Add(variable.Name!))
                throw Error(variable.Line, $"变量「{Label(variable.Name!)}」与本表另一变量重名，大小写不构成区别。");
            if (!IsPlcType(variable.Type))
                throw Error(variable.Line, $"变量「{Label(variable.Name!)}」的类型不受支持。");
            if (variable.InitialValue is { } value && !IsLiteral(variable.Type, value.Trim()))
                throw Error(variable.Line, $"变量「{Label(variable.Name!)}」的初始值不是该类型范围内的简单字面量。");
            AddRow([$"{group}.{variable.Name}", variable.Description, group, variable.Type, variable.InitialValue]);
        }
        ct.ThrowIfCancellationRequested();
        if (rows.Count == 1)
            throw Error(tcgvl ? 1 : Line(table), "变量表没有可导入的变量。");
        return new(sheets, sheetIndex, rows, [], tcgvl ? "tcgvl" : "plcopen");

        void AddRow(object?[] cells)
        {
            var row = rows.Count + 1;
            budget.CheckShape(row, cells.Length);
            for (var column = 0; column < cells.Length; column++)
                budget.Add(cells[column], row, column + 1);
            rows.Add(new(row, cells));
        }
    }

    private static XElement ReadTwinCatXml(Stream input, CancellationToken ct)
    {
        var settings = new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            MaxCharactersInDocument = MaxFileBytes,
            IgnoreComments = true,
            IgnoreProcessingInstructions = true
        };
        try
        {
            // Check depth and node count before allocating the tree. The stream is a bounded,
            // read-only view of the upload and checks cancellation on both passes.
            using (var guard = XmlReader.Create(input, settings))
            {
                var nodes = 0;
                while (guard.Read())
                {
                    ct.ThrowIfCancellationRequested();
                    if (guard.Depth > MaxTwinCatDepth) throw Limit("TwinCAT XML 的嵌套层级超过 64 层。");
                    nodes += 1 + guard.AttributeCount;
                    if (nodes > MaxCells) throw Limit("TwinCAT XML 包含过多节点。");
                }
            }
            input.Position = 0;
            using var reader = XmlReader.Create(input, settings);
            return XDocument.Load(reader, LoadOptions.SetLineInfo | LoadOptions.PreserveWhitespace).Root!;
        }
        catch (XmlException error)
        {
            ct.ThrowIfCancellationRequested();
            throw InvalidTwinCatFile($"XML 无法读取（第 {error.LineNumber} 行）。请检查文件格式，且不要使用 DTD。");
        }
    }

    private static IEnumerable<TwinCatVariable> ReadPlcOpen(XElement table, Func<int, string, TagSheetException> error,
        CancellationToken ct)
    {
        var ns = PlcOpen;
        if (ExtraAttributes(table, "name") || HasLooseText(table))
            throw error(Line(table), "变量表含不受支持的存储修饰或声明。");
        foreach (var variable in table.Elements())
        {
            ct.ThrowIfCancellationRequested();
            if (variable.Name == ns + "addData")
            {
                CheckPlcOpenNotes(variable, error, ct);
                continue;
            }
            if (variable.Name == ns + "documentation") continue;
            if (variable.Name != ns + "variable")
                throw error(Line(variable), "变量表含无法识别的声明节点。");

            var name = (string?)variable.Attribute("name");
            TagSheetException BadVariable(string message) => error(Line(variable),
                IsIdentifier(name) && name!.Length <= 128 ? $"变量「{name}」{message}" : message);
            if (ExtraAttributes(variable, "name") || HasLooseText(variable) ||
                variable.Elements().Any(child => child.Name != ns + "type" &&
                    child.Name != ns + "initialValue" && child.Name != ns + "documentation"))
                throw BadVariable("含不受支持的声明或存储修饰。");

            var type = SingleChild(variable, ns + "type");
            var primitive = type is null ? null : SingleChild(type);
            if (type is null || primitive is null || ExtraAttributes(type) || primitive.Name.Namespace != ns ||
                primitive.HasElements || ExtraAttributes(primitive) || HasLooseText(primitive))
                throw BadVariable("类型不是受支持的基本类型声明。");

            string? initial = null;
            if (variable.Element(ns + "initialValue") is not null)
            {
                var initialNode = SingleChild(variable, ns + "initialValue");
                var simple = initialNode is null ? null : SingleChild(initialNode);
                if (initialNode is null || ExtraAttributes(initialNode) || simple?.Name != ns + "simpleValue" ||
                    simple.HasElements || HasLooseText(simple) || ExtraAttributes(simple, "value") ||
                    simple.Attribute("value") is not { } literal)
                    throw BadVariable("初始值不是受支持的简单字面量声明。");
                initial = literal.Value;
            }

            string? description = null;
            if (variable.Element(ns + "documentation") is not null)
            {
                var documentation = SingleChild(variable, ns + "documentation");
                var xhtml = documentation is null ? null : SingleChild(documentation);
                if (documentation is null || ExtraAttributes(documentation) ||
                    xhtml?.Name != Xhtml + "xhtml" || xhtml.HasElements)
                    throw BadVariable("说明不是受支持的纯文本。");
                description = xhtml.Value;
            }
            yield return new(name, primitive.Name.LocalName, initial, description, Line(variable));
        }
    }

    private static void CheckPlcOpenNotes(XElement notes, Func<int, string, TagSheetException> error, CancellationToken ct)
    {
        if (HasLooseText(notes)) throw error(Line(notes), "变量表含无法识别的附加声明。");
        foreach (var data in notes.Elements())
        {
            ct.ThrowIfCancellationRequested();
            var name = (string?)data.Attribute("name");
            if (data.Name != PlcOpen + "data") throw error(Line(data), "变量表含无法识别的附加声明。");
            // TwinCAT can emit a textual copy of the interface. The structured variables are authoritative.
            if (name is "http://www.3s-software.com/plcopenxml/interfaceasplaintext" or
                "http://www.3s-software.com/plcopenxml/objectid") continue;
            var attributes = SingleChild(data);
            var attribute = attributes is null ? null : SingleChild(attributes);
            if (name != "http://www.3s-software.com/plcopenxml/attributes" ||
                attributes?.Name != PlcOpen + "Attributes" || attribute?.Name != PlcOpen + "Attribute" ||
                (string?)attribute.Attribute("Name") != "qualified_only" ||
                !string.IsNullOrEmpty((string?)attribute.Attribute("Value")) || attribute.HasElements ||
                HasLooseText(attribute) || ExtraAttributes(attribute, "Name", "Value"))
                throw error(Line(data), "变量表含不受支持的附加声明或属性。");
        }
    }

    private static IEnumerable<TwinCatVariable> ReadGvl(XElement table, Func<int, string, TagSheetException> error,
        CancellationToken ct)
    {
        var declaration = SingleChild(table);
        if (declaration?.Name != "Declaration" || declaration.HasElements || ExtraAttributes(declaration) ||
            ExtraAttributes(table, "Name", "Id"))
            throw error(1, "GVL 需要一段纯文本 Declaration。");
        return new TwinCatDeclaration(declaration.Value, error, ct).Read();
    }

    private static XElement? SingleChild(XElement element, XName? name = null)
    {
        using var children = (name is null ? element.Elements() : element.Elements(name)).GetEnumerator();
        if (!children.MoveNext() || HasLooseText(element)) return null;
        var child = children.Current;
        return children.MoveNext() ? null : child;
    }

    private static bool ExtraAttributes(XElement element, params string[] allowed) =>
        element.Attributes().Any(attr => !attr.IsNamespaceDeclaration &&
            (attr.Name.Namespace != XNamespace.None || !allowed.Contains(attr.Name.LocalName)));

    private static bool HasLooseText(XElement element) =>
        element.Nodes().OfType<XText>().Any(node => !string.IsNullOrWhiteSpace(node.Value));

    private static int Line(XElement element) => ((IXmlLineInfo)element).LineNumber;

    private static string Label(string value) => value.Length <= 128 ? value : value[..128] + "…";

    private static TagSheetException InvalidTwinCatFile(string message) => new(400, "INVALID_TWINCAT_FILE", message);
}

internal readonly record struct TwinCatVariable(string? Name, string Type, string? InitialValue, string? Description, int Line);
