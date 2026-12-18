using Hmi.Runtime.Modbus;

namespace Hmi.Server;

internal sealed class ModbusHostedService(ProjectSession session, ILogger<ModbusHostedService> logger) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        session.ModbusPolling.RunAsync(PollAsync, stoppingToken);

    private async Task PollAsync(ModbusPollingDevice device, CancellationToken ct)
    {
        try
        {
            await new ModbusPoller(TimeProvider.System).RunAsync(device,
                (update, token) => session.ApplyModbusAsync(device, update, token), ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception error)
        {
            logger.LogError(error, "Modbus polling stopped for device {DeviceId}.", device.Id);
            if (!ct.IsCancellationRequested)
            {
                try
                {
                    await session.ApplyModbusAsync(device, new ModbusPollEvent.Disconnected(
                        DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "HMI_MODBUS_POLL_FAILED", "设备读取已停止。")
                        { ConnectionGeneration = long.MaxValue }, ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            }
        }
    }
}
