using System.Globalization;
using System.Text;
using System.Text.Json;
using Hmi.Storage;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;

namespace Hmi.Server;

internal static class TagEndpoints
{
    private const int MaxRequestBytes = TagSheetParser.MaxFileBytes + 64 * 1024;

    public static void MapTagImport(this RouteGroupBuilder api)
    {
        api.MapPost("/tags/import/parse", ParseAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/tags/export/plcopen", ExportPlcOpenAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/tags/validate", (HttpRequest request, ProjectRequest project) => ValidateAsync(request, project.Session))
            .RequireRole(HmiRoles.Engineer, devOnly: true);
    }

    private static async Task<IResult> ParseAsync(HttpRequest request)
    {
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var contentType) ||
            !contentType.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase))
            return Error(415, "UNSUPPORTED_IMPORT_REQUEST", "请选择表格文件后重新上传。");

        var boundary = HeaderUtilities.RemoveQuotes(contentType.Boundary);
        if (!boundary.HasValue || boundary.Length > 128)
            return Error(400, "INVALID_IMPORT_REQUEST", "无法读取上传表单，请重新选择文件上传。");
        if (request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
            limit.MaxRequestBodySize = MaxRequestBytes;
        if (request.ContentLength > MaxRequestBytes) return TooBig();

        var ct = request.HttpContext.RequestAborted;
        try
        {
            // Read sections directly. ASP.NET's general form reader can spill uploads to disk.
            var reader = new MultipartReader(boundary.Value!, request.Body);
            using var upload = new MemoryStream();
            string? extension = null;
            int? sheetIndex = null;
            string? encoding = null;
            while (await reader.ReadNextSectionAsync(ct) is { } part)
            {
                var disposition = part.GetContentDispositionHeader();
                var name = HeaderUtilities.RemoveQuotes(disposition?.Name ?? default).Value;
                if (name == "file" && extension is null && disposition is not null && disposition.IsFileDisposition())
                {
                    var fileName = disposition.FileNameStar.HasValue ? disposition.FileNameStar : disposition.FileName;
                    extension = Path.GetExtension(HeaderUtilities.RemoveQuotes(fileName).Value)?.ToLowerInvariant();
                    if (extension is not (".xlsx" or ".xls" or ".csv" or ".xml" or ".tcgvl"))
                        return Error(415, "UNSUPPORTED_TAG_FILE", "请选择 .xlsx、.xls、.csv、.xml 或 .TcGVL 文件。");
                    await CopyBoundedAsync(part.Body, upload, TagSheetParser.MaxFileBytes, ct);
                }
                else if (disposition is not null && disposition.IsFormDisposition() &&
                    (name == "sheetIndex" && sheetIndex is null || name == "encoding" && encoding is null))
                {
                    using var field = new MemoryStream();
                    await CopyBoundedAsync(part.Body, field, 64, ct);
                    var value = Encoding.UTF8.GetString(field.GetBuffer(), 0, (int)field.Length);
                    if (name == "sheetIndex")
                    {
                        if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var index))
                            return Error(400, "INVALID_SHEET_INDEX", "工作表编号应是从 0 开始的整数。");
                        sheetIndex = index;
                    }
                    else encoding = value;
                }
                else return Error(400, "INVALID_IMPORT_REQUEST", "请只上传一个文件，并为工作表和编码各提供一个选项。");
            }
            if (extension is null) return Error(400, "INVALID_IMPORT_REQUEST", "请选择需要预览的表格文件。");
            return Results.Ok(TagSheetParser.Parse(upload.GetBuffer(), (int)upload.Length, extension, sheetIndex ?? 0,
                encoding ?? "auto", ct));
        }
        catch (TagSheetException error)
        {
            return error.Selection is { } selection
                ? Results.Json(new { code = error.Code, message = error.Message, selection.Sheets, selection.SheetIndex }, statusCode: error.Status)
                : Error(error.Status, error.Code, error.Message);
        }
        catch (BadHttpRequestException error) when (error.StatusCode == 413) { return TooBig(); }
        catch (Exception error) when (error is InvalidDataException or IOException)
        {
            ct.ThrowIfCancellationRequested();
            return Error(400, "INVALID_IMPORT_REQUEST", "上传表单不完整或无法读取，请重新选择文件上传。");
        }
    }

    private static async Task<IResult> ExportPlcOpenAsync(HttpRequest request)
    {
        if (!request.HasJsonContentType())
            return Error(400, "INVALID_TWINCAT_EXPORT", "请提交 JSON 格式的变量表。");
        const int maximum = TagSheetParser.MaxFileBytes;
        const string limitMessage = "变量表请求不能超过 10 MiB。";
        // Limit JSON bytes here. Kestrel needs its transport limit to drain a rejected upload
        // without closing the connection before the client receives the error.
        if (request.ContentLength > maximum)
            return Error(400, "INVALID_TWINCAT_EXPORT", limitMessage);

        var ct = request.HttpContext.RequestAborted;
        try
        {
            using var body = new MemoryStream();
            await CopyBoundedAsync(request.Body, body, maximum, ct);
            body.Position = 0;
            using var document = await JsonDocument.ParseAsync(body,
                new() { AllowDuplicateProperties = false, MaxDepth = 8 }, ct);
            var (xml, fileName) = TwinCatTagExport.Write(document.RootElement, ct);
            return Results.File(xml, "application/xml", fileName);
        }
        catch (TagSheetException error)
        {
            return Error(400, "INVALID_TWINCAT_EXPORT", error.Status == 413 ? limitMessage : error.Message);
        }
        catch (BadHttpRequestException error) when (error.StatusCode == 413)
        {
            return Error(400, "INVALID_TWINCAT_EXPORT", limitMessage);
        }
        catch (Exception error) when (error is JsonException or IOException)
        {
            ct.ThrowIfCancellationRequested();
            return Error(400, "INVALID_TWINCAT_EXPORT", "无法读取变量表请求中的 JSON。");
        }
    }

    private static async Task CopyBoundedAsync(Stream source, MemoryStream target, int maximum, CancellationToken ct)
    {
        var buffer = new byte[16 * 1024];
        int count;
        while ((count = await source.ReadAsync(buffer, ct)) > 0)
        {
            if (target.Length + count > maximum)
                throw maximum == TagSheetParser.MaxFileBytes
                    ? TagSheetParser.Limit("文件不能超过 10 MiB。请拆成多个小表格。")
                    : new TagSheetException(400, "INVALID_IMPORT_REQUEST", "工作表编号或编码选项过长。");
            target.Write(buffer, 0, count);
        }
    }

    private static async Task<IResult> ValidateAsync(HttpRequest request, ProjectSession session)
    {
        if (!request.HasJsonContentType())
            return Error(400, "INVALID_TAG_VALIDATION", "请提交 JSON 格式的候选点表。");
        var ct = request.HttpContext.RequestAborted;
        try
        {
            using var document = await JsonDocument.ParseAsync(request.Body, new() { AllowDuplicateProperties = false }, ct);
            var body = document.RootElement;
            if (body.ValueKind != JsonValueKind.Object ||
                !body.TryGetProperty("catalog", out var catalog) || catalog.ValueKind != JsonValueKind.Object ||
                body.EnumerateObject().Any(property => property.Name is not ("catalog" or "draftScreen")) ||
                body.TryGetProperty("draftScreen", out var draft) && draft.ValueKind is not (JsonValueKind.Object or JsonValueKind.Null))
                return Error(400, "INVALID_TAG_VALIDATION", "请提供完整的候选点表，未保存画面可省略。");

            var draftBytes = body.TryGetProperty("draftScreen", out var screen) && screen.ValueKind == JsonValueKind.Object
                ? Encoding.UTF8.GetBytes(screen.GetRawText()) : null;
            return Results.Ok(await session.ValidateTagCandidateAsync(
                Encoding.UTF8.GetBytes(catalog.GetRawText()), draftBytes, ct));
        }
        catch (JsonException)
        {
            return Error(400, "INVALID_TAG_VALIDATION", "点表校验请求中的 JSON 无法读取。");
        }
    }

    private static IResult TooBig() => Error(413, "TAG_IMPORT_LIMIT", "文件不能超过 10 MiB。请拆成多个小表格。");

    private static IResult Error(int status, string code, string message) => Results.Json(new { code, message }, statusCode: status);
}
