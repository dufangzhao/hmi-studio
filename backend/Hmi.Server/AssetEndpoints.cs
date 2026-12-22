using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;
using Microsoft.AspNetCore.StaticFiles;

namespace Hmi.Server;

internal static class AssetEndpoints
{
    private const int MaxAssetBytes = 5 * 1024 * 1024; // 5 MB
    private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"
    };
    private static readonly FileExtensionContentTypeProvider ContentTypes = new();
    private static readonly Regex UnsafeSvgPattern = new(
        @"<\s*script\b|<\s*foreignObject\b|\bon[a-z]+\s*=|javascript\s*:|data\s*:\s*text/html|(?:xlink:)?href\s*=\s*[""']\s*(?:https?:|//)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static void MapAssets(this RouteGroupBuilder api, RouteGroupBuilder reads)
    {
        reads.MapGet("/assets", (ProjectRequest project) =>
        {
            var assetsRoot = Path.Combine(project.Session.Directory, "assets");
            var items = new List<AssetItemDto>();
            if (Directory.Exists(assetsRoot) && !IsReparsePoint(assetsRoot))
            {
                CollectAssets(assetsRoot, "", items);
            }
            items.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Path, b.Path));
            return Results.Ok(new { items });
        });

        api.MapPost("/assets/upload", async (HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            if (!request.HasFormContentType)
                return Results.BadRequest(new { code = "INVALID_UPLOAD", message = "请使用 multipart/form-data 上传图片文件。" });

            IFormCollection form;
            try { form = await ProjectUpload.ReadAsync(request, MaxAssetBytes); }
            catch (InvalidDataException error)
            {
                return Results.BadRequest(new { code = "INVALID_UPLOAD", message = error.Message });
            }

            var file = form.Files.GetFile("file") ?? form.Files.FirstOrDefault();
            if (file is null || file.Length == 0)
                return Results.BadRequest(new { code = "EMPTY_FILE", message = "未选择有效的图片文件。" });
            if (file.Length > MaxAssetBytes)
                return Results.BadRequest(new { code = "FILE_TOO_LARGE", message = "单文件大小不能超过 5 MB。" });

            var rawFileName = Path.GetFileName(file.FileName ?? "").Trim();
            var ext = Path.GetExtension(rawFileName);
            if (string.IsNullOrEmpty(rawFileName) || !AllowedExtensions.Contains(ext))
                return Results.BadRequest(new { code = "UNSUPPORTED_FILE_TYPE", message = "仅支持 PNG、JPG、JPEG、WebP、GIF、SVG 格式。" });

            var folder = form["folder"].ToString().Trim().Trim('/', '\\');
            var overwrite = bool.TryParse(form["overwrite"].ToString(), out var ow) && ow;
            var relative = string.IsNullOrEmpty(folder) ? rawFileName : $"{folder}/{rawFileName}";
            var normalizedRel = relative.Replace('\\', '/');

            var fullPath = ProjectPaths.Asset(project.Session.Directory, normalizedRel);
            if (fullPath is null)
                return Results.BadRequest(new { code = "UNSAFE_PATH", message = "素材路径包含非法字符或越界。" });

            using var ms = new MemoryStream();
            await file.CopyToAsync(ms, request.HttpContext.RequestAborted);
            var bytes = ms.ToArray();
            if (bytes.Length == 0 || bytes.Length > MaxAssetBytes)
                return Results.BadRequest(new { code = "FILE_TOO_LARGE", message = "单文件大小须在 1 字节至 5 MB 之间。" });

            var (valid, errorCode, errorMsg) = ValidateAssetBytes(ext, bytes);
            if (!valid)
                return Results.BadRequest(new { code = errorCode, message = errorMsg });

            if (File.Exists(fullPath) && !overwrite)
                return Results.Conflict(new { code = "ASSET_EXISTS", message = $"素材「{normalizedRel}」已存在，请勾选覆盖或重命名。" });

            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
                var tmpPath = fullPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    await File.WriteAllBytesAsync(tmpPath, bytes, request.HttpContext.RequestAborted);
                    if (File.Exists(fullPath))
                        File.Replace(tmpPath, fullPath, null);
                    else
                        File.Move(tmpPath, fullPath);
                }
                finally
                {
                    if (File.Exists(tmpPath))
                    {
                        try { File.Delete(tmpPath); } catch (IOException) { }
                    }
                }

                await project.Session.AuditAssetAsync(HmiAccess.SaveActor(request.HttpContext), "asset.upload", normalizedRel,
                    before: overwrite ? normalizedRel : "", after: normalizedRel);

                var info = new FileInfo(fullPath);
                var dto = new AssetItemDto(
                    normalizedRel,
                    "/api/assets/" + Uri.EscapeDataString(normalizedRel).Replace("%2F", "/"),
                    info.Length,
                    ContentTypes.TryGetContentType(fullPath, out var ct) ? ct : "application/octet-stream",
                    new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds());
                return Results.Created(dto.Url, new { item = dto });
            }
            catch (AuditWriteException error)
            {
                logger.LogError(error, "Audit failed for asset upload {Asset}.", normalizedRel);
                return Results.Json(new { ok = false, code = "AUDIT_WRITE_FAILED", result = "audit_error", error.RequestId, message = error.Message }, statusCode: 500);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to save uploaded asset {Asset}.", normalizedRel);
                return Results.Json(new { code = "ASSET_WRITE_FAILED", message = "无法保存素材文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);

        api.MapDelete("/assets/{**path}", async (HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            const string prefix = "/api/assets/";
            var rawPath = request.Path.Value ?? "";
            var relative = rawPath.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                ? Uri.UnescapeDataString(rawPath[prefix.Length..]).Replace('\\', '/')
                : "";
            var fullPath = ProjectPaths.Asset(project.Session.Directory, relative);
            if (fullPath is null)
                return Results.BadRequest(new { code = "UNSAFE_PATH", message = "素材路径不安全。" });
            if (!File.Exists(fullPath))
                return Results.NotFound(new { code = "ASSET_NOT_FOUND", message = $"素材「{relative}」不存在。" });

            var force = bool.TryParse(request.Query["force"], out var parsed) && parsed;
            var snapshot = (await project.Session.CaptureAsync()).Project;
            var references = FindAssetReferences(snapshot, relative);
            if (references.Count > 0 && !force)
                return Results.Conflict(new
                {
                    code = "ASSET_IN_USE",
                    message = $"素材「{relative}」正被 {references.Count} 处控件引用，确认强制删除后可继续。",
                    references,
                });

            try
            {
                File.Delete(fullPath);
                await project.Session.AuditAssetAsync(HmiAccess.SaveActor(request.HttpContext), "asset.delete", relative,
                    before: relative, after: "");
                return Results.Ok(new { deletedPath = relative });
            }
            catch (AuditWriteException error)
            {
                logger.LogError(error, "Audit failed for asset delete {Asset}.", relative);
                return Results.Json(new { ok = false, code = "AUDIT_WRITE_FAILED", result = "audit_error", error.RequestId, message = error.Message }, statusCode: 500);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to delete asset {Asset}.", relative);
                return Results.Json(new { code = "ASSET_DELETE_FAILED", message = "无法删除素材文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);
    }

    private static void CollectAssets(string currentDir, string relPrefix, List<AssetItemDto> items)
    {
        foreach (var file in Directory.EnumerateFiles(currentDir))
        {
            if (IsReparsePoint(file)) continue;
            var ext = Path.GetExtension(file);
            if (!AllowedExtensions.Contains(ext)) continue;
            var name = Path.GetFileName(file);
            var rel = string.IsNullOrEmpty(relPrefix) ? name : $"{relPrefix}/{name}";
            var info = new FileInfo(file);
            items.Add(new AssetItemDto(
                rel,
                "/api/assets/" + Uri.EscapeDataString(rel).Replace("%2F", "/"),
                info.Length,
                ContentTypes.TryGetContentType(file, out var ct) ? ct : "application/octet-stream",
                new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds()));
        }
        foreach (var dir in Directory.EnumerateDirectories(currentDir))
        {
            if (IsReparsePoint(dir)) continue;
            var name = Path.GetFileName(dir);
            var nextPrefix = string.IsNullOrEmpty(relPrefix) ? name : $"{relPrefix}/{name}";
            CollectAssets(dir, nextPrefix, items);
        }
    }

    private static bool IsReparsePoint(string path)
    {
        try { return File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint); }
        catch { return true; }
    }

    internal static bool IsSupportedImage(string path) => AllowedExtensions.Contains(Path.GetExtension(path));

    internal static (bool Valid, string Code, string Message) ValidateAssetBytes(string ext, byte[] bytes)
    {
        switch (ext.ToLowerInvariant())
        {
            case ".png":
                return bytes.Length >= 8 &&
                    bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
                    bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A
                    ? (true, "", "")
                    : (false, "INVALID_FILE_MAGIC", "文件内容不是有效的 PNG 图片。");
            case ".jpg":
            case ".jpeg":
                return bytes.Length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF
                    ? (true, "", "")
                    : (false, "INVALID_FILE_MAGIC", "文件内容不是有效的 JPEG 图片。");
            case ".gif":
                return bytes.Length >= 6 &&
                    bytes[0] == (byte)'G' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' &&
                    bytes[3] == (byte)'8' && (bytes[4] == (byte)'7' || bytes[4] == (byte)'9') && bytes[5] == (byte)'a'
                    ? (true, "", "")
                    : (false, "INVALID_FILE_MAGIC", "文件内容不是有效的 GIF 图片。");
            case ".webp":
                return bytes.Length >= 12 &&
                    bytes[0] == (byte)'R' && bytes[1] == (byte)'I' && bytes[2] == (byte)'F' && bytes[3] == (byte)'F' &&
                    bytes[8] == (byte)'W' && bytes[9] == (byte)'E' && bytes[10] == (byte)'B' && bytes[11] == (byte)'P'
                    ? (true, "", "")
                    : (false, "INVALID_FILE_MAGIC", "文件内容不是有效的 WebP 图片。");
            case ".svg":
                string text;
                try { text = new UTF8Encoding(false, true).GetString(bytes); }
                catch (DecoderFallbackException) { return (false, "UNSAFE_SVG", "SVG 文件必须是合法的 UTF-8 文本。"); }
                if (!text.Contains("<svg", StringComparison.OrdinalIgnoreCase))
                    return (false, "UNSAFE_SVG", "SVG 文件缺少 <svg> 根节点。");
                if (UnsafeSvgPattern.IsMatch(text))
                    return (false, "UNSAFE_SVG", "SVG 文件包含不安全的脚本、事件处理器或外部链接，已拒绝上传。");
                return (true, "", "");
            default:
                return (false, "UNSUPPORTED_FILE_TYPE", "不支持的文件类型。");
        }
    }

    private static List<AssetReferenceItem> FindAssetReferences(ProjectSnapshot project, string relativeAssetPath)
    {
        var results = new List<AssetReferenceItem>();
        var targetNorm = NormalizeAssetRef(relativeAssetPath);
        foreach (var (screenId, screenFile) in project.Screens)
        {
            foreach (var node in screenFile.Data.Nodes)
            {
                foreach (var propName in new[] { "src", "src0", "src1", "src2", "src3", "icon" })
                {
                    if (!node.Props.TryGetValue(propName, out var value) || value.ValueKind != JsonValueKind.String)
                        continue;
                    var raw = value.GetString();
                    if (string.IsNullOrWhiteSpace(raw)) continue;
                    if (StringComparer.OrdinalIgnoreCase.Equals(NormalizeAssetRef(raw), targetNorm))
                        results.Add(new(screenId, project.ScreenTitle(screenFile.Data), node.Id, propName));
                }
            }
        }
        return results;
    }

    private static string NormalizeAssetRef(string path)
    {
        var norm = path.Trim().Replace('\\', '/');
        if (norm.StartsWith("/api/assets/", StringComparison.OrdinalIgnoreCase))
            norm = norm[12..];
        if (norm.StartsWith("assets/", StringComparison.OrdinalIgnoreCase))
            norm = norm[7..];
        return norm.TrimStart('/');
    }
}

internal sealed record AssetItemDto(string Path, string Url, long SizeBytes, string ContentType, long ModifiedMs);
internal sealed record AssetReferenceItem(string ScreenId, string ScreenTitle, string NodeId, string PropName);
