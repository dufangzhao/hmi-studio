using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hmi.Runtime.Modbus;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.ModbusLoopbackPeer;
using static Hmi.Core.Tests.ModbusPollingTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class ModbusAcquisitionApiTests
{
    private const string Bench = "bench-1";
    private const string Reference = "bench-2";
    private const string StatusPath = "/api/devices/status";
    private const string Temperature = "temperature";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("missing")]
    [InlineData("overlap")]
    [InlineData("write-only")]
    [InlineData("invalid")]
    public void UnreadableHeartbeatStopsPollingEvenWithOtherReadableBlocks(string problem)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        var pulse = Point("pulse", "uint16", "inputRegister", 2);
        Configure(fixture, [device with { Modbus = device.Modbus! with { Heartbeat = new("pulse", 500) } }],
            Point("speed", "uint16", "inputRegister", 0), pulse);
        fixture.Edit("tags.json", json =>
        {
            var tags = json["tags"]!.AsArray();
            var item = tags[^1]!;
            switch (problem)
            {
                case "missing": item.AsObject().Remove("address"); break;
                case "overlap": tags.Add(JsonSerializer.SerializeToNode(pulse with { Id = "other" }, HmiJson.Options)); break;
                case "write-only": item["access"] = "wo"; break;
                case "invalid": item["address"]!["modbus"]!["area"] = "coil"; break;
            }
        });
        var snapshot = fixture.Snapshot();
        Assert.Contains(ModbusReadPlan.Build(snapshot.Tags).Blocks, block => block.TagIds.Contains("speed"));
        var plan = new ModbusPollingPlan(snapshot, new(peer.Target));
        Assert.Empty(plan.Devices);
        var status = plan.Snapshot().Devices.Single(item => item.DeviceId == Bench);
        Assert.Equal("unconfigured", status.State);
        Assert.Contains(status.Issues, issue => issue is { Code: "HMI_MODBUS_HEARTBEAT_UNREADABLE", TagId: "pulse" });
    }

    [Theory]
    [InlineData("   ")]
    [InlineData("\t\u3000")]
    [InlineData("\u0085")]
    [InlineData("\uFEFF")]
    public async Task BlankHeartbeatTagIdRemainsUnconfiguredAndNeverPollsEvenOnDevStartup(string blankId)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        Configure(fixture, [device with { Modbus = device.Modbus! with { Heartbeat = new("pulse", 500) } }],
            Point("speed", "uint16", "inputRegister", 0), Point("pulse", "uint16", "inputRegister", 2));
        fixture.Edit("tags.json", json =>
        {
            json["devices"]!.AsArray()[^1]!["modbus"]!["heartbeat"]!["tagId"] = blankId;
            json["tags"]!.AsArray()[^1]!["id"] = blankId;
        });
        Assert.False(fixture.Load().Report.Valid);
        var plan = new ModbusPollingPlan(fixture.Snapshot(), new(peer.Target));
        Assert.Empty(plan.Devices);
        var planStatus = plan.Snapshot().Devices.Single(item => item.DeviceId == Bench);
        Assert.Equal("unconfigured", planStatus.State);
        Assert.Contains(planStatus.Issues, issue => issue.Code == "HMI_MODBUS_HEARTBEAT_UNREADABLE");

        await using var app = await StartIsolated(fixture, peer.Target);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var status = (await GetDevices(client, Ct)).Devices.Single(item => item.DeviceId == Bench);
        Assert.Equal("unconfigured", status.State);
        Assert.Contains(status.Issues, issue => issue.Code == "HMI_MODBUS_HEARTBEAT_UNREADABLE");
        var values = (await GetJson(client, "/api/tags", Ct)).GetProperty("values");
        AssertBad(values, "speed");
        AssertBad(values, blankId);
        Assert.False(peer.HasPendingConnection);
    }

    [Theory]
    [InlineData("timeout")]
    [InlineData("address")]
    [InlineData("type")]
    [InlineData("unit")]
    public void ChangingHeartbeatSettingsOrAddressBreaksContinuityForTheWholeDevice(string change)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        Configure(fixture, [device with { Modbus = device.Modbus! with { Heartbeat = new("pulse", 500) } }],
            Point("speed", "uint16", "inputRegister", 0), Point("pulse", "uint16", "inputRegister", 2));
        ModbusPollingPlan Plan(ModbusPollingPlan? previous = null) => new(fixture.Snapshot(), new(peer.Target), previous);
        var original = Plan();
        using (var document = JsonDocument.Parse("42"))
            original.Apply(Assert.Single(original.Devices), new ModbusPollEvent.Stale(500, "pulse", 500, new(true, document.RootElement)));
        var unchanged = Plan(original);
        Assert.Equal(2, unchanged.ContinuingTags(original).Count());
        Assert.Equal(42, Assert.Single(unchanged.Devices).InitialHeartbeat!.BaselineValue.GetInt32());
        Assert.Equal("stale", unchanged.Snapshot().Devices.Single(item => item.DeviceId == Bench).State);

        fixture.Edit("tags.json", json =>
        {
            var modbus = DeviceJson(json)["modbus"]!;
            var pulse = json["tags"]!.AsArray()[^1]!;
            switch (change)
            {
                case "timeout": modbus["heartbeat"]!["timeoutMs"] = 1000; break;
                case "address": pulse["address"]!["modbus"]!["offset"] = 3; break;
                case "type": pulse["dataType"] = "int16"; break;
                case "unit": modbus["unitId"] = 8; break;
            }
        });
        var changed = Plan(original);
        Assert.Empty(changed.ContinuingTags(original));
        Assert.Null(Assert.Single(changed.Devices).InitialHeartbeat);
        Assert.Equal("connecting", changed.Snapshot().Devices.Single(item => item.DeviceId == Bench).State);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ReloadDuringRecoveryKeepsTheVerifiedHeartbeatEvenBeforeCompleted(bool completed)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer);
        Configure(fixture, [device with { Modbus = device.Modbus! with { Heartbeat = new("pulse", 500) } }],
            Point(Temperature, "float64", "inputRegister", 0, raw: "uint16"), Point("pulse", "uint16", "inputRegister", 2));
        var plan = new ModbusPollingPlan(fixture.Snapshot(), new(peer.Target));
        var source = Assert.Single(plan.Devices);
        plan.Apply(source, new ModbusPollEvent.Stale(500, "pulse", 500, new(true, ToJson(1))));
        var recovered = new ModbusHeartbeatState(false, ToJson(2)) { LastChangedTimestamp = 123 };
        plan.Apply(source, new ModbusPollEvent.Block(800, source.Blocks[0],
            [new(Temperature, ToJson(78), "good", 800)], [], true, recovered));
        if (completed)
        {
            plan.Apply(source, new ModbusPollEvent.Block(800, source.Blocks[1],
                [new("pulse", ToJson(2), "good", 800)], [], true));
            plan.Apply(source, new ModbusPollEvent.Completed(800, true, recovered));
        }

        var next = new ModbusPollingPlan(fixture.Snapshot(), new(peer.Target), plan);
        Assert.Equal(recovered, Assert.Single(next.Devices).InitialHeartbeat);
        Assert.Equal("connecting", next.Snapshot().Devices.Single(item => item.DeviceId == Bench).State);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("exception")]
    [InlineData("reconnect")]
    [InlineData("reload")]
    [InlineData("rename")]
    public async Task FrozenHeartbeatInvalidatesAllValuesBeforeAlarmOrHistoryCanSeeTheEarlierBlock(string? interruption)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var device = Device(peer, interval: 600);
        Configure(fixture, [device with { Modbus = device.Modbus! with { Heartbeat = new("pulse", 500) } }],
            Point(Temperature, "float64", "inputRegister", 0, raw: "uint16") with
            { Alarm = new(true, H: 80), History = new(true, "cov") },
            Point("pulse", "uint16", "inputRegister", 2));
        await using var app = await StartIsolated(fixture, peer.Target);
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var socket = await peer.AcceptAsync(ct);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        await Reply(socket, [0, 90], ct);
        await Reply(socket, [0, 1], ct);
        await WaitState(client, Bench, "connected", ct);
        await Reply(socket, [0, 90], ct);
        await Reply(socket, [0, 2], ct);
        await WaitValue(client, "pulse", 2, ct);
        Assert.Equal("active_unack", await AlarmState("active"));
        await Reply(socket, [0, 78], ct); // Would clear the alarm if published before checking the pulse.
        var last = await ReceiveAsync(socket.GetStream(), ct);
        Assert.Equal(2, last.Offset);
        var before = await Values();
        Assert.Equal(90, Good(before, Temperature).GetDouble());
        var segment = before.GetProperty(Temperature).GetProperty("continuityId").GetInt64();
        var online = await WaitState(client, Bench, "connected", ct);
        await socket.GetStream().WriteAsync(last.Reply(0, 2), ct);

        var stale = await WaitState(client, Bench, "stale", ct);
        Assert.Equal(1, stale.FailureCount);
        Assert.Equal(online.LastSuccessMs, stale.LastSuccessMs);
        Assert.Contains("PLC", stale.Message);
        Assert.Equal(new ModbusStatusIssue("HMI_MODBUS_PLC_STALE", stale.Message, "pulse"), Assert.Single(stale.Issues));
        var failed = await Values();
        AssertBad(failed, Temperature);
        AssertBad(failed, "pulse");
        Assert.False(failed.GetProperty(Temperature).TryGetProperty("continuityId", out _));
        Assert.Equal("active_unack", await AlarmState("active"));

        if (interruption == "reconnect")
        {
            socket.Client.Shutdown(SocketShutdown.Send);
            await WaitState(client, Bench, "disconnected", ct);
        }
        else if (interruption is "reload" or "rename")
        {
            var candidate = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
            candidate["tags"]!.AsArray().Single(tag => tag!["id"]!.GetValue<string>() == Status)!["name"] = "Renamed switch";
            // A real polling change must carry the latched heartbeat into a replacement connection.
            // Renaming a simulator point alone must keep the existing connection and heartbeat.
            if (interruption == "reload") DeviceJson(candidate)["pollIntervalMs"] = 650;
            using var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(candidate) };
            put.Headers.TryAddWithoutValidation("If-Match", $"\"{(await GetDevices(client, ct)).TagsEtag}\"");
            using var saved = await client.SendAsync(put, ct);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        }

        using var replacement = interruption is "reconnect" or "reload" ? await peer.AcceptAsync(ct) : null;
        var current = replacement ?? socket;
        if (interruption is "reload" or "rename") await AssertStillStale();
        if (interruption == "exception")
        {
            await Reply(current, [0, 78], ct);
            var pulse = await ReceiveAsync(current.GetStream(), ct);
            Assert.Equal(2, pulse.Offset);
            await current.GetStream().WriteAsync(pulse.Exception(0x04), ct);
        }
        if (interruption is not null)
        {
            // The next request proves the previous cycle has been applied, even if its status did not change.
            await Reply(current, [0, 78], ct);
            if (interruption == "exception") await AssertStillStale();
            await Reply(current, [0, 2], ct);
        }
        await Reply(current, [0, 78], ct);
        if (interruption is not null) await AssertStillStale();
        await Reply(current, [0, 3], ct);
        var restored = await WaitState(client, Bench, "connected", ct);
        if (interruption == "rename") Assert.False(peer.HasPendingConnection);
        Assert.Empty(restored.Issues);
        Assert.Equal(0, restored.FailureCount);
        var after = await Values();
        Assert.Equal(78, Good(after, Temperature).GetDouble());
        Assert.Equal(3, Good(after, "pulse").GetInt32());
        Assert.NotEqual(segment, after.GetProperty(Temperature).GetProperty("continuityId").GetInt64());
        Assert.Equal("returned_unack", await AlarmState("history"));
        var points = (await GetJson(client, "/api/history?tagId=temperature&maxPoints=10", ct))
            .GetProperty("points").Deserialize<HistoryPoint[]>(HmiJson.Options)!;
        var history = points.SkipWhile(point => point.Quality != "good").ToArray();
        Assert.Equal(new[] { "good", "bad", "good" }, history.Select(point => point.Quality));
        Assert.Equal(90, history[0].Value.GetDouble());
        Assert.Equal(JsonValueKind.Null, history[1].Value.ValueKind);
        Assert.Equal(78, history[2].Value.GetDouble());

        async Task AssertStillStale()
        {
            var status = (await GetDevices(client, ct)).Devices.Single(item => item.DeviceId == Bench);
            Assert.Equal("stale", status.State);
            Assert.Equal(new ModbusStatusIssue("HMI_MODBUS_PLC_STALE", status.Message, "pulse"), Assert.Single(status.Issues));
            var values = await Values();
            AssertBad(values, Temperature);
            AssertBad(values, "pulse");
            Assert.Equal("active_unack", await AlarmState("active"));
        }

        async Task<JsonElement> Values() => (await GetJson(client, "/api/tags", ct)).GetProperty("values");
        async Task<string?> AlarmState(string scope) => Assert.Single((await GetJson(client, $"/api/alarms?scope={scope}", ct))
            .GetProperty("alarms").EnumerateArray(), item => item.GetProperty("tagId").GetString() == Temperature)
            .GetProperty("state").GetString();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SnapshotsRetainMissedBreakForBothSubscribers(bool swapAddresses)
    {
        const string temp = "BCDEMO.Temp", scaled = "BCDEMO.Scaled", speed = "BCDEMO.Speed";
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var input = Point(temp, swapAddresses ? "float32" : "int16", "inputRegister", 32768, raw: "float32");
        var other = Point(scaled, "float32", "holdingRegister", 32768, raw: "uint16", scale: 0.1);
        Configure(fixture, [Device(peer, interval: 50)], input, other, Point(speed, "uint16", "inputRegister", 32770));

        // Drive the session directly. No background poller or socket timer can sample the intermediate bad value.
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"), $"--HMI_MODBUS_TCP_TARGETS={peer.Target}"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.ModbusChanges.TryRead(out var plan));
        Assert.True(await Read(plan, 0x41C8)); // 25
        var first = (await session.SubscribeAsync(_ => { }, Ct)).Session.Values!;
        Assert.True(await Read(plan, 0x41D0)); // 26
        var second = (await session.SubscribeAsync(_ => { }, Ct)).Session.Values!;
        if (swapAddresses)
        {
            var catalog = fixture.Snapshot().Tags.Data;
            fixture.Save("tags.json", catalog with { Tags = catalog.Tags.Select(tag => tag.Id switch
            {
                temp => tag with { Address = other.Address },
                scaled => tag with { Address = input.Address },
                _ => tag
            }).ToArray() });
            await session.ReloadAsync();
            var obsolete = plan;
            Assert.True(session.ModbusChanges.TryRead(out plan));
            Assert.False(await Read(obsolete, 0x41C8));
        }
        else
        {
            // 27.5 cannot be represented by int16. The adjacent speed must remain usable.
            Assert.True(await Read(plan, 0x41DC, valid: false));
        }
        Assert.True(await Read(plan, 0x41D0));
        var recovered = (await session.CaptureAsync(includeValues: true)).Values!;
        Assert.Equal(swapAddresses ? 62.4 : 26, recovered[temp].Value.GetDouble(), 4);
        Assert.Equal(second[temp].TsMs, recovered[temp].TsMs);
        Assert.Equal(Segment(first[temp]), Segment(second[temp]));
        Assert.NotEqual(Segment(first[temp]), Segment(recovered[temp]));
        Assert.Equal(1500, recovered[speed].Value.GetInt32());
        Assert.Equal(Segment(first[speed]), Segment(recovered[speed]));

        Assert.True(await Read(plan, 0x41D8));
        var later = (await session.CaptureAsync(includeValues: true)).Values!;
        Assert.NotEqual(Segment(second[temp]), Segment(later[temp]));
        Assert.Equal(Segment(recovered[temp]), Segment(later[temp]));

        static long Segment(TagRuntimeValue value) =>
            JsonSerializer.SerializeToElement(value, HmiJson.Options).GetProperty("continuityId").GetInt64();

        async Task<bool> Read(ModbusPollingPlan source, ushort highWord, bool valid = true)
        {
            var device = Assert.Single(source.Devices);
            var block = device.Blocks.Single(b => b.TagIds.Contains(temp));
            var decoded = ModbusValueDecoder.Decode(block, block.FunctionCode == 3 ? [0x02, 0x70] :
                [(byte)(highWord >> 8), (byte)highWord, 0, 0, 0x05, 0xDC]);
            var readings = decoded.Select(d => new TagRuntimeValue(d.TagId, d.Value, d.Issue is null ? "good" : "bad", 100)).ToArray();
            Assert.Equal(valid ? "good" : "bad", readings.Single(r => r.Id == temp).Quality);
            return await session.ApplyModbusAsync(device,
                new ModbusPollEvent.Block(100, block, readings, [], readings.Any(r => r.Quality == "good")), Ct);
        }
    }

    [Fact]
    public async Task ReloadInvalidatesUneditedAddressWhenAnotherPointOverlapsIt()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var speed = Point("bench.speed", "uint16", "inputRegister", 32770);
        Configure(fixture, [Device(peer)], speed);
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"),
            "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai.json"), $"--HMI_MODBUS_TCP_TARGETS={peer.Target}"]);
        var session = app.Services.GetRequiredService<ProjectSession>();
        Assert.True(session.ModbusChanges.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        var reading = new TagRuntimeValue(speed.Id, ToJson(1500), "good", 100);
        Assert.True(await session.ApplyModbusAsync(device,
            new ModbusPollEvent.Block(100, Assert.Single(device.Blocks), [reading], [], true), Ct));
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with { Tags = [.. catalog.Tags, speed with { Id = "overlap" }] });
        await session.ReloadAsync();
        var current = (await session.CaptureAsync(includeValues: true)).Values![speed.Id];
        Assert.Equal("bad", current.Quality);
        Assert.Equal(JsonValueKind.Null, current.Value.ValueKind);
        Assert.Null(current.ContinuityId);
    }

    [Fact]
    public async Task ReadsFourFunctionsWithoutBrowserAndPreservesLiveCommandRejectionAndPushes()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var bench = Device(peer, interval: 400);
        Configure(fixture, [bench],
            Point(Status, "bool", "discreteInput", 32768),
            Point(Temperature, "float64", "inputRegister", 32768, raw: "float32"),
            Point("bench.speed", "uint16", "inputRegister", 32770),
            Point("bench.count", "uint32", "inputRegister", 32771),
            Point("bench.ready", "bool", "coil", 32768, access: "rw", write: "fc05"),
            Point("bench.scaled", "float32", "holdingRegister", 32768, access: "rw", raw: "uint16", scale: 0.1, write: "fc06"),
            Point(Close, "bool", "coil", 32769, access: "wo", write: "fc05"));
        await using var app = await StartIsolated(fixture, peer.Target);
        using var deadline = TestDeadline();
        using var socket = await peer.AcceptAsync(deadline.Token);
        var stream = socket.GetStream();
        await ReplyCycle(true, fragmented: true);

        // No web client or subscription existed when the listener received and answered all four reads.
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var connected = await WaitState(client, Bench, "connected", deadline.Token);
        Assert.NotNull(connected.LastSuccessMs);
        Assert.NotNull(connected.LastAttemptMs);
        Assert.Equal(0, connected.FailureCount);
        Assert.Empty(connected.Issues);
        using (var tagsResponse = await client.GetAsync("/api/tags", deadline.Token))
        {
            var statuses = await GetDevices(client, deadline.Token);
            Assert.Equal("live", statuses.Mode);
            Assert.Equal(tagsResponse.Headers.ETag!.Tag.Trim('"'), statuses.TagsEtag);
            var values = (await ReadJson(tagsResponse)).GetProperty("values");
            Assert.True(Good(values, Status).GetBoolean());
            Assert.True(Good(values, "bench.ready").GetBoolean());
            Assert.Equal(25, Good(values, Temperature).GetDouble());
            Assert.Equal(1500, Good(values, "bench.speed").GetInt32());
            Assert.Equal(123456u, Good(values, "bench.count").GetUInt32());
            Assert.Equal(62.4, Good(values, "bench.scaled").GetDouble(), 4);
            AssertBad(values, Close);
            // Enabled simulator devices provide simulated values in live multi-protocol mode.
            var interlock = values.GetProperty(Interlock);
            Assert.Equal("simulated", interlock.GetProperty("quality").GetString());
            Assert.False(interlock.GetProperty("value").GetBoolean());
        }

        using (var reply = await client.PostAsJsonAsync("/api/commands/write",
            new { tagId = "bench.scaled", value = 71, confirmed = true }, deadline.Token))
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, reply.StatusCode);
            Assert.Equal("DRIVER_UNAVAILABLE", (await ReadJson(reply)).GetProperty("code").GetString());
        }
        var audit = Assert.Single((await GetJson(client, "/api/audit?action=command.write", deadline.Token)).GetProperty("items").EnumerateArray());
        Assert.Equal("driver_error", audit.GetProperty("result").GetString());
        Assert.Equal("engineer", audit.GetProperty("actor").GetString());

        using var webSocket = new ClientWebSocket();
        var ws = new UriBuilder(client.BaseAddress!) { Scheme = "ws", Path = "/ws" }.Uri;
        await webSocket.ConnectAsync(ws, deadline.Token);
        var snapshot = await NextFrame("tag_snapshot");
        Assert.True(Good(snapshot.GetProperty("values"), Status).GetBoolean());
        await webSocket.SendAsync(new ArraySegment<byte>("""{"type":"subscribe_screen","screenId":"main"}"""u8.ToArray()),
            WebSocketMessageType.Text, true, deadline.Token);
        Assert.Equal("energized", (await NextFrame("topology_state")).GetProperty("ports").GetProperty("qf:bottom").GetString());
        await ReplyCycle(false, fragmented: false);
        JsonElement delta;
        do { delta = await NextFrame("tag_delta"); }
        while (!delta.GetProperty("changes").EnumerateArray().Any(point =>
            point.GetProperty("id").GetString() == Status && point.GetProperty("value").ValueKind == JsonValueKind.False));
        Assert.Equal("deenergized", (await NextFrame("topology_state")).GetProperty("ports").GetProperty("qf:bottom").GetString());

        async Task<JsonElement> NextFrame(string type)
        {
            JsonElement frame;
            do { frame = await Frame(webSocket, deadline.Token); }
            while (frame.GetProperty("type").GetString() != type);
            return frame.GetProperty("payload");
        }

        async Task ReplyCycle(bool running, bool fragmented)
        {
            var expected = new Dictionary<byte, (ushort Count, byte[] Value)>
            {
                [1] = (1, [1]), [2] = (1, [(byte)(running ? 1 : 0)]),
                [3] = (1, [0x02, 0x70]), [4] = (5, Convert.FromHexString("41C8000005DC0001E240"))
            };
            var transactions = new HashSet<ushort>();
            for (var index = 0; index < 4; index++)
            {
                var request = await ReceiveAsync(stream, deadline.Token);
                Assert.Equal((byte)7, request.Unit);
                Assert.Equal(32768, request.Offset);
                Assert.True(transactions.Add(request.Transaction));
                Assert.True(expected.Remove(request.Function, out var data));
                Assert.Equal(data.Count, request.Quantity);
                var bytes = request.Reply(data.Value);
                if (!fragmented) await stream.WriteAsync(bytes, deadline.Token);
                else
                {
                    await stream.WriteAsync(bytes.AsMemory(0, 3), deadline.Token);
                    await Task.Delay(10, deadline.Token);
                    Assert.False(stream.DataAvailable); // No second request before this response is complete.
                    await stream.WriteAsync(bytes.AsMemory(3, 5), deadline.Token);
                    await Task.Delay(10, deadline.Token);
                    await stream.WriteAsync(bytes.AsMemory(8), deadline.Token);
                }
            }
        }
    }

    [Fact]
    public async Task OnlyDevelopmentEngineersAndAdminsSeeStatusAndOnlyAuthorizedSavedTargetsCanPoll()
    {
        using var fixture = new SampleProject();
        using var allowed = new ModbusLoopbackPeer();
        using var blocked = new ModbusLoopbackPeer();
        Configure(fixture,
            [Device(allowed, "disabled") with { Enabled = false }, Device(allowed, "invalid"), Device(allowed, "write-only"),
                Device(blocked, "blocked"), Device(allowed, "dns") with { Modbus = new(7, "localhost", allowed.Endpoint.Port) }],
            Point("disabled.point", "bool", "coil", 0, device: "disabled"),
            Point("blocked.point", "bool", "coil", 0, device: "blocked"),
            Point("dns.point", "bool", "coil", 0, device: "dns"),
            Point("wo.point", "bool", "coil", 0, device: "write-only", access: "wo", write: "fc05"),
            new TagDefinition("missing.address", "Missing address", "bool", "ro", "invalid"));
        await using var app = await StartIsolated(fixture, allowed.Target);
        using var client = Client(app);
        using var deadline = TestDeadline();
        await CheckAccess(HttpStatusCode.Unauthorized);
        await Login(client, "viewer", "view123");
        await CheckAccess(HttpStatusCode.Forbidden);
        await Login(client, "operator", "op123");
        await CheckAccess(HttpStatusCode.Forbidden);
        foreach (var (user, password) in new[] { ("engineer", "eng123"), ("admin", "admin123") })
        {
            await Login(client, user, password);
            var result = await GetDevices(client, deadline.Token);
            Assert.Equal("live", result.Mode);
            Assert.Equal("disabled", result.Devices.Single(device => device.DeviceId == "disabled").State);
            Assert.Equal("blocked", result.Devices.Single(device => device.DeviceId == "blocked").State);
            Assert.Equal("simulated", result.Devices.Single(device => device.DeviceId == "sim").State);
            Assert.Equal("unconfigured", result.Devices.Single(device => device.DeviceId == "write-only").State);
            Assert.Equal("unconfigured", result.Devices.Single(device => device.DeviceId == "dns").State);
            var invalid = result.Devices.Single(device => device.DeviceId == "invalid");
            Assert.Equal("unconfigured", invalid.State);
            Assert.Equal("missing.address", Assert.Single(invalid.Issues).TagId);
            Assert.All(result.Devices, device => { Assert.Null(device.LastSuccessMs); Assert.Null(device.LastAttemptMs); });
        }
        using var request = await client.GetAsync(StatusPath + "?host=127.0.0.1&port=" + blocked.Endpoint.Port, deadline.Token);
        Assert.Equal(HttpStatusCode.OK, request.StatusCode);
        var values = (await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values");
        AssertBad(values, "blocked.point");
        AssertBad(values, "disabled.point");
        Assert.False(allowed.HasPendingConnection);
        Assert.False(blocked.HasPendingConnection);

        async Task CheckAccess(HttpStatusCode expected)
        {
            using var response = await client.GetAsync(StatusPath, deadline.Token);
            Assert.Equal(expected, response.StatusCode);
        }
    }

    [Fact]
    public async Task ProjectSettingsCannotAuthorizeConnectionsAndStatusIsDisabledInProduction()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        Configure(fixture, [Device(peer)], Point("bench.read", "bool", "coil", 0));
        fixture.Save("appsettings.json", new { HMI_MODBUS_TCP_TARGETS = peer.Target });
        await using (var app = await Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai-dev.json")))
        using (var client = Client(app))
        {
            await Login(client, "engineer", "eng123");
            Assert.Equal("blocked", (await GetDevices(client, Ct)).Devices.Single(device => device.DeviceId == Bench).State);
            Assert.False(peer.HasPendingConnection);
        }
        await using var production = await Start(fixture, "production", "--HMI_ADMIN_PASSWORD", ProductionPassword,
            "--HMI_DB_PATH", fixture.PathFor("production.db"), "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai-production.json"),
            "--HMI_MODBUS_TCP_TARGETS=");
        using var productionClient = Client(production);
        await Login(productionClient, "admin", ProductionPassword);
        using var response = await productionClient.GetAsync(StatusPath, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.False(peer.HasPendingConnection);
    }

    [Fact]
    public async Task DeviceExceptionsAndInvalidDecodedPointsAreLimitedToTheirAffectedValues()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        Configure(fixture, [Device(peer)], Point("bench.good", "int16", "holdingRegister", 0),
            Point("bench.decode", "float32", "holdingRegister", 1), Point("bench.illegal", "uint16", "inputRegister", 5));
        await using var app = await StartIsolated(fixture, peer.Target);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        using var deadline = TestDeadline();
        using var socket = await peer.AcceptAsync(deadline.Token);
        var stream = socket.GetStream();
        var first = await ReceiveAsync(stream, deadline.Token);
        var initial = await GetDevices(client, deadline.Token);
        var device = initial.Devices.Single(item => item.DeviceId == Bench);
        Assert.Equal("connecting", device.State);
        Assert.Null(device.LastSuccessMs);
        AssertBad((await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values"), "bench.good");
        Assert.Equal((byte)3, first.Function);
        Assert.Equal(3, first.Quantity);
        await stream.WriteAsync(first.Reply(0xFF, 0xF4, 0x7F, 0xC0, 0, 0), deadline.Token); // -12 and NaN.
        var second = await ReceiveAsync(stream, deadline.Token);
        Assert.Equal((byte)4, second.Function);
        await stream.WriteAsync(second.Exception(2), deadline.Token);
        do { device = await WaitState(client, Bench, "partial", deadline.Token); }
        while (device.Issues.Count < 2);
        Assert.NotNull(device.LastSuccessMs);
        Assert.Contains(device.Issues, issue => issue is { TagId: "bench.decode", Code: "HMI_MODBUS_READ_VALUE" });
        Assert.Contains(device.Issues, issue => issue is { TagId: "bench.illegal", Code: "HMI_MODBUS_EXCEPTION" });
        var values = (await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values");
        Assert.Equal(-12, Good(values, "bench.good").GetInt32());
        AssertBad(values, "bench.decode");
        AssertBad(values, "bench.illegal");

        first = await ReceiveAsync(stream, deadline.Token);
        await stream.WriteAsync(first.Reply(0, 0, 0x42, 0x79, 0x99, 0x9A), deadline.Token);
        second = await ReceiveAsync(stream, deadline.Token);
        await stream.WriteAsync(second.Reply(0, 0), deadline.Token);
        Assert.Empty((await WaitState(client, Bench, "connected", deadline.Token)).Issues);
        values = (await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values");
        Assert.Equal(62.4, Good(values, "bench.decode").GetDouble(), 4);
        Assert.Equal(0, Good(values, "bench.illegal").GetInt32());
    }

    [Fact]
    public async Task TimeoutAndClosureInvalidateOnlyTheirDeviceAndRecoveryKeepsAlarmAndHistoryCorrect()
    {
        using var fixture = new SampleProject();
        using var primary = new ModbusLoopbackPeer();
        using var secondary = new ModbusLoopbackPeer();
        Configure(fixture, [Device(primary), Device(secondary, Reference)],
            Point(Temperature, "float64", "inputRegister", 0, raw: "float32") with
            { Alarm = new(true, H: 80), History = new(true, "interval", 60) },
            Point("ref.speed", "uint16", "inputRegister", 0, device: Reference));
        await using var app = await StartIsolated(fixture, $"{primary.Target},{secondary.Target}");
        using var deadline = TestDeadline();
        using var first = await primary.AcceptAsync(deadline.Token);
        using var other = await secondary.AcceptAsync(deadline.Token);
        await Reply(first, [0x42, 0xB4, 0, 0], deadline.Token); // 90
        await Reply(other, [0x05, 0xDC], deadline.Token);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var before = await WaitState(client, Bench, "connected", deadline.Token);
        await ReceiveAsync(first.GetStream(), deadline.Token); // Withhold the next response.
        await Reply(other, [0x05, 0xDD], deadline.Token);
        await WaitValue(client, "ref.speed", 1501, deadline.Token);
        var offline = await WaitState(client, Bench, "disconnected", deadline.Token);
        Assert.Equal("HMI_MODBUS_TIMEOUT", Assert.Single(offline.Issues).Code);
        Assert.Equal(before.LastSuccessMs, offline.LastSuccessMs);
        Assert.Equal(1, offline.FailureCount);
        AssertBad((await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values"), Temperature);
        Assert.Equal("active_unack", (await Alarm("active")).GetProperty("state").GetString());

        using var restored = await primary.AcceptAsync(deadline.Token);
        var stream = restored.GetStream();
        var request = await ReceiveAsync(stream, deadline.Token);
        Assert.Equal("retrying", (await GetDevices(client, deadline.Token)).Devices.Single(item => item.DeviceId == Bench).State);
        await stream.WriteAsync(request.Reply(0x41, 0xC8, 0, 0), deadline.Token); // 25
        var online = await WaitState(client, Bench, "connected", deadline.Token);
        Assert.True(online.LastSuccessMs > offline.LastSuccessMs);
        Assert.Equal(0, online.FailureCount);
        Assert.Equal("returned_unack", (await Alarm("history")).GetProperty("state").GetString());

        var points = (await GetJson(client, "/api/history?tagId=temperature&maxPoints=10", deadline.Token))
            .GetProperty("points").Deserialize<HistoryPoint[]>(HmiJson.Options)!;
        var firstGood = Array.FindIndex(points, point => point.Quality == "good");
        Assert.True(firstGood >= 0);
        var history = points[firstGood..];
        Assert.Equal(new[] { "good", "bad", "good" }, history.Select(point => point.Quality));
        Assert.Equal(90, history[0].Value.GetDouble());
        Assert.Equal(JsonValueKind.Null, history[1].Value.ValueKind);
        Assert.Equal(25, history[2].Value.GetDouble());
        Assert.InRange(history[2].TsMs - history[1].TsMs, 1, 59_999);

        restored.Client.Shutdown(SocketShutdown.Send);
        Assert.Equal("HMI_MODBUS_DISCONNECTED", Assert.Single((await WaitState(client, Bench, "disconnected", deadline.Token)).Issues).Code);

        async Task<JsonElement> Alarm(string scope) => Assert.Single((await GetJson(client, $"/api/alarms?scope={scope}", deadline.Token))
            .GetProperty("alarms").EnumerateArray(), alarm => alarm.GetProperty("tagId").GetString() == Temperature);
    }

    [Fact]
    public async Task SaveReloadModeSwitchAndShutdownCancelOldConnectionsAndDiscardLateResults()
    {
        using var fixture = new SampleProject();
        using var original = new ModbusLoopbackPeer();
        using var replacement = new ModbusLoopbackPeer();
        Configure(fixture, [Device(original)], Point("bench.speed", "uint16", "inputRegister", 0) with { InitialValue = ToJson(42) });
        await using var app = await StartIsolated(fixture, $"{original.Target},{replacement.Target}");
        using var deadline = TestDeadline();
        using var first = await original.AcceptAsync(deadline.Token);
        await Reply(first, [0, 25], deadline.Token);
        var oldStream = first.GetStream();
        var inFlight = await ReceiveAsync(oldStream, deadline.Token);
        using var client = Client(app);
        await Login(client, "engineer", "eng123");
        var before = await GetDevices(client, deadline.Token);

        var candidate = JsonNode.Parse(fixture.Snapshot().Tags.Bytes)!.AsObject();
        DeviceJson(candidate)["modbus"]!["port"] = replacement.Endpoint.Port;
        using (var put = new HttpRequestMessage(HttpMethod.Put, "/api/tags") { Content = JsonContent.Create(candidate) })
        {
            put.Headers.TryAddWithoutValidation("If-Match", $"\"{before.TagsEtag}\"");
            using var saved = await client.SendAsync(put, deadline.Token);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
            var current = await GetDevices(client, deadline.Token);
            Assert.Equal(saved.Headers.ETag!.Tag.Trim('"'), current.TagsEtag);
            Assert.NotEqual(before.TagsEtag, current.TagsEtag);
        }
        try { await oldStream.WriteAsync(inFlight.Reply(0, 99), deadline.Token); }
        catch (IOException) { } // The old peer may already have observed the cancellation.
        await AssertClosed(oldStream, deadline.Token);
        using var second = await replacement.AcceptAsync(deadline.Token);
        var nextStream = second.GetStream();
        var next = await ReceiveAsync(nextStream, deadline.Token);
        AssertBad((await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values"), "bench.speed");
        Assert.Equal("connecting", (await GetDevices(client, deadline.Token)).Devices.Single(item => item.DeviceId == Bench).State);
        await nextStream.WriteAsync(next.Reply(0, 71), deadline.Token);
        await WaitValue(client, "bench.speed", 71, deadline.Token);

        await ReceiveAsync(nextStream, deadline.Token);
        fixture.Edit("project.json", json => json["dataSourceMode"] = "simulator");
        await WaitState(client, Bench, "simulated", deadline.Token);
        await AssertClosed(nextStream, deadline.Token);
        var sim = (await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values").GetProperty("bench.speed");
        Assert.Equal("simulated", sim.GetProperty("quality").GetString());
        Assert.Equal(42, sim.GetProperty("value").GetInt32());
        Assert.False(replacement.HasPendingConnection);

        fixture.Edit("project.json", json => json["dataSourceMode"] = "live");
        using var third = await replacement.AcceptAsync(deadline.Token);
        await ReceiveAsync(third.GetStream(), deadline.Token);
        fixture.Edit("tags.json", json => DeviceJson(json)["enabled"] = false);
        await WaitState(client, Bench, "disabled", deadline.Token);
        await AssertClosed(third.GetStream(), deadline.Token);
        AssertBad((await GetJson(client, "/api/tags", deadline.Token)).GetProperty("values"), "bench.speed");

        fixture.Edit("tags.json", json => DeviceJson(json)["enabled"] = true);
        using var last = await replacement.AcceptAsync(deadline.Token);
        await ReceiveAsync(last.GetStream(), deadline.Token);
        await app.StopAsync(deadline.Token);
        await AssertClosed(last.GetStream(), deadline.Token);
        Assert.False(original.HasPendingConnection);
        Assert.False(replacement.HasPendingConnection);
    }

    private static JsonNode DeviceJson(JsonObject catalog) =>
        catalog["devices"]!.AsArray().Single(device => device!["id"]!.GetValue<string>() == Bench)!;

    private static DeviceDefinition Device(ModbusLoopbackPeer peer, string id = Bench, int interval = 300) =>
        new(id, "modbus-tcp", true, interval, Modbus: new(7, "127.0.0.1", peer.Endpoint.Port));

    private static TagDefinition Point(string id, string type, string area, int offset, string access = "ro", string? raw = null,
        string device = Bench, double scale = 1, string? write = null) => new(id, id, type, access, device,
        Address: new(Modbus: new(area, offset, Scale: scale, WriteFunc: write) { RawType = raw }));

    private static void Configure(SampleProject fixture, IReadOnlyList<DeviceDefinition> devices, params TagDefinition[] points)
    {
        var original = fixture.Snapshot().Tags.Data;
        var newIds = points.Select(tag => tag.Id).ToHashSet();
        fixture.Save("tags.json", original with
        {
            Devices = [.. original.Devices, .. devices], Tags = [.. original.Tags.Where(tag => !newIds.Contains(tag.Id)), .. points]
        });
        fixture.Edit("project.json", project => project["dataSourceMode"] = "live");
        Assert.True(fixture.Load().Report.Valid);
    }

    private static Task<RunningApp> StartIsolated(SampleProject fixture, string targets) =>
        Start(fixture, "dev", "--HMI_AI_CONFIG_PATH", fixture.PathFor("ai-config.json"), $"--HMI_MODBUS_TCP_TARGETS={targets}");

    private static async Task<ModbusStatusSnapshot> GetDevices(HttpClient client, CancellationToken ct)
    {
        using var response = await client.GetAsync(StatusPath, ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        return (await response.Content.ReadFromJsonAsync<ModbusStatusSnapshot>(HmiJson.Options, ct))!;
    }

    private static async Task<JsonElement> GetJson(HttpClient client, string path, CancellationToken ct)
    {
        using var response = await client.GetAsync(path, ct);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private static async Task<ModbusDeviceStatus> WaitState(HttpClient client, string id, string target, CancellationToken ct)
    {
        while (true)
        {
            var device = (await GetDevices(client, ct)).Devices.Single(item => item.DeviceId == id);
            if (device.State == target) return device;
            await Task.Delay(15, ct);
        }
    }

    private static async Task WaitValue(HttpClient client, string id, double expected, CancellationToken ct)
    {
        while (true)
        {
            var tag = (await GetJson(client, "/api/tags", ct)).GetProperty("values").GetProperty(id);
            if (tag.GetProperty("quality").GetString() == "good" && tag.GetProperty("value").GetDouble() == expected) return;
            await Task.Delay(15, ct);
        }
    }

    private static JsonElement Good(JsonElement values, string id)
    {
        var tag = values.GetProperty(id);
        Assert.Equal("good", tag.GetProperty("quality").GetString());
        return tag.GetProperty("value");
    }

    private static void AssertBad(JsonElement values, string id)
    {
        var tag = values.GetProperty(id);
        Assert.Equal("bad", tag.GetProperty("quality").GetString());
        Assert.Equal(JsonValueKind.Null, tag.GetProperty("value").ValueKind);
    }

    private static async Task Reply(TcpClient socket, byte[] bytes, CancellationToken ct)
    {
        var stream = socket.GetStream();
        var request = await ReceiveAsync(stream, ct);
        await stream.WriteAsync(request.Reply(bytes), ct);
    }

    private static async Task AssertClosed(NetworkStream stream, CancellationToken ct)
    {
        try { Assert.Equal(0, await stream.ReadAsync(new byte[1], ct)); }
        catch (IOException error) when (error.InnerException is SocketException
            { SocketErrorCode: SocketError.ConnectionReset or SocketError.ConnectionAborted }) { }
    }
}
