using System.Windows;
using System.Windows.Controls;
using Hmi.Launcher.Core;
using Hmi.Launcher.Infrastructure;

namespace Hmi.Launcher.Dialogs;

public partial class SuggestedTargetsDialog : Window
{
    private readonly List<(CheckBox Box, SuggestedDeviceTarget Target)> _rows = [];
    public List<SuggestedDeviceTarget> SelectedTargets { get; } = [];

    public SuggestedTargetsDialog(IReadOnlyList<SuggestedDeviceTarget> candidates, HashSet<string> existing)
    {
        InitializeComponent();
        SourceInitialized += (_, _) =>
        {
            if (System.Windows.Application.Current is App app)
                SystemThemeHelper.ApplyNativeWindowFrame(this, app.IsDarkTheme);
        };

        if (candidates.Count == 0)
        {
            EmptyHint.Visibility = Visibility.Visible;
            AddButton.IsEnabled = false;
            return;
        }

        for (var i = 0; i < candidates.Count; i++)
        {
            var item = candidates[i];
            if (i > 0)
                TargetListPanel.Children.Add(new Border { Style = (Style)FindResource("InsetDividerStyle") });

            var alreadyAdded = existing.Contains($"{item.Protocol}:{item.Address}");
            var check = new CheckBox
            {
                IsChecked = !alreadyAdded,
                IsEnabled = !alreadyAdded,
                VerticalAlignment = VerticalAlignment.Center,
            };

            var row = new Grid { Margin = new Thickness(14, 10, 14, 10) };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            Grid.SetColumn(check, 0);
            row.Children.Add(check);

            var textStack = new StackPanel { Margin = new Thickness(10, 0, 10, 0) };
            textStack.Children.Add(new TextBlock
            {
                Text = item.Address,
                FontFamily = (System.Windows.Media.FontFamily)FindResource("MonoFont"),
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Foreground = (System.Windows.Media.Brush)FindResource("TextPrimaryBrush"),
            });
            textStack.Children.Add(new TextBlock
            {
                Text = item.Description,
                FontSize = 11.5,
                Foreground = (System.Windows.Media.Brush)FindResource("TextMutedBrush"),
                Margin = new Thickness(0, 2, 0, 0),
            });
            Grid.SetColumn(textStack, 1);
            row.Children.Add(textStack);

            if (alreadyAdded)
            {
                var badge = new TextBlock
                {
                    Text = "已在白名单",
                    FontSize = 11.5,
                    VerticalAlignment = VerticalAlignment.Center,
                    Foreground = (System.Windows.Media.Brush)FindResource("TextMutedBrush"),
                };
                Grid.SetColumn(badge, 2);
                row.Children.Add(badge);
            }

            TargetListPanel.Children.Add(row);
            _rows.Add((check, item));
        }

        AddButton.IsEnabled = _rows.Any(r => r.Box.IsEnabled);
    }

    private void OnConfirm(object sender, RoutedEventArgs e)
    {
        foreach (var (box, target) in _rows)
        {
            if (box.IsEnabled && box.IsChecked == true)
                SelectedTargets.Add(target);
        }
        DialogResult = true;
    }

    private void OnCancel(object sender, RoutedEventArgs e) => DialogResult = false;
}
