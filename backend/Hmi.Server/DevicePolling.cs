using System.Threading.Channels;

namespace Hmi.Server;

// Only an unchanged, still authorized device retains its object identity across plans.
internal sealed class DevicePolling<TPlan, TDevice>(
    Func<TPlan, IReadOnlyList<TDevice>> devices, Func<TDevice, string> id, Func<TPlan, TDevice, bool> owns)
    where TPlan : class where TDevice : class
{
    private sealed record Worker(TDevice Device, CancellationTokenSource Stop, Task Task);

    private readonly Lock _gate = new();
    private readonly Dictionary<string, Worker> _running = new(StringComparer.Ordinal);
    private readonly Channel<TPlan> _changes = Channel.CreateBounded<TPlan>(new BoundedChannelOptions(1)
    {
        FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true, SingleWriter = true
    });
    private TPlan? _current;

    public ChannelReader<TPlan> Changes => _changes.Reader;

    public void Publish(TPlan plan)
    {
        lock (_gate)
        {
            _current = plan;
            // Stop obsolete I/O immediately, even if a rapid pause/resume coalesces notifications.
            foreach (var worker in _running.Values)
                if (!owns(plan, worker.Device)) worker.Stop.Cancel();
            _changes.Writer.TryWrite(plan);
        }
    }

    public async Task RunAsync(Func<TDevice, CancellationToken, Task> poll, CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var plan in Changes.ReadAllAsync(stoppingToken))
            {
                Worker[] stopped;
                lock (_gate)
                {
                    stopped = _running.Values.Where(w => w.Stop.IsCancellationRequested || w.Task.IsCompleted).ToArray();
                    foreach (var worker in stopped) _running.Remove(id(worker.Device));
                }
                // Never wait for socket/handle cleanup while holding the session or worker lock.
                await DrainAsync(stopped);
                lock (_gate)
                {
                    if (!ReferenceEquals(plan, _current)) continue;
                    foreach (var device in devices(plan))
                    {
                        stoppingToken.ThrowIfCancellationRequested();
                        if (_running.ContainsKey(id(device))) continue;
                        var stop = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
                        // Client startup can run synchronously. Keep it outside the reconciliation lock.
                        var task = Task.Run(() => poll(device, stop.Token));
                        _running.Add(id(device), new(device, stop, task));
                    }
                }
            }
        }
        finally
        {
            Worker[] remaining;
            lock (_gate)
            {
                remaining = _running.Values.ToArray();
                _running.Clear();
            }
            foreach (var worker in remaining) worker.Stop.Cancel();
            await DrainAsync(remaining);
        }
    }

    private static async Task DrainAsync(Worker[] workers)
    {
        try { await Task.WhenAll(workers.Select(worker => worker.Task)); }
        finally { foreach (var worker in workers) worker.Stop.Dispose(); }
    }
}
