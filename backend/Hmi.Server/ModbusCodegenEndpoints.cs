using System.Text.Json;
using Hmi.Core;
using Hmi.Core.ModbusCodegen;
using Hmi.Storage;

namespace Hmi.Server;

internal static class ModbusCodegenEndpoints
{
    private const int MaxRequestBytes = 10 * 1024 * 1024;
    private const string PlanCode = "INVALID_MODBUS_PLAN_REQUEST";
    private const string CodegenCode = "INVALID_MODBUS_CODEGEN_REQUEST";
    private static readonly JsonSerializerOptions RequestJsonOptions = new(HmiJson.Options) { MaxDepth = 16 };

    public static void MapModbusCodegen(this RouteGroupBuilder api)
    {
        api.MapPost("/modbus/plan", PlanAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
        api.MapPost("/modbus/codegen", CodegenAsync).RequireRole(HmiRoles.Engineer, devOnly: true);
    }

    private static async Task<IResult> PlanAsync(HttpRequest request)
    {
        var (body, error) = await ReadRequestAsync<ModbusPlanRequest>(request, PlanCode);
        if (error is not null) return error;
        try
        {
            return Results.Ok(ModbusAddressPlanner.Plan(body!));
        }
        catch (ModbusCodegenRequestException failure)
        {
            return Error(400, PlanCode, failure.Message);
        }
    }

    private static async Task<IResult> CodegenAsync(HttpRequest request)
    {
        var (body, error) = await ReadRequestAsync<ModbusCodegenRequest>(request, CodegenCode);
        if (error is not null) return error;
        try
        {
            return Results.Ok(TwinCatModbusCodegen.Generate(body!));
        }
        catch (ModbusCodegenRequestException failure)
        {
            return Error(400, CodegenCode, failure.Message);
        }
    }

    private static async Task<(T? Body, IResult? Error)> ReadRequestAsync<T>(HttpRequest request, string code)
        where T : class
    {
        if (!request.HasJsonContentType())
            return (null, Error(400, code, "请提交 JSON 格式的请求。"));
        if (request.ContentLength > MaxRequestBytes)
            return (null, Error(400, code, "请求内容过大。"));
        var ct = request.HttpContext.RequestAborted;
        try
        {
            using var buffer = new MemoryStream();
            var chunk = new byte[16 * 1024];
            int read;
            while ((read = await request.Body.ReadAsync(chunk, ct)) > 0)
            {
                if (buffer.Length + read > MaxRequestBytes)
                    return (null, Error(400, code, "请求内容过大。"));
                buffer.Write(chunk, 0, read);
            }
            if (buffer.Length == 0)
                return (null, Error(400, code, "请求体不能为空。"));
            buffer.Position = 0;
            var body = await JsonSerializer.DeserializeAsync<T>(buffer, RequestJsonOptions, ct);
            if (body is null)
                return (null, Error(400, code, "请求体必须是 JSON 对象。"));
            return (body, null);
        }
        catch (JsonException failure)
        {
            return (null, Error(400, code, $"无法解析请求 JSON：{failure.Message}"));
        }
        catch (Exception failure) when (failure is IOException or OperationCanceledException)
        {
            ct.ThrowIfCancellationRequested();
            return (null, Error(400, code, "无法读取请求内容。"));
        }
    }

    private static IResult Error(int status, string code, string message) =>
        Results.Json(new { code, message }, statusCode: status);
}
