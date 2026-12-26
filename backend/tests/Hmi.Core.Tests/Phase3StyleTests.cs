using System.Text.Json;
using Hmi.Core;

namespace Hmi.Core.Tests;

/// <summary>
/// G-P3-3 Fix C：节点样式实例与 Manifest 样式能力的一致性。
/// 直接走真实 <see cref="ProjectValidator.Validate"/>，不伪造清单文件或绕过 CLI 入口。
/// </summary>
public sealed class Phase3StyleTests : IDisposable
{
    private readonly string _root = Path.Combine(AppContext.BaseDirectory, "hmi-style-" + Guid.NewGuid().ToString("N"));

    public Phase3StyleTests()
    {
        Directory.CreateDirectory(Path.Combine(_root, "assets"));
        File.WriteAllText(Path.Combine(_root, "assets", "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
    }

    public void Dispose()
    {
        var target = Path.GetFullPath(_root);
        var expected = Path.Combine(AppContext.BaseDirectory, Path.GetFileName(_root));
        if (ProjectPaths.Comparer.Equals(target, expected) && Path.GetFileName(target).StartsWith("hmi-style-", StringComparison.Ordinal))
            Directory.Delete(target, recursive: true);
    }

    [Fact]
    public void LegacyManifestWithoutStyleAcceptsAllGenericDimensions()
    {
        var report = Validate(Widget("breaker-qf"), Props(
            ("tone", "warning"), ("variant", "ghost"), ("density", "compact"), ("radius", "pill")));
        Assert.True(report.Valid, Describe(report));
    }

    [Fact]
    public void LegacyWidgetRejectsDecorationItsManifestDoesNotBack()
    {
        // breaker-qf 是只读旧控件：没有 icon / labelPosition / showLabel 属性，画布会忽略这些键，
        // CLI 若放行就会出现「保存成功但界面无变化」的静默无效字段。
        var report = Validate(Widget("breaker-qf"), Props(
            ("icon", "bolt"), ("labelPosition", "left"), ("showLabel", true)));
        Assert.False(report.Valid);
        Assert.Equal(3, report.Diagnostics.Count);
        Assert.Contains(report.Diagnostics, item =>
            item.Path == "/nodes/0/props/icon" && item.Message.Contains("not supported"));
        Assert.Contains(report.Diagnostics, item =>
            item.Path == "/nodes/0/props/labelPosition" && item.Message.Contains("not supported"));
        Assert.Contains(report.Diagnostics, item =>
            item.Path == "/nodes/0/props/showLabel" && item.Message.Contains("not supported"));
    }

    [Fact]
    public void DecorationBackedByPropsSchemaIsAcceptedWithoutStyleBlock()
    {
        var properties = new Dictionary<string, WidgetProperty>
        {
            ["icon"] = new("string", "图标"),
            ["showLabel"] = new("boolean", "显示"),
            ["labelPosition"] = new("enum", "位置", Options: ["top", "left"]),
        };
        var report = Validate(Widget("status-led", null, properties), Props(
            ("icon", "assets/icon.svg"), ("showLabel", true), ("labelPosition", "left")));
        Assert.True(report.Valid, Describe(report));

        var badPosition = Validate(Widget("status-led", null, properties), Props(("labelPosition", "inside")));
        Assert.False(badPosition.Valid);
        Assert.Contains("Expected: top|left", Assert.Single(badPosition.Diagnostics).Message);
    }

    [Fact]
    public void GenericDimensionCannotWidenPastItsOwnPropsSchema()
    {
        // 控件自有 variant 只开放 solid/soft：未声明 style 也不能回退成「全部支持」，
        // 否则 CLI 接受 outline，而属性面板与渲染根本没有这个档位。
        var properties = new Dictionary<string, WidgetProperty>
        {
            ["variant"] = new("enum", "样式", Options: ["solid", "soft"]),
        };
        var widget = Widget("status-led", null, properties);
        Assert.True(Validate(widget, Props(("variant", "soft"))).Valid);
        var report = Validate(widget, Props(("variant", "outline")));
        Assert.Contains("Expected: solid|soft", Assert.Single(report.Diagnostics).Message);

        // style 声明比自有枚举更宽时同样只能收窄到实际可设置域。
        var narrowed = Widget("status-led", new WidgetStyle(Variant: ["solid", "outline"]), properties);
        var widened = Validate(narrowed, Props(("variant", "outline")));
        Assert.Contains("Expected: solid", Assert.Single(widened.Diagnostics).Message);
        Assert.True(Validate(narrowed, Props(("variant", "solid"))).Valid);
    }

    [Theory]
    [InlineData("tone", "purple", "Expected: auto|neutral|accent|warning|alarm|success")]
    [InlineData("variant", "unknown", "Expected: solid|soft|outline|ghost")]
    [InlineData("density", "huge", "Expected: compact|normal|large")]
    [InlineData("radius", "round", "Expected: none|sm|md|lg|pill")]
    public void CliRejectsIllegalEnumWithConcreteJsonPath(string key, string value, string expected)
    {
        var report = Validate(Widget("earth-switch"), Props((key, value)));
        var error = Assert.Single(report.Diagnostics);
        Assert.Equal("HMI001", error.Code);
        Assert.Equal($"/nodes/0/props/{key}", error.Path);
        Assert.Contains(value, error.Message);
        Assert.Contains(expected, error.Message);
    }

    [Fact]
    public void DeclaredStyleRejectsValueOutsideTheDeclaredSubset()
    {
        var widget = Widget("breaker-qf", new WidgetStyle(Variant: ["solid", "soft"]));
        var report = Validate(widget, Props(("variant", "outline")));
        var error = Assert.Single(report.Diagnostics);
        Assert.Equal("/nodes/0/props/variant", error.Path);
        Assert.Contains("Expected: solid|soft", error.Message);
    }

    [Fact]
    public void DeclaredStyleRejectsDimensionThatWasNotDeclared()
    {
        var widget = Widget("breaker-qf", new WidgetStyle(Tone: ["auto", "neutral"]));
        var report = Validate(widget, Props(("density", "compact")));
        var error = Assert.Single(report.Diagnostics);
        Assert.Equal("/nodes/0/props/density", error.Path);
        Assert.Contains("not declared", error.Message);
    }

    [Theory]
    [InlineData("plain", true)]
    [InlineData("badge", true)]
    [InlineData("card", true)]
    [InlineData("unknown", false)]
    public void LegacyOwnVariantKeepsItsOriginalSemantics(string value, bool valid)
    {
        // text-label 的 variant 是 plain/badge/card 的旧外观，不能被通用 four-value 枚举覆盖。
        var properties = new Dictionary<string, WidgetProperty>
        {
            ["variant"] = new("enum", "样式", Options: ["plain", "badge", "card"]),
        };
        var widget = Widget("text-label", new WidgetStyle(Tone: ["auto", "alarm"], Icon: true), properties);
        var report = Validate(widget, Props(("variant", value)));
        Assert.Equal(valid, report.Valid);
        if (!valid) Assert.Contains("not a valid 'variant'", Assert.Single(report.Diagnostics).Message);

        // 非字符串（数字、布尔、null）同样不能冒充旧外观枚举。
        var numeric = Validate(widget, Props(("variant", 1)));
        Assert.Contains("not a valid 'variant'", Assert.Single(numeric.Diagnostics).Message);
    }

    [Fact]
    public void LabelPositionAndShowLabelUseTheWidgetOwnPropertyOptions()
    {
        var properties = new Dictionary<string, WidgetProperty>
        {
            ["labelPosition"] = new("enum", "位置", Options: ["top", "left"]),
            ["showLabel"] = new("boolean", "显示"),
        };
        var widget = Widget("status-led", null, properties);
        var bad = Validate(widget, Props(("labelPosition", "right"), ("showLabel", "yes")));
        Assert.Equal(2, bad.Diagnostics.Count);
        Assert.Contains(bad.Diagnostics, item => item.Path == "/nodes/0/props/labelPosition");
        Assert.Contains(bad.Diagnostics, item => item.Path == "/nodes/0/props/showLabel");

        var ok = Validate(widget, Props(("labelPosition", "left"), ("showLabel", true)));
        Assert.True(ok.Valid, Describe(ok));
    }

    [Theory]
    [InlineData("bolt", true)]
    [InlineData(" bolt ", true)]
    [InlineData("\uFEFFbolt\uFEFF", true)]
    [InlineData("\u0085bolt\u0085", false)]
    [InlineData("   ", true)]
    [InlineData("assets/icon.svg", true)]
    [InlineData(" assets/icon.svg ", true)]
    [InlineData("\uFEFFassets/icon.svg\uFEFF", true)]
    [InlineData("assets/missing.svg", false)]
    [InlineData(" assets/missing.svg ", false)]
    [InlineData("https://evil.example/icon.svg", false)]
    [InlineData(" https://evil.example/icon.svg ", false)]
    [InlineData("assets/../project.json", false)]
    [InlineData(" assets/../project.json ", false)]
    [InlineData("\uFEFFassets/../project.json\uFEFF", false)]
    public void IconAcceptsBuiltinsAndContainedAssetsOnly(string value, bool valid)
    {
        var widget = Widget("text-label", new WidgetStyle(Icon: true));
        var report = Validate(widget, Props(("icon", value)));
        Assert.Equal(valid, report.Valid);
        if (!valid) Assert.Contains(report.Diagnostics, item => item.Path == "/nodes/0/props/icon");
    }

    [Fact]
    public void IconTrimRuleMatchesFrontendForEmptyBuiltinAndAsset()
    {
        var widget = Widget("text-label", new WidgetStyle(Icon: true));
        // 默认空值与纯空白等价：使用控件默认图形，不做任何图标覆盖。
        foreach (var empty in new[] { "", "   ", "\t\n" })
            Assert.True(Validate(widget, Props(("icon", empty))).Valid, empty);
        // 前后空白不改变内置名与工程资源路径的解析结果。
        Assert.True(Validate(widget, Props(("icon", "  bolt  "))).Valid);
        Assert.True(Validate(widget, Props(("icon", "  assets/icon.svg  "))).Valid);
    }

    [Fact]
    public void ElectricalWidgetStillRejectsDecorativeIconAfterTrim()
    {
        // 修剪后 ' bolt ' 是合法内置名，但电气控件未声明 icon 能力，CLI/服务端仍必须拒绝。
        var report = Validate(Widget("earth-switch"), Props(("icon", "  bolt  ")));
        var error = Assert.Single(report.Diagnostics);
        Assert.Equal("/nodes/0/props/icon", error.Path);
        Assert.Contains("not supported", error.Message);
    }

    [Theory]
    [InlineData("auto", true)]
    [InlineData("energized", true)]
    [InlineData("accent", true)]
    [InlineData("good", true)]
    [InlineData("warning", true)]
    [InlineData("deenergized", true)]
    [InlineData("neutral", true)]
    [InlineData("#0EA5E9", true)]
    [InlineData("#a1b2c3", true)]
    [InlineData("purple", false)]
    [InlineData("#123", false)]
    [InlineData("red;background:url(x)", false)]
    public void AppearanceColorValidatesPresetsAndSixDigitHexOnNodesAndEdges(string color, bool valid)
    {
        var nodeReport = Validate(Widget("breaker-qf"), Props(("color", color)));
        Assert.Equal(valid, nodeReport.Valid);
        if (!valid)
        {
            var err = Assert.Single(nodeReport.Diagnostics);
            Assert.Equal("HMI001", err.Code);
            Assert.Equal("/nodes/0/props/color", err.Path);
        }

        var port = new WidgetPort("p1", "right", 0.5, true);
        var widget = Widget("busbar") with { Ports = [port] };
        var project = new ProjectDefinition("1.0", "demo", "Demo", "main", "engineering-light", "simulator",
            [new("main", "Main", "screens/main.json")]);
        var screen = new ScreenDefinition("1.0", "main", "Main", 1,
            new CanvasDefinition(400, 300, 10, "--hmi-bg-canvas"),
            [
                new ScreenNode("n1", widget.Id, 10, 10, 40, 40, new Dictionary<string, JsonElement>(), new Dictionary<string, string>()),
                new ScreenNode("n2", widget.Id, 120, 10, 40, 40, new Dictionary<string, JsonElement>(), new Dictionary<string, string>()),
            ],
            [new ScreenEdge("e1", new("n1", "p1"), new("n2", "p1"), "cable", Color: color)]);
        var snapshot = new ProjectSnapshot(_root,
            Document("project.json", project),
            Document("tags.json", new TagCatalog("1.0", [], [])),
            Document("widget-manifests.bundle.json", new WidgetBundle("1.0", [widget])),
            new Dictionary<string, ProjectFile<ScreenDefinition>> { ["main"] = Document("screens/main.json", screen) });
        var edgeReport = ProjectValidator.Validate(snapshot);
        Assert.Equal(valid, edgeReport.Valid);
        if (!valid)
        {
            var err = Assert.Single(edgeReport.Diagnostics);
            Assert.Equal("HMI001", err.Code);
            Assert.Equal("/edges/0/color", err.Path);
        }
    }

    private DiagnosticsReport Validate(WidgetManifest widget, IReadOnlyDictionary<string, JsonElement> props)
    {
        var project = new ProjectDefinition("1.0", "demo", "Demo", "main", "engineering-light", "simulator",
            [new("main", "Main", "screens/main.json")]);
        var tags = new TagCatalog("1.0", [], []);
        var bundle = new WidgetBundle("1.0", [widget]);
        var screen = new ScreenDefinition("1.0", "main", "Main", 1,
            new CanvasDefinition(400, 300, 10, "--hmi-bg-canvas"),
            [new ScreenNode("n1", widget.Id, 10, 10, 40, 40, props, new Dictionary<string, string>())],
            []);
        var snapshot = new ProjectSnapshot(_root,
            Document("project.json", project),
            Document("tags.json", tags),
            Document("widget-manifests.bundle.json", bundle),
            new Dictionary<string, ProjectFile<ScreenDefinition>> { ["main"] = Document("screens/main.json", screen) });
        return ProjectValidator.Validate(snapshot);
    }

    private static ProjectFile<T> Document<T>(string path, T data) =>
        new(path, data, JsonSerializer.SerializeToElement(data, HmiJson.Options), [], "etag");

    private static WidgetManifest Widget(string id, WidgetStyle? style = null,
        IReadOnlyDictionary<string, WidgetProperty>? properties = null) =>
        new("1.0", id, "1.0.0", id, "display", "composite", new(20, 20), true, false,
            properties ?? new Dictionary<string, WidgetProperty>(), new Dictionary<string, TagSlot>(), [],
            new("none"), [], Style: style);

    private static IReadOnlyDictionary<string, JsonElement> Props(params (string Key, object Value)[] values) =>
        values.ToDictionary(item => item.Key, item => JsonSerializer.SerializeToElement(item.Value));

    private static string Describe(DiagnosticsReport report) =>
        string.Join(" | ", report.Diagnostics.Select(item => $"{item.Path} {item.Message}"));
}
