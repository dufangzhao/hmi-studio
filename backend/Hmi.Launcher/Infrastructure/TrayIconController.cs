using System.Windows.Forms;
using Hmi.Launcher.Core;

namespace Hmi.Launcher.Infrastructure;

internal sealed class TrayIconController : IDisposable
{
    private readonly NotifyIcon _notifyIcon;
    private readonly ToolStripMenuItem _statusItem;
    private readonly ToolStripMenuItem _openBrowserItem;
    private readonly ToolStripMenuItem _restartItem;
    private readonly ToolStripMenuItem _stopItem;

    public event Action? ShowWindowRequested;
    public event Action? OpenBrowserRequested;
    public event Action? RestartRequested;
    public event Action? StopRequested;
    public event Action? ExitRequested;

    public TrayIconController()
    {
        _statusItem = new ToolStripMenuItem("服务已停止") { Enabled = false };
        _openBrowserItem = new ToolStripMenuItem("在浏览器中打开", null, (_, _) => OpenBrowserRequested?.Invoke()) { Enabled = false };
        _restartItem = new ToolStripMenuItem("重启服务", null, (_, _) => RestartRequested?.Invoke()) { Enabled = false };
        _stopItem = new ToolStripMenuItem("停止服务", null, (_, _) => StopRequested?.Invoke()) { Enabled = false };

        var menu = new ContextMenuStrip();
        menu.Items.Add(_statusItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("显示 HMI 服务台", null, (_, _) => ShowWindowRequested?.Invoke()));
        menu.Items.Add(_openBrowserItem);
        menu.Items.Add(_restartItem);
        menu.Items.Add(_stopItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("停止并退出", null, (_, _) => ExitRequested?.Invoke()));

        _notifyIcon = new NotifyIcon
        {
            Icon = SystemThemeHelper.LoadTrayIcon(),
            Text = "HMI 服务台 · 已停止",
            Visible = true,
            ContextMenuStrip = menu,
        };
        _notifyIcon.DoubleClick += (_, _) => ShowWindowRequested?.Invoke();
    }

    public void UpdateStatus(ServerStatusSnapshot status)
    {
        var running = status.State == ServerRunState.Running;
        _openBrowserItem.Enabled = running;
        _restartItem.Enabled = running;
        _stopItem.Enabled = running || status.State == ServerRunState.Starting;

        var label = status.State switch
        {
            ServerRunState.Running => $"运行中 · {status.BrowserUrl?.TrimEnd('/')}",
            ServerRunState.Starting => "正在启动服务…",
            ServerRunState.Stopping => "正在停止服务…",
            ServerRunState.Failed => "启动失败",
            _ => "服务已停止",
        };
        _statusItem.Text = label;

        var tip = $"HMI 服务台 · {label}";
        _notifyIcon.Text = tip.Length > 63 ? tip[..63] : tip;
    }

    public void ShowMinimizedBalloon(string? url)
    {
        try
        {
            var body = string.IsNullOrWhiteSpace(url)
                ? "服务仍在后台运行，双击托盘图标可重新打开控制台。"
                : $"服务仍在后台运行（{url.TrimEnd('/')}），双击托盘图标可重新打开。";
            _notifyIcon.ShowBalloonTip(2500, "HMI 服务台已最小化到托盘", body, ToolTipIcon.None);
        }
        catch { }
    }

    public void Dispose()
    {
        _notifyIcon.Visible = false;
        _notifyIcon.Dispose();
    }
}
