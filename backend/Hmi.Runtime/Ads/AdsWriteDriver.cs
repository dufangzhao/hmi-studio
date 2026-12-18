using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Ads.Control;

internal sealed class AdsWriteDriver : LiveWriteOperation
{
    private readonly IAdsWriteClientFactory _factory;
    private readonly AdsEndpoint _endpoint;
    private readonly string _symbol;
    private readonly AdsTypeMapping _type;
    private readonly int? _stringLength;
    private readonly byte[] _data;
    private IAdsWriteClient? _client;
    private uint _handle;
    private volatile bool _disposing;

    private AdsWriteDriver(LiveControl control, AdsEndpoint endpoint, string symbol, TimeSpan timeout,
        AdsTypeMapping type, int? stringLength, byte[] data)
        : base($"ADS {endpoint} {symbol} {type.NormalizedRawType}",
            timeout, AdsValueEncoder.DecodeReadback(type, data, stringLength))
    {
        _factory = control.AdsClients;
        _endpoint = endpoint;
        _symbol = symbol;
        _type = type;
        _stringLength = stringLength;
        _data = data;
    }

    internal static AdsWriteDriver? Create(LiveControl control, DeviceDefinition device,
        TagDefinition tag, JsonElement value)
    {
        if (!ProjectValidator.HasLiveWritePolicy(device, tag) ||
            device.Ads is not { } ads || ads.TimeoutMs is < 200 or > 30000 ||
            AdsTargets.ParseEndpoint(ads.AmsNetId, ads.AdsPort) is not { } endpoint ||
            !control.AdsTargets.Allows(endpoint) || tag.Address is not { Ads: { } address, Modbus: null })
            return null;

        var symbol = ProjectValidator.TrimBlankText(address.SymbolPath);
        var type = AdsTypeMapper.Map(address.RawType);
        if (symbol.Length == 0 || symbol.Contains('\0') || !type.Supported || type.HmiType != tag.DataType)
            return null;
        var data = AdsValueEncoder.Encode(type, value, address.StringLength);
        return new(control, endpoint, symbol, TimeSpan.FromMilliseconds(ads.TimeoutMs ?? AdsPollingPlan.DefaultTimeoutMs),
            type, address.StringLength, data);
    }

    private Task? _preparation;

    public override Task PrepareAsync(CancellationToken ct) => _preparation = PrepareClientAsync(ct);

    private async Task PrepareClientAsync(CancellationToken ct)
    {
        _client = _factory.Create();
        await _client.ConnectAsync(_endpoint, Timeout, ct);
        ct.ThrowIfCancellationRequested();
        await CheckStateAsync(ct);
        ct.ThrowIfCancellationRequested();
        _handle = await _client.CreateVariableHandleAsync(_symbol, ct);
        ct.ThrowIfCancellationRequested();
        ObjectDisposedException.ThrowIf(_disposing, this);
        if (_handle == 0) throw new InvalidDataException("PLC 返回无效的变量句柄。");
        await _client.CheckSymbolAsync(_symbol, _type, _data.Length, ct);
    }

    public override async Task CheckStateAsync(CancellationToken ct)
    {
        if (await _client!.ReadStateAsync(ct) != AdsStateKind.Run)
            throw new DeviceWriteRejectedException("PLC 未处于运行状态，已禁止写入。");
        await CheckVersionAsync(ct);
    }

    private async Task CheckVersionAsync(CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (await _client!.ReadSymbolVersionAsync(ct) != ExpectedSymbolVersion)
            throw new InvalidDataException("ADS 符号版本与最近一次采集不符。");
    }

    public override Task WriteAsync(CancellationToken ct) => _client!.WriteAsync(_handle, _data, ct);

    public override async Task<WriteReadback> ReadbackAsync(CancellationToken ct)
    {
        var data = await _client!.ReadAsync(_handle, _data.Length, ct);
        var actual = AdsValueEncoder.DecodeReadback(_type, data.Span, _stringLength);
        await CheckVersionAsync(ct);
        return new(actual, JsonElement.DeepEquals(Expected, actual));
    }

    public override ValueTask DisposeAsync()
    {
        _disposing = true;
        // WaitAsync can time out while the SDK still owns a pending handle request.
        // Transfer sole cleanup ownership to the continuation, without hanging the HTTP response.
        if (_preparation is { IsCompleted: false } pending)
        {
            _ = ReleaseAfterPreparationAsync(pending);
            return ValueTask.CompletedTask;
        }
        return ReleaseAsync();
    }

    private async Task ReleaseAfterPreparationAsync(Task pending)
    {
        try { await pending.ConfigureAwait(false); }
        catch (Exception) { /* The caller has already reported preparation failure. */ }
        try { await ReleaseAsync().ConfigureAwait(false); }
        catch (Exception error) { System.Diagnostics.Trace.TraceError("ADS handle cleanup failed: {0}", error.GetType().Name); }
    }

    private async ValueTask ReleaseAsync()
    {
        if (_client is null) return;
        try
        {
            if (_handle != 0)
            {
                using var cleanup = new CancellationTokenSource(Timeout);
                await _client.ReleaseVariableHandleAsync(_handle, cleanup.Token);
            }
        }
        finally { await _client.DisposeAsync(); }
    }
}
