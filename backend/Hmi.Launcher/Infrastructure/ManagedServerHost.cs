using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using Hmi.Launcher.Core;

namespace Hmi.Launcher.Infrastructure;

public enum ServerRunState
{
    Stopped,
    Starting,
    Running,
    Stopping,
    Failed,
}

public sealed record ServerStatusSnapshot(
    ServerRunState State,
    int? ProcessId,
    string? ProfileId,
    string? ProfileName,
    string? EffectiveUrls,
    string? BrowserUrl,
    ServerMode? RunningMode,
    bool RunningLiveControl,
    string? FailureSummary);

internal sealed class ManagedServerHost : IDisposable
{
    private readonly LauncherRuntimePaths _paths;
    private readonly ServerLogBuffer _logs;
    private readonly HttpClient _http = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(2) };
    private readonly SemaphoreSlim _gate = new(1, 1);

    private ChildProcessJob? _job;
    private Process? _process;
    private StreamWriter? _fileLogWriter;
    private CancellationTokenSource? _startupCts;
    private LauncherProfile? _runningProfile;
    private ServerStatusSnapshot _status = new(ServerRunState.Stopped, null, null, null, null, null, null, false, null);

    public ManagedServerHost(LauncherRuntimePaths paths, ServerLogBuffer logs)
    {
        _paths = paths;
        _logs = logs;
    }

    public ServerStatusSnapshot Status => _status;
    public LauncherProfile? RunningProfile => _runningProfile;

    public event Action<ServerStatusSnapshot>? StatusChanged;
    public event Action<ServerLogEntry>? LogAppended;

    public async Task<bool> StartAsync(LauncherProfile profile, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            await StopInternalAsync();

            var validation = TargetAddressValidator.ValidateProfile(profile, _paths);
            if (!validation.Valid)
            {
                AppendLocalLog($"配置校验未通过：{validation.Error}", isError: true);
                SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, profile.EffectiveUrls,
                    profile.BrowserUrl, profile.Mode, profile.AllowLiveControl, validation.Error));
                return false;
            }

            var built = ServerCommandBuilder.Build(profile, _paths, includeServePrefix: true);
            var exePath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(exePath) || !File.Exists(exePath))
            {
                const string msg = "无法定位当前可执行文件路径。";
                AppendLocalLog(msg, isError: true);
                SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, built.EffectiveUrls,
                    built.BrowserUrl, profile.Mode, profile.AllowLiveControl, msg));
                return false;
            }

            OpenLogFile(profile.Name);
            AppendLocalLog($"正在启动服务（模式：{(profile.Mode == ServerMode.Production ? "production" : "dev")}，地址：{built.EffectiveUrls}）");

            var psi = new ProcessStartInfo
            {
                FileName = exePath,
                WorkingDirectory = built.WorkingDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            foreach (var arg in built.Arguments)
                psi.ArgumentList.Add(arg);

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var job = new ChildProcessJob();
            var startedEntries = new List<ServerLogEntry>();
            var entryLock = new object();

            proc.OutputDataReceived += (_, e) =>
            {
                if (e.Data is null) return;
                var entry = RecordLine(e.Data, isError: false);
                lock (entryLock) startedEntries.Add(entry);
            };
            proc.ErrorDataReceived += (_, e) =>
            {
                if (e.Data is null) return;
                var entry = RecordLine(e.Data, isError: true);
                lock (entryLock) startedEntries.Add(entry);
            };

            if (!proc.Start())
            {
                job.Dispose();
                const string msg = "无法拉起后端服务进程。";
                SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, built.EffectiveUrls,
                    built.BrowserUrl, profile.Mode, profile.AllowLiveControl, msg));
                return false;
            }

            job.Assign(proc);
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            _process = proc;
            _job = job;
            _runningProfile = profile.DeepClone();
            _startupCts = CancellationTokenSource.CreateLinkedTokenSource(ct);

            var pid = proc.Id;
            SetStatus(new(ServerRunState.Starting, pid, profile.Id, profile.Name, built.EffectiveUrls,
                built.BrowserUrl, profile.Mode, profile.AllowLiveControl, null));

            proc.Exited += (_, _) => OnProcessExited(proc, profile, built, startedEntries, entryLock);

            // Wait until Kestrel responds on /api/project or process exits early
            var healthUrl = built.BrowserUrl.TrimEnd('/') + "/api/project";
            var deadline = DateTimeOffset.UtcNow.AddSeconds(18);
            var ready = false;

            while (DateTimeOffset.UtcNow < deadline && !_startupCts.IsCancellationRequested)
            {
                if (proc.HasExited)
                    break;

                try
                {
                    using var resp = await _http.GetAsync(healthUrl, _startupCts.Token);
                    if ((int)resp.StatusCode is >= 200 and < 500)
                    {
                        ready = true;
                        break;
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    // Not listening yet
                }

                try { await Task.Delay(250, _startupCts.Token); }
                catch (OperationCanceledException) { break; }
            }

            if (ready && !proc.HasExited)
            {
                SetStatus(new(ServerRunState.Running, pid, profile.Id, profile.Name, built.EffectiveUrls,
                    built.BrowserUrl, profile.Mode, profile.AllowLiveControl, null));
                return true;
            }

            if (proc.HasExited)
            {
                // OnProcessExited handles state transition, ensure summary is present
                await Task.Delay(120);
                if (_status.State != ServerRunState.Failed)
                {
                    List<ServerLogEntry> copy;
                    lock (entryLock) copy = [.. startedEntries];
                    var summary = ServerLogBuffer.SummarizeFailure(copy, proc.ExitCode);
                    SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, built.EffectiveUrls,
                        built.BrowserUrl, profile.Mode, profile.AllowLiveControl, summary));
                }
                return false;
            }

            // Timed out waiting for readiness
            const string timeoutMsg = "服务启动超时（18 秒内未响应接口），请检查日志与端口占用。";
            AppendLocalLog(timeoutMsg, isError: true);
            await StopInternalAsync();
            SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, built.EffectiveUrls,
                built.BrowserUrl, profile.Mode, profile.AllowLiveControl, timeoutMsg));
            return false;
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task StopAsync()
    {
        await _gate.WaitAsync();
        try
        {
            await StopInternalAsync();
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task StopInternalAsync()
    {
        _startupCts?.Cancel();
        _startupCts?.Dispose();
        _startupCts = null;

        var proc = _process;
        var job = _job;
        _process = null;
        _job = null;
        _runningProfile = null;

        if (proc is not null)
        {
            SetStatus(_status with { State = ServerRunState.Stopping });
            try
            {
                if (!proc.HasExited)
                {
                    proc.Kill(entireProcessTree: true);
                    await proc.WaitForExitAsync(new CancellationTokenSource(TimeSpan.FromSeconds(4)).Token);
                }
            }
            catch { }
            finally
            {
                proc.Dispose();
            }
            AppendLocalLog("服务已停止");
        }

        job?.Dispose();
        CloseLogFile();

        if (_status.State != ServerRunState.Stopped)
            SetStatus(new(ServerRunState.Stopped, null, null, null, null, null, null, false, null));
    }

    private void OnProcessExited(Process proc, LauncherProfile profile, BuiltServerLaunch built,
        List<ServerLogEntry> entries, object entryLock)
    {
        if (!ReferenceEquals(_process, proc)) return; // Intentional stop already detached _process

        int exitCode = -1;
        try { exitCode = proc.ExitCode; } catch { }

        List<ServerLogEntry> copy;
        lock (entryLock) copy = [.. entries];
        var summary = ServerLogBuffer.SummarizeFailure(copy, exitCode);
        AppendLocalLog($"受管服务进程意外退出（退出码 {exitCode}）", isError: true);

        _process = null;
        _runningProfile = null;
        _job?.Dispose();
        _job = null;
        CloseLogFile();

        SetStatus(new(ServerRunState.Failed, null, profile.Id, profile.Name, built.EffectiveUrls,
            built.BrowserUrl, profile.Mode, profile.AllowLiveControl, summary));
    }

    private ServerLogEntry AppendLocalLog(string message, bool isError = false) =>
        RecordLine($"[服务台] {message}", isError);

    private ServerLogEntry RecordLine(string line, bool isError)
    {
        var entry = _logs.Append(line, isError);
        try
        {
            _fileLogWriter?.WriteLine($"{entry.Timestamp:yyyy-MM-dd HH:mm:ss} [{entry.LevelTag}] {entry.Message}");
            _fileLogWriter?.Flush();
        }
        catch { }

        LogAppended?.Invoke(entry);
        return entry;
    }

    private void OpenLogFile(string profileName)
    {
        CloseLogFile();
        try
        {
            Directory.CreateDirectory(_paths.LogsDirectory);
            var safe = string.Concat(profileName.Select(ch => Path.GetInvalidFileNameChars().Contains(ch) ? '_' : ch));
            if (string.IsNullOrWhiteSpace(safe)) safe = "server";
            var path = Path.Combine(_paths.LogsDirectory, $"{safe}-{DateTime.Now:yyyyMMdd}.log");
            _fileLogWriter = new StreamWriter(new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), Encoding.UTF8);
        }
        catch
        {
            _fileLogWriter = null;
        }
    }

    private void CloseLogFile()
    {
        try { _fileLogWriter?.Dispose(); } catch { }
        _fileLogWriter = null;
    }

    private void SetStatus(ServerStatusSnapshot next)
    {
        _status = next;
        StatusChanged?.Invoke(next);
    }

    public void Dispose()
    {
        _startupCts?.Cancel();
        try
        {
            if (_process is { HasExited: false })
                _process.Kill(entireProcessTree: true);
        }
        catch { }
        _process?.Dispose();
        _job?.Dispose();
        CloseLogFile();
        _http.Dispose();
        _gate.Dispose();
    }
}
