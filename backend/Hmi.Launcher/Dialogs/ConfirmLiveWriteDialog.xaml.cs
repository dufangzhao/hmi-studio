using System.Windows;
using Hmi.Launcher.Infrastructure;

namespace Hmi.Launcher.Dialogs;

public partial class ConfirmLiveWriteDialog : Window
{
    public ConfirmLiveWriteDialog()
    {
        InitializeComponent();
        SourceInitialized += (_, _) =>
        {
            if (System.Windows.Application.Current is App app)
                SystemThemeHelper.ApplyNativeWindowFrame(this, app.IsDarkTheme);
        };
    }

    private void OnConfirm(object sender, RoutedEventArgs e) => DialogResult = true;
    private void OnCancel(object sender, RoutedEventArgs e) => DialogResult = false;
}
