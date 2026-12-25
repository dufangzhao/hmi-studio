using System.Text.Json;

namespace Hmi.Launcher.Core;

public enum TargetProtocol
{
    S7,
    ModbusTcp,
    Ads,
}

public sealed record SuggestedDeviceTarget(
    TargetProtocol Protocol,
    string Address,
    string DeviceId,
    string Description);

public sealed record ProjectSummary(
    bool Exists,
    bool ValidJson,
    string? ProjectId,
    string? Name,
    string? DataSourceMode,
    int ScreenCount,
    int TagCount,
    IReadOnlyList<SuggestedDeviceTarget> SuggestedTargets,
    string? ErrorMessage = null);

public static class ProjectInspector
{
    public static ProjectSummary Inspect(string directory)
    {
        if (string.IsNullOrWhiteSpace(directory) || !Directory.Exists(directory))
            return new(false, false, null, null, null, 0, 0, [], "目录不存在");

        var projectFile = Path.Combine(directory, "project.json");
        if (!File.Exists(projectFile))
            return new(false, false, null, null, null, 0, 0, [], "缺少 project.json");

        try
        {
            using var projDoc = JsonDocument.Parse(File.ReadAllText(projectFile));
            var root = projDoc.RootElement;
            var id = TryGetString(root, "id");
            var name = TryGetString(root, "name");
            var dataSourceMode = TryGetString(root, "dataSourceMode");
            var screens = root.TryGetProperty("screens", out var sArr) && sArr.ValueKind == JsonValueKind.Array
                ? sArr.GetArrayLength()
                : 0;

            var (tagCount, suggested) = ReadTagsMetadata(Path.Combine(directory, "tags.json"));
            return new(true, true, id, name, dataSourceMode, screens, tagCount, suggested);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return new(true, false, null, null, null, 0, 0, [], $"project.json 解析失败：{ex.Message}");
        }
    }

    private static (int TagCount, List<SuggestedDeviceTarget> Targets) ReadTagsMetadata(string tagsFile)
    {
        var targets = new List<SuggestedDeviceTarget>();
        if (!File.Exists(tagsFile))
            return (0, targets);

        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(tagsFile));
            var root = doc.RootElement;
            var tagCount = root.TryGetProperty("tags", out var tArr) && tArr.ValueKind == JsonValueKind.Array
                ? tArr.GetArrayLength()
                : 0;

            if (root.TryGetProperty("devices", out var devices) && devices.ValueKind == JsonValueKind.Array)
            {
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var dev in devices.EnumerateArray())
                {
                    if (dev.ValueKind != JsonValueKind.Object) continue;
                    var devId = TryGetString(dev, "id") ?? "device";
                    var protocol = (TryGetString(dev, "protocol") ?? "").ToLowerInvariant();

                    if (protocol == "s7" && dev.TryGetProperty("s7", out var s7) && s7.ValueKind == JsonValueKind.Object)
                    {
                        var host = TryGetString(s7, "host");
                        var port = TryGetInt(s7, "port") ?? 102;
                        var cpu = TryGetString(s7, "cpu") ?? "S7";
                        if (!string.IsNullOrWhiteSpace(host) &&
                            TargetAddressValidator.ValidateTcpTarget($"{host}:{port}", out var norm).Valid &&
                            seen.Add($"s7:{norm}"))
                        {
                            targets.Add(new(TargetProtocol.S7, norm, devId, $"{cpu} · 设备 {devId}"));
                        }
                    }
                    else if (protocol is "modbus" or "modbus-tcp" &&
                             dev.TryGetProperty("modbusTcp", out var mb) && mb.ValueKind == JsonValueKind.Object)
                    {
                        var host = TryGetString(mb, "host");
                        var port = TryGetInt(mb, "port") ?? 502;
                        if (!string.IsNullOrWhiteSpace(host) &&
                            TargetAddressValidator.ValidateTcpTarget($"{host}:{port}", out var norm).Valid &&
                            seen.Add($"mb:{norm}"))
                        {
                            targets.Add(new(TargetProtocol.ModbusTcp, norm, devId, $"Modbus TCP · 设备 {devId}"));
                        }
                    }
                    else if (protocol == "ads" && dev.TryGetProperty("ads", out var ads) && ads.ValueKind == JsonValueKind.Object)
                    {
                        var netId = TryGetString(ads, "amsNetId");
                        var port = TryGetInt(ads, "amsPort") ?? 851;
                        if (!string.IsNullOrWhiteSpace(netId) &&
                            TargetAddressValidator.ValidateAdsTarget($"{netId}:{port}", out var norm).Valid &&
                            seen.Add($"ads:{norm}"))
                        {
                            targets.Add(new(TargetProtocol.Ads, norm, devId, $"TwinCAT ADS · 设备 {devId}"));
                        }
                    }
                }
            }

            return (tagCount, targets);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return (0, targets);
        }
    }

    private static string? TryGetString(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var prop) && prop.ValueKind == JsonValueKind.String
            ? prop.GetString()
            : null;

    private static int? TryGetInt(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var prop) && prop.ValueKind == JsonValueKind.Number && prop.TryGetInt32(out var val)
            ? val
            : null;
}
