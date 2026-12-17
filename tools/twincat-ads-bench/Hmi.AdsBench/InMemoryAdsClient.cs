using System.Diagnostics;
using Hmi.Runtime.Ads;

namespace Hmi.AdsBench;

public sealed class InMemoryAdsClientFactory(Func<InMemoryAdsClient> create) : IAdsReadOnlyClientFactory
{
    public IAdsReadOnlyClient Create() => create();
}

/// <summary>
/// High-fidelity controllable in-memory implementation of the strictly read-only ADS transport contract.
/// It performs no network or TwinCAT router I/O. Handles, state, symbol version, batched SumHandleRead
/// payloads and optional per-batch simulated RTT are modeled so the real <see cref="AdsPoller"/>,
/// <see cref="AdsValueDecoder"/> and polling plan execute unchanged.
/// </summary>
public sealed class InMemoryAdsClient : IAdsReadOnlyClient
{
    private readonly Dictionary<string, byte[]> _symbolData;
    private readonly Dictionary<uint, string> _handleToPath = new();
    private uint _nextHandle = 1;
    private readonly object _gate = new();

    public InMemoryAdsClient(IReadOnlyDictionary<string, byte[]> symbolData)
    {
        _symbolData = new Dictionary<string, byte[]>(symbolData, StringComparer.OrdinalIgnoreCase);
    }

    public AdsDeviceStateInfo State { get; set; } = new(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
    public double SimulatedRttMsPerBatch { get; set; }
    public int? NextOverallReadError { get; set; }

    public int ConnectCalls { get; private set; }
    public int ReadStateCalls { get; private set; }
    public int CreateCalls { get; private set; }
    public int SumReadCalls { get; private set; }
    public int ReleaseCalls { get; private set; }
    public int DisposeCount { get; private set; }
    public int CreatedHandleCount { get; private set; }
    public int ReleasedHandleCount { get; private set; }
    public List<int> CreateBatchSizes { get; } = [];
    public List<int> SumReadBatchSizes { get; } = [];
    public List<int> ReleaseBatchSizes { get; } = [];
    public double CreateHandlesTotalMs { get; private set; }
    public double ReleaseHandlesTotalMs { get; private set; }
    public double HandleLifecycleTotalMs => CreateHandlesTotalMs + ReleaseHandlesTotalMs;
    public int OpenHandles
    {
        get { lock (_gate) return _handleToPath.Count; }
    }

    public Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        ConnectCalls++;
        return Task.CompletedTask;
    }

    public Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        ReadStateCalls++;
        return Task.FromResult(State);
    }

    public Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return Task.FromResult<IReadOnlyList<AdsRawSymbol>>([]);
    }

    public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
        IReadOnlyList<string> symbolPaths, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var start = Stopwatch.GetTimestamp();
        CreateCalls++;
        CreateBatchSizes.Add(symbolPaths.Count);
        var results = new AdsHandleCreateResult[symbolPaths.Count];
        lock (_gate)
        {
            for (var i = 0; i < symbolPaths.Count; i++)
            {
                var path = symbolPaths[i];
                if (_symbolData.ContainsKey(path))
                {
                    var handle = _nextHandle++;
                    _handleToPath[handle] = path;
                    CreatedHandleCount++;
                    results[i] = new AdsHandleCreateResult(path, handle, AdsErrorCodes.NoError);
                }
                else
                {
                    results[i] = new AdsHandleCreateResult(path, 0, AdsErrorCodes.DeviceSymbolNotFound,
                        "DeviceSymbolNotFound");
                }
            }
        }
        CreateHandlesTotalMs += Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        return Task.FromResult<IReadOnlyList<AdsHandleCreateResult>>(results);
    }

    public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var start = Stopwatch.GetTimestamp();
        ReleaseCalls++;
        ReleaseBatchSizes.Add(handles.Count);
        lock (_gate)
        {
            foreach (var handle in handles)
            {
                if (_handleToPath.Remove(handle))
                    ReleasedHandleCount++;
            }
        }
        ReleaseHandlesTotalMs += Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        return Task.CompletedTask;
    }

    public Task<AdsSumReadResult> SumHandleReadAsync(
        IReadOnlyList<AdsHandleReadRequest> requests, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        SumReadCalls++;
        SumReadBatchSizes.Add(requests.Count);

        if (SimulatedRttMsPerBatch > 0)
            SpinWaitMs(SimulatedRttMsPerBatch);

        if (NextOverallReadError is { } overallError)
        {
            NextOverallReadError = null;
            return Task.FromResult(new AdsSumReadResult(
                overallError, [], AdsErrorCodes.Format(overallError)));
        }

        var items = new AdsHandleReadItem[requests.Count];
        lock (_gate)
        {
            for (var i = 0; i < requests.Count; i++)
            {
                var request = requests[i];
                if (!_handleToPath.TryGetValue(request.Handle, out var path))
                {
                    items[i] = new AdsHandleReadItem(request.Handle, AdsErrorCodes.DeviceSymbolNotFound,
                        ReadOnlyMemory<byte>.Empty, "DeviceSymbolNotFound");
                    continue;
                }

                if (!_symbolData.TryGetValue(path, out var data))
                {
                    items[i] = new AdsHandleReadItem(request.Handle, AdsErrorCodes.DeviceSymbolNotFound,
                        ReadOnlyMemory<byte>.Empty, "DeviceSymbolNotFound");
                    continue;
                }

                if (request.ByteLength < 0 || request.ByteLength > data.Length)
                {
                    items[i] = new AdsHandleReadItem(request.Handle, AdsErrorCodes.DeviceInvalidSize,
                        ReadOnlyMemory<byte>.Empty, "DeviceInvalidSize");
                    continue;
                }

                items[i] = new AdsHandleReadItem(request.Handle, AdsErrorCodes.NoError,
                    new ReadOnlyMemory<byte>(data, 0, request.ByteLength));
            }
        }
        return Task.FromResult(new AdsSumReadResult(AdsErrorCodes.NoError, items));
    }

    public ValueTask DisposeAsync()
    {
        DisposeCount++;
        return ValueTask.CompletedTask;
    }

    private static void SpinWaitMs(double milliseconds)
    {
        var start = Stopwatch.GetTimestamp();
        var target = (long)(milliseconds * Stopwatch.Frequency / 1000.0);
        while (Stopwatch.GetTimestamp() - start < target)
            Thread.SpinWait(20);
    }
}
