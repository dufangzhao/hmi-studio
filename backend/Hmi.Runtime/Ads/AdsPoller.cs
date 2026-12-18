using System.Net.Sockets;
using Hmi.Core;

namespace Hmi.Runtime.Ads;

public abstract record AdsPollEvent(long AtMs)
{
    public long CycleStartedMs { get; init; } = AtMs;
    public long ConnectionGeneration { get; init; } = 1;
    public uint? CycleSymbolVersion { get; init; }
    public sealed record Attempt(long AtMs, bool Retry) : AdsPollEvent(AtMs);

    public sealed record SymbolsChanging(long AtMs, IReadOnlyList<TagRuntimeValue> InvalidatedValues) : AdsPollEvent(AtMs);

    public sealed record Batch(
        long AtMs,
        int BatchIndex,
        int BatchCount,
        IReadOnlyList<TagRuntimeValue> Values,
        IReadOnlyList<AdsStatusIssue> Issues,
        bool HasGood) : AdsPollEvent(AtMs);

    public sealed record Completed(
        long AtMs,
        bool HasGood,
        AdsStateKind AdsState,
        uint? SymbolVersion,
        int ActiveHandleCount,
        int BatchCount,
        long CycleMs,
        IReadOnlyList<AdsStatusIssue> HandleIssues,
        IReadOnlyList<TagRuntimeValue>? InvalidatedValues = null) : AdsPollEvent(AtMs);

    public sealed record PlcStopped(
        long AtMs,
        AdsStateKind AdsState,
        short RawAdsState,
        ushort DeviceState,
        string Message,
        IReadOnlyList<TagRuntimeValue> InvalidatedValues) : AdsPollEvent(AtMs);

    public sealed record SymbolsReloaded(
        long AtMs,
        uint? PreviousSymbolVersion,
        uint? CurrentSymbolVersion,
        int ActiveHandleCount,
        IReadOnlyList<AdsStatusIssue> MissingSymbolIssues,
        IReadOnlyList<TagRuntimeValue> InvalidatedValues,
        bool ClearBatchIssues = true) : AdsPollEvent(AtMs);

    public sealed record Disconnected(
        long AtMs,
        string Code,
        string Message,
        IReadOnlyList<TagRuntimeValue> InvalidatedValues) : AdsPollEvent(AtMs);
}

/// <summary>
/// Read-only ADS polling state machine decoupled from <c>Hmi.Server</c>.
/// Enforces state-first gating (<c>ReadStateAsync == Run</c>) before every read cycle,
/// immediately invalidates all tags on PLC stop/config/error, batches <c>SumHandleReadAsync</c>,
/// rebuilds handles on <c>SymbolVersion</c> changes or handle invalidation, and uses exponential
/// backoff on transport disconnects.
/// </summary>
public sealed class AdsPoller(IAdsReadOnlyClientFactory clientFactory, TimeProvider clock)
{
    public AdsPoller(TimeProvider clock) : this(new TwinCatAdsReadOnlyClientFactory(), clock) { }

    private enum RebuildOutcome
    {
        Converged,
        Stopped,
        Unstable
    }

    public async Task RunAsync(
        AdsPollingDevice device,
        Func<AdsPollEvent, CancellationToken, ValueTask> onEvent,
        CancellationToken ct)
    {
        IAdsReadOnlyClient? client = null;
        var handleByPath = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase);
        var readablePoints = new List<AdsReadPoint>();
        var missingPoints = new List<AdsReadPoint>();
        var missingIssues = new List<AdsStatusIssue>();
        var rebuiltOnceTagIds = new HashSet<string>(StringComparer.Ordinal);

