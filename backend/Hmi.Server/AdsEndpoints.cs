using System.Diagnostics;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Hmi.Core;
using Hmi.Runtime.Ads;
using Hmi.Storage;

namespace Hmi.Server;

internal static class AdsEndpoints
{
    private const int MaxRequestBytes = TagSheetParser.MaxFileBytes;
    private const int DefaultTimeoutMs = 2000;
    private const int MinTimeoutMs = 200;
    private const int MaxTimeoutMs = 30_000;
    private const string AdsRequestCode = "INVALID_ADS_REQUEST";
    private const string PreviewRequestCode = "INVALID_ADS_PREVIEW";

    private static readonly IReadOnlyList<string> PreservedAdsFields =
    [
        "id", "name", "group", "access", "unit", "format", "initialValue", "initialQuality", "alarm", "history"
    ];

    public static void MapAds(this RouteGroupBuilder api)
    {
        api.MapPost("/ads/test", TestAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/ads/symbols", SymbolsAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/ads/snapshot", SnapshotAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/tags/import/twincat-symbols", TwinCatUpload.ReadAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/tags/import/ads-preview", (HttpRequest request, ProjectRequest project) => PreviewAsync(request, project.Session))
            .RequireRole(HmiRoles.Engineer, devOnly: true);
    }

