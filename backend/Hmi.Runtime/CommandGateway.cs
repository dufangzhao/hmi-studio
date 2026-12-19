using System.Text.Json;
using System.Text.RegularExpressions;
using Hmi.Core;
using Hmi.Runtime.Ads.Control;
using Hmi.Runtime.Modbus;
using Hmi.Storage;

namespace Hmi.Runtime;

public sealed record WriteCommand(string? TagId = null, JsonElement Value = default, bool Confirmed = false,
    string? ScreenId = null, string? NodeId = null, string? InterlockTag = null,
    string? Reason = null, string? Actor = null, string? ClientCommandId = null, string? ExpectedTagsEtag = null,
    long? ExpectedScreenRevision = null, bool AcknowledgeUnknown = false);

public sealed record WriteResult(bool Ok, string Result, string RequestId, string? Code = null, string? Message = null,
    string? TagId = null, JsonElement? OldValue = null, JsonElement? NewValue = null, string? Quality = null,
    long? TsMs = null, string? InterlockTag = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    JsonElement InterlockValue = default, string? InterlockQuality = null);

public sealed class AuditWriteException(string requestId, Exception innerException, WriteResult? deviceResult = null)
    : Exception("The audit entry could not be recorded.", innerException)
{
    public string RequestId { get; } = requestId;
    public WriteResult? DeviceResult { get; } = deviceResult;
}

public sealed class CommandGateway(InMemoryTagStore store, SimulatorDriver driver, IAuditSink audit)
{
    private readonly SemaphoreSlim _simulatorGate = new(1, 1);
    private readonly Dictionary<string, DeviceGate> _deviceGates = new(StringComparer.Ordinal);
    private readonly LiveControl? _live;

    private sealed class DeviceGate(string endpoint)
    {
        internal readonly string Endpoint = endpoint;
        internal readonly SemaphoreSlim Semaphore = new(1, 1);
        internal int References;
    }

    internal int DeviceGateCount { get { lock (_deviceGates) return _deviceGates.Count; } }

    private DeviceGate Rent(string endpoint)
    {
        lock (_deviceGates)
        {
            if (!_deviceGates.TryGetValue(endpoint, out var gate))
                _deviceGates.Add(endpoint, gate = new(endpoint));
            gate.References++; // Includes every waiter, even before WaitAsync starts.
            return gate;
        }
    }

    private void Return(DeviceGate gate)
    {
        lock (_deviceGates)
        {
            if (--gate.References != 0) return;
            _deviceGates.Remove(gate.Endpoint);
            gate.Semaphore.Dispose();
        }
    }

    internal bool LiveControlEnabled => _live is not null;

    internal CommandGateway(InMemoryTagStore store, SimulatorDriver driver, IAuditSink audit, LiveControl? live)
        : this(store, driver, audit) => _live = live;

    public Task<WriteResult> WriteAsync(ProjectSnapshot project, WriteCommand command, string? clientIp = null,
        string? invalidBody = null, AuthPrincipal? principal = null) =>
        WriteSessionAsync(project, command, clientIp, invalidBody, principal, CancellationToken.None, null);

