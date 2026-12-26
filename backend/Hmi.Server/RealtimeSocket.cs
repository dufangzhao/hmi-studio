using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;
using Hmi.Core;

namespace Hmi.Server;

internal static class RealtimeSocket
{
    private const int MaxAuxScreens = 8;
    private sealed record Subscription(string ScreenId, string[] AuxScreenIds);

    // TopologySolver caches a single compiled screen. Keep that cache and the
    // last sent state local to each subscribed screen on this connection.
    private sealed class ScreenSubscription(string id)
    {
        public string Id { get; } = id;
        public TopologySolver Solver { get; } = new();
        public byte[]? LastState { get; set; }
    }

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
        ScreenSubscription? main = null;
        var auxiliary = new Dictionary<string, ScreenSubscription>(StringComparer.Ordinal);
        var flatTopology = false;
        Task receive = Task.CompletedTask;
        Task ticks = Task.CompletedTask;
        try
        {
            var (snapshot, alarms) = await session.SubscribeAsync(Enqueue, token);
            var lastValues = snapshot.Values!;
            var lastProject = snapshot.Project;
            receive = ReceiveAsync();
            ticks = TickAsync();
            await SendValuesAsync(snapshot);
            await SendAsync("alarm_snapshot", new { alarms });
            await foreach (var notice in queue.Reader.ReadAllAsync(token))
            {
                switch (notice.Type)
                {
                    case "subscribe_screen":
                    case "subscribe":
                    case "subscribe_aux":
                    case "unsubscribe_aux":
                        var request = (Subscription)notice.Payload;
                        if (notice.Type == "unsubscribe_aux")
                        {
                            auxiliary.Remove(request.ScreenId);
                            break;
                        }
                        var current = await session.CaptureAsync(includeValues: true);
                        if (!current.Project.Screens.ContainsKey(request.ScreenId)) break;
                        if (notice.Type == "subscribe_aux")
                        {
                            if (main is null || !AddAux(request.ScreenId, current)) break;
                        }
                        else
                        {
                            // A full subscription replaces the set. Preserve the original
                            // subscribe_screen / topology_state envelope for existing clients.
                            flatTopology = notice.Type == "subscribe";
                            main = new(request.ScreenId);
                            auxiliary.Clear();
                            foreach (var id in request.AuxScreenIds) AddAux(id, current);
                        }
                        await SendTopologyAsync(current);
                        break;
                    case "tick":
                        snapshot = await session.CaptureAsync(includeValues: true);
                        var values = snapshot.Values!;
                        var removed = lastValues.Count > 0 && lastValues.Keys.Any(id => !values.ContainsKey(id));
                        var changes = values.Values.Where(value => !lastValues.TryGetValue(value.Id, out var old) ||
                            !ReferenceEquals(old, value)).ToArray();
                        if (removed || lastProject.Project.Data.DataSourceMode != snapshot.Project.Project.Data.DataSourceMode)
                            await SendValuesAsync(snapshot);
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
                        {
                            var updated = await session.CaptureAsync(includeValues: true);
                            if (lastProject.Project.Data.DataSourceMode != updated.Project.Project.Data.DataSourceMode)
                            {
                                lastValues = updated.Values!;
                                lastProject = updated.Project;
                                await SendValuesAsync(updated);
                            }
                            await SendTopologyAsync(updated);
                        }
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
                        if (root.ValueKind != JsonValueKind.Object ||
                            !root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String ||
                            type.GetString() is not ("subscribe_screen" or "subscribe" or "subscribe_aux" or "unsubscribe_aux") ||
                            !root.TryGetProperty("screenId", out var id) || id.ValueKind != JsonValueKind.String) continue;
                        var ids = root.TryGetProperty("auxScreenIds", out var aux) && aux.ValueKind == JsonValueKind.Array
                            ? aux.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.String)
                                .Select(item => item.GetString()!).ToArray() : [];
                        Enqueue(new(type.GetString()!, new Subscription(id.GetString()!, ids)));
                    }
                    catch (JsonException) { }
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { }
            catch (WebSocketException) { }
            finally { queue.Writer.TryComplete(); }
        }

        bool AddAux(string id, SessionSnapshot current) =>
            id != main?.Id && auxiliary.Count < MaxAuxScreens && current.Project.Screens.ContainsKey(id) &&
            auxiliary.TryAdd(id, new(id));

        async Task SendValuesAsync(SessionSnapshot current)
        {
            // An identical line color still needs to be sent again after switching sources.
            if (main is not null) main.LastState = null;
            foreach (var entry in auxiliary.Values) entry.LastState = null;
            await SendAsync("tag_snapshot", new { values = current.Values, dataSourceMode = current.Project.Project.Data.DataSourceMode });
        }

        async Task SendTopologyAsync(SessionSnapshot current)
        {
            if (main is not null)
            {
                if (current.Project.Screens.ContainsKey(main.Id)) await SendScreenAsync(main, current);
                else main = null;
            }
            foreach (var entry in auxiliary.Values.ToArray())
                if (current.Project.Screens.ContainsKey(entry.Id)) await SendScreenAsync(entry, current);
                else auxiliary.Remove(entry.Id);
        }

        async Task SendScreenAsync(ScreenSubscription entry, SessionSnapshot current)
        {
            var screen = current.Project.Screens[entry.Id];
            var state = entry.Solver.Solve(screen.Data, current.Project.Widgets.Data, current.Values!);
            var bytes = JsonSerializer.SerializeToUtf8Bytes(state, HmiJson.Options);
            if (entry.LastState is not null && bytes.AsSpan().SequenceEqual(entry.LastState)) return;
            entry.LastState = bytes;
            if (flatTopology)
                await SendFrameAsync(new { type = "topology", state.ScreenId, state.Nodes, state.Ports, state.Edges });
            else await SendAsync("topology_state", state);
        }

        Task SendAsync(string type, object payload) =>
            SendFrameAsync(new { type, tsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), payload });

        async Task SendFrameAsync(object frame)
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(frame, HmiJson.Options);
            if (watch is not null) await watch.EnsureActiveAsync(token);
            token.ThrowIfCancellationRequested();
            await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, token);
        }
    }
}
