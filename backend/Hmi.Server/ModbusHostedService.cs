using Hmi.Runtime.Modbus;

namespace Hmi.Server;

internal sealed class ModbusHostedService(ProjectSession session, ILogger<ModbusHostedService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var changes = session.ModbusChanges;
        while (await changes.WaitToReadAsync(stoppingToken))
        {
            if (!changes.TryRead(out var plan)) continue;
            using var polling = await session.StartPollingAsync(plan, stoppingToken);
            if (polling is null) continue;
            var tasks = plan.Devices.Select(device => PollAsync(plan, device, polling.Token)).ToArray();
            try { await changes.WaitToReadAsync(stoppingToken); }
            finally
            {
                await polling.CancelAsync();
                // Close all old sockets before polling any device from the next configuration.
                try { await Task.WhenAll(tasks); }
                finally { await session.DetachPollingAsync(polling); }
            }
        }
    }

    private async Task PollAsync(ModbusPollingPlan plan, ModbusPollingDevice device, CancellationToken ct)
    {
        try
        {
            await new ModbusPoller(TimeProvider.System).RunAsync(device,
                (update, token) => session.ApplyModbusAsync(plan, device, update, token), ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception error)
        {
            logger.LogError(error, "Modbus polling stopped for device {DeviceId}.", device.Id);
            if (!ct.IsCancellationRequested)
            {
                try
                {
                    await session.ApplyModbusAsync(plan, device, new ModbusPollEvent.Disconnected(
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "HMI_MODBUS_POLL_FAILED", "设备读取已停止。"), ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            }
        }
    }
}
