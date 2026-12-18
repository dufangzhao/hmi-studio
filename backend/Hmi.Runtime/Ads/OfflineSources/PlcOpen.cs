using System.Xml.Linq;

namespace Hmi.Runtime.Ads;

internal sealed partial class OfflineCatalog
{
    internal OfflineSymbolSet ReadPlcOpen(XElement root)
    {
        var ns = root.Name.Namespace;
        if (root.Name.LocalName != "project" || ns.NamespaceName is not
            ("http://www.plcopen.org/xml/tc6_0200" or "http://www.plcopen.org/xml/tc6_0201" or
             "http://www.plcopen.org/xml/tc6_0100" or "http://www.plcopen.org/xml/tc6.xsd"))
            throw new InvalidDataException("需要 PLCopen 项目 XML。");
        Warn("PLCopen XML 可能只导出部分变量，不能据此确认已有变量已删除。");
        var definitions = root.Elements(ns + "types");
        foreach (var data in definitions.Elements(ns + "dataTypes").Elements(ns + "dataType"))
            Define(XmlName(data), ReadXmlType(data, "baseType"));

        var configurations = root.Elements(ns + "instances").Elements(ns + "configurations").Elements(ns + "configuration");
        var resources = configurations.Elements(ns + "resource");
        var instances = resources.Elements(ns + "pouInstance").Concat(resources.Elements(ns + "task").Elements(ns + "pouInstance"))
            .ToLookup(i => (string?)i.Attribute("typeName"), StringComparer.OrdinalIgnoreCase);
        var pouNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var pou in definitions.Elements(ns + "pous").Elements(ns + "pou"))
        {
            cancellation.ThrowIfCancellationRequested();
            var name = XmlName(pou);
            if (!pouNames.Add(name)) throw new InvalidDataException("PLCopen 中的程序或功能块重名。");
            var kind = (string?)pou.Attribute("pouType");
            if (kind == "function") continue;
            if (kind is not ("program" or "functionBlock") || Single(pou, "interface") is not { } iface)
            {
                Warn($"已跳过无法识别的程序声明 {name}。");
                continue;
            }
            var members = new List<Field>();
            foreach (var section in iface.Elements())
            {
                if (section.Name == ns + "localVars" || section.Name == ns + "inputVars" || section.Name == ns + "outputVars")
                    members.AddRange(ReadVariables(section));
                else if (section.Name != ns + "documentation" && section.Name != ns + "addData")
                    Warn($"已跳过 {name} 中不能确认独立地址的变量区。");
            }
            if (kind == "functionBlock")
                Define(name, new PlcType("FUNCTION_BLOCK", members));
            else if (instances.Contains(name))
            {
                CheckMembers(members);
                var description = Documentation(pou);
                var program = new PlcType("PROGRAM", members);
                foreach (var instance in instances[name])
                {
                    if (roots.Count >= MaxNodes) throw TooManyNodes();
                    roots.Add(new Field(XmlName(instance), program, description));
                }
            }
            else
                AddGroup(name, "PROGRAM", members, Documentation(pou));
        }

        // TwinCAT also exports a plain text copy of the interface under addData. Only use structured entries.
        var vendorTables = root.Elements(ns + "addData").Elements(ns + "data")
            .Where(d => (string?)d.Attribute("name") == "http://www.3s-software.com/plcopenxml/globalvars")
            .Elements(ns + "globalVars");
        var tables = configurations.Elements(ns + "globalVars").Concat(resources.Elements(ns + "globalVars"))
            .Concat(vendorTables).Concat(root.Elements(ns + "globalVars"));
        foreach (var table in tables)
        {
            var variables = ReadVariables(table);
            if (table.Attribute("name") is null)
            {
                Warn("未命名的全局变量表没有限定前缀，请核对实际地址。");
                roots.AddRange(variables);
            }
            else
                AddGroup(XmlName(table), "GVL", variables, Documentation(table));
        }
        if (roots.Count == 0 && types.Count == 0)
            throw new InvalidDataException("PLCopen 文件没有可识别的变量表、程序或类型定义。");
        return Build("xml", (string?)Single(root, "contentHeader")?.Attribute("name"));
    }

    private List<Field> ReadVariables(XElement group)
    {
        var ns = group.Name.Namespace;
        var members = new List<Field>();
        if ((string?)group.Attribute("constant") is "true" or "1")
        {
            Warn("已跳过 PLCopen 常量区。");
            return members;
        }
        foreach (var item in group.Elements())
        {
            cancellation.ThrowIfCancellationRequested();
            if (item.Name != ns + "variable")
            {
                if (item.Name != ns + "documentation" && item.Name != ns + "addData")
                    Warn("PLCopen 变量区中存在无法识别的条目。");
                continue;
            }
            members.Add(new Field(XmlName(item), ReadXmlType(item, "type"), Documentation(item)));
        }
        CheckMembers(members);
        return members;
    }

    private PlcType ReadXmlType(XElement owner, string elementName)
    {
        var ns = owner.Name.Namespace;
        var children = Single(owner, elementName)?.Elements().Take(2).ToArray();
        if (children is not [var type] || type.Name.Namespace != ns)
            throw new InvalidDataException("PLCopen 变量必须有唯一类型。");

        var kind = type.Name.LocalName;
        switch (kind)
        {
            case "derived":
                var name = (string?)type.Attribute("name");
                if (name is not { Length: > 0 and <= MaxTypeLength } || !SymbolPath.IsMatch(name))
                    throw new InvalidDataException("PLCopen 自定义类型缺少有效名称。");
                return new PlcType(name);
            case "struct":
                return new PlcType("STRUCT", ReadVariables(type));
            case "array":
                var dimensions = type.Elements(ns + "dimension").Select(d =>
                    Dimension(Integer((string?)d.Attribute("lower")), Integer((string?)d.Attribute("upper")))).ToArray();
                return ArrayOf(dimensions, ReadXmlType(type, "baseType"));
            case "string" or "wstring" or "STRING" or "WSTRING":
                var length = (string?)type.Attribute("length");
                var text = kind.ToUpperInvariant();
                return ParseType(length == null ? text : $"{text}({length})");
            case "pointer" or "reference":
                return new PlcType(kind, Reference: true);
            default:
                if (type.HasElements)
                {
                    Warn($"PLCopen 复合类型 {Name(kind)} 暂不支持直接绑定。");
                    return new PlcType(kind, []);
                }
                return new PlcType(Name(kind));
        }
    }

    private static string XmlName(XElement element) => Name((string?)element.Attribute("name"));

    private static string? Documentation(XElement element) => Comment(Single(element, "documentation")?.Value);
}
