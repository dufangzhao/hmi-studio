using System.Text.Json;

namespace Hmi.Core;

public sealed record TopologyState(string ScreenId, IReadOnlyDictionary<string, string> Nodes,
    IReadOnlyDictionary<string, string> Ports, IReadOnlyDictionary<string, string> Edges);

public sealed class TopologySolver
{
    private const int Always = -1;
    private const int Uncertain = -2;
    private CompiledScreen? _cached;

    public TopologyState Solve(ScreenDefinition screen, WidgetBundle bundle, IReadOnlyDictionary<string, TagRuntimeValue> values)
    {
        // Snapshots replace their screen and bundle records when either file changes.
        var plan = Volatile.Read(ref _cached);
        if (plan is null || !ReferenceEquals(screen, plan.Screen) || !ReferenceEquals(bundle, plan.Bundle))
        {
            plan = Compile(screen, bundle);
            Volatile.Write(ref _cached, plan);
        }

        var conditions = plan.Conditions.Select(Evaluate).ToArray();
        var energized = Traverse(allowUncertain: false);
        var possible = Traverse(allowUncertain: true, energized);

        return new(screen.Id,
            plan.Nodes.ToDictionary(node => node.Id, node => Aggregate(node.Ports), StringComparer.Ordinal),
            plan.PortKeys.Select((key, index) => (key, value: State(index)))
                .ToDictionary(port => port.key, port => port.value, StringComparer.Ordinal),
            plan.Edges.ToDictionary(edge => edge.Id, edge => edge.Source < 0 || edge.Target < 0
                ? "deenergized" : AggregateEdge(edge.Source, edge.Target), StringComparer.Ordinal));

        bool? Evaluate(BoundCondition condition)
        {
            if (condition.TagId is null || !values.TryGetValue(condition.TagId, out var tag) ||
                !HmiJson.IsUsableQuality(tag.Quality) ||
                tag.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined ||
                condition.Expected.ValueKind == JsonValueKind.Undefined)
                return null;
            return JsonElement.DeepEquals(tag.Value, condition.Expected);
        }

        bool Allows(int condition, bool allowUncertain) => condition switch
        {
            Always => true,
            Uncertain => allowUncertain,
            _ => conditions[condition] is true || allowUncertain && conditions[condition] is null
        };

        bool[] Traverse(bool allowUncertain, bool[]? definite = null)
        {
            var reached = new bool[plan.PortKeys.Count];
            var queue = new Queue<int>(plan.PortKeys.Count);

            if (definite is not null)
                for (var index = 0; index < definite.Length; index++)
                    if (definite[index]) Enqueue(index);

            foreach (var source in plan.Sources)
                if (Allows(source.Condition, allowUncertain))
                    foreach (var port in source.Ports) Enqueue(port);

            while (queue.TryDequeue(out var current))
                foreach (var arc in plan.Adjacency[current])
                    if (Allows(arc.Condition, allowUncertain) && Allows(arc.SecondCondition, allowUncertain))
                        Enqueue(arc.Target);

            return reached;

            void Enqueue(int port)
            {
                if (reached[port]) return;
                reached[port] = true;
                queue.Enqueue(port);
            }
        }

        string State(int port) =>
            energized[port] ? "energized" : possible[port] ? "unknown" : "deenergized";

        string Aggregate(int[] ports)
        {
            var unknown = false;
            foreach (var port in ports)
            {
                if (energized[port]) return "energized";
                unknown |= possible[port];
            }
            return unknown ? "unknown" : "deenergized";
        }

        string AggregateEdge(int source, int target) => energized[source] || energized[target] ? "energized" :
            possible[source] || possible[target] ? "unknown" : "deenergized";
    }

    public static string PortKey(string nodeId, string portId) =>
        $"{Uri.EscapeDataString(nodeId)}:{Uri.EscapeDataString(portId)}";

