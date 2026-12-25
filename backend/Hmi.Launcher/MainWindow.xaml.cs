using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Media;
using Hmi.Launcher.Core;
using Hmi.Launcher.Dialogs;
using Hmi.Launcher.Infrastructure;

namespace Hmi.Launcher;

internal sealed record LogRowView(string TimeText, string LevelTag, string Message, LogSeverity Severity, Brush LevelBrush);

public partial class MainWindow : Window
{
    private readonly LaunchStartupOptions _startupOptions;
    private readonly LauncherRuntimePaths _paths;
    private readonly ProfileStore _store;
    private readonly ServerLogBuffer _logBuffer = new(2000);
    private readonly ManagedServerHost _host;
    private readonly TrayIconController _tray;
    private readonly ObservableCollection<LogRowView> _visibleLogs = [];

    private LauncherSettings _settings;
    private LauncherProfile _activeProfile;
    private TargetProtocol _activeProtocol = TargetProtocol.S7;
    private bool _suppressEvents;
    private bool _forceExit;

    internal MainWindow(LaunchStartupOptions startupOptions)
    {
        _startupOptions = startupOptions;
        _paths = new LauncherRuntimePaths();
        _store = new ProfileStore(_paths.ProfilesFilePath);
        _host = new ManagedServerHost(_paths, _logBuffer);
        _tray = new TrayIconController();

        _settings = _store.Load(Path.Combine("projects", "blank"));
        _activeProfile = ResolveInitialProfile(_settings, startupOptions.ProfileQuery);

        InitializeComponent();
        LogListBox.ItemsSource = _visibleLogs;

        SourceInitialized += (_, _) =>
        {
            if (System.Windows.Application.Current is App app)
                SystemThemeHelper.ApplyNativeWindowFrame(this, app.IsDarkTheme);
        };
        PreviewKeyDown += OnWindowKeyDown;

        _host.StatusChanged += status => Dispatcher.BeginInvoke(() => HandleHostStatusChanged(status));
        _host.LogAppended += entry => Dispatcher.BeginInvoke(() => AppendLogRow(entry));

        _tray.ShowWindowRequested += () => Dispatcher.BeginInvoke(RestoreFromTray);
        _tray.OpenBrowserRequested += () => Dispatcher.BeginInvoke(OpenActiveBrowser);
        _tray.RestartRequested += () => Dispatcher.BeginInvoke(async () => await RestartServerAsync());
        _tray.StopRequested += () => Dispatcher.BeginInvoke(async () => await _host.StopAsync());
        _tray.ExitRequested += () => Dispatcher.BeginInvoke(async () => await ForceShutdownAsync());

        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        RefreshBundledProjectsButton();
        RenderProfileSidebar();
        BindActiveProfileToControls();
        UpdateCloseActionRadios();
        HandleHostStatusChanged(_host.Status);

        if (_startupOptions.AutoStart)
            await StartServerAsync();
    }

    private static LauncherProfile ResolveInitialProfile(LauncherSettings settings, string? query)
    {
        if (!string.IsNullOrWhiteSpace(query))
        {
            var matched = settings.Profiles.FirstOrDefault(p =>
                string.Equals(p.Id, query, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(p.Name, query, StringComparison.OrdinalIgnoreCase));
            if (matched is not null)
                return matched.DeepClone();
        }

        return (settings.Profiles.FirstOrDefault(p => p.Id == settings.ActiveProfileId) ?? settings.Profiles[0]).DeepClone();
    }

    // ─── Keyboard Shortcuts (Apple HIG Desktop Conventions) ───
    private async void OnWindowKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if ((Keyboard.Modifiers & ModifierKeys.Control) == 0) return;

        switch (e.Key)
        {
            case Key.R:
                e.Handled = true;
                if (_host.Status.State == ServerRunState.Running)
                    await RestartServerAsync();
                else if (_host.Status.State is ServerRunState.Stopped or ServerRunState.Failed)
                    await StartServerAsync();
                break;
            case Key.O:
                e.Handled = true;
                if (_host.Status.State == ServerRunState.Running)
                    OpenActiveBrowser();
                break;
            case Key.D1:
                e.Handled = true;
                NavGeneral.IsChecked = true;
                break;
            case Key.D2:
                e.Handled = true;
                NavDevices.IsChecked = true;
                break;
            case Key.D3:
                e.Handled = true;
                NavLogs.IsChecked = true;
                break;
            case Key.N:
                e.Handled = true;
                OnNewProfileClick(this, new RoutedEventArgs());
                break;
        }
    }

