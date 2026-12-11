using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;
using Hmi.Core;

namespace Hmi.Server;

internal static class RealtimeSocket
{
    private sealed record Subscription(string ScreenId);

    public static async Task RunAsync(HttpContext context, ProjectSession session, AuthService auth, CancellationToken stopping)
    {
        if (!context.WebSockets.IsWebSocketRequest)
        {
            context.Response.StatusCode = 400;
            return;
        }

        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
        using var revoked = new CancellationTokenSource();
        using var processing = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token, revoked.Token);
        var token = processing.Token;
        var authenticated = context.Principal() is not null;
        await using var watch = authenticated ? await auth.WatchSessionAsync(context, revoked, token) : null;
        if (authenticated && (watch is null || revoked.IsCancellationRequested))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }
        using var socket = await context.WebSockets.AcceptWebSocketAsync();
        var queue = Channel.CreateBounded<RealtimeNotice>(new BoundedChannelOptions(128)
        {
            FullMode = BoundedChannelFullMode.Wait, SingleReader = true
        });
        var solver = new TopologySolver();
        string? screenId = null;
        byte[]? lastTopology = null;
        Task receive = Task.CompletedTask;
        Task ticks = Task.CompletedTask;
        try
        {
            var (snapshot, alarms) = await session.SubscribeAsync(Enqueue, token);
            var lastValues = snapshot.Values!;
            var lastProject = snapshot.Project;
            receive = ReceiveAsync();
            ticks = TickAsync();
            await SendAsync("tag_snapshot", new { values = lastValues });
            await SendAsync("alarm_snapshot", new { alarms });
            await foreach (var notice in queue.Reader.ReadAllAsync(token))
            {
                switch (notice.Type)
                {
                    case "subscribe_screen":
                        screenId = ((Subscription)notice.Payload).ScreenId;
                        lastTopology = null;
                        await SendTopologyAsync(await session.CaptureAsync(includeValues: true));
                        break;
                    case "tick":
                        snapshot = await session.CaptureAsync(includeValues: true);
                        var values = snapshot.Values!;
                        var removed = lastValues.Count > 0 && lastValues.Keys.Any(id => !values.ContainsKey(id));
                        var changes = values.Values.Where(value => !lastValues.TryGetValue(value.Id, out var old) ||
                            !ReferenceEquals(old, value)).ToArray();
                        if (removed)
                            await SendAsync("tag_snapshot", new { values });
                        else if (changes.Length > 0)
                            await SendAsync("tag_delta", new { changes });
                        if (removed || changes.Length > 0 || !ReferenceEquals(lastProject, snapshot.Project))
                            await SendTopologyAsync(snapshot);
                        lastValues = values;
                        lastProject = snapshot.Project;
                        break;
                    default:
                        await SendAsync(notice.Type, notice.Payload);
                        if (notice.Type == "project_reloaded")
                            await SendTopologyAsync(await session.CaptureAsync(includeValues: true));
                        break;
                }
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (WebSocketException) { }
        finally
        {
            session.Notice -= Enqueue;
            if (socket.State == WebSocketState.CloseReceived ||
                (revoked.IsCancellationRequested && socket.State == WebSocketState.Open))
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                try
                {
                    await socket.CloseOutputAsync(revoked.IsCancellationRequested ? WebSocketCloseStatus.PolicyViolation :
                        WebSocketCloseStatus.NormalClosure, "", timeout.Token);
                    if (revoked.IsCancellationRequested) await receive.WaitAsync(timeout.Token);
                }
                catch (Exception error) when (error is OperationCanceledException or WebSocketException) { }
            }
            await lifetime.CancelAsync();
            await Task.WhenAll(receive, ticks);
        }

        void Enqueue(RealtimeNotice notice)
        {
            if (queue.Writer.TryWrite(notice)) return;
            try { lifetime.Cancel(); }
            catch (ObjectDisposedException) { }
        }

        async Task TickAsync()
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(100));
            try
            {
                while (await timer.WaitForNextTickAsync(token))
                    queue.Writer.TryWrite(new("tick", ""));
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        }

        async Task ReceiveAsync()
        {
            var buffer = new byte[16 * 1024];
            try
            {
                while (!lifetime.IsCancellationRequested)
                {
                    var length = 0;
                    ValueWebSocketReceiveResult message;
                    do
                    {
                        message = await socket.ReceiveAsync(buffer.AsMemory(length), lifetime.Token);
                        if (message.MessageType == WebSocketMessageType.Close) return;
                        length += message.Count;
                        if (length == buffer.Length && !message.EndOfMessage) return;
                    } while (!message.EndOfMessage);
                    if (message.MessageType != WebSocketMessageType.Text) continue;
                    try
                    {
                        using var json = JsonDocument.Parse(buffer.AsMemory(0, length));
                        var root = json.RootElement;
                        if (root.ValueKind == JsonValueKind.Object &&
                            root.TryGetProperty("type", out var type) && type.ValueKind == JsonValueKind.String &&
                            type.GetString() == "subscribe_screen" && root.TryGetProperty("screenId", out var id) &&
                            id.ValueKind == JsonValueKind.String)
                            Enqueue(new("subscribe_screen", new Subscription(id.GetString()!)));
                    }
                    catch (JsonException) { }
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            catch (WebSocketException) { }
            finally { queue.Writer.TryComplete(); }
        }

        async Task SendTopologyAsync(SessionSnapshot current)
        {
            if (screenId is null || !current.Project.Screens.TryGetValue(screenId, out var screen))
            {
                lastTopology = null;
                return;
            }
            var state = solver.Solve(screen.Data, current.Project.Widgets.Data, current.Values!);
            var bytes = JsonSerializer.SerializeToUtf8Bytes(state, HmiJson.Options);
            if (lastTopology is not null && bytes.AsSpan().SequenceEqual(lastTopology)) return;
            lastTopology = bytes;
            await SendAsync("topology_state", state);
        }

        async Task SendAsync(string type, object payload)
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(new
            {
                type, tsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), payload
            }, HmiJson.Options);
            if (watch is not null) await watch.EnsureActiveAsync(token);
            token.ThrowIfCancellationRequested();
            await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, token);
        }
    }
}