    private static async Task<IResult> TestAsync(HttpRequest request, AdsTargets adsTargets,
        IAdsReadOnlyClientFactory factory, ILoggerFactory loggerFactory)
    {
        var ct = request.HttpContext.RequestAborted;
        var parsed = await ReadJsonAsync<AdsTestRequest>(request, AdsRequestCode, ct);
        if (parsed.Error is not null) return parsed.Error;
        var body = parsed.Value!;

        if (AdsTargets.ParseEndpoint(body.AmsNetId, body.AdsPort) is not { } endpoint)
            return Error(400, "INVALID_ADS_TARGET", "请提供有效的 ADS AMS NetID（local 或 6 段格式）与端口（1–65535）。");

        var timeoutMs = body.TimeoutMs ?? DefaultTimeoutMs;
        if (timeoutMs is < MinTimeoutMs or > MaxTimeoutMs)
            return Error(400, "INVALID_ADS_TARGET", "ADS 请求超时时间须在 200 到 30000 毫秒之间。");

        if (!adsTargets.Allows(endpoint))
            return Error(403, "ADS_TARGET_NOT_ALLOWED", NotAllowedMessage(adsTargets, endpoint));

        var logger = loggerFactory.CreateLogger("AdsEndpoints");
        var stopwatch = Stopwatch.StartNew();
        using var timeoutCts = new CancellationTokenSource(TimeSpan.FromMilliseconds(timeoutMs));
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeoutCts.Token);
        var requestToken = linked.Token;
        try
        {
            await using var client = factory.Create();
            await client.ConnectAsync(endpoint, TimeSpan.FromMilliseconds(timeoutMs), requestToken);
            var state = await client.ReadStateAsync(requestToken);
            stopwatch.Stop();

            int? symbolCountEstimate = null;
            try
            {
                var symbols = await client.LoadSymbolsAsync(requestToken);
                var estimate = AdsSymbolTreeBuilder.Build(symbols,
                    new AdsSymbolQuery(MaxNodes: 1, ExcludeSystemVars: true));
                symbolCountEstimate = estimate.TotalCount;
            }
            catch (Exception error) when (!timeoutCts.IsCancellationRequested &&
                !(error is OperationCanceledException && ct.IsCancellationRequested))
            {
                // Symbol counting is advisory: a symbol load failure must not turn a reachable target into a 500.
                logger.LogWarning("ADS symbol count estimate unavailable for {Endpoint}: {ErrorType}",
                    endpoint, error.GetType().Name);
            }

            return Results.Ok(new AdsTestResponse(
                Reachable: true,
                AmsNetId: endpoint.AmsNetId,
                AdsPort: endpoint.AdsPort,
                AdsState: state.State.ToString(),
                RawAdsState: state.RawAdsState,
                DeviceState: state.DeviceState,
                SymbolVersion: state.SymbolVersion,
                SymbolCountEstimate: symbolCountEstimate,
                LatencyMs: stopwatch.ElapsedMilliseconds,
                Diagnostic: null));
        }
        catch (Exception error) when (IsTransportFailure(error, ct))
        {
            stopwatch.Stop();
            var diagnostic = DiagnosticFrom(error);
            return Results.Ok(new AdsTestResponse(
                Reachable: false,
                AmsNetId: endpoint.AmsNetId,
                AdsPort: endpoint.AdsPort,
                AdsState: null,
                RawAdsState: null,
                DeviceState: null,
                SymbolVersion: null,
                SymbolCountEstimate: null,
                LatencyMs: stopwatch.ElapsedMilliseconds,
                Diagnostic: diagnostic));
        }
    }

    private static async Task<IResult> SymbolsAsync(HttpRequest request, AdsTargets adsTargets,
        IAdsReadOnlyClientFactory factory)
    {
        var ct = request.HttpContext.RequestAborted;
        var parsed = await ReadJsonAsync<AdsSymbolsRequest>(request, AdsRequestCode, ct);
        if (parsed.Error is not null) return parsed.Error;
        var body = parsed.Value!;
        return await ReadSymbolsAsync(adsTargets, factory, new(body.AmsNetId, body.AdsPort, body.TimeoutMs), body, ct);
    }

    private static async Task<IResult> SnapshotAsync(HttpRequest request, AdsTargets adsTargets,
        IAdsReadOnlyClientFactory factory)
    {
        request.HttpContext.Response.Headers.CacheControl = "no-store";
        if (!request.HasJsonContentType())
            return Error(400, AdsRequestCode, "请提交 JSON 格式的 ADS 目标。");
        var ct = request.HttpContext.RequestAborted;
        var parsed = await ReadJsonAsync<AdsTestRequest>(request, AdsRequestCode, ct);
        if (parsed.Error is not null) return parsed.Error;
        return await ReadSymbolsAsync(adsTargets, factory, parsed.Value!, null, ct);
    }

    private static async Task<IResult> ReadSymbolsAsync(AdsTargets adsTargets, IAdsReadOnlyClientFactory factory,
        AdsTestRequest target, AdsSymbolsRequest? query, CancellationToken ct)
    {
        if (AdsTargets.ParseEndpoint(target.AmsNetId, target.AdsPort) is not { } endpoint)
            return Error(400, "INVALID_ADS_TARGET", "请提供有效的 ADS AMS NetID（local 或 6 段格式）与端口（1–65535）。");

        var timeoutMs = target.TimeoutMs ?? DefaultTimeoutMs;
        if (timeoutMs is < MinTimeoutMs or > MaxTimeoutMs)
            return Error(400, "INVALID_ADS_QUERY", "ADS 请求超时时间须在 200 到 30000 毫秒之间。");

        if (!TryResolvePositiveInt(query?.MaxNodes ?? default, AdsSymbolTreeBuilder.DefaultMaxNodes, out var maxNodes) ||
            !TryResolvePositiveInt(query?.MaxArrayExpand ?? default, AdsSymbolTreeBuilder.DefaultMaxArrayExpand, out var maxArrayExpand))
            return Error(400, "INVALID_ADS_QUERY", "maxNodes 与 maxArrayExpand 必须为正整数。");

        if (!adsTargets.Allows(endpoint))
            return Error(403, "ADS_TARGET_NOT_ALLOWED", NotAllowedMessage(adsTargets, endpoint));

        using var timeoutCts = new CancellationTokenSource(TimeSpan.FromMilliseconds(timeoutMs));
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeoutCts.Token);
        var requestToken = linked.Token;
        try
        {
            await using var client = factory.Create();
            await client.ConnectAsync(endpoint, TimeSpan.FromMilliseconds(timeoutMs), requestToken);
            var state = await client.ReadStateAsync(requestToken);
            var symbols = await client.LoadSymbolsAsync(requestToken);
            if (query is null)
            {
                // Load the tree only once. A download during loading invalidates its version.
                var after = await client.ReadStateAsync(requestToken);
                if (state.SymbolVersion != after.SymbolVersion || state.State != after.State)
                    return Error(502, "HMI_ADS_SYMBOLS_CHANGED", "读取期间 PLC 状态或符号版本发生变化，请重新核对。");
                var verified = state.IsRunning && state.SymbolVersion.HasValue;
                return Results.Ok(AdsSymbolTreeBuilder.BuildSnapshot(symbols, "ads-online", requestToken,
                    null, state.SymbolVersion, verified,
                    verified ? [] : ["未能核实运行中的 PLC 符号版本，无法确认已有变量是否缺失。"]));
            }
            var tree = AdsSymbolTreeBuilder.Build(symbols, new AdsSymbolQuery(
                ParentPath: query.ParentPath,
                Search: query.Search,
                ExcludeSystemVars: query.ExcludeSystemVars ?? true,
                MaxNodes: maxNodes,
                ExpandArrays: query.ExpandArrays ?? false,
                MaxArrayExpand: maxArrayExpand));

            return Results.Ok(new AdsSymbolsResponse(
                AmsNetId: endpoint.AmsNetId,
                AdsPort: endpoint.AdsPort,
                AdsState: state.State.ToString(),
                SymbolVersion: state.SymbolVersion,
                Nodes: tree.Nodes,
                TotalCount: tree.TotalCount,
                VisibleCount: tree.VisibleCount,
                SystemHiddenCount: tree.SystemHiddenCount,
                BindableCount: tree.BindableCount,
                Truncated: tree.Truncated,
                ParentPath: tree.ParentPath));
        }
        catch (InvalidDataException error)
        {
            ct.ThrowIfCancellationRequested();
            return Error(502, "HMI_ADS_SYMBOLS_FAILED", error.Message);
        }
        catch (Exception error) when (IsTransportFailure(error, ct))
        {
            var diagnostic = DiagnosticFrom(error);
            return Error(502, diagnostic.Code, diagnostic.Message);
        }
    }

    private static async Task<IResult> PreviewAsync(HttpRequest request, ProjectSession session)
    {
        var ct = request.HttpContext.RequestAborted;
        var parsed = await ReadJsonAsync<AdsPreviewRequest>(request, PreviewRequestCode, ct);
        if (parsed.Error is not null) return parsed.Error;
        var body = parsed.Value!;

        if (string.IsNullOrEmpty(body.DeviceId))
            return Error(400, "INVALID_ADS_PREVIEW", "请指定目标 ADS 设备编号。");
        if (body.SelectedSymbols is null)
            return Error(400, "INVALID_ADS_PREVIEW", "请选择需要预览的 ADS 变量。");

        var current = (await session.CaptureAsync()).Project;
        ProjectFile<TagCatalog> catalog;
        ProjectSnapshot project;
        if (body.Catalog.ValueKind == JsonValueKind.Object)
        {
            try
            {
                var bytes = Encoding.UTF8.GetBytes(body.Catalog.GetRawText());
                catalog = ProjectLoader.Parse<TagCatalog>(bytes, current.Tags.File);
            }
            catch (ProjectFileException error)
            {
                return Results.Json(new
                {
                    code = "INVALID_TAG_VALIDATION",
                    message = "ADS 导表预览的基准点表格式无效。",
                    diagnostics = error.Diagnostics
                }, statusCode: 400);
            }
            project = current with { Tags = catalog };
        }
        else if (body.Catalog.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
        {
            catalog = current.Tags;
            project = current;
        }
        else
        {
            return Error(400, "INVALID_TAG_VALIDATION", "catalog 必须是完整的点表 JSON 对象。");
        }

        var device = catalog.Data.Devices.FirstOrDefault(item => item.Id == body.DeviceId);
        if (device is null)
            return Error(400, "INVALID_ADS_PREVIEW", $"找不到设备「{body.DeviceId}」。");
        if (!string.Equals(device.Protocol, "beckhoff-ads", StringComparison.Ordinal))
            return Error(400, "INVALID_ADS_PREVIEW",
                $"设备「{body.DeviceId}」的协议不是 beckhoff-ads，无法进行 ADS 导表预览。");

        var existingBySymbol = new Dictionary<string, TagDefinition>(StringComparer.OrdinalIgnoreCase);
        foreach (var tag in catalog.Data.Tags)
        {
            if (!string.Equals(tag.DeviceId, device.Id, StringComparison.Ordinal)) continue;
            var symbolPath = tag.Address?.Ads?.SymbolPath;
            if (symbolPath is null) continue;
            var normalized = ProjectValidator.TrimBlankText(symbolPath);
            if (normalized.Length == 0) continue;
            existingBySymbol.TryAdd(normalized, tag);
        }
        var usedIds = new HashSet<string>(catalog.Data.Tags.Select(tag => tag.Id), StringComparer.Ordinal);

        var selected = new List<AdsPreviewSelectedSymbol>();
        var seenSymbols = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in body.SelectedSymbols)
        {
            if (item is null)
                return Error(400, "INVALID_ADS_PREVIEW", "selectedSymbols 中不能包含空项。");
            var symbolPath = ProjectValidator.TrimBlankText(item.SymbolPath ?? "");
            if (symbolPath.Length == 0)
                return Error(400, "INVALID_ADS_PREVIEW", "selectedSymbols 中的 symbolPath 不能为空。");
            if (!seenSymbols.Add(symbolPath)) continue;
            selected.Add(item with { SymbolPath = symbolPath });
        }

        var group = ResolveGroup(body.DefaultGroup);
        var items = new List<AdsPreviewItem>(selected.Count);
        var candidateTags = new List<TagDefinition>();
        foreach (var source in selected)
        {
            var symbolPath = source.SymbolPath!;
            var mapping = AdsTypeMapper.Map(source.RawType);
            var rawType = mapping.NormalizedRawType;
            var stringLengthReason = mapping.Supported ? ValidateStringLength(mapping, source.StringLength) : null;
            if (!mapping.Supported || stringLengthReason is not null)
            {
                items.Add(new AdsPreviewItem(
                    SymbolPath: symbolPath,
                    RawType: rawType,
                    Status: "unsupported",
                    HmiType: mapping.HmiType,
                    Reason: stringLengthReason ?? mapping.RejectReason,
                    PreservedFields: []));
                continue;
            }

            if (existingBySymbol.TryGetValue(symbolPath, out var existingTag))
            {
                var screenRefsCount = TagRefFinder.Find(project, existingTag.Id).NodeRefs.Count;
                if (!string.Equals(existingTag.DataType, mapping.HmiType, StringComparison.Ordinal))
                {
                    items.Add(new AdsPreviewItem(
                        SymbolPath: symbolPath,
                        RawType: rawType,
                        Status: "type_conflict",
                        HmiType: mapping.HmiType,
                        Reason: $"已有测点「{existingTag.Id}」类型为 {existingTag.DataType}，与 ADS 原始类型「{rawType}」映射的 {mapping.HmiType} 不一致；已保留原测点且不会静默强转。",
                        ExistingDataType: existingTag.DataType,
                        IncomingHmiType: mapping.HmiType,
                        TagId: existingTag.Id,
                        Tag: existingTag,
                        PreservedFields: [],
                        ScreenRefsCount: screenRefsCount));
                    continue;
                }

                var existingAddress = existingTag.Address!;
                var existingAds = existingAddress.Ads!;
                var normalizedAds = new AdsAddress(
                    SymbolPath: symbolPath,
                    RawType: mapping.NormalizedRawType,
                    StringLength: ResolveStringLength(mapping, source.StringLength, existingAds.StringLength),
                    SourceIndexGroup: source.SourceIndexGroup ?? existingAds.SourceIndexGroup,
                    SourceIndexOffset: source.SourceIndexOffset ?? existingAds.SourceIndexOffset);
                var updated = existingTag with { Address = existingAddress with { Ads = normalizedAds } };
                candidateTags.Add(updated);
                items.Add(new AdsPreviewItem(
                    SymbolPath: symbolPath,
                    RawType: rawType,
                    Status: "existing_preserved",
                    HmiType: mapping.HmiType,
                    TagId: existingTag.Id,
                    Tag: updated,
                    PreservedFields: PreservedAdsFields,
                    ScreenRefsCount: screenRefsCount));
                continue;
            }

            var tagId = AllocateTagId(symbolPath, device.Id, usedIds);
            var name = ResolveName(source, symbolPath);
            var adsAddress = new AdsAddress(
                SymbolPath: symbolPath,
                RawType: mapping.NormalizedRawType,
                StringLength: ResolveStringLength(mapping, source.StringLength, existing: null),
                SourceIndexGroup: source.SourceIndexGroup,
                SourceIndexOffset: source.SourceIndexOffset);
            var tag = new TagDefinition(
                Id: tagId,
                Name: name,
                DataType: mapping.HmiType!,
                Access: "ro",
                DeviceId: device.Id,
                Group: group,
                Address: new TagAddress(Ads: adsAddress));
            candidateTags.Add(tag);
            items.Add(new AdsPreviewItem(
                SymbolPath: symbolPath,
                RawType: rawType,
                Status: "create",
                HmiType: mapping.HmiType,
                TagId: tagId,
                Tag: tag,
                PreservedFields: [],
                ScreenRefsCount: 0));
        }

        var summary = new AdsPreviewSummary(
            Total: items.Count,
            CreateCount: items.Count(item => item.Status == "create"),
            PreservedCount: items.Count(item => item.Status == "existing_preserved"),
            ConflictCount: items.Count(item => item.Status == "type_conflict"),
            UnsupportedCount: items.Count(item => item.Status == "unsupported"));
        return Results.Ok(new AdsPreviewResponse(device.Id, summary, items, candidateTags));
    }

    private static bool TryResolvePositiveInt(JsonElement value, int defaultValue, out int result)
    {
        result = defaultValue;
        if (value.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null) return true;
        if (value.ValueKind != JsonValueKind.Number || !HmiJson.TryGetInteger(value, out var integer) || integer <= 0)
            return false;
        result = integer > int.MaxValue ? int.MaxValue : (int)integer;
        return true;
    }

    private static string? ValidateStringLength(AdsTypeMapping mapping, int? stringLength)
    {
        if (stringLength is not { } length) return null;
        if (length is < 1 or > AdsTypeMapper.MaxStringLength)
            return $"stringLength 须在 1 到 {AdsTypeMapper.MaxStringLength} 之间。";
        if (!mapping.IsString && !mapping.NormalizedRawType.StartsWith("STRING(", StringComparison.Ordinal))
            return $"stringLength 仅限 STRING 类型使用，当前 ADS 原始类型为「{mapping.NormalizedRawType}」。";
        if (mapping.ExplicitStringLength is { } explicitLength && explicitLength != length)
            return $"stringLength（{length}）与 ADS 原始类型「{mapping.NormalizedRawType}」的长度（{explicitLength}）不一致。";
        return null;
    }

    private static int? ResolveStringLength(AdsTypeMapping mapping, int? requested, int? existing)
    {
        if (!mapping.IsString) return null;
        if (requested is { } length) return length;
        if (mapping.ExplicitStringLength is { } explicitLength) return explicitLength;
        return existing;
    }

    private static string ResolveName(AdsPreviewSelectedSymbol source, string symbolPath)
    {
        var name = ProjectValidator.TrimBlankText(source.Name ?? "");
        if (name.Length > 0) return name;
        var comment = ProjectValidator.TrimBlankText(source.Comment ?? "");
        if (comment.Length > 0) return comment;
        var dot = symbolPath.LastIndexOf('.');
        return dot >= 0 && dot < symbolPath.Length - 1 ? symbolPath[(dot + 1)..] : symbolPath;
    }

    private static string? ResolveGroup(string? defaultGroup)
    {
        if (defaultGroup is null || ProjectValidator.IsBlankTagId(defaultGroup)) return null;
        return ProjectValidator.TrimBlankText(defaultGroup);
    }

    private static string AllocateTagId(string symbolPath, string deviceId, HashSet<string> usedIds)
    {
        if (usedIds.Add(symbolPath)) return symbolPath;
        var baseId = $"{deviceId}.{symbolPath}";
        if (usedIds.Add(baseId)) return baseId;
        for (var suffix = 2; ; suffix++)
        {
            var candidate = $"{baseId}_{suffix}";
            if (usedIds.Add(candidate)) return candidate;
        }
    }

    private static bool IsTransportFailure(Exception error, CancellationToken ct) =>
        error is AdsClientException or TimeoutException or SocketException or IOException ||
        error is OperationCanceledException && !ct.IsCancellationRequested;

    private static AdsEndpointDiagnostic DiagnosticFrom(Exception error)
    {
        if (error is AdsClientException adsError)
            return new(string.IsNullOrWhiteSpace(adsError.Code) ? "HMI_ADS_FAILED" : adsError.Code,
                string.IsNullOrWhiteSpace(adsError.Message) ? "ADS 请求失败。" : adsError.Message);
        if (error is TimeoutException or OperationCanceledException)
            return new("HMI_ADS_TIMEOUT", string.IsNullOrWhiteSpace(error.Message) ? "ADS 请求超时。" : error.Message);
        return new("HMI_ADS_CONNECT_FAILED", string.IsNullOrWhiteSpace(error.Message) ? "ADS 通信失败。" : error.Message);
    }

    private static string NotAllowedMessage(AdsTargets targets, AdsEndpoint endpoint) =>
        targets.HasAllowedTargets
            ? $"ADS 目标「{endpoint}」未列入允许读取的白名单（{AdsTargets.EnvironmentVariableName}）。"
            : $"尚未授权任何 ADS 目标（请配置环境变量 {AdsTargets.EnvironmentVariableName}）。";

    private static async Task<BodyReadResult<T>> ReadJsonAsync<T>(HttpRequest request, string invalidCode,
        CancellationToken ct)
    {
        if (request.ContentLength > MaxRequestBytes)
            return new(default, Error(413, "TAG_IMPORT_LIMIT", "请求体不能超过 10 MiB。"));
        try
        {
            using var body = new MemoryStream();
            await CopyBoundedAsync(request.Body, body, ct);
            var value = JsonSerializer.Deserialize<T>(body.GetBuffer().AsSpan(0, (int)body.Length), HmiJson.Options);
            return value is null
                ? new(default, Error(400, invalidCode, "请求体不能为空。"))
                : new(value, null);
        }
        catch (RequestTooLargeException)
        {
            return new(default, Error(413, "TAG_IMPORT_LIMIT", "请求体不能超过 10 MiB。"));
        }
        catch (JsonException)
        {
            return new(default, Error(400, invalidCode, "请求体中的 JSON 无效或包含不支持的字段。"));
        }
        catch (BadHttpRequestException error) when (error.StatusCode == 413)
        {
            return new(default, Error(413, "TAG_IMPORT_LIMIT", "请求体不能超过 10 MiB。"));
        }
        catch (IOException)
        {
            ct.ThrowIfCancellationRequested();
            return new(default, Error(400, invalidCode, "请求体无法读取。"));
        }
    }

    private static async Task CopyBoundedAsync(Stream source, MemoryStream target, CancellationToken ct)
    {
        var buffer = new byte[16 * 1024];
        int count;
        while ((count = await source.ReadAsync(buffer, ct)) > 0)
        {
            if (target.Length + count > MaxRequestBytes)
                throw new RequestTooLargeException();
            target.Write(buffer, 0, count);
        }
    }

    private static IResult Error(int status, string code, string message) =>
        Results.Json(new { code, message }, statusCode: status);

    private sealed class RequestTooLargeException : Exception
    {
    }

    private readonly record struct BodyReadResult<T>(T? Value, IResult? Error);
}

