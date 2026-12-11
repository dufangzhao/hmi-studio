using System.Text.Json;
using System.Text.RegularExpressions;
using Hmi.Core;
using Hmi.Storage;

namespace Hmi.Runtime;

public sealed record WriteCommand(string? TagId = null, JsonElement Value = default, bool Confirmed = false,
    string? ScreenId = null, string? NodeId = null, string? InterlockTag = null,
    string? Reason = null, string? Actor = null);

public sealed record WriteResult(bool Ok, string Result, string RequestId, string? Code = null, string? Message = null,
    string? TagId = null, JsonElement? OldValue = null, JsonElement? NewValue = null, string? Quality = null,
    long? TsMs = null, string? InterlockTag = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    JsonElement InterlockValue = default, string? InterlockQuality = null);

public sealed class AuditWriteException(string requestId, Exception innerException)
    : Exception("The audit entry could not be recorded.", innerException)
{
    public string RequestId { get; } = requestId;
}

public sealed class CommandGateway(InMemoryTagStore store, SimulatorDriver driver, IAuditSink audit)
{
    private readonly SemaphoreSlim _gate = new(1, 1);

    public async Task<WriteResult> WriteAsync(ProjectSnapshot project, WriteCommand command, string? clientIp = null,
        string? invalidBody = null, AuthPrincipal? principal = null)
    {
        await _gate.WaitAsync();
        try
        {
            var requestId = Guid.NewGuid().ToString("N");
            var oldValue = command.TagId is { } tagId ? store.Get(tagId)?.Value ?? HmiJson.Null : HmiJson.Null;
            Action? rollback = null;
            var result = HmiRoles.Allows(principal?.Role, HmiRoles.Operator)
                ? Execute(project, command, requestId, oldValue, invalidBody, out rollback)
                : new WriteResult(false, "rejected_auth", requestId, principal is null ? "AUTH_REQUIRED" : "FORBIDDEN",
                    principal is null ? "Sign in to issue commands." : "This role cannot issue commands.");
            var entry = new AuditEntry(result.TsMs ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                principal?.Username ?? "anonymous", principal?.Role ?? "anonymous", clientIp ?? "",
                "command.write", command.TagId ?? "", requestId, result.Result, oldValue,
                command.Value.ValueKind == JsonValueKind.Undefined ? HmiJson.Null : command.Value,
                command.ScreenId, command.NodeId, command.Reason ?? result.Message, result.Code, result.InterlockTag,
                result.InterlockValue.ValueKind == JsonValueKind.Undefined ? HmiJson.Null : result.InterlockValue,
                result.InterlockQuality);
            try { await audit.AppendAsync(entry); }
            catch (Exception error)
            {
                rollback?.Invoke();
                throw new AuditWriteException(requestId, error);
            }
            return result;
        }
        finally { _gate.Release(); }
    }

    private WriteResult Execute(ProjectSnapshot project, WriteCommand command, string requestId, JsonElement oldValue,
        string? invalidBody, out Action? rollback)
    {
        rollback = null;
        if (invalidBody is not null) return Reject("INVALID_COMMAND", invalidBody);
        if ((!string.IsNullOrEmpty(command.ScreenId) || !string.IsNullOrEmpty(command.NodeId)) &&
            !HasCurrentNodeBinding(project, command))
            return new(false, "rejected_stale_binding", requestId, "STALE_NODE_BINDING",
                "The control binding has changed. Reload the screen and try again.");

        var matches = project.Tags.Data.Tags.Where(tag => tag.Id == command.TagId).Take(2).ToArray();
        if (matches.Length == 0) return Reject("UNKNOWN_TAG", "The target tag does not exist.");
        if (matches.Length > 1) return Reject("AMBIGUOUS_TAG", "The target tag is defined more than once.");
        var tag = matches[0];
        if (tag.Access == "ro") return Reject("READ_ONLY", "The target tag is read-only.");
        if (!command.Confirmed) return Reject("CONFIRMATION_REQUIRED", "Explicit confirmation is required.");
        if (!HmiJson.IsCompatible(tag.DataType, command.Value))
            return Reject("INVALID_VALUE", $"Expected a non-null {tag.DataType} value.");

        foreach (var id in Interlocks(project, command, tag.Id))
        {
            var definitions = project.Tags.Data.Tags.Where(candidate => candidate.Id == id).Take(2).ToArray();
            var definition = definitions.Length == 1 ? definitions[0] : null;
            var interlock = definition is { DataType: "bool", Access: not "wo" } ? store.Get(id) : null;
            if (interlock is null || !HmiJson.IsUsableQuality(interlock.Quality) ||
                interlock.Value.ValueKind != JsonValueKind.False)
                return new(false, "blocked_interlock", requestId, "BLOCKED_INTERLOCK",
                    $"Interlock '{id}' is active or unavailable.", InterlockTag: id,
                    InterlockValue: interlock?.Value ?? HmiJson.Null, InterlockQuality: interlock?.Quality ?? "bad");
        }
        if (project.Project.Data.DataSourceMode != "simulator")
            return new(false, "driver_error", requestId, "DRIVER_UNAVAILABLE", "No live driver is configured.");

        TagRuntimeValue value;
        try { value = driver.Write(project.Tags.Data, tag.Id, command.Value, out rollback); }
        catch (Exception error) when (error is IOException or InvalidOperationException)
        {
            return new(false, "driver_error", requestId, "DRIVER_ERROR", error.Message);
        }
        return new(true, "ok", requestId, TagId: tag.Id, OldValue: oldValue, NewValue: value.Value,
            Quality: value.Quality, TsMs: value.TsMs);

        WriteResult Reject(string code, string message) => new(false, "rejected_validation", requestId, code, message);
    }

    private static bool HasCurrentNodeBinding(ProjectSnapshot project, WriteCommand command)
    {
        if (string.IsNullOrEmpty(command.ScreenId) || string.IsNullOrEmpty(command.NodeId) ||
            !project.Screens.TryGetValue(command.ScreenId, out var screen))
            return false;

        var nodes = screen.Data.Nodes.Where(node => node.Id == command.NodeId).Take(2).ToArray();
        if (nodes.Length != 1) return false;
        var node = nodes[0];
        if (!string.IsNullOrEmpty(command.InterlockTag) &&
            (!node.TagBindings.TryGetValue("interlock", out var interlock) || command.InterlockTag != interlock))
            return false;

        var bindings = node.TagBindings.Where(binding => binding.Value == command.TagId);
        var widgets = project.Widgets.Data.Widgets;
        if (widgets.Count == 0)
            return bindings.Any(binding => binding.Key is not ("status" or "interlock"));

        var manifests = widgets.Where(widget => widget.Id == node.WidgetId).Take(2).ToArray();
        if (manifests.Length != 1) return false;
        var rules = new WidgetRules(manifests[0]);
        try { return bindings.Any(binding => rules.FindSlot(binding.Key)?.Direction == "write"); }
        catch (RegexMatchTimeoutException) { return false; }
    }

    private static IEnumerable<string> Interlocks(ProjectSnapshot project, WriteCommand command, string tagId)
    {
        var configured = project.Screens.Values.SelectMany(screen => screen.Data.Nodes)
            .Where(node => node.TagBindings.Any(binding => binding.Key != "interlock" && binding.Value == tagId))
            .Select(node => node.TagBindings.GetValueOrDefault("interlock"));
        return configured.Append(command.InterlockTag).OfType<string>().Distinct(StringComparer.Ordinal);
    }
}