    // ─── Sidebar Profiles ───
    private void RenderProfileSidebar()
    {
        ProfileListPanel.Children.Clear();
        var runningId = _host.Status.State is ServerRunState.Running or ServerRunState.Starting
            ? _host.Status.ProfileId
            : null;

        foreach (var profile in _settings.Profiles)
        {
            var isSelected = profile.Id == _activeProfile.Id;
            var isRunning = profile.Id == runningId;

            var card = new Border
            {
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(9, 7, 9, 7),
                Margin = new Thickness(0, 1, 0, 1),
                Cursor = System.Windows.Input.Cursors.Hand,
                Background = isSelected
                    ? (Brush)FindResource("CardBrush")
                    : Brushes.Transparent,
                BorderBrush = isSelected
                    ? (Brush)FindResource("HairlineBorderBrush")
                    : Brushes.Transparent,
                BorderThickness = new Thickness(1),
            };

            var stack = new StackPanel();
            var topGrid = new Grid();
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var nameBlock = new TextBlock
            {
                Text = profile.Name,
                FontSize = 12.5,
                FontWeight = isSelected ? FontWeights.SemiBold : FontWeights.Medium,
                Foreground = (Brush)FindResource("TextPrimaryBrush"),
                TextTrimming = TextTrimming.CharacterEllipsis,
            };
            Grid.SetColumn(nameBlock, 0);
            topGrid.Children.Add(nameBlock);

            if (isRunning)
            {
                var dot = new System.Windows.Shapes.Ellipse
                {
                    Width = 6,
                    Height = 6,
                    Fill = (Brush)FindResource("StatusGreenDotBrush"),
                    VerticalAlignment = VerticalAlignment.Center,
                    Margin = new Thickness(6, 0, 0, 0),
                };
                Grid.SetColumn(dot, 1);
                topGrid.Children.Add(dot);
            }

            stack.Children.Add(topGrid);

            var modeTag = profile.Mode == ServerMode.Production ? "prod" : "dev";
            var writeTag = profile.AllowLiveControl ? "可写入" : "只读";
            var portNum = PortProbe.ExtractPrimaryPort(profile.EffectiveUrls) ?? profile.Port;
            var metaBlock = new TextBlock
            {
                Text = $"{modeTag} · :{portNum} · {writeTag}",
                FontSize = 11,
                Foreground = (Brush)FindResource("TextMutedBrush"),
                Margin = new Thickness(0, 2, 0, 0),
            };
            Typography.SetNumeralAlignment(metaBlock, FontNumeralAlignment.Tabular);
            stack.Children.Add(metaBlock);

            card.Child = stack;

            var pid = profile.Id;
            card.MouseLeftButtonUp += (_, _) => SelectProfile(pid);
            card.MouseEnter += (_, _) =>
            {
                if (pid != _activeProfile.Id)
                    card.Background = (Brush)FindResource("HoverBrush");
            };
            card.MouseLeave += (_, _) =>
            {
                if (pid != _activeProfile.Id)
                    card.Background = Brushes.Transparent;
            };

            card.ContextMenu = BuildProfileContextMenu(profile);
            ProfileListPanel.Children.Add(card);
        }
    }

    private ContextMenu BuildProfileContextMenu(LauncherProfile profile)
    {
        var menu = new ContextMenu();

        var renameItem = new MenuItem { Header = "重命名…" };
        renameItem.Click += (_, _) => RenameProfile(profile.Id);
        menu.Items.Add(renameItem);

        var dupItem = new MenuItem { Header = "复制配置档" };
        dupItem.Click += (_, _) => DuplicateProfile(profile.Id);
        menu.Items.Add(dupItem);

        menu.Items.Add(new Separator());

        var delItem = new MenuItem
        {
            Header = "删除配置档",
            IsEnabled = _settings.Profiles.Count > 1 && _host.Status.ProfileId != profile.Id,
        };
        delItem.Click += (_, _) => DeleteProfile(profile.Id);
        menu.Items.Add(delItem);

        return menu;
    }

    private void SelectProfile(string profileId)
    {
        if (profileId == _activeProfile.Id) return;
        var target = _settings.Profiles.FirstOrDefault(p => p.Id == profileId);
        if (target is null) return;

        _activeProfile = target.DeepClone();
        _settings = _settings with { ActiveProfileId = _activeProfile.Id };
        SaveSettingsSafe();

        RenderProfileSidebar();
        BindActiveProfileToControls();
        RefreshHeroAndDirtyState();
    }

    private void OnNewProfileClick(object sender, RoutedEventArgs e)
    {
        var dlg = new ProfileNameDialog("新建配置档", $"配置档 {_settings.Profiles.Count + 1}", "创建") { Owner = this };
        if (dlg.ShowDialog() != true) return;

        var created = LauncherProfile.CreateDefault(Path.Combine("projects", "blank")) with
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            Name = dlg.ProfileName,
        };
        _settings = _settings with
        {
            ActiveProfileId = created.Id,
            Profiles = [.. _settings.Profiles, created],
        };
        _activeProfile = created.DeepClone();
        SaveSettingsSafe();

