using System.Threading.Channels;

namespace Hmi.Server;

internal sealed class ProjectWatcher(ProjectSession session, ILogger<ProjectWatcher> logger) : BackgroundService
{
    private readonly Channel<bool> _changed = Channel.CreateBounded<bool>(new BoundedChannelOptions(1)
    {
        FullMode = BoundedChannelFullMode.DropOldest,
        SingleReader = true
    });

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var project = Watch(session.Directory, "*.json", includeSubdirectories: true);
        var manifestDirectory = Path.GetDirectoryName(session.ManifestsPath)!;
        using var manifests = System.IO.Directory.Exists(manifestDirectory) &&
            !Hmi.Core.ProjectPaths.Comparer.Equals(session.Directory, manifestDirectory)
            ? Watch(manifestDirectory, Path.GetFileName(session.ManifestsPath), includeSubdirectories: false)
            : null;

        while (await _changed.Reader.WaitToReadAsync(stoppingToken))
        {
            do
            {
                _changed.Reader.TryRead(out _);
                await Task.Delay(150, stoppingToken);
            } while (_changed.Reader.TryPeek(out _));

            try { await session.ReloadAsync(); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Project reload failed.");
            }
        }
    }

    private FileSystemWatcher Watch(string path, string filter, bool includeSubdirectories)
    {
        var watcher = new FileSystemWatcher(path, filter)
        {
            IncludeSubdirectories = includeSubdirectories,
            NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size
        };
        watcher.Changed += Changed;
        watcher.Created += Changed;
        watcher.Deleted += Changed;
        watcher.Renamed += Changed;
        watcher.Error += (_, _) => _changed.Writer.TryWrite(true);
        watcher.EnableRaisingEvents = true;
        return watcher;
    }

    private void Changed(object sender, FileSystemEventArgs args) => _changed.Writer.TryWrite(true);
}
