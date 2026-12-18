using Hmi.Core;
using TwinCAT.Ads;

namespace Hmi.Runtime.Ads.Control;

internal sealed class TwinCatAdsWriteClientFactory : IAdsWriteClientFactory
{
    public IAdsWriteClient Create() => new TwinCatAdsWriteClient();
}

internal sealed class TwinCatAdsWriteClient : IAdsWriteClient
{
    private readonly AdsClient _client = new();
    private readonly SemaphoreSlim _handleAccess = new(1, 1);
    private volatile bool _disposing;
    private uint _ownedHandle;

    public async Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
    {
        if (timeout.TotalMilliseconds is < 200 or > 30_000)
            throw new ArgumentOutOfRangeException(nameof(timeout));
        _client.Timeout = (int)timeout.TotalMilliseconds;
        if (endpoint.AmsNetId == AdsTargets.LocalAlias)
            await _client.ConnectAsync(endpoint.AdsPort, ct);
        else
            await _client.ConnectAsync(AmsNetId.Parse(endpoint.AmsNetId), endpoint.AdsPort, ct);
    }

    public async Task<AdsStateKind> ReadStateAsync(CancellationToken ct)
    {
        var result = await _client.ReadStateAsync(ct);
        Check(result.ErrorCode);
        return (AdsStateKind)result.State.AdsState;
    }

    public async Task<uint> ReadSymbolVersionAsync(CancellationToken ct)
    {
        var result = await _client.ReadAsync((uint)AdsReservedIndexGroup.SymbolVersion, 0u, 1, ct);
        Check(result.ErrorCode);
        if (result.ReadBytes != 1) throw new InvalidDataException("ADS 符号版本响应长度无效。");
        return result.Data.Span[0];
    }

    public async Task<uint> CreateVariableHandleAsync(string symbolPath, CancellationToken ct)
    {
        await _handleAccess.WaitAsync(ct);
        try
        {
            ObjectDisposedException.ThrowIf(_disposing, this);
            if (_ownedHandle != 0) throw new InvalidOperationException("ADS handle already allocated.");
            ct.ThrowIfCancellationRequested();
            // Do not cancel receipt of a handle that has already been allocated on the PLC.
            // The SDK timeout bounds this request. Cleanup uses its own lifetime.
            var result = await _client.CreateVariableHandleAsync(symbolPath, CancellationToken.None);
            Check(result.ErrorCode);
            _ownedHandle = result.Handle;
            if (_disposing || ct.IsCancellationRequested)
            {
                await ReleaseOwnedAsync(CancellationToken.None);
                ct.ThrowIfCancellationRequested();
                throw new ObjectDisposedException(nameof(TwinCatAdsWriteClient));
            }
            return _ownedHandle;
        }
        finally { _handleAccess.Release(); }
    }

    public async Task CheckSymbolAsync(string symbolPath, AdsTypeMapping type, int byteLength, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        ObjectDisposedException.ThrowIf(_disposing, this);
        // Validate after acquiring the handle. Byte count alone misses e.g. DINT changing to REAL.
        var metadata = await _client.ReadSymbolAsync(symbolPath, ct);
        Check(metadata.ErrorCode);
        var symbol = metadata.Value;
        var actual = AdsTypeMapper.Map(symbol?.TypeName);
        if (symbol is null || symbol.IsReadOnly || symbol.ByteSize != byteLength || !actual.Supported ||
            !(type.IsString && actual.IsString || actual.NormalizedRawType == type.NormalizedRawType))
            throw new DeviceWriteRejectedException("PLC 变量的权限、类型或长度与点表不符。");
    }

    public async Task WriteAsync(uint handle, ReadOnlyMemory<byte> data, CancellationToken ct)
    {
        // Issue one request against this exact handle. Do not re-resolve a stale handle.
        var result = await _client.WriteAsync((uint)AdsReservedIndexGroup.SymbolValueByHandle, handle, data, ct);
        // Only explicit device rejections prove that the value was not accepted.
        if (result.ErrorCode is AdsErrorCode.DeviceInvalidGroup or AdsErrorCode.DeviceInvalidOffset
            or AdsErrorCode.DeviceInvalidSize or AdsErrorCode.DeviceInvalidState or AdsErrorCode.DeviceInvalidAccess
            or AdsErrorCode.DeviceSymbolNotFound or AdsErrorCode.DeviceSymbolVersionInvalid or AdsErrorCode.DeviceSymbolNotActive)
            throw new DeviceWriteRejectedException($"PLC 拒绝写入（{result.ErrorCode}）。");
        Check(result.ErrorCode);
    }

    public async Task<ReadOnlyMemory<byte>> ReadAsync(uint handle, int byteLength, CancellationToken ct)
    {
        var result = await _client.ReadAsync(handle, byteLength, ct);
        Check(result.ErrorCode);
        if (result.ReadBytes != byteLength) throw new InvalidDataException("ADS 回读长度不符。");
        return result.Data;
    }

    public async Task ReleaseVariableHandleAsync(uint handle, CancellationToken ct)
    {
        await _handleAccess.WaitAsync(ct);
        try
        {
            if (handle == _ownedHandle) await ReleaseOwnedAsync(ct);
        }
        finally { _handleAccess.Release(); }
    }

    private async Task ReleaseOwnedAsync(CancellationToken ct)
    {
        if (_ownedHandle == 0) return;
        var result = await _client.DeleteVariableHandleAsync(_ownedHandle, ct);
        Check(result.ErrorCode);
        _ownedHandle = 0;
    }

    public async ValueTask DisposeAsync()
    {
        _disposing = true;
        await _handleAccess.WaitAsync();
        try { await ReleaseOwnedAsync(CancellationToken.None); }
        finally
        {
            _client.Dispose();
            _handleAccess.Release();
        }
    }

    private static void Check(AdsErrorCode error)
    {
        if (error != AdsErrorCode.NoError)
            throw new AdsClientException("HMI_ADS_ERROR", AdsErrorCodes.Format((int)error), (int)error);
    }
}
