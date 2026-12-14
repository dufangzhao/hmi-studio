using System.Globalization;
using System.Net;
using System.Net.Sockets;

namespace Hmi.Runtime.Modbus;

internal sealed class ModbusTcpTargets(string? setting)
{
    private readonly HashSet<IPEndPoint> _targets = Parse(setting);

    public bool Allows(IPEndPoint target) => _targets.Contains(target);

    public static IPEndPoint? DeviceEndpoint(string? host, int? port)
    {
        // IPAddress.TryParse also accepts abbreviated, integer and non-decimal forms.
        if (port is not (>= 1 and <= 65535) || !IPAddress.TryParse(host, out var address) ||
            address.AddressFamily != AddressFamily.InterNetwork || address.ToString() != host ||
            address.Equals(IPAddress.Any) || address.Equals(IPAddress.Broadcast)) return null;
        return new IPEndPoint(address, port.Value);
    }

    private static HashSet<IPEndPoint> Parse(string? setting)
    {
        var targets = new HashSet<IPEndPoint>();
        foreach (var entry in (setting ?? "").Split(',', StringSplitOptions.TrimEntries))
        {
            var separator = entry.IndexOf(':');
            if (separator < 0) continue;
            var port = entry[(separator + 1)..];
            if (port.Length is < 1 or > 5 || port.Any(character => !char.IsAsciiDigit(character)) ||
                !int.TryParse(port, NumberStyles.None, CultureInfo.InvariantCulture, out var number)) continue;
            if (DeviceEndpoint(entry[..separator], number) is { } target) targets.Add(target);
        }
        return targets;
    }
}
