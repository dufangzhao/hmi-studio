using System.Text.Json;
using System.Text.Json.Serialization;

namespace Hmi.Launcher.Core;

public sealed class ProfileStore(string filePath)
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public string FilePath { get; } = filePath;

    public LauncherSettings Load(string? defaultProjectDir = null)
    {
        if (!File.Exists(FilePath))
            return CreateInitial(defaultProjectDir);

        try
        {
            var raw = File.ReadAllText(FilePath);
            var parsed = JsonSerializer.Deserialize<LauncherSettings>(raw, JsonOptions);
            if (parsed is null || parsed.Profiles is not { Count: > 0 })
                return CreateInitial(defaultProjectDir);

            var cleanProfiles = new List<LauncherProfile>(parsed.Profiles.Count);
            var seenIds = new HashSet<string>(StringComparer.Ordinal);
            foreach (var p in parsed.Profiles)
            {
                if (p is null) continue;
                var id = string.IsNullOrWhiteSpace(p.Id) || !seenIds.Add(p.Id)
                    ? Guid.NewGuid().ToString("N")[..12]
                    : p.Id.Trim();
                seenIds.Add(id);
                cleanProfiles.Add(p with
                {
                    Id = id,
                    Name = string.IsNullOrWhiteSpace(p.Name) ? "未命名配置档" : p.Name.Trim(),
                    Port = p.Port is >= 1 and <= 65535 ? p.Port : 5179,
                    S7Targets = p.S7Targets ?? [],
                    ModbusTargets = p.ModbusTargets ?? [],
                    AdsTargets = p.AdsTargets ?? [],
                });
            }

            if (cleanProfiles.Count == 0)
                return CreateInitial(defaultProjectDir);

            var activeId = cleanProfiles.Any(p => p.Id == parsed.ActiveProfileId)
                ? parsed.ActiveProfileId
                : cleanProfiles[0].Id;

            return parsed with
            {
                ActiveProfileId = activeId,
                Profiles = cleanProfiles,
            };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            return CreateInitial(defaultProjectDir);
        }
    }

    public void Save(LauncherSettings settings)
    {
        var dir = Path.GetDirectoryName(FilePath);
        if (!string.IsNullOrWhiteSpace(dir))
            Directory.CreateDirectory(dir);

        var json = JsonSerializer.Serialize(settings, JsonOptions);
        var tmp = $"{FilePath}.{Guid.NewGuid():N}.tmp";
        try
        {
            File.WriteAllText(tmp, json);
            if (File.Exists(FilePath))
                File.Replace(tmp, FilePath, null);
            else
                File.Move(tmp, FilePath);
        }
        finally
        {
            if (File.Exists(tmp))
            {
                try { File.Delete(tmp); } catch (IOException) { }
            }
        }
    }

    private static LauncherSettings CreateInitial(string? defaultProjectDir)
    {
        var def = LauncherProfile.CreateDefault(defaultProjectDir);
        return new LauncherSettings
        {
            ActiveProfileId = def.Id,
            CloseAction = CloseWindowAction.Ask,
            Profiles = [def],
        };
    }
}
