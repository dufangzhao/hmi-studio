namespace Hmi.Server;

internal sealed class AlarmHostedService(ProjectSession session, ILogger<AlarmHostedService> logger) : BackgroundService
{
    public override async Task StartAsync(CancellationToken cancellationToken)
    {
        await session.EvaluateAlarmsAsync(cancellationToken);
        await base.StartAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try { await session.EvaluateAlarmsAsync(stoppingToken); }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(error, "Alarm evaluation failed. The next cycle will retry.");
            }
        }
    }
}

internal sealed class HistorianHostedService(ProjectSession session, ILogger<HistorianHostedService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        const long pruneInterval = 10 * 60 * 1000;
        var pruneAt = Environment.TickCount64;
        do
        {
            try
            {
                await session.SampleHistoryAsync(stoppingToken);
                if (Environment.TickCount64 >= pruneAt)
                {
                    await session.PruneHistoryAsync(stoppingToken);
                    pruneAt = Environment.TickCount64 + pruneInterval;
                }
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(error, "Historian cycle failed. The next cycle will retry.");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