    private static CompiledScreen Compile(ScreenDefinition screen, WidgetBundle bundle)
    {
        var widgets = bundle.Widgets.DistinctBy(widget => widget.Id)
            .ToDictionary(widget => widget.Id, widget => new WidgetRules(widget), StringComparer.Ordinal);
        var referenced = screen.Edges.SelectMany(edge => new[] { edge.Source, edge.Target }).ToLookup(endpoint => endpoint.NodeId);
        var indices = new Dictionary<Endpoint, int>();
        var keys = new List<string>();
        var adjacency = new List<List<Arc>>();
        var nodes = new List<(string Id, int[] Ports)>();
        var edges = new List<(string Id, int Source, int Target)>();
        var sources = new List<(int[] Ports, int Condition)>();
        var conditions = new List<BoundCondition>();

        foreach (var node in screen.Nodes.DistinctBy(node => node.Id))
        {
            if (!widgets.TryGetValue(node.WidgetId, out var rules) || rules.Role(node) is "none")
            {
                nodes.Add((node.Id, []));
                continue;
            }

            var role = rules.Role(node);
            // Keep a potentially electrical endpoint in the graph even if a visual declaration came first.
            var ports = rules.Ports(node, referenced[node.Id].Select(port => port.PortId))
                .Where(port => port.Value || role == "switch" && rules.AmbiguousConductionPorts.Contains(port.Key))
                .Select(port => AddPort(node.Id, port.Key)).ToArray();
            nodes.Add((node.Id, ports));
            var topology = rules.Manifest.Topology;
            switch (role)
            {
                case "source":
                    sources.Add((ports, topology.SourceWhen is { } source
                        ? AddCondition(node, source.WhenSlot, source.Expected) : Always));
                    break;
                case "conductor":
                    // A star has the same connectivity as a clique and scales linearly with port count.
                    for (var index = 1; index < ports.Length; index++) Link(ports[0], ports[index], Always);
                    break;
                case "switch" when node.WidgetId == "vfd-converter" && WidgetRules.IsMode(node, "isolationMode", "conditional"):
                    // A known stop or fault opens the path even when the other input is unknown.
                    var running = AddCondition(node, "running", JsonSerializer.SerializeToElement(true));
                    var healthy = node.TagBindings.ContainsKey("fault")
                        ? AddCondition(node, "fault", JsonSerializer.SerializeToElement(false)) : Always;
                    // Only propagate the supply towards the drive output. A separate
                    // supply at the bottom must not change the input's state.
                    var top = Index(new(node.Id, "top"));
                    var bottom = Index(new(node.Id, "bottom"));
                    if (top >= 0 && bottom >= 0) adjacency[top].Add(new(bottom, running, healthy));
                    break;
                case "switch" when topology.Conduction is { } conduction:
                    var pairs = (conduction.Pairs ?? []).Select(pair => pair.Count == 2
                        ? (First: Index(new(node.Id, pair[0])), Second: Index(new(node.Id, pair[1])))
                        : (First: -1, Second: -1)).ToArray();
                    if (rules.AmbiguousConductionPorts.Count > 0 || pairs.Any(pair => pair.First < 0 || pair.Second < 0))
                    {
                        // An ambiguous or unresolved pair makes the switch's internal connectivity uncertain.
                        for (var index = 1; index < ports.Length; index++) Link(ports[0], ports[index], Uncertain);
                        break;
                    }
                    var when = conduction.Mode == "always" ? Always : AddCondition(node, conduction.WhenSlot, conduction.Expected);
                    foreach (var (first, second) in pairs) Link(first, second, when);
                    break;
            }
        }

        foreach (var edge in screen.Edges.DistinctBy(edge => edge.Id))
        {
            var nonElectrical = edge.Kind is "signal" or "mechanical";
            var from = nonElectrical ? -1 : Index(edge.Source);
            var to = nonElectrical ? -1 : Index(edge.Target);
            edges.Add((edge.Id, from, to));
            Link(from, to, Always);
        }

        return new(screen, bundle, keys, adjacency, nodes, edges, sources, conditions);

        int AddPort(string nodeId, string portId)
        {
            var index = keys.Count;
            indices.Add(new(nodeId, portId), index);
            keys.Add(PortKey(nodeId, portId));
            adjacency.Add([]);
            return index;
        }

        int Index(Endpoint port) => indices.GetValueOrDefault(port, -1);

        void Link(int first, int second, int condition)
        {
            if (first < 0 || second < 0) return;
            adjacency[first].Add(new(second, condition));
            adjacency[second].Add(new(first, condition));
        }

        int AddCondition(ScreenNode node, string? slot, JsonElement expected)
        {
            var index = conditions.Count;
            conditions.Add(new(slot is null ? null : node.TagBindings.GetValueOrDefault(slot), expected));
            return index;
        }
    }

    private readonly record struct Arc(int Target, int Condition, int SecondCondition = Always);
    private readonly record struct BoundCondition(string? TagId, JsonElement Expected);
    private sealed record CompiledScreen(ScreenDefinition Screen, WidgetBundle Bundle, List<string> PortKeys,
        List<List<Arc>> Adjacency, List<(string Id, int[] Ports)> Nodes, List<(string Id, int Source, int Target)> Edges,
        List<(int[] Ports, int Condition)> Sources, List<BoundCondition> Conditions);
}
