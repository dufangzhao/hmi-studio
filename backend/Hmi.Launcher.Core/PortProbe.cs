using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace Hmi.Launcher.Core;

public enum PortStatusKind
{
    Available,
    InUse,
    Invalid,
}

public sealed record PortProbeResult(PortStatusKind Kind, int Port, string Message);

public static class PortProbe
{
    public static PortProbeResult Check(int port, BindScope scope = BindScope.Localhost)
    {
        if (port is < 1 or > 65535)
            return new(PortStatusKind.Invalid, port, "端口无效");

        // Fast passive inspection first via IPGlobalProperties
        try
        {
            var listeners = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners();
            foreach (var ep in listeners)
            {
                if (ep.Port != port) continue;
                if (scope == BindScope.Lan ||
                    ep.Address.Equals(IPAddress.Any) ||
                    ep.Address.Equals(IPAddress.IPv6Any) ||
                    IPAddress.IsLoopback(ep.Address))
                {
                    return new(PortStatusKind.InUse, port, $"端口 {port} 已被占用");
                }
            }
        }
        catch (NetworkInformationException)
        {
            // Fall back to direct socket probe below.
        }

        var bindAddr = scope == BindScope.Lan ? IPAddress.Any : IPAddress.Loopback;
        try
        {
            using var listener = new TcpListener(bindAddr, port);
            listener.Start();
            listener.Stop();
            return new(PortStatusKind.Available, port, "端口可用");
        }
        catch (SocketException)
        {
            return new(PortStatusKind.InUse, port, $"端口 {port} 已被占用");
        }
    }

    public static int? ExtractPrimaryPort(string urls)
    {
        var first = (urls ?? "")
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .FirstOrDefault();
        if (string.IsNullOrWhiteSpace(first)) return null;
        var normalized = first
            .Replace("://*", "://127.0.0.1", StringComparison.OrdinalIgnoreCase)
            .Replace("://+", "://127.0.0.1", StringComparison.OrdinalIgnoreCase);
        return Uri.TryCreate(normalized, UriKind.Absolute, out var uri) && uri.Port is >= 1 and <= 65535
            ? uri.Port
            : null;
    }
}
