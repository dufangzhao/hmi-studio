using Hmi.Core;

namespace Hmi.Runtime.S7;

internal sealed record S7Point(TagDefinition Tag, S7Mapping Mapping)
{
    public S7Address Address => Tag.Address!.S7!;
}

internal sealed record S7ReadBlock(S7Mapping Range, IReadOnlyList<S7Point> Points, int FragmentCount);

internal static class S7ReadPlan
{
    internal const int ReadOverhead = 18; // Ack_Data (12), ReadVar (2), item (4)

    // Compile once per negotiation. Keep scalar values in one reply. A STRING wider
    // than the PLC's budget is assembled from adjacent reads before decoding it.
    public static IReadOnlyList<S7ReadBlock> Build(IReadOnlyList<S7Point> points, int pduLength)
    {
        var budget = pduLength - ReadOverhead;
        if (budget < 8) throw new ArgumentOutOfRangeException(nameof(pduLength));
        var blocks = new List<S7ReadBlock>();
        foreach (var area in points.GroupBy(p => (p.Mapping.AreaCode, p.Mapping.DbNumber)))
        {
            var ordered = area.OrderBy(p => p.Mapping.ByteOffset).ToArray();
            for (var i = 0; i < ordered.Length;)
            {
                var start = ordered[i].Mapping.ByteOffset;
                var end = start;
                var first = i;
                while (i < ordered.Length)
                {
                    var next = ordered[i].Mapping;
                    var limit = next.ByteOffset + next.ByteLength;
                    if (next.ByteOffset > end || limit - start > budget && i != first) break;
                    end = Math.Max(end, limit);
                    i++;
                    if (end - start > budget) break;
                }
                var group = ordered[first..i];
                var count = (end - start + budget - 1) / budget;
                for (var offset = start; offset < end; offset += budget)
                    blocks.Add(new(new(area.Key.AreaCode, area.Key.DbNumber, offset, null,
                        Math.Min(budget, end - offset)), group, count));
            }
        }
        return blocks;
    }
}
