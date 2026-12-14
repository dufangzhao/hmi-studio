using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Runtime.Modbus;

namespace Hmi.Core.Tests;

public sealed class ModbusReadTests
{
    private static readonly DeviceDefinition Unit = new("unit", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 15020));

    [Fact]
    public void PlanSeparatesDevicesAndAreasAndDoesNotCrossAnAddressGap()
    {
        var plan = ModbusReadPlan.Build(Catalog(
        [
            Point("GroupA.Run", "bool", 0, "coil"),
            Point("GroupB.Run", "bool", 0, "discreteInput"),
            Point("motor.temp", "float32", 0),
            Point("meter.speed", "uint16", 2),
            Point("meter.gap", "uint16", 4),
            Point("meter.end", "int16", 65535),
            Point("meter.input", "uint16", 0, "inputRegister"),
            Point("other.temperature", "float32", 0, device: "other")
        ], [Unit, Unit with { Id = "other" }]));

        Assert.Empty(plan.Issues);
        Assert.Equal(new (string, byte, ushort, ushort)[]
        {
            ("unit", 1, 0, 1), ("unit", 2, 0, 1),
            ("unit", 3, 0, 3), ("unit", 3, 4, 1), ("unit", 3, 65535, 1),
            ("unit", 4, 0, 1), ("other", 3, 0, 2)
        }, plan.Blocks.Select(block => (block.Device.Id, block.FunctionCode, block.Start, block.Quantity)));
        Assert.Equal(new[] { "motor.temp", "meter.speed" }, plan.Blocks[2].TagIds);
    }

    [Fact]
    public void PlanHonorsProtocolLimitsWithoutSplittingADoubleWord()
    {
        var coils = Enumerable.Range(0, 2001).Select(offset => Point($"coil.{offset}", "bool", offset, "coil"));
        var registers = Enumerable.Range(0, 124).Select(offset => Point($"reg.{offset}", "uint16", offset));
        var tail = Enumerable.Range(126, 124).Select(offset => Point($"reg.{offset}", "uint16", offset));
        var plan = ModbusReadPlan.Build(Catalog([.. coils, .. registers, Point("double", "int32", 124), .. tail]));

        Assert.Empty(plan.Issues);
        Assert.Equal(new (byte, ushort, ushort, int)[]
        {
            (1, 0, 2000, 250), (1, 2000, 1, 1),
            (3, 0, 124, 248), (3, 124, 125, 250), (3, 249, 1, 2)
        }, plan.Blocks.Select(block => (block.FunctionCode, block.Start, block.Quantity, block.DataByteCount)));
        Assert.Equal("double", plan.Blocks[3].TagIds.First());
    }

    [Fact]
    public void AllPointsInSameStartTailAndChainedOverlapsAreExcluded()
    {
        var plan = ModbusReadPlan.Build(Catalog(
        [
            Point("group.alpha", "int32", 10),
            Point("group.beta", "uint32", 11, access: "wo"),
            Point("group.gamma", "uint16", 12),
            Point("group.delta", "uint16", 12),
            Point("group.free", "uint16", 13),
            Point("other.gamma", "bool", 12, "discreteInput")
        ]));

        Assert.Equal(new[] { "group.free", "other.gamma" }, plan.Blocks.SelectMany(block => block.TagIds));
        Assert.Equal(new[] { "group.alpha", "group.beta", "group.delta", "group.gamma" },
            plan.Issues.Where(issue => issue.Diagnostic.Code == "HMI013").Select(issue => issue.TagId!).Distinct().Order());
        Assert.Contains(plan.Issues, issue => issue.Diagnostic is { Path: "/tags/0/address/modbus", Code: "HMI013" } &&
            issue.Diagnostic.Message.Contains("group.alpha") && issue.Diagnostic.Message.Contains("group.beta") &&
            issue.Diagnostic.Message.Contains("/tags/1/address/modbus") && issue.Diagnostic.Message.Contains("11–11"));
    }

    [Fact]
    public void PlanIgnoresUnusableMappingsAndRequiresByteOrderInTheOriginalJson()
    {
        var tags = new[]
        {
            Point("unsetOrder", "float32", 20),
            Point("confirmed", "float32", 22, rawType: "float32", access: "rw"),
            Point("oneWord", "uint16", 24),
            Point("unknownType", "float64", 25),
            Point("unsupportedTarget", "string", 26, rawType: "int16"),
            Point("duplicate", "uint16", 27),
            Point("duplicate", "bool", 27, "coil", device: "off"),
            Point("off", "uint16", 28, device: "off"),
            Point("sim", "uint16", 29, device: "sim"),
            Point("rtu", "uint16", 30, device: "rtu"),
            Point("badSpan", "float32", 65535),
            Point("writeOnly", "uint16", 31, access: "wo"),
            Point("missing", "uint16", 0) with { Address = null },
            Point("ambiguousDevice", "uint16", 33, device: "ambiguous")
        };
        var catalog = Catalog(tags,
            [
                Unit, Unit with { Id = "off", Enabled = false }, new("sim", "simulator", true),
                new("rtu", "modbus-rtu", true, Modbus: new(1, SerialPort: "COM1", BaudRate: 9600)),
                Unit with { Id = "ambiguous" }, new("ambiguous", "simulator", true)
            ],
            json =>
            {
                json["tags"]![0]!["address"]!["modbus"]!.AsObject().Remove("byteOrder");
                json["tags"]![2]!["address"]!["modbus"]!.AsObject().Remove("byteOrder");
            });
        Assert.Equal("ABCD", catalog.Data.Tags[0].Address!.Modbus!.ByteOrder);
        var plan = ModbusReadPlan.Build(catalog);
        Assert.Equal(new[] { "confirmed", "oneWord" }, Assert.Single(plan.Blocks).TagIds);
        Assert.Equal(7, plan.Issues.Count);
        Assert.Contains(plan.Issues, issue => issue.TagId == "unsetOrder" && issue.Diagnostic.Path.EndsWith("/byteOrder"));
        Assert.Contains(plan.Issues, issue => issue.TagId == "unknownType" && issue.Diagnostic.Path.EndsWith("/rawType"));
        Assert.Contains(plan.Issues, issue => issue.TagId == "unsupportedTarget" && issue.Diagnostic.Path.EndsWith("/dataType"));
        Assert.Contains(plan.Issues, issue => issue.TagId == "duplicate" && issue.Diagnostic.Code == "HMI003");
        Assert.Contains(plan.Issues, issue => issue.DeviceId == "ambiguous" && issue.Diagnostic.Path == "/devices/4/id");
        Assert.Contains(plan.Issues, issue => issue.TagId == "missing" && issue.Diagnostic.Path.EndsWith("/modbus"));
        Assert.Contains(plan.Issues, issue => issue.TagId == "badSpan" && issue.Diagnostic.Message.Contains("65535–65536"));
    }

    [Fact]
    public void ReadsBitsLeastSignificantFirstStartingAtTheRequestedOffset()
    {
        var tags = Enumerable.Range(101, 10).Select(offset => Point($"bit.{offset}", "bool", offset, "discreteInput"));
        var block = Assert.Single(ModbusReadPlan.Build(Catalog(tags.ToArray())).Blocks);
        var values = ModbusValueDecoder.Decode(block, [0x81, 0x02]);
        Assert.All(values, value => Assert.Null(value.Issue));
        Assert.Equal(new[] { "bit.101", "bit.108", "bit.110" },
            values.Where(value => value.Value.GetBoolean()).Select(value => value.TagId));
    }

    [Fact]
    public void DecodesIndependentSampleConstantsAndAppliesScaleAndBiasOnce()
    {
        var block = Assert.Single(ModbusReadPlan.Build(Catalog(
        [
            Point("BCDEMO.Temp", "float32", 32768, "inputRegister"),
            Point("BCDEMO.Speed", "uint16", 32770, "inputRegister"),
            Point("BCDEMO.Count", "uint32", 32771, "inputRegister"),
            Point("TempFloat", "float32", 32773, "inputRegister"),
            Point("TempScaled", "float32", 32775, "inputRegister", rawType: "uint16", scale: 0.1),
            Point("Bias", "float64", 32776, "inputRegister", rawType: "int16", scale: 2, bias: 1.5)
        ])).Blocks);

        var result = ModbusValueDecoder.Decode(block, Convert.FromHexString("41C80000 05DC 0001E240 4279999A 0270 FFFE".Replace(" ", "")));
        Assert.All(result, value => Assert.Null(value.Issue));
        Assert.Equal(25f, result[0].Value.GetSingle());
        Assert.Equal(1500, result[1].Value.GetInt32());
        Assert.Equal(123456u, result[2].Value.GetUInt32());
        Assert.Equal(62.4f, result[3].Value.GetSingle());
        Assert.Equal(62.4f, result[4].Value.GetSingle());
        Assert.Equal(-2.5, result[5].Value.GetDouble());
    }

    [Theory]
    [InlineData("ABCD", "12345678", "FED4")]
    [InlineData("BADC", "34127856", "D4FE")]
    [InlineData("CDAB", "56781234", "FED4")]
    [InlineData("DCBA", "78563412", "D4FE")]
    public void DecodesAllByteOrdersForOneAndTwoRegisters(string order, string twoWords, string oneWord)
    {
        var block = Assert.Single(ModbusReadPlan.Build(Catalog(
            [Point("count", "uint32", 0, order: order), Point("signed", "int16", 2, order: order)])).Blocks);
        var result = ModbusValueDecoder.Decode(block, Convert.FromHexString(twoWords + oneWord));
        Assert.All(result, value => Assert.Null(value.Issue));
        Assert.Equal(305419896u, result[0].Value.GetUInt32());
        Assert.Equal(-300, result[1].Value.GetInt16());
    }

    [Theory]
    [InlineData("int16", "8000", -32768L)]
    [InlineData("int16", "7FFF", 32767L)]
    [InlineData("uint16", "FFFF", 65535L)]
    [InlineData("int32", "80000000", -2147483648L)]
    [InlineData("int32", "7FFFFFFF", 2147483647L)]
    [InlineData("uint32", "FFFFFFFF", 4294967295L)]
    [InlineData("uint32", "00000000", 0L)]
    public void DecodesIntegerBoundariesWithoutLosingPrecision(string type, string data, long expected)
    {
        var block = Assert.Single(ModbusReadPlan.Build(Catalog([Point("number", type, 0)])).Blocks);
        var result = Assert.Single(ModbusValueDecoder.Decode(block, Convert.FromHexString(data)));
        Assert.Null(result.Issue);
        Assert.Equal(expected, result.Value.GetInt64());
    }

    [Theory]
    [InlineData("float32", "float32", "7F800000", 1)]
    [InlineData("float32", "float64", "FF800000", 1)]
    [InlineData("float32", "float32", "7FC00000", 1)]
    [InlineData("float32", "float32", "7F7FFFFF", 2)]
    [InlineData("uint16", "float64", "FFFF", double.MaxValue)]
    [InlineData("uint16", "int16", "FFFF", 1)]
    [InlineData("int16", "uint16", "FFFF", 1)]
    [InlineData("uint16", "int16", "0270", 0.1)]
    public void RejectsNonFiniteOutOfRangeAndFractionalIntegerResults(string raw, string type, string data, double scale)
    {
        var block = Assert.Single(ModbusReadPlan.Build(Catalog([Point("counter", type, 0, rawType: raw, scale: scale)])).Blocks);
        var result = Assert.Single(ModbusValueDecoder.Decode(block, Convert.FromHexString(data)));
        Assert.Equal(JsonValueKind.Null, result.Value.ValueKind);
        Assert.Equal("HMI_MODBUS_READ_VALUE", result.Issue?.Code);
    }

    [Fact]
    public void RejectsShortAndLongPayloadsAndKeepsOtherPointsOnASingleInvalidValue()
    {
        var block = Assert.Single(ModbusReadPlan.Build(Catalog(
            [Point("bad", "float32", 0), Point("good", "uint16", 2)])).Blocks);
        foreach (var size in new[] { 5, 7 })
            Assert.All(ModbusValueDecoder.Decode(block, new byte[size]), result =>
            {
                Assert.Equal(JsonValueKind.Null, result.Value.ValueKind);
                Assert.Contains("6 字节", result.Issue!.Message);
            });
        var values = ModbusValueDecoder.Decode(block, Convert.FromHexString("7FC0000005DC"));
        Assert.NotNull(values[0].Issue);
        Assert.Null(values[1].Issue);
        Assert.Equal(1500, values[1].Value.GetInt32());
    }

    private static TagDefinition Point(string id, string target, int offset, string area = "holdingRegister",
        string? rawType = null, string order = "ABCD", double scale = 1, double bias = 0, string device = "unit", string access = "ro") =>
        new(id, id.Split('.')[^1], target, access, device, Address: new(Modbus:
            new(area, offset, order, scale, bias) { RawType = rawType }));

    private static ProjectFile<TagCatalog> Catalog(TagDefinition[] tags, DeviceDefinition[]? devices = null,
        Action<JsonObject>? edit = null)
    {
        var json = JsonSerializer.SerializeToNode(new TagCatalog("1.0", devices ?? [Unit], tags), HmiJson.Options)!.AsObject();
        edit?.Invoke(json);
        return ProjectLoader.Parse<TagCatalog>(JsonSerializer.SerializeToUtf8Bytes(json, HmiJson.Options), "tags.json");
    }
}
