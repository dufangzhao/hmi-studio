using System.Windows;
using Hmi.Launcher.Infrastructure;

namespace Hmi.Launcher.Dialogs;

public partial class ProfileNameDialog : Window
{
    public string ProfileName => NameInput.Text.Trim();

    public ProfileNameDialog(string heading, string initialValue, string confirmText = "确定")
    {
        InitializeComponent();
        HeadingText.Text = heading;
        Title = heading;
        NameInput.Text = initialValue;
        ConfirmButton.Content = confirmText;

        SourceInitialized += (_, _) =>
        {
            if (System.Windows.Application.Current is App app)
                SystemThemeHelper.ApplyNativeWindowFrame(this, app.IsDarkTheme);
        };
        Loaded += (_, _) =>
        {
            NameInput.Focus();
            NameInput.SelectAll();
        };
    }

    private void OnConfirm(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(NameInput.Text))
        {
            ErrorText.Text = "名称不能为空。";
            ErrorText.Visibility = Visibility.Visible;
            return;
        }
        DialogResult = true;
    }

    private void OnCancel(object sender, RoutedEventArgs e) => DialogResult = false;
}
