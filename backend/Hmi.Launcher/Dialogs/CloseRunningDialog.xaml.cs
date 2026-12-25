using System.Windows;
using Hmi.Launcher.Core;
using Hmi.Launcher.Infrastructure;

namespace Hmi.Launcher.Dialogs;

public partial class CloseRunningDialog : Window
{
    public CloseWindowAction? SelectedAction { get; private set; }
    public bool RememberChoice => RememberCheck.IsChecked == true;

    public CloseRunningDialog()
    {
        InitializeComponent();
        SourceInitialized += (_, _) =>
        {
            if (System.Windows.Application.Current is App app)
                SystemThemeHelper.ApplyNativeWindowFrame(this, app.IsDarkTheme);
        };
    }

    private void OnMinimizeToTray(object sender, RoutedEventArgs e)
    {
        SelectedAction = CloseWindowAction.MinimizeToTray;
        DialogResult = true;
    }

    private void OnStopAndExit(object sender, RoutedEventArgs e)
    {
        SelectedAction = CloseWindowAction.StopAndExit;
        DialogResult = true;
    }

    private void OnCancel(object sender, RoutedEventArgs e)
    {
        SelectedAction = null;
        DialogResult = false;
    }
}
