using System.Globalization;
using TwinCAT.Ads;

namespace Hmi.Runtime.Ads;

public sealed record AdsEndpoint(string AmsNetId, int AdsPort)
{
    public override string ToString() => $"{AmsNetId}:{AdsPort}";
}

/// <summary>
/// Fail-closed allowlist for Beckhoff TwinCAT ADS targets configured via <c>HMI_ADS_TARGETS</c>.
/// Supports exact 6-segment AmsNetId entries and <c>local:&lt;port&gt;</c> rules.
/// </summary>
public sealed class AdsTargets
{
    public const string EnvironmentVariableName = "HMI_ADS_TARGETS";
    public const string LocalAlias = "local";
    public const string LoopbackAmsNetId = "127.0.0.1.1.1";
    private const string EmptyAmsNetId = "0.0.0.0.0.0";
    private const string BroadcastAmsNetId = "255.255.255.255.255.255";

    private readonly HashSet<AdsEndpoint> _exactTargets = [];
    private readonly HashSet<int> _localPorts = [];
    private readonly string? _localAmsNetId;

    public AdsTargets(string? setting, string? localAmsNetId = null)
    {
        if (TryParseCanonicalNetId(localAmsNetId, out var canonicalLocal))
            _localAmsNetId = canonicalLocal;

        Parse(setting, _exactTargets, _localPorts);
    }

    public bool HasAllowedTargets => _exactTargets.Count > 0 || _localPorts.Count > 0;

    internal string? LocalAmsNetId => _localAmsNetId;

    public bool Allows(AdsEndpoint target)
    {
        if (_exactTargets.Contains(target)) return true;
        if (!_localPorts.Contains(target.AdsPort)) return false;

        return string.Equals(target.AmsNetId, LocalAlias, StringComparison.Ordinal) ||
               string.Equals(target.AmsNetId, LoopbackAmsNetId, StringComparison.Ordinal) ||
               (_localAmsNetId is not null && string.Equals(target.AmsNetId, _localAmsNetId, StringComparison.Ordinal));
    }

    public bool Allows(string? amsNetId, int? adsPort) =>
        ParseEndpoint(amsNetId, adsPort) is { } endpoint && Allows(endpoint);

    public static AdsTargets FromEnvironment(string? localAmsNetId = null) =>
        new(Environment.GetEnvironmentVariable(EnvironmentVariableName), localAmsNetId ?? TryResolveLocalAmsNetId());

    public static string? TryResolveLocalAmsNetId()
    {
        try
        {
            var local = AmsNetId.Local?.ToString();
            return TryParseCanonicalNetId(local, out var canonical) ? canonical : null;
        }
        catch
        {
            return null;
        }
    }

    public static AdsEndpoint? ParseEndpoint(string? amsNetId, int? adsPort)
    {
        if (adsPort is not (>= 1 and <= 65535) || string.IsNullOrEmpty(amsNetId)) return null;
        if (string.Equals(amsNetId, LocalAlias, StringComparison.Ordinal))
            return new AdsEndpoint(LocalAlias, adsPort.Value);
        return TryParseCanonicalNetId(amsNetId, out var canonical)
            ? new AdsEndpoint(canonical, adsPort.Value)
            : null;
    }

    public static bool TryParseCanonicalNetId(string? value, out string canonical)
    {
        canonical = "";
        if (string.IsNullOrEmpty(value) || value.Length is < 11 or > 23) return false;

        var segments = 0;
        var index = 0;
        while (index < value.Length)
        {
            var start = index;
            while (index < value.Length && value[index] != '.') index++;

            var len = index - start;
            if (len is < 1 or > 3) return false;
            if (len > 1 && value[start] == '0') return false;

            var octet = 0;
            for (var i = start; i < index; i++)
            {
                var ch = value[i];
                if (!char.IsAsciiDigit(ch)) return false;
                octet = octet * 10 + (ch - '0');
            }
            if (octet > 255) return false;

            segments++;
            if (index < value.Length)
            {
                // Trailing dot is invalid.
                if (index == value.Length - 1) return false;
                index++;
            }
        }

        if (segments != 6) return false;
        if (string.Equals(value, EmptyAmsNetId, StringComparison.Ordinal) ||
            string.Equals(value, BroadcastAmsNetId, StringComparison.Ordinal))
            return false;

        canonical = value;
        return true;
    }

    private static void Parse(string? setting, HashSet<AdsEndpoint> exactTargets, HashSet<int> localPorts)
    {
        if (string.IsNullOrWhiteSpace(setting)) return;
        foreach (var entry in setting.Split(',', StringSplitOptions.TrimEntries))
        {
            if (entry.Length == 0) continue;
            var separator = entry.IndexOf(':');
            if (separator <= 0 || separator != entry.LastIndexOf(':')) continue;

            var portText = entry[(separator + 1)..];
            if (!TryParsePort(portText, out var port)) continue;

            var targetText = entry[..separator];
            if (ParseEndpoint(targetText, port) is not { } endpoint) continue;

            if (string.Equals(endpoint.AmsNetId, LocalAlias, StringComparison.Ordinal))
                localPorts.Add(endpoint.AdsPort);
            else
                exactTargets.Add(endpoint);
        }
    }

    private static bool TryParsePort(string text, out int port)
    {
        port = 0;
        if (text.Length is < 1 or > 5 || text[0] == '0') return false;
        foreach (var ch in text)
            if (!char.IsAsciiDigit(ch)) return false;
        return int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out port) &&
               port is >= 1 and <= 65535;
    }
}
