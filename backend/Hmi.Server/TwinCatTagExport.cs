using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Xml;
using Hmi.Core;
using static Hmi.Server.TwinCatFormat;

namespace Hmi.Server;

internal static class TwinCatTagExport
{
    public static (byte[] Xml, string FileName) Write(JsonElement body, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (body.ValueKind != JsonValueKind.Object ||
            body.EnumerateObject().Any(field => field.Name is not ("groupName" or "variables")))
            throw Invalid("请求只能包含变量表名称 groupName 和变量列表 variables。");
        var groupName = ReadString(body, "groupName", "变量表名称");
        if (groupName.Length > TagSheetParser.MaxCellLength || !IsExportName(groupName))
            throw Invalid("变量表名称无效。名称只允许英文字母、数字和下划线，不能以数字开头、以下划线结尾、含连续下划线或使用保留字。");
        if (!body.TryGetProperty("variables", out var variables) || variables.ValueKind != JsonValueKind.Array ||
            variables.GetArrayLength() == 0)
            throw Invalid("请至少选择一个要导出的变量。");
        if (variables.GetArrayLength() >= TagSheetParser.MaxRows)
            throw Invalid("一次最多导出 9,999 个变量。");

        using var output = new MemoryStream();
        using (var writer = XmlWriter.Create(output, new()
        {
            Encoding = new UTF8Encoding(false),
            Indent = true,
            NewLineHandling = NewLineHandling.Entitize
        }))
        {
            WriteProjectHeader(writer);
            writer.WriteStartElement("addData");
            writer.WriteStartElement("data");
            writer.WriteAttributeString("name", GlobalVarsData);
            writer.WriteAttributeString("handleUnknown", "implementation");
            writer.WriteStartElement("globalVars");
            writer.WriteAttributeString("name", groupName);

            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var index = 0;
            var previewTextLength = 17; // Characters in the five generated import column labels.
            foreach (var variable in variables.EnumerateArray())
            {
                ct.ThrowIfCancellationRequested();
                var location = $"第 {++index} 个变量";
                if (variable.ValueKind != JsonValueKind.Object ||
                    variable.EnumerateObject().Any(field => field.Name is not ("name" or "dataType" or "description" or "initialValue")))
                    throw Invalid($"{location}只能包含名称、数据类型、说明和初始值。");
                var name = ReadString(variable, "name", $"{location}的名称");
                var fullNameLength = groupName.Length + 1 + name.Length;
                if (fullNameLength > TagSheetParser.MaxCellLength || !IsExportName(name))
                    throw Invalid($"{location}的名称无效。请使用合法的 TwinCAT 标识符，并避开保留字。");
                if (name.Length <= 128) location += $"「{name}」";
                if (!names.Add(name)) throw Invalid($"{location}与本表另一变量重名，大小写不构成区别。");

                var dataType = ReadString(variable, "dataType", $"{location}的数据类型");
                var type = PlcType(dataType) ?? throw Invalid($"{location}的数据类型不受支持。");
                var description = variable.TryGetProperty("description", out _)
                    ? ReadString(variable, "description", $"{location}的说明") : null;
                if (description is not null)
                {
                    if (description.Length > TagSheetParser.MaxCellLength)
                        throw Invalid($"{location}的说明超过 8192 个字符。");
                    try { XmlConvert.VerifyXmlChars(description); }
                    catch (XmlException) { throw Invalid($"{location}的说明含 XML 不允许的字符。"); }
                }
                var initial = variable.TryGetProperty("initialValue", out var value)
                    ? FormatValue(dataType, type, value, location) : null;

                previewTextLength += fullNameLength + groupName.Length + type.Length +
                    (description?.Length ?? 0) + (initial?.Length ?? 0);
                if (previewTextLength > TagSheetParser.MaxTextLength)
                    throw Invalid("变量表的文本总量过大，请减少导出变量。");
                WriteVariable(writer, name, type, description, initial);
                writer.Flush();
                CheckSize(output);
            }
            writer.WriteEndDocument();
        }
        ct.ThrowIfCancellationRequested();
        CheckSize(output);
        // Prefix the validated name so even a Windows device name remains a regular filename.
        var fileName = groupName.Length <= 128 ? $"TwinCAT-{groupName}.xml" : "TwinCAT.xml";
        return (output.ToArray(), fileName);
    }

