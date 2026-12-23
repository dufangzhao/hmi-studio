using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime;

// One evaluator per catalog. The store holds its lock until the entire batch, including
// downstream steps, is visible. A merged result must never become its own PLC input.
internal sealed class DerivedTagEvaluator
{
    private readonly IReadOnlyList<DerivedTagStep> _steps;
    private readonly Dictionary<string, DerivedTagStep> _byId;
    private readonly Dictionary<string, TagRuntimeValue> _raw = new(StringComparer.Ordinal);
    private readonly bool _simulator;
    private static readonly JsonElement True = JsonSerializer.SerializeToElement(true);
    private static readonly JsonElement False = JsonSerializer.SerializeToElement(false);

    public DerivedTagEvaluator(TagCatalog catalog, bool simulator, Func<string, TagRuntimeValue?> previous)
    {
        _simulator = simulator;
        _steps = DerivedTagPlan.Compile(catalog);
        _byId = _steps.ToDictionary(step => step.Tag.Id, StringComparer.Ordinal);
        foreach (var step in _steps)
            if (step.Tag.Derived!.CombineWithSource && previous(step.Tag.Id) is { } source)
                _raw.Add(source.Id, source);
    }

    public bool Contains(string id) => _byId.ContainsKey(id);
    public TagRuntimeValue? Raw(string id) => _raw.GetValueOrDefault(id);
    public void Remove(string id) => _raw.Remove(id);

    // A physical command must check the current connection and write fence of
    // every underlying source, even when the result was decided by one true bit.
    public bool AllSourcesCurrent(string id, Func<string, bool> current)
    {
        var pending = new Stack<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        pending.Push(id);
        while (pending.TryPop(out var next))
        {
            if (!seen.Add(next)) continue;
            if (!_byId.TryGetValue(next, out var step))
            {
                if (!current(next)) return false;
                continue;
            }
            if (!step.Valid || step.Tag.Derived!.CombineWithSource && !current(next)) return false;
            foreach (var input in step.Inputs) pending.Push(input);
        }
        return true;
    }

    public bool AcceptSource(TagRuntimeValue sample)
    {
        if (!_byId.TryGetValue(sample.Id, out var step)) return false;
        if (step.Tag.Derived!.CombineWithSource) _raw[sample.Id] = sample;
        return true;
    }

    public void Evaluate(IReadOnlyDictionary<string, TagRuntimeValue> values, HashSet<string>? changed,
        long timestamp, Action<TagRuntimeValue> publish)
    {
        foreach (var step in _steps)
        {
            var id = step.Tag.Id;
            if (changed is not null && !changed.Contains(id) && !step.Inputs.Any(changed.Contains)) continue;
            var simulated = _simulator;
            var rule = step.Tag.Derived!;
            var result = !step.Valid ? HmiJson.Null : rule.Op == "intCases" ? Integer() : Boolean();
            var quality = result.ValueKind == JsonValueKind.Null ? "uncertain" : simulated ? "simulated" : "good";
            publish(new(id, result, quality, timestamp));
            changed?.Add(id);

            bool? Read(TagRuntimeValue? sample)
            {
                if (sample is null || !HmiJson.IsUsableQuality(sample.Quality)) return null;
                if (sample.Quality == "simulated") simulated = true;
                return sample.Value.ValueKind switch
                {
                    JsonValueKind.True => true,
                    JsonValueKind.False => false,
                    _ => null
                };
            }

            bool? EvalBool(string input) => Read(values.GetValueOrDefault(input));

            // A known mismatch never hides a missing input in a strict match.
            bool? Match(IReadOnlyList<string>? on, IReadOnlyList<string>? off)
            {
                var matches = true;
                foreach (var input in on ?? [])
                {
                    if (EvalBool(input) is not { } value) return null;
                    matches &= value;
                }
                foreach (var input in off ?? [])
                {
                    if (EvalBool(input) is not { } value) return null;
                    matches &= !value;
                }
                return matches;
            }

            JsonElement Boolean()
            {
                bool? value;
                if (rule.Op == "anyTrue")
                {
                    value = false;
                    foreach (var input in step.Inputs) value |= EvalBool(input);
                }
                else value = rule.Op == "allTrue" ? Match(step.Inputs, null) : Match(rule.AllTrue, rule.AllFalse);
                // Lifted bool OR preserves a definite fault even if its peer is unavailable.
                if (rule.CombineWithSource) value |= Read(Raw(id));
                return value switch { true => True, false => False, null => HmiJson.Null };
            }

            JsonElement Integer()
            {
                // An earlier definite match wins. An unresolved higher-priority case
                // prevents choosing a lower-priority value or the default.
                foreach (var branch in rule.Cases!)
                    switch (Match(branch.AllTrue, branch.AllFalse))
                    {
                        case true: return JsonSerializer.SerializeToElement(branch.Value);
                        case null: return HmiJson.Null;
                    }
                return rule.DefaultValue is { } fallback ? JsonSerializer.SerializeToElement(fallback) : HmiJson.Null;
            }
        }
    }
}
