using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Storage;

public sealed class JsonlAuditSink(string? path = null) : IAuditSink
{
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> FileLocks = new(ProjectPaths.Comparer);
    public string Path { get; } = System.IO.Path.GetFullPath(path ?? ".hmi-runtime/audit.jsonl");

    public async ValueTask AppendAsync(AuditEntry entry, CancellationToken cancellationToken = default)
    {
        var line = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(entry, HmiJson.Options) + "\n");
        var gate = FileLocks.GetOrAdd(Path, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path)!);
            await using var stream = new FileStream(Path, FileMode.Append, FileAccess.Write, FileShare.Read,
                bufferSize: 4096, FileOptions.Asynchronous);
            await stream.WriteAsync(line, CancellationToken.None);
            await stream.FlushAsync(CancellationToken.None);
        }
        finally { gate.Release(); }
    }
}
