using Hmi.Core;
using Hmi.Runtime.Ads;

namespace Hmi.Server;

internal sealed class AdsHostedService(ProjectSession session, IAdsReadOnlyClientFactory clientFactory,
    ILogger<AdsHostedService> logger) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        session.AdsPolling.RunAsync(PollAsync, stoppingToken);

    private async Task PollAsync(AdsPollingDevice device, CancellationToken ct)
    {
        try
        {
            await new AdsPoller(clientFactory, TimeProvider.System).RunAsync(device,
                (update, token) => new ValueTask(session.ApplyAdsAsync(device, update, token)), ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception error)
        {
            logger.LogError(error, "ADS polling stopped for device {DeviceId}.", device.Id);
            if (!ct.IsCancellationRequested)
            {
                try
                {
                    var at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    var invalid = device.TagIds
                        .Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", at))
                        .ToArray();
                    await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(
                        at, "HMI_ADS_POLL_FAILED", "设备读取已停止。", invalid)
                        { ConnectionGeneration = long.MaxValue }, ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            }
        }
    }
}