        var handlesInitialized = false;
        uint? lastSymbolVersion = null;
        uint? lastPublishedConnectionVersion = null;
        var retrySeconds = 0;
        long generation = 0;
        long cycleStartedMs = 0;
        uint? cycleVersion = null;
        ValueTask Publish(AdsPollEvent update, CancellationToken token) => onEvent(update with
        {
            CycleStartedMs = cycleStartedMs,
            ConnectionGeneration = generation,
            CycleSymbolVersion = cycleVersion
        }, token);

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var cycleStart = clock.GetTimestamp();
                if (client is null) generation++;
                cycleStartedMs = Now();
                cycleVersion = lastSymbolVersion;
                await Publish(new AdsPollEvent.Attempt(cycleStartedMs, retrySeconds > 0), ct).ConfigureAwait(false);

                try
                {
                    if (client is null)
                    {
                        client = clientFactory.Create();
                        await WithDeadline(token => client.ConnectAsync(device.Endpoint, device.Timeout, token), device.Timeout, ct)
                            .ConfigureAwait(false);
                    }

                    // State-first red line: ALWAYS check PLC AdsState before reading any handles.
                    var stateInfo = await WithDeadline(token => client.ReadStateAsync(token), device.Timeout, ct)
                        .ConfigureAwait(false);
                    cycleVersion = stateInfo.SymbolVersion;

                    if (!stateInfo.IsRunning)
                    {
                        await HandlePlcStoppedAsync(stateInfo).ConfigureAwait(false);
                        continue;
                    }

                    var symbolVersionChanged = handlesInitialized && lastSymbolVersion != stateInfo.SymbolVersion;
                    IReadOnlyList<TagRuntimeValue>? initialMissingBad = null;
                    var rebuiltThisCycle = false;

                    if (symbolVersionChanged)
                    {
                        // Invalidate before the first slow release/create, not after the last batch.
                        var changedAt = Now();
                        await Publish(new AdsPollEvent.SymbolsChanging(changedAt, InvalidateAll(device, changedAt)), ct)
                            .ConfigureAwait(false);
                        lastPublishedConnectionVersion = stateInfo.SymbolVersion;
                        var prevVersion = lastSymbolVersion;
                        rebuiltOnceTagIds.Clear();
                        var (verifiedState, outcome, _) = await RebuildAndBracketAsync(stateInfo).ConfigureAwait(false);
                        if (outcome != RebuildOutcome.Converged)
                            continue;
                        stateInfo = verifiedState;
                        rebuiltThisCycle = true;

                        var reloadAt = Now();
                        var missingBad = InvalidatePoints(missingPoints, reloadAt);
                        await Publish(new AdsPollEvent.SymbolsReloaded(
                            reloadAt,
                            prevVersion,
                            stateInfo.SymbolVersion,
                            handleByPath.Count,
                            missingIssues.ToArray(),
                            missingBad), ct).ConfigureAwait(false);
                        lastPublishedConnectionVersion = stateInfo.SymbolVersion;
                    }
                    else if (!handlesInitialized)
                    {
                        var (verifiedState, outcome, _) = await RebuildAndBracketAsync(stateInfo).ConfigureAwait(false);
                        if (outcome != RebuildOutcome.Converged)
                            continue;
                        stateInfo = verifiedState;
                        if (lastPublishedConnectionVersion.HasValue && lastPublishedConnectionVersion != stateInfo.SymbolVersion)
                        {
                            // A previous unstable cycle may have announced a different version; publish this
                            // connection's verified version so the store accepts the upcoming readings.
                            var changedAt = Now();
                            await Publish(new AdsPollEvent.SymbolsChanging(changedAt, InvalidateAll(device, changedAt)), ct)
                                .ConfigureAwait(false);
                            lastPublishedConnectionVersion = stateInfo.SymbolVersion;
                        }
                        if (missingPoints.Count > 0)
                            initialMissingBad = InvalidatePoints(missingPoints, Now());
                    }

                    var (hasGood, batchCount, needRebuild, overallAborted, invalidatedPoints) =
                        await ReadAllBatchesAsync(client, device, handleByPath, readablePoints, rebuiltOnceTagIds, rebuiltThisCycle, Publish, ct)
                            .ConfigureAwait(false);

                    if (needRebuild)
                    {
                        var prevVersion = lastSymbolVersion;
                        var cycleStartReadVersion = stateInfo.SymbolVersion;
                        initialMissingBad = null;
                        var preRebuildState = await WithDeadline(token => client.ReadStateAsync(token), device.Timeout, ct)
                            .ConfigureAwait(false);
                        if (!preRebuildState.IsRunning)
                        {
                            await HandlePlcStoppedAsync(preRebuildState).ConfigureAwait(false);
                            continue;
                        }

                        cycleVersion = preRebuildState.SymbolVersion;
                        var preChanged = preRebuildState.SymbolVersion != prevVersion || preRebuildState.SymbolVersion != cycleStartReadVersion;
                        if (preChanged)
                        {
                            // The symbol table changed during the failed read: invalidate the readings already
                            // published in this cycle before rebuilding handles for the new version.
                            var changedAt = Now();
                            await Publish(new AdsPollEvent.SymbolsChanging(changedAt, InvalidateAll(device, changedAt)), ct)
                                .ConfigureAwait(false);
                            lastPublishedConnectionVersion = preRebuildState.SymbolVersion;
                            rebuiltOnceTagIds.Clear();
                        }

                        var (verifiedState, outcome, jumped) = await RebuildAndBracketAsync(preRebuildState).ConfigureAwait(false);
                        if (outcome != RebuildOutcome.Converged)
                            continue;
                        stateInfo = verifiedState;
                        var versionChanged = preChanged || jumped || stateInfo.SymbolVersion != prevVersion || stateInfo.SymbolVersion != cycleStartReadVersion;
                        var recoveredAnyInvalidated = false;
                        if (versionChanged)
                        {
                            // Old-version invalidations must not poison the new version's one-shot rebuild guard.
                            rebuiltOnceTagIds.Clear();
                        }
                        else
                        {
                            foreach (var (tagId, symbolPath) in invalidatedPoints)
                            {
                                rebuiltOnceTagIds.Add(tagId);
                                if (handleByPath.ContainsKey(symbolPath))
                                    recoveredAnyInvalidated = true;
                            }
                        }

                        var shouldRetryRead = readablePoints.Count > 0 && (overallAborted || recoveredAnyInvalidated || versionChanged);
                        var reloadAt = Now();
                        var missingBad = InvalidatePoints(missingPoints, reloadAt);
                        await Publish(new AdsPollEvent.SymbolsReloaded(
                            reloadAt,
                            prevVersion,
                            stateInfo.SymbolVersion,
                            handleByPath.Count,
                            missingIssues.ToArray(),
                            missingBad,
                            ClearBatchIssues: shouldRetryRead || readablePoints.Count == 0), ct).ConfigureAwait(false);
                        lastPublishedConnectionVersion = stateInfo.SymbolVersion;

                        if (shouldRetryRead)
                        {
                            var retryRead = await ReadAllBatchesAsync(
                                client, device, handleByPath, readablePoints, rebuiltOnceTagIds, rebuiltThisCycle: true, Publish, ct)
                                .ConfigureAwait(false);
                            hasGood = retryRead.HasGood;
                            batchCount = retryRead.BatchCount;
                        }
                        else if (readablePoints.Count == 0)
                        {
                            hasGood = false;
                            batchCount = 0;
                        }
                    }

                    var completedAt = Now();
                    var cycleMs = Math.Max(0L, (long)clock.GetElapsedTime(cycleStart).TotalMilliseconds);
                    await Publish(new AdsPollEvent.Completed(
                        completedAt,
                        hasGood,
                        stateInfo.State,
                        stateInfo.SymbolVersion,
                        handleByPath.Count,
                        batchCount,
                        cycleMs,
                        missingIssues.ToArray(),
                        initialMissingBad), ct).ConfigureAwait(false);
                    lastPublishedConnectionVersion = stateInfo.SymbolVersion;

                    retrySeconds = 0;
                    await Task.Delay(device.Interval, clock, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    await HandleDisconnectAsync("HMI_ADS_TIMEOUT", "连接 ADS 设备或等待读取响应超时。").ConfigureAwait(false);
                }
                catch (AdsClientException error)
                {
                    await HandleDisconnectAsync(error.Code, error.Message).ConfigureAwait(false);
                }
                catch (Exception error) when (error is IOException or SocketException or TimeoutException)
                {
                    await HandleDisconnectAsync("HMI_ADS_DISCONNECTED", "ADS 设备连接未建立或已中断。").ConfigureAwait(false);
                }
            }
        }
        finally
        {
            await CleanupSessionAsync(client, handleByPath, device.ReadBatchSize).ConfigureAwait(false);
        }

        void ClearHandleState()
        {
            handleByPath.Clear();
            readablePoints.Clear();
            missingPoints.Clear();
            missingIssues.Clear();
            rebuiltOnceTagIds.Clear();
            handlesInitialized = false;
            lastSymbolVersion = null;
        }

        async Task HandlePlcStoppedAsync(AdsDeviceStateInfo stoppedState)
        {
            cycleVersion = null;
            lastPublishedConnectionVersion = null;
            var stoppedAt = Now();
            await Publish(new AdsPollEvent.PlcStopped(
                stoppedAt,
                stoppedState.State,
                stoppedState.RawAdsState,
                stoppedState.DeviceState,
                FormatStoppedMessage(stoppedState),
                InvalidateAll(device, stoppedAt)), ct).ConfigureAwait(false);
            await ReleaseHandlesBestEffortAsync(client!, handleByPath, device.ReadBatchSize, device.Timeout, ct)
                .ConfigureAwait(false);
            ClearHandleState();

            retrySeconds = 0;
            await Task.Delay(device.Interval, clock, ct).ConfigureAwait(false);
        }

        async Task<(AdsDeviceStateInfo State, RebuildOutcome Outcome, bool Jumped)> RebuildAndBracketAsync(AdsDeviceStateInfo preState)
        {
            const int maxRebuildAttempts = 2;
            var expected = preState;
            var jumped = false;
            for (var attempt = 0; ; attempt++)
            {
                await RebuildHandlesAsync(client!, device, handleByPath, readablePoints, missingPoints, missingIssues, ct)
                    .ConfigureAwait(false);
                var post = await WithDeadline(token => client!.ReadStateAsync(token), device.Timeout, ct)
                    .ConfigureAwait(false);
                if (!post.IsRunning)
                {
                    await HandlePlcStoppedAsync(post).ConfigureAwait(false);
                    return (post, RebuildOutcome.Stopped, jumped);
                }

                cycleVersion = post.SymbolVersion;
                if (post.SymbolVersion == expected.SymbolVersion)
                {
                    handlesInitialized = true;
                    lastSymbolVersion = post.SymbolVersion;
                    return (post, RebuildOutcome.Converged, jumped);
                }

                // The symbol table changed again during or after handle creation: invalidate everything
                // under the previous version, record the newly announced version, and retry once.
                jumped = true;
                var changedAt = Now();
                await Publish(new AdsPollEvent.SymbolsChanging(changedAt, InvalidateAll(device, changedAt)), ct)
                    .ConfigureAwait(false);
                lastPublishedConnectionVersion = post.SymbolVersion;
                rebuiltOnceTagIds.Clear();

                if (attempt + 1 < maxRebuildAttempts)
                {
                    expected = post;
                    continue;
                }

                // Two consecutive cross-version attempts failed to converge: abandon this cycle without
                // publishing SymbolsReloaded, readings, or Completed, and retry on the next interval.
                await ReleaseHandlesBestEffortAsync(client!, handleByPath, device.ReadBatchSize, device.Timeout, ct)
                    .ConfigureAwait(false);
                ClearHandleState();
                retrySeconds = 0;
                await Task.Delay(device.Interval, clock, ct).ConfigureAwait(false);
                return (post, RebuildOutcome.Unstable, jumped);
            }
        }

        async Task HandleDisconnectAsync(string code, string message)
        {
            ct.ThrowIfCancellationRequested();
            lastPublishedConnectionVersion = null;
            var at = Now();
            await Publish(new AdsPollEvent.Disconnected(at, code, message, InvalidateAll(device, at)), ct)
                .ConfigureAwait(false);
            await CleanupSessionAsync(client, handleByPath, device.ReadBatchSize).ConfigureAwait(false);
            client = null;
            ClearHandleState();

            retrySeconds = Math.Min(30, Math.Max(1, retrySeconds * 2));
            await Task.Delay(TimeSpan.FromSeconds(retrySeconds), clock, ct).ConfigureAwait(false);
        }
    }

    private async Task RebuildHandlesAsync(
        IAdsReadOnlyClient client,
        AdsPollingDevice device,
        Dictionary<string, uint> handleByPath,
        List<AdsReadPoint> readablePoints,
        List<AdsReadPoint> missingPoints,
        List<AdsStatusIssue> missingIssues,
        CancellationToken ct)
    {
        if (handleByPath.Count > 0)
            await ReleaseHandlesBestEffortAsync(client, handleByPath, device.ReadBatchSize, device.Timeout, ct)
                .ConfigureAwait(false);

        handleByPath.Clear();
        readablePoints.Clear();
        missingPoints.Clear();
        missingIssues.Clear();

        var distinctPaths = new List<string>();
        var seenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var point in device.Points)
            if (seenPaths.Add(point.SymbolPath))
                distinctPaths.Add(point.SymbolPath);

        var failedByPath = new Dictionary<string, AdsHandleCreateResult>(StringComparer.OrdinalIgnoreCase);
        for (var offset = 0; offset < distinctPaths.Count; offset += device.ReadBatchSize)
        {
            var count = Math.Min(device.ReadBatchSize, distinctPaths.Count - offset);
            var slice = distinctPaths.GetRange(offset, count);
            var results = await WithDeadline(
                token => client.CreateVariableHandlesAsync(slice, token),
                device.Timeout,
                ct).ConfigureAwait(false);

            if (results.Count != slice.Count)
                throw new AdsClientException("HMI_ADS_BAD_RESPONSE", "ADS 句柄创建响应数量与请求符号数不匹配。");

            for (var i = 0; i < results.Count; i++)
            {
                var item = results[i];
                if (item.Succeeded)
                    handleByPath[slice[i]] = item.Handle;
                else
                    failedByPath[slice[i]] = item;
            }
        }

        foreach (var point in device.Points)
        {
            if (handleByPath.ContainsKey(point.SymbolPath))
            {
                readablePoints.Add(point);
            }
            else
            {
                missingPoints.Add(point);
                var errorDetail = failedByPath.TryGetValue(point.SymbolPath, out var failed)
                    ? failed.ErrorCode == AdsErrorCodes.NoError
                        ? "返回空句柄 (0)"
                        : AdsErrorCodes.Format(failed.ErrorCode, failed.ErrorName)
                    : "符号未解析";
                missingIssues.Add(new AdsStatusIssue(
                    "HMI_ADS_SYMBOL_UNAVAILABLE",
                    $"信号「{point.TagId}」({point.SymbolPath}) 句柄创建失败：{errorDetail}。",
                    point.TagId));
            }
        }
    }

    private async Task<(bool HasGood, int BatchCount, bool NeedRebuild, bool OverallAborted, List<(string TagId, string SymbolPath)> InvalidatedPoints)>
        ReadAllBatchesAsync(
            IAdsReadOnlyClient client,
            AdsPollingDevice device,
            Dictionary<string, uint> handleByPath,
            List<AdsReadPoint> readablePoints,
            HashSet<string> rebuiltOnceTagIds,
            bool rebuiltThisCycle,
            Func<AdsPollEvent, CancellationToken, ValueTask> onEvent,
            CancellationToken ct)
    {
        var hasGood = false;
        var needRebuild = false;
        var overallAborted = false;
        var invalidatedPoints = new List<(string TagId, string SymbolPath)>();

        if (readablePoints.Count == 0)
            return (false, 0, false, false, invalidatedPoints);

        var batchSize = device.ReadBatchSize;
        var batchCount = (readablePoints.Count + batchSize - 1) / batchSize;

        for (var batchIndex = 0; batchIndex < batchCount; batchIndex++)
        {
            var start = batchIndex * batchSize;
            var count = Math.Min(batchSize, readablePoints.Count - start);

            // Deduplicate identical (handle, readByteLength) requests within the batch while fanning out to all bound points.
            var requests = new List<AdsHandleReadRequest>(count);
            var requestIndexByKey = new Dictionary<(uint Handle, int ByteLength), int>(count);
            var pointRequestIndices = new int[count];

            for (var i = 0; i < count; i++)
            {
                var point = readablePoints[start + i];
                var key = (handleByPath[point.SymbolPath], point.ReadByteLength);
                if (!requestIndexByKey.TryGetValue(key, out var reqIdx))
                {
                    reqIdx = requests.Count;
                    requestIndexByKey[key] = reqIdx;
                    requests.Add(new AdsHandleReadRequest(key.Item1, key.Item2));
                }
                pointRequestIndices[i] = reqIdx;
            }

            var sumResult = await WithDeadline(
                token => client.SumHandleReadAsync(requests, token),
                device.Timeout,
                ct).ConfigureAwait(false);

            if (!sumResult.OverallSucceeded)
            {
                if (!rebuiltThisCycle && AdsErrorCodes.IsHandleInvalidation(sumResult.OverallErrorCode))
                {
                    needRebuild = true;
                    overallAborted = true;
                    break;
                }

                throw new AdsClientException(
                    "HMI_ADS_SUM_READ_FAILED",
                    $"ADS 批量读取失败：{AdsErrorCodes.Format(sumResult.OverallErrorCode, sumResult.OverallErrorName)}。",
                    sumResult.OverallErrorCode);
            }

            if (sumResult.Items.Count != requests.Count)
                throw new AdsClientException("HMI_ADS_BAD_RESPONSE", "ADS 批量读取响应项数与请求数不匹配。");

            var batchAt = Now();
            var values = new List<TagRuntimeValue>(count);
            var issues = new List<AdsStatusIssue>();
            var batchHasGood = false;

            for (var i = 0; i < count; i++)
            {
                var point = readablePoints[start + i];
                var item = sumResult.Items[pointRequestIndices[i]];

                if (item.Succeeded)
                {
                    var decoded = AdsValueDecoder.Decode(point.Mapping, item.Data.Span, point.StringLength);
                    if (decoded.Succeeded)
                    {
                        values.Add(new TagRuntimeValue(point.TagId, decoded.Value, "good", batchAt));
                        batchHasGood = true;
                        rebuiltOnceTagIds.Remove(point.TagId);
                    }
                    else
                    {
                        values.Add(new TagRuntimeValue(point.TagId, HmiJson.Null, "bad", batchAt));
                        issues.Add(new AdsStatusIssue(
                            decoded.ErrorCode ?? "HMI_ADS_DECODE_ERROR",
                            $"信号「{point.TagId}」({point.SymbolPath}) 解码失败：{decoded.ErrorMessage}",
                            point.TagId));
                    }
                }
                else
                {
                    values.Add(new TagRuntimeValue(point.TagId, HmiJson.Null, "bad", batchAt));
                    issues.Add(new AdsStatusIssue(
                        "HMI_ADS_READ_ERROR",
                        $"信号「{point.TagId}」({point.SymbolPath}) ADS 读取失败：{AdsErrorCodes.Format(item.ErrorCode, item.ErrorName)}。",
                        point.TagId));

                    if (!rebuiltThisCycle && AdsErrorCodes.IsHandleInvalidation(item.ErrorCode) &&
                        !rebuiltOnceTagIds.Contains(point.TagId))
                    {
                        needRebuild = true;
                        invalidatedPoints.Add((point.TagId, point.SymbolPath));
                    }
                }
            }

            await onEvent(new AdsPollEvent.Batch(batchAt, batchIndex, batchCount, values, issues, batchHasGood), ct)
                .ConfigureAwait(false);
            hasGood |= batchHasGood;
        }

        return (hasGood, batchCount, needRebuild, overallAborted, invalidatedPoints);
    }

    private async Task ReleaseHandlesBestEffortAsync(
        IAdsReadOnlyClient client,
        Dictionary<string, uint> handleByPath,
        int batchSize,
        TimeSpan timeout,
        CancellationToken ct)
    {
        if (handleByPath.Count == 0) return;

        var handles = handleByPath.Values.Where(h => h != 0).ToArray();
        if (handles.Length == 0) return;

        for (var offset = 0; offset < handles.Length; offset += batchSize)
        {
            var count = Math.Min(batchSize, handles.Length - offset);
            var slice = new uint[count];
            Array.Copy(handles, offset, slice, 0, count);
            try
            {
                await WithDeadline(
                    token => client.ReleaseVariableHandlesAsync(slice, token),
                    timeout,
                    ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch
            {
                // Best-effort handle release; swallow errors so teardown/rebuilds proceed cleanly.
            }
        }
    }

    private static async Task CleanupSessionAsync(
        IAdsReadOnlyClient? client,
        Dictionary<string, uint> handleByPath,
        int batchSize)
    {
        if (client is null) return;

        try
        {
            if (handleByPath.Count > 0)
            {
                var handles = handleByPath.Values.Where(h => h != 0).ToArray();
                using var cleanupTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                for (var offset = 0; offset < handles.Length; offset += batchSize)
                {
                    var count = Math.Min(batchSize, handles.Length - offset);
                    var slice = new uint[count];
                    Array.Copy(handles, offset, slice, 0, count);
                    try
                    {
                        await client.ReleaseVariableHandlesAsync(slice, cleanupTimeout.Token).ConfigureAwait(false);
                    }
                    catch
                    {
                        break;
                    }
                }
            }
        }
        finally
        {
            handleByPath.Clear();
            try { await client.DisposeAsync().ConfigureAwait(false); }
            catch { }
        }
    }

    private async Task WithDeadline(Func<CancellationToken, Task> operation, TimeSpan timeout, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var timeoutCts = new CancellationTokenSource(timeout, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeoutCts.Token);
        await operation(linked.Token).ConfigureAwait(false);
    }

    private async Task<T> WithDeadline<T>(Func<CancellationToken, Task<T>> operation, TimeSpan timeout, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        using var timeoutCts = new CancellationTokenSource(timeout, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeoutCts.Token);
        return await operation(linked.Token).ConfigureAwait(false);
    }

    private long Now() => clock.GetUtcNow().ToUnixTimeMilliseconds();

    private static TagRuntimeValue[] InvalidateAll(AdsPollingDevice device, long atMs) =>
        device.TagIds.Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", atMs)).ToArray();

    private static TagRuntimeValue[] InvalidatePoints(IReadOnlyList<AdsReadPoint> points, long atMs) =>
        points.Select(point => new TagRuntimeValue(point.TagId, HmiJson.Null, "bad", atMs)).ToArray();

    private static string FormatStoppedMessage(AdsDeviceStateInfo state) => state.State switch
    {
        AdsStateKind.Stop or AdsStateKind.Stopping => $"PLC 已停止运行（AdsState={state.State}），所有测点已置为 bad。",
        AdsStateKind.Config or AdsStateKind.Reconfig or AdsStateKind.SaveConfig or AdsStateKind.LoadConfig =>
            $"TwinCAT 处于配置模式（AdsState={state.State}），所有测点已置为 bad。",
        AdsStateKind.Error or AdsStateKind.Exception or AdsStateKind.PowerFailure =>
            $"PLC 处于异常状态（AdsState={state.State}），所有测点已置为 bad。",
        _ => $"PLC 未处于运行态（AdsState={state.State}，raw={state.RawAdsState}），所有测点已置为 bad。"
    };
}
