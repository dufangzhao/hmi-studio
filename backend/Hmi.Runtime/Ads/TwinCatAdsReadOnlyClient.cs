using System.Net.Sockets;
using System.Text;
using Hmi.Core;
using TwinCAT;
using TwinCAT.Ads;
using TwinCAT.Ads.SumCommand;
using TwinCAT.Ads.TypeSystem;
using TwinCAT.TypeSystem;
using TwinCAT.ValueAccess;

namespace Hmi.Runtime.Ads;

public sealed class TwinCatAdsReadOnlyClientFactory : IAdsReadOnlyClientFactory
{
    public IAdsReadOnlyClient Create() => new TwinCatAdsReadOnlyClient();
}

/// <summary>
/// Read-only Beckhoff TwinCAT ADS client backed by <c>Beckhoff.TwinCAT.Ads</c>.
/// Exposes strictly read, symbol-browse, state-read, and handle lifecycle operations;
/// no physical write or control-state API is defined or called.
/// </summary>
public sealed class TwinCatAdsReadOnlyClient : IAdsReadOnlyClient
{
    private const int MaxAdaptDepth = 32;
    private const int MaxAliasResolutionDepth = 16;
    private const int MaxFallbackArrayElements = 256;
    private const int TeardownReleaseBatchSize = 250;

    private readonly object _handleGate = new();
    private readonly HashSet<uint> _activeHandles = [];
    private AdsClient? _client;
    private int _disposed;

    public async Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        ct.ThrowIfCancellationRequested();

        await DisposeClientAsync().ConfigureAwait(false);

        var timeoutMs = (int)Math.Clamp(Math.Ceiling(timeout.TotalMilliseconds), 200d, 30_000d);
        var client = new AdsClient { Timeout = timeoutMs };
        try
        {
            if (string.Equals(endpoint.AmsNetId, AdsTargets.LocalAlias, StringComparison.Ordinal))
                await client.ConnectAsync(endpoint.AdsPort, ct).ConfigureAwait(false);
            else
                await client.ConnectAsync(AmsNetId.Parse(endpoint.AmsNetId), endpoint.AdsPort, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            SafeDispose(client);
            if (ex is OperationCanceledException && ct.IsCancellationRequested) throw;
            if (ex is OperationCanceledException)
                throw new AdsClientException("HMI_ADS_TIMEOUT", $"连接 ADS 目标「{endpoint}」超时。", AdsErrorCodes.ClientSyncTimeout, ex);
            if (IsAdsTransportException(ex))
                throw TranslateException("HMI_ADS_CONNECT_FAILED", $"无法连接到 ADS 目标「{endpoint}」：{ex.Message}", ex);
            throw;
        }

        var previous = Interlocked.Exchange(ref _client, client);
        if (previous is not null)
            await DisposeDetachedClientAsync(previous).ConfigureAwait(false);

        if (Volatile.Read(ref _disposed) != 0)
        {
            await DisposeClientAsync().ConfigureAwait(false);
            throw new ObjectDisposedException(nameof(TwinCatAdsReadOnlyClient));
        }
    }

    public async Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
    {
        var client = RequireClient();
        ct.ThrowIfCancellationRequested();

        try
        {
            var stateResult = await client.ReadStateAsync(ct).ConfigureAwait(false);
            if (!stateResult.Succeeded)
            {
                throw new AdsClientException(
                    "HMI_ADS_STATE_FAILED",
                    $"读取 PLC ADS 状态失败：{AdsErrorCodes.Format((int)stateResult.ErrorCode, stateResult.ErrorCode.ToString())}。",
                    (int)stateResult.ErrorCode);
            }

            var adsState = stateResult.State.AdsState;
            var stateKind = MapAdsState(adsState);
            uint? symbolVersion = null;

            if (stateKind == AdsStateKind.Run)
            {
                var versionResult = await client.ReadAsync(
                    (uint)AdsReservedIndexGroup.SymbolVersion,
                    0u,
                    1,
                    ct).ConfigureAwait(false);

                if (versionResult.Succeeded && versionResult.Data.Length >= 1)
                    symbolVersion = versionResult.Data.Span[0];
            }

            return new AdsDeviceStateInfo(stateKind, (short)adsState, unchecked((ushort)stateResult.State.DeviceState), symbolVersion);
        }
        catch (AdsClientException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            throw new AdsClientException("HMI_ADS_TIMEOUT", "读取 PLC ADS 状态超时。", AdsErrorCodes.ClientSyncTimeout, ex);
        }
        catch (Exception ex) when (IsAdsTransportException(ex))
        {
            throw TranslateException("HMI_ADS_STATE_FAILED", $"读取 PLC ADS 状态失败：{ex.Message}", ex);
        }
    }