internal sealed record AdsTestRequest(string? AmsNetId = null, int? AdsPort = null, int? TimeoutMs = null);

internal sealed record AdsSymbolsRequest(
    string? AmsNetId = null,
    int? AdsPort = null,
    int? TimeoutMs = null,
    string? ParentPath = null,
    string? Search = null,
    bool? ExcludeSystemVars = null,
    JsonElement MaxNodes = default,
    bool? ExpandArrays = null,
    JsonElement MaxArrayExpand = default);

internal sealed record AdsPreviewRequest(
    string? DeviceId = null,
    IReadOnlyList<AdsPreviewSelectedSymbol?>? SelectedSymbols = null,
    string? DefaultGroup = null,
    JsonElement Catalog = default);

internal sealed record AdsPreviewSelectedSymbol(
    string? SymbolPath = null,
    string? Name = null,
    string? RawType = null,
    string? Comment = null,
    int? StringLength = null,
    uint? SourceIndexGroup = null,
    uint? SourceIndexOffset = null);

internal sealed record AdsEndpointDiagnostic(string Code, string Message);

internal sealed record AdsTestResponse(
    bool Reachable,
    string AmsNetId,
    int AdsPort,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? AdsState,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] short? RawAdsState,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] ushort? DeviceState,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] uint? SymbolVersion,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? SymbolCountEstimate,
    long LatencyMs,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] AdsEndpointDiagnostic? Diagnostic);

internal sealed record AdsSymbolsResponse(
    string AmsNetId,
    int AdsPort,
    string AdsState,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] uint? SymbolVersion,
    IReadOnlyList<AdsSymbolNode> Nodes,
    int TotalCount,
    int VisibleCount,
    int SystemHiddenCount,
    int BindableCount,
    bool Truncated,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ParentPath);

internal sealed record AdsPreviewSummary(
    int Total,
    int CreateCount,
    int PreservedCount,
    int ConflictCount,
    int UnsupportedCount);

internal sealed record AdsPreviewItem(
    string SymbolPath,
    string RawType,
    string Status,
    string? HmiType = null,
    string? Reason = null,
    string? ExistingDataType = null,
    string? IncomingHmiType = null,
    string? TagId = null,
    TagDefinition? Tag = null,
    IReadOnlyList<string>? PreservedFields = null,
    int ScreenRefsCount = 0);

internal sealed record AdsPreviewResponse(
    string DeviceId,
    AdsPreviewSummary Summary,
    IReadOnlyList<AdsPreviewItem> Items,
    IReadOnlyList<TagDefinition> CandidateTags);
