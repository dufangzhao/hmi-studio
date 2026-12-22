using Microsoft.AspNetCore.Http.Features;

namespace Hmi.Server;

internal static class ProjectUpload
{
    // The service account may have no writable system temp folder. Keep only this
    // bounded form in memory. Never raise a smaller site-wide request limit.
    public static Task<IFormCollection> ReadAsync(HttpRequest request, int maxFileBytes)
    {
        var total = maxFileBytes + 64 * 1024;
        if (request.ContentLength > total) throw new InvalidDataException("上传内容超过大小限制。");
        if (request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit &&
            (limit.MaxRequestBodySize is null || limit.MaxRequestBodySize > total))
            limit.MaxRequestBodySize = total;
        return request.ReadFormAsync(new FormOptions
        {
            MemoryBufferThreshold = total,
            MultipartBodyLengthLimit = maxFileBytes,
            ValueCountLimit = 5,
            ValueLengthLimit = 4096
        }, request.HttpContext.RequestAborted);
    }
}