        RenderProfileSidebar();
        BindActiveProfileToControls();
        RefreshHeroAndDirtyState();
    }

    private void RenameProfile(string profileId)
    {
        var existing = _settings.Profiles.FirstOrDefault(p => p.Id == profileId);
        if (existing is null) return;

        var dlg = new ProfileNameDialog("重命名配置档", existing.Name, "保存") { Owner = this };
        if (dlg.ShowDialog() != true) return;

        var updated = existing with { Name = dlg.ProfileName };
        ReplaceProfileInSettings(updated);
        if (_activeProfile.Id == profileId)
            _activeProfile = _activeProfile with { Name = dlg.ProfileName };

        RenderProfileSidebar();
        RefreshHeroAndDirtyState();
    }

    private void DuplicateProfile(string profileId)
    {
        var existing = _settings.Profiles.FirstOrDefault(p => p.Id == profileId);
        if (existing is null) return;

        var copy = existing.DeepClone() with
        {
            Id = Guid.NewGuid().ToString("N")[..12],
            Name = $"{existing.Name} 副本",
            AllowLiveControl = false, // Safe by default on clone
        };
        _settings = _settings with
        {
            ActiveProfileId = copy.Id,
            Profiles = [.. _settings.Profiles, copy],
        };
        _activeProfile = copy.DeepClone();
        SaveSettingsSafe();

        RenderProfileSidebar();
        BindActiveProfileToControls();
        RefreshHeroAndDirtyState();
    }

    private void DeleteProfile(string profileId)
    {
        if (_settings.Profiles.Count <= 1 || _host.Status.ProfileId == profileId) return;
        var remaining = _settings.Profiles.Where(p => p.Id != profileId).ToList();
        var nextActive = _activeProfile.Id == profileId ? remaining[0] : _activeProfile;

        _settings = _settings with
        {
            ActiveProfileId = nextActive.Id,
            Profiles = remaining,
        };
        _activeProfile = nextActive.DeepClone();
        SaveSettingsSafe();

        RenderProfileSidebar();
        BindActiveProfileToControls();
        RefreshHeroAndDirtyState();
    }

    // ─── Binding Active Profile to Controls ───
    private void BindActiveProfileToControls()
    {
        _suppressEvents = true;
        try
        {
            ProjectDirInput.Text = _activeProfile.ProjectDir;
            ManifestsPathInput.Text = _activeProfile.ManifestsPath;
            DbPathInput.Text = _activeProfile.DbPath;
            AiConfigPathInput.Text = _activeProfile.AiConfigPath;
            WebRootPathInput.Text = _activeProfile.WebRootPath;

            BindLocalRadio.IsChecked = _activeProfile.BindScope == BindScope.Localhost;
            BindLanRadio.IsChecked = _activeProfile.BindScope == BindScope.Lan;
            BindCustomRadio.IsChecked = _activeProfile.BindScope == BindScope.Custom;

            PortInput.Text = _activeProfile.Port.ToString();
            CustomUrlsInput.Text = _activeProfile.CustomUrls;
            AutoOpenBrowserSwitch.IsChecked = _activeProfile.AutoOpenBrowser;

            ModeDevRadio.IsChecked = _activeProfile.Mode == ServerMode.Dev;
            ModeProdRadio.IsChecked = _activeProfile.Mode == ServerMode.Production;
            ReadAuthSwitch.IsChecked = _activeProfile.RequireAuthForRead;

            LiveWriteSwitch.IsChecked = _activeProfile.AllowLiveControl;
            LiveWriteArmedNotice.Visibility = _activeProfile.AllowLiveControl ? Visibility.Visible : Visibility.Collapsed;

            UpdateBindScopeVisibility();
            UpdateModeVisibility();
            RefreshProjectInspection();
            RefreshPortProbe();
            RenderTargetList();
            UpdateTargetPlaceholderHint();
        }
        finally
        {
            _suppressEvents = false;
        }
    }

    private void PersistActiveProfile()
    {
        ReplaceProfileInSettings(_activeProfile.DeepClone());
        RenderProfileSidebar();
        RefreshHeroAndDirtyState();
    }

    private void ReplaceProfileInSettings(LauncherProfile updated)
    {
        var list = _settings.Profiles.Select(p => p.Id == updated.Id ? updated : p).ToList();
        _settings = _settings with { Profiles = list };
        SaveSettingsSafe();
    }

    private void SaveSettingsSafe()
    {
        try { _store.Save(_settings); }
        catch { /* Non-fatal if disk temporarily locked */ }
    }

    // ─── Navigation Tabs ───
    private void OnNavChecked(object sender, RoutedEventArgs e)
    {
        if (ViewGeneral is null || ViewDevices is null || ViewLogs is null) return;
        var tag = (sender as RadioButton)?.Tag?.ToString() ?? "general";
        ViewGeneral.Visibility = tag == "general" ? Visibility.Visible : Visibility.Collapsed;
        ViewDevices.Visibility = tag == "devices" ? Visibility.Visible : Visibility.Collapsed;
        ViewLogs.Visibility = tag == "logs" ? Visibility.Visible : Visibility.Collapsed;
        MainScroll.ScrollToTop();
    }

    private void OnGoToLogsClick(object sender, RoutedEventArgs e) => NavLogs.IsChecked = true;

    // ─── General & Network Handlers ───
    private void RefreshBundledProjectsButton()
    {
        var bundled = _paths.DiscoverBundledProjects();
        PickBundledBtn.Visibility = bundled.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void OnPickBundledClick(object sender, RoutedEventArgs e)
    {
        var bundled = _paths.DiscoverBundledProjects();
        if (bundled.Count == 0) return;

        var menu = new ContextMenu();
        foreach (var proj in bundled)
        {
            var item = new MenuItem { Header = $"{proj.DisplayName}（{proj.RelativePath} · {proj.ScreenCount} 画面）" };
            item.Click += (_, _) =>
            {
                ProjectDirInput.Text = proj.RelativePath;
            };
            menu.Items.Add(item);
        }
        menu.PlacementTarget = PickBundledBtn;
        menu.IsOpen = true;
    }

    private void OnBrowseProjectClick(object sender, RoutedEventArgs e)
    {
        using var dialog = new System.Windows.Forms.FolderBrowserDialog
        {
            Description = "选择包含 project.json 的 HMI 工程目录",
            UseDescriptionForTitle = true,
            ShowNewFolderButton = true,
        };
        var currentResolved = _paths.ResolveProjectDirectory(_activeProfile.ProjectDir);
        if (Directory.Exists(currentResolved))
            dialog.SelectedPath = currentResolved;

        if (dialog.ShowDialog() == System.Windows.Forms.DialogResult.OK && !string.IsNullOrWhiteSpace(dialog.SelectedPath))
        {
            var chosen = dialog.SelectedPath;
            var rel = Path.GetRelativePath(_paths.BaseDirectory, chosen);
            var stored = !Path.IsPathRooted(rel) && !rel.StartsWith("..", StringComparison.Ordinal) ? rel : chosen;
            ProjectDirInput.Text = stored;
        }
    }

    private void OnProjectDirChanged(object sender, TextChangedEventArgs e)
    {
        if (_suppressEvents) return;
        _activeProfile = _activeProfile with { ProjectDir = ProjectDirInput.Text.Trim() };
        RefreshProjectInspection();
        PersistActiveProfile();
    }

    private void RefreshProjectInspection()
    {
        var resolved = _paths.ResolveProjectDirectory(_activeProfile.ProjectDir);
        var info = ProjectInspector.Inspect(resolved);
        if (info.Exists && info.ValidJson)
        {
            var label = string.IsNullOrWhiteSpace(info.Name) ? info.ProjectId ?? Path.GetFileName(resolved) : info.Name;
            ProjectMetaText.Text = $"{label} · {info.ScreenCount} 画面 · {info.TagCount} 点位 · 结构正常";
            ProjectMetaText.Foreground = (Brush)FindResource("TextMutedBrush");
        }
        else
        {
            ProjectMetaText.Text = info.ErrorMessage ?? "无效的工程目录";
            ProjectMetaText.Foreground = (Brush)FindResource("StatusRedTextBrush");
        }
    }

    private void OnToggleAdvancedClick(object sender, RoutedEventArgs e)
    {
        var open = AdvancedPathsPanel.Visibility != Visibility.Visible;
        AdvancedPathsPanel.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
        AdvancedChevron.Data = Geometry.Parse(open ? "M4,6 L8,10 L12,6" : "M6,4 L10,8 L6,12");
    }

    private void OnAdvancedPathChanged(object sender, TextChangedEventArgs e)
    {
        if (_suppressEvents) return;
        _activeProfile = _activeProfile with
        {
            ManifestsPath = ManifestsPathInput.Text.Trim(),
            DbPath = DbPathInput.Text.Trim(),
            AiConfigPath = AiConfigPathInput.Text.Trim(),
            WebRootPath = WebRootPathInput.Text.Trim(),
        };
        PersistActiveProfile();
    }

    private void OnBindScopeChanged(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        var next = BindLanRadio.IsChecked == true
            ? BindScope.Lan
            : BindCustomRadio.IsChecked == true
                ? BindScope.Custom
                : BindScope.Localhost;

        _activeProfile = _activeProfile with { BindScope = next };
        UpdateBindScopeVisibility();
        RefreshPortProbe();
        PersistActiveProfile();
    }

    private void UpdateBindScopeVisibility()
    {
        var custom = _activeProfile.BindScope == BindScope.Custom;
        PortRow.Visibility = custom ? Visibility.Collapsed : Visibility.Visible;
        CustomUrlsRow.Visibility = custom ? Visibility.Visible : Visibility.Collapsed;
    }

    private void OnPortChanged(object sender, TextChangedEventArgs e)
    {
        if (_suppressEvents) return;
        if (int.TryParse(PortInput.Text.Trim(), out var port) && port is >= 1 and <= 65535)
        {
            _activeProfile = _activeProfile with { Port = port };
            RefreshPortProbe();
            PersistActiveProfile();
        }
        else
        {
            PortStatusText.Text = "需为 1–65535";
            PortStatusText.Foreground = (Brush)FindResource("StatusRedTextBrush");
        }
    }

    private void RefreshPortProbe()
    {
        if (_activeProfile.BindScope == BindScope.Custom) return;

        var runningPort = _host.Status.State == ServerRunState.Running && _host.Status.EffectiveUrls is not null
            ? PortProbe.ExtractPrimaryPort(_host.Status.EffectiveUrls)
            : null;

        if (runningPort == _activeProfile.Port)
        {
            PortStatusText.Text = "当前服务监听中";
            PortStatusText.Foreground = (Brush)FindResource("StatusGreenTextBrush");
            return;
        }

        var probe = PortProbe.Check(_activeProfile.Port, _activeProfile.BindScope);
        PortStatusText.Text = probe.Message;
        PortStatusText.Foreground = probe.Kind switch
        {
            PortStatusKind.Available => (Brush)FindResource("StatusGreenTextBrush"),
            PortStatusKind.InUse => (Brush)FindResource("StatusAmberTextBrush"),
            _ => (Brush)FindResource("StatusRedTextBrush"),
        };
    }

    private void OnCustomUrlsChanged(object sender, TextChangedEventArgs e)
    {
        if (_suppressEvents) return;
        var raw = CustomUrlsInput.Text.Trim();
        _activeProfile = _activeProfile with { CustomUrls = raw };
        var check = TargetAddressValidator.ValidateUrls(raw);
        CustomUrlsHint.Text = check.Valid
            ? "多个地址用英文分号分隔（例如 http://127.0.0.1:5179）"
            : check.Error!;
        CustomUrlsHint.Foreground = (Brush)FindResource(check.Valid ? "TextMutedBrush" : "StatusRedTextBrush");
        PersistActiveProfile();
    }

    private void OnAutoOpenChanged(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        _activeProfile = _activeProfile with { AutoOpenBrowser = AutoOpenBrowserSwitch.IsChecked == true };
        PersistActiveProfile();
    }

    private void OnModeChanged(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        var mode = ModeProdRadio.IsChecked == true ? ServerMode.Production : ServerMode.Dev;
        _activeProfile = _activeProfile with { Mode = mode };
        UpdateModeVisibility();
        PersistActiveProfile();
    }

    private void UpdateModeVisibility()
    {
        var isProd = _activeProfile.Mode == ServerMode.Production;
        ReadAuthSection.Visibility = isProd ? Visibility.Visible : Visibility.Collapsed;
        ModeDescriptionText.Text = isProd
            ? "锁定所有组态编辑与 AI 接口，启动前强制全量校验"
            : "允许登录工程师编辑画面、点表与使用 AI 助手";
    }

    private void OnReadAuthChanged(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        _activeProfile = _activeProfile with { RequireAuthForRead = ReadAuthSwitch.IsChecked == true };
        PersistActiveProfile();
    }

    private void UpdateCloseActionRadios()
    {
        _suppressEvents = true;
        try
        {
            CloseAskRadio.IsChecked = _settings.CloseAction == CloseWindowAction.Ask;
            CloseTrayRadio.IsChecked = _settings.CloseAction == CloseWindowAction.MinimizeToTray;
            CloseExitRadio.IsChecked = _settings.CloseAction == CloseWindowAction.StopAndExit;
        }
        finally
        {
            _suppressEvents = false;
        }
    }

    private void OnCloseActionChanged(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        var action = CloseTrayRadio.IsChecked == true
            ? CloseWindowAction.MinimizeToTray
            : CloseExitRadio.IsChecked == true
                ? CloseWindowAction.StopAndExit
                : CloseWindowAction.Ask;
        _settings = _settings with { CloseAction = action };
        SaveSettingsSafe();
    }

    // ─── Devices & Live Control Handlers ───
    private void OnLiveWriteSwitchClick(object sender, RoutedEventArgs e)
    {
        if (_suppressEvents) return;
        var wantsEnable = LiveWriteSwitch.IsChecked == true;
        if (wantsEnable)
        {
            var dlg = new ConfirmLiveWriteDialog { Owner = this };
            if (dlg.ShowDialog() != true)
            {
                _suppressEvents = true;
                LiveWriteSwitch.IsChecked = false;
                _suppressEvents = false;
                return;
            }
        }

        _activeProfile = _activeProfile with { AllowLiveControl = wantsEnable };
        LiveWriteArmedNotice.Visibility = wantsEnable ? Visibility.Visible : Visibility.Collapsed;
        PersistActiveProfile();
    }

    private void OnProtocolTabChanged(object sender, RoutedEventArgs e)
    {
        if (TargetListPanel is null) return;
        _activeProtocol = ProtoModbusRadio.IsChecked == true
            ? TargetProtocol.ModbusTcp
            : ProtoAdsRadio.IsChecked == true
                ? TargetProtocol.Ads
                : TargetProtocol.S7;
        UpdateTargetPlaceholderHint();
        RenderTargetList();
    }

    private void UpdateTargetPlaceholderHint()
    {
        TargetInputHint.Foreground = (Brush)FindResource("TextMutedBrush");
        TargetInputHint.Text = _activeProtocol switch
        {
            TargetProtocol.ModbusTcp => "格式：IP:端口，例如 192.168.1.20:502（未列入白名单的控制器将拒绝连接）",
            TargetProtocol.Ads => "格式：AmsNetId:端口，例如 192.168.1.10.1.1:851 或 local:851",
            _ => "格式：IP:端口，例如 192.168.10.10:102（未列入白名单的控制器将拒绝连接）",
        };
    }

    private List<string> ActiveTargetList() => _activeProtocol switch
    {
        TargetProtocol.ModbusTcp => _activeProfile.ModbusTargets,
        TargetProtocol.Ads => _activeProfile.AdsTargets,
        _ => _activeProfile.S7Targets,
    };

    private void OnNewTargetKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            OnAddTargetClick(sender, new RoutedEventArgs());
        }
    }

    private void OnAddTargetClick(object sender, RoutedEventArgs e)
    {
        var raw = NewTargetInput.Text;
        var res = _activeProtocol == TargetProtocol.Ads
            ? TargetAddressValidator.ValidateAdsTarget(raw, out var norm)
            : TargetAddressValidator.ValidateTcpTarget(raw, out norm);

        if (!res.Valid)
        {
            TargetInputHint.Text = res.Error!;
            TargetInputHint.Foreground = (Brush)FindResource("StatusRedTextBrush");
            return;
        }

        var list = ActiveTargetList();
        if (!list.Contains(norm, StringComparer.OrdinalIgnoreCase))
        {
            list.Add(norm);
            PersistActiveProfile();
        }

        NewTargetInput.Text = "";
        UpdateTargetPlaceholderHint();
        RenderTargetList();
    }

    private void OnSuggestTargetsClick(object sender, RoutedEventArgs e)
    {
        var resolved = _paths.ResolveProjectDirectory(_activeProfile.ProjectDir);
        var info = ProjectInspector.Inspect(resolved);

        var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var t in _activeProfile.S7Targets) existing.Add($"{TargetProtocol.S7}:{t}");
        foreach (var t in _activeProfile.ModbusTargets) existing.Add($"{TargetProtocol.ModbusTcp}:{t}");
        foreach (var t in _activeProfile.AdsTargets) existing.Add($"{TargetProtocol.Ads}:{t}");

        var dlg = new SuggestedTargetsDialog(info.SuggestedTargets, existing) { Owner = this };
        if (dlg.ShowDialog() != true || dlg.SelectedTargets.Count == 0) return;

        foreach (var item in dlg.SelectedTargets)
        {
            var list = item.Protocol switch
            {
                TargetProtocol.ModbusTcp => _activeProfile.ModbusTargets,
                TargetProtocol.Ads => _activeProfile.AdsTargets,
                _ => _activeProfile.S7Targets,
            };
            if (!list.Contains(item.Address, StringComparer.OrdinalIgnoreCase))
                list.Add(item.Address);
        }

        PersistActiveProfile();
        RenderTargetList();
    }

    private void RenderTargetList()
    {
        TargetListPanel.Children.Clear();
        var list = ActiveTargetList();

        if (list.Count == 0)
        {
            TargetListPanel.Children.Add(new TextBlock
            {
                Text = "当前协议未放行任何设备地址，默认拒绝外部控制器连接。",
                FontSize = 12,
                Foreground = (Brush)FindResource("TextMutedBrush"),
                Margin = new Thickness(16, 14, 16, 16),
            });
            return;
        }

        var tagLabel = _activeProtocol switch
        {
            TargetProtocol.ModbusTcp => "Modbus TCP",
            TargetProtocol.Ads => "TwinCAT ADS",
            _ => "西门子 S7",
        };

        for (var i = 0; i < list.Count; i++)
        {
            if (i > 0)
                TargetListPanel.Children.Add(new Border { Style = (Style)FindResource("InsetDividerStyle") });

            var addr = list[i];
            var row = new Grid { Margin = new Thickness(16, 9, 12, 9) };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var addrText = new TextBlock
            {
                Text = addr,
                FontFamily = (FontFamily)FindResource("MonoFont"),
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Foreground = (Brush)FindResource("TextPrimaryBrush"),
                VerticalAlignment = VerticalAlignment.Center,
            };
            Typography.SetNumeralAlignment(addrText, FontNumeralAlignment.Tabular);
            left.Children.Add(addrText);

            var badge = new Border
            {
                Margin = new Thickness(8, 0, 0, 0),
                Padding = new Thickness(6, 2, 6, 2),
                CornerRadius = new CornerRadius(5),
                Background = (Brush)FindResource("SurfaceSecondaryBrush"),
                Child = new TextBlock
                {
                    Text = tagLabel,
                    FontSize = 11,
                    Foreground = (Brush)FindResource("TextMutedBrush"),
                },
            };
            left.Children.Add(badge);
            Grid.SetColumn(left, 0);
            row.Children.Add(left);

            var removeBtn = new Button
            {
                Style = (Style)FindResource("GhostButtonStyle"),
                Width = 28,
                Height = 28,
                Padding = new Thickness(0),
                HorizontalContentAlignment = HorizontalAlignment.Center,
                ToolTip = $"移除 {addr}",
                Content = new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse("M4,4 L12,12 M12,4 L4,12"),
                    Width = 11,
                    Height = 11,
                    Stretch = Stretch.Uniform,
                    Stroke = (Brush)FindResource("TextMutedBrush"),
                    StrokeThickness = 1.5,
                    StrokeStartLineCap = PenLineCap.Round,
                    StrokeEndLineCap = PenLineCap.Round,
                },
            };
            removeBtn.Click += (_, _) =>
            {
                list.Remove(addr);
                PersistActiveProfile();
                RenderTargetList();
            };
            Grid.SetColumn(removeBtn, 1);
            row.Children.Add(removeBtn);

            TargetListPanel.Children.Add(row);
        }
    }

    // ─── Service Lifecycle Controls ───
    private async void OnStartClick(object sender, RoutedEventArgs e) => await StartServerAsync();
    private async void OnRestartClick(object sender, RoutedEventArgs e) => await RestartServerAsync();
    private async void OnStopClick(object sender, RoutedEventArgs e) => await _host.StopAsync();
    private void OnOpenBrowserClick(object sender, RoutedEventArgs e) => OpenActiveBrowser();

    private async Task StartServerAsync()
    {
        ErrorBanner.Visibility = Visibility.Collapsed;
        var ok = await _host.StartAsync(_activeProfile);
        if (ok && _activeProfile.AutoOpenBrowser && !_startupOptions.StartMinimized)
            OpenActiveBrowser();
    }

    private async Task RestartServerAsync()
    {
        ErrorBanner.Visibility = Visibility.Collapsed;
        await _host.StartAsync(_activeProfile);
    }

    private void OpenActiveBrowser()
    {
        var url = _host.Status.BrowserUrl ?? _activeProfile.BrowserUrl;
        if (string.IsNullOrWhiteSpace(url)) return;
        try
        {
            Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
        }
        catch (Exception ex)
        {
            ErrorBannerText.Text = $"无法打开系统浏览器：{ex.Message}";
            ErrorBanner.Visibility = Visibility.Visible;
        }
    }

    private async void OnCopyUrlClick(object sender, MouseButtonEventArgs e)
    {
        try
        {
            System.Windows.Clipboard.SetText(HeroUrlText.Text);
            CopiedHint.Visibility = Visibility.Visible;
            await Task.Delay(1500);
            CopiedHint.Visibility = Visibility.Collapsed;
        }
        catch { }
    }

    private void HandleHostStatusChanged(ServerStatusSnapshot status)
    {
        _tray.UpdateStatus(status);
        RenderProfileSidebar();
        RefreshHeroAndDirtyState();
        RefreshPortProbe();
    }

    private void RefreshHeroAndDirtyState()
    {
        var status = _host.Status;
        var isRunningThis = status.State is ServerRunState.Running or ServerRunState.Starting or ServerRunState.Stopping;

        HeroProfileName.Text = _activeProfile.Name;
        var displayUrl = isRunningThis && !string.IsNullOrWhiteSpace(status.EffectiveUrls)
            ? status.EffectiveUrls
            : _activeProfile.EffectiveUrls;
        HeroUrlText.Text = displayUrl;

        var modeText = (isRunningThis && status.RunningMode is { } rm ? rm : _activeProfile.Mode) == ServerMode.Production
            ? "生产模式"
            : "开发模式";
        var pidSuffix = status.ProcessId is { } pid && status.State == ServerRunState.Running ? $"  ·  PID {pid}" : "";
        HeroMetaText.Text = $"  ·  {modeText}{pidSuffix}";

        var armed = isRunningThis ? status.RunningLiveControl : _activeProfile.AllowLiveControl;
        ArmedBadge.Visibility = armed ? Visibility.Visible : Visibility.Collapsed;

        switch (status.State)
        {
            case ServerRunState.Running:
                StatusPill.Background = (Brush)FindResource("StatusGreenBgBrush");
                StatusDot.Fill = (Brush)FindResource("StatusGreenDotBrush");
                StatusDot.StrokeThickness = 0;
                StatusLabel.Text = "运行中";
                StatusLabel.Foreground = (Brush)FindResource("StatusGreenTextBrush");
                StartBtn.Visibility = Visibility.Collapsed;
                OpenBrowserBtn.Visibility = Visibility.Visible;
                RestartBtn.Visibility = Visibility.Visible;
                RestartBtn.IsEnabled = true;
                StopBtn.Visibility = Visibility.Visible;
                StopBtn.IsEnabled = true;
                ErrorBanner.Visibility = Visibility.Collapsed;
                break;

            case ServerRunState.Starting:
                StatusPill.Background = (Brush)FindResource("AccentSoftBgBrush");
                StatusDot.Fill = (Brush)FindResource("AccentBrush");
                StatusDot.StrokeThickness = 0;
                StatusLabel.Text = "启动中…";
                StatusLabel.Foreground = (Brush)FindResource("AccentTextBrush");
                StartBtn.Visibility = Visibility.Collapsed;
                OpenBrowserBtn.Visibility = Visibility.Collapsed;
                RestartBtn.Visibility = Visibility.Collapsed;
                StopBtn.Visibility = Visibility.Visible;
                StopBtn.IsEnabled = true;
                ErrorBanner.Visibility = Visibility.Collapsed;
                break;

            case ServerRunState.Stopping:
                StatusPill.Background = (Brush)FindResource("SurfaceSecondaryBrush");
                StatusDot.Fill = Brushes.Transparent;
                StatusDot.Stroke = (Brush)FindResource("TextSecondaryBrush");
                StatusDot.StrokeThickness = 1.5;
                StatusLabel.Text = "正在停止…";
                StatusLabel.Foreground = (Brush)FindResource("TextSecondaryBrush");
                StartBtn.Visibility = Visibility.Collapsed;
                OpenBrowserBtn.Visibility = Visibility.Collapsed;
                RestartBtn.Visibility = Visibility.Collapsed;
                StopBtn.Visibility = Visibility.Visible;
                StopBtn.IsEnabled = false;
                break;

            case ServerRunState.Failed:
                StatusPill.Background = (Brush)FindResource("StatusRedBgBrush");
                StatusDot.Fill = (Brush)FindResource("StatusRedTextBrush");
                StatusDot.StrokeThickness = 0;
                StatusLabel.Text = "启动失败";
                StatusLabel.Foreground = (Brush)FindResource("StatusRedTextBrush");
                StartBtn.Visibility = Visibility.Visible;
                StartBtn.IsEnabled = true;
                OpenBrowserBtn.Visibility = Visibility.Collapsed;
                RestartBtn.Visibility = Visibility.Collapsed;
                StopBtn.Visibility = Visibility.Collapsed;
                if (!string.IsNullOrWhiteSpace(status.FailureSummary))
                {
                    ErrorBannerText.Text = status.FailureSummary;
                    ErrorBanner.Visibility = Visibility.Visible;
                }
                break;

            default:
                StatusPill.Background = (Brush)FindResource("SurfaceSecondaryBrush");
                StatusDot.Fill = Brushes.Transparent;
                StatusDot.Stroke = (Brush)FindResource("TextSecondaryBrush");
                StatusDot.StrokeThickness = 1.5;
                StatusLabel.Text = "已停止";
                StatusLabel.Foreground = (Brush)FindResource("TextSecondaryBrush");
                StartBtn.Visibility = Visibility.Visible;
                StartBtn.IsEnabled = true;
                OpenBrowserBtn.Visibility = Visibility.Collapsed;
                RestartBtn.Visibility = Visibility.Collapsed;
                StopBtn.Visibility = Visibility.Collapsed;
                break;
        }

        // Pending changes banner if server is running and active profile or settings differ
        var dirty = status.State == ServerRunState.Running &&
                    (_host.RunningProfile is null ||
                     _host.RunningProfile.Id != _activeProfile.Id ||
                     !_host.RunningProfile.ConfigEquals(_activeProfile));
        DirtyBanner.Visibility = dirty ? Visibility.Visible : Visibility.Collapsed;
    }

    // ─── Logs View ───
    private void AppendLogRow(ServerLogEntry entry)
    {
        if (!MatchesLogFilter(entry)) return;
        _visibleLogs.Add(ToRowView(entry));
        if (_visibleLogs.Count > 1500)
            _visibleLogs.RemoveAt(0);
        if (_visibleLogs.Count > 0)
            LogListBox.ScrollIntoView(_visibleLogs[^1]);
    }

    private void RebuildVisibleLogs()
    {
        _visibleLogs.Clear();
        foreach (var entry in _logBuffer.Snapshot())
        {
            if (MatchesLogFilter(entry))
                _visibleLogs.Add(ToRowView(entry));
        }
        if (_visibleLogs.Count > 0)
            LogListBox.ScrollIntoView(_visibleLogs[^1]);
    }

    private bool MatchesLogFilter(ServerLogEntry entry)
    {
        if (LogWarnRadio?.IsChecked == true && entry.Severity == LogSeverity.Info)
            return false;
        var query = LogSearchInput?.Text?.Trim();
        if (!string.IsNullOrEmpty(query) &&
            !entry.Message.Contains(query, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        return true;
    }

    private LogRowView ToRowView(ServerLogEntry entry)
    {
        var brushKey = entry.Severity switch
        {
            LogSeverity.Error => "StatusRedTextBrush",
            LogSeverity.Warning => "StatusAmberTextBrush",
            _ => "AccentTextBrush",
        };
        return new(entry.TimeText, entry.LevelTag, entry.Message, entry.Severity, (Brush)FindResource(brushKey));
    }

    private void OnLogFilterChanged(object sender, RoutedEventArgs e)
    {
        if (LogListBox is not null) RebuildVisibleLogs();
    }

    private void OnLogSearchChanged(object sender, TextChangedEventArgs e) => RebuildVisibleLogs();

    private void OnCopyLogsClick(object sender, RoutedEventArgs e)
    {
        var lines = _visibleLogs.Select(l => $"{l.TimeText} [{l.LevelTag}] {l.Message}");
        try { System.Windows.Clipboard.SetText(string.Join(Environment.NewLine, lines)); }
        catch { }
    }

    private void OnClearLogsClick(object sender, RoutedEventArgs e)
    {
        _logBuffer.Clear();
        _visibleLogs.Clear();
    }

    private void OnOpenLogsDirClick(object sender, RoutedEventArgs e)
    {
        Directory.CreateDirectory(_paths.LogsDirectory);
        try { Process.Start(new ProcessStartInfo { FileName = _paths.LogsDirectory, UseShellExecute = true }); }
        catch { }
    }

    // ─── Window Close & Tray Lifecycle ───
    protected override async void OnClosing(CancelEventArgs e)
    {
        if (_forceExit)
        {
            base.OnClosing(e);
            return;
        }

        var isActive = _host.Status.State is ServerRunState.Running or ServerRunState.Starting;
        if (!isActive)
        {
            e.Cancel = true;
            await ForceShutdownAsync();
            return;
        }

        e.Cancel = true;

        var action = _settings.CloseAction;
        if (action == CloseWindowAction.Ask)
        {
            var dlg = new CloseRunningDialog { Owner = this };
            if (dlg.ShowDialog() != true || dlg.SelectedAction is null)
                return;

            action = dlg.SelectedAction.Value;
            if (dlg.RememberChoice)
            {
                _settings = _settings with { CloseAction = action };
                SaveSettingsSafe();
                UpdateCloseActionRadios();
            }
        }

        if (action == CloseWindowAction.MinimizeToTray)
        {
            Hide();
            _tray.ShowMinimizedBalloon(_host.Status.BrowserUrl);
        }
        else
        {
            await ForceShutdownAsync();
        }
    }

    private void RestoreFromTray()
    {
        Show();
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;
        Activate();
    }

    private async Task ForceShutdownAsync()
    {
        _forceExit = true;
        await _host.StopAsync();
        _host.Dispose();
        _tray.Dispose();
        System.Windows.Application.Current.Shutdown();
    }
}
