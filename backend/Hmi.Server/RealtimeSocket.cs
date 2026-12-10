using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;
using Hmi.Core;

namespace Hmi.Server;

internal static class RealtimeSocket
{
    private sealed record Subscription(string ScreenId);

    public static async Task RunAsync(HttpContext context, ProjectSession session, CancellationToken stopping)
    {
        if (!context.WebSockets.IsWebSocketRequest)
        {
            context.Response.StatusCode = 400;
            return;
        }

        using var socket = await context.WebSockets.AcceptWebSocketAsync();
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
        var token = lifetime.Token;
        var queue = Channel.CreateBounded<RealtimeNotice>(new BoundedChannelOptions(128)
        {
            FullMode = BoundedChannelFullMode.Wait, SingleReader = true
        });
        var solver = new TopologySolver();
        string? screenId = null;
        byte[]? lastTopology = null;
        session.Notice += Enqueue;
        var snapshot = await session.CaptureAsync(includeValues: true);
        var lastValues = snapshot.Values!;
        var lastProject = snapshot.Project;

        var receive = ReceiveAsync();
        var ticks = TickAsync();
        try
        {
            await SendAsync("tag_snapshot", new { values = lastValues });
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
            await lifetime.CancelAsync();
            await Task.WhenAll(receive, ticks);
            if (socket.State == WebSocketState.CloseReceived)
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                try { await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", timeout.Token); }
                catch (Exception error) when (error is OperationCanceledException or WebSocketException) { }
            }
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
                while (!token.IsCancellationRequested)
                {
                    var length = 0;
                    ValueWebSocketReceiveResult message;
                    do
                    {
                        message = await socket.ReceiveAsync(buffer.AsMemory(length), token);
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
            await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, token);
        }
    }
}
