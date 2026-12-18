using System.Text;
using Hmi.Runtime.Ads;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;

namespace Hmi.Server;

internal static class TwinCatUpload
{
    private const int MaxFiles = 256;
    private const int MaxContentBytes = TmcSymbolParser.MaxFileBytes;
    private const int MaxRequestBytes = MaxContentBytes + 1024 * 1024;
    private const int MaxPathBytes = 1024;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    public static async Task<IResult> ReadAsync(HttpRequest request)
    {
        request.HttpContext.Response.Headers.CacheControl = "no-store";
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var contentType) ||
            !contentType.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase))
            return Error(415, "UNSUPPORTED_IMPORT_REQUEST", "请使用文件上传表单。");
        var boundary = HeaderUtilities.RemoveQuotes(contentType.Boundary);
        if (!boundary.HasValue || boundary.Length is 0 or > 128)
            return Error(400, "INVALID_IMPORT_REQUEST", "上传表单缺少有效的文件分隔符。");
        if (request.ContentLength > MaxRequestBytes) return TooBig();
        if (request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit &&
            (limit.MaxRequestBodySize is null or > MaxRequestBytes))
            limit.MaxRequestBodySize = MaxRequestBytes;

        var ct = request.HttpContext.RequestAborted;
        try
        {
            // Read directly into memory. No form-file buffering to disk, no archive extraction.
            var reader = new MultipartReader(boundary.Value!, request.Body);
            var uploads = new List<OfflineInputFile>();
            var paths = new List<string>();
            var remaining = MaxContentBytes;
            var buffer = new byte[16 * 1024];
            while (await reader.ReadNextSectionAsync(ct) is { } part)
            {
                var disposition = part.GetContentDispositionHeader();
                var key = HeaderUtilities.RemoveQuotes(disposition?.Name ?? default).Value;
                if (key == "files" && disposition is not null && disposition.IsFileDisposition())
                {
                    if (uploads.Count >= MaxFiles) return TooBig();
                    var name = disposition.FileNameStar.HasValue ? disposition.FileNameStar : disposition.FileName;
                    var filename = HeaderUtilities.RemoveQuotes(name).Value;
                    if (string.IsNullOrEmpty(filename) || !ValidSegment(filename))
                        return Error(400, "INVALID_IMPORT_REQUEST", "上传文件名必须是原文件名，不能包含路径。");
                    if (Extension(filename) is not (".tmc" or ".tpy" or ".xml" or ".plcproj" or ".tcgvl" or ".tcpou" or ".tcdut"))
                        return Error(415, "UNSUPPORTED_TAG_FILE", "仅支持 TMC、TPY、PLCopen XML 和 TwinCAT PLC 源码文件。");
                    var bytes = await ReadPartAsync(part.Body, buffer, remaining, ct);
                    if (bytes.Length == 0)
                        return Error(400, "INVALID_TWINCAT_FILE", "上传的文件内容为空。");
                    remaining -= bytes.Length;
                    uploads.Add(new(filename, bytes));
                }
                else if (key == "paths" && disposition is not null && disposition.IsFormDisposition())
                {
                    if (paths.Count >= MaxFiles) return TooBig();
                    paths.Add(Utf8.GetString(await ReadPartAsync(part.Body, buffer, MaxPathBytes, ct)));
                }
                else return Error(400, "INVALID_IMPORT_REQUEST", "仅允许上传 files 和 paths 字段。");
            }

            if (uploads.Count == 0 || uploads.Count != paths.Count)
                return Error(400, "INVALID_IMPORT_REQUEST", "每个文件都要按顺序提供一个相对路径。");
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (var i = 0; i < uploads.Count; i++)
            {
                var segments = paths[i].Split('/');
                if (!segments.All(ValidSegment) || !segments[^1].Equals(uploads[i].Path, StringComparison.OrdinalIgnoreCase) ||
                    !seen.Add(paths[i]))
                    return Error(400, "INVALID_IMPORT_REQUEST", "请检查文件相对路径、文件名顺序和重复文件。");
                uploads[i] = uploads[i] with { Path = paths[i] };
            }

            var extensions = paths.Select(Extension).ToArray();
            if (extensions.Length > 1 && extensions.Any(ext => ext is ".tmc" or ".tpy" or ".xml"))
                return Error(400, "INVALID_IMPORT_REQUEST", "TMC、TPY 或 PLCopen XML 必须单独上传。");
            if (extensions.Count(ext => ext == ".plcproj") > 1 || extensions.All(ext => ext == ".plcproj"))
                return Error(400, "INVALID_IMPORT_REQUEST", "请上传 PLC 源码文件，最多可附带一个 plcproj 工程文件。");

            ct.ThrowIfCancellationRequested();
            try
            {
                var source = extensions[0] == ".tmc"
                    ? TmcSymbolParser.Parse(uploads[0], ct)
                    : OfflineSourceParser.Parse(uploads, ct);
                return Results.Ok(AdsSymbolTreeBuilder.BuildSnapshot(source, ct));
            }
            catch (InvalidDataException error)
            {
                ct.ThrowIfCancellationRequested();
                return Error(400, "INVALID_TWINCAT_FILE", error.Message);
            }
        }
        catch (UploadLimitException) { return TooBig(); }
        catch (BadHttpRequestException error) when (error.StatusCode == 413) { return TooBig(); }
        catch (Exception error) when (error is IOException or InvalidDataException or DecoderFallbackException)
        {
            ct.ThrowIfCancellationRequested();
            return Error(400, "INVALID_IMPORT_REQUEST", "无法读取文件上传表单，请检查文件和相对路径。");
        }
    }

    private static bool ValidSegment(string value) =>
        !string.IsNullOrWhiteSpace(value) && !value.EndsWith('.') && !value.EndsWith(' ') &&
        !value.Any(ch => char.IsControl(ch) || ch is '/' or '\\' or ':' or '*' or '?' or '"' or '<' or '>' or '|');

    private static string Extension(string path) => Path.GetExtension(path).ToLowerInvariant();

    private static async Task<byte[]> ReadPartAsync(Stream input, byte[] buffer, int maximum, CancellationToken ct)
    {
        using var body = new MemoryStream();
        int count;
        while ((count = await input.ReadAsync(buffer, ct)) > 0)
        {
            if (body.Length + count > maximum) throw new UploadLimitException();
            body.Write(buffer, 0, count);
        }
        return body.ToArray();
    }

    private sealed class UploadLimitException : Exception;

    private static IResult TooBig() => Error(413, "TAG_IMPORT_LIMIT",
        "每次最多上传 256 个文件，文件合计不能超过 16 MiB，单个相对路径不能超过 1024 字节。");

    private static IResult Error(int status, string code, string message) =>
        Results.Json(new { code, message }, statusCode: status);
}