    internal async Task<WriteResult> WriteSessionAsync(ProjectSnapshot project, WriteCommand command, string? clientIp,
        string? invalidBody, AuthPrincipal? principal, CancellationToken requestAborted,
        Func<ValueTask<AuthPrincipal?>>? currentPrincipal)
    {
        var requestId = Guid.NewGuid().ToString("N");
        var submitted = System.Diagnostics.Stopwatch.GetTimestamp();
        var simulated = project.Project.Data.DataSourceMode == "simulator";
        SemaphoreSlim? held = null;
        DeviceGate? rented = null;
        Action? rollback = null;
        var oldValue = HmiJson.Null;
        var attempted = false;
        try
        {
            if (simulated)
            {
                await _simulatorGate.WaitAsync();
                held = _simulatorGate;
            }
            if (command.TagId is { } tagId) oldValue = store.Get(tagId)?.Value ?? HmiJson.Null;
            var result = await ExecuteAsync();
            await RecordAsync(result, "command.write", attempted ? result.NewValue ?? HmiJson.Null : command.Value);
            return result;
        }
        finally
        {
            held?.Release();
            if (rented is not null) Return(rented);
        }

        async Task<WriteResult> ExecuteAsync()
        {
            if (!HmiRoles.Allows(principal?.Role, HmiRoles.Operator))
                return new(false, "rejected_auth", requestId, principal is null ? "AUTH_REQUIRED" : "FORBIDDEN",
                    principal is null ? "Sign in to issue commands." : "This role cannot issue commands.");
            if (invalidBody is not null) return Reject("INVALID_COMMAND", invalidBody);
            if (!command.Confirmed) return Reject("CONFIRMATION_REQUIRED", "Explicit confirmation is required.");
            var physical = !simulated && _live is not null;
            if (physical && !MatchesSnapshot(project, command) ||
                (command.ScreenId is not null || command.NodeId is not null) && !HasCurrentNodeBinding(project, command))
                return new(false, "rejected_stale_binding", requestId, "STALE_NODE_BINDING",
                    "点表或画面版本已变更或缺失，请重新核对控制目标。");
            if (physical && (command.ClientCommandId is null || ProjectValidator.IsBlankTagId(command.ClientCommandId)))
                return Reject("CLIENT_COMMAND_ID_REQUIRED", "现场写入必须提供唯一的操作编号。");

            var matches = project.Tags.Data.Tags.Where(tag => tag.Id == command.TagId).Take(2).ToArray();
            if (matches.Length == 0) return Reject("UNKNOWN_TAG", "The target tag does not exist.");
            if (matches.Length > 1) return Reject("AMBIGUOUS_TAG", "The target tag is defined more than once.");
            var tag = matches[0];
            if (tag.Access is not ("rw" or "wo")) return Reject("READ_ONLY", "The target tag is read-only.");
            if (!HmiJson.IsCompatible(tag.DataType, command.Value))
                return Reject("INVALID_VALUE", $"Expected a non-null {tag.DataType} value.");
            if (physical)
            {
                // Claim before checking mutable device state. An already dispatched request
                // remains a duplicate even if its interlock has tripped since the first attempt.
                bool claimed;
                try { claimed = _live!.Session.TryClaimCommand(command.ClientCommandId!, requestId); }
                catch (Exception error) { throw new AuditWriteException(requestId, error); }
                if (!claimed)
                    return new(false, "rejected_duplicate", requestId, "DUPLICATE_COMMAND_ID",
                        "该操作编号已提交，禁止重复下发。");
            }
            var interlocks = ResolveInterlocks(project, command, tag, physical);
            WriteResult? CheckInterlocks(Func<TagDefinition, bool>? current) =>
                BlockedInterlock(interlocks, physical, requestId, current);
            if (!physical && tag.WriteLimits?.Allows(command.Value) == false)
                return Reject("WRITE_LIMIT_EXCEEDED", "请求值超出允许范围或不符合步长。");
            if (!physical && CheckInterlocks(null) is { } blocked) return blocked;
            if (simulated)
            {
                TagRuntimeValue value;
                try { value = driver.Write(project.Tags.Data, tag.Id, command.Value, out rollback); }
                catch (Exception error) when (error is IOException or InvalidOperationException)
                {
                    return new(false, "driver_error", requestId, "DRIVER_ERROR", error.Message);
                }
                return new(true, "ok", requestId, TagId: tag.Id, OldValue: oldValue, NewValue: value.Value,
                    Quality: value.Quality, TsMs: value.TsMs);
            }

            if (_live is null || project.Project.Data.DataSourceMode != "live")
                return new(false, "driver_error", requestId, "DRIVER_UNAVAILABLE", "No live driver is configured.");
            var devices = project.Tags.Data.Devices.Where(d => d.Id == tag.DeviceId).Take(2).ToArray();
            if (devices.Length != 1 || !devices[0].Enabled)
                return Unavailable("设备未启用或编号不唯一。");
            var device = devices[0];
            if (!ProjectValidator.HasLiveWritePolicy(device, tag))
                return Reject("WRITE_POLICY_REQUIRED",
                    "该测点未满足真机写入条件：需设为读写或只写，数值须设置有效上下限，Modbus 须指定合法写功能码。");
            if (CheckInterlocks(null) is { } interlocked) return interlocked;
            if (PhysicalTarget.Resolve(device, tag, _live.AdsTargets.LocalAmsNetId) is not { } target)
                return Unavailable("写入目标地址无效。");
            var byDevice = project.Tags.Data.Devices.ToLookup(d => d.Id, StringComparer.Ordinal);
            foreach (var other in project.Tags.Data.Tags)
            {
                if (other.Id == tag.Id) continue;
                foreach (var owner in byDevice[other.DeviceId])
                    if (PhysicalTarget.Resolve(owner, other, _live.AdsTargets.LocalAmsNetId) is { } alias &&
                        target.Overlaps(alias))
                        return Reject("PHYSICAL_ADDRESS_CONFLICT", $"与信号「{other.Id}」共用物理地址，禁止写入。");
            }
            if (tag.WriteLimits?.Allows(command.Value) == false)
                return Reject("WRITE_LIMIT_EXCEEDED", "请求值超出允许范围或不符合步长。");
            LiveWriteOperation? operation;
            try
            {
                operation = device.Protocol switch
                {
                    "beckhoff-ads" => AdsWriteDriver.Create(_live, device, tag, command.Value),
                    "modbus-tcp" => ModbusWriteDriver.Create(_live, project, device, tag, command.Value),
                    _ => null
                };
            }
            catch (Exception error) when (error is ArgumentException or OverflowException or InvalidOperationException)
            {
                return Reject("INVALID_VALUE", "写入值、设备类型或地址无效，无法安全换算。");
            }
            if (operation is null) return Unavailable("目标未经授权或设备地址配置无效。");
            if (tag.WriteLimits?.Allows(operation.Expected) == false)
                return Reject("WRITE_LIMIT_EXCEEDED", "换算后的实际设定值超出允许范围或不符合步长。");

            rented = Rent(target.Endpoint);
            try { await rented.Semaphore.WaitAsync(requestAborted); }
            catch (OperationCanceledException) { return Unavailable("请求已取消，未下发。"); }
            held = rented.Semaphore;
            oldValue = store.Get(tag.Id)?.Value ?? HmiJson.Null;
            return await DispatchAsync(operation, new(tag, target, requestId, submitted, command.AcknowledgeUnknown, command.ScreenId),
                CheckInterlocks);
        }

        async Task<WriteResult> DispatchAsync(LiveWriteOperation operation, LiveWrite write,
            Func<Func<TagDefinition, bool>, WriteResult?> checkInterlocks)
        {
            var tag = write.Tag;
            var session = _live!.Session;
            var acknowledged = false;
            string? cleanupError = null;
            WriteResult outcome;
            try
            {
                outcome = await SendAndVerifyAsync();
            }
            catch (AuditWriteException) { throw; }
            catch (DeviceWriteRejectedException error) when (!acknowledged)
            {
                outcome = new(false, "driver_error", requestId, "DRIVER_ERROR", error.Message);
            }
            catch (Exception error)
            {
                if (!attempted)
                    outcome = new(false, "driver_error", requestId, "DRIVER_ERROR",
                        $"设备写入前检查失败，未下发（{error.GetType().Name}）。");
                else
                {
                    var phase = acknowledged ? "写入已应答，但无法核实回读。" : "未收到有效写入应答。";
                    var cause = error switch
                    {
                        OperationCanceledException or TimeoutException => "等待超时。",
                        InvalidDataException or InvalidModbusReplyException => "响应数据无效。",
                        IOException or System.Net.Sockets.SocketException => "设备连接中断。",
                        Ads.AdsClientException ads => $"ADS 错误（{ads.AdsErrorCode}）。",
                        _ => ""
                    };
                    outcome = new(false, "state_unknown", requestId, "WRITE_STATE_UNKNOWN",
                        phase + cause + "指令可能已送达设备，结果未知，禁止自动重试，请现场及下一轮遥测复核。",
                        tag.Id, oldValue, Quality: "bad", TsMs: DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                }
            }
            finally
            {
                try { await operation.DisposeAsync(); }
                catch (Exception error) { cleanupError = error.GetType().Name; }
            }
            if (cleanupError is not null)
                outcome = outcome with { Message = $"{outcome.Message} 释放设备资源失败（{cleanupError}）。" };
            if (write.Started && !await session.CompleteAsync(write, outcome))
            {
                outcome = outcome with
                {
                    Ok = false,
                    Result = outcome.Ok ? "driver_error" : outcome.Result,
                    Code = outcome.Ok ? "STALE_READBACK" : outcome.Code,
                    Quality = "bad",
                    Message = $"{outcome.Message} 设备连接或点位配置已变化，未采用过期回读。请复核，禁止自动重试。"
                };
            }
            return write.Started && outcome.Quality is not null ? outcome with { TsMs = write.FinishedMs } : outcome;

            async Task<WriteResult> SendAndVerifyAsync()
            {
                if (await session.GuardAsync(project, write, false, checkInterlocks) is { } blocked) return blocked;
                operation.ExpectedSymbolVersion = write.Connection!.SymbolVersion;
                using var prepare = CancellationTokenSource.CreateLinkedTokenSource(requestAborted);
                prepare.CancelAfter(operation.Timeout);
                await operation.PrepareAsync(prepare.Token).WaitAsync(prepare.Token);
                prepare.Token.ThrowIfCancellationRequested();

                // Append intent before issuing anything irreversible. A crash can leave an
                // unmatched intent, which is never evidence that the command should be retried.
                var intent = command.AcknowledgeUnknown ? $"{operation.Target} 已确认上次指令结果未知。" : operation.Target;
                await RecordAsync(new(false, "dispatching", requestId, Message: intent),
                    "command.dispatch", command.Value);
                if (currentPrincipal is not null && await currentPrincipal() != principal)
                    return new(false, "rejected_auth", requestId, "FORBIDDEN", "登录已失效，未下发指令。");
                using var ready = CancellationTokenSource.CreateLinkedTokenSource(requestAborted);
                ready.CancelAfter(operation.Timeout);
                await operation.CheckStateAsync(ready.Token).WaitAsync(ready.Token);

                // The final decision is serialized with reloads and telemetry. The session
                // lock is released before even the synchronous part of the SDK call.
                if (await session.GuardAsync(project, write, true, checkInterlocks) is { } denied) return denied;
                ready.Token.ThrowIfCancellationRequested();
                // Once sent, finish readback and audit even if the browser disconnects.
                using var deadline = new CancellationTokenSource(operation.Timeout);
                attempted = true;
                await operation.WriteAsync(deadline.Token).WaitAsync(deadline.Token);
                acknowledged = true;
                using var readDeadline = new CancellationTokenSource(operation.Timeout);
                var (actual, match) = await operation.ReadbackAsync(readDeadline.Token).WaitAsync(readDeadline.Token);
                return new(match, match ? "ok" : "driver_error", requestId,
                    match ? null : "READBACK_MISMATCH", match ? null : "写入已应答，但设备回读与设定值不一致。",
                    tag.Id, oldValue, actual, "good", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            }
        }

        WriteResult Reject(string code, string message) => new(false, "rejected_validation", requestId, code, message);
        WriteResult Unavailable(string message) => new(false, "driver_error", requestId, "DRIVER_UNAVAILABLE", message);

        async Task RecordAsync(WriteResult result, string action, JsonElement newValue)
        {
            var reason = result.Message is { } message && command.Reason is { } reasonText
                ? $"{message} 操作说明：{reasonText}" : result.Message ?? command.Reason;
            var entry = new AuditEntry(result.TsMs ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                principal?.Username ?? "anonymous", principal?.Role ?? "anonymous", clientIp ?? "",
                action, command.TagId ?? "", requestId, result.Result, oldValue,
                newValue.ValueKind == JsonValueKind.Undefined ? HmiJson.Null : newValue,
                command.ScreenId, command.NodeId, reason, result.Code, result.InterlockTag,
                result.InterlockValue.ValueKind == JsonValueKind.Undefined ? HmiJson.Null : result.InterlockValue,
                result.InterlockQuality);
            try { await audit.AppendAsync(entry); }
            catch (Exception error)
            {
                rollback?.Invoke();
                throw new AuditWriteException(requestId, error, attempted ? result : null);
            }
        }
    }

    private static bool MatchesSnapshot(ProjectSnapshot project, WriteCommand command) =>
        (command.ExpectedTagsEtag == project.Tags.Etag || command.ExpectedTagsEtag == $"\"{project.Tags.Etag}\"") &&
        (command.ScreenId is null || project.Screens.TryGetValue(command.ScreenId, out var screen) &&
            command.ExpectedScreenRevision == screen.Data.Revision);

    private WriteResult? BlockedInterlock(IEnumerable<(string Id, TagDefinition? Source)> interlocks, bool physical,
        string requestId, Func<TagDefinition, bool>? current)
    {
        // The final call runs under the session lock, so no poll or reload can split these reads.
        foreach (var (id, source) in interlocks)
        {
            var interlock = source is not null ? store.Get(id) : null;
            if (interlock is null || !HmiJson.IsUsableQuality(interlock.Quality) ||
                physical && (interlock.Quality != "good" || current?.Invoke(source!) == false) ||
                interlock.Value.ValueKind != JsonValueKind.False)
                return new(false, "blocked_interlock", requestId, "BLOCKED_INTERLOCK",
                    $"Interlock '{id}' is active or unavailable.", InterlockTag: id,
                    InterlockValue: interlock?.Value ?? HmiJson.Null, InterlockQuality: interlock?.Quality ?? "bad");
        }
        return null;
    }

    private static bool HasCurrentNodeBinding(ProjectSnapshot project, WriteCommand command)
    {
        if (string.IsNullOrEmpty(command.ScreenId) || string.IsNullOrEmpty(command.NodeId) ||
            !project.Screens.TryGetValue(command.ScreenId, out var screen))
            return false;

        var nodes = screen.Data.Nodes.Where(node => node.Id == command.NodeId).Take(2).ToArray();
        if (nodes.Length != 1) return false;
        var node = nodes[0];
        if (command.InterlockTag is not null &&
            (!node.TagBindings.TryGetValue("interlock", out var interlock) || command.InterlockTag != interlock))
            return false;

        var bindings = node.TagBindings.Where(binding => binding.Value == command.TagId);
        var widgets = project.Widgets.Data.Widgets;
        if (widgets.Count == 0)
            return project.Project.Data.DataSourceMode == "simulator" &&
                bindings.Any(binding => binding.Key is not ("status" or "interlock"));

        var manifests = widgets.Where(widget => widget.Id == node.WidgetId).Take(2).ToArray();
        if (manifests.Length != 1) return false;
        var rules = new WidgetRules(manifests[0]);
        try { return bindings.Any(binding => rules.FindSlot(binding.Key)?.Direction == "write"); }
        catch (RegexMatchTimeoutException) { return false; }
    }

    private static (string Id, TagDefinition? Source)[] ResolveInterlocks(ProjectSnapshot project, WriteCommand command,
        TagDefinition tag, bool physical)
    {
        var configured = project.Screens.Values.SelectMany(screen => screen.Data.Nodes)
            .Where(node => node.TagBindings.Any(binding => binding.Key != "interlock" && binding.Value == tag.Id))
            .Select(node => node.TagBindings.GetValueOrDefault("interlock"));
        var ids = configured.Append(command.InterlockTag).OfType<string>().Concat(tag.Interlocks ?? [])
            .ToHashSet(StringComparer.Ordinal);
        if (ids.Count == 0) return [];
        var catalog = project.Tags.Data;
        var definitions = catalog.Tags.Where(item => ids.Contains(item.Id)).ToLookup(item => item.Id);
        // A simulated initial value in a mixed live project is not a PLC permissive,
        // including when the project labels its initialQuality as good.
        var devices = catalog.Devices.GroupBy(d => d.Id).Where(g => g.Count() == 1)
            .ToDictionary(g => g.Key, g => g.Single(), StringComparer.Ordinal);
        PhysicalTarget? Target(TagDefinition t) =>
            PhysicalTarget.Resolve(devices.GetValueOrDefault(t.DeviceId), t, project.LocalAmsNetId);
        var target = Target(tag);
        return ids.Select(id =>
        {
            var gates = definitions[id].Take(2).ToArray();
            if (ProjectValidator.IsBlankTagId(id) || id == tag.Id ||
                gates is not [{ DataType: "bool", Access: "rw" or "ro" } gate] ||
                physical && devices.GetValueOrDefault(gate.DeviceId) is not
                    { Enabled: true, Protocol: "beckhoff-ads" or "modbus-tcp" } ||
                target is { } address && Target(gate) is { } trip && address.Overlaps(trip))
                return (id, (TagDefinition?)null);
            return (id, gate);
        }).ToArray();
    }
}
