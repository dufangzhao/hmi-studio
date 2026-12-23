using Hmi.Runtime.S7;

namespace Hmi.Server;

internal sealed class S7HostedService(ProjectSession session, ILogger<S7HostedService> logger) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        session.S7Polling.RunAsync(PollAsync, stoppingToken);

    private async Task PollAsync(S7PollingDevice device, CancellationToken ct)
    {
        try
        {
            await new S7Poller(TimeProvider.System).RunAsync(device,
                (update, token) => session.ApplyS7Async(device, update, token), ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception error)
        {
            logger.LogError(error, "S7 polling stopped for device {DeviceId}.", device.Id);
            if (!ct.IsCancellationRequested)
            {
                try
                {
                    await session.ApplyS7Async(device, new S7PollEvent.Disconnected(
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "HMI_S7_POLL_FAILED", "设备读取已停止。")
                        { ConnectionGeneration = long.MaxValue }, ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            }
        }
    }
}
