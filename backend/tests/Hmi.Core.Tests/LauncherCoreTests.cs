using System.Net;
using System.Net.Sockets;
using Hmi.Launcher.Core;

namespace Hmi.Core.Tests;

public sealed class LauncherCoreTests
{
    private static string CreateTempDir()
    {
        var path = Path.Combine(AppContext.BaseDirectory, $"hmi-launcher-test-{Guid.NewGuid():N}");
        Directory.CreateDirectory(path);
        return path;
    }

    [Fact]
    public void ServerCommandBuilderAlwaysEmitsExplicitSecurityOverrides()
    {
        var root = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "wwwroot"));
            File.WriteAllText(Path.Combine(root, "wwwroot", "index.html"), "<!doctype html>");
            Directory.CreateDirectory(Path.Combine(root, "schemas"));
            File.WriteAllText(Path.Combine(root, "schemas", "widget-manifests.bundle.json"), "{}");
            Directory.CreateDirectory(Path.Combine(root, "projects", "blank"));
            File.WriteAllText(Path.Combine(root, "projects", "blank", "project.json"), """{"id":"blank","name":"空白工程","screens":[]}""");

            var paths = new LauncherRuntimePaths(root, Path.Combine(root, "data"));
            var profile = LauncherProfile.CreateDefault() with
            {
                Mode = ServerMode.Dev,
                Port = 5199,
                BindScope = BindScope.Localhost,
                AllowLiveControl = false,
                RequireAuthForRead = true, // Should be forced false in dev mode
                S7Targets = [],
                ModbusTargets = [],
                AdsTargets = [],
            };

            var built = ServerCommandBuilder.Build(profile, paths);

            Assert.Equal("--serve", built.Arguments[0]);
            Assert.Contains("--urls=http://127.0.0.1:5199", built.Arguments);
            Assert.Contains("--HMI_MODE=dev", built.Arguments);
            Assert.Contains("--HMI_REQUIRE_AUTH_FOR_READ=false", built.Arguments);
            Assert.Contains("--HMI_ALLOW_LIVE_CONTROL=false", built.Arguments);
            Assert.Contains("--HMI_S7_TARGETS=", built.Arguments);
            Assert.Contains("--HMI_MODBUS_TCP_TARGETS=", built.Arguments);
            Assert.Contains("--HMI_ADS_TARGETS=", built.Arguments);
            Assert.Contains("--Logging:EventLog:LogLevel:Default=None", built.Arguments);
            Assert.Equal("http://127.0.0.1:5199/", built.BrowserUrl);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void ServerCommandBuilderBuildsProductionAndDeduplicatedTargets()
    {
        var root = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "projects", "blank"));
            File.WriteAllText(Path.Combine(root, "projects", "blank", "project.json"), """{"id":"blank","name":"空白工程","screens":[]}""");

            var paths = new LauncherRuntimePaths(root, Path.Combine(root, "data"));
            var profile = LauncherProfile.CreateDefault() with
            {
                Mode = ServerMode.Production,
                BindScope = BindScope.Lan,
                Port = 5180,
                RequireAuthForRead = true,
                AllowLiveControl = true,
                S7Targets = ["192.168.10.10:102", "192.168.10.10:102", " 192.168.10.11:102 "],
                ModbusTargets = ["192.168.1.20:502"],
                AdsTargets = ["192.168.1.30.1.1:851"],
            };

            var built = ServerCommandBuilder.Build(profile, paths);

            Assert.Contains("--urls=http://0.0.0.0:5180", built.Arguments);
            Assert.Contains("--HMI_MODE=production", built.Arguments);
            Assert.Contains("--HMI_REQUIRE_AUTH_FOR_READ=true", built.Arguments);
            Assert.Contains("--HMI_ALLOW_LIVE_CONTROL=true", built.Arguments);
            Assert.Contains("--HMI_S7_TARGETS=192.168.10.10:102,192.168.10.11:102", built.Arguments);
            Assert.Contains("--HMI_MODBUS_TCP_TARGETS=192.168.1.20:502", built.Arguments);
            Assert.Contains("--HMI_ADS_TARGETS=192.168.1.30.1.1:851", built.Arguments);
            Assert.Equal("http://127.0.0.1:5180/", built.BrowserUrl);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void TargetAddressValidatorChecksTcpAndAdsFormats()
    {
        Assert.True(TargetAddressValidator.ValidateTcpTarget(" 192.168.10.10:102 ", out var tcpNorm).Valid);
        Assert.Equal("192.168.10.10:102", tcpNorm);
        Assert.False(TargetAddressValidator.ValidateTcpTarget("0.0.0.0:102", out _).Valid);
        Assert.False(TargetAddressValidator.ValidateTcpTarget("192.168.10.10:70000", out _).Valid);
        Assert.False(TargetAddressValidator.ValidateTcpTarget("not-an-ip:102", out _).Valid);

        Assert.True(TargetAddressValidator.ValidateAdsTarget("192.168.1.10.1.1:851", out var adsNorm).Valid);
        Assert.Equal("192.168.1.10.1.1:851", adsNorm);
        Assert.True(TargetAddressValidator.ValidateAdsTarget("LOCAL:851", out var localNorm).Valid);
        Assert.Equal("local:851", localNorm);
        Assert.False(TargetAddressValidator.ValidateAdsTarget("192.168.1.999.1.1:851", out _).Valid);
    }

    [Fact]
    public void ProfileStoreRoundTripsAndRecoversFromCorruptJson()
    {
        var root = CreateTempDir();
        try
        {
            var store = new ProfileStore(Path.Combine(root, "profiles.json"));
            var initial = store.Load();
            Assert.Single(initial.Profiles);
            Assert.Equal(CloseWindowAction.Ask, initial.CloseAction);

            var second = LauncherProfile.CreateDefault() with
            {
                Id = "prod-site",
                Name = "现场生产",
                Mode = ServerMode.Production,
                Port = 5188,
                RequireAuthForRead = true,
                S7Targets = ["192.168.1.10:102"],
            };
            var saved = initial with
            {
                ActiveProfileId = second.Id,
                CloseAction = CloseWindowAction.MinimizeToTray,
                Profiles = [initial.Profiles[0], second],
            };
            store.Save(saved);

            var reloaded = store.Load();
            Assert.Equal("prod-site", reloaded.ActiveProfileId);
            Assert.Equal(CloseWindowAction.MinimizeToTray, reloaded.CloseAction);
            Assert.Equal(2, reloaded.Profiles.Count);
            Assert.Equal(["192.168.1.10:102"], reloaded.Profiles[1].S7Targets);

            // Corrupt file falls back cleanly to default profile
            File.WriteAllText(store.FilePath, "{broken-json");
            var fallback = store.Load();
            Assert.Single(fallback.Profiles);
            Assert.Equal("default-dev", fallback.ActiveProfileId);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void ProjectInspectorReadsMetadataAndSuggestedDevicesWithoutGrantingPermission()
    {
        var root = CreateTempDir();
        try
        {
            File.WriteAllText(Path.Combine(root, "project.json"), """
                {
                  "id": "demo-site",
                  "name": "测试站点",
                  "dataSourceMode": "live",
                  "screens": [{"id": "s1"}, {"id": "s2"}]
                }
                """);
            File.WriteAllText(Path.Combine(root, "tags.json"), """
                {
                  "devices": [
                    { "id": "plc1", "protocol": "s7", "s7": { "cpu": "S7-1200", "host": "192.168.10.10", "port": 102 } },
                    { "id": "mb1", "protocol": "modbus", "modbusTcp": { "host": "192.168.10.20", "port": 502 } },
                    { "id": "ads1", "protocol": "ads", "ads": { "amsNetId": "192.168.10.30.1.1", "amsPort": 851 } }
                  ],
                  "tags": [{"id":"t1"},{"id":"t2"},{"id":"t3"}]
                }
                """);

            var summary = ProjectInspector.Inspect(root);
            Assert.True(summary.Exists);
            Assert.True(summary.ValidJson);
            Assert.Equal("demo-site", summary.ProjectId);
            Assert.Equal("测试站点", summary.Name);
            Assert.Equal(2, summary.ScreenCount);
            Assert.Equal(3, summary.TagCount);
            Assert.Equal(3, summary.SuggestedTargets.Count);
            Assert.Contains(summary.SuggestedTargets, t => t.Protocol == TargetProtocol.S7 && t.Address == "192.168.10.10:102");
            Assert.Contains(summary.SuggestedTargets, t => t.Protocol == TargetProtocol.ModbusTcp && t.Address == "192.168.10.20:502");
            Assert.Contains(summary.SuggestedTargets, t => t.Protocol == TargetProtocol.Ads && t.Address == "192.168.10.30.1.1:851");
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void PortProbeDetectsOccupiedAndAvailableTcpPorts()
    {
        using var occupied = new TcpListener(IPAddress.Loopback, 0);
        occupied.Start();
        var busyPort = ((IPEndPoint)occupied.LocalEndpoint).Port;

        var busyResult = PortProbe.Check(busyPort, BindScope.Localhost);
        Assert.Equal(PortStatusKind.InUse, busyResult.Kind);

        occupied.Stop();
        var freeResult = PortProbe.Check(busyPort, BindScope.Localhost);
        Assert.Equal(PortStatusKind.Available, freeResult.Kind);
    }

    [Fact]
    public void ServerLogBufferClassifiesAndSummarizesErrors()
    {
        var buffer = new ServerLogBuffer(100);
        buffer.Append("info: Microsoft.Hosting.Lifetime[14] Now listening on: http://127.0.0.1:5179");
        buffer.Append("warn: Hmi.Server.AuthService[0] Development accounts created");
        buffer.Append("fail: System.IO.IOException: Failed to bind to address http://127.0.0.1:5179: address already in use.", isErrorStream: true);

        var snap = buffer.Snapshot();
        Assert.Equal(3, snap.Count);
        Assert.Equal(LogSeverity.Info, snap[0].Severity);
        Assert.Equal(LogSeverity.Warning, snap[1].Severity);
        Assert.Equal(LogSeverity.Error, snap[2].Severity);

        var summary = ServerLogBuffer.SummarizeFailure(snap, 1);
        Assert.Contains("占用", summary);
    }
}
