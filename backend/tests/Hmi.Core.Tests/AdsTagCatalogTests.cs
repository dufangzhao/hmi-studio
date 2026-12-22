using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class AdsTagCatalogTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("local", 851, null, null, null, null)]
    [InlineData("127.0.0.1.1.1", 1, "127.0.0.1", 200, 1, true)]
    [InlineData("0.0.0.0.0.0", 65535, "plc-node-01", 30000, 1000, false)]
    [InlineData("255.255.255.255.255.255", 851, "192.168.10.20", 2000, 250, true)]
    public void SchemaAcceptsValidAdsDeviceAndModelsRoundTrip(string amsNetId, int adsPort, string? targetHost,
        int? timeoutMs, int? readBatchSize, bool? excludeSystemVars)
    {
        var ads = new AdsDevice(amsNetId, adsPort, targetHost, timeoutMs, readBatchSize, excludeSystemVars);
        var catalog = new TagCatalog(HmiJson.SchemaVersion,
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 500, Ads: ads)],
            [new TagDefinition("t1", "Temp", "float64", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Temp", "LREAL")))]);

        var bytes = JsonSerializer.SerializeToUtf8Bytes(catalog, HmiJson.Options);
        var parsed = ProjectLoader.Parse<TagCatalog>(bytes, "tags.json");
        Assert.Equal(ads, parsed.Data.Devices[0].Ads);

        var deviceJson = parsed.Json.GetProperty("devices")[0].GetProperty("ads");
        Assert.Equal(targetHost is not null, deviceJson.TryGetProperty("targetHost", out _));
        Assert.Equal(timeoutMs is not null, deviceJson.TryGetProperty("timeoutMs", out _));
        Assert.Equal(readBatchSize is not null, deviceJson.TryGetProperty("readBatchSize", out _));
        Assert.Equal(excludeSystemVars is not null, deviceJson.TryGetProperty("excludeSystemVars", out _));

        using var fixture = new SampleProject();
        fixture.Save("tags.json", catalog with
        {
            Devices = [fixture.Snapshot().Tags.Data.Devices[0], catalog.Devices[0]],
            Tags = [.. fixture.Snapshot().Tags.Data.Tags, catalog.Tags[0]]
        });
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        Assert.Empty(load.Report.Diagnostics);
    }

    [Fact]
    public void ModelsPreserveDefaultsAndOmitUnsetAdsProperties()
    {
        var adsDevice = new AdsDevice("local");
        Assert.Equal(851, adsDevice.AdsPort);
        Assert.Null(adsDevice.TargetHost);
        Assert.Null(adsDevice.TimeoutMs);
        Assert.Null(adsDevice.ReadBatchSize);
        Assert.Null(adsDevice.ExcludeSystemVars);

        var simDevice = new DeviceDefinition("sim", "simulator", true);
        Assert.Null(simDevice.Ads);
        Assert.False(JsonSerializer.SerializeToElement(simDevice, HmiJson.Options).TryGetProperty("ads", out _));

        var modbusTagAddress = new TagAddress(Modbus: new ModbusAddress("inputRegister", 0));
        Assert.Null(modbusTagAddress.Ads);
        Assert.False(JsonSerializer.SerializeToElement(modbusTagAddress, HmiJson.Options).TryGetProperty("ads", out _));

        var adsAddress = new AdsAddress("MAIN.sName", "STRING(64)", 64, 0u, uint.MaxValue);
        var roundTrip = JsonSerializer.Deserialize<AdsAddress>(
            JsonSerializer.SerializeToUtf8Bytes(adsAddress, HmiJson.Options), HmiJson.Options);
        Assert.Equal(adsAddress, roundTrip);

        var minimalAddress = new AdsAddress("GVL.Flag", "BOOL");
        var minimalJson = JsonSerializer.SerializeToElement(minimalAddress, HmiJson.Options);
        Assert.False(minimalJson.TryGetProperty("stringLength", out _));
        Assert.False(minimalJson.TryGetProperty("sourceIndexGroup", out _));
        Assert.False(minimalJson.TryGetProperty("sourceIndexOffset", out _));
    }

    [Theory]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true}""")]
    [InlineData("""{"id":"sim","protocol":"simulator","enabled":true,"ads":{"amsNetId":"local","adsPort":851}}""")]
    [InlineData("""{"id":"s7","protocol":"s7","enabled":true,"s7":{"cpu":"S7-1500","host":"127.0.0.1","rack":0,"slot":1},"ads":{"amsNetId":"local","adsPort":851}}""")]
    [InlineData("""{"id":"mb","protocol":"modbus-tcp","enabled":true,"modbus":{"host":"127.0.0.1","port":502,"unitId":1},"ads":{"amsNetId":"local","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851},"modbus":{"host":"127.0.0.1","port":502,"unitId":1}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851},"s7":{"cpu":"S7-1500","host":"127.0.0.1","rack":0,"slot":1}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"LOCAL","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"127.0.0.1.1","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"127.0.0.1.1.1.1","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"256.0.0.1.1.1","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"01.0.0.1.1.1","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"127.0.0.1","adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":0}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":65536}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851.5}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local"}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"adsPort":851}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"targetHost":""}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"timeoutMs":199}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"timeoutMs":30001}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"readBatchSize":0}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"readBatchSize":1001}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"excludeSystemVars":"true"}}""")]
    [InlineData("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851,"extra":1}}""")]
    public void SchemaRejectsInvalidAdsDeviceDefinitions(string deviceJson)
    {
        var bytes = Encoding.UTF8.GetBytes($$"""{"schemaVersion":"1.0","devices":[{{deviceJson}}],"tags":[]}""");
        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics, diagnostic =>
            diagnostic.Severity == "error" && diagnostic.Path.StartsWith("/devices/0", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"LREAL"}""", null, null, null)]
    [InlineData("""{"symbolPath":"MAIN.sMsg","rawType":"STRING(64)","stringLength":64,"sourceIndexGroup":0,"sourceIndexOffset":4294967295}""", 64, 0u, 4294967295u)]
    [InlineData("""{"symbolPath":"MAIN.arr[1,2]","rawType":"REAL","sourceIndexGroup":1e3,"sourceIndexOffset":0.0}""", null, 1000u, 0u)]
    public void SchemaAcceptsValidAdsAddressAndWholeNumberUintFields(string adsJson, int? stringLength,
        uint? indexGroup, uint? indexOffset)
    {
        var bytes = Encoding.UTF8.GetBytes($$$"""
            {
              "schemaVersion": "1.0",
              "devices": [{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851}}],
              "tags": [{"id":"t1","name":"T1","dataType":"string","access":"ro","deviceId":"ads1","address":{"ads":{{{adsJson}}} }}]
            }
            """);
        var parsed = ProjectLoader.Parse<TagCatalog>(bytes, "tags.json");
        var ads = parsed.Data.Tags[0].Address!.Ads!;
        Assert.Equal(stringLength, ads.StringLength);
        Assert.Equal(indexGroup, ads.SourceIndexGroup);
        Assert.Equal(indexOffset, ads.SourceIndexOffset);
    }

    [Theory]
    [InlineData("""{"symbolPath":"GVL.Temp"}""")]
    [InlineData("""{"rawType":"REAL"}""")]
    [InlineData("""{"symbolPath":"","rawType":"REAL"}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":""}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"STRING(1)","stringLength":0}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"STRING(1)","stringLength":65536}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"STRING(1)","stringLength":10.5}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"REAL","sourceIndexGroup":-1}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"REAL","sourceIndexGroup":4294967296}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"REAL","sourceIndexOffset":-1}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"REAL","sourceIndexOffset":4294967296}""")]
    [InlineData("""{"symbolPath":"GVL.Temp","rawType":"REAL","unknown":true}""")]
    public void SchemaRejectsInvalidAdsAddressFields(string adsJson)
    {
        var bytes = Encoding.UTF8.GetBytes($$$"""
            {
              "schemaVersion": "1.0",
              "devices": [{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851}}],
              "tags": [{"id":"t1","name":"T1","dataType":"float32","access":"ro","deviceId":"ads1","address":{"ads":{{{adsJson}}} }}]
            }
            """);
        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics, diagnostic =>
            diagnostic.Severity == "error" && diagnostic.Path.StartsWith("/tags/0/address/ads", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("BOOL", "BOOL", "bool", 1, false, null, null)]
    [InlineData("BIT", "BIT", "bool", 1, false, null, null)]
    [InlineData("bool", "BOOL", "bool", 1, false, null, null)]
    [InlineData("SINT", "SINT", "int16", 1, false, null, null)]
    [InlineData("INT", "INT", "int16", 2, false, null, null)]
    [InlineData("USINT", "USINT", "uint16", 1, false, null, null)]
    [InlineData("UINT", "UINT", "uint16", 2, false, null, null)]
    [InlineData("BYTE", "BYTE", "uint16", 1, true, null, null)]
    [InlineData("WORD", "WORD", "uint16", 2, true, null, null)]
    [InlineData("DINT", "DINT", "int32", 4, false, null, null)]
    [InlineData("UDINT", "UDINT", "uint32", 4, false, null, null)]
    [InlineData("DWORD", "DWORD", "uint32", 4, true, null, null)]
    [InlineData("REAL", "REAL", "float32", 4, false, null, null)]
    [InlineData("LREAL", "LREAL", "float64", 8, false, null, null)]
    [InlineData("  lreal  ", "LREAL", "float64", 8, false, null, null)]
    [InlineData("STRING", "STRING", "string", 81, false, 80, null)]
    [InlineData("string", "STRING", "string", 81, false, 80, null)]
    [InlineData("STRING(1)", "STRING(1)", "string", 2, false, 1, 1)]
    [InlineData("String(64)", "STRING(64)", "string", 65, false, 64, 64)]
    [InlineData("STRING(65535)", "STRING(65535)", "string", 65536, false, 65535, 65535)]
    public void AdsTypeMapperSupportsCompleteLosslessMatrix(string rawType, string normalized, string hmiType,
        int byteSize, bool isBitString, int? stringLength, int? explicitStringLength)
    {
        Assert.True(AdsTypeMapper.TryMap(rawType, out var mapping));
        Assert.True(mapping.Supported);
        Assert.Equal(normalized, mapping.NormalizedRawType);
        Assert.Equal(hmiType, mapping.HmiType);
        Assert.Equal(byteSize, mapping.ByteSize);
        Assert.Equal(isBitString, mapping.IsBitString);
        Assert.Equal(stringLength, mapping.StringLength);
        Assert.Equal(explicitStringLength, mapping.ExplicitStringLength);
        Assert.Equal(hmiType == "string", mapping.IsString);
        Assert.Null(mapping.RejectReason);
    }

    [Theory]
    [InlineData("LINT")]
    [InlineData("ULINT")]
    [InlineData("LWORD")]
    [InlineData("lint")]
    [InlineData("ulint")]
    [InlineData("lword")]
    public void AdsTypeMapperExplicitlyRejects64BitIntegerTypesWithPrecisionReason(string rawType)
    {
        Assert.False(AdsTypeMapper.TryMap(rawType, out var mapping));
        Assert.False(mapping.Supported);
        Assert.Null(mapping.HmiType);
        Assert.NotNull(mapping.RejectReason);
        Assert.Contains("53", mapping.RejectReason);
        Assert.Contains("截断", mapping.RejectReason);
    }

    [Theory]
    [InlineData("WSTRING")]
    [InlineData("WSTRING(80)")]
    [InlineData("WSTRING(0)")]
    [InlineData("TIME")]
    [InlineData("LTIME")]
    [InlineData("DATE")]
    [InlineData("DT")]
    [InlineData("DATE_AND_TIME")]
    [InlineData("TOD")]
    [InlineData("TIME_OF_DAY")]
    [InlineData("LDATE")]
    [InlineData("LDT")]
    [InlineData("LTOD")]
    [InlineData("STRING(0)")]
    [InlineData("STRING(65536)")]
    [InlineData("STRING(-1)")]
    [InlineData("STRING()")]
    [InlineData("STRING(abc)")]
    [InlineData("STRING(080)")]
    [InlineData("STRING(9999999999)")]
    [InlineData("STRING(64")]
    [InlineData("STRING[80]")]
    [InlineData("ARRAY")]
    [InlineData("ARRAY [0..9] OF INT")]
    [InlineData("ARRAY[1..3,1..6] OF LREAL")]
    [InlineData("STRUCT")]
    [InlineData("STRUCT ST_Axis")]
    [InlineData("FB")]
    [InlineData("FUNCTION_BLOCK")]
    [InlineData("FB_Motor")]
    [InlineData("ST_PoseObserver")]
    [InlineData("DUT_Custom")]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("\uFEFF")]
    [InlineData(null)]
    public void AdsTypeMapperRejectsUnsupportedAndUnexpandedTypes(string? rawType)
    {
        Assert.False(AdsTypeMapper.TryMap(rawType, out var mapping));
        Assert.False(mapping.Supported);
        Assert.Null(mapping.HmiType);
        Assert.Null(mapping.ByteSize);
        Assert.False(mapping.IsString);
        Assert.False(string.IsNullOrWhiteSpace(mapping.RejectReason));
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("\t\u3000")]
    [InlineData("\u0085")]
    [InlineData("\uFEFF")]
    public void RejectsBlankAdsTargetHostAcrossLoadAndCandidateValidation(string blankHost)
    {
        using var fixture = new SampleProject();
        var baseSnapshot = fixture.Snapshot();
        var baseCatalog = baseSnapshot.Tags.Data;
        var adsDevice = new DeviceDefinition("ads1", "beckhoff-ads", true,
            Ads: new AdsDevice("127.0.0.1.1.1", 851, TargetHost: blankHost));
        var candidate = baseCatalog with { Devices = [.. baseCatalog.Devices, adsDevice] };
        fixture.Save("tags.json", candidate);

        var load = fixture.Load();
        Assert.False(load.Report.Valid);
        Assert.Contains(load.Report.Diagnostics, item =>
            item is { Code: "HMI011", Severity: "error", Path: "/devices/1/ads/targetHost" });

        var candidateFile = ProjectLoader.Parse<TagCatalog>(File.ReadAllBytes(fixture.PathFor("tags.json")), "tags.json");
        var report = ProjectValidator.ValidateTagCandidate(baseSnapshot, candidateFile, ct: Ct);
        Assert.False(report.Valid);
        Assert.Contains(report.Diagnostics, item =>
            item is { Code: "HMI011", Severity: "error", Path: "/devices/1/ads/targetHost" });
    }

    [Fact]
    public void ValidatesAdsDeviceBindingsAndCrossFieldRules()
    {
        using var fixture = new SampleProject();
        var baseSnapshot = fixture.Snapshot();
        var baseCatalog = baseSnapshot.Tags.Data;
        var adsDevice1 = new DeviceDefinition("ads1", "beckhoff-ads", true, Ads: new AdsDevice("local", 851));
        var adsDevice2 = new DeviceDefinition("ads2", "beckhoff-ads", true, Ads: new AdsDevice("127.0.0.1.1.1", 851));
        var startIndex = baseCatalog.Tags.Count;

        var testTags = new TagDefinition[]
        {
            // +0: valid ADS tag on ads1 (STRING with custom stringLength)
            new("ads.str.default", "Msg", "string", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Msg", "STRING", StringLength: 64))),
            // +1: valid ADS tag on ads1 (STRING(32) with matching stringLength)
            new("ads.str.match", "Msg2", "string", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Msg2", "STRING(32)", StringLength: 32))),
            // +2: missing address.ads on beckhoff-ads device -> HMI011 /address/ads
            new("ads.missing", "Missing", "float32", "ro", "ads1"),
            // +3: mixed address.modbus on beckhoff-ads device -> HMI011 /address/modbus
            new("ads.mixed", "Mixed", "float32", "ro", "ads1",
                Address: new TagAddress(
                    Modbus: new ModbusAddress("inputRegister", 0),
                    Ads: new AdsAddress("GVL.Mixed", "REAL"))),
            // +4: blank symbolPath -> HMI011 /address/ads/symbolPath
            new("ads.blank.sym", "BlankSym", "bool", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress(" \t\u3000 ", "BOOL"))),
            // +5: rejected 64-bit rawType LINT -> HMI011 /address/ads/rawType
            new("ads.lint", "Lint", "int32", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.BigInt", "LINT"))),
            // +6: rawType/dataType mismatch (REAL vs float64) -> HMI011 /address/ads/rawType
            new("ads.mismatch", "Mismatch", "float64", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Speed", "REAL"))),
            // +7: stringLength on non-STRING rawType -> HMI011 /address/ads/stringLength
            new("ads.strlen.nonstring", "BadLen", "int16", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Count", "INT", StringLength: 10))),
            // +8: stringLength conflicts with STRING(64) -> HMI011 /address/ads/stringLength
            new("ads.strlen.conflict", "BadLen2", "string", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("GVL.Label", "STRING(64)", StringLength: 80))),
            // +9: duplicate symbolPath on same device (Trim + ignore case) -> HMI013 warn
            new("ads.dup.same", "DupSame", "string", "ro", "ads1", Address: new TagAddress(Ads: new AdsAddress("  gvl.msg  ", "STRING"))),
            // +10: same symbolPath on different device -> allowed (no HMI013)
            new("ads.same.otherdev", "OtherDev", "string", "ro", "ads2", Address: new TagAddress(Ads: new AdsAddress("gvl.msg", "STRING"))),
            // +11: simulator device with reserved address.ads carrying unsupported ULINT -> HMI011 /address/ads/rawType
            new("sim.ads.ulint", "SimUlint", "uint32", "ro", "sim", Address: new TagAddress(Ads: new AdsAddress("GVL.Ulint", "ULINT"))),
        };

        var catalog = baseCatalog with
        {
            Devices = [.. baseCatalog.Devices, adsDevice1, adsDevice2],
            Tags = [.. baseCatalog.Tags, .. testTags]
        };
        fixture.Save("tags.json", catalog);
        var candidateFile = ProjectLoader.Parse<TagCatalog>(File.ReadAllBytes(fixture.PathFor("tags.json")), "tags.json");
        var report = ProjectValidator.ValidateTagCandidate(baseSnapshot, candidateFile, includeAddressAdvice: true, ct: Ct);

        Assert.False(report.Valid);
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 2}/address/ads");
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 3}/address/modbus");
        // Mixing address.modbus on an ADS device should not emit noisy reservation advice on top of HMI011.
        Assert.DoesNotContain(report.Diagnostics, d => d.Code == "HMI_TAG_ADDRESS_ADVICE" && d.Path.StartsWith($"/tags/{startIndex + 3}/", StringComparison.Ordinal));
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 4}/address/ads/symbolPath");
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 5}/address/ads/rawType" && d.Message.Contains("53"));
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 6}/address/ads/rawType");
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 7}/address/ads/stringLength");
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 8}/address/ads/stringLength");
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI013", Severity: "warn" } && d.Path == $"/tags/{startIndex + 9}/address/ads/symbolPath");
        Assert.DoesNotContain(report.Diagnostics, d => d.Path.StartsWith($"/tags/{startIndex + 10}/", StringComparison.Ordinal));
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path == $"/tags/{startIndex + 11}/address/ads/rawType" && d.Message.Contains("53"));
        Assert.DoesNotContain(report.Diagnostics, d => d.Path.StartsWith($"/tags/{startIndex + 0}/", StringComparison.Ordinal));
        Assert.DoesNotContain(report.Diagnostics, d => d.Path.StartsWith($"/tags/{startIndex + 1}/", StringComparison.Ordinal));
    }

    [Fact]
    public async Task PreviewAndPutEnforceAdsValidationAndAllowDuplicateSymbolPathAsWarning()
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var candidate = JsonNode.Parse(original.Bytes)!.AsObject();
        candidate["devices"]!.AsArray().Add(JsonSerializer.SerializeToNode(
            new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 250,
                Ads: new AdsDevice("127.0.0.1.1.1", 851, TargetHost: "localhost", TimeoutMs: 2000, ReadBatchSize: 250, ExcludeSystemVars: true)),
            HmiJson.Options));
        candidate["tags"]!.AsArray().Add(JsonSerializer.SerializeToNode(
            new TagDefinition("ads.word", "StatusWord", "uint16", "ro", "ads1",
                Address: new TagAddress(Ads: new AdsAddress("GVL.wStatus", "WORD"))),
            HmiJson.Options));
        candidate["tags"]!.AsArray().Add(JsonSerializer.SerializeToNode(
            new TagDefinition("ads.word.alias", "StatusWordAlias", "uint16", "ro", "ads1",
                Address: new TagAddress(Ads: new AdsAddress(" gvl.wstatus ", "WORD"))),
            HmiJson.Options));

        var preview = await Preview(client, candidate);
        Assert.True(preview.Valid);
        var warn = Assert.Single(preview.Diagnostics);
        Assert.Equal("HMI013", warn.Code);
        Assert.Equal("warn", warn.Severity);

        using var saved = await Put(client, candidate, original.Etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var stored = fixture.Snapshot().Tags;
        Assert.Equal(warn, Assert.Single(fixture.Load().Report.Diagnostics));

        // Now break rawType to LWORD -> both /api/tags/validate and PUT /api/tags must reject with HMI011.
        var lastTag = candidate["tags"]!.AsArray()[^1]!;
        lastTag["address"]!["ads"]!["rawType"] = "LWORD";
        lastTag["dataType"] = "uint32";
        var invalidPreview = await Preview(client, candidate);
        Assert.False(invalidPreview.Valid);
        Assert.Contains(invalidPreview.Diagnostics, d => d is { Code: "HMI011", Severity: "error" } && d.Path.EndsWith("/address/ads/rawType", StringComparison.Ordinal));

        using var rejected = await Put(client, candidate, stored.Etag);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.Equal(stored.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
    }

    [Theory]
    [InlineData("\u0085REAL\u0085")]
    [InlineData("\uFEFF\u0085\uFEFFREAL\u0085\uFEFF")]
    public void AdsTypeMapperAndValidatorNormalizeAlternatingNelAndBomRawType(string rawType)
    {
        Assert.Equal("REAL", ProjectValidator.TrimBlankText(rawType));
        Assert.True(AdsTypeMapper.TryMap(rawType, out var mapping));
        Assert.True(mapping.Supported);
        Assert.Equal("REAL", mapping.NormalizedRawType);
        Assert.Equal("float32", mapping.HmiType);
        Assert.Equal(4, mapping.ByteSize);

        using var fixture = new SampleProject();
        var baseSnapshot = fixture.Snapshot();
        var baseCatalog = baseSnapshot.Tags.Data;
        var catalog = baseCatalog with
        {
            Devices = [.. baseCatalog.Devices, new DeviceDefinition("ads1", "beckhoff-ads", true, Ads: new AdsDevice("local", 851))],
            Tags =
            [
                .. baseCatalog.Tags,
                new TagDefinition("ads.real.padded", "PaddedReal", "float32", "ro", "ads1",
                    Address: new TagAddress(Ads: new AdsAddress("GVL.Speed", rawType)))
            ]
        };
        fixture.Save("tags.json", catalog);

        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        Assert.Empty(load.Report.Diagnostics);

        var candidateFile = ProjectLoader.Parse<TagCatalog>(File.ReadAllBytes(fixture.PathFor("tags.json")), "tags.json");
        var report = ProjectValidator.ValidateTagCandidate(baseSnapshot, candidateFile, ct: Ct);
        Assert.True(report.Valid);
        Assert.Empty(report.Diagnostics);
    }

    [Theory]
    [InlineData("\u0085GVL.Temp\u0085")]
    [InlineData("\uFEFF\u0085\uFEFFGVL.Temp\u0085\uFEFF")]
    public void DuplicateAdsSymbolPathWithNelAndBomTriggersHmi013Warning(string paddedSymbolPath)
    {
        Assert.Equal("GVL.Temp", ProjectValidator.TrimBlankText(paddedSymbolPath));

        using var fixture = new SampleProject();
        var baseSnapshot = fixture.Snapshot();
        var baseCatalog = baseSnapshot.Tags.Data;
        var dupIndex = baseCatalog.Tags.Count + 1;
        var catalog = baseCatalog with
        {
            Devices = [.. baseCatalog.Devices, new DeviceDefinition("ads1", "beckhoff-ads", true, Ads: new AdsDevice("local", 851))],
            Tags =
            [
                .. baseCatalog.Tags,
                new TagDefinition("ads.temp.base", "TempBase", "float32", "ro", "ads1",
                    Address: new TagAddress(Ads: new AdsAddress("GVL.Temp", "REAL"))),
                new TagDefinition("ads.temp.dup", "TempDup", "float32", "ro", "ads1",
                    Address: new TagAddress(Ads: new AdsAddress(paddedSymbolPath, "REAL")))
            ]
        };
        fixture.Save("tags.json", catalog);

        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var loadWarn = Assert.Single(load.Report.Diagnostics);
        Assert.Equal("HMI013", loadWarn.Code);
        Assert.Equal("warn", loadWarn.Severity);
        Assert.Equal($"/tags/{dupIndex}/address/ads/symbolPath", loadWarn.Path);
        Assert.Contains("「GVL.Temp」", loadWarn.Message);
        Assert.DoesNotContain('\u0085', loadWarn.Message);
        Assert.DoesNotContain('\uFEFF', loadWarn.Message);

        var candidateFile = ProjectLoader.Parse<TagCatalog>(File.ReadAllBytes(fixture.PathFor("tags.json")), "tags.json");
        var candidateReport = ProjectValidator.ValidateTagCandidate(baseSnapshot, candidateFile, ct: Ct);
        Assert.True(candidateReport.Valid);
        Assert.Equal(loadWarn, Assert.Single(candidateReport.Diagnostics));
    }

    [Theory]
    [InlineData("device", "adsPort", "1e40")]
    [InlineData("device", "timeoutMs", "1e40")]
    [InlineData("device", "readBatchSize", "1e40")]
    [InlineData("tag", "stringLength", "1e40")]
    [InlineData("tag", "sourceIndexGroup", "1e40")]
    [InlineData("tag", "sourceIndexOffset", "1e40")]
    [InlineData("tag", "sourceIndexGroup", "1e400")]
    public void ParseAndLoadRejectOutOfDecimalAdsNumbersWithStandardHmi001(string target, string field, string rawNumber)
    {
        using var fixture = new SampleProject();
        var baseCatalog = fixture.Snapshot().Tags.Data;
        var expectedPath = target == "device"
            ? $"/devices/{baseCatalog.Devices.Count}/ads/{field}"
            : $"/tags/{baseCatalog.Tags.Count}/address/ads/{field}";
        var payload = BuildOutOfDecimalAdsCatalogJson(fixture.Snapshot().Tags.Bytes, target, field, rawNumber);
        var bytes = Encoding.UTF8.GetBytes(payload);

        var parseError = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(parseError.Diagnostics, d => d is { Code: "HMI001", Severity: "error" } && d.Path == expectedPath);

        File.WriteAllBytes(fixture.PathFor("tags.json"), bytes);
        var load = fixture.Load();
        Assert.Null(load.Snapshot);
        Assert.False(load.Report.Valid);
        Assert.Contains(load.Report.Diagnostics, d => d is { Code: "HMI001", Severity: "error" } && d.Path == expectedPath);
    }

    [Fact]
    public async Task ValidateEndpointRejectsOutOfDecimalAdsNumbersWithStandardHmi001()
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        var deviceIndex = original.Data.Devices.Count;
        var tagIndex = original.Data.Tags.Count;
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var cases = new (string Target, string Field, string ExpectedPath)[]
        {
            ("device", "adsPort", $"/devices/{deviceIndex}/ads/adsPort"),
            ("device", "timeoutMs", $"/devices/{deviceIndex}/ads/timeoutMs"),
            ("device", "readBatchSize", $"/devices/{deviceIndex}/ads/readBatchSize"),
            ("tag", "stringLength", $"/tags/{tagIndex}/address/ads/stringLength"),
            ("tag", "sourceIndexGroup", $"/tags/{tagIndex}/address/ads/sourceIndexGroup"),
            ("tag", "sourceIndexOffset", $"/tags/{tagIndex}/address/ads/sourceIndexOffset"),
        };

        foreach (var (target, field, expectedPath) in cases)
        {
            var catalogJson = BuildOutOfDecimalAdsCatalogJson(original.Bytes, target, field, "1e40");
            using var content = new StringContent($$"""{"catalog":{{catalogJson}}}""", Encoding.UTF8, "application/json");
            using var response = await client.PostAsync("/api/tags/validate", content, Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var report = (await ReadJson(response)).Deserialize<DiagnosticsReport>(HmiJson.Options)!;
            Assert.False(report.Valid);
            Assert.Contains(report.Diagnostics, d => d is { Code: "HMI001", Severity: "error" } && d.Path == expectedPath);
        }
    }

    [Theory]
    [InlineData("device.pollIntervalMs")]
    [InlineData("s7.rack")]
    [InlineData("s7.slot")]
    [InlineData("modbus.port")]
    [InlineData("modbus.baudRate")]
    [InlineData("modbus.dataBits")]
    [InlineData("modbus.stopBits")]
    [InlineData("modbus.unitId")]
    [InlineData("modbus.heartbeat.timeoutMs")]
    [InlineData("tag.offset")]
    [InlineData("tag.retentionDays")]
    [InlineData("tag.initialValue")]
    public void ParseAndLoadRejectAllOutOfDecimalIntegerFieldsWithStandardHmi001(string target)
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var devices = catalog["devices"]!.AsArray();
        var tags = catalog["tags"]!.AsArray();
        var deviceIndex = devices.Count;
        var tagIndex = tags.Count;
        string expectedPath;

        switch (target)
        {
            case "device.pollIntervalMs":
                devices.Add(JsonNode.Parse(
                    """{"id":"d1","protocol":"simulator","enabled":true,"pollIntervalMs":1e40}"""));
                expectedPath = $"/devices/{deviceIndex}/pollIntervalMs";
                break;
            case "s7.rack":
            case "s7.slot":
            {
                var field = target.Split('.')[1];
                var s7 = JsonNode.Parse("""{"cpu":"S7-1500","host":"127.0.0.1","rack":0,"slot":1}""")!.AsObject();
                s7[field] = JsonNode.Parse("1e40");
                devices.Add(new JsonObject
                {
                    ["id"] = "d1", ["protocol"] = "s7", ["enabled"] = true, ["s7"] = s7
                });
                expectedPath = $"/devices/{deviceIndex}/s7/{field}";
                break;
            }
            case "modbus.port":
            case "modbus.dataBits":
            case "modbus.stopBits":
            case "modbus.unitId":
            {
                var field = target.Split('.')[1];
                var modbus = new JsonObject { ["host"] = "127.0.0.1", ["port"] = 502, ["unitId"] = 1 };
                modbus[field] = JsonNode.Parse("1e40");
                devices.Add(new JsonObject
                {
                    ["id"] = "d1", ["protocol"] = "modbus-tcp", ["enabled"] = true, ["modbus"] = modbus
                });
                expectedPath = $"/devices/{deviceIndex}/modbus/{field}";
                break;
            }
            case "modbus.baudRate":
            {
                var modbus = new JsonObject
                {
                    ["serialPort"] = "COM1", ["baudRate"] = JsonNode.Parse("1e40"), ["unitId"] = 1
                };
                devices.Add(new JsonObject
                {
                    ["id"] = "d1", ["protocol"] = "modbus-rtu", ["enabled"] = true, ["modbus"] = modbus
                });
                expectedPath = $"/devices/{deviceIndex}/modbus/baudRate";
                break;
            }
            case "modbus.heartbeat.timeoutMs":
            {
                var modbus = new JsonObject
                {
                    ["host"] = "127.0.0.1",
                    ["port"] = 502,
                    ["unitId"] = 1,
                    ["heartbeat"] = new JsonObject
                    {
                        ["tagId"] = "pulse", ["timeoutMs"] = JsonNode.Parse("1e40")
                    }
                };
                devices.Add(new JsonObject
                {
                    ["id"] = "d1", ["protocol"] = "modbus-tcp", ["enabled"] = true, ["modbus"] = modbus
                });
                expectedPath = $"/devices/{deviceIndex}/modbus/heartbeat/timeoutMs";
                break;
            }
            case "tag.offset":
                tags.Add(JsonNode.Parse("""
                    {"id":"t.raw","name":"Raw","dataType":"uint16","access":"ro","deviceId":"sim",
                     "address":{"modbus":{"area":"inputRegister","offset":1e40}}}
                    """));
                expectedPath = $"/tags/{tagIndex}/address/modbus/offset";
                break;
            case "tag.retentionDays":
                tags.Add(JsonNode.Parse("""
                    {"id":"t.raw","name":"Raw","dataType":"uint16","access":"ro","deviceId":"sim",
                     "history":{"enabled":true,"mode":"cov","retentionDays":1e40}}
                    """));
                expectedPath = $"/tags/{tagIndex}/history/retentionDays";
                break;
            case "tag.initialValue":
                tags.Add(JsonNode.Parse("""
                    {"id":"t.raw","name":"Raw","dataType":"int32","access":"ro","deviceId":"sim","initialValue":1e40}
                    """));
                expectedPath = $"/tags/{tagIndex}/initialValue";
                break;
            default:
                throw new InvalidOperationException($"Unexpected target '{target}'.");
        }

        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());
        var parseError = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Single(parseError.Diagnostics,
            diagnostic => diagnostic is { Code: "HMI001", Severity: "error" } && diagnostic.Path == expectedPath);

        File.WriteAllBytes(fixture.PathFor("tags.json"), bytes);
        var load = fixture.Load();
        Assert.Null(load.Snapshot);
        Assert.False(load.Report.Valid);
        Assert.Contains(load.Report.Diagnostics,
            diagnostic => diagnostic is { Code: "HMI001", Severity: "error" } && diagnostic.Path == expectedPath);
    }

    [Fact]
    public void ParsePreservesFiniteOutOfDecimalFloatingPointFieldsAndRawBytes()
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        var tagIndex = tags.Count;
        tags.Add(JsonNode.Parse("""
            {
              "id":"t.large","name":"Large","dataType":"float64","access":"ro","deviceId":"sim",
              "initialValue":1e40,
              "alarm":{"enabled":true,"hh":1e40,"h":20,"l":10,"ll":-1e40,"deadband":1e40,"delaySec":1e40},
              "history":{"enabled":true,"mode":"interval","intervalSec":1e40,"deadband":1e40},
              "address":{"modbus":{"area":"inputRegister","offset":0,"scale":1e40,"bias":-1e40}}
            }
            """));
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());

        var parsed = ProjectLoader.Parse<TagCatalog>(bytes, "tags.json");
        var tag = parsed.Data.Tags[tagIndex];
        Assert.Equal(1e40, tag.InitialValue.GetDouble());
        Assert.Equal(1e40, tag.Alarm!.Hh);
        Assert.Equal(-1e40, tag.Alarm.Ll);
        Assert.Equal(1e40, tag.Alarm.Deadband);
        Assert.Equal(1e40, tag.Alarm.DelaySec);
        Assert.Equal(1e40, tag.History!.IntervalSec);
        Assert.Equal(1e40, tag.History.Deadband);
        Assert.Equal(1e40, tag.Address!.Modbus!.Scale);
        Assert.Equal(-1e40, tag.Address.Modbus.Bias);
        Assert.Equal(bytes, parsed.Bytes);
        Assert.Equal(1e40, parsed.Json.GetProperty("tags")[tagIndex].GetProperty("initialValue").GetDouble());
    }

    [Theory]
    [InlineData("alarm.deadband", "HMI010")]
    [InlineData("alarm.delaySec", "HMI010")]
    [InlineData("history.deadband", "HMI001")]
    [InlineData("history.intervalSec", "HMI001")]
    public void ParseRejectsNegativeOutOfDecimalFloatsUsingSignPreservingRepresentative(
        string target, string expectedCode)
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        var tagIndex = tags.Count;
        var tag = new JsonObject
        {
            ["id"] = "t.neg", ["name"] = "Neg", ["dataType"] = "float64", ["access"] = "ro", ["deviceId"] = "sim"
        };
        var field = target.Split('.')[1];
        if (target.StartsWith("alarm.", StringComparison.Ordinal))
            tag["alarm"] = new JsonObject { ["enabled"] = true, [field] = JsonNode.Parse("-1e40") };
        else
            tag["history"] = new JsonObject
            {
                ["enabled"] = true, ["mode"] = target == "history.intervalSec" ? "interval" : "cov",
                [field] = JsonNode.Parse("-1e40")
            };
        tags.Add(tag);
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());

        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics,
            diagnostic => diagnostic is { Code: var code, Severity: "error" } && code == expectedCode &&
                diagnostic.Path == $"/tags/{tagIndex}/{target.Replace('.', '/')}");
    }

    [Theory]
    [InlineData("initialValue", "HMI001")]
    [InlineData("address.modbus.bias", "HMI001")]
    [InlineData("alarm.hh", "HMI001")]
    [InlineData("alarm.h", "HMI001")]
    [InlineData("alarm.l", "HMI001")]
    [InlineData("alarm.ll", "HMI001")]
    [InlineData("alarm.deadband", "HMI010")]
    [InlineData("alarm.delaySec", "HMI010")]
    [InlineData("history.intervalSec", "HMI001")]
    [InlineData("history.deadband", "HMI001")]
    public void ParseRejectsNonFiniteFloatingPointFieldsWithStandardDiagnostics(string target, string expectedCode)
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        var tagIndex = tags.Count;
        var tag = new JsonObject
        {
            ["id"] = "t.inf", ["name"] = "Inf", ["dataType"] = "float64", ["access"] = "ro", ["deviceId"] = "sim"
        };
        if (target == "initialValue")
            tag["initialValue"] = JsonNode.Parse("1e400");
        else if (target == "address.modbus.bias")
            tag["address"] = new JsonObject
            {
                ["modbus"] = new JsonObject
                {
                    ["area"] = "inputRegister", ["offset"] = 0, ["bias"] = JsonNode.Parse("1e400")
                }
            };
        else
        {
            var section = target.Split('.')[0];
            var field = target.Split('.')[1];
            tag[section] = section == "alarm"
                ? new JsonObject { ["enabled"] = true, [field] = JsonNode.Parse("1e400") }
                : new JsonObject
                {
                    ["enabled"] = true, ["mode"] = "interval", [field] = JsonNode.Parse("1e400")
                };
        }
        tags.Add(tag);
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());

        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics,
            diagnostic => diagnostic is { Code: var code, Severity: "error" } && code == expectedCode &&
                diagnostic.Path == $"/tags/{tagIndex}/{target.Replace('.', '/')}");
    }

    [Fact]
    public void LoadAndValidateAcceptFloat64InitialValue1e40AndPreserveValue()
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        catalog["tags"]!.AsArray().Add(JsonNode.Parse("""
            {"id":"large.float","name":"Large Float","dataType":"float64","access":"ro","deviceId":"sim","initialValue":1e40}
            """));
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());
        File.WriteAllBytes(fixture.PathFor("tags.json"), bytes);

        var load = fixture.Load();
        Assert.NotNull(load.Snapshot);
        Assert.True(load.Report.Valid, string.Join("; ",
            load.Report.Diagnostics.Select(item => $"{item.Code}:{item.Path}:{item.Message}")));
        var tag = load.Snapshot.Tags.Data.Tags.Single(item => item.Id == "large.float");
        Assert.Equal(1e40, tag.InitialValue.GetDouble());
        Assert.Equal(bytes, load.Snapshot.Tags.Bytes);

        var report = ProjectValidator.ValidateTagCandidate(load.Snapshot, load.Snapshot.Tags, ct: Ct);
        Assert.True(report.Valid);
    }

    [Theory]
    [InlineData("device.ads.amsNetId", "1e40", "/devices/1/ads/amsNetId")]
    [InlineData("device.ads.amsNetId", "1e400", "/devices/1/ads/amsNetId")]
    [InlineData("device.ads.targetHost", "1e40", "/devices/1/ads/targetHost")]
    [InlineData("device.ads.excludeSystemVars", "1e40", "/devices/1/ads/excludeSystemVars")]
    [InlineData("device.protocol", "1e40", "/devices/1/protocol")]
    [InlineData("tag.address.ads.symbolPath", "1e40", "/tags/0/address/ads/symbolPath")]
    [InlineData("tag.address.ads.rawType", "1e40", "/tags/0/address/ads/rawType")]
    [InlineData("tag.dataType", "1e40", "/tags/0/dataType")]
    public void OutOfDecimalNumbersInNonNumericFieldsReturnStructuredHmi001(string target, string rawNumber, string expectedPath)
    {
        var catalog = JsonNode.Parse("""
            {
              "schemaVersion": "1.0",
              "devices": [
                { "id": "sim", "protocol": "simulator", "enabled": true },
                { "id": "ads1", "protocol": "beckhoff-ads", "enabled": true, "ads": { "amsNetId": "local", "adsPort": 851 } }
              ],
              "tags": [
                { "id": "ads.t", "name": "T", "dataType": "float32", "access": "ro", "deviceId": "ads1", "address": { "ads": { "symbolPath": "GVL.T", "rawType": "REAL" } } }
              ]
            }
            """)!.AsObject();
        var value = JsonNode.Parse(rawNumber);
        switch (target)
        {
            case "device.ads.amsNetId": catalog["devices"]![1]!["ads"]!["amsNetId"] = value; break;
            case "device.ads.targetHost": catalog["devices"]![1]!["ads"]!["targetHost"] = value; break;
            case "device.ads.excludeSystemVars": catalog["devices"]![1]!["ads"]!["excludeSystemVars"] = value; break;
            case "device.protocol": catalog["devices"]![1]!["protocol"] = value; break;
            case "tag.address.ads.symbolPath": catalog["tags"]![0]!["address"]!["ads"]!["symbolPath"] = value; break;
            case "tag.address.ads.rawType": catalog["tags"]![0]!["address"]!["ads"]!["rawType"] = value; break;
            case "tag.dataType": catalog["tags"]![0]!["dataType"] = value; break;
        }
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());

        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics, diagnostic => diagnostic is { Code: "HMI001", Severity: "error" } &&
            diagnostic.Path == expectedPath);
    }

    [Theory]
    [InlineData("alarm.deadband", "HMI010")]
    [InlineData("alarm.delaySec", "HMI010")]
    [InlineData("history.deadband", "HMI001")]
    public void SubnormalNegativeFloatCannotBypassZeroMinimum(string target, string expectedCode)
    {
        using var fixture = new SampleProject();
        var catalog = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        var tags = catalog["tags"]!.AsArray();
        var tagIndex = tags.Count;
        var section = target.Split('.')[0];
        var field = target.Split('.')[1];
        var tag = new JsonObject
        {
            ["id"] = "t.subneg", ["name"] = "SubNeg", ["dataType"] = "float64", ["access"] = "ro", ["deviceId"] = "sim",
            [section] = section == "alarm"
                ? new JsonObject { ["enabled"] = true, [field] = JsonNode.Parse("-1e-40") }
                : new JsonObject { ["enabled"] = true, ["mode"] = "interval", ["intervalSec"] = 1, [field] = JsonNode.Parse("-1e-40") }
        };
        tags.Add(tag);
        var bytes = Encoding.UTF8.GetBytes(catalog.ToJsonString());

        var error = Assert.Throws<ProjectFileException>(() => ProjectLoader.Parse<TagCatalog>(bytes, "tags.json"));
        Assert.Contains(error.Diagnostics, diagnostic => diagnostic is { Code: var code, Severity: "error" } &&
            code == expectedCode && diagnostic.Path == $"/tags/{tagIndex}/{section}/{field}");
    }

    [Fact]
    public void SubnormalPositiveHistoryIntervalPassesAndSubnormalIntegerIsRejected()
    {
        var validJson = """
            {
              "schemaVersion": "1.0",
              "devices": [{ "id": "sim", "protocol": "simulator", "enabled": true }],
              "tags": [{
                "id": "t.subpos", "name": "SubPos", "dataType": "float64", "access": "ro", "deviceId": "sim",
                "history": { "enabled": true, "mode": "interval", "intervalSec": 1e-40 }
              }]
            }
            """;
        var parsed = ProjectLoader.Parse<TagCatalog>(Encoding.UTF8.GetBytes(validJson), "tags.json");
        Assert.Equal(1e-40, parsed.Data.Tags.Single().History!.IntervalSec);

        var invalidIntJson = """
            {
              "schemaVersion": "1.0",
              "devices": [{ "id": "ads1", "protocol": "beckhoff-ads", "enabled": true, "ads": { "amsNetId": "local", "adsPort": 851 } }],
              "tags": [{
                "id": "t.subint", "name": "SubInt", "dataType": "float32", "access": "ro", "deviceId": "ads1",
                "address": { "ads": { "symbolPath": "GVL.T", "rawType": "REAL", "sourceIndexGroup": 1e-40 } }
              }]
            }
            """;
        var error = Assert.Throws<ProjectFileException>(() =>
            ProjectLoader.Parse<TagCatalog>(Encoding.UTF8.GetBytes(invalidIntJson), "tags.json"));
        Assert.Contains(error.Diagnostics, diagnostic => diagnostic is { Code: "HMI001", Severity: "error" } &&
            diagnostic.Path == "/tags/0/address/ads/sourceIndexGroup");
    }

    [Fact]
    public void NonTagCatalogDocumentsPreserveExistingNumericValidationBehavior()
    {
        var screenWithInfinity = """
            {
              "schemaVersion": "1.0",
              "id": "s1",
              "title": "S1",
              "revision": 1,
              "canvas": { "width": 1e400, "height": 900, "gridSize": 10, "backgroundToken": "--hmi-bg" },
              "nodes": [],
              "edges": []
            }
            """;
        Assert.ThrowsAny<Exception>(() =>
            ProjectLoader.Parse<ScreenDefinition>(Encoding.UTF8.GetBytes(screenWithInfinity), "screens/s1.json"));

        using var fixture = new SampleProject();
        var widget = JsonNode.Parse(fixture.Snapshot().Widgets.Json.GetProperty("widgets")[0].GetRawText())!.AsObject();
        widget["ports"] = new JsonArray(new JsonObject
        {
            ["id"] = "p1", ["side"] = "left", ["offset"] = JsonNode.Parse("1e-40"), ["electrical"] = true
        });
        var parsedWidget = ProjectLoader.Parse<WidgetManifest>(
            Encoding.UTF8.GetBytes(widget.ToJsonString()), "widget.json");
        Assert.Equal(1e-40, parsedWidget.Data.Ports[0].Offset);
    }

    private static string BuildOutOfDecimalAdsCatalogJson(byte[] baseBytes, string target, string field, string rawNumber)
    {
        var catalog = JsonNode.Parse(baseBytes)!.AsObject();
        var adsDevice = JsonNode.Parse("""{"id":"ads1","protocol":"beckhoff-ads","enabled":true,"ads":{"amsNetId":"local","adsPort":851}}""")!.AsObject();
        var adsTag = JsonNode.Parse("""{"id":"ads.num","name":"Num","dataType":"string","access":"ro","deviceId":"ads1","address":{"ads":{"symbolPath":"GVL.Msg","rawType":"STRING"}}}""")!.AsObject();
        if (target == "device")
            adsDevice["ads"]![field] = JsonNode.Parse(rawNumber);
        else
            adsTag["address"]!["ads"]![field] = JsonNode.Parse(rawNumber);
        catalog["devices"]!.AsArray().Add(adsDevice);
        catalog["tags"]!.AsArray().Add(adsTag);
        return catalog.ToJsonString();
    }

    [Fact]
    public void PreservesExactLiteralTagIdMatchingAndIsBlankTagIdBehavior()
    {
        Assert.True(ProjectValidator.IsBlankTagId(""));
        Assert.True(ProjectValidator.IsBlankTagId("   \t\r\n\u3000\u0085\uFEFF"));
        Assert.False(ProjectValidator.IsBlankTagId(" 001 "));

        using var fixture = new SampleProject();
        var baseCatalog = fixture.Snapshot().Tags.Data;
        var catalog = baseCatalog with
        {
            Tags =
            [
                .. baseCatalog.Tags,
                new TagDefinition("001", "ZeroOne", "uint16", "ro", "sim"),
                new TagDefinition(" 001 ", "PaddedZeroOne", "uint16", "ro", "sim")
            ]
        };
        fixture.Save("tags.json", catalog);
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        Assert.Empty(load.Report.Diagnostics);
    }

    [Fact]
    public void BlankProjectStartsEmptyAndAcceptsLegacyCatalogWithoutAds()
    {
        var root = LocateProjectRoot();
        var load = ProjectLoader.Load(Path.Combine(root, "projects", "blank"),
            Path.Combine(root, "schemas", "widget-manifests.bundle.json"));
        Assert.NotNull(load.Snapshot);
        Assert.True(load.Report.Valid, string.Join(Environment.NewLine, load.Report.Diagnostics));
        Assert.Equal(0, load.Report.ErrorCount);
        Assert.Equal("simulator", load.Snapshot.Project.Data.DataSourceMode);
        Assert.Empty(load.Snapshot.Tags.Data.Tags);
        var source = Assert.Single(load.Snapshot.Tags.Data.Devices);
        Assert.True(source.Enabled);
        Assert.Equal("simulator", source.Protocol);
        var main = Assert.Single(load.Snapshot.Screens.Values).Data;
        Assert.Equal(load.Snapshot.Project.Data.DefaultScreen, main.Id);
        Assert.Empty(main.Nodes);
        Assert.Empty(main.Edges);

        var legacy = ProjectLoader.Parse<TagCatalog>(
            File.ReadAllBytes(Path.Combine(root, "docs", "examples", "legacy-210-tags.json")), "tags.json");
        Assert.Equal(210, legacy.Data.Tags.Count);
        Assert.All(legacy.Data.Devices, device => Assert.Null(device.Ads));
        Assert.All(legacy.Data.Tags, tag => Assert.Null(tag.Address?.Ads));
        var candidateReport = ProjectValidator.ValidateTagCandidate(load.Snapshot, legacy, ct: Ct);
        Assert.True(candidateReport.Valid);
        Assert.Equal(0, candidateReport.ErrorCount);
    }

    private static string LocateProjectRoot()
    {
        foreach (var start in new[] { Environment.CurrentDirectory, AppContext.BaseDirectory })
        {
            for (var dir = new DirectoryInfo(start); dir is not null; dir = dir.Parent)
            {
                var blank = Path.Combine(dir.FullName, "projects", "blank", "project.json");
                var manifests = Path.Combine(dir.FullName, "schemas", "widget-manifests.bundle.json");
                if (File.Exists(blank) && File.Exists(manifests)) return dir.FullName;
            }
        }
        throw new DirectoryNotFoundException("Could not locate projects/blank and schemas/widget-manifests.bundle.json.");
    }

    private static async Task<DiagnosticsReport> Preview(HttpClient client, JsonObject catalog)
    {
        using var response = await client.PostAsJsonAsync("/api/tags/validate", new { catalog }, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await ReadJson(response)).Deserialize<DiagnosticsReport>(HmiJson.Options)!;
    }

    private static async Task<HttpResponseMessage> Put(HttpClient client, JsonObject catalog, string etag)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(catalog) };
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{etag}\"");
        return await client.SendAsync(request, Ct);
    }
}
