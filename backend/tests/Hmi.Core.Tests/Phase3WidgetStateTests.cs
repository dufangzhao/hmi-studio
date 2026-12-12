using System.Text.Json;
using Hmi.Core;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

/// <summary>
/// G-P3-3 Fix A 的核心拓扑回归：熔断器条件导通与电缆头固定连接。
/// 只读复用既有 <see cref="TopologySolver"/>，不修改求解器实现。
/// </summary>
public sealed class Phase3WidgetStateTests
{
    private static readonly WidgetManifest Source = Widget("source", "source",
        [new("out", "bottom", 0.5, true)]);

    private static readonly WidgetManifest Fuse = Widget("fuse", "switch",
        [new("top", "top", 0.5, true), new("bottom", "bottom", 0.5, true)],
        new("conditional", "blown", ToJson(false), [["top", "bottom"]]),
        new Dictionary<string, TagSlot> { ["blown"] = new("Blown", ["bool"], "read", false) });

    private static readonly WidgetManifest CableHead = Widget("cable-head", "conductor",
        [new("top", "top", 0.5, true), new("bottom", "bottom", 0.5, true)],
        new("always", Pairs: [["top", "bottom"]]),
        new Dictionary<string, TagSlot> { ["status"] = new("Status", ["bool"], "read", true) });

    private static readonly WidgetManifest EarthSwitch = Widget("earth-switch", "switch",
        [new("top", "top", 0.5, true), new("bottom", "bottom", 0.5, true)],
        new("conditional", "status", ToJson(true), [["top", "bottom"]]),
        new Dictionary<string, TagSlot> { ["status"] = new("Status", ["bool"], "read", true) });

    private static readonly WidgetManifest Load = Widget("load", "terminal",
        [new("in", "top", 0.5, true)]);

    [Theory]
    [InlineData("simulated", false, "energized")]
    [InlineData("good", false, "energized")]
    [InlineData("simulated", true, "deenergized")]
    [InlineData("good", true, "deenergized")]
    [InlineData("bad", false, "unknown")]
    [InlineData("uncertain", true, "unknown")]
    public void FuseConditionalConductionFollowsReliableBlownFeedback(string quality, bool blown, string expected)
    {
        var state = Solve(FuseScreen(), FuseBundle(), Runtime("fu.blown", ToJson(blown), quality));
        Assert.Equal("energized", state.Ports["fu:top"]);
        Assert.Equal(expected, state.Ports["fu:bottom"]);
        Assert.Equal(expected, state.Ports["load:in"]);
    }

    [Fact]
    public void FuseMissingOrNullFeedbackLeavesDownstreamUnknown()
    {
        foreach (var values in new[]
        {
            Array.Empty<TagRuntimeValue>(),
            new[] { Runtime("fu.blown", HmiJson.Null, "simulated") },
        })
        {
            var state = new TopologySolver().Solve(FuseScreen(), FuseBundle(),
                values.ToDictionary(value => value.Id));
            Assert.Equal("energized", state.Ports["fu:top"]);
            Assert.Equal("unknown", state.Ports["fu:bottom"]);
            Assert.Equal("unknown", state.Ports["load:in"]);
        }
    }

    [Fact]
    public void CableHeadFixedConductionDoesNotRewriteExternalTopologyFromStatusFeedback()
    {
        // status=false 只影响画面着色，固定连接的真实端口拓扑仍由电源决定。
        var state = Solve(CableScreen(), CableBundle(),
            Runtime("cable.status", ToJson(false), "simulated"));
        Assert.Equal("energized", state.Ports["cable:top"]);
        Assert.Equal("energized", state.Ports["cable:bottom"]);
        Assert.Equal("energized", state.Ports["load:in"]);
    }

    [Theory]
    [InlineData("simulated", true, "energized")]
    [InlineData("simulated", false, "deenergized")]
    [InlineData("bad", true, "unknown")]
    [InlineData("uncertain", false, "unknown")]
    public void EarthSwitchConductionOnlyFollowsReliableBooleanFeedback(string quality, bool closed, string expected)
    {
        var state = Solve(EarthScreen(), EarthBundle(),
            Runtime("qe.status", ToJson(closed), quality));
        Assert.Equal("energized", state.Ports["qe:top"]);
        Assert.Equal(expected, state.Ports["qe:bottom"]);
        Assert.Equal(expected, state.Ports["load:in"]);
    }

    [Fact]
    public void EarthSwitchNullFeedbackIsUnknownForTheSolver()
    {
        // Gate 样例：quality=simulated + value=null 必须按未知传播，而非确定分位。
        var state = Solve(EarthScreen(), EarthBundle(),
            Runtime("qe.status", HmiJson.Null, "simulated"));
        Assert.Equal("energized", state.Ports["qe:top"]);
        Assert.Equal("unknown", state.Ports["qe:bottom"]);
        Assert.Equal("unknown", state.Ports["load:in"]);
    }

    private static TopologyState Solve(ScreenDefinition screen, WidgetBundle bundle,
        params TagRuntimeValue[] values) =>
        new TopologySolver().Solve(screen, bundle, values.ToDictionary(value => value.Id));

    private static WidgetBundle FuseBundle() => new("1.0", [Source, Fuse, Load]);

    private static WidgetBundle CableBundle() => new("1.0", [Source, CableHead, Load]);

    private static WidgetBundle EarthBundle() => new("1.0", [Source, EarthSwitch, Load]);

    private static ScreenDefinition FuseScreen() => Screen("fuse", "fu", "blown", "fu.blown");

    private static ScreenDefinition CableScreen() => Screen("cable-head", "cable", "status", "cable.status");

    private static ScreenDefinition EarthScreen() => Screen("earth-switch", "qe", "status", "qe.status");

    private static ScreenDefinition Screen(string widgetId, string nodeId, string slot, string tagId) =>
        new("1.0", "main", "Main", 1,
            new(1000, 700, 10, "--hmi-bg-canvas"),
            [
                Node("src", "source"),
                Node(nodeId, widgetId, new Dictionary<string, string> { [slot] = tagId }),
                Node("load", "load"),
            ],
            [
                Edge("feed", "src", "out", nodeId, "top"),
                Edge("load", nodeId, "bottom", "load", "in"),
            ]);

    private static TagRuntimeValue Runtime(string id, JsonElement value, string quality) =>
        new(id, value, quality, 1);

    private static WidgetManifest Widget(string id, string role, IReadOnlyList<WidgetPort> ports,
        Conduction? conduction = null, IReadOnlyDictionary<string, TagSlot>? slots = null) =>
        new("1.0", id, "1.0.0", id, "electrical", "svg", new(20, 20), true, true,
            new Dictionary<string, WidgetProperty>(), slots ?? new Dictionary<string, TagSlot>(), ports,
            new(role, conduction), []);
}
