using System.Buffers.Binary;
using System.Text.Json;
using Hmi.Core;

namespace Hmi.Runtime.Modbus;

internal sealed record ModbusWriteRequest(byte Function, ModbusReadBlock Readback, byte[] Data, JsonElement Expected);

internal static class ModbusWriteEncoder
{
    internal static ModbusWriteRequest Encode(ProjectFile<TagCatalog> catalog, DeviceDefinition device,
        TagDefinition tag, JsonElement value)
    {
        var mappings = ModbusMapping.FromCatalog(catalog).Where(item => item.Tag.DeviceId == device.Id).ToArray();
        var mapping = mappings.SingleOrDefault(item => item.Tag.Id == tag.Id);
        if (mapping?.IsRegisterBit == true)
            throw new ArgumentException("寄存器按位解析的信号禁止写入。");
        if (!ProjectValidator.HasLiveWritePolicy(device, tag) || !HmiJson.IsCompatible(tag.DataType, value) ||
            mapping is null || mapping.AddressErrors(catalog.File).Any() || mapping.ReadAdvice(catalog.File) != null ||
            ModbusMapping.FindOverlaps(mappings, catalog.File).Any(pair => pair.First == mapping || pair.Second == mapping))
            throw new ArgumentException("Modbus 地址、字节顺序或读写类型不明确。");

        var address = mapping.Address;
        var block = new ModbusReadBlock(device, [mapping], catalog.File);
        if (mapping.FunctionCode == 1)
            return new(5, block, value.GetBoolean() ? [0xff, 0] : [0, 0], value);
        if (mapping.FunctionCode != 3 || mapping.Width == 2 && address.WriteFunc == "fc06")
            throw new ArgumentException("Modbus 写功能码与区域或寄存器宽度不符。");

        var engineering = value.GetDouble();
        if (engineering == 0 && !JsonElement.DeepEquals(value, JsonSerializer.SerializeToElement(0)))
            throw new OverflowException();
        var raw = (engineering - address.Bias) / address.Scale;
        if (!double.IsFinite(raw)) throw new OverflowException();
        var rounded = Math.Round(raw, MidpointRounding.AwayFromZero);
        JsonElement? exactSetpoint = null;
        // Binary floating point puts 0.15 / 0.1 just below 1.5. Prefer decimal arithmetic
        // for integer registers if the input and both coefficients are representable.
        if (mapping.RawType != "float32" && ExactDecimal(value, out var input) &&
            ExactDecimal(JsonSerializer.SerializeToElement(address.Bias), out var bias) &&
            ExactDecimal(JsonSerializer.SerializeToElement(address.Scale), out var scale))
        {
            var quantized = decimal.Round((input - bias) / scale, 0, MidpointRounding.AwayFromZero);
            rounded = (double)quantized;
            exactSetpoint = JsonSerializer.SerializeToElement(quantized * scale + bias);
        }
        Span<byte> ordered = stackalloc byte[4];
        checked
        {
            switch (mapping.RawType)
            {
                case "int16": BinaryPrimitives.WriteInt16BigEndian(ordered, (short)rounded); break;
                case "uint16": BinaryPrimitives.WriteUInt16BigEndian(ordered, (ushort)rounded); break;
                case "int32": BinaryPrimitives.WriteInt32BigEndian(ordered, (int)rounded); break;
                case "uint32": BinaryPrimitives.WriteUInt32BigEndian(ordered, (uint)rounded); break;
                case "float32":
                    if (!float.IsFinite((float)raw) || raw != 0 && (float)raw == 0) throw new OverflowException();
                    BinaryPrimitives.WriteSingleBigEndian(ordered, (float)raw);
                    break;
                default: throw new ArgumentException("不支持该寄存器类型。");
            }
        }
        var wire = new byte[block.DataByteCount];
        ModbusValueDecoder.Reorder(ordered[..wire.Length], wire, address.ByteOrder);
        // Quantization may change the engineering value. Validate the actual setpoint too.
        var expected = ModbusValueDecoder.Decode(block, wire)[0];
        if (expected.Issue is not null) throw new ArgumentException(expected.Issue.Message);
        // Check the actual wire representation, including the Single cast and forward scaling.
        // Integer setpoints have no tolerance. Floating register roundoff is relative to the request.
        if (tag.DataType is "int16" or "uint16" or "int32" or "uint32")
        {
            if (!JsonElement.DeepEquals(value, expected.Value))
                throw new ArgumentException("写入后无法精确还原整数设定值。");
        }
        else if (mapping.RawType == "float32" &&
            Math.Abs(expected.Value.GetDouble() - engineering) > Math.Abs(engineering) * 1e-6)
            throw new ArgumentException("写入后数值精度损失过大。");
        var function = address.WriteFunc == "fc16" ? (byte)16 : (byte)6;
        return new(function, block, wire, exactSetpoint ?? expected.Value);
    }

    private static bool ExactDecimal(JsonElement input, out decimal number) =>
        input.TryGetDecimal(out number) && JsonElement.DeepEquals(input, JsonSerializer.SerializeToElement(number));
}
