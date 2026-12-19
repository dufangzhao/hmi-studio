using System.Buffers.Binary;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Hmi.Core;
using Hmi.Core.ModbusCodegen;
using Hmi.Runtime.Modbus;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class ModbusBitAndCodegenTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly DeviceDefinition Unit = new("unit", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502));
    private static readonly DeviceDefinition MbDevice = new("mb", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502));

    [Theory]
    [InlineData("ABCD", "8081")]
    [InlineData("BADC", "8180")]
    public void DecodesRegisterBitsAtZeroSevenFifteen(string byteOrder, string wireHex)
    {
        var catalog = Catalog(
        [
            Point("bit0", "bool", 10, rawType: "uint16", byteOrder: byteOrder, bitOffset: 0),
            Point("bit7", "bool", 10, rawType: "uint16", byteOrder: byteOrder, bitOffset: 7),
            Point("bit15", "bool", 10, rawType: "uint16", byteOrder: byteOrder, bitOffset: 15),
            Point("bit3", "bool", 10, rawType: "uint16", byteOrder: byteOrder, bitOffset: 3)
        ]);
        var plan = ModbusReadPlan.Build(catalog);
        Assert.Empty(plan.Issues);
        var block = Assert.Single(plan.Blocks);
        Assert.Equal((ushort)1, block.Quantity);
        Assert.Equal((byte)4, block.FunctionCode);
        var result = ModbusValueDecoder.Decode(block, Convert.FromHexString(wireHex));
        Assert.All(result, value => Assert.Null(value.Issue));
        var values = result.ToDictionary(item => item.TagId, item => item.Value.GetBoolean());
        Assert.True(values["bit0"]);
        Assert.False(values["bit3"]);
        Assert.True(values["bit7"]);
        Assert.True(values["bit15"]);
    }

    [Fact]
    public void MergesMultipleRegisterBitsIntoSingleReadBlock()
    {
        var catalog = Catalog(
        [
            Point("status.15", "bool", 32768, rawType: "uint16", bitOffset: 15),
            Point("status.0", "bool", 32768, rawType: "uint16", bitOffset: 0),
            Point("status.7", "bool", 32768, rawType: "uint16", bitOffset: 7),
            Point("status.3", "bool", 32768, rawType: "uint16", bitOffset: 3)
        ]);
        var plan = ModbusReadPlan.Build(catalog);
        Assert.Empty(plan.Issues);
        var block = Assert.Single(plan.Blocks);
        Assert.Equal((ushort)32768, block.Start);
        Assert.Equal((ushort)1, block.Quantity);
        Assert.Equal(2, block.DataByteCount);
        Assert.Equal(new[] { "status.0", "status.3", "status.7", "status.15" }, block.TagIds);
        var decoded = ModbusValueDecoder.Decode(block, Convert.FromHexString("8089"));
        var values = decoded.ToDictionary(item => item.TagId, item => item.Value.GetBoolean());
        Assert.True(values["status.0"]);
        Assert.True(values["status.3"]);
        Assert.True(values["status.7"]);
        Assert.True(values["status.15"]);
    }

    [Theory]
    [InlineData("""{"area":"inputRegister","offset":0,"bitOffset":16}""")]
    [InlineData("""{"area":"inputRegister","offset":0,"bitOffset":-1}""")]
    [InlineData("""{"area":"inputRegister","offset":0,"bitOffset":1.5}""")]
    [InlineData("""{"area":"coil","offset":0,"bitOffset":0}""")]
    [InlineData("""{"area":"discreteInput","offset":0,"bitOffset":0}""")]
    public void SchemaRejectsInvalidBitOffset(string modbus)
    {
        var json = "{\"schemaVersion\":\"1.0\",\"devices\":[{\"id\":\"unit\",\"protocol\":\"modbus-tcp\",\"enabled\":true," +
            "\"modbus\":{\"host\":\"127.0.0.1\",\"port\":502,\"unitId\":1}}],\"tags\":[{\"id\":\"x\",\"name\":\"X\"," +
            "\"dataType\":\"bool\",\"access\":\"ro\",\"deviceId\":\"unit\",\"address\":{\"modbus\":" + modbus + "}}]}";
        var error = Assert.Throws<ProjectFileException>(() =>
            ProjectLoader.Parse<TagCatalog>(Encoding.UTF8.GetBytes(json), "tags.json"));
        Assert.Contains(error.Diagnostics, item => item.Code == "HMI011" &&
            item.Path == "/tags/0/address/modbus/bitOffset");
    }

    [Theory]
    [InlineData("int16", null, 1, 0, null, "ro", "/tags/0/dataType")]
    [InlineData("bool", "int32", 1, 0, null, "ro", "/tags/0/address/modbus/rawType")]
    [InlineData("bool", null, 2, 0, null, "ro", "/tags/0/address/modbus/scale")]
    [InlineData("bool", null, 1, 1, null, "ro", "/tags/0/address/modbus/bias")]
    [InlineData("bool", null, 1, 0, "fc06", "ro", "/tags/0/address/modbus/writeFunc")]
    [InlineData("bool", null, 1, 0, null, "wo", "/tags/0/access")]
    public void AddressErrorsRejectsInvalidRegisterBitCombinations(string dataType, string? rawType, double scale,
        double bias, string? writeFunc, string access, string path)
    {
        var catalog = Catalog(
        [
            Point("bad", dataType, 10, "holdingRegister", rawType: rawType, scale: scale, bias: bias,
                writeFunc: writeFunc, bitOffset: 3, access: access)
        ]);
        var mapping = Assert.Single(ModbusMapping.FromCatalog(catalog));
        var errors = mapping.AddressErrors("tags.json").ToArray();
        Assert.Contains(errors, error => error.Code == "HMI011" && error.Path == path);
    }

    [Theory]
    [InlineData("inputRegister", "int16", "rw")]
    [InlineData("inputRegister", "int16", "wo")]
    [InlineData("discreteInput", "bool", "rw")]
    [InlineData("discreteInput", "bool", "wo")]
    public void AddressErrorsRejectsWritableAccessOnReadOnlyModbusAreas(string area, string dataType, string access)
    {
        var catalog = Catalog([Point("bad", dataType, 10, area, rawType: dataType == "bool" ? null : "int16", access: access)]);
        var mapping = Assert.Single(ModbusMapping.FromCatalog(catalog));
        var errors = mapping.AddressErrors("tags.json").ToArray();
        Assert.Contains(errors, error => error.Code == "HMI011" && error.Path == "/tags/0/address/modbus/area");
    }

    [Theory]
    [InlineData("coil", "bool", "ro")]
    [InlineData("discreteInput", "bool", "ro")]
    [InlineData("holdingRegister", "int16", "ro")]
    [InlineData("inputRegister", "int16", "ro")]
    [InlineData("coil", "bool", "rw")]
    [InlineData("holdingRegister", "int16", "wo")]
    public void AddressErrorsAllowsCompatibleModbusAreaAndAccess(string area, string dataType, string access)
    {
        var catalog = Catalog([Point("ok", dataType, 10, area, rawType: dataType == "bool" ? null : "int16", access: access)]);
        var mapping = Assert.Single(ModbusMapping.FromCatalog(catalog));
        Assert.Empty(mapping.AddressErrors("tags.json"));
    }

    [Fact]
    public void AddressErrorsDoesNotBlockLegacyReservedInputRegisterOnNonModbusDevice()
    {
        var catalog = Catalog(
            [Point("sim.rw", "float32", 420, "inputRegister", rawType: null, access: "rw", device: "sim")],
            [new DeviceDefinition("sim", "simulator", true)]);
        var mapping = Assert.Single(ModbusMapping.FromCatalog(catalog));
        Assert.Empty(mapping.AddressErrors("tags.json"));
    }

    [Fact]
    public void ModelAddressErrorsRejectOutOfRangeAndBitAreaBitOffsets()
    {
        var tags = new[]
        {
            new TagDefinition("reg", "Reg", "bool", "ro", "unit",
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", 10)
                {
                    RawType = "uint16",
                    BitOffset = 16
                })),
            new TagDefinition("coil", "Coil", "bool", "ro", "unit",
                Address: new TagAddress(Modbus: new ModbusAddress("coil", 10) { BitOffset = 0 }))
        };
        var catalog = new TagCatalog("1.0", [Unit], tags);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(catalog, HmiJson.Options);
        var file = new ProjectFile<TagCatalog>("tags.json", catalog,
            JsonSerializer.SerializeToElement(catalog, HmiJson.Options), bytes, ProjectLoader.Hash(bytes));
        var mappings = ModbusMapping.FromCatalog(file).ToArray();
        Assert.Contains(mappings[0].AddressErrors("tags.json"),
            item => item.Code == "HMI011" && item.Path == "/tags/0/address/modbus/bitOffset");
        Assert.Contains(mappings[1].AddressErrors("tags.json"),
            item => item.Code == "HMI011" && item.Path == "/tags/1/address/modbus/bitOffset");
    }

    [Fact]
    public void RegisterBitMappingHasWidthOneAndNoReadAdvice()
    {
        var catalog = Catalog([Point("bit", "bool", 10, rawType: "uint16", bitOffset: 3)]);
        var mapping = Assert.Single(ModbusMapping.FromCatalog(catalog));
        Assert.True(mapping.IsRegisterBit);
        Assert.Equal(1, mapping.Width);
        Assert.False(mapping.IsReservation);
        Assert.Empty(mapping.AddressErrors("tags.json"));
        Assert.Null(mapping.ReadAdvice("tags.json"));
        Assert.Equal(1, PhysicalTarget.Resolve(Unit, mapping.Tag, null)!.Value.Width);

        var plain = Assert.Single(ModbusMapping.FromCatalog(Catalog([Point("plain", "bool", 10)])));
        var advice = plain.ReadAdvice("tags.json");
        Assert.NotNull(advice);
        Assert.Equal("HMI_TAG_ADDRESS_ADVICE", advice.Code);
        Assert.Contains("bitOffset", advice.Message);
        Assert.Contains("位区", advice.Message);

        var simulator = Catalog([Point("sim.bit", "bool", 10, rawType: null, bitOffset: 3, device: "sim")],
            [new DeviceDefinition("sim", "simulator", true)]);
        var simMapping = Assert.Single(ModbusMapping.FromCatalog(simulator));
        Assert.True(simMapping.IsRegisterBit);
        Assert.False(simMapping.IsReservation);
        Assert.Equal(1, simMapping.Width);
    }

    [Fact]
    public void RegisterBitWriteAccessIsBlockedAndWriteEncoderRejectsIt()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json =>
        {
            json["devices"]!.AsArray().Add(JsonNode.Parse(
                """{"id":"mb","protocol":"modbus-tcp","enabled":true,"modbus":{"host":"127.0.0.1","port":502,"unitId":1}}"""));
            json["tags"]!.AsArray().Add(JsonNode.Parse(
                """{"id":"bit","name":"Bit","dataType":"bool","access":"rw","deviceId":"mb","address":{"modbus":{"area":"holdingRegister","offset":32768,"bitOffset":3,"rawType":"uint16"}}}"""));
        });
        var load = fixture.Load();
        Assert.NotNull(load.Snapshot);
        var diagnostic = Assert.Single(load.Report.Diagnostics, item => item.Code == "HMI_WRITE_POLICY");
        Assert.Equal("/tags/5/access", diagnostic.Path);
        Assert.Contains("禁止设为可写权限", diagnostic.Message);
        var catalog = load.Snapshot!.Tags;
        var device = catalog.Data.Devices.Single(item => item.Id == "mb");
        var tag = catalog.Data.Tags.Single(item => item.Id == "bit");
        Assert.False(ProjectValidator.HasLiveWritePolicy(device, tag));
        var exception = Assert.Throws<ArgumentException>(() =>
            ModbusWriteEncoder.Encode(catalog, device, tag, JsonSerializer.SerializeToElement(true)));
        Assert.Contains("禁止写入", exception.Message);
    }

    [Fact]
    public void ReadOnlyTagWithLegacyAllowWriteTrueIsPlannedAndGeneratedAsReadOnly()
    {
        var roLegacyBool = new TagDefinition(
            "RO.LegacyBool", "旧只读布尔", "bool", "ro", MbDevice.Id,
            Address: new(Modbus: new("holdingRegister", 32768, ByteOrder: "ABCD") { RawType = "uint16" }),
            AllowWrite: true);
        var roLegacyNum = new TagDefinition(
            "RO.LegacyNum", "旧只读数值", "uint16", "ro", MbDevice.Id,
            Address: new(Modbus: new("holdingRegister", 32769, ByteOrder: "ABCD") { RawType = "uint16" }),
            AllowWrite: true);
        var unmappedRoLegacy = new TagDefinition("RO.Unmapped", "旧未映射只读", "bool", "ro", MbDevice.Id, AllowWrite: true);
        var catalog = new TagCatalog("1.0", [MbDevice], [roLegacyBool, roLegacyNum, unmappedRoLegacy]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);

        var planned = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, MbDevice.Id, Scope: "repackAll"));
        Assert.All(planned.Items, item =>
        {
            Assert.Equal("plcToModbus", item.Direction);
            Assert.Null(item.WriteFunc);
        });

        var mappedCatalog = new TagCatalog("1.0", [MbDevice], [roLegacyNum]);
        var mappedElement = JsonSerializer.SerializeToElement(mappedCatalog, HmiJson.Options);
        var code = TwinCatModbusCodegen.Generate(mappedCatalog, new ModbusCodegenRequest(mappedElement, MbDevice.Id));
        var row = Assert.Single(code.Entries, item => item.TagId == "RO.LegacyNum");
        Assert.Equal("PLC -> Modbus", row.Direction);
        Assert.DoesNotContain("HMI -> PLC", code.StProgram);
    }

    [Fact]
    public void FindOverlapsImplementsWordAndBitMatrix()
    {
        // Word-word overlap and adjacent non-overlap.
        Assert.Single(Overlaps(Point("w1", "int16", 10), Point("w2", "uint16", 10)));
        Assert.Empty(Overlaps(Point("w1", "int16", 10), Point("w2", "uint16", 11)));

        // Word-bit same offset.
        var same = Assert.Single(Overlaps(
            Point("w", "int16", 10),
            Point("b", "bool", 10, rawType: "uint16", bitOffset: 0)));
        Assert.Contains("位偏移 0", same.Diagnostic.Message);

        // Word covers a bit inside its span; every affected bit is reported.
        var covered = Assert.Single(Overlaps(
            Point("w", "int32", 10),
            Point("b", "bool", 11, rawType: "uint16", bitOffset: 3)));
        Assert.Contains("位偏移 3", covered.Diagnostic.Message);
        Assert.Contains("bit 3", covered.Diagnostic.Message);
        Assert.Single(Overlaps(
            Point("w", "int32", 9),
            Point("b", "bool", 10, rawType: "uint16", bitOffset: 15)));
        var many = Overlaps(
            Point("w", "int32", 10),
            Point("b0", "bool", 10, rawType: "uint16", bitOffset: 0),
            Point("b1", "bool", 11, rawType: "uint16", bitOffset: 15));
        Assert.Equal(2, many.Count);

        // Same register with different bit offsets is legal sharing.
        Assert.Empty(Overlaps(
            Point("b0", "bool", 10, rawType: "uint16", bitOffset: 0),
            Point("b15", "bool", 10, rawType: "uint16", bitOffset: 15)));
        Assert.Empty(Overlaps(
            Point("b0", "bool", 10, rawType: "uint16", bitOffset: 3),
            Point("b1", "bool", 11, rawType: "uint16", bitOffset: 3)));

        // Same register and same bit offset conflict with the bit offset in the message.
        var duplicate = Assert.Single(Overlaps(
            Point("b0", "bool", 10, rawType: "uint16", bitOffset: 7),
            Point("b1", "bool", 10, rawType: "uint16", bitOffset: 7)));
        Assert.Contains("位偏移 7", duplicate.Diagnostic.Message);
        Assert.Contains("bit 7", duplicate.Diagnostic.Message);
    }

    [Fact]
    public void PlannerAppliesTf6250DefaultsAndSkipsUnsupportedTypes()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Unmapped("run", "bool", group: "A"),
            Unmapped("alarm", "bool", group: "A"),
            Unmapped("signed", "int16"),
            Unmapped("speed", "uint16"),
            Unmapped("net", "int32"),
            Unmapped("count", "uint32"),
            Unmapped("temp", "float32"),
            Unmapped("ready", "bool", access: "rw"),
            Unmapped("setpoint", "int16", access: "rw"),
            Unmapped("wide", "float32", access: "rw"),
            Unmapped("text", "string"),
            Unmapped("double", "float64")
        ]);
        var response = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(
            JsonSerializer.SerializeToElement(catalog, HmiJson.Options), "mb"));
        Assert.Equal("beckhoff-tf6250", response.Preset);
        Assert.Equal(32768, response.BaseOffset);
        Assert.Equal("compact", response.Mode);
        Assert.Equal("packBits", response.BoolMode);
        Assert.Equal("unmappedOnly", response.Scope);
        Assert.Equal(10, response.AssignedCount);
        Assert.Equal(0, response.PreservedCount);
        Assert.Equal(2, response.SkippedCount);
        Assert.Equal(3, response.BlockCountEstimate);
        Assert.Empty(response.Errors);
        Assert.Equal(12, response.Items.Count);
        Assert.Equal(12, response.Tags.Count);

        var items = response.Items.ToDictionary(item => item.TagId);
        Assert.Equal("assigned", items["run"].Status);
        Assert.Equal("inputRegister", items["run"].Address!.Area);
        Assert.Equal(32768, items["run"].Address!.Offset);
        Assert.Equal(0, items["run"].Address!.BitOffset);
        Assert.Equal("uint16", items["run"].Address!.RawType);
        Assert.Equal("ABCD", items["run"].Address!.ByteOrder);
        Assert.Equal(1, items["run"].Address!.Scale);
        Assert.Equal(0, items["run"].Address!.Bias);
        Assert.Equal(32768, items["alarm"].Address!.Offset);
        Assert.Equal(1, items["alarm"].Address!.BitOffset);
        Assert.Equal(32769, items["signed"].Address!.Offset);
        Assert.Equal("int16", items["signed"].Address!.RawType);
        Assert.Equal("ABCD", items["signed"].Address!.ByteOrder);
        Assert.Equal(32771, items["net"].Address!.Offset);
        Assert.Equal("int32", items["net"].Address!.RawType);
        Assert.Equal("CDAB", items["net"].Address!.ByteOrder);
        Assert.Equal(32775, items["temp"].Address!.Offset);
        Assert.Equal("CDAB", items["temp"].Address!.ByteOrder);
        Assert.Equal("coil", items["ready"].Address!.Area);
        Assert.Equal(32768, items["ready"].Address!.Offset);
        Assert.Equal("fc05", items["ready"].Address!.WriteFunc);
        Assert.Null(items["ready"].Address!.BitOffset);
        Assert.Equal("holdingRegister", items["setpoint"].Address!.Area);
        Assert.Equal("fc06", items["setpoint"].Address!.WriteFunc);
        Assert.Equal("fc16", items["wide"].Address!.WriteFunc);
        Assert.Equal(32769, items["wide"].Address!.Offset);
        Assert.Equal("skipped", items["text"].Status);
        Assert.Contains("string", items["text"].Reason);
        Assert.Equal("skipped", items["double"].Status);
        Assert.Contains("float64", items["double"].Reason);
        Assert.Equal(2, response.Warnings.Count);

        var updated = ProjectLoader.Parse<TagCatalog>(
            JsonSerializer.SerializeToUtf8Bytes(new TagCatalog("1.0", [MbDevice], response.Tags), HmiJson.Options),
            "tags.json");
        Assert.Empty(ModbusMapping.FindOverlaps(ModbusMapping.FromCatalog(updated), "tags.json"));
        Assert.Empty(ModbusMapping.FromCatalog(updated).SelectMany(mapping => mapping.AddressErrors("tags.json")));
    }

    [Fact]
    public void PlannerSupportsBitAreaAndGenericZeroTemplate()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Unmapped("flag", "bool"),
            Unmapped("word", "int16"),
            Unmapped("dword", "int32"),
            Unmapped("coil", "bool", access: "rw"),
            Unmapped("setpoint", "int16", access: "rw"),
            Unmapped("wide", "float32", access: "rw")
        ]);
        var response = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(
            JsonSerializer.SerializeToElement(catalog, HmiJson.Options), "mb",
            Preset: "generic-zero", BoolMode: "bitArea", Scope: "repackAll"));
        Assert.Equal("generic-zero", response.Preset);
        Assert.Equal(0, response.BaseOffset);
        Assert.Equal("bitArea", response.BoolMode);
        Assert.Equal("repackAll", response.Scope);
        Assert.Equal(6, response.AssignedCount);
        var items = response.Items.ToDictionary(item => item.TagId);
        Assert.Equal("discreteInput", items["flag"].Address!.Area);
        Assert.Equal(0, items["flag"].Address!.Offset);
        Assert.Null(items["flag"].Address!.BitOffset);
        Assert.Null(items["flag"].Address!.RawType);
        Assert.Equal("inputRegister", items["word"].Address!.Area);
        Assert.Equal(0, items["word"].Address!.Offset);
        Assert.Equal("ABCD", items["word"].Address!.ByteOrder);
        Assert.Equal(1, items["dword"].Address!.Offset);
        Assert.Equal("ABCD", items["dword"].Address!.ByteOrder);
        Assert.Equal("coil", items["coil"].Address!.Area);
        Assert.Equal(0, items["coil"].Address!.Offset);
        Assert.Equal("fc05", items["coil"].Address!.WriteFunc);
        Assert.Equal(0, items["setpoint"].Address!.Offset);
        Assert.Equal("ABCD", items["setpoint"].Address!.ByteOrder);
        Assert.Equal(1, items["wide"].Address!.Offset);
        Assert.Equal("ABCD", items["wide"].Address!.ByteOrder);
    }

    [Fact]
    public void PlannerCompactAndGroupedModesDifferByGroupGapAndNewWord()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Unmapped("a.flag1", "bool", group: "A"),
            Unmapped("a.flag2", "bool", group: "A"),
            Unmapped("a.value", "int16", group: "A"),
            Unmapped("b.flag1", "bool", group: "B"),
            Unmapped("b.value", "int16", group: "B"),
            Unmapped("c.value", "int16", group: "C")
        ]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var compact = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb", Mode: "compact"));
        var compactItems = compact.Items.ToDictionary(item => item.TagId);
        Assert.Equal(32768, compactItems["a.flag1"].Address!.Offset);
        Assert.Equal(0, compactItems["a.flag1"].Address!.BitOffset);
        Assert.Equal(32768, compactItems["a.flag2"].Address!.Offset);
        Assert.Equal(1, compactItems["a.flag2"].Address!.BitOffset);
        Assert.Equal(32769, compactItems["a.value"].Address!.Offset);
        Assert.Equal(32768, compactItems["b.flag1"].Address!.Offset);
        Assert.Equal(2, compactItems["b.flag1"].Address!.BitOffset);
        Assert.Equal(32770, compactItems["b.value"].Address!.Offset);
        Assert.Equal(32771, compactItems["c.value"].Address!.Offset);

        var grouped = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb",
            Mode: "grouped", GroupGap: 10));
        var groupedItems = grouped.Items.ToDictionary(item => item.TagId);
        Assert.Equal(32768, groupedItems["a.flag1"].Address!.Offset);
        Assert.Equal(0, groupedItems["a.flag1"].Address!.BitOffset);
        Assert.Equal(32768, groupedItems["a.flag2"].Address!.Offset);
        Assert.Equal(1, groupedItems["a.flag2"].Address!.BitOffset);
        Assert.Equal(32769, groupedItems["a.value"].Address!.Offset);
        Assert.Equal(32780, groupedItems["b.flag1"].Address!.Offset);
        Assert.Equal(0, groupedItems["b.flag1"].Address!.BitOffset);
        Assert.Equal(32781, groupedItems["b.value"].Address!.Offset);
        Assert.Equal(32792, groupedItems["c.value"].Address!.Offset);
    }

    [Fact]
    public void PlannerUnmappedOnlyPreservesExistingAndAvoidsOccupiedSlots()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("existing.bit", "bool", 32768, device: "mb", rawType: "uint16", bitOffset: 3),
            Point("existing.word", "uint16", 32770, device: "mb", rawType: "uint16"),
            Point("existing.pack", "bool", 32768, area: "coil", device: "mb", access: "rw",
                writeFunc: "fc05", allowWrite: true),
            Unmapped("new.flag1", "bool"),
            Unmapped("new.flag2", "bool"),
            Unmapped("new.value", "int16"),
            Unmapped("new.coil", "bool", access: "rw")
        ]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var preserved = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb", Scope: "unmappedOnly"));
        Assert.Equal(3, preserved.PreservedCount);
        Assert.Equal(4, preserved.AssignedCount);
        Assert.Equal(0, preserved.SkippedCount);
        var items = preserved.Items.ToDictionary(item => item.TagId);
        Assert.Equal("preserved", items["existing.bit"].Status);
        Assert.Equal(32768, items["existing.bit"].Address!.Offset);
        Assert.Equal(3, items["existing.bit"].Address!.BitOffset);
        Assert.Equal("plcToModbus", items["existing.bit"].Direction);
        Assert.Equal("preserved", items["existing.word"].Status);
        Assert.Equal(32770, items["existing.word"].Address!.Offset);
        Assert.Equal("plcToModbus", items["existing.word"].Direction);
        Assert.Equal("preserved", items["existing.pack"].Status);
        Assert.Equal("hmiToPlc", items["existing.pack"].Direction);
        Assert.True(items["existing.pack"].AllowWrite);
        Assert.True(preserved.Tags.Single(tag => tag.Id == "existing.pack").AllowWrite);
        Assert.Equal("plcToModbus", items["new.flag1"].Direction);
        Assert.Equal("hmiToPlc", items["new.coil"].Direction);
        Assert.Equal("plcToModbus", items["new.value"].Direction);
        Assert.Equal(32769, items["new.flag1"].Address!.Offset);
        Assert.Equal(0, items["new.flag1"].Address!.BitOffset);
        Assert.Equal(32769, items["new.flag2"].Address!.Offset);
        Assert.Equal(1, items["new.flag2"].Address!.BitOffset);
        Assert.Equal(32771, items["new.value"].Address!.Offset);
        Assert.Equal(32769, items["new.coil"].Address!.Offset);
        var updated = ProjectLoader.Parse<TagCatalog>(
            JsonSerializer.SerializeToUtf8Bytes(new TagCatalog("1.0", [MbDevice], preserved.Tags), HmiJson.Options),
            "tags.json");
        Assert.Empty(ModbusMapping.FindOverlaps(ModbusMapping.FromCatalog(updated), "tags.json"));

        var repacked = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb", Scope: "repackAll"));
        Assert.Equal(0, repacked.PreservedCount);
        Assert.Equal(7, repacked.AssignedCount);
        Assert.Equal(0, repacked.SkippedCount);
        var repackedUpdated = ProjectLoader.Parse<TagCatalog>(
            JsonSerializer.SerializeToUtf8Bytes(new TagCatalog("1.0", [MbDevice], repacked.Tags), HmiJson.Options),
            "tags.json");
        var repackedMappings = ModbusMapping.FromCatalog(repackedUpdated).ToArray();
        Assert.Empty(ModbusMapping.FindOverlaps(repackedMappings, "tags.json"));
        Assert.Empty(repackedMappings.SelectMany(mapping => mapping.AddressErrors("tags.json")));
    }

    [Fact]
    public void PlannerPreservesFloat64WithExplicitRawTypeAndProtectsAddressOverflow()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("double", "float64", 100, device: "mb", rawType: "uint16", scale: 0.1),
            Unmapped("a", "int32"),
            Unmapped("b", "int32")
        ]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var preserved = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb"));
        var items = preserved.Items.ToDictionary(item => item.TagId);
        Assert.Equal("preserved", items["double"].Status);
        Assert.Equal(32768, items["a"].Address!.Offset);
        Assert.Equal(32770, items["b"].Address!.Offset);

        var repacked = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb", Scope: "repackAll"));
        var doubleItem = repacked.Items.Single(item => item.TagId == "double");
        Assert.Equal("assigned", doubleItem.Status);
        Assert.Equal(32768, doubleItem.Address!.Offset);
        Assert.Equal("uint16", doubleItem.Address!.RawType);
        Assert.Equal(0.1, doubleItem.Address!.Scale);
        Assert.Equal(32769, repacked.Items.Single(item => item.TagId == "a").Address!.Offset);
        Assert.Equal(32771, repacked.Items.Single(item => item.TagId == "b").Address!.Offset);

        var overflowCatalog = new TagCatalog("1.0", [MbDevice],
        [
            Unmapped("a", "int32"),
            Unmapped("b", "int32")
        ]);
        var overflow = ModbusAddressPlanner.Plan(overflowCatalog, new ModbusPlanRequest(
            JsonSerializer.SerializeToElement(overflowCatalog, HmiJson.Options), "mb",
            BaseOffset: 65534, Scope: "repackAll"));
        Assert.NotEmpty(overflow.Errors);
        Assert.Equal(1, overflow.AssignedCount);
        Assert.Equal(1, overflow.SkippedCount);
        Assert.All(overflow.Items.Where(item => item.Address is not null), item =>
        {
            var width = item.Width ?? 1;
            Assert.InRange(item.Address!.Offset + width - 1, 0, 65535);
        });
        Assert.Equal("skipped", overflow.Items.Single(item => item.TagId == "b").Status);
        Assert.Null(overflow.Items.Single(item => item.TagId == "b").Address);
    }

    [Fact]
    public void CodegenRejectsInvalidNamesAndSupportsWritableDirection()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("bench.ready", "bool", 32768, area: "coil", device: "mb", access: "rw", writeFunc: "fc05"),
            Point("bench.setpoint", "float32", 32768, area: "holdingRegister", device: "mb",
                rawType: "uint16", scale: 0.1, access: "rw", writeFunc: "fc06"),
            Point("bench.raw", "int32", 32769, area: "holdingRegister", device: "mb",
                rawType: "int32", byteOrder: "CDAB"),
            Point("bench.wo", "uint16", 32771, area: "holdingRegister", device: "mb",
                rawType: "uint16", access: "wo", writeFunc: "fc06")
        ]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var request = new ModbusCodegenRequest(element, "mb");
        var response = TwinCatModbusCodegen.Generate(request);
        Assert.Equal("GVL", response.GvlName);
        Assert.Equal("PRG_ModbusMap", response.PouName);
        Assert.Equal("GVL.TcGVL", response.GvlFileName);
        Assert.Equal("PRG_ModbusMap.TcPOU", response.PouFileName);
        Assert.Null(response.Heartbeat);
        Assert.Empty(response.Skipped);
        Assert.Contains("mb_Output_Coils : ARRAY [0..0] OF BOOL;", response.GvlDeclaration);
        Assert.Contains("mb_Output_Registers : ARRAY [0..3] OF WORD;", response.GvlDeclaration);
        Assert.Contains("// HMI -> PLC", response.StProgram);
        Assert.Contains("bench.ready := GVL.mb_Output_Coils[0];", response.StProgram);
        Assert.Contains("正向换算", response.StProgram);
        Assert.Contains("MEMCPY(ADR(unRaw), ADR(GVL.mb_Output_Registers[0]), SIZEOF(unRaw));", response.StProgram);
        Assert.Contains("lrCalc := UINT_TO_LREAL(unRaw) * 0.1 + 0.0;", response.StProgram);
        Assert.Contains("bench.setpoint := LREAL_TO_REAL(lrCalc);", response.StProgram);
        Assert.Contains("lrCalc : LREAL;", XDocument.Parse(response.PouXml).Root!.Element("POU")!
            .Element("Declaration")!.Value);
        Assert.Contains("MEMCPY(ADR(GVL.mb_Output_Registers[1]), ADR(bench.raw), SIZEOF(bench.raw));", response.StProgram);
        Assert.Contains("MEMCPY(ADR(bench.wo), ADR(GVL.mb_Output_Registers[3]), SIZEOF(bench.wo));", response.StProgram);
        var entries = response.Entries.ToDictionary(entry => entry.TagId);
        Assert.Equal("HMI -> PLC", entries["bench.ready"].Direction);
        Assert.Equal(5, entries["bench.ready"].FunctionCode);
        Assert.Equal("HMI -> PLC", entries["bench.setpoint"].Direction);
        Assert.Equal(6, entries["bench.setpoint"].FunctionCode);
        Assert.Equal("PLC -> Modbus", entries["bench.raw"].Direction);
        Assert.Equal(3, entries["bench.raw"].FunctionCode);
        Assert.Equal("HMI -> PLC", entries["bench.wo"].Direction);

        foreach (var invalidName in new[] { "PROGRAM", "1GVL", "GVL-X", "GVL_", "A__B" })
        {
            Assert.Throws<ModbusCodegenRequestException>(() =>
                TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(element, "mb", GvlName: invalidName)));
            Assert.Throws<ModbusCodegenRequestException>(() =>
                TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(element, "mb", PouName: invalidName)));
        }

        var prefixedCatalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("mb-1.flag", "bool", 32768, device: "mb", rawType: "uint16", bitOffset: 0)
        ]);
        var prefixed = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(prefixedCatalog, HmiJson.Options), "mb",
            GvlName: "GVL_Process", PouName: "PRG_Map", SourcePrefix: "GVL_Process"));
        Assert.Contains("GVL_Process.mb_1_flag", prefixed.StProgram);
        Assert.Equal("GVL_Process.mb_1_flag", prefixed.Entries.Single().PlcSymbol);
    }

    [Fact]
    public void CodegenGeneratesTwinCatXmlAndEndToEndMemoryLoopMatchesDecoder()
    {
        var heartbeatDevice = new DeviceDefinition("mb", "modbus-tcp", true,
            Modbus: new(1, "127.0.0.1", 502, Heartbeat: new("HmiTrial.Heartbeat", 3000)));
        var catalog = Catalog(
        [
            Bit("HmiTrial.Run", 0),
            Bit("HmiTrial.Alarm", 7),
            Bit("HmiTrial.Ready", 15),
            Point("HmiTrial.SignedValue", "int16", 32769, device: "mb", rawType: "int16"),
            Point("HmiTrial.Speed", "uint16", 32770, device: "mb", rawType: "uint16", byteOrder: "BADC"),
            Point("HmiTrial.NetCount", "int32", 32771, device: "mb", rawType: "int32", byteOrder: "CDAB"),
            Point("HmiTrial.Count", "uint32", 32773, device: "mb", rawType: "uint32", byteOrder: "DCBA"),
            Point("HmiTrial.Temp", "float32", 32775, device: "mb", rawType: "float32", byteOrder: "ABCD"),
            Point("HmiTrial.Heartbeat", "uint16", 32777, device: "mb", rawType: "uint16"),
            Point("HmiTrial.TempScaled", "float32", 32778, device: "mb", rawType: "uint16", scale: 0.1),
            Point("HmiTrial.TempOffset", "float32", 32779, device: "mb", rawType: "int16",
                byteOrder: "BADC", scale: 0.5, bias: 10),
            Point("HmiTrial.WideBADC", "int32", 32780, device: "mb", rawType: "int32", byteOrder: "BADC")
        ], [heartbeatDevice]);
        var request = new ModbusCodegenRequest(catalog.Json, "mb", 32768, "GVL", "PRG_ModbusMap", null, true);
        var response = TwinCatModbusCodegen.Generate(catalog, request);
        Assert.Empty(response.Skipped);
        Assert.Empty(response.Warnings);
        Assert.Equal("GVL.TcGVL", response.GvlFileName);
        Assert.Equal("PRG_ModbusMap.TcPOU", response.PouFileName);
        Assert.NotNull(response.Heartbeat);
        Assert.Equal("HmiTrial.Heartbeat", response.Heartbeat.TagId);
        Assert.Equal(3000, response.Heartbeat.TimeoutMs);
        Assert.Equal("HmiTrial.Heartbeat", response.Heartbeat.PlcSymbol);
        Assert.True(response.Heartbeat.Included);
        Assert.Equal("HmiTrial.Heartbeat := HmiTrial.Heartbeat + 1;", response.Heartbeat.Statement);
        Assert.Equal(12, response.Entries.Count);
        Assert.Single(response.Entries, entry => entry.TagId == "HmiTrial.Heartbeat");

        var bounds = response.ArrayBounds;
        Assert.Null(bounds.InputCoils);
        Assert.Null(bounds.OutputCoils);
        Assert.Null(bounds.OutputRegisters);
        Assert.NotNull(bounds.InputRegisters);
        Assert.Equal("mb_Input_Registers", bounds.InputRegisters.ArrayName);
        Assert.Equal(0, bounds.InputRegisters.Start);
        Assert.Equal(13, bounds.InputRegisters.End);
        Assert.Equal(14, bounds.InputRegisters.Count);
        Assert.Equal("mb_Input_Registers : ARRAY [0..13] OF WORD;", bounds.InputRegisters.Declaration);
        Assert.Contains("{attribute 'qualified_only'}", response.GvlDeclaration);
        Assert.Contains("mb_Input_Registers : ARRAY [0..13] OF WORD;", response.GvlDeclaration);
        Assert.DoesNotContain("mb_Input_Coils", response.GvlDeclaration);
        Assert.DoesNotContain("mb_Output_Registers", response.GvlDeclaration);

        var gvlDocument = XDocument.Parse(response.GvlXml);
        Assert.Equal("TcPlcObject", gvlDocument.Root!.Name.LocalName);
        Assert.Equal("1.1.0.1", gvlDocument.Root.Attribute("Version")!.Value);
        var gvlElement = gvlDocument.Root.Element("GVL")!;
        Assert.Equal("GVL", gvlElement.Attribute("Name")!.Value);
        Assert.Equal(response.GvlDeclaration, gvlElement.Element("Declaration")!.Value);
        var pouDocument = XDocument.Parse(response.PouXml);
        var pouElement = pouDocument.Root!.Element("POU")!;
        Assert.Equal("PRG_ModbusMap", pouElement.Attribute("Name")!.Value);
        Assert.Equal("None", pouElement.Attribute("SpecialFunc")!.Value);
        var pouDeclaration = pouElement.Element("Declaration")!.Value;
        Assert.Contains("PROGRAM PRG_ModbusMap", pouDeclaration);
        Assert.Contains("wTmpBitWord : WORD;", pouDeclaration);
        Assert.Contains("aSwapWords : ARRAY [0..1] OF WORD;", pouDeclaration);
        Assert.Equal(response.StProgram, pouElement.Element("Implementation")!.Element("ST")!.Value);

        Assert.Contains("// 心跳看门狗：HmiTrial.Heartbeat（超时 3000 ms）", response.StProgram);
        Assert.Contains("HmiTrial.Heartbeat := HmiTrial.Heartbeat + 1;", response.StProgram);
        Assert.Contains("wTmpBitWord := 0;", response.StProgram);
        Assert.Contains("wTmpBitWord.0 := HmiTrial.Run;", response.StProgram);
        Assert.Contains("wTmpBitWord.7 := HmiTrial.Alarm;", response.StProgram);
        Assert.Contains("wTmpBitWord.15 := HmiTrial.Ready;", response.StProgram);
        Assert.Contains("MEMCPY(ADR(GVL.mb_Input_Registers[1]), ADR(HmiTrial.SignedValue), SIZEOF(HmiTrial.SignedValue));", response.StProgram);
        Assert.Contains("MEMCPY(ADR(wTmp), ADR(HmiTrial.Speed), SIZEOF(HmiTrial.Speed));", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[2] := ROR(wTmp, 8);", response.StProgram);
        Assert.Contains("MEMCPY(ADR(GVL.mb_Input_Registers[3]), ADR(HmiTrial.NetCount), SIZEOF(HmiTrial.NetCount));", response.StProgram);
        Assert.Contains("MEMCPY(ADR(aSwapWords[0]), ADR(HmiTrial.Count), SIZEOF(HmiTrial.Count));", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[5] := ROR(aSwapWords[0], 8);", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[6] := ROR(aSwapWords[1], 8);", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[7] := aSwapWords[1];", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[8] := aSwapWords[0];", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[12] := ROR(aSwapWords[1], 8);", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[13] := ROR(aSwapWords[0], 8);", response.StProgram);
        Assert.Contains("反向换算", response.StProgram);
        Assert.Contains("raw = (eng - 0.0) / 0.1", response.StProgram);
        Assert.Contains("raw = (eng - 10.0) / 0.5", response.StProgram);

        var entries = response.Entries.ToDictionary(entry => entry.TagId);
        Assert.True(entries["HmiTrial.Run"].IsRegisterBit);
        Assert.Equal(0, entries["HmiTrial.Run"].BitOffset);
        Assert.Equal("mb_Input_Registers", entries["HmiTrial.Run"].ArrayName);
        Assert.Equal("PLC -> Modbus", entries["HmiTrial.Run"].Direction);
        Assert.Equal(4, entries["HmiTrial.Run"].FunctionCode);
        Assert.Equal(2, entries["HmiTrial.NetCount"].Width);
        Assert.Equal("CDAB", entries["HmiTrial.NetCount"].ByteOrder);
        Assert.Equal("BADC", entries["HmiTrial.Speed"].ByteOrder);
        Assert.Equal("DCBA", entries["HmiTrial.Count"].ByteOrder);
        Assert.Equal(0.1, entries["HmiTrial.TempScaled"].Scale);
        Assert.Contains("raw = (eng - 0.0) / 0.1", entries["HmiTrial.TempScaled"].Formula);

        var interpreter = new StInterpreter(response, new Dictionary<string, object?>
        {
            ["HmiTrial.Run"] = true,
            ["HmiTrial.Alarm"] = true,
            ["HmiTrial.Ready"] = true,
            ["HmiTrial.SignedValue"] = -1234,
            ["HmiTrial.Speed"] = 40001,
            ["HmiTrial.NetCount"] = 7654321,
            ["HmiTrial.Count"] = 2309737967u,
            ["HmiTrial.Temp"] = 90.0f,
            ["HmiTrial.Heartbeat"] = 1233,
            ["HmiTrial.TempScaled"] = 25.0f,
            ["HmiTrial.TempOffset"] = 25.0f,
            ["HmiTrial.WideBADC"] = -1234567
        });
        interpreter.Execute(response.StProgram);
        Assert.Equal(1234, interpreter.GetNumber("HmiTrial.Heartbeat"));

        var plan = ModbusReadPlan.Build(catalog);
        Assert.Empty(plan.Issues);
        var block = Assert.Single(plan.Blocks);
        Assert.Equal((byte)4, block.FunctionCode);
        Assert.Equal((ushort)32768, block.Start);
        Assert.Equal((ushort)14, block.Quantity);
        var words = interpreter.GetWords("mb_Input_Registers");
        var wire = new byte[block.DataByteCount];
        for (var index = 0; index < block.Quantity; index++)
        {
            wire[index * 2] = (byte)(words[index] >> 8);
            wire[index * 2 + 1] = (byte)(words[index] & 0xFF);
        }
        var decoded = ModbusValueDecoder.Decode(block, wire);
        Assert.All(decoded, item => Assert.Null(item.Issue));
        var values = decoded.ToDictionary(item => item.TagId, item => item.Value);
        Assert.True(values["HmiTrial.Run"].GetBoolean());
        Assert.True(values["HmiTrial.Alarm"].GetBoolean());
        Assert.True(values["HmiTrial.Ready"].GetBoolean());
        Assert.Equal(-1234, values["HmiTrial.SignedValue"].GetInt32());
        Assert.Equal(40001, values["HmiTrial.Speed"].GetInt32());
        Assert.Equal(7654321, values["HmiTrial.NetCount"].GetInt32());
        Assert.Equal(2309737967u, values["HmiTrial.Count"].GetUInt32());
        Assert.Equal(90.0f, values["HmiTrial.Temp"].GetSingle());
        Assert.Equal(1234, values["HmiTrial.Heartbeat"].GetInt32());
        Assert.Equal(25.0f, values["HmiTrial.TempScaled"].GetSingle());
        Assert.Equal(25.0f, values["HmiTrial.TempOffset"].GetSingle());
        Assert.Equal(-1234567, values["HmiTrial.WideBADC"].GetInt32());
    }

    [Fact]
    public void CodegenCanOmitHeartbeatAndUsesBooleanToggle()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("pulse", "bool", 32768, area: "coil", device: "mb", rawType: null, byteOrder: "ABCD",
                access: "rw", writeFunc: "fc05")
        ]);
        var heartbeatDevice = MbDevice with { Modbus = MbDevice.Modbus! with { Heartbeat = new("pulse", 1500) } };
        var pulseCatalog = new TagCatalog("1.0", [heartbeatDevice], catalog.Tags);
        var pulseElement = JsonSerializer.SerializeToElement(pulseCatalog, HmiJson.Options);
        var disabled = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(pulseElement, "mb", IncludeHeartbeat: false));
        Assert.NotNull(disabled.Heartbeat);
        Assert.False(disabled.Heartbeat.Included);
        Assert.Null(disabled.Heartbeat.Statement);
        Assert.DoesNotContain("pulse := NOT pulse;", disabled.StProgram);
        var disabledEntry = Assert.Single(disabled.Entries);
        Assert.Equal("PLC -> Modbus", disabledEntry.Direction);
        Assert.Equal("plcToModbus", disabledEntry.DirectionKind);
        Assert.Equal(1, disabledEntry.FunctionCode);
        Assert.Null(disabledEntry.WriteFunctionCode);
        Assert.Contains("GVL.mb_Output_Coils[0] := pulse;", disabled.StProgram);
        Assert.DoesNotContain("pulse := GVL.mb_Output_Coils[0];", disabled.StProgram);

        var enabled = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(pulseElement, "mb", IncludeHeartbeat: true));
        Assert.NotNull(enabled.Heartbeat);
        Assert.True(enabled.Heartbeat.Included);
        Assert.Equal("pulse := NOT pulse;", enabled.Heartbeat.Statement);
        Assert.Contains("pulse := NOT pulse;", enabled.StProgram);
        Assert.Contains("GVL.mb_Output_Coils[0] := pulse;", enabled.StProgram);
        Assert.DoesNotContain("pulse := GVL.mb_Output_Coils[0];", enabled.StProgram);
        var entry = Assert.Single(enabled.Entries);
        Assert.Equal("PLC -> Modbus", entry.Direction);
        Assert.Equal(1, entry.FunctionCode);
        Assert.Null(entry.WriteFunctionCode);
    }

    [Fact]
    public async Task ModbusPlanAndCodegenEndpointsEnforceRolesAndErrorCodes()
    {
        using var fixture = new SampleProject();
        var originalBytes = File.ReadAllBytes(fixture.PathFor("tags.json"));
        var planCatalog = new TagCatalog("1.0", [MbDevice],
        [
            Unmapped("mb.flag", "bool"),
            Unmapped("mb.speed", "uint16")
        ]);
        var planBody = new ModbusPlanRequest(
            JsonSerializer.SerializeToElement(planCatalog, HmiJson.Options), "mb");
        var codegenCatalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("mb.flag", "bool", 32768, device: "mb", rawType: "uint16", bitOffset: 0),
            Point("mb.speed", "uint16", 32769, device: "mb", rawType: "uint16")
        ]);
        var codegenBody = new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(codegenCatalog, HmiJson.Options), "mb");

        await using (var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json")))
        {
            using var client = Client(app);
            using (var anonymous = await client.PostAsJsonAsync("/api/modbus/plan", planBody, Ct))
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            using (var anonymous = await client.PostAsJsonAsync("/api/modbus/codegen", codegenBody, Ct))
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);

            foreach (var (user, password) in new[] { ("viewer", "view123"), ("operator", "op123") })
            {
                await Login(client, user, password);
                using var planResponse = await client.PostAsJsonAsync("/api/modbus/plan", planBody, Ct);
                Assert.Equal(HttpStatusCode.Forbidden, planResponse.StatusCode);
                using var codegenResponse = await client.PostAsJsonAsync("/api/modbus/codegen", codegenBody, Ct);
                Assert.Equal(HttpStatusCode.Forbidden, codegenResponse.StatusCode);
            }

            await Login(client, "engineer", "eng123");
            using (var planResponse = await client.PostAsJsonAsync("/api/modbus/plan", planBody, Ct))
            {
                Assert.Equal(HttpStatusCode.OK, planResponse.StatusCode);
                var json = await ReadJson(planResponse);
                Assert.Equal("beckhoff-tf6250", json.GetProperty("preset").GetString());
                Assert.Equal(32768, json.GetProperty("baseOffset").GetInt32());
                Assert.Equal(2, json.GetProperty("assignedCount").GetInt32());
                Assert.Equal(1, json.GetProperty("blockCountEstimate").GetInt32());
                Assert.Equal(2, json.GetProperty("tags").GetArrayLength());
                Assert.Equal(2, json.GetProperty("items").GetArrayLength());
            }
            using (var codegenResponse = await client.PostAsJsonAsync("/api/modbus/codegen", codegenBody, Ct))
            {
                Assert.Equal(HttpStatusCode.OK, codegenResponse.StatusCode);
                var json = await ReadJson(codegenResponse);
                Assert.Equal("GVL", json.GetProperty("gvlName").GetString());
                Assert.Equal("PRG_ModbusMap", json.GetProperty("pouName").GetString());
                Assert.True(json.TryGetProperty("gvlXml", out _));
                Assert.True(json.TryGetProperty("pouXml", out _));
                Assert.True(json.TryGetProperty("stProgram", out _));
                Assert.True(json.TryGetProperty("entries", out _));
                Assert.True(json.TryGetProperty("arrayBounds", out _));
                Assert.Equal(JsonValueKind.Null, json.GetProperty("heartbeat").ValueKind);
            }

            using (var badJson = await client.PostAsync("/api/modbus/plan",
                new StringContent("{", Encoding.UTF8, "application/json"), Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, badJson.StatusCode);
                Assert.Equal("INVALID_MODBUS_PLAN_REQUEST", (await ReadJson(badJson)).GetProperty("code").GetString());
            }
            using (var badPreset = await client.PostAsJsonAsync("/api/modbus/plan",
                planBody with { Preset = "unknown" }, Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, badPreset.StatusCode);
                Assert.Equal("INVALID_MODBUS_PLAN_REQUEST", (await ReadJson(badPreset)).GetProperty("code").GetString());
            }
            using (var badDevice = await client.PostAsJsonAsync("/api/modbus/plan",
                planBody with { DeviceId = "missing" }, Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, badDevice.StatusCode);
                Assert.Equal("INVALID_MODBUS_PLAN_REQUEST", (await ReadJson(badDevice)).GetProperty("code").GetString());
            }
            using (var badName = await client.PostAsJsonAsync("/api/modbus/codegen",
                codegenBody with { GvlName = "PROGRAM" }, Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, badName.StatusCode);
                Assert.Equal("INVALID_MODBUS_CODEGEN_REQUEST", (await ReadJson(badName)).GetProperty("code").GetString());
            }
            using (var badCatalog = await client.PostAsJsonAsync("/api/modbus/codegen",
                codegenBody with { Catalog = JsonSerializer.SerializeToElement(new { schemaVersion = "1.0" }) }, Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, badCatalog.StatusCode);
                Assert.Equal("INVALID_MODBUS_CODEGEN_REQUEST", (await ReadJson(badCatalog)).GetProperty("code").GetString());
            }
            var deepJson = new StringBuilder("{\"catalog\":");
            for (var depth = 0; depth < 20; depth++) deepJson.Append('[');
            deepJson.Append("{}");
            for (var depth = 0; depth < 20; depth++) deepJson.Append(']');
            deepJson.Append(",\"deviceId\":\"mb\"}");
            using (var tooDeep = await client.PostAsync("/api/modbus/plan",
                new StringContent(deepJson.ToString(), Encoding.UTF8, "application/json"), Ct))
            {
                Assert.Equal(HttpStatusCode.BadRequest, tooDeep.StatusCode);
                var json = await ReadJson(tooDeep);
                Assert.Equal("INVALID_MODBUS_PLAN_REQUEST", json.GetProperty("code").GetString());
                Assert.Contains("无法解析请求 JSON", json.GetProperty("message").GetString());
            }
        }

        Assert.Equal(originalBytes, File.ReadAllBytes(fixture.PathFor("tags.json")));

        await using (var production = await Start(fixture, "production",
            "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_DB_PATH", fixture.PathFor("production.db"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai-production.json")))
        {
            using var client = Client(production);
            await Login(client, "admin", ProductionPassword);
            using var response = await client.PostAsJsonAsync("/api/modbus/plan", planBody, Ct);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        }
    }

    [Fact]
    public void PlannerRepackAllPreservesNumericRawTypeAndUnifiesDirections()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("scaled.float", "float32", 32768, area: "holdingRegister", device: "mb",
                rawType: "uint16", scale: 0.1, bias: -40, writeFunc: "fc06", access: "rw"),
            Unmapped("next.value", "int16", access: "rw"),
            Unmapped("read.value", "int16"),
            Unmapped("new.coil", "bool", access: "rw")
        ]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var repacked = ModbusAddressPlanner.Plan(catalog, new ModbusPlanRequest(element, "mb", Scope: "repackAll"));
        var items = repacked.Items.ToDictionary(item => item.TagId);
        var scaled = items["scaled.float"];
        Assert.Equal("assigned", scaled.Status);
        Assert.Equal("uint16", scaled.Address!.RawType);
        Assert.Equal("uint16", scaled.RawType);
        Assert.Equal(1, scaled.Width);
        Assert.Equal(0.1, scaled.Address!.Scale);
        Assert.Equal(-40, scaled.Address!.Bias);
        Assert.Equal("fc06", scaled.Address!.WriteFunc);
        Assert.Equal("ABCD", scaled.Address!.ByteOrder);
        Assert.Equal(32768, scaled.Address!.Offset);
        Assert.Equal("hmiToPlc", scaled.Direction);

        Assert.Equal(1, items["next.value"].Width);
        Assert.Equal(32769, items["next.value"].Address!.Offset);
        Assert.Equal("hmiToPlc", items["next.value"].Direction);
        Assert.Equal(32768, items["read.value"].Address!.Offset);
        Assert.Equal("plcToModbus", items["read.value"].Direction);
        Assert.Equal("coil", items["new.coil"].Address!.Area);
        Assert.Equal(32768, items["new.coil"].Address!.Offset);
        Assert.Equal("hmiToPlc", items["new.coil"].Direction);
    }

    [Fact]
    public void CodegenResolvesSingleSegmentSymbolsWithPrefixAndSanitizesIdentifiers()
    {
        var catalog = new TagCatalog("1.0", [MbDevice],
        [
            Point("Temp", "uint16", 32768, device: "mb", rawType: "uint16"),
            Point("Speed", "uint16", 32769, device: "mb", rawType: "uint16"),
            Point("A_.B__C", "uint16", 32770, device: "mb", rawType: "uint16"),
            Point("1speed", "uint16", 32771, device: "mb", rawType: "uint16"),
            Point("PROGRAM", "uint16", 32772, device: "mb", rawType: "uint16"),
            Point("__trim__", "uint16", 32773, device: "mb", rawType: "uint16"),
            Point("a--b..c", "uint16", 32774, device: "mb", rawType: "uint16"),
            Point("___", "uint16", 32775, device: "mb", rawType: "uint16"),
            Point("flow", "uint16", 32776, device: "mb", rawType: "uint16",
                sourceMeta: new TagSourceMeta("source", "Flow", "UINT")),
            Point("qualified", "uint16", 32777, device: "mb", rawType: "uint16",
                sourceMeta: new TagSourceMeta("source", "GVL_Process.SubValue", "UINT")),
            Point("reserved", "uint16", 32778, device: "mb", rawType: "uint16",
                sourceMeta: new TagSourceMeta("source", "GVL.Program", "UINT"))
        ]);
        var request = new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(catalog, HmiJson.Options), "mb", SourcePrefix: "GVL_Process");
        var response = TwinCatModbusCodegen.Generate(request);
        var symbols = response.Entries.ToDictionary(entry => entry.TagId, entry => entry.PlcSymbol);
        Assert.Equal("GVL_Process.Temp", symbols["Temp"]);
        Assert.Equal("GVL_Process.Speed", symbols["Speed"]);
        Assert.Equal("GVL_Process.A_B_C", symbols["A_.B__C"]);
        Assert.Equal("GVL_Process.V_1speed", symbols["1speed"]);
        Assert.Equal("GVL_Process.PROGRAM_Var", symbols["PROGRAM"]);
        Assert.Equal("GVL_Process.trim", symbols["__trim__"]);
        Assert.Equal("GVL_Process.a_b_c", symbols["a--b..c"]);
        Assert.Equal("GVL_Process.Tag", symbols["___"]);
        Assert.Equal("GVL_Process.Flow", symbols["flow"]);
        Assert.Equal("GVL_Process.SubValue", symbols["qualified"]);
        Assert.Equal("GVL_Process.GVL_Program", symbols["reserved"]);
        foreach (var (tagId, symbol) in symbols)
        {
            var leaf = symbol[(symbol.LastIndexOf('.') + 1)..];
            Assert.True(char.IsAsciiLetter(leaf[0]), tagId);
            Assert.DoesNotContain("__", leaf);
            Assert.False(leaf.EndsWith('_'), tagId);
            Assert.True(leaf.Length > 0);
            Assert.False(string.Equals(leaf, "PROGRAM", StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public void CodegenSanitizesCommentsAndKeepsXmlValidForHostileText()
    {
        var trickyId = "evil\n(* *) // tail\u0001\u0008\uFFFE\u2028\u2029]]>\uD800LONE\uDC00\uD83D\uDE00";
        var trickyName = "bad\u0000\u0001\uD800]]>\uDC00\uD83D\uDE00";
        var device = MbDevice with { Modbus = MbDevice.Modbus! with { Heartbeat = new(trickyId, 900) } };
        var catalog = new TagCatalog("1.0", [device],
        [
            Point(trickyId, "uint16", 32768, device: "mb", rawType: "uint16", name: trickyName)
        ]);
        var json = JsonDocument.Parse("{\"tags\":[{}]}").RootElement.Clone();
        var file = new ProjectFile<TagCatalog>("tags.json", catalog, json, [], "etag");
        var response = TwinCatModbusCodegen.Generate(file, new ModbusCodegenRequest(default, "mb"));
        var st = response.StProgram;
        Assert.True(st.Contains("evil ( * * ) // tail", StringComparison.Ordinal));
        Assert.True(st.Contains("LONE\U0001F600", StringComparison.Ordinal));
        Assert.False(st.Contains("(*", StringComparison.Ordinal));
        Assert.False(st.Contains("*)", StringComparison.Ordinal));
        Assert.False(st.Contains("\uD800LONE", StringComparison.Ordinal));
        Assert.False(st.Contains("LONE\uDC00", StringComparison.Ordinal));
        Assert.False(st.Contains('\u0001'));
        Assert.False(st.Contains('\u0008'));
        Assert.False(st.Contains('\uFFFE'));
        Assert.False(st.Contains('\u2028'));
        Assert.False(st.Contains('\u2029'));
        Assert.True(st.Contains("]]>", StringComparison.Ordinal));
        Assert.NotNull(response.Heartbeat);
        Assert.True(response.Heartbeat!.Included);
        Assert.False(st.Contains("\n(*", StringComparison.Ordinal));
        var pou = XDocument.Parse(response.PouXml);
        Assert.Equal(st, pou.Root!.Element("POU")!.Element("Implementation")!.Element("ST")!.Value);
        var gvl = XDocument.Parse(response.GvlXml);
        Assert.Equal(response.GvlDeclaration, gvl.Root!.Element("GVL")!.Element("Declaration")!.Value);
    }

    [Fact]
    public void CodegenForcesWritableHeartbeatToPlcToModbusAndWarnsWhenSkippedOrInvalid()
    {
        var holding = Point("heartbeat", "int16", 32768, area: "holdingRegister", device: "mb",
            rawType: "int16", access: "rw", writeFunc: "fc06");
        var device = MbDevice with { Modbus = MbDevice.Modbus! with { Heartbeat = new("heartbeat", 2000) } };
        var catalog = new TagCatalog("1.0", [device], [holding]);
        var element = JsonSerializer.SerializeToElement(catalog, HmiJson.Options);
        var mapped = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(element, "mb"));
        Assert.NotNull(mapped.Heartbeat);
        Assert.True(mapped.Heartbeat.Included);
        Assert.Equal("heartbeat := heartbeat + 1;", mapped.Heartbeat.Statement);
        Assert.Contains("// 心跳看门狗：heartbeat（超时 2000 ms）", mapped.StProgram);
        Assert.Contains("heartbeat := heartbeat + 1;", mapped.StProgram);
        Assert.Contains("MEMCPY(ADR(GVL.mb_Output_Registers[0]), ADR(heartbeat), SIZEOF(heartbeat));", mapped.StProgram);
        Assert.DoesNotContain("heartbeat := GVL.mb_Output_Registers[0];", mapped.StProgram);
        var entry = Assert.Single(mapped.Entries);
        Assert.Equal("PLC -> Modbus", entry.Direction);
        Assert.Equal("plcToModbus", entry.DirectionKind);
        Assert.Equal(3, entry.FunctionCode);
        Assert.Equal(3, entry.ReadFunctionCode);
        Assert.Null(entry.WriteFunctionCode);
        Assert.Empty(mapped.Skipped);
        Assert.Empty(mapped.Warnings);

        var skippedCatalog = new TagCatalog("1.0", [device],
        [
            new TagDefinition("heartbeat", "Heartbeat", "int16", "rw", "mb")
        ]);
        var skipped = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(skippedCatalog, HmiJson.Options), "mb"));
        Assert.NotNull(skipped.Heartbeat);
        Assert.False(skipped.Heartbeat.Included);
        Assert.Null(skipped.Heartbeat.Statement);
        Assert.DoesNotContain("heartbeat := heartbeat + 1;", skipped.StProgram);
        Assert.Single(skipped.Skipped, item => item.TagId == "heartbeat");
        Assert.Contains(skipped.Warnings, warning =>
            warning.Contains("心跳信号「heartbeat」") && warning.Contains("未生成心跳语句"));

        var woCatalog = new TagCatalog("1.0", [device],
        [
            Point("heartbeat", "int16", 32768, area: "holdingRegister", device: "mb",
                rawType: "int16", access: "wo", writeFunc: "fc06")
        ]);
        var unreadable = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(woCatalog, HmiJson.Options), "mb"));
        Assert.NotNull(unreadable.Heartbeat);
        Assert.False(unreadable.Heartbeat.Included);
        Assert.Null(unreadable.Heartbeat.Statement);
        Assert.Contains(unreadable.Warnings, warning =>
            warning.Contains("心跳信号「heartbeat」") && warning.Contains("不可读"));
        Assert.DoesNotContain("heartbeat := heartbeat + 1;", unreadable.StProgram);

        var otherDevice = new DeviceDefinition("other", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502));
        var foreignCatalog = new TagCatalog("1.0", [device, otherDevice],
        [
            Point("heartbeat", "int16", 32768, area: "holdingRegister", device: "other",
                rawType: "int16", access: "ro")
        ]);
        var foreign = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(foreignCatalog, HmiJson.Options), "mb"));
        Assert.NotNull(foreign.Heartbeat);
        Assert.False(foreign.Heartbeat.Included);
        Assert.Null(foreign.Heartbeat.Statement);
        Assert.Contains(foreign.Warnings, warning =>
            warning.Contains("心跳信号「heartbeat」") && warning.Contains("不属于设备"));
        Assert.Empty(foreign.Entries);
        Assert.DoesNotContain("heartbeat := heartbeat + 1;", foreign.StProgram);

        var missingCatalog = new TagCatalog("1.0", [device],
        [
            Point("Temp", "uint16", 32768, device: "mb", rawType: "uint16")
        ]);
        var missing = TwinCatModbusCodegen.Generate(new ModbusCodegenRequest(
            JsonSerializer.SerializeToElement(missingCatalog, HmiJson.Options), "mb"));
        Assert.NotNull(missing.Heartbeat);
        Assert.False(missing.Heartbeat.Included);
        Assert.Null(missing.Heartbeat.Statement);
        Assert.Contains(missing.Warnings, warning =>
            warning.Contains("心跳信号「heartbeat」") && warning.Contains("不存在"));
        Assert.DoesNotContain("heartbeat := heartbeat + 1;", missing.StProgram);
    }

    [Fact]
    public void CodegenUsesLrealConversionsAndNegativeLiteralsForExactClosedLoop()
    {
        var catalog = Catalog(
        [
            Point("DoubleRead", "float64", 32768, device: "mb", rawType: "uint32"),
            Point("NegBias", "float32", 32772, device: "mb", rawType: "uint16", scale: 0.1, bias: -40),
            Point("DoubleWrite", "float64", 32770, area: "holdingRegister", device: "mb",
                rawType: "uint32", access: "rw", writeFunc: "fc16"),
            Point("NegScale", "float32", 32774, area: "holdingRegister", device: "mb",
                rawType: "int16", scale: -0.1, bias: -40, access: "rw", writeFunc: "fc06")
        ], [MbDevice]);
        var response = TwinCatModbusCodegen.Generate(catalog,
            new ModbusCodegenRequest(catalog.Json, "mb", 32768, "GVL", "PRG_ModbusMap", null, true));
        var st = response.StProgram;
        Assert.Contains("udiRaw := LREAL_TO_UDINT(DoubleRead);", st);
        Assert.Contains("DoubleWrite := UDINT_TO_LREAL(udiRaw);", st);
        Assert.Contains("lrCalc := (REAL_TO_LREAL(NegBias) - (-40.0)) / 0.1;", st);
        Assert.Contains("unRaw := LREAL_TO_UINT(lrCalc);", st);
        Assert.Contains("lrCalc := INT_TO_LREAL(nRaw) * (-0.1) + (-40.0);", st);
        Assert.Contains("NegScale := LREAL_TO_REAL(lrCalc);", st);
        Assert.DoesNotContain("- -40.0", st);
        Assert.DoesNotContain("+ -40.0", st);
        Assert.DoesNotContain("REAL_TO_LREAL(UDINT_TO_REAL", st);
        var pouDeclaration = XDocument.Parse(response.PouXml).Root!.Element("POU")!.Element("Declaration")!.Value;
        Assert.Contains("lrCalc : LREAL;", pouDeclaration);
        Assert.DoesNotContain("rCalc : REAL", pouDeclaration);

        var interpreter = new StInterpreter(response, new Dictionary<string, object?>
        {
            ["DoubleRead"] = 2309737967d,
            ["NegBias"] = 25.0f
        });
        var value = 2309737967u;
        interpreter.SetWord("mb_Output_Registers", 2, (ushort)(value >> 16));
        interpreter.SetWord("mb_Output_Registers", 3, (ushort)(value & 0xFFFF));
        interpreter.SetWord("mb_Output_Registers", 6, unchecked((ushort)(short)-150));
        interpreter.Execute(st);
        Assert.Equal(2309737967d, interpreter.GetNumber("DoubleWrite"));
        Assert.Equal(-25d, interpreter.GetNumber("NegScale"));

        var plan = ModbusReadPlan.Build(catalog);
        Assert.Empty(plan.Issues);
        var decoded = new Dictionary<string, JsonElement>();
        foreach (var block in plan.Blocks)
        {
            var arrayName = block.FunctionCode == 4 ? "mb_Input_Registers" : "mb_Output_Registers";
            var words = interpreter.GetWords(arrayName);
            var wire = new byte[block.DataByteCount];
            for (var index = 0; index < block.Quantity; index++)
            {
                var word = words[block.Start - 32768 + index];
                wire[index * 2] = (byte)(word >> 8);
                wire[index * 2 + 1] = (byte)(word & 0xFF);
            }
            var blockValues = ModbusValueDecoder.Decode(block, wire);
            Assert.All(blockValues, item => Assert.Null(item.Issue));
            foreach (var item in blockValues) decoded[item.TagId] = item.Value;
        }
        Assert.Equal(2309737967d, decoded["DoubleRead"].GetDouble());
        Assert.Equal(25.0f, decoded["NegBias"].GetSingle());
        Assert.Equal(2309737967d, decoded["DoubleWrite"].GetDouble());
        Assert.Equal(-25.0f, decoded["NegScale"].GetSingle());
    }

    [Fact]
    public void CodegenWarnsAndUsesCanonicalAssemblyForMixedRegisterBitByteOrders()
    {
        var catalog = Catalog(
        [
            Point("bit0", "bool", 32768, device: "mb", rawType: "uint16", byteOrder: "BADC", bitOffset: 0),
            Point("bit15", "bool", 32768, device: "mb", rawType: "uint16", byteOrder: "DCBA", bitOffset: 15),
            Point("bit1", "bool", 32768, device: "mb", rawType: "uint16", byteOrder: "ABCD", bitOffset: 1),
            Point("bit2", "bool", 32768, device: "mb", rawType: "uint16", byteOrder: "CDAB", bitOffset: 2)
        ], [MbDevice]);
        var response = TwinCatModbusCodegen.Generate(catalog, new ModbusCodegenRequest(catalog.Json, "mb"));
        Assert.Single(response.Warnings, warning => warning.Contains("混用了 16 位字节序反转"));
        Assert.DoesNotContain("ROR(wTmpBitWord", response.StProgram);
        Assert.Contains("wTmpBitWord.8 := bit0;", response.StProgram);
        Assert.Contains("wTmpBitWord.7 := bit15;", response.StProgram);
        Assert.Contains("wTmpBitWord.1 := bit1;", response.StProgram);
        Assert.Contains("wTmpBitWord.2 := bit2;", response.StProgram);
        Assert.Contains("GVL.mb_Input_Registers[0] := wTmpBitWord;", response.StProgram);

        var interpreter = new StInterpreter(response, new Dictionary<string, object?>
        {
            ["bit0"] = true,
            ["bit15"] = true,
            ["bit1"] = false,
            ["bit2"] = true
        });
        interpreter.Execute(response.StProgram);
        var words = interpreter.GetWords("mb_Input_Registers");
        var wire = new byte[] { (byte)(words[0] >> 8), (byte)(words[0] & 0xFF) };
        var plan = ModbusReadPlan.Build(catalog);
        Assert.Empty(plan.Issues);
        var block = Assert.Single(plan.Blocks);
        Assert.Equal((byte)4, block.FunctionCode);
        var decoded = ModbusValueDecoder.Decode(block, wire);
        Assert.All(decoded, item => Assert.Null(item.Issue));
        var values = decoded.ToDictionary(item => item.TagId, item => item.Value.GetBoolean());
        Assert.True(values["bit0"]);
        Assert.True(values["bit15"]);
        Assert.False(values["bit1"]);
        Assert.True(values["bit2"]);
    }

    private static TagDefinition Unmapped(string id, string dataType, string access = "ro",
        string device = "mb", string? group = null) =>
        new(id, id, dataType, access, device, Group: group);

    private static TagDefinition Bit(string id, int bit) =>
        Point(id, "bool", 32768, device: "mb", rawType: "uint16", byteOrder: "ABCD", bitOffset: bit, group: "HmiTrial");

    private static TagDefinition Point(string id, string dataType, int offset, string area = "inputRegister",
        string? rawType = null, string byteOrder = "ABCD", double scale = 1, double bias = 0, int? bitOffset = null,
        string access = "ro", string device = "unit", string? writeFunc = null, bool? allowWrite = null,
        string? group = null, string? name = null, TagSourceMeta? sourceMeta = null) =>
        new(id, name ?? id, dataType, access, device, Group: group,
            Address: new(Modbus: new(area, offset, byteOrder, scale, bias, writeFunc)
            {
                RawType = rawType,
                BitOffset = bitOffset
            }),
            SourceMeta: sourceMeta,
            AllowWrite: allowWrite);

    private static ProjectFile<TagCatalog> Catalog(TagDefinition[] tags, DeviceDefinition[]? devices = null,
        Action<JsonObject>? edit = null)
    {
        var json = JsonSerializer.SerializeToNode(new TagCatalog("1.0", devices ?? [Unit], tags), HmiJson.Options)!.AsObject();
        edit?.Invoke(json);
        return ProjectLoader.Parse<TagCatalog>(JsonSerializer.SerializeToUtf8Bytes(json, HmiJson.Options), "tags.json");
    }

    private static List<(ModbusMapping First, ModbusMapping Second, Diagnostic Diagnostic)> Overlaps(
        params TagDefinition[] tags) =>
        ModbusMapping.FindOverlaps(ModbusMapping.FromCatalog(Catalog(tags)), "tags.json").ToList();

    /// <summary>
    /// Small Structured Text interpreter for the generated mapping subset. It models TwinCAT
    /// x86 little-endian scalar memory, WORD arrays and MEMCPY byte copies so generated
    /// byte-order and bit-packing code can be checked against ModbusValueDecoder.
    /// </summary>
    private sealed class StInterpreter
    {
        private readonly Dictionary<string, object?> _values = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _types = new(StringComparer.Ordinal);
        private readonly Dictionary<string, object> _arrays = new(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _arrayElementTypes = new(StringComparer.Ordinal);

        public StInterpreter(ModbusCodegenResponse response, IReadOnlyDictionary<string, object?> initial)
        {
            foreach (Match match in Regex.Matches(response.GvlDeclaration,
                @"^\s*(\w+)\s*:\s*ARRAY \[0\.\.(\d+)\] OF (BOOL|WORD);", RegexOptions.Multiline))
            {
                var name = match.Groups[1].Value;
                var max = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
                var type = match.Groups[3].Value;
                _arrays[name] = type == "WORD" ? new ushort[max + 1] : new bool[max + 1];
                _arrayElementTypes[name] = type;
            }
            var pouDocument = XDocument.Parse(response.PouXml);
            var declaration = pouDocument.Root!.Element("POU")!.Element("Declaration")!.Value;
            foreach (Match match in Regex.Matches(declaration, @"^\s*(\w+)\s*:\s*(.+?);", RegexOptions.Multiline))
            {
                var name = match.Groups[1].Value;
                var type = match.Groups[2].Value.Trim();
                if (type == "ARRAY [0..1] OF WORD")
                {
                    _arrays[name] = new ushort[2];
                    _arrayElementTypes[name] = "WORD";
                }
                else
                {
                    _types[name] = type;
                    _values[name] = DefaultValue(type);
                }
            }
            foreach (var entry in response.Entries)
            {
                _types[entry.PlcSymbol] = entry.PlcType;
                _values[entry.PlcSymbol] = DefaultValue(entry.PlcType);
            }
            foreach (var pair in initial)
            {
                if (!_types.TryGetValue(pair.Key, out var type)) type = InferType(pair.Value);
                _types[pair.Key] = type;
                _values[pair.Key] = ConvertToType(ToDouble(pair.Value), type);
            }
        }

        public ushort[] GetWords(string arrayName) => (ushort[])_arrays[arrayName];

        public void SetWord(string arrayName, int index, ushort value) => ((ushort[])_arrays[arrayName])[index] = value;

        public double GetNumber(string symbol) => ToDouble(_values[symbol]);

        public void Execute(string program)
        {
            foreach (var rawLine in program.Split('\n'))
            {
                var line = rawLine.Trim();
                if (line.Length == 0 || line.StartsWith("//", StringComparison.Ordinal)) continue;
                var comment = line.IndexOf("//", StringComparison.Ordinal);
                if (comment >= 0) line = line[..comment].Trim();
                if (line.Length == 0) continue;
                if (line.StartsWith("MEMCPY(", StringComparison.Ordinal))
                {
                    ExecuteMemcpy(line);
                    continue;
                }
                var assign = line.IndexOf(":=", StringComparison.Ordinal);
                if (assign < 0) continue;
                var left = line[..assign].Trim();
                var right = line[(assign + 2)..].Trim().TrimEnd(';').Trim();
                ExecuteAssign(left, right);
            }
        }

        private void ExecuteMemcpy(string line)
        {
            var match = Regex.Match(line,
                @"^MEMCPY\(ADR\((.+?)\), ADR\((.+?)\), SIZEOF\((.+?)\)\);$");
            if (!match.Success) throw new InvalidOperationException($"Unsupported MEMCPY: {line}");
            var destination = match.Groups[1].Value;
            var source = match.Groups[2].Value;
            var sizeofOperand = match.Groups[3].Value;
            var length = SizeOf(sizeofOperand);
            var bytes = GetBytes(source, length);
            SetBytes(destination, bytes);
        }

        private void ExecuteAssign(string left, string right)
        {
            var bitMatch = Regex.Match(left, @"^wTmpBitWord\.(\d+)$");
            if (bitMatch.Success)
            {
                var bit = int.Parse(bitMatch.Groups[1].Value, CultureInfo.InvariantCulture);
                var word = GetWord("wTmpBitWord");
                if (EvaluateBool(right)) word = (ushort)(word | (1 << bit));
                else word = (ushort)(word & ~(1 << bit));
                _values["wTmpBitWord"] = word;
                return;
            }
            var arrayMatch = Regex.Match(left, @"^(?:GVL\.)?(\w+)\[(\d+)\]$");
            if (arrayMatch.Success)
            {
                var name = arrayMatch.Groups[1].Value;
                var index = int.Parse(arrayMatch.Groups[2].Value, CultureInfo.InvariantCulture);
                if (_arrayElementTypes[name] == "WORD")
                    ((ushort[])_arrays[name])[index] = ToWord(EvaluateNumeric(right));
                else
                    ((bool[])_arrays[name])[index] = EvaluateBool(right);
                return;
            }
            if (!_types.TryGetValue(left, out var type))
                throw new InvalidOperationException($"Unknown target: {left}");
            _values[left] = type == "BOOL"
                ? EvaluateBool(right)
                : ConvertToType(EvaluateNumeric(right), type);
        }

        private bool EvaluateBool(string expression)
        {
            var text = expression.Trim();
            if (text.StartsWith("NOT ", StringComparison.OrdinalIgnoreCase))
                return !EvaluateBool(text[4..]);
            if (text.Equals("TRUE", StringComparison.OrdinalIgnoreCase)) return true;
            if (text.Equals("FALSE", StringComparison.OrdinalIgnoreCase)) return false;
            if (_values.TryGetValue(text, out var value) && value is bool flag) return flag;
            if (text.StartsWith("GVL.", StringComparison.Ordinal))
            {
                var match = Regex.Match(text, @"^GVL\.(\w+)\[(\d+)\]$");
                if (match.Success && _arrayElementTypes[match.Groups[1].Value] == "BOOL")
                    return ((bool[])_arrays[match.Groups[1].Value])[
                        int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture)];
            }
            return EvaluateNumeric(text) != 0;
        }

        private double EvaluateNumeric(string expression) => new ExpressionParser(this, expression).Parse();

        private double VariableValue(string name)
        {
            var arrayMatch = Regex.Match(name, @"^(?:GVL\.)?(\w+)$");
            if (arrayMatch.Success && _arrays.ContainsKey(arrayMatch.Groups[1].Value))
                throw new InvalidOperationException($"Array needs an index: {name}");
            if (!_values.TryGetValue(name, out var value))
                throw new InvalidOperationException($"Unknown variable: {name}");
            return ToDouble(value);
        }

        private double ArrayValue(string name, int index)
        {
            var arrayName = name.StartsWith("GVL.", StringComparison.Ordinal) ? name[4..] : name;
            if (!_arrays.TryGetValue(arrayName, out var array))
                throw new InvalidOperationException($"Unknown array: {name}");
            if (array is ushort[] words) return words[index];
            if (array is bool[] flags) return flags[index] ? 1 : 0;
            throw new InvalidOperationException($"Unsupported array: {name}");
        }

        private ushort GetWord(string operand)
        {
            var arrayMatch = Regex.Match(operand, @"^(?:GVL\.)?(\w+)\[(\d+)\]$");
            if (arrayMatch.Success)
                return (ushort)ArrayValue(arrayMatch.Groups[1].Value,
                    int.Parse(arrayMatch.Groups[2].Value, CultureInfo.InvariantCulture));
            if (!_values.TryGetValue(operand, out var value))
                throw new InvalidOperationException($"Unknown word: {operand}");
            return ToWord(ToDouble(value));
        }

        private int SizeOf(string operand)
        {
            var arrayMatch = Regex.Match(operand, @"^(?:GVL\.)?(\w+)\[(\d+)\]$");
            if (arrayMatch.Success)
            {
                var name = arrayMatch.Groups[1].Value;
                return _arrayElementTypes.TryGetValue(name, out var elementType) && elementType == "WORD" ? 2 : 1;
            }
            if (!_types.TryGetValue(operand, out var type))
                throw new InvalidOperationException($"Unknown SIZEOF operand: {operand}");
            return type switch
            {
                "BOOL" => 1,
                "INT" or "UINT" or "WORD" => 2,
                "DINT" or "UDINT" or "REAL" => 4,
                "LREAL" => 8,
                _ => throw new InvalidOperationException($"Unknown type: {type}")
            };
        }

        private byte[] GetBytes(string operand, int length)
        {
            var arrayMatch = Regex.Match(operand, @"^(?:GVL\.)?(\w+)\[(\d+)\]$");
            if (arrayMatch.Success)
            {
                var arrayName = arrayMatch.Groups[1].Value;
                var index = int.Parse(arrayMatch.Groups[2].Value, CultureInfo.InvariantCulture);
                if (!_arrays.TryGetValue(arrayName, out var array) || array is not ushort[] words)
                    throw new InvalidOperationException($"Unsupported MEMCPY source array: {operand}");
                var result = new byte[length];
                for (var offset = 0; offset < length; offset += 2)
                {
                    var word = words[index + offset / 2];
                    result[offset] = (byte)(word & 0xFF);
                    if (offset + 1 < length) result[offset + 1] = (byte)(word >> 8);
                }
                return result;
            }
            if (!_types.TryGetValue(operand, out var type))
                throw new InvalidOperationException($"Unknown MEMCPY source: {operand}");
            var value = _values[operand];
            var bytes = new byte[length];
            switch (type)
            {
                case "BOOL":
                    bytes[0] = value is true ? (byte)1 : (byte)0;
                    break;
                case "INT":
                    BinaryPrimitives.WriteInt16LittleEndian(bytes, (short)ToDouble(value));
                    break;
                case "UINT":
                case "WORD":
                    BinaryPrimitives.WriteUInt16LittleEndian(bytes, ToWord(ToDouble(value)));
                    break;
                case "DINT":
                    BinaryPrimitives.WriteInt32LittleEndian(bytes, (int)ToDouble(value));
                    break;
                case "UDINT":
                    BinaryPrimitives.WriteUInt32LittleEndian(bytes, (uint)ToDouble(value));
                    break;
                case "REAL":
                    BinaryPrimitives.WriteSingleLittleEndian(bytes, (float)ToDouble(value));
                    break;
                case "LREAL":
                    BinaryPrimitives.WriteDoubleLittleEndian(bytes, ToDouble(value));
                    break;
                default:
                    throw new InvalidOperationException($"Unsupported type: {type}");
            }
            return bytes;
        }

        private void SetBytes(string operand, byte[] bytes)
        {
            var arrayMatch = Regex.Match(operand, @"^(?:GVL\.)?(\w+)\[(\d+)\]$");
            if (arrayMatch.Success)
            {
                var arrayName = arrayMatch.Groups[1].Value;
                var index = int.Parse(arrayMatch.Groups[2].Value, CultureInfo.InvariantCulture);
                if (!_arrays.TryGetValue(arrayName, out var array) || array is not ushort[] words)
                    throw new InvalidOperationException($"Unsupported MEMCPY destination array: {operand}");
                for (var offset = 0; offset < bytes.Length; offset += 2)
                {
                    var low = bytes[offset];
                    var high = offset + 1 < bytes.Length ? bytes[offset + 1] : (byte)0;
                    words[index + offset / 2] = (ushort)(low | (high << 8));
                }
                return;
            }
            if (!_types.TryGetValue(operand, out var type))
                throw new InvalidOperationException($"Unknown MEMCPY destination: {operand}");
            object value = type switch
            {
                "BOOL" => bytes[0] != 0,
                "INT" => BinaryPrimitives.ReadInt16LittleEndian(bytes),
                "UINT" or "WORD" => BinaryPrimitives.ReadUInt16LittleEndian(bytes),
                "DINT" => BinaryPrimitives.ReadInt32LittleEndian(bytes),
                "UDINT" => BinaryPrimitives.ReadUInt32LittleEndian(bytes),
                "REAL" => BinaryPrimitives.ReadSingleLittleEndian(bytes),
                "LREAL" => BinaryPrimitives.ReadDoubleLittleEndian(bytes),
                _ => throw new InvalidOperationException($"Unsupported type: {type}")
            };
            _values[operand] = value;
        }

        private static object DefaultValue(string type) => type switch
        {
            "BOOL" => false,
            "INT" => (short)0,
            "UINT" or "WORD" => (ushort)0,
            "DINT" => 0,
            "UDINT" => 0u,
            "REAL" => 0f,
            "LREAL" => 0d,
            _ => 0d
        };

        private static object ConvertToType(double value, string type) => type switch
        {
            "BOOL" => value != 0,
            "INT" => (short)Math.Round(value, MidpointRounding.AwayFromZero),
            "UINT" or "WORD" => (ushort)Math.Round(value, MidpointRounding.AwayFromZero),
            "DINT" => (int)Math.Round(value, MidpointRounding.AwayFromZero),
            "UDINT" => (uint)Math.Round(value, MidpointRounding.AwayFromZero),
            "REAL" => (float)value,
            "LREAL" => value,
            _ => value
        };

        private static string InferType(object? value) => value switch
        {
            bool => "BOOL",
            float => "REAL",
            double => "LREAL",
            _ => "DINT"
        };

        private static double ToDouble(object? value) => value switch
        {
            null => 0,
            bool flag => flag ? 1 : 0,
            _ => Convert.ToDouble(value, CultureInfo.InvariantCulture)
        };

        private static ushort ToWord(double value) =>
            unchecked((ushort)(long)Math.Round(value, MidpointRounding.AwayFromZero));

        private sealed class ExpressionParser(StInterpreter owner, string text)
        {
            private int _position;
            private bool End => _position >= text.Length;

            public double Parse()
            {
                var value = ParseExpression();
                Skip();
                if (!End) throw new InvalidOperationException($"Unexpected token in expression: {text}");
                return value;
            }

            private double ParseExpression()
            {
                var value = ParseTerm();
                while (true)
                {
                    Skip();
                    if (Take('+')) value += ParseTerm();
                    else if (Take('-')) value -= ParseTerm();
                    else return value;
                }
            }

            private double ParseTerm()
            {
                var value = ParseFactor();
                while (true)
                {
                    Skip();
                    if (Take('*')) value *= ParseFactor();
                    else if (Take('/')) value /= ParseFactor();
                    else return value;
                }
            }

            private double ParseFactor()
            {
                Skip();
                if (Take('+')) return ParseFactor();
                if (Take('-')) return -ParseFactor();
                if (Take('('))
                {
                    var value = ParseExpression();
                    Skip();
                    if (!Take(')')) throw new InvalidOperationException($"Missing ')' in expression: {text}");
                    return value;
                }
                if (!End && char.IsDigit(text[_position]))
                {
                    var start = _position;
                    while (!End && (char.IsDigit(text[_position]) || text[_position] is '.' or 'e' or 'E' or '+' or '-'))
                    {
                        if (text[_position] is '+' or '-' && _position > start && text[_position - 1] is not ('e' or 'E'))
                            break;
                        _position++;
                    }
                    return double.Parse(text[start.._position], CultureInfo.InvariantCulture);
                }
                if (!End && (char.IsAsciiLetter(text[_position]) || text[_position] == '_'))
                {
                    var start = _position;
                    while (!End && (char.IsAsciiLetterOrDigit(text[_position]) || text[_position] is '_' or '.'))
                        _position++;
                    var name = text[start.._position];
                    Skip();
                    if (Take('('))
                    {
                        var arguments = new List<double>();
                        Skip();
                        if (!Take(')'))
                        {
                            while (true)
                            {
                                arguments.Add(ParseExpression());
                                Skip();
                                if (Take(')')) break;
                                if (!Take(',')) throw new InvalidOperationException($"Bad function call: {text}");
                            }
                        }
                        return ApplyFunction(name, arguments);
                    }
                    if (Take('['))
                    {
                        var index = (int)ParseExpression();
                        Skip();
                        if (!Take(']')) throw new InvalidOperationException($"Missing ']' in expression: {text}");
                        return owner.ArrayValue(name, index);
                    }
                    if (name.Equals("TRUE", StringComparison.OrdinalIgnoreCase)) return 1;
                    if (name.Equals("FALSE", StringComparison.OrdinalIgnoreCase)) return 0;
                    return owner.VariableValue(name);
                }
                throw new InvalidOperationException($"Unexpected expression: {text}");
            }

            private static double ApplyFunction(string name, List<double> arguments)
            {
                if (name.Equals("ROR", StringComparison.OrdinalIgnoreCase))
                {
                    var value = (ushort)((long)Math.Round(arguments[0], MidpointRounding.AwayFromZero) & 0xFFFF);
                    var shift = ((int)arguments[1]) % 16;
                    var rotated = (ushort)(((value >> shift) | (value << (16 - shift))) & 0xFFFF);
                    return rotated;
                }
                if (name.Equals("NOT", StringComparison.OrdinalIgnoreCase))
                    return arguments[0] == 0 ? 1 : 0;
                var separator = name.IndexOf("_TO_", StringComparison.Ordinal);
                if (separator > 0)
                {
                    var target = name[(separator + 4)..];
                    return target switch
                    {
                        "REAL" => (float)arguments[0],
                        "LREAL" => arguments[0],
                        "INT" or "DINT" => Math.Round(arguments[0], MidpointRounding.AwayFromZero),
                        "UINT" or "UDINT" => Math.Round(arguments[0], MidpointRounding.AwayFromZero),
                        _ => arguments[0]
                    };
                }
                throw new InvalidOperationException($"Unsupported function: {name}");
            }

            private void Skip()
            {
                while (!End && char.IsWhiteSpace(text[_position])) _position++;
            }

            private bool Take(char character)
            {
                if (End || text[_position] != character) return false;
                _position++;
                return true;
            }
        }
    }
}
