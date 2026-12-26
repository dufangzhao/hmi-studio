using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Storage;

namespace Hmi.Server;

internal static class ScreenManagementEndpoints
{
    public static void MapScreenManagement(this RouteGroupBuilder api)
    {
        api.MapPut("/project", async (HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            using var body = new MemoryStream();
            await request.Body.CopyToAsync(body, request.HttpContext.RequestAborted);
            try
            {
                return await project.Session.SaveProjectAsync(body.ToArray(), request.Headers.IfMatch.ToString(),
                    HmiAccess.SaveActor(request.HttpContext), request.Headers["X-Hmi-Tags-Etag"].FirstOrDefault());
            }
            catch (AuditWriteException error) { return AuditFailure(logger, error); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to persist project.json.");
                return Results.Json(new { code = "PROJECT_WRITE_FAILED", message = "无法保存工程配置文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);

        api.MapPost("/screens", async (HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            CreateScreenRequest payload;
            try
            {
                payload = await JsonSerializer.DeserializeAsync<CreateScreenRequest>(
                    request.Body, HmiJson.Options, request.HttpContext.RequestAborted)
                    ?? throw new JsonException("Expected a JSON object.");
            }
            catch (JsonException error)
            {
                return Results.BadRequest(new { code = "INVALID_SCREEN_REQUEST", message = error.Message });
            }
            try
            {
                return await project.Session.CreateScreenAsync(payload, request.Headers.IfMatch.ToString(),
                    HmiAccess.SaveActor(request.HttpContext));
            }
            catch (AuditWriteException error) { return AuditFailure(logger, error); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to create screen.");
                return Results.Json(new { code = "SCREEN_WRITE_FAILED", message = "无法创建画面文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);

        api.MapPost("/screens/{id}/duplicate", async (string id, HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            DuplicateScreenRequest payload;
            try
            {
                payload = await JsonSerializer.DeserializeAsync<DuplicateScreenRequest>(
                    request.Body, HmiJson.Options, request.HttpContext.RequestAborted)
                    ?? throw new JsonException("Expected a JSON object.");
            }
            catch (JsonException error)
            {
                return Results.BadRequest(new { code = "INVALID_SCREEN_REQUEST", message = error.Message });
            }
            try
            {
                return await project.Session.DuplicateScreenAsync(id, payload, request.Headers.IfMatch.ToString(),
                    HmiAccess.SaveActor(request.HttpContext));
            }
            catch (AuditWriteException error) { return AuditFailure(logger, error); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to duplicate screen {ScreenId}.", id);
                return Results.Json(new { code = "SCREEN_WRITE_FAILED", message = "无法复制画面文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);

        api.MapDelete("/screens/{id}", async (string id, HttpRequest request, ProjectRequest project, ILogger<ProjectSession> logger) =>
        {
            var force = bool.TryParse(request.Query["force"], out var parsed) && parsed;
            try
            {
                return await project.Session.DeleteScreenAsync(id, force, request.Headers.IfMatch.ToString(),
                    HmiAccess.SaveActor(request.HttpContext));
            }
            catch (AuditWriteException error) { return AuditFailure(logger, error); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                logger.LogError(error, "Unable to delete screen {ScreenId}.", id);
                return Results.Json(new { code = "SCREEN_DELETE_FAILED", message = "无法删除画面文件。" }, statusCode: 500);
            }
        }).RequireRole(HmiRoles.Engineer, devOnly: true);
    }

    private static IResult AuditFailure(ILogger logger, AuditWriteException error)
    {
        logger.LogError(error, "Unable to append audit for {RequestId}.", error.RequestId);
        return Results.Json(new
        {
            ok = false, code = "AUDIT_WRITE_FAILED", result = "audit_error",
            error.RequestId, message = error.Message
        }, statusCode: 500);
    }
}

internal sealed record CreateScreenRequest(
    string Id,
    string Title,
    string? Kind = null,
    double Width = 1440,
    double Height = 900,
    double GridSize = 16,
    string? BackgroundToken = null,
    PopupConfig? Popup = null);

internal sealed record PrefixReplaceOptions(
    string From,
    string To,
    bool IncludeLabels = true,
    bool DryRun = false);

internal sealed record DuplicateScreenRequest(
    string NewId,
    string NewTitle,
    string? Kind = null,
    PopupConfig? Popup = null,
    PrefixReplaceOptions? PrefixReplace = null);

internal sealed record ScreenReferenceItem(string ScreenId, string ScreenTitle, string NodeId, string PropName);

internal sealed partial class ProjectSession
{
    private static readonly Regex ValidScreenIdRegex = new("^[a-z0-9][a-z0-9_-]{0,63}$", RegexOptions.Compiled);
    private static readonly JsonSerializerOptions IndentedJson = new(HmiJson.Options) { WriteIndented = true };

    public Task<IResult> SaveProjectAsync(byte[] body, string ifMatch, SaveActor actor,
        string? expectedTagsEtag = null) => Locked<IResult>(async () =>
    {
        var path = ProjectPaths.Resolve(Directory, "project.json");
        if (path is null)
            return InvalidProject([Diagnostic.Error("HMI001", "project.json", "", "Project file path is unsafe.")]);

        ProjectFile<ProjectDefinition> candidate;
        try { candidate = ProjectLoader.Parse<ProjectDefinition>(body, "project.json"); }
        catch (ProjectFileException error) { return InvalidProject(error.Diagnostics); }

        var validationErrors = ValidateProjectDefinition(candidate.Data);
        if (IsWorkspace && (candidate.Data.DataSourceMode != "simulator" || candidate.Data.Id != _project.Project.Data.Id ||
            !_project.Project.Data.Screens.Select(s => (s.Id, s.File, s.IsPopup)).ToHashSet()
                .SetEquals(candidate.Data.Screens.Select(s => (s.Id, s.File, s.IsPopup)))))
            return Results.BadRequest(new { code = "INVALID_WORKSPACE_PROJECT", message = "个人工程只能仿真，请通过画面管理增删画面。" });
        if (validationErrors.Count > 0) return InvalidProject(validationErrors);

        string? diskEtag = null;
        try
        {
            await using var target = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
            using var readback = new MemoryStream();
            await target.CopyToAsync(readback);
            var original = readback.ToArray();
            diskEtag = ProjectLoader.Hash(original);
            if (!MatchesProjectVersion(ifMatch, diskEtag) ||
                expectedTagsEtag is not null && !string.Equals(NormalizeEtag(expectedTagsEtag),
                    _project.Tags.Etag, StringComparison.OrdinalIgnoreCase))
                return ProjectConflict(diskEtag);

            // Validate the exact screen set that will be installed, including newly indexed files.
            var proposedScreens = new Dictionary<string, ProjectFile<ScreenDefinition>>(StringComparer.Ordinal);
            foreach (var entry in candidate.Data.Screens)
            {
                if (ProjectPaths.Resolve(Directory, entry.File) is not { } file)
                    return InvalidProject([Diagnostic.Error("HMI001", entry.File, "", "画面文件路径无效。")]);
                var page = ProjectLoader.Parse<ScreenDefinition>(await File.ReadAllBytesAsync(file), entry.File);
                if (page.Data.Id != entry.Id)
                    return InvalidProject([Diagnostic.Error("HMI001", entry.File, "/id", "画面编号与工程目录不一致。")]);
                proposedScreens.Add(entry.Id, page);
            }
            var proposed = _project with { Project = candidate, Screens = proposedScreens };
            if (!await MatchesFileAsync(_project.Tags)) return ProjectConflict(diskEtag);
            var errors = ProjectValidator.Validate(proposed).Diagnostics
                .Where(d => d.Severity == "error" && !IsPendingManifestDiagnostic(proposed, d)).ToArray();
            if (errors.Length != 0) return InvalidProject(errors);
            if (await ChangedEquipmentInUseAsync(proposed) is { } inUse) return InvalidProject([inUse]);
            var bytes = JsonSerializer.SerializeToUtf8Bytes(candidate.Data, IndentedJson);
            var updated = ProjectLoader.Parse<ProjectDefinition>(bytes, "project.json");
            if (!await WriteWithBackupAsync(target, path, original, bytes,
                () => AuditSaveAsync(actor, "project.update", diskEtag, updated.Etag)))
                return ProjectConflict(diskEtag);

            RememberWrite(path, updated.Etag);
            await RefreshProjectAfterMutationAsync(updated, proposedScreens: proposedScreens);
            return new ProjectMutationResponse(200, new
            {
                project = _project.Project.Json,
                projectEtag = _project.Project.Etag,
            }, _project.Project.Etag);
        }
        catch (ProjectFileException error) { return InvalidProject(error.Diagnostics); }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException || IsWindowsFileLock(error))
        {
            return ProjectConflict(diskEtag);
        }
    });

    private bool MatchesProjectVersion(string ifMatch, string diskEtag) =>
        diskEtag == _project.Project.Etag &&
        string.Equals(NormalizeEtag(ifMatch), diskEtag, StringComparison.OrdinalIgnoreCase);

    private async Task<bool> MatchesFileAsync<T>(ProjectFile<T> file) =>
        ProjectPaths.Resolve(Directory, file.File) is { } path &&
        ProjectLoader.Hash(await File.ReadAllBytesAsync(path)) == file.Etag;

    private async Task<Diagnostic?> ChangedEquipmentInUseAsync(ProjectSnapshot proposed)
    {
        var next = (proposed.Project.Data.Equipment ?? []).ToDictionary(e => e.Id, StringComparer.Ordinal);
        var changed = (_project.Project.Data.Equipment ?? []).Where(old =>
            !next.TryGetValue(old.Id, out var item) || item.Kind != old.Kind ||
            item.Bindings.Count != old.Bindings.Count ||
            old.Bindings.Any(pair => item.Bindings.GetValueOrDefault(pair.Key) != pair.Value))
            .Select(e => e.Id).ToHashSet(StringComparer.Ordinal);
        if (changed.Count == 0) return null;

        // A single PUT may also remove a screen or change its file. Inspect its saved nodes
        // even in that case, including changes still waiting for the file watcher.
        foreach (var (screenId, saved) in _project.Screens)
        {
            var page = proposed.Screens.GetValueOrDefault(screenId);
            if (page is null || page.File != saved.File)
            {
                if (ProjectPaths.Resolve(Directory, saved.File) is not { } path)
                    return Diagnostic.Error("HMI001", saved.File, "", "无法核对已保存的设备引用。");
                page = ProjectLoader.Parse<ScreenDefinition>(await File.ReadAllBytesAsync(path), saved.File);
            }
            foreach (var node in saved.Data.Nodes.Concat(page.Data.Nodes))
                if (node.EquipmentId is { } id && changed.Contains(id))
                    return Diagnostic.Error("HMI_EQUIPMENT", "project.json", "/equipment",
                        $"画面「{screenId}」的控件「{node.Id}」仍引用设备「{id}」。请先解除关联再删除设备或更改绑定。");
        }
        return null;
    }

    public Task<IResult> CreateScreenAsync(CreateScreenRequest request, string ifMatch, SaveActor actor) => Locked<IResult>(async () =>
    {
        var id = request.Id?.Trim() ?? "";
        var title = request.Title?.Trim() ?? "";
        var kind = string.IsNullOrWhiteSpace(request.Kind) ? "screen" : request.Kind.Trim();
        if (!ValidScreenIdRegex.IsMatch(id))
            return Results.BadRequest(new { code = "INVALID_SCREEN_ID", message = "画面 ID 仅允许小写字母、数字、连字符和下划线（1–64 字符）。" });
        if (title.Length == 0)
            return Results.BadRequest(new { code = "INVALID_SCREEN_TITLE", message = "画面标题不能为空。" });
        if (kind is not ("screen" or "popup"))
            return Results.BadRequest(new { code = "INVALID_SCREEN_KIND", message = "画面类型必须为 screen 或 popup。" });
        if (!double.IsFinite(request.Width) || request.Width <= 0 || !double.IsFinite(request.Height) || request.Height <= 0)
            return Results.BadRequest(new { code = "INVALID_CANVAS_SIZE", message = "画布尺寸必须为正数。" });
        var gridSize = request.GridSize > 0 && double.IsFinite(request.GridSize) ? request.GridSize : 16;
        var bgToken = string.IsNullOrWhiteSpace(request.BackgroundToken) ? "--hmi-canvas-bg" : request.BackgroundToken.Trim();

        if (_project.Project.Data.Screens.Any(item => item.Id == id))
            return Results.Conflict(new { code = "SCREEN_EXISTS", message = $"画面 ID「{id}」已存在。" });

        var relFile = $"screens/{id}.json";
        var screenPath = ProjectPaths.Resolve(Directory, relFile);
        var projectPath = ProjectPaths.Resolve(Directory, "project.json");
        if (screenPath is null || projectPath is null)
            return Results.BadRequest(new { code = "UNSAFE_PATH", message = "画面路径不安全。" });
        if (File.Exists(screenPath))
            return Results.Conflict(new { code = "SCREEN_FILE_EXISTS", message = $"画面文件「{relFile}」已存在。" });

        var popup = kind == "popup"
            ? new PopupConfig(
                request.Popup?.Width > 0 ? request.Popup.Width : request.Width,
                request.Popup?.Height > 0 ? request.Popup.Height : request.Height,
                request.Popup?.CloseOnBackdrop ?? true)
            : null;
        var screenDef = new ScreenDefinition(HmiJson.SchemaVersion, id, title, 1,
            new CanvasDefinition(request.Width, request.Height, gridSize, bgToken), [], []);
        var screenBytes = JsonSerializer.SerializeToUtf8Bytes(screenDef, IndentedJson);
        var parsedScreen = ProjectLoader.Parse<ScreenDefinition>(screenBytes, relFile);

        string? diskEtag = null;
        var createdScreenFile = false;
        try
        {
            await using var projectStream = new FileStream(projectPath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
            using var readback = new MemoryStream();
            await projectStream.CopyToAsync(readback);
            var originalProject = readback.ToArray();
            diskEtag = ProjectLoader.Hash(originalProject);
            if (!MatchesProjectVersion(ifMatch, diskEtag))
                return ProjectConflict(diskEtag);

            var diskProject = ProjectLoader.Parse<ProjectDefinition>(originalProject, "project.json").Data;
            if (diskProject.Screens.Any(item => item.Id == id))
                return Results.Conflict(new { code = "SCREEN_EXISTS", message = $"画面 ID「{id}」已存在。" });

            System.IO.Directory.CreateDirectory(Path.GetDirectoryName(screenPath)!);
            await using (var fs = new FileStream(screenPath, FileMode.CreateNew, FileAccess.Write, FileShare.Read, 4096, FileOptions.Asynchronous))
            {
                await fs.WriteAsync(screenBytes);
                fs.Flush(flushToDisk: true);
            }
            createdScreenFile = true;

            var nextEntry = new ScreenIndex(id, title, relFile, kind == "popup" ? "popup" : null, popup);
            var nextProjectData = diskProject with { Screens = [.. diskProject.Screens, nextEntry] };
            var nextProjectBytes = JsonSerializer.SerializeToUtf8Bytes(nextProjectData, IndentedJson);
            var nextProject = ProjectLoader.Parse<ProjectDefinition>(nextProjectBytes, "project.json");

            if (!await WriteWithBackupAsync(projectStream, projectPath, originalProject, nextProjectBytes,
                () => AuditSaveAsync(actor, "screen.create", diskEtag, nextProject.Etag, id)))
            {
                TryDeleteFile(screenPath);
                return ProjectConflict(diskEtag);
            }

            RememberWrite(screenPath, parsedScreen.Etag);
            RememberWrite(projectPath, nextProject.Etag);
            await RefreshProjectAfterMutationAsync(nextProject, parsedScreen);
            return new ProjectMutationResponse(201, new
            {
                screen = parsedScreen.Json,
                screenEtag = parsedScreen.Etag,
                project = _project.Project.Json,
                projectEtag = _project.Project.Etag,
            }, _project.Project.Etag);
        }
        catch (Exception) when (createdScreenFile)
        {
            TryDeleteFile(screenPath);
            throw;
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException || IsWindowsFileLock(error))
        {
            return ProjectConflict(diskEtag);
        }
    });

    public Task<IResult> DuplicateScreenAsync(string sourceId, DuplicateScreenRequest request, string ifMatch, SaveActor actor) => Locked<IResult>(async () =>
    {
        if (!_project.Screens.TryGetValue(sourceId, out var sourceScreen))
            return Results.NotFound(new { code = "SCREEN_NOT_FOUND", message = $"源画面「{sourceId}」不存在。" });
        var sourceIndex = _project.Project.Data.Screens.FirstOrDefault(item => item.Id == sourceId);
        if (sourceIndex is null)
            return Results.NotFound(new { code = "SCREEN_NOT_FOUND", message = $"源画面「{sourceId}」不存在。" });

        var newId = request.NewId?.Trim() ?? "";
        var newTitle = request.NewTitle?.Trim() ?? "";
        var kind = string.IsNullOrWhiteSpace(request.Kind) ? (sourceIndex.IsPopup ? "popup" : "screen") : request.Kind.Trim();
        if (kind is not ("screen" or "popup"))
            return Results.BadRequest(new { code = "INVALID_SCREEN_KIND", message = "画面类型必须为 screen 或 popup。" });

        var dryRun = request.PrefixReplace?.DryRun == true;
        if (!dryRun)
        {
            if (!ValidScreenIdRegex.IsMatch(newId))
                return Results.BadRequest(new { code = "INVALID_SCREEN_ID", message = "新画面 ID 仅允许小写字母、数字、连字符和下划线（1–64 字符）。" });
            if (newTitle.Length == 0)
                return Results.BadRequest(new { code = "INVALID_SCREEN_TITLE", message = "新画面标题不能为空。" });
            if (_project.Project.Data.Screens.Any(item => item.Id == newId))
                return Results.Conflict(new { code = "SCREEN_EXISTS", message = $"画面 ID「{newId}」已存在。" });
        }

        var clonedNode = JsonNode.Parse(sourceScreen.Json.GetRawText())!.AsObject();
        if (!dryRun)
        {
            clonedNode["id"] = newId;
            clonedNode["title"] = newTitle;
        }
        clonedNode["revision"] = 1;

        var tagIds = _project.Tags.Data.Tags.Select(t => t.Id).ToHashSet(StringComparer.Ordinal);
        var remappedCount = 0;
        var matchedTagCount = 0;
        var missingTagIds = new HashSet<string>(StringComparer.Ordinal);

        var fromPrefix = request.PrefixReplace?.From ?? "";
        var toPrefix = request.PrefixReplace?.To ?? "";
        var includeLabels = request.PrefixReplace?.IncludeLabels == true;
        if (fromPrefix.Length > 0 && clonedNode["nodes"] is JsonArray nodesArray)
        {
            foreach (var item in nodesArray)
            {
                if (item is not JsonObject nodeObj) continue;
                var beforeNode = remappedCount;
                if (nodeObj["tagBindings"] is JsonObject bindings)
                {
                    foreach (var slotKey in bindings.Select(kv => kv.Key).ToArray())
                    {
                        var currentTag = bindings[slotKey]?.GetValue<string>();
                        if (string.IsNullOrEmpty(currentTag) || !currentTag.StartsWith(fromPrefix, StringComparison.Ordinal))
                            continue;
                        var nextTag = toPrefix + currentTag[fromPrefix.Length..];
                        bindings[slotKey] = nextTag;
                        remappedCount++;
                        if (tagIds.Contains(nextTag)) matchedTagCount++;
                        else missingTagIds.Add(nextTag);
                    }
                }
                if (includeLabels && beforeNode != remappedCount && nodeObj["props"] is JsonObject props)
                {
                    ReplaceLabelPrefix(props, "label", fromPrefix, toPrefix);
                    ReplaceLabelPrefix(props, "title", fromPrefix, toPrefix);
                    ReplaceLabelPrefix(props, "confirmText", fromPrefix, toPrefix);
                    if (props["rows"] is JsonArray rows)
                        foreach (var r in rows)
                            if (r is JsonObject ro) ReplaceLabelPrefix(ro, "label", fromPrefix, toPrefix);
                    if (props["items"] is JsonArray items)
                        foreach (var it in items)
                            if (it is JsonObject io) ReplaceLabelPrefix(io, "label", fromPrefix, toPrefix);
                }
            }
        }

        var sortedMissing = missingTagIds.OrderBy(x => x, StringComparer.Ordinal).ToArray();
        var relFile = dryRun ? sourceScreen.File : $"screens/{newId}.json";
        var screenBytes = JsonSerializer.SerializeToUtf8Bytes(clonedNode, new JsonSerializerOptions { WriteIndented = true });
        ProjectFile<ScreenDefinition> parsedScreen;
        try { parsedScreen = ProjectLoader.Parse<ScreenDefinition>(screenBytes, relFile); }
        catch (ProjectFileException error) { return InvalidScreen(error.Diagnostics); }
        if (dryRun)
        {
            // Manual replacements may have missing tags to preview. A linked control, however,
            // cannot point at a different device while retaining its equipment ID.
            if (parsedScreen.Data.Nodes.Any(node => node.EquipmentId is not null))
            {
                var links = ProjectValidator.ValidateScreen(_project, parsedScreen)
                    .Where(d => d.Code == "HMI_EQUIPMENT" && d.File == relFile).ToArray();
                if (links.Length != 0) return InvalidScreen(links);
            }
            return Results.Ok(new
            {
                dryRun = true,
                remappedCount,
                matchedTagCount,
                missingTagIds = sortedMissing,
                previewNodeCount = clonedNode["nodes"] is JsonArray arr ? arr.Count : 0,
            });
        }

        var screenPath = ProjectPaths.Resolve(Directory, relFile);
        var projectPath = ProjectPaths.Resolve(Directory, "project.json");
        if (screenPath is null || projectPath is null)
            return Results.BadRequest(new { code = "UNSAFE_PATH", message = "画面路径不安全。" });
        if (File.Exists(screenPath))
            return Results.Conflict(new { code = "SCREEN_FILE_EXISTS", message = $"画面文件「{relFile}」已存在。" });

        var errors = ProjectValidator.ValidateScreen(_project, parsedScreen)
            .Where(d => d.Severity == "error" && !IsPendingManifestDiagnostic(_project, d)).ToArray();
        if (errors.Length != 0) return InvalidScreen(errors);

        var popup = kind == "popup"
            ? (request.Popup ?? sourceIndex.Popup ?? new PopupConfig(
                sourceScreen.Data.Canvas.Width, sourceScreen.Data.Canvas.Height, true))
            : null;

        string? diskEtag = null;
        var createdScreenFile = false;
        try
        {
            await using var projectStream = new FileStream(projectPath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
            using var readback = new MemoryStream();
            await projectStream.CopyToAsync(readback);
            var originalProject = readback.ToArray();
            diskEtag = ProjectLoader.Hash(originalProject);
            if (!MatchesProjectVersion(ifMatch, diskEtag) || !await MatchesFileAsync(_project.Tags) ||
                !await MatchesFileAsync(sourceScreen))
                return ProjectConflict(diskEtag);

            var diskProject = ProjectLoader.Parse<ProjectDefinition>(originalProject, "project.json").Data;
            if (diskProject.Screens.Any(item => item.Id == newId))
                return Results.Conflict(new { code = "SCREEN_EXISTS", message = $"画面 ID「{newId}」已存在。" });

            System.IO.Directory.CreateDirectory(Path.GetDirectoryName(screenPath)!);
            await using (var fs = new FileStream(screenPath, FileMode.CreateNew, FileAccess.Write, FileShare.Read, 4096, FileOptions.Asynchronous))
            {
                await fs.WriteAsync(screenBytes);
                fs.Flush(flushToDisk: true);
            }
            createdScreenFile = true;

            var nextEntry = new ScreenIndex(newId, newTitle, relFile, kind == "popup" ? "popup" : null, popup);
            var nextProjectData = diskProject with { Screens = [.. diskProject.Screens, nextEntry] };
            var nextProjectBytes = JsonSerializer.SerializeToUtf8Bytes(nextProjectData, IndentedJson);
            var nextProject = ProjectLoader.Parse<ProjectDefinition>(nextProjectBytes, "project.json");

            if (!await WriteWithBackupAsync(projectStream, projectPath, originalProject, nextProjectBytes,
                () => AuditSaveAsync(actor, "screen.duplicate", diskEtag, nextProject.Etag, newId)))
            {
                TryDeleteFile(screenPath);
                return ProjectConflict(diskEtag);
            }

            RememberWrite(screenPath, parsedScreen.Etag);
            RememberWrite(projectPath, nextProject.Etag);
            await RefreshProjectAfterMutationAsync(nextProject, parsedScreen);
            return new ProjectMutationResponse(201, new
            {
                screen = parsedScreen.Json,
                screenEtag = parsedScreen.Etag,
                project = _project.Project.Json,
                projectEtag = _project.Project.Etag,
                remappedCount,
                matchedTagCount,
                missingTagIds = sortedMissing,
            }, _project.Project.Etag);
        }
        catch (Exception) when (createdScreenFile)
        {
            TryDeleteFile(screenPath);
            throw;
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException || IsWindowsFileLock(error))
        {
            return ProjectConflict(diskEtag);
        }
    });

    public Task<IResult> DeleteScreenAsync(string id, bool force, string ifMatch, SaveActor actor) => Locked<IResult>(async () =>
    {
        var currentProject = _project.Project.Data;
        var entry = currentProject.Screens.FirstOrDefault(item => item.Id == id);
        if (entry is null)
            return Results.NotFound(new { code = "SCREEN_NOT_FOUND", message = $"画面「{id}」不存在。" });

        if (currentProject.DefaultScreen == id)
            return Results.BadRequest(new { code = "CANNOT_DELETE_SCREEN", message = "不能删除当前默认主画面，请先切换默认画面。" });
        if (!entry.IsPopup && currentProject.Screens.Count(item => !item.IsPopup) <= 1)
            return Results.BadRequest(new { code = "CANNOT_DELETE_SCREEN", message = "工程至少需要保留 1 个主画面。" });

        var references = FindScreenReferences(id);
        if (references.Count > 0 && !force)
            return Results.Conflict(new
            {
                code = "SCREEN_IN_USE",
                message = $"画面「{id}」正被 {references.Count} 处控件引用，确认强制删除后可继续。",
                references,
            });

        var projectPath = ProjectPaths.Resolve(Directory, "project.json");
        var screenPath = ProjectPaths.Resolve(Directory, entry.File);
        if (projectPath is null || screenPath is null)
            return Results.BadRequest(new { code = "UNSAFE_PATH", message = "画面路径不安全。" });

        string? diskEtag = null;
        try
        {
            await using var projectStream = new FileStream(projectPath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read,
                bufferSize: 1, FileOptions.Asynchronous);
            using var readback = new MemoryStream();
            await projectStream.CopyToAsync(readback);
            var originalProject = readback.ToArray();
            diskEtag = ProjectLoader.Hash(originalProject);
            if (!MatchesProjectVersion(ifMatch, diskEtag))
                return ProjectConflict(diskEtag);

            var diskProject = ProjectLoader.Parse<ProjectDefinition>(originalProject, "project.json").Data;
            var nextScreens = diskProject.Screens.Where(item => item.Id != id).ToArray();
            var nextProjectData = diskProject with { Screens = nextScreens };
            var nextProjectBytes = JsonSerializer.SerializeToUtf8Bytes(nextProjectData, IndentedJson);
            var nextProject = ProjectLoader.Parse<ProjectDefinition>(nextProjectBytes, "project.json");

            if (!await WriteWithBackupAsync(projectStream, projectPath, originalProject, nextProjectBytes,
                () => AuditSaveAsync(actor, "screen.delete", diskEtag, nextProject.Etag, id)))
                return ProjectConflict(diskEtag);

            RememberWrite(projectPath, nextProject.Etag);
            TryDeleteFile(screenPath);
            await RefreshProjectAfterMutationAsync(nextProject, removedScreenId: id);
            return new ProjectMutationResponse(200, new
            {
                deletedId = id,
                project = _project.Project.Json,
                projectEtag = _project.Project.Etag,
            }, _project.Project.Etag);
        }
        catch (IOException error) when (error is FileNotFoundException or DirectoryNotFoundException || IsWindowsFileLock(error))
        {
            return ProjectConflict(diskEtag);
        }
    });

    private List<Diagnostic> ValidateProjectDefinition(ProjectDefinition definition)
    {
        var errors = new List<Diagnostic>();
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var seenFiles = new HashSet<string>(ProjectPaths.Comparer);
        for (var i = 0; i < definition.Screens.Count; i++)
        {
            var entry = definition.Screens[i];
            if (!seenIds.Add(entry.Id))
                errors.Add(Diagnostic.Error("HMI003", "project.json", $"/screens/{i}/id", $"Duplicate screen ID '{entry.Id}'."));
            var normalizedFile = entry.File.Replace('\\', '/');
            if (!normalizedFile.StartsWith("screens/", StringComparison.OrdinalIgnoreCase) ||
                ProjectPaths.Resolve(Directory, normalizedFile) is not { } fullPath || !File.Exists(fullPath))
                errors.Add(Diagnostic.Error("HMI001", "project.json", $"/screens/{i}/file", $"Screen file '{entry.File}' does not exist under screens/."));
            if (!seenFiles.Add(normalizedFile))
                errors.Add(Diagnostic.Error("HMI003", "project.json", $"/screens/{i}/file", $"Duplicate screen file '{entry.File}'."));
        }
        var defaultEntry = definition.Screens.FirstOrDefault(item => item.Id == definition.DefaultScreen);
        if (defaultEntry is null)
            errors.Add(Diagnostic.Error("HMI001", "project.json", "/defaultScreen", "Default screen is missing from the project index."));
        else if (defaultEntry.IsPopup)
            errors.Add(Diagnostic.Error("HMI002", "project.json", "/defaultScreen", "默认画面必须为主画面，不能设为业务弹窗。"));
        if (!definition.Screens.Any(item => !item.IsPopup))
            errors.Add(Diagnostic.Error("HMI002", "project.json", "/screens", "工程至少需要包含 1 个主画面。"));
        return errors;
    }

    private List<ScreenReferenceItem> FindScreenReferences(string targetScreenId)
    {
        var results = new List<ScreenReferenceItem>();
        foreach (var (screenId, screenFile) in _project.Screens)
        {
            if (screenId == targetScreenId) continue;
            foreach (var node in screenFile.Data.Nodes)
            {
                foreach (var propName in new[] { "targetScreen", "targetPopup" })
                {
                    if (node.Props.TryGetValue(propName, out var value) &&
                        value.ValueKind == JsonValueKind.String &&
                        string.Equals(_project.ScreenReference(value.GetString()), targetScreenId, StringComparison.Ordinal))
                    {
                        results.Add(new(screenId, _project.ScreenTitle(screenFile.Data), node.Id, propName));
                    }
                }
            }
        }
        return results;
    }

    private async Task RefreshProjectAfterMutationAsync(ProjectFile<ProjectDefinition> updatedProject,
        ProjectFile<ScreenDefinition>? addedScreen = null, string? removedScreenId = null,
        Dictionary<string, ProjectFile<ScreenDefinition>>? proposedScreens = null)
    {
        var previousScreens = _project.Screens;
        var screens = proposedScreens ?? new Dictionary<string, ProjectFile<ScreenDefinition>>(previousScreens, StringComparer.Ordinal);
        if (addedScreen is not null) screens[addedScreen.Data.Id] = addedScreen;
        if (removedScreenId is not null) screens.Remove(removedScreenId);
        var previousProject = _project.Project.Data;
        var next = _project with { Project = updatedProject, Screens = screens };
        TrackUnversionedBindings(next);
        _project = next;
        _diagnostics = ProjectValidator.Validate(_project);
        if (previousProject.DataSourceMode != updatedProject.Data.DataSourceMode)
            await ReconfigureSourcesAsync(null);
        else if (UsesSimulator && SimulationValuesChanged(previousProject, updatedProject.Data))
            _simulator.Configure(_project.Tags.Data, true, _project.Tags.Data, updatedProject.Data.SimulationValues);
        _simulator.ConfigureDrives(_project);
        if (UsesSimulator) await EvaluateAfterChangeAsync();
        Notice?.Invoke(new("project_reloaded", new { scope = "project", etag = updatedProject.Etag }));
        // Saving project metadata may install a concurrent screen edit before the watcher sees it.
        if (proposedScreens is not null)
            foreach (var (id, file) in proposedScreens)
                if (previousScreens.GetValueOrDefault(id)?.Etag != file.Etag)
                    PublishScreen(id, file);
    }

    private static void ReplaceLabelPrefix(JsonObject obj, string key, string from, string to)
    {
        if (obj[key] is not JsonValue val || !val.TryGetValue<string>(out var text)) return;
        var replaced = text.Replace(from, to, StringComparison.Ordinal);
        // WT01. -> WT02. also renumbers a matching "1# 风机" caption. A measurement,
        // a ratio or a number in unrelated prose must never be renumbered.
        var source = Regex.Match(from, @"^([^0-9]*)([0-9]+)\.$");
        var target = Regex.Match(to, @"^([^0-9]*)([0-9]+)\.$");
        var caption = Regex.Match(text, @"^([0-9]+)[#＃]");
        if (source.Success && target.Success && caption.Success &&
            source.Groups[1].Value == target.Groups[1].Value &&
            int.TryParse(source.Groups[2].Value, out var oldNumber) &&
            int.TryParse(target.Groups[2].Value, out var newNumber) &&
            int.TryParse(caption.Groups[1].Value, out var number) && number == oldNumber)
            replaced = newNumber.ToString().PadLeft(caption.Groups[1].Length, '0') + replaced[caption.Groups[1].Length..];
        obj[key] = replaced;
    }

    private static void TryDeleteFile(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private static IResult InvalidProject(IReadOnlyList<Diagnostic> diagnostics) => Results.BadRequest(new
    {
        code = "INVALID_PROJECT", message = "工程配置校验失败。", diagnostics
    });

    private static IResult ProjectConflict(string? currentEtag) => Results.Conflict(new
    {
        code = "ETAG_MISMATCH", message = "工程配置已变更或文件被占用，请刷新后重试。", currentEtag
    });

    private sealed class ProjectMutationResponse(int statusCode, object payload, string etag) : IResult
    {
        public async Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.StatusCode = statusCode;
            httpContext.Response.Headers.ETag = $"\"{etag}\"";
            await httpContext.Response.WriteAsJsonAsync(payload, HmiJson.Options);
        }
    }
}
