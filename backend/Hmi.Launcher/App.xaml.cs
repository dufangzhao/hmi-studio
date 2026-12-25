using System.Windows;
using Hmi.Launcher.Infrastructure;
using Microsoft.Win32;

namespace Hmi.Launcher;

public partial class App : System.Windows.Application
{
    private readonly LaunchStartupOptions _startupOptions;
    private bool _isDark;

    internal App(LaunchStartupOptions startupOptions)
    {
        _startupOptions = startupOptions;
    }

    public bool IsDarkTheme => _isDark;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        ApplyTheme(SystemThemeHelper.IsSystemDarkMode());
        SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;

        var main = new MainWindow(_startupOptions);
        MainWindow = main;
        if (_startupOptions.StartMinimized)
        {
            main.ShowInTaskbar = false;
            main.WindowState = WindowState.Minimized;
            main.Show();
            main.Hide();
            main.ShowInTaskbar = true;
        }
        else
        {
            main.Show();
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
        base.OnExit(e);
    }

    public void ApplyTheme(bool isDark)
    {
        _isDark = isDark;
        var uri = new Uri(isDark ? "Themes/Tokens.Dark.xaml" : "Themes/Tokens.Light.xaml", UriKind.Relative);
        var dicts = Resources.MergedDictionaries;
        if (dicts.Count > 0)
            dicts[0] = new ResourceDictionary { Source = uri };
        else
            dicts.Add(new ResourceDictionary { Source = uri });

        foreach (Window win in Windows)
            SystemThemeHelper.ApplyNativeWindowFrame(win, isDark);
    }

    private void OnUserPreferenceChanged(object sender, UserPreferenceChangedEventArgs e)
    {
        if (e.Category is UserPreferenceCategory.General or UserPreferenceCategory.Color)
        {
            Dispatcher.BeginInvoke(() =>
            {
                var next = SystemThemeHelper.IsSystemDarkMode();
                if (next != _isDark)
                    ApplyTheme(next);
            });
        }
    }
}
