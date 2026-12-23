using System.Net;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.S7;

internal sealed class S7WriteDriver(IPEndPoint endpoint, S7Device settings, S7WriteRequest request)
    : LiveWriteOperation($"S7 {endpoint} r{settings.Rack}s{settings.Slot} {request.Point.Address.Spec.Trim()}",
        TimeSpan.FromMilliseconds(settings.TimeoutMs), request.Expected)
{
    private S7Connection? _connection;

    public static S7WriteDriver? Create(LiveControl control, DeviceDefinition device, TagDefinition tag, JsonElement value)
    {
        if (device is not { Enabled: true, Protocol: "s7", S7: { } settings } ||
            !S7AddressParser.ValidDevice(settings) || tag.DeviceId != device.Id ||
            !ProjectValidator.HasLiveWritePolicy(device, tag) || tag.Address?.S7 is not { } address ||
            !S7AddressParser.TryParse(address, tag.DataType, out var mapping, out _)) return null;
        var endpoint = new IPEndPoint(IPAddress.Parse(settings.Host), settings.Port);
        if (!control.S7Targets.Allows(endpoint)) return null;
        return new(endpoint, settings, S7WriteEncoder.Encode(new(tag, mapping), value));
    }

    public override async Task PrepareAsync(CancellationToken ct)
    {
        // Publish ownership only after preparation. A gateway timeout can dispose
        // the operation while the async connect is still unwinding.
        var connection = await S7Connection.OpenAsync(endpoint, settings, ct);
        try
        {
            // Never split a command: a failed second fragment would leave a partial value.
            if (request.Data.Length > connection.MaxWriteBytes)
                throw new InvalidDataException("S7 写入长度超出单次请求的上限。");
            if (request.Point.Tag.DataType == "string")
            {
                var header = await connection.ReadAsync(request.Point.Mapping with { ByteLength = 2 }, ct);
                if (header.Span[0] != request.Data[0]) throw new InvalidDataException("PLC 的 STRING 容量与配置不符。");
            }
            _connection = connection;
            ct.ThrowIfCancellationRequested();
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public override Task WriteAsync(CancellationToken ct) =>
        _connection!.WriteAsync(request.Point.Mapping, request.Data, ct);

    public override async Task<WriteReadback> ReadbackAsync(CancellationToken ct)
    {
        var data = await _connection!.ReadAsync(request.Point.Mapping, ct);
        var actual = S7ValueDecoder.Decode(request.Point, data.Span, bitItem: true);
        return new(actual, data.Span.SequenceEqual(request.Data));
    }

    public override ValueTask DisposeAsync()
    {
        _connection?.Dispose();
        return ValueTask.CompletedTask;
    }
}
