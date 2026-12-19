using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Runtime.Modbus;
using static Hmi.Core.Tests.ApiTests;

namespace Hmi.Core.Tests;

public sealed class ModbusTagCatalogTests
{
    private const string ValidMapping = """{"area":"inputRegister","offset":32768,"rawType":"uint16","scale":0.1}""";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static string? CliPath => Environment.GetEnvironmentVariable("HMI_TEST_CLI_DLL");
    public static bool CliIsAvailable => !string.IsNullOrWhiteSpace(CliPath);

    [Theory]
    [InlineData("""{"tagId":"pulse","timeoutMs":499}""")]
    [InlineData("""{"tagId":"pulse","timeoutMs":300001}""")]
    [InlineData("""{"tagId":"pulse","timeoutMs":500.5}""")]
    [InlineData("""{"tagId":"","timeoutMs":500}""")]
    [InlineData("""{"tagId":"pulse"}""")]
    [InlineData("""{"timeoutMs":500}""")]
    [InlineData("""{"tagId":"pulse","timeoutMs":500,"extra":true}""")]
    [InlineData("null")]
    public void HeartbeatSchemaRejectsInvalidSettings(string json)
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", catalog =>
        {
            var device = catalog["devices"]![0]!;
            device["protocol"] = "modbus-tcp";
            device["modbus"] = JsonNode.Parse("""{"host":"127.0.0.1","port":502,"unitId":1}""");
            device["modbus"]!["heartbeat"] = JsonNode.Parse(json);
        });
        var load = fixture.Load();
        Assert.Null(load.Snapshot);
        Assert.Contains(load.Report.Diagnostics, item => item.Path.StartsWith("/devices/0/modbus/heartbeat", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("modbus-tcp", 500, "ro")]
    [InlineData("modbus-rtu", 300000, "rw")]
    public async Task PreviewAndSaveProtectHeartbeatReferences(string protocol, int timeout, string access)
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        ModbusDevice settings = protocol == "modbus-tcp" ? new(1, "127.0.0.1", 502) : new(1, SerialPort: "COM1", BaudRate: 9600);
        Assert.False(JsonSerializer.SerializeToElement(settings, HmiJson.Options).TryGetProperty("heartbeat", out _));
        var heartbeat = new ModbusHeartbeat("pulse", timeout);
        var device = new DeviceDefinition("bench", protocol, true, Modbus: settings with { Heartbeat = heartbeat });
        var pulse = new TagDefinition("pulse", "Pulse", "uint16", access, "bench", Address: new(Modbus: new("holdingRegister", 0)));
        fixture.Save("tags.json", catalog with { Devices = [.. catalog.Devices, device], Tags = [.. catalog.Tags, pulse] });
        var original = fixture.Snapshot().Tags;
        Assert.Equal(heartbeat, original.Data.Devices[1].Modbus!.Heartbeat);
        Assert.True(fixture.Load().Report.Valid);
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        await Reject("HMI006", tags => tags.RemoveAt(tags.Count - 1));
        await Reject("HMI011", tags => tags[^1]!["deviceId"] = "sim");
        await Reject("HMI008", tags => tags[^1]!["access"] = "wo");
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));

        async Task Reject(string code, Action<JsonArray> edit)
        {
            var candidate = JsonNode.Parse(original.Bytes)!.AsObject();
            edit(candidate["tags"]!.AsArray());
            var preview = await Preview(client, candidate);
            Assert.False(preview.Valid);
            var error = Assert.Single(preview.Diagnostics, item => item.Severity == "error");
            Assert.Equal(code, error.Code);
            Assert.Equal("/devices/1/modbus/heartbeat/tagId", error.Path);
            using var save = await Put(client, candidate, original.Etag);
            Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
            Assert.Contains(error, (await ReadJson(save)).GetProperty("diagnostics").Deserialize<Diagnostic[]>(HmiJson.Options)!);
        }
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("\t\u3000")]
    [InlineData("\u0085")]
    [InlineData("\uFEFF")]
    public async Task RejectsBlankHeartbeatTagIdAcrossLoadPreviewSaveAndCliEvenWhenLiteralBlankTagExists(string blankId)
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var candidate = JsonNode.Parse(original.Bytes)!.AsObject();
        candidate["devices"]!.AsArray().Add(JsonSerializer.SerializeToNode(
            new DeviceDefinition("bench", "modbus-tcp", true, Modbus: new(1, "127.0.0.1", 502, Heartbeat: new(blankId, 3000))),
            HmiJson.Options));
        candidate["tags"]!.AsArray().Add(JsonSerializer.SerializeToNode(
            new TagDefinition(blankId, "BlankTag", "uint16", "ro", "bench", Address: new(Modbus: new("inputRegister", 0))),
            HmiJson.Options));

        var preview = await Preview(client, candidate);
        Assert.False(preview.Valid);
        var error = Assert.Single(preview.Diagnostics, item =>
            item is { Severity: "error", Code: "HMI006", Path: "/devices/1/modbus/heartbeat/tagId" });

        using var save = await Put(client, candidate, original.Etag);
        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
        Assert.Contains(error, (await ReadJson(save)).GetProperty("diagnostics").Deserialize<Diagnostic[]>(HmiJson.Options)!);
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));

        File.WriteAllText(fixture.PathFor("tags.json"), candidate.ToJsonString(HmiJson.Options));
        var reloaded = fixture.Load();
        Assert.False(reloaded.Report.Valid);
        Assert.Contains(reloaded.Report.Diagnostics, item =>
            item is { Severity: "error", Code: "HMI006", Path: "/devices/1/modbus/heartbeat/tagId" });
        if (CliIsAvailable)
        {
            var start = new ProcessStartInfo("dotnet")
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                WorkingDirectory = fixture.Root
            };
            foreach (var argument in new[] { CliPath!, "check", fixture.Root, "--manifests", fixture.Manifests, "--json" })
                start.ArgumentList.Add(argument);
            using var process = Process.Start(start)!;
            var output = await process.StandardOutput.ReadToEndAsync(Ct);
            await process.WaitForExitAsync(Ct);
            Assert.NotEqual(0, process.ExitCode);
            var report = JsonSerializer.Deserialize<DiagnosticsReport>(output, HmiJson.Options)!;
            Assert.Contains(report.Diagnostics, item =>
                item is { Severity: "error", Code: "HMI006", Path: "/devices/1/modbus/heartbeat/tagId" });
        }
    }

    [Theory]
    [InlineData("int16")]
    [InlineData("uint16")]
    [InlineData("int32")]
    [InlineData("uint32")]
    [InlineData("float32")]
    public void SchemaAcceptsEachRawTypeAndSerializationOmitsUnsetRawType(string rawType)
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json =>
        {
            Map(json, 4, ValidMapping);
            json["tags"]![4]!["address"]!["modbus"]!["rawType"] = rawType;
            Map(json, 0, """{"area":"coil","offset":32768}""");
        });
        var load = fixture.Load();
        Assert.True(load.Report.Valid);
        var model = load.Snapshot!.Tags.Data;
        Assert.Equal(rawType, model.Tags[4].Address!.Modbus!.RawType);
        var saved = JsonSerializer.SerializeToElement(model, HmiJson.Options);
        Assert.Equal(rawType, saved.GetProperty("tags")[4].GetProperty("address").GetProperty("modbus").GetProperty("rawType").GetString());
        Assert.False(saved.GetProperty("tags")[0].GetProperty("address").GetProperty("modbus").TryGetProperty("rawType", out _));
    }

    [Fact]
    public void UnchangedSimulatedReservationsKeepTheirShapeAndOnlyChangedMappingsGetAdvice()
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", json =>
        {
            json["tags"]!.AsArray().Add(JsonNode.Parse("""
                {"id":"temp.before","name":"TEMP","deviceId":"sim","dataType":"float32","access":"ro",
                 "address":{"modbus":{"area":"inputRegister","offset":420,"byteOrder":"ABCD","scale":0.1}}}
                """));
            json["tags"]!.AsArray().Add(JsonNode.Parse("""
                {"id":"temp.after","name":"TEMP","deviceId":"sim","dataType":"float32","access":"ro",
                 "address":{"modbus":{"area":"inputRegister","offset":421,"byteOrder":"ABCD","scale":0.1}}}
                """));
        });
        var snapshot = fixture.Snapshot();
        Assert.Empty(fixture.Load().Report.Diagnostics);
        Assert.Empty(ModbusReadPlan.Build(snapshot.Tags).Blocks);
        Assert.Empty(ProjectValidator.ValidateTagCandidate(snapshot, snapshot.Tags, includeAddressAdvice: true, ct: Ct).Diagnostics);

        fixture.Edit("tags.json", json => json["tags"]![5]!["address"]!["modbus"]!["offset"] = 422);
        var candidate = fixture.Snapshot().Tags;
        var advice = Assert.Single(ProjectValidator.ValidateTagCandidate(snapshot, candidate, includeAddressAdvice: true, ct: Ct).Diagnostics);
        Assert.Equal("HMI_TAG_ADDRESS_ADVICE", advice.Code);
        Assert.Equal("/tags/5/address/modbus", advice.Path);
        Assert.Contains("可能", advice.Message);
        Assert.Empty(ProjectValidator.ValidateTagCandidate(snapshot, candidate, ct: Ct).Diagnostics);
        Assert.Null(candidate.Data.Tags[5].Address!.Modbus!.RawType);
    }

    [Fact]
    public async Task CandidateAndPutPreserveOmittedFieldsAndReportOnlyTrueConflicts()
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        var candidate = JsonNode.Parse(original.Json.GetRawText())!.AsObject();
        Map(candidate, 0, """{"area":"discreteInput","offset":32768}""");
        Map(candidate, 4, ValidMapping);
        candidate["tags"]!.AsArray().Add(JsonNode.Parse("""
            {"id":"meter.total","name":"Count","deviceId":"sim","dataType":"uint32","access":"ro",
             "address":{"modbus":{"area":"inputRegister","offset":32769,"rawType":"uint32","byteOrder":"ABCD"}}}
            """));
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var noConflict = await Preview(client, candidate);
        Assert.True(noConflict.Valid);
        Assert.All(noConflict.Diagnostics, diagnostic => Assert.Equal("HMI_TAG_ADDRESS_ADVICE", diagnostic.Code));
        Assert.Equal(2, noConflict.WarningCount);
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
        using var saved = await Put(client, candidate, original.Etag);
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        var stored = fixture.Snapshot().Tags;
        Assert.True(JsonElement.DeepEquals(stored.Json, JsonSerializer.SerializeToElement(candidate)));
        Assert.False(stored.Json.GetProperty("tags")[0].GetProperty("address").GetProperty("modbus").TryGetProperty("rawType", out _));
        Assert.False(stored.Json.GetProperty("tags")[4].GetProperty("address").GetProperty("modbus").TryGetProperty("byteOrder", out _));

        // The double word now claims the single register's offset as well as its own start.
        candidate["tags"]![4]!["address"]!["modbus"]!["offset"] = 32770;
        var overlap = await Preview(client, candidate);
        Assert.True(overlap.Valid);
        var warning = Assert.Single(overlap.Diagnostics, diagnostic => diagnostic.Code == "HMI013");
        Assert.Equal("HMI013", warning.Code);
        Assert.Contains("meter.total", warning.Message);
        Assert.Contains("temperature", warning.Message);
        Assert.Contains("32770–32770", warning.Message);
        using var warnedSave = await Put(client, candidate, stored.Etag);
        Assert.Equal(HttpStatusCode.OK, warnedSave.StatusCode);
        Assert.Equal(warning, Assert.Single(fixture.Load().Report.Diagnostics));
    }

    [Theory]
    [InlineData("""{"area":"inputRegister","offset":0,"rawType":"float64"}""", "/rawType")]
    [InlineData("""{"area":"inputRegister","offset":0,"rawType":null}""", "/rawType")]
    [InlineData("""{"area":"coil","offset":0,"rawType":"uint16"}""", "/rawType")]
    [InlineData("""{"area":"inputRegister","offset":65535,"rawType":"int32"}""", "/offset")]
    [InlineData("""{"area":"inputRegister","offset":65536}""", "/offset")]
    [InlineData("""{"area":"inputRegister","offset":1e40}""", "/offset")]
    [InlineData("""{"area":"holding","offset":0}""", "/area")]
    [InlineData("""{"area":"inputRegister","offset":0,"byteOrder":"ABDC"}""", "/byteOrder")]
    [InlineData("""{"area":"inputRegister","offset":0,"scale":1e400}""", "/scale")]
    [InlineData("""{"area":"coil","offset":0,"scale":0.1}""", "/scale")]
    [InlineData("""{"area":"discreteInput","offset":0,"bias":1}""", "/bias")]
    [InlineData("""{"area":"coil","offset":0}""", "/dataType")]
    public async Task CandidateAndPutRejectBadAddressFields(string modbus, string field)
    {
        using var fixture = new SampleProject();
        var original = fixture.Snapshot().Tags;
        var candidate = JsonNode.Parse(original.Json.GetRawText())!.AsObject();
        var index = field is "/bias" or "/scale" ? 0 : 4;
        Map(candidate, index, modbus);
        await using var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"));
        using var client = Client(app);
        await Login(client, "engineer", "eng123");

        var preview = await Preview(client, candidate);
        Assert.False(preview.Valid);
        var path = field == "/dataType" ? $"/tags/{index}/dataType" : $"/tags/{index}/address/modbus{field}";
        Assert.Contains(preview.Diagnostics, diagnostic => diagnostic.Severity == "error" && diagnostic.Path == path);
        using var save = await Put(client, candidate, original.Etag);
        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
        var errors = (await ReadJson(save)).GetProperty("diagnostics").Deserialize<Diagnostic[]>(HmiJson.Options)!;
        Assert.Equal(preview.Diagnostics, errors);
        Assert.Equal(original.Bytes, File.ReadAllBytes(fixture.PathFor("tags.json")));
    }

    [Fact(Skip = "Set HMI_TEST_CLI_DLL to run this test against a compiled hmi.dll.", SkipUnless = nameof(CliIsAvailable))]
    public async Task BuiltCliAcceptsOptionalRawTypeAndRejectsInvalidTypeAndSpan()
    {
        using var fixture = new SampleProject();
        Assert.True(File.Exists(CliPath), $"Missing compiled CLI at {CliPath}");
        fixture.Edit("tags.json", json => Map(json, 4, ValidMapping));
        var valid = await Check();
        Assert.Equal(0, valid.Exit);
        Assert.Empty(valid.Report.Diagnostics);

        fixture.Edit("tags.json", json => json["tags"]![4]!["address"]!["modbus"]!["rawType"] = "double");
        var badType = await Check();
        Assert.Equal(1, badType.Exit);
        Assert.Contains(badType.Report.Diagnostics, diagnostic => diagnostic is { Code: "HMI011", Path: "/tags/4/address/modbus/rawType" });

        fixture.Edit("tags.json", json => Map(json, 4, """{"area":"inputRegister","offset":65535,"rawType":"float32"}"""));
        var badSpan = await Check();
        Assert.Equal(1, badSpan.Exit);
        Assert.Contains(badSpan.Report.Diagnostics, diagnostic => diagnostic is { Code: "HMI011", Path: "/tags/4/address/modbus/offset" });

        async Task<(int Exit, DiagnosticsReport Report)> Check()
        {
            var start = new ProcessStartInfo("dotnet")
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                WorkingDirectory = fixture.Root
            };
            foreach (var argument in new[] { CliPath!, "check", fixture.Root, "--manifests", fixture.Manifests, "--json" })
                start.ArgumentList.Add(argument);
            using var process = Process.Start(start)!;
            var output = await process.StandardOutput.ReadToEndAsync(Ct);
            await process.WaitForExitAsync(Ct);
            return (process.ExitCode, JsonSerializer.Deserialize<DiagnosticsReport>(output, HmiJson.Options)!);
        }
    }

    private static void Map(JsonObject catalog, int index, string modbus) =>
        catalog["tags"]![index]!["address"] = new JsonObject { ["modbus"] = JsonNode.Parse(modbus) };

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
