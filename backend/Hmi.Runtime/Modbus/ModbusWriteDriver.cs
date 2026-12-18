using System.Net;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal sealed class ModbusWriteDriver(IPEndPoint endpoint, byte unit, ModbusWriteRequest request)
    : LiveWriteOperation($"Modbus TCP {endpoint} unit={unit} FC{request.Function:D2} offset={request.Readback.Start} count={request.Readback.Quantity}",
        TimeSpan.FromSeconds(2), request.Expected)
{
    private ModbusTcpConnection? _connection;

    internal static ModbusWriteDriver? Create(LiveControl control, ProjectSnapshot project, DeviceDefinition device,
        TagDefinition tag, JsonElement value)
    {
        if (device.Modbus is not { UnitId: > 0 and <= 255 } settings ||
            ModbusTcpTargets.DeviceEndpoint(settings.Host, settings.Port) is not { } endpoint ||
            !control.ModbusTargets.Allows(endpoint))
            return null;
        return new(endpoint, (byte)settings.UnitId, ModbusWriteEncoder.Encode(project.Tags, device, tag, value));
    }

    public override async Task PrepareAsync(CancellationToken ct) =>
        _connection = await ModbusTcpConnection.OpenAsync(endpoint, ct);

    public override Task WriteAsync(CancellationToken ct) => _connection!.WriteAsync(request, unit, ct);

    public override async Task<WriteReadback> ReadbackAsync(CancellationToken ct)
    {
        var reply = await _connection!.ReadAsync(request.Readback, unit, ct);
        if (reply.ExceptionMessage is not null) throw new InvalidModbusReplyException();
        var actual = ModbusValueDecoder.Decode(request.Readback, reply.Data.Span)[0];
        if (actual.Issue is not null) throw new InvalidDataException(actual.Issue.Message);
        // Two distinct raw register values may round to the same HMI float32.
        var matches = request.Readback.IsBitArea ? JsonElement.DeepEquals(Expected, actual.Value)
            : reply.Data.Span.SequenceEqual(request.Data);
        return new(actual.Value, matches);
    }

    public override ValueTask DisposeAsync()
    {
        _connection?.Dispose();
        return ValueTask.CompletedTask;
    }
}
