using Hmi.Core;

namespace Hmi.Runtime.Ads.Control;

// A write owns a short-lived client and exactly one handle. The poller and the symbol
// browser retain their independent read-only interface and never receive this factory.
internal interface IAdsWriteClientFactory
{
    IAdsWriteClient Create();
}

internal interface IAdsWriteClient : IAsyncDisposable
{
    Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct);
    Task<AdsStateKind> ReadStateAsync(CancellationToken ct);
    Task<uint> ReadSymbolVersionAsync(CancellationToken ct);
    Task<uint> CreateVariableHandleAsync(string symbolPath, CancellationToken ct);
    Task CheckSymbolAsync(string symbolPath, AdsTypeMapping type, int byteLength, CancellationToken ct);
    Task WriteAsync(uint handle, ReadOnlyMemory<byte> data, CancellationToken ct);
    Task<ReadOnlyMemory<byte>> ReadAsync(uint handle, int byteLength, CancellationToken ct);
    Task ReleaseVariableHandleAsync(uint handle, CancellationToken ct);
}
