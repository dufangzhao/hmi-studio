using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Ads.Control;
using Hmi.Runtime.Modbus;
using Hmi.Runtime.S7;

namespace Hmi.Runtime;

internal sealed record LiveControl(AdsTargets AdsTargets, ModbusTcpTargets ModbusTargets,
    IAdsWriteClientFactory AdsClients, ILiveWriteSession Session)
{
    public S7Targets S7Targets { get; init; } = new(null);
}

// GuardAsync runs the final synchronous decision under the session lock. Never await
// a device there. The gateway retains its device semaphore through readback and audit.
internal interface ILiveWriteSession
{
    bool TryClaimCommand(string id, string requestId);
    Task<WriteResult?> GuardAsync(ProjectSnapshot expected, LiveWrite write, bool dispatch,
        Func<Func<TagDefinition, bool>, WriteResult?> whenReady);
    Task<bool> CompleteAsync(LiveWrite write, WriteResult outcome);
}

internal sealed class LiveWrite(TagDefinition tag, PhysicalTarget target, string requestId, long submittedTick,
    bool acknowledgeUnknown, string? screenId)
{
    public TagDefinition Tag { get; } = tag;
    public PhysicalTarget Target { get; } = target;
    public string RequestId { get; } = requestId;
    public long SubmittedTick { get; } = submittedTick;
    public bool AcknowledgeUnknown { get; } = acknowledgeUnknown;
    public string? ScreenId { get; } = screenId;
    public LiveConnection? Connection { get; set; }
    public (LiveConnection Source, TagRuntimeValue Sample)? Replacement { get; set; }
    public bool Started { get; set; }
    public long FinishedMs { get; set; }
}

internal sealed class DeviceWriteRejectedException(string message) : IOException(message);
internal readonly record struct WriteReadback(JsonElement Value, bool Matches);

internal abstract class LiveWriteOperation(string target, TimeSpan timeout, JsonElement expected)
    : IAsyncDisposable
{
    public string Target { get; } = target;
    public TimeSpan Timeout { get; } = timeout;
    public JsonElement Expected { get; } = expected;
    public uint? ExpectedSymbolVersion { get; set; }

    public abstract Task PrepareAsync(CancellationToken ct);
    public virtual Task CheckStateAsync(CancellationToken ct) => Task.CompletedTask;
    public abstract Task WriteAsync(CancellationToken ct);
    public abstract Task<WriteReadback> ReadbackAsync(CancellationToken ct);
    public abstract ValueTask DisposeAsync();
}
