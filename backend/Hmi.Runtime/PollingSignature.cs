using Hmi.Core;

namespace Hmi.Runtime;

// Created only after the target, enabled flag and read plan have passed the protocol's checks.
// Include admission per tag: e.g. omitted and explicit Modbus byte order can deserialize identically.
internal sealed class PollingSignature
{
    private readonly DeviceDefinition _device;
    private readonly (string Id, string DataType, string Access, TagAddress? Address, bool Readable)[] _points;

    public PollingSignature(DeviceDefinition device, IEnumerable<TagDefinition> assigned, IReadOnlyList<string> readable)
    {
        _device = device;
        var ids = readable.ToHashSet(StringComparer.Ordinal);
        _points = assigned.OrderBy(tag => tag.Id, StringComparer.Ordinal)
            .Select(tag => (tag.Id, tag.DataType, tag.Access, tag.Address, ids.Contains(tag.Id))).ToArray();
    }

    public bool Matches(PollingSignature? other) =>
        other is not null && _device == other._device && _points.AsSpan().SequenceEqual(other._points);
}
