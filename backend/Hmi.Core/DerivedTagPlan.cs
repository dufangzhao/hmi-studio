using System.Text.Json;

namespace Hmi.Core;

// Validation and execution share the same dependencies, including every branch of intCases.
internal sealed record DerivedTagStep(TagDefinition Tag, string[] Inputs, bool Valid);

internal static class DerivedTagPlan
{
    internal static IReadOnlyList<DerivedTagStep> Compile(TagCatalog catalog, Action<string, string>? report = null)
    {
        if (!catalog.Tags.Any(t => t.Derived is not null)) return [];
        var tags = catalog.Tags.ToLookup(t => t.Id, StringComparer.Ordinal);
        var steps = new Dictionary<string, DerivedTagStep>(StringComparer.Ordinal);
        var remaining = new Dictionary<string, int>(StringComparer.Ordinal);
        var dependents = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        var ready = new Queue<string>();
        for (var index = 0; index < catalog.Tags.Count; index++)
        {
            var tag = catalog.Tags[index];
            if (tag.Derived is not { } rule || steps.ContainsKey(tag.Id)) continue;
            var valid = tags[tag.Id].Count() == 1;
            var inputs = new HashSet<string>(StringComparer.Ordinal);
            void Error(string field, string message)
            {
                valid = false;
                report?.Invoke($"/tags/{index}/{field}", $"派生信号「{tag.Id}」{message}");
            }
            void CheckInputs(IReadOnlyList<string>? ids, string path)
            {
                if (ids is null) return;
                for (var i = 0; i < ids.Count; i++)
                {
                    var id = ids[i];
                    inputs.Add(id);
                    if (ProjectValidator.IsBlankTagId(id) || tags[id].Count() != 1 ||
                        tags[id].First() is not { DataType: "bool", Access: "ro" or "rw" })
                        Error($"{path}/{i}", $"引用的「{id}」必须是唯一存在且可读取的布尔信号。");
                }
            }
            void CheckMatch(IReadOnlyList<string>? on, IReadOnlyList<string>? off, string path)
            {
                CheckInputs(on, path + "/allTrue");
                CheckInputs(off, path + "/allFalse");
                if (on is not null && off is not null && on.Intersect(off, StringComparer.Ordinal).Any())
                    Error(path, "不能要求同一信号同时为真和假。");
            }
            void CheckNumber(long value, string path)
            {
                if (!HmiJson.IsCompatible(tag.DataType, JsonSerializer.SerializeToElement(value)))
                    Error(path, $"的结果 {value} 超出 {tag.DataType} 的范围。");
            }

            if (tag.Access != "ro") Error("access", "必须设为只读。");
            if (rule.CombineWithSource && (tag.DataType != "bool" || tag.Address is null))
                Error("derived/combineWithSource", "只有具备硬件地址的布尔信号才能合并原始读数。");
            var matches = rule.AllTrue is not null || rule.AllFalse is not null;
            var integerOptions = rule.Cases is not null || rule.DefaultValue.HasValue;
            switch (rule.Op)
            {
                case "allTrue" or "anyTrue":
                    if (tag.DataType != "bool" || rule.Inputs is not { Count: > 0 } || matches || integerOptions)
                        Error("derived", "必须是布尔类型，且只使用非空的 inputs 列表作为条件。");
                    CheckInputs(rule.Inputs, "derived/inputs");
                    break;
                case "boolMatch":
                    CheckMatch(rule.AllTrue, rule.AllFalse, "derived");
                    if (tag.DataType != "bool" || inputs.Count == 0 || rule.Inputs is not null || integerOptions)
                        Error("derived", "必须是布尔类型，且只使用 allTrue 或 allFalse 指定至少一个条件。");
                    break;
                case "intCases":
                    if (tag.DataType is not ("uint16" or "int16" or "uint32" or "int32") ||
                        rule.Cases is not { Count: > 0 } || matches || rule.Inputs is not null)
                        Error("derived", "必须是整数类型，且只使用非空的 cases 列表作为条件。");
                    if (rule.DefaultValue is { } fallback) CheckNumber(fallback, "derived/defaultValue");
                    for (var i = 0; i < rule.Cases?.Count; i++)
                    {
                        var branch = rule.Cases[i];
                        var path = $"derived/cases/{i}";
                        CheckMatch(branch.AllTrue, branch.AllFalse, path);
                        CheckNumber(branch.Value, path + "/value");
                    }
                    break;
                default:
                    Error("derived/op", "的计算方式无效。");
                    break;
            }

            steps.Add(tag.Id, new(tag, [.. inputs], valid));
            var count = 0;
            foreach (var input in inputs)
            {
                if (tags[input].FirstOrDefault()?.Derived is null) continue;
                if (!dependents.TryGetValue(input, out var downstream)) dependents.Add(input, downstream = []);
                downstream.Add(tag.Id);
                count++;
            }
            remaining.Add(tag.Id, count);
            if (count == 0) ready.Enqueue(tag.Id);
        }

        // Kahn's algorithm keeps long chains off the call stack. Invalid development
        // projects can still open, but no unresolved step may retain a previous value.
        var ordered = new List<DerivedTagStep>(steps.Count);
        while (ready.TryDequeue(out var id))
        {
            ordered.Add(steps[id]);
            if (!dependents.TryGetValue(id, out var downstream)) continue;
            foreach (var next in downstream)
                if (--remaining[next] == 0) ready.Enqueue(next);
        }
        if (ordered.Count < steps.Count)
            for (var i = 0; i < catalog.Tags.Count; i++)
            {
                var id = catalog.Tags[i].Id;
                if (!remaining.Remove(id, out var count) || count == 0) continue;
                report?.Invoke($"/tags/{i}/derived", $"派生信号「{id}」存在循环依赖或依赖了循环中的信号。");
                ordered.Add(steps[id] with { Valid = false });
            }
        return ordered;
    }
}
