using System.Net;
using Hmi.Runtime.Modbus;

namespace Hmi.Runtime.S7;

// Use the same canonical IPv4 parser as Modbus. Never resolve project-provided DNS names.
internal sealed class S7Targets(string? setting)
{
    private readonly ModbusTcpTargets _targets = new(string.Join(',',
        (setting ?? "").Split(',', StringSplitOptions.TrimEntries)
            .Select(item => item.Contains(':') ? item : item + ":102")));

    public bool Allows(IPEndPoint target) => _targets.Allows(target);
}
