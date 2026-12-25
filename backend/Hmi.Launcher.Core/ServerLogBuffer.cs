namespace Hmi.Launcher.Core;

public enum LogSeverity
{
    Info,
    Warning,
    Error,
}

public sealed record ServerLogEntry(DateTimeOffset Timestamp, LogSeverity Severity, string Message)
{
    public string TimeText => Timestamp.ToLocalTime().ToString("HH:mm:ss");
    public string LevelTag => Severity switch
    {
        LogSeverity.Error => "ERR",
        LogSeverity.Warning => "WRN",
        _ => "INF",
    };
}

public sealed class ServerLogBuffer(int capacity = 2000)
{
    private readonly int _capacity = Math.Max(100, capacity);
    private readonly Queue<ServerLogEntry> _entries = new();
    private readonly Lock _gate = new();

    public ServerLogEntry Append(string line, bool isErrorStream = false)
    {
        var severity = Classify(line, isErrorStream);
        var entry = new ServerLogEntry(DateTimeOffset.Now, severity, line);
        lock (_gate)
        {
            if (_entries.Count >= _capacity)
                _entries.Dequeue();
            _entries.Enqueue(entry);
        }
        return entry;
    }

    public IReadOnlyList<ServerLogEntry> Snapshot()
    {
        lock (_gate) return [.. _entries];
    }

    public void Clear()
    {
        lock (_gate) _entries.Clear();
    }

    public static LogSeverity Classify(string line, bool isErrorStream)
    {
        var trimmed = (line ?? "").TrimStart();
        if (trimmed.StartsWith("fail:", StringComparison.OrdinalIgnoreCase) ||
            trimmed.StartsWith("crit:", StringComparison.OrdinalIgnoreCase) ||
            trimmed.Contains("Exception", StringComparison.Ordinal) ||
            trimmed.Contains("Failed to bind", StringComparison.OrdinalIgnoreCase))
        {
            return LogSeverity.Error;
        }
        if (trimmed.StartsWith("warn:", StringComparison.OrdinalIgnoreCase))
            return LogSeverity.Warning;
        return isErrorStream && !string.IsNullOrWhiteSpace(trimmed) ? LogSeverity.Error : LogSeverity.Info;
    }

    public static string SummarizeFailure(IEnumerable<ServerLogEntry> recentEntries, int exitCode)
    {
        var text = string.Join('\n', recentEntries.Select(e => e.Message));
        if (text.Contains("AddressInUse", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("Failed to bind to address", StringComparison.OrdinalIgnoreCase))
        {
            return "监听端口已被其他进程占用，请更换端口或停止占用进程后重试。";
        }
        if (text.Contains("ProjectFileException", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("HMI00", StringComparison.OrdinalIgnoreCase))
        {
            return "工程校验未通过（生产模式下存在错误将拒绝启动），请查看下方日志详情或切回开发模式排查。";
        }
        if (text.Contains("HMI_MODE must be", StringComparison.OrdinalIgnoreCase))
        {
            return "服务运行模式参数无效，请检查配置档设置。";
        }
        return $"服务进程异常退出（退出码 {exitCode}），请查看下方日志定位原因。";
    }
}