    public async Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
    {
        var client = RequireClient();
        ct.ThrowIfCancellationRequested();

        try
        {
            var settings = new SymbolLoaderSettings(SymbolsLoadMode.VirtualTree, ValueAccessMode.IndexGroupOffsetPreferred);
            var loader = SymbolLoaderFactory.Create(client, settings);
            using var disposableLoader = loader as IDisposable;
            var result = await loader.GetSymbolsAsync(ct).ConfigureAwait(false);
            if (!result.Succeeded)
            {
                throw new AdsClientException(
                    "HMI_ADS_SYMBOLS_FAILED",
                    $"加载 PLC 符号表失败：{AdsErrorCodes.Format((int)result.ErrorCode, result.ErrorCode.ToString())}。",
                    (int)result.ErrorCode);
            }

            if (result.Symbols is null || result.Symbols.Count == 0) return [];

            var limit = new SymbolLoadLimit(ct);
            var adapted = limit.NewList(result.Symbols.Count);
            var activePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var symbol in result.Symbols)
                adapted.Add(AdaptSymbol(symbol, 0, activePaths, limit));
            return adapted;
        }
        catch (AdsClientException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            throw new AdsClientException("HMI_ADS_TIMEOUT", "加载 PLC 符号表超时。", AdsErrorCodes.ClientSyncTimeout, ex);
        }
        catch (Exception ex) when (IsAdsTransportException(ex))
        {
            throw TranslateException("HMI_ADS_SYMBOLS_FAILED", $"加载 PLC 符号表失败：{ex.Message}", ex);
        }
    }

    public async Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
        IReadOnlyList<string> symbolPaths, CancellationToken ct)
    {
        var client = RequireClient();
        ct.ThrowIfCancellationRequested();
        if (symbolPaths.Count == 0) return [];

        try
        {
            var paths = symbolPaths is IList<string> list ? list : symbolPaths.ToList();
            // Use uncached SumCreateHandlesBase + SumReleaseHandlesBase so PLC stop/SymbolVersion reloads
            // always resolve fresh server handles instead of reusing potentially stale AdsClient cache entries,
            // while _activeHandles guarantees best-effort release on DisposeAsync.
            var command = new SumCreateHandlesBase(client, paths, SumCommandErrorStrategy.None, SumFallbackMode.All);
            var result = await command.CreateHandlesAsync(ct).ConfigureAwait(false);
            if (result.Handles is { Length: > 0 } createdHandles)
                TrackHandles(createdHandles);

            if (result.ErrorCode != AdsErrorCode.NoError)
            {
                throw new AdsClientException(
                    "HMI_ADS_HANDLE_CREATE_FAILED",
                    $"批量创建 ADS 变量句柄失败：{AdsErrorCodes.Format((int)result.ErrorCode, result.ErrorCode.ToString())}。",
                    (int)result.ErrorCode);
            }

            var items = new AdsHandleCreateResult[symbolPaths.Count];
            var subErrors = result.SubErrors;
            var handles = result.Handles;
            for (var i = 0; i < symbolPaths.Count; i++)
            {
                var subError = subErrors is not null && i < subErrors.Length ? subErrors[i] : AdsErrorCode.NoError;
                var handle = subError == AdsErrorCode.NoError && handles is not null && i < handles.Length ? handles[i] : 0u;
                items[i] = new AdsHandleCreateResult(
                    symbolPaths[i],
                    handle,
                    (int)subError,
                    subError == AdsErrorCode.NoError ? null : subError.ToString());
            }
            return items;
        }
        catch (AdsClientException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            throw new AdsClientException("HMI_ADS_TIMEOUT", "批量创建 ADS 变量句柄超时。", AdsErrorCodes.ClientSyncTimeout, ex);
        }
        catch (Exception ex) when (IsAdsTransportException(ex))
        {
            throw TranslateException("HMI_ADS_HANDLE_CREATE_FAILED", $"批量创建 ADS 变量句柄失败：{ex.Message}", ex);
        }
    }

    public async Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct)
    {
        var client = Volatile.Read(ref _client);
        if (Volatile.Read(ref _disposed) != 0 || client is null || handles.Count == 0) return;

        var validHandles = handles.Where(h => h != 0).Distinct().ToArray();
        if (validHandles.Length == 0) return;

        try
        {
            var command = new SumReleaseHandlesBase(client, validHandles, SumCommandErrorStrategy.None, SumFallbackMode.All);
            await command.ReleaseHandlesAsync(ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            throw new AdsClientException("HMI_ADS_TIMEOUT", "批量释放 ADS 变量句柄超时。", AdsErrorCodes.ClientSyncTimeout, ex);
        }
        catch (Exception ex) when (IsAdsTransportException(ex))
        {
            throw TranslateException("HMI_ADS_HANDLE_RELEASE_FAILED", $"批量释放 ADS 变量句柄失败：{ex.Message}", ex);
        }
        finally
        {
            UntrackHandles(validHandles);
        }
    }

    public async Task<AdsSumReadResult> SumHandleReadAsync(
        IReadOnlyList<AdsHandleReadRequest> requests, CancellationToken ct)
    {
        var client = RequireClient();
        ct.ThrowIfCancellationRequested();
        if (requests.Count == 0) return new AdsSumReadResult(AdsErrorCodes.NoError, []);

        try
        {
            var entries = new IgIoSumReadEntry[requests.Count];
            for (var i = 0; i < requests.Count; i++)
            {
                entries[i] = new IgIoSumReadEntry(
                    (uint)AdsReservedIndexGroup.SymbolValueByHandle,
                    requests[i].Handle,
                    requests[i].ByteLength);
            }

            var command = new SumReadEx2(client, entries, SumCommandErrorStrategy.None, SumFallbackMode.All);
            var result = await command.ReadRawAsync(ct).ConfigureAwait(false);
            if (result.ErrorCode != AdsErrorCode.NoError)
            {
                return new AdsSumReadResult(
                    (int)result.ErrorCode,
                    [],
                    result.ErrorCode.ToString());
            }

            var items = new AdsHandleReadItem[requests.Count];
            var subErrors = result.SubErrors;
            var blocks = result.ReadBlocks;
            for (var i = 0; i < requests.Count; i++)
            {
                var subError = subErrors is not null && i < subErrors.Length ? subErrors[i] : AdsErrorCode.NoError;
                var data = subError == AdsErrorCode.NoError && blocks is not null && i < blocks.Count
                    ? blocks[i]
                    : ReadOnlyMemory<byte>.Empty;
                items[i] = new AdsHandleReadItem(
                    requests[i].Handle,
                    (int)subError,
                    data,
                    subError == AdsErrorCode.NoError ? null : subError.ToString());
            }

            return new AdsSumReadResult(AdsErrorCodes.NoError, items);
        }
        catch (AdsClientException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException ex)
        {
            throw new AdsClientException("HMI_ADS_TIMEOUT", "批量读取 ADS 变量超时。", AdsErrorCodes.ClientSyncTimeout, ex);
        }
        catch (Exception ex) when (IsAdsTransportException(ex))
        {
            throw TranslateException("HMI_ADS_SUM_READ_FAILED", $"批量读取 ADS 变量失败：{ex.Message}", ex);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        await DisposeClientAsync().ConfigureAwait(false);
    }

    private AdsClient RequireClient()
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
        return Volatile.Read(ref _client) ?? throw new AdsClientException("HMI_ADS_NOT_CONNECTED", "ADS 客户端尚未建立连接。");
    }

    private void TrackHandles(IEnumerable<uint> handles)
    {
        lock (_handleGate)
        {
            foreach (var handle in handles)
                if (handle != 0)
                    _activeHandles.Add(handle);
        }
    }

    private void UntrackHandles(IEnumerable<uint> handles)
    {
        lock (_handleGate)
        {
            foreach (var handle in handles)
                _activeHandles.Remove(handle);
        }
    }

    private uint[] DrainTrackedHandles()
    {
        lock (_handleGate)
        {
            if (_activeHandles.Count == 0) return [];
            var snapshot = _activeHandles.ToArray();
            _activeHandles.Clear();
            return snapshot;
        }
    }

    private async Task DisposeClientAsync()
    {
        var remainingHandles = DrainTrackedHandles();
        var client = Interlocked.Exchange(ref _client, null);
        if (client is null) return;
        try
        {
            if (remainingHandles.Length > 0 && client.IsConnected)
            {
                using var releaseTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                for (var offset = 0; offset < remainingHandles.Length; offset += TeardownReleaseBatchSize)
                {
                    var count = Math.Min(TeardownReleaseBatchSize, remainingHandles.Length - offset);
                    var slice = new uint[count];
                    Array.Copy(remainingHandles, offset, slice, 0, count);
                    try
                    {
                        var command = new SumReleaseHandlesBase(client, slice, SumCommandErrorStrategy.None, SumFallbackMode.All);
                        await command.ReleaseHandlesAsync(releaseTimeout.Token).ConfigureAwait(false);
                    }
                    catch
                    {
                        break;
                    }
                }
            }

            if (client.IsConnected)
                await client.DisconnectAsync(CancellationToken.None).ConfigureAwait(false);
        }
        catch
        {
            // Ignore disconnect failures during teardown.
        }
        finally
        {
            SafeDispose(client);
        }
    }

    private static async Task DisposeDetachedClientAsync(AdsClient client)
    {
        try
        {
            if (client.IsConnected)
                await client.DisconnectAsync(CancellationToken.None).ConfigureAwait(false);
        }
        catch
        {
            // Ignore disconnect failures during teardown.
        }
        finally
        {
            SafeDispose(client);
        }
    }

    private static void SafeDispose(AdsClient client)
    {
        try { client.Dispose(); }
        catch { }
    }

    // The SDK can expose shared type graphs. Bound their materialization before the separate
    // tree/array limits apply, retaining room for ordinary paged browsing of larger projects.
    private sealed class SymbolLoadLimit(CancellationToken ct)
    {
        private int _remaining = 100_000;

        public List<AdsRawSymbol> NewList(int count)
        {
            if (count > _remaining) throw TooMany();
            return new(count);
        }

        public void Consume()
        {
            ct.ThrowIfCancellationRequested();
            if (--_remaining < 0) throw TooMany();
        }

        private static AdsClientException TooMany() =>
            new("HMI_ADS_SYMBOLS_FAILED", "PLC 符号和类型声明超过 100000 项，无法完整读取。");
    }

    private static AdsRawSymbol AdaptSymbol(ISymbol symbol, int depth, HashSet<string> activePaths, SymbolLoadLimit limit)
    {
        limit.Consume();

        var path = symbol.InstancePath ?? symbol.InstanceName ?? "";
        var name = symbol.InstanceName ?? path;
        var rawType = ResolveRawTypeName(symbol.TypeName, symbol.DataType);
        var comment = string.IsNullOrWhiteSpace(symbol.Comment) ? null : symbol.Comment;
        var resolvedDataType = symbol.DataType is not null ? UnwrapAlias(symbol.DataType) : null;
        var isContainer = SymbolExtensions.IsContainerType(symbol) || symbol is IVirtualStructInstance ||
                          (resolvedDataType is not null && DataTypeExtension.IsContainer(resolvedDataType));
        uint? indexGroup = null;
        uint? indexOffset = null;
        if (symbol is IProcessImageAddress address && !address.IsVirtual)
        {
            indexGroup = address.IndexGroup;
            indexOffset = address.IndexOffset;
        }

        var isPointerOrRef = symbol.IsPointer || symbol.IsReference ||
                             symbol.Category is DataTypeCategory.Pointer or DataTypeCategory.Reference or DataTypeCategory.Interface ||
                             (resolvedDataType is not null &&
                              (DataTypeExtension.IsPointer(resolvedDataType) || DataTypeExtension.IsReference(resolvedDataType)));
        if (isPointerOrRef)
        {
            return new AdsRawSymbol(
                path, name, rawType,
                Comment: comment, ByteSize: symbol.ByteSize,
                IndexGroup: indexGroup, IndexOffset: indexOffset,
                IsPointerOrReference: true);
        }

        if (symbol.IsRecursive || depth >= MaxAdaptDepth || (path.Length > 0 && !activePaths.Add(path)))
        {
            return new AdsRawSymbol(
                path, name, rawType,
                Comment: comment, ByteSize: symbol.ByteSize,
                IndexGroup: indexGroup, IndexOffset: indexOffset,
                IsContainer: isContainer,
                IsRecursive: true);
        }

        try
        {
            if (symbol.Category == DataTypeCategory.Array || symbol is IArrayInstance || resolvedDataType is IArrayType)
            {
                var arrayInstance = symbol as IArrayInstance;
                var arrayType = resolvedDataType as IArrayType;
                var rawDims = arrayInstance?.Dimensions ?? arrayType?.Dimensions;
                var dims = rawDims is { Count: > 0 }
                    ? rawDims.Select(d => new AdsArrayDimension(d.LowerBound, d.ElementCount)).ToArray()
                    : null;

                var elementType = arrayInstance?.ElementType ?? arrayType?.ElementType;
                AdsRawSymbol? elementTemplate = null;
                IReadOnlyList<AdsRawSymbol>? children = null;

                if (elementType is not null)
                {
                    var activeTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    elementTemplate = AdaptDataTypeTemplate(elementType, depth + 1, activeTypes, limit);
                }
                else if (symbol.SubSymbols is { Count: > 0 and <= MaxFallbackArrayElements })
                {
                    var list = limit.NewList(symbol.SubSymbols.Count);
                    foreach (var sub in symbol.SubSymbols)
                        list.Add(AdaptSymbol(sub, depth + 1, activePaths, limit));
                    children = list;
                }

                return new AdsRawSymbol(
                    path, name, rawType,
                    Children: children,
                    ArrayDimensions: dims,
                    ArrayElementTemplate: elementTemplate,
                    Comment: comment,
                    ByteSize: symbol.ByteSize,
                    IndexGroup: indexGroup,
                    IndexOffset: indexOffset,
                    IsContainer: true);
            }

            if (isContainer && symbol.SubSymbols is { Count: > 0 })
            {
                var children = limit.NewList(symbol.SubSymbols.Count);
                foreach (var sub in symbol.SubSymbols)
                    children.Add(AdaptSymbol(sub, depth + 1, activePaths, limit));

                return new AdsRawSymbol(
                    path, name, rawType,
                    Children: children,
                    Comment: comment,
                    ByteSize: symbol.ByteSize,
                    IndexGroup: indexGroup,
                    IndexOffset: indexOffset,
                    IsContainer: true);
            }

            return new AdsRawSymbol(
                path, name, rawType,
                Comment: comment,
                ByteSize: symbol.ByteSize,
                IndexGroup: indexGroup,
                IndexOffset: indexOffset,
                IsContainer: isContainer)
            {
                HasUnresolvedType = symbol.DataType is null && !AdsTypeMapper.Map(rawType).Supported
            };
        }
        finally
        {
            if (path.Length > 0) activePaths.Remove(path);
        }
    }

    private static AdsRawSymbol AdaptDataTypeTemplate(
        IDataType dataType, int depth, HashSet<string> activeTypes, SymbolLoadLimit limit)
    {
        limit.Consume();

        var resolved = UnwrapAlias(dataType);
        var rawType = ResolveRawTypeName(resolved.Name, resolved);
        var comment = string.IsNullOrWhiteSpace(resolved.Comment) ? null : resolved.Comment;
        var typeKey = string.IsNullOrEmpty(resolved.FullName) ? resolved.Name : resolved.FullName;
        var isContainer = DataTypeExtension.IsContainer(resolved);

        var isPointerOrRef = DataTypeExtension.IsPointer(resolved) || DataTypeExtension.IsReference(resolved) ||
                             resolved.Category is DataTypeCategory.Pointer or DataTypeCategory.Reference or DataTypeCategory.Interface;
        if (isPointerOrRef)
        {
            return new AdsRawSymbol("", "", rawType, Comment: comment, ByteSize: resolved.ByteSize, IsPointerOrReference: true);
        }

        if (depth >= MaxAdaptDepth || (typeKey.Length > 0 && !activeTypes.Add(typeKey)))
        {
            return new AdsRawSymbol("", "", rawType, Comment: comment, ByteSize: resolved.ByteSize,
                IsContainer: isContainer, IsRecursive: true);
        }

        try
        {
            if (resolved is IArrayType nestedArray)
            {
                var dims = nestedArray.Dimensions is { Count: > 0 }
                    ? nestedArray.Dimensions.Select(d => new AdsArrayDimension(d.LowerBound, d.ElementCount)).ToArray()
                    : null;
                var elementTemplate = nestedArray.ElementType is not null
                    ? AdaptDataTypeTemplate(nestedArray.ElementType, depth + 1, activeTypes, limit)
                    : null;

                return new AdsRawSymbol("", "", rawType,
                    ArrayDimensions: dims,
                    ArrayElementTemplate: elementTemplate,
                    Comment: comment,
                    ByteSize: resolved.ByteSize,
                    IsContainer: true);
            }

            if (resolved is IInterfaceType structLike && structLike.AllMembers is { Count: > 0 })
            {
                var children = limit.NewList(structLike.AllMembers.Count);
                foreach (var member in structLike.AllMembers)
                {
                    var memberName = member.InstanceName ?? "";
                    var memberComment = string.IsNullOrWhiteSpace(member.Comment) ? null : member.Comment;
                    if (member.DataType is not null)
                    {
                        var childTemplate = AdaptDataTypeTemplate(member.DataType, depth + 1, activeTypes, limit);
                        children.Add(childTemplate with
                        {
                            Name = memberName,
                            SymbolPath = memberName,
                            Comment = memberComment ?? childTemplate.Comment,
                            ByteSize = member.ByteSize > 0 ? member.ByteSize : childTemplate.ByteSize
                        });
                    }
                    else
                    {
                        limit.Consume();
                        children.Add(new AdsRawSymbol(
                            memberName,
                            memberName,
                            member.TypeName ?? "",
                            Comment: memberComment,
                            ByteSize: member.ByteSize)
                        {
                            HasUnresolvedType = !AdsTypeMapper.Map(member.TypeName).Supported
                        });
                    }
                }

                return new AdsRawSymbol("", "", rawType,
                    Children: children,
                    Comment: comment,
                    ByteSize: resolved.ByteSize,
                    IsContainer: true);
            }

            if (resolved is IUnionType unionType && unionType.Fields is { Count: > 0 })
            {
                var children = limit.NewList(unionType.Fields.Count);
                foreach (var field in unionType.Fields)
                {
                    var fieldName = field.InstanceName ?? "";
                    var fieldComment = string.IsNullOrWhiteSpace(field.Comment) ? null : field.Comment;
                    if (field.DataType is not null)
                    {
                        var childTemplate = AdaptDataTypeTemplate(field.DataType, depth + 1, activeTypes, limit);
                        children.Add(childTemplate with
                        {
                            Name = fieldName,
                            SymbolPath = fieldName,
                            Comment = fieldComment ?? childTemplate.Comment,
                            ByteSize = field.ByteSize > 0 ? field.ByteSize : childTemplate.ByteSize
                        });
                    }
                    else
                    {
                        limit.Consume();
                        children.Add(new AdsRawSymbol(
                            fieldName,
                            fieldName,
                            field.TypeName ?? "",
                            Comment: fieldComment,
                            ByteSize: field.ByteSize)
                        {
                            HasUnresolvedType = !AdsTypeMapper.Map(field.TypeName).Supported
                        });
                    }
                }

                return new AdsRawSymbol("", "", rawType,
                    Children: children,
                    Comment: comment,
                    ByteSize: resolved.ByteSize,
                    IsContainer: true);
            }

            return new AdsRawSymbol("", "", rawType,
                Comment: comment,
                ByteSize: resolved.ByteSize,
                IsContainer: isContainer);
        }
        finally
        {
            if (typeKey.Length > 0) activeTypes.Remove(typeKey);
        }
    }

    private static IDataType UnwrapAlias(IDataType dataType)
    {
        var current = dataType;
        var steps = 0;
        while (steps++ < MaxAliasResolutionDepth)
        {
            if (current is IAliasType alias && alias.BaseType is not null)
                current = alias.BaseType;
            else if (current is ISubRangeType subRange && subRange.BaseType is not null)
                current = subRange.BaseType;
            else
                break;
        }
        return current;
    }

    private static string ResolveRawTypeName(string? typeName, IDataType? dataType)
    {
        if (!string.IsNullOrWhiteSpace(typeName))
        {
            var resolved = dataType is not null ? UnwrapAlias(dataType) : null;
            if (resolved is IStringType strType && strType.Length > 0 &&
                string.Equals(ProjectValidator.TrimBlankText(typeName), "STRING", StringComparison.OrdinalIgnoreCase) &&
                strType.Length != AdsTypeMapper.DefaultStringLength)
                return strType.Encoding == Encoding.Unicode ? $"WSTRING({strType.Length})" : $"STRING({strType.Length})";

            if (AdsTypeMapper.Map(typeName).Supported || dataType is not (IAliasType or ISubRangeType))
                return typeName;

            var unwrappedName = FormatDataTypeName(resolved!);
            if (!string.IsNullOrWhiteSpace(unwrappedName) && AdsTypeMapper.Map(unwrappedName).Supported)
                return unwrappedName;
            return typeName;
        }

        if (dataType is null) return "";
        return FormatDataTypeName(UnwrapAlias(dataType));
    }

    private static string FormatDataTypeName(IDataType resolved)
    {
        if (resolved is IStringType strType && strType.Length > 0)
        {
            if (string.IsNullOrWhiteSpace(resolved.Name) ||
                (string.Equals(ProjectValidator.TrimBlankText(resolved.Name), "STRING", StringComparison.OrdinalIgnoreCase) &&
                 strType.Length != AdsTypeMapper.DefaultStringLength))
                return strType.Encoding == Encoding.Unicode ? $"WSTRING({strType.Length})" : $"STRING({strType.Length})";
        }
        if (!string.IsNullOrWhiteSpace(resolved.Name)) return resolved.Name;
        return "";
    }

    private static AdsStateKind MapAdsState(AdsState state) => state switch
    {
        AdsState.Invalid => AdsStateKind.Invalid,
        AdsState.Idle => AdsStateKind.Idle,
        AdsState.Reset => AdsStateKind.Reset,
        AdsState.Init => AdsStateKind.Init,
        AdsState.Start => AdsStateKind.Start,
        AdsState.Run => AdsStateKind.Run,
        AdsState.Stop => AdsStateKind.Stop,
        AdsState.SaveConfig => AdsStateKind.SaveConfig,
        AdsState.LoadConfig => AdsStateKind.LoadConfig,
        AdsState.PowerFailure => AdsStateKind.PowerFailure,
        AdsState.PowerGood => AdsStateKind.PowerGood,
        AdsState.Error => AdsStateKind.Error,
        AdsState.Shutdown => AdsStateKind.Shutdown,
        AdsState.Suspend => AdsStateKind.Suspend,
        AdsState.Resume => AdsStateKind.Resume,
        AdsState.Config => AdsStateKind.Config,
        AdsState.Reconfig => AdsStateKind.Reconfig,
        AdsState.Stopping => AdsStateKind.Stopping,
        AdsState.Incompatible => AdsStateKind.Incompatible,
        AdsState.Exception => AdsStateKind.Exception,
        _ => AdsStateKind.Unknown,
    };

    private static bool IsAdsTransportException(Exception ex) =>
        ex is AdsException or ClientNotConnectedException or SessionException or IOException or SocketException or TimeoutException or ObjectDisposedException;

    private static AdsClientException TranslateException(string defaultCode, string message, Exception ex)
    {
        if (ex is AdsErrorException adsError)
        {
            var code = adsError.ErrorCode == AdsErrorCode.ClientSyncTimeOut ? "HMI_ADS_TIMEOUT" : defaultCode;
            return new AdsClientException(code, message, (int)adsError.ErrorCode, ex);
        }
        if (ex is TimeoutException)
            return new AdsClientException("HMI_ADS_TIMEOUT", message, AdsErrorCodes.ClientSyncTimeout, ex);
        return new AdsClientException(defaultCode, message, null, ex);
    }
}
