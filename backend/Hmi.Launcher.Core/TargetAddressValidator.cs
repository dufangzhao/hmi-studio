using System.Net;
using System.Text.RegularExpressions;

namespace Hmi.Launcher.Core;

public sealed record ValidationResult(bool Valid, string? Error = null)
{
    public static readonly ValidationResult Ok = new(true);
    public static ValidationResult Fail(string message) => new(false, message);
}

public static partial class TargetAddressValidator
{
    // Matches IPv4:Port or Hostname:Port for S7 / Modbus TCP
    public static ValidationResult ValidateTcpTarget(string? raw, out string normalized)
    {
        normalized = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(normalized))
            return ValidationResult.Fail("请输入地址，格式为 IP:端口（例如 192.168.10.10:102）。");

        var colon = normalized.LastIndexOf(':');
        if (colon <= 0 || colon == normalized.Length - 1)
            return ValidationResult.Fail("格式需为 IP:端口（例如 192.168.10.10:102）。");

        var hostPart = normalized[..colon].Trim();
        var portPart = normalized[(colon + 1)..].Trim();

        if (!int.TryParse(portPart, out var port) || port is < 1 or > 65535)
            return ValidationResult.Fail("端口必须在 1 到 65535 之间。");

        if (!IPAddress.TryParse(hostPart, out var ip) || ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork)
            return ValidationResult.Fail("主机需为有效的 IPv4 地址（例如 192.168.10.10）。");

        if (ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.Broadcast))
            return ValidationResult.Fail("不能使用 0.0.0.0 或 255.255.255.255 作为设备白名单目标。");

        normalized = $"{ip}:{port}";
        return ValidationResult.Ok;
    }

    // Matches TwinCAT ADS AmsNetId:Port (e.g. 192.168.1.10.1.1:851 or local:851)
    public static ValidationResult ValidateAdsTarget(string? raw, out string normalized)
    {
        normalized = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(normalized))
            return ValidationResult.Fail("请输入 ADS 目标，格式为 AmsNetId:端口（例如 192.168.1.10.1.1:851）。");

        var colon = normalized.LastIndexOf(':');
        if (colon <= 0 || colon == normalized.Length - 1)
            return ValidationResult.Fail("格式需为 AmsNetId:端口（例如 127.0.0.1.1.1:851）。");

        var netId = normalized[..colon].Trim();
        var portPart = normalized[(colon + 1)..].Trim();
        if (!int.TryParse(portPart, out var port) || port is < 1 or > 65535)
            return ValidationResult.Fail("ADS 端口必须在 1 到 65535 之间。");

        if (string.Equals(netId, "local", StringComparison.OrdinalIgnoreCase))
        {
            normalized = $"local:{port}";
            return ValidationResult.Ok;
        }

        if (!AmsNetIdRegex().IsMatch(netId))
            return ValidationResult.Fail("AmsNetId 需为 6 段 0–255 数字（例如 192.168.1.10.1.1）或 local。");

        var octets = netId.Split('.');
        foreach (var o in octets)
        {
            if (!byte.TryParse(o, out _))
                return ValidationResult.Fail("AmsNetId 每段数字需在 0 到 255 之间。");
        }

        normalized = $"{netId}:{port}";
        return ValidationResult.Ok;
    }

    public static ValidationResult ValidateUrls(string? rawUrls)
    {
        if (string.IsNullOrWhiteSpace(rawUrls))
            return ValidationResult.Fail("监听地址不能为空。");

        var parts = rawUrls.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0)
            return ValidationResult.Fail("监听地址不能为空。");

        foreach (var part in parts)
        {
            var probe = part
                .Replace("://*", "://127.0.0.1", StringComparison.OrdinalIgnoreCase)
                .Replace("://+", "://127.0.0.1", StringComparison.OrdinalIgnoreCase);

            if (!Uri.TryCreate(probe, UriKind.Absolute, out var uri) ||
                uri.Scheme is not ("http" or "https") ||
                uri.Port is < 1 or > 65535)
            {
                return ValidationResult.Fail($"监听地址无效：{part}（需以 http:// 或 https:// 开头并包含有效端口）。");
            }
        }

        return ValidationResult.Ok;
    }

    public static ValidationResult ValidateProfile(LauncherProfile profile, LauncherRuntimePaths paths)
    {
        if (string.IsNullOrWhiteSpace(profile.Name))
            return ValidationResult.Fail("配置档名称不能为空。");

        if (profile.BindScope is BindScope.Localhost or BindScope.Lan)
        {
            if (profile.Port is < 1 or > 65535)
                return ValidationResult.Fail("监听端口必须在 1 到 65535 之间。");
        }
        else
        {
            var urlResult = ValidateUrls(profile.CustomUrls);
            if (!urlResult.Valid) return urlResult;
        }

        var resolvedProject = paths.ResolveProjectDirectory(profile.ProjectDir);
        if (!Directory.Exists(resolvedProject))
            return ValidationResult.Fail($"工程目录不存在：{resolvedProject}");

        if (!File.Exists(Path.Combine(resolvedProject, "project.json")))
            return ValidationResult.Fail("所选目录下未找到 project.json，请确认是否为有效的 HMI 工程目录。");

        foreach (var target in profile.S7Targets)
        {
            var r = ValidateTcpTarget(target, out _);
            if (!r.Valid) return ValidationResult.Fail($"西门子 S7 白名单无效（{target}）：{r.Error}");
        }

        foreach (var target in profile.ModbusTargets)
        {
            var r = ValidateTcpTarget(target, out _);
            if (!r.Valid) return ValidationResult.Fail($"Modbus TCP 白名单无效（{target}）：{r.Error}");
        }

        foreach (var target in profile.AdsTargets)
        {
            var r = ValidateAdsTarget(target, out _);
            if (!r.Valid) return ValidationResult.Fail($"倍福 ADS 白名单无效（{target}）：{r.Error}");
        }

        return ValidationResult.Ok;
    }

    [GeneratedRegex(@"^\d{1,3}(\.\d{1,3}){5}$")]
    private static partial Regex AmsNetIdRegex();
}