    private static string ReadString(JsonElement element, string field, string location)
    {
        if (!element.TryGetProperty(field, out var value) || value.ValueKind != JsonValueKind.String)
            throw Invalid($"{location}必须是文本。");
        try { return value.GetString()!; }
        catch (InvalidOperationException) { throw Invalid($"{location}含无效字符。"); }
    }

    private static string FormatValue(string dataType, string type, JsonElement value, string location)
    {
        var invalidValue = $"{location}的初始值必须是类型范围内的 JSON 布尔值或数字。";
        if (!HmiJson.IsCompatible(dataType, value)) throw Invalid(invalidValue);
        if (type == "BOOL") return value.GetBoolean() ? "TRUE" : "FALSE";
        var culture = CultureInfo.InvariantCulture;
        if (HmiJson.TryGetInteger(value, out var integer) && type is not ("REAL" or "LREAL"))
            return integer.ToString(culture);

        var literal = type == "REAL" ? value.GetSingle().ToString("R", culture) : value.GetDouble().ToString("R", culture);
        if (literal is "0" or "-0" && HasNonzeroSignificand(value.GetRawText()))
            throw Invalid(invalidValue);
        if (literal.Contains('.')) return literal;
        var exponent = literal.IndexOf('E');
        return exponent < 0 ? literal + ".0" : literal.Insert(exponent, ".0");
    }

    private static void WriteProjectHeader(XmlWriter writer)
    {
        writer.WriteStartDocument();
        writer.WriteStartElement("project", PlcOpen.NamespaceName);
        writer.WriteStartElement("fileHeader");
        writer.WriteAttributeString("companyName", "HMI");
        writer.WriteAttributeString("productName", "HMI");
        writer.WriteAttributeString("productVersion", "1.0");
        writer.WriteAttributeString("creationDateTime", XmlConvert.ToString(DateTime.UtcNow, XmlDateTimeSerializationMode.Utc));
        writer.WriteEndElement();
        writer.WriteStartElement("contentHeader");
        writer.WriteAttributeString("name", "HMI_PLCopen_Export");
        writer.WriteStartElement("coordinateInfo");
        foreach (var language in new[] { "fbd", "ld", "sfc" })
        {
            writer.WriteStartElement(language);
            writer.WriteStartElement("scaling");
            writer.WriteAttributeString("x", "1");
            writer.WriteAttributeString("y", "1");
            writer.WriteEndElement();
            writer.WriteEndElement();
        }
        writer.WriteEndElement();
        writer.WriteEndElement();
        writer.WriteStartElement("types");
        writer.WriteElementString("dataTypes", "");
        writer.WriteElementString("pous", "");
        writer.WriteEndElement();
        writer.WriteStartElement("instances");
        writer.WriteElementString("configurations", "");
        writer.WriteEndElement();
    }

    private static void WriteVariable(XmlWriter writer, string name, string type, string? description, string? initial)
    {
        writer.WriteStartElement("variable");
        writer.WriteAttributeString("name", name);
        writer.WriteStartElement("type");
        writer.WriteElementString(type, "");
        writer.WriteEndElement();
        if (initial is not null)
        {
            writer.WriteStartElement("initialValue");
            writer.WriteStartElement("simpleValue");
            writer.WriteAttributeString("value", initial);
            writer.WriteEndElement();
            writer.WriteEndElement();
        }
        if (description is not null)
        {
            writer.WriteStartElement("documentation");
            writer.WriteElementString("xhtml", Xhtml.NamespaceName, description);
            writer.WriteEndElement();
        }
        writer.WriteEndElement();
    }

    private static void CheckSize(Stream output)
    {
        if (output.Length > TagSheetParser.MaxFileBytes) throw Invalid("导出的 XML 超过 10 MiB，请减少导出变量。");
    }

    private static TagSheetException Invalid(string message) => new(400, "INVALID_TWINCAT_EXPORT", message);
}
