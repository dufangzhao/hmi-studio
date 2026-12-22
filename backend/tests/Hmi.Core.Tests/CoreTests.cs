using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Core;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class CoreTests
{
    [Theory]
    [InlineData(true, "good", "energized")]
    [InlineData(false, "simulated", "deenergized")]
    [InlineData(true, "bad", "unknown")]
    [InlineData(false, "uncertain", "unknown")]
    public void SeriesSwitchPropagatesAtPortLevel(bool closed, string quality, string expected)
    {
        var state = Solve(Screen, Bundle, Value(Status, closed, quality));
        Assert.Equal("energized", state.Ports["qf:top"]);
        Assert.Equal(expected, state.Ports["qf:bottom"]);
        Assert.Equal(expected, state.Ports["bus:p20"]);
        Assert.Equal(expected, state.Ports["bus:p2"]);
        Assert.Equal(expected, state.Ports["bus:p19"]);
        Assert.Equal(expected, state.Edges["down"]);
        Assert.Equal(expected, state.Nodes["image"]);
    }

    [Theory]
    [InlineData("botom", false)]
    [InlineData("indicator", true)]
    public void InvalidConductionPairIsDiagnosedAndMakesDownstreamUnknown(string invalidPort, bool includeValidPair)
    {
        using var fixture = new SampleProject();
        var breaker = Bundle.Widgets[2];
        var invalid = breaker with
        {
            Ports = [.. breaker.Ports, new("indicator", "right", 0.5, false)],
            Topology = breaker.Topology with
            {
                Conduction = breaker.Topology.Conduction! with
                {
                    Pairs = includeValidPair ? [["top", "bottom"], ["top", invalidPort]] : [["top", invalidPort]]
                }
            }
        };
        var bundle = Bundle with { Widgets = [.. Bundle.Widgets.Take(2), invalid, Bundle.Widgets[3]] };
        fixture.Save(BundleFile, bundle);
        var error = Assert.Single(fixture.Load().Report.Diagnostics);
        Assert.Equal("HMI001", error.Code);
        Assert.Equal("error", error.Severity);
        Assert.Equal(BundleFile, error.File);
        Assert.Equal("/widgets/2/topology/conduction/pairs", error.Path);
        Assert.Contains(invalidPort, error.Message);

        var state = Solve(Screen, bundle, Value(Status, true, "good"));
        Assert.Equal("energized", state.Ports["qf:top"]);
        Assert.Equal("unknown", state.Ports["qf:bottom"]);
        Assert.Equal("unknown", state.Edges["down"]);
        Assert.Equal("unknown", state.Nodes["image"]);
    }

    [Fact]
    public void DynamicSwitchMayConductThroughAGeneratedPort()
    {
        using var fixture = new SampleProject();
        fixture.Edit(BundleFile, json =>
        {
            var breaker = json["widgets"]![2]!;
            breaker["dynamicPorts"] = true;
            breaker["topology"]!["conduction"]!["pairs"]![0]![1] = "p1";
        });
        fixture.Edit(ScreenFile, json => json["edges"]![1]!["source"]!["portId"] = "p1");
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var snapshot = Assert.IsType<ProjectSnapshot>(load.Snapshot);
        var state = Solve(snapshot.Screens["main"].Data, snapshot.Widgets.Data, Value(Status, true));
        Assert.Equal("energized", state.Ports["qf:p1"]);
        Assert.Equal("energized", state.Edges["down"]);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public void DuplicateConductionPortIsDiagnosedAndMakesDownstreamUnknown(bool visualPortFirst, bool closed)
    {
        using var fixture = new SampleProject();
        var breaker = Bundle.Widgets[2];
        var visualPort = breaker.Ports[1] with { Electrical = false };
        var duplicate = breaker with
        {
            Ports = visualPortFirst ? [breaker.Ports[0], visualPort, breaker.Ports[1]] : [.. breaker.Ports, visualPort]
        };
        var bundle = Bundle with { Widgets = [.. Bundle.Widgets.Take(2), duplicate, Bundle.Widgets[3]] };
        fixture.Save(BundleFile, bundle);

        var load = fixture.Load();
        Assert.NotNull(load.Snapshot);
        Assert.False(load.Report.Valid);
        Assert.Contains(load.Report.Diagnostics, error => error is
            { Code: "HMI003", Severity: "error", File: BundleFile, Path: "/widgets/2/ports/2/id" });
        Assert.Contains(load.Report.Diagnostics, error => error is
            { Code: "HMI001", Severity: "error", File: BundleFile, Path: "/widgets/2/topology/conduction/pairs" });

        var state = Solve(Screen, bundle, Value(Status, closed, "good"));
        Assert.Equal("energized", state.Ports["qf:top"]);
        Assert.Equal("unknown", state.Ports["qf:bottom"]);
        Assert.Equal("unknown", state.Edges["down"]);
        Assert.Equal("unknown", state.Nodes["image"]);
    }

    [Fact]
    public void MalformedJsonReportsOneBasedLineAndByteColumn()
    {
        using var fixture = new SampleProject();
        File.WriteAllText(fixture.PathFor(ScreenFile), "{\n  \"schemaVersion\": \"1.0\",\n  \"é\": @\n}");
        var error = Assert.Single(fixture.Load().Report.Diagnostics);
        Assert.Equal("HMI001", error.Code);
        Assert.Equal(ScreenFile, error.File);
        Assert.Equal(3, error.Line);
        Assert.Equal(9, error.Column);

        var normal = JsonSerializer.SerializeToElement(Diagnostic.Error("HMI009", ScreenFile, "/edges/0", "Unknown endpoint."),
            new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
        Assert.False(normal.TryGetProperty("line", out _));
        Assert.False(normal.TryGetProperty("column", out _));
    }

    [Fact]
    public void DefiniteParallelPathWinsInARingAndSupportsReverseFeed()
    {
        var screen = Screen with
        {
            Nodes = [.. Screen.Nodes, Node("second-source", "power"),
                Node("parallel", "breaker", new Dictionary<string, string> { ["status"] = "second.status" })],
            Edges =
            [
                .. Screen.Edges,
                Edge("a", "source", "out", "parallel", "top"),
                Edge("b", "parallel", "bottom", "bus", "p4"),
                Edge("c", "second-source", "out", "bus", "p5")
            ]
        };
        var state = Solve(screen, Bundle, Value(Status, false, "uncertain"), Value("second.status", true));
        Assert.All(state.Edges.Values, value => Assert.Equal("energized", value));

        var alternate = screen with { Edges = screen.Edges.Where(edge => edge.Id is not ("b" or "up")).ToArray() };
        state = Solve(alternate, Bundle, Value(Status, true), Value("second.status", false));
        Assert.Equal("energized", state.Ports["qf:top"]);
        Assert.Equal("deenergized", state.Ports["parallel:bottom"]);
    }

    [Theory]
    [InlineData("good", true, "energized")]
    [InlineData("simulated", false, "deenergized")]
    [InlineData("bad", false, "unknown")]
    [InlineData("uncertain", true, "unknown")]
    public void SourceConditionsSeedBothPasses(string quality, bool value, string expected)
    {
        var source = Bundle.Widgets[0] with { Topology = new("source", SourceWhen: new("active", ToJson(true))) };
        var screen = Screen with
        {
            Nodes = [Screen.Nodes[0] with { TagBindings = new Dictionary<string, string> { ["active"] = "power" } },
                .. Screen.Nodes.Skip(1)]
        };
        var bundle = Bundle with { Widgets = [source, .. Bundle.Widgets.Skip(1)] };
        var state = Solve(screen, bundle, Value("power", value, quality), Value(Status, true));
        Assert.Equal(expected, state.Ports["image:in"]);
        Assert.Equal("unknown", Solve(screen, bundle, Value(Status, true)).Edges["fanout"]);
    }

    [Fact]
    public void EquipmentImageMayConductAndSignalEdgesCannotTransferPower()
    {
        var image = Screen.Nodes[3] with
        {
            Props = new Dictionary<string, JsonElement> { ["topologyRole"] = ToJson("conductor") }
        };
        var screen = Screen with
        {
            Nodes = [.. Screen.Nodes.Take(3), image, Node("isolated", "busbar")],
            Edges = [.. Screen.Edges, Edge("signal", "image", "out", "isolated", "p1") with { Kind = "signal" }]
        };
        var state = Solve(screen, Bundle, Value(Status, true));
        Assert.Equal("energized", state.Ports["image:out"]);
        Assert.Equal("deenergized", state.Ports["isolated:p1"]);
    }

    [Fact]
    public void EnabledImagePortsAndSocketKeysMatchTheCanvasContract()
    {
        var image = Node("设备:1", "equipment-image", props: new Dictionary<string, JsonElement>
        {
            ["topologyRole"] = ToJson("conductor"),
            ["enabledPorts"] = ToJson(new[] { "in" })
        });
        var screen = Screen with
        {
            Nodes = [Screen.Nodes[0], image],
            Edges = [Edge("feed", "source", "out", image.Id, "in")]
        };
        var state = Solve(screen, Bundle);
        Assert.Equal("energized", state.Ports["%E8%AE%BE%E5%A4%87%3A1:in"]);
        Assert.DoesNotContain("%E8%AE%BE%E5%A4%87%3A1:out", state.Ports.Keys);
    }

    [Fact]
    public void ReferencesContainDotIdsLabelsAndAlarmFlags()
    {
        using var fixture = new SampleProject();
        var snapshot = fixture.Snapshot();
        Assert.True(fixture.Load().Report.Valid);
        var references = TagRefFinder.Find(snapshot, Status);
        Assert.True(references.AlarmConfigured);
        Assert.True(references.AlarmEnabled);
        var node = Assert.Single(references.NodeRefs);
        Assert.Equal(new NodeRef("main", "Main", "qf", "breaker", "1QF", "status"), node);
        Assert.False(TagRefFinder.Find(snapshot, "unknown").AlarmConfigured);
        var renamed = snapshot with { Project = snapshot.Project with { Data = snapshot.Project.Data with {
            Screens = snapshot.Project.Data.Screens.Select(s => s with { Title = "主接线" }).ToArray()
        } } };
        Assert.Equal("主接线", Assert.Single(TagRefFinder.Find(renamed, Status).NodeRefs).ScreenTitle);
        var main = snapshot.Project.Data.Screens.First(entry => entry.Id == "main");
        var spaced = snapshot with { Project = snapshot.Project with { Data = snapshot.Project.Data with {
            Screens = [main, main with { Id = " main " }]
        } } };
        Assert.Equal(" main ", spaced.ScreenReference(" main "));
        Assert.Equal("main", spaced.ScreenReference(" main"));
        Assert.Null(spaced.ScreenReference("   "));
    }

    [Theory]
    [InlineData("HMI001")]
    [InlineData("HMI002")]
    [InlineData("HMI003")]
    [InlineData("HMI004")]
    [InlineData("HMI005")]
    [InlineData("HMI006")]
    [InlineData("HMI007")]
    [InlineData("HMI008")]
    [InlineData("HMI009")]
    [InlineData("HMI010")]
    [InlineData("HMI011")]
    [InlineData("HMI012")]
    [InlineData("HMI013")]
    [InlineData("HMI014")]
    public void ValidatorReportsContractDiagnostic(string code)
    {
        using var fixture = new SampleProject();
        switch (code)
        {
            case "HMI001": File.WriteAllText(fixture.PathFor(ScreenFile), "{"); break;
            case "HMI002": fixture.Edit("project.json", json => { json.Remove("schemaVersion"); }); break;
            case "HMI003": fixture.Edit(ScreenFile, json => json["nodes"]!.AsArray().Add(json["nodes"]![0]!.DeepClone())); break;
            case "HMI004": fixture.Edit(ScreenFile, json => json["nodes"]![0]!["widgetId"] = "absent"); break;
            case "HMI005": fixture.Edit(ScreenFile, json => json["nodes"]![1]!["tagBindings"]!.AsObject().Remove("status")); break;
            case "HMI006": fixture.Edit(ScreenFile, json => json["nodes"]![1]!["tagBindings"]!["status"] = "absent"); break;
            case "HMI007": fixture.Edit(ScreenFile, json => json["nodes"]![1]!["tagBindings"]!["status"] = "temperature"); break;
            case "HMI008": fixture.Edit(ScreenFile, json => json["nodes"]![1]!["tagBindings"]!["cmdClose"] = Status); break;
            case "HMI009": fixture.Edit(ScreenFile, json => json["edges"]![1]!["target"]!["portId"] = "p0"); break;
            case "HMI010": fixture.Edit("tags.json", json => json["tags"]![4]!["alarm"]!["l"] = 90); break;
            case "HMI011": fixture.Edit("tags.json", json => json["tags"]![4]!["address"] =
                JsonNode.Parse("""{"modbus":{"area":"holdingRegister","offset":12,"scale":0}}""")); break;
            case "HMI012": fixture.Edit(ScreenFile, json => json["nodes"]![3]!["props"]!["image"] = "../project.json"); break;
            case "HMI013": fixture.Edit("tags.json", json =>
                {
                    for (var i = 0; i < 2; i++) json["tags"]![i]!["address"] = JsonNode.Parse("""{"s7":{"spec":"DB1.DBX0.0"}}""");
                }); break;
            case "HMI014": fixture.Edit(ScreenFile, json => json["nodes"]![1]!["x"] = 1500); break;
        }

        var report = fixture.Load().Report;
        var warning = code is "HMI013" or "HMI014";
        Assert.Contains(report.Diagnostics, diagnostic => diagnostic.Code == code &&
            diagnostic.Severity == (warning ? "warn" : "error"));
        Assert.Equal(warning, report.Valid);
    }

    [Theory]
    [InlineData("deadband")]
    [InlineData("delaySec")]
    public void SchemaPreservesSpecificAlarmDiagnostic(string property)
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json => json["tags"]![4]!["alarm"]![property] = -1);
        Assert.Contains(fixture.Load().Report.Diagnostics, diagnostic => diagnostic.Code == "HMI010");
    }

    [Fact]
    public void SlotMatchingPrefersStaticSlotsAndRejectsAmbiguousDynamicSlots()
    {
        using var fixture = new SampleProject();
        fixture.Edit(BundleFile, json =>
        {
            var image = json["widgets"]![3]!;
            image["dynamicSlots"]!["^temp"] = image["dynamicSlots"]!["^temp[1-6]$"]!.DeepClone();
        });
        Assert.Contains(fixture.Load().Report.Diagnostics, diagnostic => diagnostic.Code == "HMI001" &&
            diagnostic.Path.EndsWith("/temp1", StringComparison.Ordinal));
        fixture.Edit(BundleFile, json =>
        {
            var image = json["widgets"]![3]!;
            image["tagSlots"]!["temp1"] = image["dynamicSlots"]!["^temp[1-6]$"]!.DeepClone();
        });
        Assert.True(fixture.Load().Report.Valid);
    }

    [Fact]
    public void LoaderAppliesDefaultsAndRejectsNonCamelCase()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json => json["tags"]![4]!["address"] =
            JsonNode.Parse("""{"modbus":{"area":"holdingRegister","offset":12,"bias":2.5}}"""));
        var address = fixture.Snapshot().Tags.Data.Tags[4].Address!.Modbus!;
        Assert.Equal(1, address.Scale);
        Assert.Equal("ABCD", address.ByteOrder);
        Assert.Equal(2.5, address.Bias);
        fixture.Edit("tags.json", json => json["tags"]![4]!["InitialQuality"] = "bad");
        Assert.False(fixture.Load().Report.Valid);
    }

    [Theory]
    [InlineData("12e1", true)]
    [InlineData("65535.0", true)]
    [InlineData("65536", false)]
    [InlineData("-1", false)]
    [InlineData("1.000000000000000000000000000000001", false)]
    public void IntegerCommandCompatibilityChecksRangeAndExactValue(string literal, bool expected)
    {
        using var json = JsonDocument.Parse(literal);
        Assert.Equal(expected, HmiJson.IsCompatible("uint16", json.RootElement));
    }

    private static TopologyState Solve(ScreenDefinition screen, WidgetBundle bundle, params TagRuntimeValue[] values) =>
        new TopologySolver().Solve(screen, bundle, values.ToDictionary(value => value.Id));
}
