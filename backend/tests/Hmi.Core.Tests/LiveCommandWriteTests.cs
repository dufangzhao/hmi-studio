using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Hmi.Runtime;
using Hmi.Runtime.Ads;
using Hmi.Runtime.Ads.Control;
using Hmi.Runtime.Modbus;
using Hmi.Server;
using Hmi.Storage;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using static Hmi.Core.Tests.ApiTests;
using static Hmi.Core.Tests.SampleProject;

namespace Hmi.Core.Tests;

public sealed class LiveCommandWriteTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private static readonly AuthPrincipal Operator = new(10, "operator", HmiRoles.Operator);
    private const string Setpoint = "set";
    private const string Trip = "trip";
    private const string AdsTarget = "1.2.3.4.5.6:31001";
    private const string Route = "/api/commands/write";
    private static WriteCommand Set(int value = 20) => new(Setpoint, ToJson(value), true, Actor: "forged");

    [Theory]
    [InlineData("BOOL", "true", "01")]
    [InlineData("BIT", "false", "00")]
    [InlineData("SINT", "-128", "80")]
    [InlineData("INT", "-32768", "0080")]
    [InlineData("USINT", "255", "FF")]
    [InlineData("BYTE", "32", "20")]
    [InlineData("UINT", "32768", "0080")]
    [InlineData("WORD", "65535", "FFFF")]
    [InlineData("DINT", "-2147483648", "00000080")]
    [InlineData("UDINT", "4294967295", "FFFFFFFF")]
    [InlineData("DWORD", "305419896", "78563412")]
    [InlineData("REAL", "1.5", "0000C03F")]
    [InlineData("LREAL", "-2.5", "00000000000004C0")]
    [InlineData("STRING(4)", "\"中A\"", "E4B8AD4100")]
    [InlineData("STRING(4)", "\"B\"", "4200000000")]
    public void AdsScalarEncodingIsExact(string raw, string json, string bytes)
    {
        var input = JsonSerializer.Deserialize<JsonElement>(json);
        var mapping = AdsTypeMapper.Map(raw);
        var encoded = AdsValueEncoder.Encode(mapping, input);
        Assert.Equal(bytes, Convert.ToHexString(encoded));
        Assert.True(JsonElement.DeepEquals(input, AdsValueEncoder.DecodeReadback(mapping, encoded, null)));
    }

    [Theory]
    [InlineData("SINT", "128")]
    [InlineData("SINT", "-129")]
    [InlineData("BYTE", "256")]
    [InlineData("UINT", "-1")]
    [InlineData("DWORD", "4294967296")]
    [InlineData("INT", "1.2")]
    [InlineData("REAL", "1e39")]
    [InlineData("LREAL", "1e400")]
    [InlineData("REAL", "1e-60")]
    [InlineData("LREAL", "1e-500")]
    [InlineData("REAL", "\"NaN\"")]
    [InlineData("BOOL", "1")]
    [InlineData("STRING(3)", "\"中A\"")]
    [InlineData("STRING(3)", "\"a\\u0000b\"")]
    [InlineData("LINT", "3")]
    public void AdsRejectsLossyValues(string raw, string json)
    {
        var error = Record.Exception(() => AdsValueEncoder.Encode(AdsTypeMapper.Map(raw), JsonSerializer.Deserialize<JsonElement>(json)));
        Assert.True(error is ArgumentException or OverflowException);
    }

    [Fact]
    public void WriteLimitsAndReferencesAreValidatedBeforeSaving()
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        foreach (var limits in new[] { new WriteLimits(10, 9), new WriteLimits(Step: 0) })
        {
            fixture.Save("tags.json", catalog with
            {
                Tags = [.. catalog.Tags, new("v", "V", "int16", "rw", "sim", WriteLimits: limits)]
            });
            Assert.False(fixture.Load().Report.Valid);
        }
        fixture.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags, new("v", "V", "int16", "rw", "sim", Interlocks: [Close, "temperature", "unknown"])]
        });
        Assert.Equal(3, fixture.Load().Report.Diagnostics.Count(item => item.Path.Contains("/interlocks/")));
        var grid = new WriteLimits(-0.3m, 1m, 0.2m);
        Assert.True(grid.Allows(ToJson(0.1)));
        Assert.False(grid.Allows(ToJson(0.11)));
    }

    [Fact]
    public async Task NoPhysicalTrafficForUnauthorizedInvalidOrBlockedRequestsAndEveryRejectionIsAudited()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var close = new WriteCommand(Close, ToJson(true), true, "main", "qf");
        var attempts = new List<WriteResult>();
        await Reject(Set(), "FORBIDDEN", new(11, "viewer", HmiRoles.Viewer));
        await Reject(Set() with { Confirmed = false }, "CONFIRMATION_REQUIRED");
        await Reject(close with { NodeId = "missing" }, "STALE_NODE_BINDING");
        await Reject(close with { InterlockTag = Trip }, "STALE_NODE_BINDING");
        await Reject(new(Status, ToJson(true), true), "READ_ONLY");
        await Reject(Set() with { Value = ToJson("20") }, "INVALID_VALUE");
        await Reject(Set(21), "WRITE_LIMIT_EXCEEDED");
        await Reject(Set(110), "WRITE_LIMIT_EXCEEDED");
        await Reject(Set(-10), "WRITE_LIMIT_EXCEEDED");
        foreach (var (id, value, quality) in new[]
                 {
                     (Interlock, true, "good"), (Trip, true, "good"),
                     (Trip, false, "uncertain"), (Trip, false, "bad")
                 })
        {
            await AdsReading(session, device, Value(id, value, quality));
            var result = await Reject(close, "BLOCKED_INTERLOCK");
            Assert.Equal(id, result.InterlockTag);
            Assert.Equal(quality, result.InterlockQuality);
            await AdsReading(session, device, Value(id, false, "good"));
        }
        await AdsReading(session, device, new TagRuntimeValue(Setpoint, HmiJson.Null, "bad", 2));
        await Reject(Set(), "DRIVER_ERROR");
        await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(3, "lost", "lost", []), Ct);
        await Reject(close, "DRIVER_ERROR");
        Assert.Empty(fake.Events);
        var entries = await Audit(app);
        Assert.Equal(attempts.Count, entries.Count);
        foreach (var result in attempts)
            Assert.Equal(result.Code, Assert.Single(entries, entry => entry.RequestId == result.RequestId).Code);

        async Task<WriteResult> Reject(WriteCommand command, string code, AuthPrincipal? actor = null)
        {
            var result = await session.WriteAsync(await Confirm(session, command), "loopback", null, actor ?? Operator, Ct);
            Assert.False(result.Ok);
            Assert.Equal(code, result.Code);
            attempts.Add(result);
            return result;
        }
    }

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task DisabledOrUnlistedAdsTargetsNeverOpenAClient(bool enabled, bool allowed)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, enabled, allowed);
        var result = await Write(Session(app), Set());
        Assert.Equal("DRIVER_UNAVAILABLE", result.Code);
        Assert.Empty(fake.Events);
        Assert.Equal(result.RequestId, Assert.Single(await Audit(app)).RequestId);
    }

    [Theory]
    [InlineData(AdsStateKind.Stop)]
    [InlineData(AdsStateKind.Config)]
    [InlineData(AdsStateKind.Error)]
    public async Task AdsRequiresRunningPlcBeforeCreatingHandle(AdsStateKind state)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds { State = state };
        await using var app = AdsApp(fixture, fake);
        await SeedAds(Session(app));
        var result = await Write(Session(app), Set());
        Assert.Equal("DRIVER_ERROR", result.Code);
        Assert.Equal(["connect", "state", "dispose"], fake.Events);
        Assert.Equal(result.RequestId, Assert.Single(await Audit(app)).RequestId);
    }

    [Theory]
    [InlineData(20, true)]
    [InlineData(30, false)]
    public async Task AdsUsesOneHandleAndPublishesTheActualReadbackEvenOnMismatch(int actual, bool ok)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds { Response = [(byte)actual, 0] };
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var result = await Write(session, Set());
        Assert.Equal(ok, result.Ok);
        Assert.Equal(ok ? null : "READBACK_MISMATCH", result.Code);
        Assert.Equal(10, result.OldValue!.Value.GetInt32());
        Assert.Equal(actual, result.NewValue!.Value.GetInt32());
        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("good", point.Quality);
        Assert.Equal(actual, point.Value.GetInt32());
        Assert.Equal(["connect", "state", "handle:GVL.set", "check:INT:2", "state", "send:17:1400", "read:17:2", "release:17", "dispose"], fake.Events);
        var rows = await Audit(app);
        Assert.Equal(2, rows.Count);
        Assert.All(rows, row =>
        {
            Assert.Equal(result.RequestId, row.RequestId);
            Assert.Equal("operator", row.Actor);
        });
        var intent = Assert.Single(rows, item => item.Action == "command.dispatch");
        Assert.Equal("dispatching", intent.Result);
        Assert.Equal(20, intent.NewValue.GetInt32());
        var terminal = Assert.Single(rows, item => item.Action == "command.write");
        Assert.Equal(result.Result, terminal.Result);
        Assert.Equal(result.Code, terminal.Code);
        Assert.Equal(actual, terminal.NewValue.GetInt32());
    }

    [Theory]
    [InlineData("timeout")]
    [InlineData("disconnect")]
    [InlineData("invalid-length")]
    [InlineData("read-timeout")]
    public async Task AdsAfterDispatchIsNeverRetriedOrAssumedSuccessful(string failure)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        if (failure == "timeout") fake.OnSend = token => Task.Delay(Timeout.Infinite, token);
        if (failure == "disconnect") fake.OnSend = _ => throw new IOException();
        if (failure == "invalid-length") fake.Response = [1];
        if (failure == "read-timeout") fake.OnRead = _ => throw new TimeoutException();
        await using var app = AdsApp(fixture, fake, timeoutMs: 350);
        var session = Session(app);
        await SeedAds(session);
        var result = await Write(session, Set());
        Assert.False(result.Ok);
        Assert.Equal("state_unknown", result.Result);
        Assert.Equal("WRITE_STATE_UNKNOWN", result.Code);
        Assert.Contains("禁止自动重试", result.Message);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
        Assert.Equal(["release:17", "dispose"], fake.Events.TakeLast(2));
        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("bad", point.Quality);
        Assert.Equal(JsonValueKind.Null, point.Value.ValueKind);
        var row = Assert.Single(await Audit(app), entry => entry.Result == "state_unknown");
        Assert.Equal(JsonValueKind.Null, row.NewValue.ValueKind);
    }

    [Fact]
    public async Task ChangingToStopAfterCreatingHandlePreventsWrite()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        fake.OnHandle = _ => { fake.State = AdsStateKind.Stop; return Task.CompletedTask; };
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var result = await Write(session, Set());
        Assert.Equal("DRIVER_ERROR", result.Code);
        Assert.Equal(2, fake.Events.Count(e => e == "state"));
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
        Assert.Equal(["release:17", "dispose"], fake.Events.TakeLast(2));
    }

    [Fact]
    public async Task WriteOnlyCommandNeedsBothPhysicalInterlocksAndLosesReadbackWhenPlcStops()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var close = new WriteCommand(Close, ToJson(true), true, "main", "qf", Interlock);
        var result = await Write(session, close);
        Assert.True(result.Ok);
        Assert.Contains("send:17:01", fake.Events);
        Assert.True((await session.CaptureAsync(true)).Values![Close].Value.GetBoolean());
        await session.ApplyAdsAsync(device, new AdsPollEvent.PlcStopped(5, AdsStateKind.Stop, 6, 0, "stop", []), Ct);
        var stopped = (await session.CaptureAsync(true)).Values![Close];
        Assert.Equal("bad", stopped.Quality);
        Assert.Equal(JsonValueKind.Null, stopped.Value.ValueKind);
        Assert.Equal("DRIVER_ERROR", (await Write(session, close)).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
    }

    [Fact]
    public async Task SimulatedFalseDoesNotAuthorizePhysicalControlEvenWithGoodInitialQuality()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        fixture.Edit("tags.json", doc =>
        {
            var trip = doc["tags"]!.AsArray().Single(item => item!["id"]!.GetValue<string>() == Trip)!.AsObject();
            trip.Remove("address");
            trip["deviceId"] = "sim";
            trip["initialQuality"] = "good";
            trip["initialValue"] = false;
        });
        await session.ReloadAsync();
        var result = await Write(session, new(Close, ToJson(true), true));
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Equal(Trip, result.InterlockTag);
        Assert.Empty(fake.Events);
    }

    [Fact]
    public async Task SameDeviceWaitsWithoutBlockingSnapshotsAndRechecksInterlocksBeforeSending()
    {
        using var fixture = new SampleProject();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds
        {
            OnRead = token => { entered.TrySetResult(); return release.Task.WaitAsync(token); }
        };
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var first = Write(session, Set());
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        var second = Write(session, new(Close, ToJson(true), true));
        try
        {
            Assert.False(second.IsCompleted);
            var snapshot = await session.CaptureAsync(true).WaitAsync(TimeSpan.FromSeconds(1), Ct);
            Assert.Equal(10, snapshot.Values![Setpoint].Value.GetInt32());
            await AdsReading(session, device, Value(Trip, true, "good"));
            Assert.Single(fake.Events, e => e == "connect");
        }
        finally { release.TrySetResult(); }
        Assert.True((await first).Ok);
        Assert.Equal("BLOCKED_INTERLOCK", (await second).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
    }

    [Fact]
    public async Task EvenSynchronousPartOfTransportRunsOutsideTheProjectLock()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var capturedDuringSend = false;
        fake.OnSend = _ =>
        {
            capturedDuringSend = session.CaptureAsync(true).IsCompletedSuccessfully;
            return Task.CompletedTask;
        };
        Assert.True((await Write(session, Set())).Ok);
        Assert.True(capturedDuringSend);
    }

    [Fact]
    public async Task WaitingForAdsDoesNotDelayAnotherDevicesVerifiedModbusWrite()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds
        {
            OnSend = token => { entered.TrySetResult(); return release.Task.WaitAsync(token); }
        };
        await using var app = AdsApp(fixture, fake, peer: peer);
        var session = Session(app);
        await SeedAds(session);
        await SeedModbus(session, "other");
        var first = Write(session, Set());
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            deadline.CancelAfter(TimeSpan.FromSeconds(3));
            var second = Write(session, new("other", ToJson(25), true));
            using var socket = await peer.AcceptAsync(deadline.Token);
            var stream = socket.GetStream();
            var (request, data) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, deadline.Token);
            await stream.WriteAsync(request.WriteReply(), deadline.Token);
            var read = await ModbusLoopbackPeer.ReceiveAsync(stream, deadline.Token);
            await stream.WriteAsync(read.Reply(data), deadline.Token);
            Assert.True((await second.WaitAsync(deadline.Token)).Ok);
            Assert.False(first.IsCompleted);
        }
        finally { release.TrySetResult(); }
        Assert.True((await first).Ok);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CannotRequireOppositeStatesFromOneAdsSignal(bool screenBlock)
    {
        using var f = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(f, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id switch {
                Close => t with { Permissives = [Status] },
                Status => t with { Address = catalog.Tags.Single(g => g.Id == (screenBlock ? Interlock : Trip)).Address },
                _ => t }).ToArray()
        });
        Assert.Contains(f.Load().Report.Diagnostics, d => d.Code == "HMI_INTERLOCK_TARGET");
        if (screenBlock)
        {
            var snapshot = f.Snapshot();
            var noBundle = snapshot with { Widgets = snapshot.Widgets with { Data = new("1.0", []) } };
            Assert.Contains(ProjectValidator.ValidateScreen(noBundle, noBundle.Screens["main"]),
                d => d.Code == "HMI_INTERLOCK_TARGET" && d.Path.EndsWith("/cmdClose", StringComparison.Ordinal));
        }
        var session = Session(app);
        var device = await SeedAds(session);
        await AdsReading(session, device, Value(Status, true, "good"));
        var result = await Write(session, new(Close, ToJson(true), true, "main", "qf"));
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
    }

    [Fact]
    public async Task RemotePermissionMustStillBeValidAfterDevicePreparation()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id == Close ? t with { Permissives = [Status] } : t).ToArray()
        });
        var session = Session(app);
        var device = await SeedAds(session);
        var request = new WriteCommand(Close, ToJson(true), true, "main", "qf");
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, request)).Code);
        await AdsReading(session, device, Value(Status, true, "good"));
        fake.OnHandle = _ => AdsReading(session, device, Value(Status, false, "good"));
        var result = await Write(session, request);
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Equal(Status, result.InterlockTag);
        Assert.Contains("release:17", fake.Events);
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
    }

    [Theory]
    [InlineData("entryPermit8", true)]
    [InlineData("entryBlock1", false)]
    public async Task SavedEntryIsCheckedBeforeAndAfterFakeDevicePreparation(string key, bool required)
    {
        using var f = new SampleProject();
        f.Save(BundleFile, Bundle with { Widgets = Bundle.Widgets.Select(w => w.Id == "breaker"
            ? EntryConditionTests.WithEntrySlots(w) : w).ToArray() });
        f.Edit(ScreenFile, page => page["nodes"]![1]!["tagBindings"]![key] = Status);
        var fake = new FakeAds();
        await using var app = AdsApp(f, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var command = new WriteCommand(Close, ToJson(true), true, "main", "qf");
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, command with { ScreenId = null, NodeId = null })).Code);
        await AdsReading(session, device, Value(Status, !required, "good"));
        Assert.Equal(Status, (await Write(session, command)).InterlockTag);
        Assert.Empty(fake.Events);
        await AdsReading(session, device, Value(Status, required, "good"));
        fake.OnHandle = _ => AdsReading(session, device, Value(Status, !required, "good"));
        var denied = await Write(session, command);
        Assert.Equal("BLOCKED_INTERLOCK", denied.Code);
        Assert.Equal(Status, denied.InterlockTag);
        Assert.Contains("release:17", fake.Events);
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
        Assert.Contains(await Audit(app), e => e.RequestId == denied.RequestId && e.Action == "command.write" &&
            e.Result == "blocked_interlock" && e.InterlockTag == Status);
    }

    [Fact]
    public async Task MonitorIsRecheckedAfterFakeDevicePreparationAndRejectsLaterDirectCommands()
    {
        using var f = new SampleProject();
        f.Save(BundleFile, Bundle with { Widgets = Bundle.Widgets.Select(w =>
            w.Id == "breaker" ? w with { Id = "breaker-qf" } : w).ToArray() });
        f.Edit(ScreenFile, page =>
        {
            page["nodes"]![1]!["widgetId"] = "breaker-qf";
            page["nodes"]![1]!["operationMode"] = "operate";
        });
        var fake = new FakeAds();
        await using var app = AdsApp(f, fake);
        var session = Session(app);
        await SeedAds(session);
        fake.OnHandle = async _ =>
        {
            f.Edit(ScreenFile, page =>
            {
                page["nodes"]![1]!["operationMode"] = "monitor";
                page["revision"] = Screen.Revision + 1;
            });
            await session.ReloadAsync();
        };
        var request = new WriteCommand(Close, ToJson(true), true, "main", "qf");
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        Assert.Contains("release:17", fake.Events);
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
        fake.Events.Clear();
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request)).Code);
        Assert.Equal("STALE_NODE_BINDING", (await Write(session, request with { ScreenId = null, NodeId = null })).Code);
        Assert.Empty(fake.Events);
        var audit = await Audit(app);
        Assert.Equal(3, audit.Count(e => e.Action == "command.write" && e.Result == "rejected_stale_binding"));
    }

    [Fact]
    public async Task InterlockOrRevokedLoginDuringPreparationPreventsSendAndReleasesHandle()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        fake.OnHandle = _ => AdsReading(session, device, Value(Trip, true, "good"));
        var result = await Write(session, new(Close, ToJson(true), true, "main", "qf"));
        Assert.Equal("BLOCKED_INTERLOCK", result.Code);
        Assert.Contains("release:17", fake.Events);
        fake.OnHandle = null;
        var revoked = await session.WriteAsync(await Confirm(session, Set()), "", null, Operator, Ct,
            () => ValueTask.FromResult<AuthPrincipal?>(null));
        Assert.Equal("FORBIDDEN", revoked.Code);
        Assert.DoesNotContain(fake.Events, e => e.StartsWith("send:"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task VersionDriftBeforeDispatchRejectsAndAfterDispatchNeverReassignsReadback(bool before)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        if (before) fake.OnHandle = Reload;
        else fake.OnRead = Reload;
        var result = await Write(session, Set());
        Assert.Equal(before ? "STALE_NODE_BINDING" : "STALE_READBACK", result.Code);
        Assert.Equal(before ? 0 : 1, fake.Events.Count(e => e.StartsWith("send:")));
        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("bad", point.Quality);
        Assert.Equal(JsonValueKind.Null, point.Value.ValueKind);
        var row = Assert.Single(await Audit(app), e => e.Action == "command.write");
        Assert.Equal(result.Code, row.Code);
        if (!before) Assert.Equal(20, row.NewValue.GetInt32());

        async Task Reload(CancellationToken _)
        {
            fixture.Edit("tags.json", doc =>
                doc["tags"]!.AsArray().Single(tag => tag!["id"]!.GetValue<string>() == Setpoint)!
                    ["address"]!["ads"]!["symbolPath"] = "GVL.reassigned");
            await session.ReloadAsync();
        }
    }

    [Theory]
    [InlineData("command.dispatch")]
    [InlineData("command.write")]
    public async Task FailureOfIntentBlocksSendAndTerminalFailureCannotUndoPhysicalWrite(string action)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        fixture.ExecuteSql($"CREATE TRIGGER fail_test BEFORE INSERT ON audit_logs WHEN NEW.action='{action}' " +
            "BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
        var error = await Assert.ThrowsAsync<AuditWriteException>(() => Write(session, Set()));
        var sent = action == "command.write";
        Assert.Equal(sent, error.DeviceResult?.Ok == true);
        Assert.Equal(sent ? 1 : 0, fake.Events.Count(e => e.StartsWith("send:")));
        Assert.Equal(sent ? 20 : 10, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        Assert.Contains("release:17", fake.Events);
        if (sent) Assert.Equal(error.RequestId, Assert.Single(await Audit(app)).RequestId);
    }

    [Theory]
    [InlineData("coil", "bool", "fc05", "ABCD", 1, 0, "true", 5, "FF00", "true")]
    [InlineData("coil", "bool", "fc05", "ABCD", 1, 0, "false", 5, "0000", "false")]
    [InlineData("holdingRegister", "int16", "fc06", "ABCD", 2, 10, "5", 6, "FFFD", "4")]
    [InlineData("holdingRegister", "int16", "fc06", "ABCD", 0.1, 0, "0.15", 6, "0002", "0.2")]
    [InlineData("holdingRegister", "uint16", "fc06", "BADC", 1, 0, "4660", 6, "3412", "4660")]
    [InlineData("holdingRegister", "uint16", "fc16", "ABCD", 0.5, 1, "24", 16, "002E", "24")]
    [InlineData("holdingRegister", "uint32", "fc16", "ABCD", 2, 1, "610839793", 16, "12345678", "610839793")]
    [InlineData("holdingRegister", "int32", "fc16", "CDAB", 2, 1, "610839793", 16, "56781234", "610839793")]
    [InlineData("holdingRegister", "uint32", "fc16", "DCBA", 1, 0, "305419896", 16, "78563412", "305419896")]
    [InlineData("holdingRegister", "float32", "fc16", "CDAB", 2, 1, "4", 16, "00003FC0", "4")]
    public async Task ModbusWritesThenReadsBackOnTheSameSocket(string area, string type, string? function,
        string order, double scale, double bias, string json, int fc, string hex, string expected)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var address = new ModbusAddress(area, 1234, order, scale, bias, function) { RawType = area == "coil" ? null : type };
        await using var app = ModbusApp(fixture, peer, address);
        var session = Session(app);
        await SeedModbus(session);
        var pending = Write(session, new(Setpoint, JsonSerializer.Deserialize<JsonElement>(json), true));
        using var deadline = Deadline();
        var ct = deadline.Token;
        using var connection = await peer.AcceptAsync(ct);
        var stream = connection.GetStream();
        var (write, data) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, ct);
        Assert.Equal(9, write.Unit);
        Assert.Equal(1234, write.Offset);
        Assert.Equal(fc, write.Function);
        Assert.Equal(hex, Convert.ToHexString(data));
        await stream.WriteAsync(write.WriteReply(), ct);

        var read = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
        Assert.NotEqual(write.Transaction, read.Transaction);
        Assert.Equal(write.Unit, read.Unit);
        Assert.Equal(write.Offset, read.Offset);
        Assert.Equal(fc == 5 ? 1 : 3, read.Function);
        Assert.Equal(data.Length / 2, read.Quantity);
        await stream.WriteAsync(read.Reply(fc == 5 ? [(byte)(data[0] & 1)] : data), ct);
        var result = await pending;
        Assert.True(result.Ok, result.Message);
        var desired = JsonSerializer.Deserialize<JsonElement>(expected);
        Assert.True(JsonElement.DeepEquals(desired, result.NewValue!.Value));
        Assert.True(JsonElement.DeepEquals(desired, (await session.CaptureAsync(true)).Values![Setpoint].Value));
        Assert.False(peer.HasPendingConnection);
    }

    [Theory]
    [InlineData("stale")]
    [InlineData("disconnected")]
    [InlineData("before-first-poll")]
    [InlineData("blocked")]
    [InlineData("overlap")]
    [InlineData("rounded-outside-limits")]
    public async Task UnsafeModbusStatusAndAddressesDoNotOpenAnyConnection(string scenario)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var address = new ModbusAddress("holdingRegister", 100, Scale: 3, WriteFunc: "fc06") { RawType = "uint16" };
        await using var app = ModbusApp(fixture, peer, address, allowed: scenario != "blocked");
        var session = Session(app);
        if (scenario is "stale" or "disconnected" or "rounded-outside-limits")
        {
            var device = await SeedModbus(session);
            if (scenario == "stale")
                await session.ApplyModbusAsync(device, new ModbusPollEvent.Stale(2, "heart", 1000, new(true, ToJson(1))), Ct);
            if (scenario == "disconnected")
                await session.ApplyModbusAsync(device, new ModbusPollEvent.Disconnected(2, "lost", "lost"), Ct);
        }
        if (scenario is "overlap" or "rounded-outside-limits")
        {
            fixture.Edit("tags.json", doc =>
            {
                var tags = doc["tags"]!.AsArray();
                var set = tags.Single(t => t!["id"]!.GetValue<string>() == Setpoint)!;
                if (scenario == "overlap")
                {
                    var alias = set.DeepClone();
                    alias["id"] = "alias";
                    alias["access"] = "ro";
                    tags.Add(alias);
                }
                else set["writeLimits"] = System.Text.Json.Nodes.JsonNode.Parse("""{"min":0,"max":20}""");
            });
            await session.ReloadAsync();
        }
        var result = await Write(session, Set());
        Assert.False(result.Ok);
        if (scenario == "rounded-outside-limits") Assert.Equal("WRITE_LIMIT_EXCEEDED", result.Code);
        if (scenario == "overlap")
        {
            Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI_WRITE_ALIAS");
            Assert.Equal("STALE_NODE_BINDING", result.Code);
        }
        Assert.False(peer.HasPendingConnection);
        Assert.Equal(result.Code, Assert.Single(await Audit(app)).Code);
    }

    [Theory]
    [InlineData("inputRegister", "uint16", null, 1, 2)]
    [InlineData("discreteInput", null, null, 1, 1)]
    [InlineData("holdingRegister", "uint32", "fc06", 1, 2)]
    [InlineData("holdingRegister", "uint16", "fc05", 1, 2)]
    [InlineData("holdingRegister", "uint16", "fc06", 1, -1)]
    [InlineData("holdingRegister", "int16", "fc06", 0.1, 4000)]
    [InlineData("holdingRegister", "float32", "fc16", 1e-30, 1e20)]
    [InlineData("holdingRegister", "float32", "fc16", 1e-300, 1e300)]
    [InlineData("holdingRegister", null, null, 1, 1)]
    public async Task InvalidAreasWidthsAndOverflowProduceZeroModbusFrames(string area, string? type,
        string? function, double scale, double value)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer,
            new(area, 0, Scale: scale, WriteFunc: function) { RawType = type });
        var result = await Write(Session(app), new(Setpoint, type is null ? ToJson(true) : ToJson(value), true));
        var expected = function is null || function == "fc05" || type == "uint32" ? "WRITE_POLICY_REQUIRED" :
            value > (double)decimal.MaxValue ? "WRITE_LIMIT_EXCEEDED" : "INVALID_VALUE";
        Assert.Equal(expected, result.Code);
        Assert.False(peer.HasPendingConnection);
        Assert.Equal(result.RequestId, Assert.Single(await Audit(app)).RequestId);
    }

    [Theory]
    [InlineData("mismatch", "READBACK_MISMATCH")]
    [InlineData("rounded-mismatch", "READBACK_MISMATCH")]
    [InlineData("wrong-echo", "WRITE_STATE_UNKNOWN")]
    [InlineData("exception", "DRIVER_ERROR")]
    [InlineData("disconnect", "WRITE_STATE_UNKNOWN")]
    [InlineData("timeout", "WRITE_STATE_UNKNOWN")]
    public async Task ModbusChecksTheEchoAndNeverRetriesAnUncertainWrite(string scenario, string code)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var rounded = scenario == "rounded-mismatch";
        await using var app = ModbusApp(fixture, peer, new("holdingRegister", 9, WriteFunc: rounded ? "fc16" : "fc06")
            { RawType = rounded ? "uint32" : "uint16" },
            dataType: rounded ? "float32" : null);
        var session = Session(app);
        await SeedModbus(session);
        var pending = Write(session, Set(rounded ? 16_777_216 : 20));
        using var deadline = Deadline();
        var ct = deadline.Token;
        using var connection = await peer.AcceptAsync(ct);
        var stream = connection.GetStream();
        var (write, _) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, ct);
        switch (scenario)
        {
            case "rounded-mismatch":
                await stream.WriteAsync(write.WriteReply(), ct);
                var sameFloat = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
                await stream.WriteAsync(sameFloat.Reply(1, 0, 0, 1), ct); // 16,777,217 rounds to the same float.
                break;
            case "mismatch":
                await stream.WriteAsync(write.WriteReply(), ct);
                var read = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
                await stream.WriteAsync(read.Reply(0, 30), ct);
                break;
            case "wrong-echo":
                await stream.WriteAsync((write with { Offset = 5 }).WriteReply(), ct);
                break;
            case "exception": await stream.WriteAsync(write.Exception(2), ct); break;
            case "disconnect": connection.Close(); break;
        }
        var result = await pending.WaitAsync(ct);
        Assert.False(result.Ok);
        Assert.Equal(code, result.Code);
        if (scenario == "mismatch")
            Assert.Equal(30, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetDouble());
        if (scenario != "disconnect") Assert.Equal(0, await stream.ReadAsync(new byte[1], ct));
        Assert.False(peer.HasPendingConnection);
        Assert.Equal(code, Assert.Single(await Audit(app), entry => entry.Action == "command.write").Code);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task KestrelSwitchIgnoresAppsettingsAndAuditsHttpOutcomes(bool unlocked)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        fixture.Save("appsettings.json", new { HMI_ALLOW_LIVE_CONTROL = !unlocked });
        var app = ModbusApp(fixture, peer, Register(), unlocked);
        await using var running = new RunningApp(app);
        using var deadline = Deadline();
        var ct = deadline.Token;
        await app.StartAsync(ct);
        using var client = Client(running);
        var project = await ReadJson(await client.GetAsync("/api/project", ct));
        Assert.Equal(unlocked, project.GetProperty("liveControlEnabled").GetBoolean());
        using var polling = await peer.AcceptAsync(ct);
        var poll = await ModbusLoopbackPeer.ReceiveAsync(polling.GetStream(), ct);
        await polling.GetStream().WriteAsync(poll.Reply(0, 10), ct);
        while (!(await Session(app).DeviceStatusAsync(ct)).Devices.Any(d => d.DeviceId == "mb" && d.State == "connected"))
            await Task.Delay(10, ct);

        using var unauthorized = await client.PostAsync(Route, new StringContent("{"), ct);
        Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);
        await Login(client, "operator", "op123");
        using var malformed = await client.PostAsync(Route, new StringContent("{"), ct);
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        if (unlocked)
        {
            using var tags = await client.GetAsync("/api/tags", ct);
            var etag = (await ReadJson(tags)).GetProperty("tagsEtag").GetString();
            Assert.Equal(tags.Headers.ETag!.Tag, etag);
            var proof = Set(15) with { ClientCommandId = Guid.NewGuid().ToString("N"), ExpectedTagsEtag = etag };
            using var stale = await client.PostAsJsonAsync(Route, proof with { ExpectedTagsEtag = null }, ct);
            Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            Assert.Equal("STALE_NODE_BINDING", (await ReadJson(stale)).GetProperty("code").GetString());
            Assert.False(peer.HasPendingConnection);
            var confirmed = client.PostAsJsonAsync(Route, proof, ct);
            using var socket = await peer.AcceptAsync(ct);
            var (request, data) = await ModbusLoopbackPeer.ReceiveWriteAsync(socket.GetStream(), ct);
            await socket.GetStream().WriteAsync(request.WriteReply(), ct);
            var verify = await ModbusLoopbackPeer.ReceiveAsync(socket.GetStream(), ct);
            await socket.GetStream().WriteAsync(verify.Reply(data), ct);
            using var success = await confirmed;
            Assert.Equal(HttpStatusCode.OK, success.StatusCode);
            Assert.Equal(15, (await ReadJson(success)).GetProperty("newValue").GetInt32());
            using var duplicate = await client.PostAsJsonAsync(Route, proof, ct);
            Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
            Assert.Equal("DUPLICATE_COMMAND_ID", (await ReadJson(duplicate)).GetProperty("code").GetString());
            Assert.False(peer.HasPendingConnection);
        }
        var pending = client.PostAsJsonAsync(Route, unlocked ? await Confirm(Session(app), Set()) : Set(), ct);
        if (unlocked)
        {
            using var writeSocket = await peer.AcceptAsync(ct);
            var (write, _) = await ModbusLoopbackPeer.ReceiveWriteAsync(writeSocket.GetStream(), ct);
            Assert.Equal(6, write.Function);
            // Disconnect after receipt. The server cannot tell whether this changed the PLC.
        }
        using var response = await pending;
        Assert.Equal(unlocked ? HttpStatusCode.GatewayTimeout : HttpStatusCode.ServiceUnavailable, response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal(unlocked ? "state_unknown" : "driver_error", body.GetProperty("result").GetString());
        Assert.Equal(unlocked ? "WRITE_STATE_UNKNOWN" : "DRIVER_UNAVAILABLE", body.GetProperty("code").GetString());
        Assert.False(peer.HasPendingConnection);
        var entries = await Audit(app);
        Assert.Single(entries, row => row.Result == "rejected_auth" && row.Actor == "anonymous");
        Assert.Single(entries, row => row.Code == "INVALID_COMMAND");
        var terminal = Assert.Single(entries, row => row.Action == "command.write" &&
            row.RequestId == body.GetProperty("requestId").GetString());
        Assert.Equal(body.GetProperty("result").GetString(), terminal.Result);
        Assert.Equal(unlocked ? 2 : 0, entries.Count(row => row.Action == "command.dispatch"));
    }

    // Gate-2. Tests that exercise the runtime despite a diagnostic start directly in dev mode.
    // Rejected reloads retain the last valid snapshot and cannot exercise those checks.
    [Fact, Trait("Gate", "Gate-2")]
    public async Task UnknownAfterSameSourceReload()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        fake.OnSend = async _ =>
        {
            fixture.Edit(ScreenFile, doc => doc["title"] = "updated");
            await session.ReloadAsync();
            throw new IOException();
        };
        var result = await Write(session, Set());
        Assert.Equal("state_unknown", result.Result);
        var after = await session.CaptureAsync(true);
        Assert.Equal("updated", after.Project.Screens["main"].Data.Title);
        Assert.Equal("bad", after.Values![Setpoint].Quality);
        Assert.Equal(JsonValueKind.Null, after.Values[Setpoint].Value.ValueKind);
        fake.OnSend = null;
        Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await Write(session, Set(30))).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task CrossDeviceStaleTrip()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = AdsApp(fixture, new(), peer: peer, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id == "other" ? t with { Interlocks = [Trip] } : t).ToArray()
        });
        var session = Session(app);
        var old = await SeedAds(session);
        await SeedModbus(session, "other");
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with
        {
            Devices = catalog.Devices.Select(d => d.Id == "ads" ? d with { PollIntervalMs = 2900 } : d).ToArray()
        });
        await session.ReloadAsync();
        Assert.Equal("connecting", (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads").State);
        Assert.False((await session.CaptureAsync(true)).Values![Trip].Value.GetBoolean());
        Assert.False(await AdsReading(session, old, Value(Trip, false, "good")));
        var command = new WriteCommand("other", ToJson(25), true);
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, command)).Code);
        Assert.True(session.AdsChanges.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        await AdsReading(session, device, Value(Status, false, "good"));
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(1, true, AdsStateKind.Run, 1, 1, 1, 1, []), Ct);
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, command)).Code);
        Assert.False(peer.HasPendingConnection);
        await AdsReading(session, device, Value(Trip, false, "good"));
        using var deadline = Deadline();
        Assert.True((await CompleteModbus(Write(session, command), peer, deadline.Token)).Result.Ok);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task AliasSameAdsEndpoint()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Devices = [.. catalog.Devices, catalog.Devices.Single(d => d.Id == "ads") with { Id = "duplicate" }],
            Tags = [.. catalog.Tags, new("alias", "Alias", "bool", "rw", "duplicate",
                Address: new(Ads: new(" gvl." + Close.ToUpperInvariant() + " ", "BOOL")), AllowWrite: true)]
        });
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d is { Code: "HMI_WRITE_ALIAS", Severity: "error" });
        var session = Session(app);
        Assert.True(session.AdsChanges.TryRead(out var plan));
        foreach (var device in plan.Devices)
        {
            if (device.Id == "ads")
                await AdsReading(session, device, Value(Trip, true, "good"), Value(Interlock, false, "good"));
            else await AdsReading(session, device, Value("alias", false, "good"));
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(1, true, AdsStateKind.Run, 1, 1, 1, 1, []), Ct);
        }
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, new(Close, ToJson(true), true))).Code);
        Assert.Equal("PHYSICAL_ADDRESS_CONFLICT", (await Write(session, new("alias", ToJson(true), true))).Code);
        Assert.Empty(fake.Events);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task SelfInterlock()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = [.. catalog.Tags, new("self", "Self", "bool", "rw", "ads",
                Address: new(Ads: new("GVL.self", "BOOL")), Interlocks: ["self"], AllowWrite: true)]
        });
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI_INTERLOCK_TARGET");
        var session = Session(app);
        await AdsReading(session, await SeedAds(session), Value("self", false, "good"));
        foreach (var value in new[] { true, false })
            Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, new("self", ToJson(value), true))).Code);
        Assert.Empty(fake.Events);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task LateAdsHandle()
    {
        using var fixture = new SampleProject();
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds { OnHandle = _ => release.Task };
        await using var app = AdsApp(fixture, fake, timeoutMs: 250);
        var session = Session(app);
        await SeedAds(session);
        var result = await Write(session, Set()).WaitAsync(TimeSpan.FromSeconds(4), Ct);
        Assert.Equal("DRIVER_ERROR", result.Code);
        Assert.Equal(["connect", "state", "handle:GVL.set"], fake.Events);
        release.SetResult();
        await fake.Disposed.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        Assert.Equal(["connect", "state", "handle:GVL.set", "release:17", "dispose"], fake.Events);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task StaleRequestAfterReassignment()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var old = await Confirm(session, new(Close, ToJson(true), true, "main", "qf", Interlock));
        fixture.Edit("tags.json", doc => doc["tags"]!.AsArray().Single(t => t!["id"]!.GetValue<string>() == Close)!
            ["address"]!["ads"]!["symbolPath"] = "GVL.anotherBreaker");
        await session.ReloadAsync();
        await SeedAds(session);
        Assert.Equal("STALE_NODE_BINDING", (await Submit(session, old)).Code);
        Assert.Equal("STALE_NODE_BINDING", (await Submit(session, old)).Code);
        Assert.Empty(fake.Events);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task ModbusIntegerInFloatRegister()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register() with { WriteFunc = "fc16", RawType = "float32" },
            dataType: "int32", configure: catalog => catalog with
            {
                Tags = catalog.Tags.Select(t => t.Id == Setpoint ? t with { WriteLimits = new(0, 20000000, 1) } : t).ToArray()
            });
        var session = Session(app);
        await SeedModbus(session);
        Assert.Equal("INVALID_VALUE", (await Write(session, Set(16_777_217))).Code);
        Assert.False(peer.HasPendingConnection);
        using var deadline = Deadline();
        var exact = await CompleteModbus(Write(session, Set(16_777_216)), peer, deadline.Token);
        Assert.True(exact.Result.Ok);
        Assert.Equal(16_777_216, exact.Result.NewValue!.Value.GetInt32());
    }

    private static async Task<(WriteResult Result, string Hex)> CompleteModbus(Task<WriteResult> pending,
        ModbusLoopbackPeer peer, CancellationToken ct)
    {
        var accept = peer.AcceptAsync(ct);
        if (await Task.WhenAny(accept, pending) == pending) return (await pending, "");
        using var client = await accept;
        var stream = client.GetStream();
        var (request, data) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, ct);
        await stream.WriteAsync(request.WriteReply(), ct);
        var read = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
        await stream.WriteAsync(read.Reply(request.Function == 5 ? [(byte)(data[0] & 1)] : data), ct);
        return (await pending.WaitAsync(ct), Convert.ToHexString(data));
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OlderBufferedPollAfterWrite(bool drop)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register(), configure: catalog => catalog with
        {
            Devices = catalog.Devices.Select(d => d.Id == "mb"
                ? d with { Modbus = d.Modbus! with { Heartbeat = new("beat", 20000) } } : d).ToArray(),
            Tags = [.. catalog.Tags.Select(t => t.Id == Setpoint
                    ? t with { WriteLimits = new(0, 100, 1), Alarm = new(true, H: 15), History = new(true, "cov") } : t),
                new("beat", "Beat", "uint16", "ro", "mb", Address: new(Modbus: new("holdingRegister", 500)))]
        });
        Assert.True(fixture.Load().Report.Valid);
        var session = Session(app);
        Assert.True(session.ModbusChanges.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        foreach (var block in device.Blocks)
            await session.ApplyModbusAsync(device, new ModbusPollEvent.Block(1, block,
                [new(block.TagIds.Single(), ToJson(10), "good", 1)], [], true), Ct);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Completed(1, true, null), Ct);
        using var deadline = Deadline();
        var ct = deadline.Token;
        var poll = new ModbusPoller(TimeProvider.System).RunAsync(device, async (e, token) =>
        {
            await session.ApplyModbusAsync(device, e, token);
            return e is not ModbusPollEvent.Completed and not ModbusPollEvent.Disconnected;
        }, ct);
        using var pollClient = await peer.AcceptAsync(ct);
        var stream = pollClient.GetStream();
        var request = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
        Assert.Equal(7, request.Offset);
        await stream.WriteAsync(request.Reply(0, 10), ct);
        var heartbeat = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
        Assert.Equal(500, heartbeat.Offset);
        var pending = Write(session, Set());
        if (drop)
        {
            using var client = await peer.AcceptAsync(ct);
            var (write, _) = await ModbusLoopbackPeer.ReceiveWriteAsync(client.GetStream(), ct);
            Assert.Equal(6, write.Function);
            client.Close();
            Assert.Equal("state_unknown", (await pending).Result);
        }
        else Assert.True((await CompleteModbus(pending, peer, ct)).Result.Ok);

        var before = (await session.CaptureAsync(true)).Values![Setpoint];
        await stream.WriteAsync(heartbeat.Reply(0, 11), ct);
        await poll;
        await session.SampleHistoryAsync(ct);
        await session.EvaluateAlarmsAsync(ct);
        var after = (await session.CaptureAsync(true)).Values!;
        Assert.Same(before, after[Setpoint]);
        Assert.Equal(11, after["beat"].Value.GetInt32());
        Assert.Equal(drop ? "bad" : "good", before.Quality);
        if (!drop) Assert.Equal(20, before.Value.GetInt32());
        using var db = fixture.OpenDatabase();
        using var sql = db.CreateCommand();
        sql.CommandText = "SELECT state FROM alarm_events WHERE tag_id='set'";
        Assert.Equal(drop ? null : "active_unack", sql.ExecuteScalar());
        sql.CommandText = "SELECT quality FROM tag_history WHERE tag_id='set' ORDER BY ts_utc_ms DESC LIMIT 1";
        Assert.Equal(before.Quality, sql.ExecuteScalar());
        sql.CommandText = "SELECT val_num FROM tag_history WHERE tag_id='set' ORDER BY ts_utc_ms DESC LIMIT 1";
        Assert.Equal(drop ? (object)DBNull.Value : 20d, sql.ExecuteScalar());
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task ModbusAlias()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register(), grant: null, configure: catalog => catalog with
        {
            Devices = [.. catalog.Devices, catalog.Devices.Single(d => d.Id == "mb") with { Id = "dup" }],
            Tags = [.. catalog.Tags, new("protected", "Protected", "uint16", "ro", "dup", Address: new(Modbus: Register()))]
        });
        var setpoint = fixture.Snapshot().Tags.Data.Tags.Single(tag => tag.Id == Setpoint);
        Assert.Equal("rw", setpoint.Access);
        Assert.Null(setpoint.AllowWrite);
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI_WRITE_ALIAS");
        var session = Session(app);
        Assert.True(session.ModbusChanges.TryRead(out var plan));
        Assert.Equal(2, plan.Devices.Count);
        foreach (var device in plan.Devices)
        {
            var block = Assert.Single(device.Blocks);
            await session.ApplyModbusAsync(device, new ModbusPollEvent.Block(1, block,
                [new(block.TagIds.Single(), ToJson(10), "good", 1)], [], true), Ct);
            await session.ApplyModbusAsync(device, new ModbusPollEvent.Completed(1, true, null), Ct);
        }
        Assert.Equal("PHYSICAL_ADDRESS_CONFLICT", (await Write(session, Set())).Code);
        Assert.False(peer.HasPendingConnection);
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData("coil", "value")]
    [InlineData("uint32", "quantity")]
    [InlineData("uint32", "offset")]
    [InlineData("uint32", "transaction")]
    [InlineData("uint32", "unit")]
    [InlineData("uint32", "function")]
    [InlineData("uint32", "length")]
    [InlineData("uint32", "exception11")]
    [InlineData("uint32", "exception6")]
    public async Task EchoFault(string raw, string fault)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var bit = raw == "coil";
        await using var app = ModbusApp(fixture, peer, bit ? new("coil", 7, WriteFunc: "fc05") :
            Register() with { WriteFunc = "fc16", RawType = raw });
        var session = Session(app);
        await SeedModbus(session);
        using var deadline = Deadline();
        var ct = deadline.Token;
        var pending = Write(session, bit ? new(Setpoint, ToJson(true), true) : Set());
        using var client = await peer.AcceptAsync(ct);
        var stream = client.GetStream();
        var (req, _) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, ct);
        var bytes = req.WriteReply();
        switch (fault)
        {
            case "value": bytes[10] = 0; break;
            case "quantity": bytes[11] = 1; break;
            case "offset": bytes[9] = 8; break;
            case "transaction": bytes[1]++; break;
            case "unit": bytes[6]++; break;
            case "function": bytes[7] = 5; break;
            case "length": bytes[5] = 5; break;
            case "exception11": bytes = req.Exception(11); break;
            case "exception6": bytes = req.Exception(6); break;
        }
        await stream.WriteAsync(bytes, ct);
        var result = await pending.WaitAsync(ct);
        Assert.Equal(fault == "exception6" ? "driver_error" : "state_unknown", result.Result);
        Assert.False(peer.HasPendingConnection);
        Assert.Equal(result.Result, Assert.Single(await Audit(app), e => e.Action == "command.write").Result);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task StationZero()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register(), configure: catalog => catalog with
        {
            Devices = catalog.Devices.Select(d => d.Id == "mb"
                ? d with { Modbus = d.Modbus! with { UnitId = 0 } } : d).ToArray()
        });
        var session = Session(app);
        Assert.Equal(0, (await SeedModbus(session)).UnitId);
        Assert.Equal("DRIVER_UNAVAILABLE", (await Write(session, Set())).Code);
        Assert.False(peer.HasPendingConnection);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task QueuedWoAfterUnknown()
    {
        using var fixture = new SampleProject();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds
        {
            OnSend = async ct =>
            {
                entered.SetResult();
                await release.Task.WaitAsync(ct);
                throw new IOException();
            }
        };
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var command = new WriteCommand(Close, ToJson(true), true, "main", "qf", Interlock);
        var first = Write(session, command);
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        var queued = Write(session, command);
        Assert.False(queued.IsCompleted);
        fake.OnSend = null;
        release.SetResult();
        Assert.Equal("state_unknown", (await first).Result);
        Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await queued).Code);
        Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await Write(session, command)).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
        Assert.Equal(0, session.DeviceGateCount);
        await Task.Delay(15, Ct);
        Assert.True((await Write(session, command with { AcknowledgeUnknown = true })).Ok);
        Assert.Equal(2, fake.Events.Count(e => e.StartsWith("send:")));
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TerminalAuditFailureThroughHttp(bool drop)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var app = ModbusApp(fixture, peer, Register());
        await using var running = new RunningApp(app);
        using var deadline = Deadline();
        var ct = deadline.Token;
        await app.StartAsync(ct);
        using var client = Client(running);
        using var polling = await peer.AcceptAsync(ct);
        var poll = await ModbusLoopbackPeer.ReceiveAsync(polling.GetStream(), ct);
        await polling.GetStream().WriteAsync(poll.Reply(0, 10), ct);
        while (!(await Session(app).DeviceStatusAsync(ct)).Devices.Any(d => d.DeviceId == "mb" && d.State == "connected"))
            await Task.Delay(10, ct);
        await Login(client, "operator", "op123");
        fixture.ExecuteSql("CREATE TRIGGER fail_final BEFORE INSERT ON audit_logs WHEN NEW.action='command.write' " +
            "BEGIN SELECT RAISE(ABORT,'probe'); END;");
        var proof = await Confirm(Session(app), Set());
        var pending = client.PostAsJsonAsync(Route, proof, ct);
        using var connection = await peer.AcceptAsync(ct);
        var stream = connection.GetStream();
        var (request, data) = await ModbusLoopbackPeer.ReceiveWriteAsync(stream, ct);
        if (drop) connection.Close();
        else
        {
            await stream.WriteAsync(request.WriteReply(), ct);
            var read = await ModbusLoopbackPeer.ReceiveAsync(stream, ct);
            await stream.WriteAsync(read.Reply(data), ct);
        }
        using var response = await pending;
        Assert.Equal(drop ? 504 : 500, (int)response.StatusCode);
        var body = await ReadJson(response);
        Assert.Equal(drop ? "WRITE_STATE_UNKNOWN" : "AUDIT_WRITE_FAILED", body.GetProperty("code").GetString());
        Assert.Contains("禁止自动重试", body.GetProperty("message").GetString());
        Assert.Contains("审计记录保存失败", body.GetProperty("message").GetString());
        var intent = Assert.Single(await Audit(app), row => row.Action == "command.dispatch");
        Assert.Equal(intent.RequestId, body.GetProperty("requestId").GetString());
        var point = (await Session(app).CaptureAsync(true)).Values![Setpoint];
        if (drop) Assert.Equal("bad", point.Quality);
        else Assert.Equal(20, point.Value.GetInt32());
        Assert.False(peer.HasPendingConnection);
        if (!drop) Assert.Equal(0, await stream.ReadAsync(new byte[1], ct));
        fixture.ExecuteSql("DROP TRIGGER fail_final");
        using var replay = await client.PostAsJsonAsync(Route, proof, ct);
        Assert.Equal(HttpStatusCode.Conflict, replay.StatusCode);
        Assert.Equal("DUPLICATE_COMMAND_ID", (await ReadJson(replay)).GetProperty("code").GetString());
        Assert.False(peer.HasPendingConnection);
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData("1e400")]
    [InlineData("1e-40")]
    [InlineData("1.00000000000000000000000000000001")]
    public void UnsafeLimitsInput(string min)
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", doc => doc["tags"]!.AsArray().Single(t => t!["id"]!.GetValue<string>() == "temperature")!
            ["writeLimits"] = System.Text.Json.Nodes.JsonNode.Parse(
                "{\"min\":" + min + ",\"max\":" + (min == "1e-40" ? "0" : "1") + "}"));
        var load = fixture.Load();
        Assert.False(load.Report.Valid);
        Assert.Contains(load.Report.Diagnostics, d => d.Path.EndsWith("/writeLimits/min"));
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("\uFEFF")]
    [InlineData("\u0085")]
    public void EmptyInterlocks(string id)
    {
        using var fixture = new SampleProject();
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with
        {
            Tags = [.. catalog.Tags, new("cmd", "Command", "bool", "wo", "sim", Interlocks: [id])]
        });
        Assert.False(fixture.Load().Report.Valid);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task NoExplicitWritePolicy()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register() with { WriteFunc = null }, grant: null,
            configure: catalog => catalog with
            {
                Tags = catalog.Tags.Select(t => t with { WriteLimits = null }).ToArray()
            });
        Assert.True(fixture.Load().Report.Valid);
        var session = Session(app);
        await SeedModbus(session);
        Assert.Equal(10, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        var result = await Write(session, Set());
        Assert.Equal("WRITE_POLICY_REQUIRED", result.Code);
        Assert.Equal("rejected_validation", result.Result);
        Assert.False(peer.HasPendingConnection);
    }

    [Theory, Trait("Gate", "Gate-2")]
    [InlineData("ABCD", "12345678")]
    [InlineData("BADC", "34127856")]
    [InlineData("CDAB", "56781234")]
    [InlineData("DCBA", "78563412")]
    public async Task OrderCheck(string order, string hex)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, new("holdingRegister", 7, order, WriteFunc: "fc16")
            { RawType = "uint32" }, dataType: "uint32");
        var session = Session(app);
        await SeedModbus(session);
        using var deadline = Deadline();
        var result = await CompleteModbus(Write(session, Set(0x12345678)), peer, deadline.Token);
        Assert.True(result.Result.Ok);
        Assert.Equal(0x12345678, result.Result.NewValue!.Value.GetInt32());
        Assert.Equal(hex, result.Hex);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task RecoveredDuringReadback()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        fake.OnRead = async _ =>
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(now, "disconnect", "lost",
                [new(Setpoint, HmiJson.Null, "bad", now)]), Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now, 0, 1, [new(Setpoint, ToJson(30), "good", now)], [], true)
                { ConnectionGeneration = 2, CycleSymbolVersion = 2 }, Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(now, true, AdsStateKind.Run, 2, 4, 1, 1, [])
                { ConnectionGeneration = 2 }, Ct);
        };
        Assert.Equal("STALE_READBACK", (await Write(session, Set())).Code);
        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal(30, point.Value.GetInt32());
        Assert.Equal("good", point.Quality);
    }

    [Fact]
    public async Task LiveConfirmationIsBoundToBothVersionsAndRequiresAnId()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var command = await Confirm(session, new(Close, ToJson(true), true, "main", "qf", Interlock));
        foreach (var invalid in new[] { command with { ExpectedTagsEtag = null }, command with { ExpectedTagsEtag = "old" },
                     command with { ExpectedScreenRevision = null }, command with { ExpectedScreenRevision = 6 } })
            Assert.Equal("STALE_NODE_BINDING", (await Submit(session, invalid)).Code);
        foreach (var id in new string?[] { null, "", " \uFEFF\u0085" })
            Assert.Equal("CLIENT_COMMAND_ID_REQUIRED", (await Submit(session, command with { ClientCommandId = id })).Code);
        fixture.Edit(ScreenFile, doc => doc["revision"] = 8);
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Submit(session, command)).Code);
        Assert.Empty(fake.Events);
        Assert.True((await Write(session, command)).Ok);
    }

    [Fact]
    public async Task DuplicateRequestsDuringDispatchAndAfterRestartCannotReachThePlc()
    {
        using var fixture = new SampleProject();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds { OnSend = ct => { entered.SetResult(); return release.Task.WaitAsync(ct); } };
        WriteCommand command;
        await using (var app = AdsApp(fixture, fake))
        {
            var session = Session(app);
            await SeedAds(session);
            command = await Confirm(session, Set());
            var first = Submit(session, command);
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
            try
            {
                var replay = await Submit(session, command).WaitAsync(TimeSpan.FromSeconds(1), Ct);
                Assert.Equal("DUPLICATE_COMMAND_ID", replay.Code);
            }
            finally { release.TrySetResult(); }
            Assert.True((await first).Ok);
            Assert.Equal("DUPLICATE_COMMAND_ID", (await Submit(session, command with { Value = ToJson(30) })).Code);
        }
        await using var restarted = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_ALLOW_LIVE_CONTROL=true",
            "--HMI_ADS_TARGETS=" + AdsTarget], services => services.AddSingleton<IAdsWriteClientFactory>(fake));
        var current = Session(restarted);
        await SeedAds(current);
        Assert.Equal("DUPLICATE_COMMAND_ID", (await Submit(current, command)).Code);
        Assert.Single(fake.Events, e => e == "connect");
        Assert.Single(await Audit(restarted), row => row.Action == "command.dispatch");
    }

    [Theory]
    [InlineData("min", "WRITE_POLICY_REQUIRED")]
    [InlineData("max", "WRITE_POLICY_REQUIRED")]
    [InlineData("function", "WRITE_POLICY_REQUIRED")]
    [InlineData("wrong-function", "WRITE_POLICY_REQUIRED")]
    [InlineData("ro", "READ_ONLY")]
    public async Task EachPhysicalWriteRequirementIsIndependentlyRequired(string scenario, string expected)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register(), configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id != Setpoint ? t : scenario switch
            {
                "min" => t with { WriteLimits = new(Max: 100) },
                "max" => t with { WriteLimits = new(Min: 0) },
                "function" => t with { Address = new(Modbus: Register() with { WriteFunc = null }) },
                "wrong-function" => t with { Address = new(Modbus: Register() with { WriteFunc = "fc06", RawType = "uint32" }) },
                _ => t with { Access = "ro" }
            }).ToArray()
        });
        Assert.True(fixture.Load().Report.Valid);
        var session = Session(app);
        await SeedModbus(session);
        var result = await Write(session, Set());
        Assert.Equal(expected, result.Code);
        Assert.False(peer.HasPendingConnection);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(false)]
    public async Task AccessWriteWithoutAllowWriteAuthorizesControlledAdsWrite(bool? legacyAllowWrite)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id == Setpoint ? t with { AllowWrite = legacyAllowWrite } : t).ToArray()
        });
        Assert.True(fixture.Load().Report.Valid);
        var definition = fixture.Snapshot().Tags.Data.Tags.Single(tag => tag.Id == Setpoint);
        Assert.Equal("rw", definition.Access);
        Assert.Equal(legacyAllowWrite, definition.AllowWrite);
        var session = Session(app);
        await SeedAds(session);
        var result = await Write(session, Set());
        Assert.True(result.Ok, result.Message);
        Assert.Equal(20, result.NewValue!.Value.GetInt32());
        Assert.Contains(fake.Events, e => e.StartsWith("send:"));
        Assert.Contains(fake.Events, e => e.StartsWith("read:"));
        var rows = await Audit(app);
        Assert.Equal("dispatching", Assert.Single(rows, row => row.Action == "command.dispatch").Result);
        var terminal = Assert.Single(rows, row => row.Action == "command.write");
        Assert.Equal("ok", terminal.Result);
        Assert.Null(terminal.Code);
        Assert.Equal(result.RequestId, terminal.RequestId);
        Assert.Equal(20, terminal.NewValue.GetInt32());
    }

    [Theory]
    [InlineData(null)]
    [InlineData(false)]
    public async Task AccessWriteWithoutAllowWriteAuthorizesControlledModbusWrite(bool? legacyAllowWrite)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register(), grant: legacyAllowWrite);
        Assert.True(fixture.Load().Report.Valid);
        var definition = fixture.Snapshot().Tags.Data.Tags.Single(tag => tag.Id == Setpoint);
        Assert.Equal("rw", definition.Access);
        Assert.Equal(legacyAllowWrite, definition.AllowWrite);
        var session = Session(app);
        await SeedModbus(session);
        using var deadline = Deadline();
        var (result, _) = await CompleteModbus(Write(session, Set()), peer, deadline.Token);
        Assert.True(result.Ok, result.Message);
        Assert.Equal(20, result.NewValue!.Value.GetInt32());
        Assert.Equal(20, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        var rows = await Audit(app);
        Assert.Equal("dispatching", Assert.Single(rows, row => row.Action == "command.dispatch").Result);
        var terminal = Assert.Single(rows, row => row.Action == "command.write");
        Assert.Equal("ok", terminal.Result);
        Assert.Null(terminal.Code);
        Assert.Equal(result.RequestId, terminal.RequestId);
        Assert.Equal(20, terminal.NewValue.GetInt32());
    }

    [Theory]
    [InlineData("local", "127.0.0.1.1.1")]
    [InlineData("local", "1.2.3.4.5.6")]
    [InlineData("1.2.3.4.5.6", "127.0.0.1.1.1")]
    public async Task AdsLocalNetIdAndLoopbackAreTheSameTarget(string primary, string alias)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        var catalog = fixture.Snapshot().Tags.Data;
        fixture.Save("tags.json", catalog with
        {
            Devices = [.. catalog.Devices, new("a", "beckhoff-ads", true, Ads: new(primary)),
                new("b", "beckhoff-ads", true, Ads: new(alias))],
            Tags = [.. catalog.Tags, new("cmd", "Cmd", "bool", "rw", "a", Address: new(Ads: new("GVL.test", "BOOL")),
                    AllowWrite: true, Interlocks: ["protected"]),
                new("protected", "Protected", "bool", "ro", "b", Address: new(Ads: new("\uFEFFgvl.TEST\u0085", "BOOL")))]
        });
        fixture.Edit("project.json", doc => doc["dataSourceMode"] = "live");
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_ALLOW_LIVE_CONTROL=true"], services =>
        {
            services.AddSingleton(new AdsTargets("local:851", "1.2.3.4.5.6"));
            services.AddSingleton<IAdsWriteClientFactory>(fake);
        });
        var session = Session(app);
        var report = (await session.CaptureAsync()).Diagnostics;
        Assert.Contains(report.Diagnostics, d => d.Code == "HMI_WRITE_ALIAS");
        Assert.Contains(report.Diagnostics, d => d.Code == "HMI_INTERLOCK_TARGET");
        Assert.True(session.AdsChanges.TryRead(out var plan));
        foreach (var device in plan.Devices)
        {
            await AdsReading(session, device, Value(Assert.Single(device.TagIds), false, "good"));
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(1, true, AdsStateKind.Run, 1, 1, 1, 1, []), Ct);
        }
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, new("cmd", ToJson(true), true))).Code);
        Assert.Empty(fake.Events);
    }

    [Fact]
    public async Task CandidateValidationReportsHostResolvedAliasForWriteAccessWithoutAllowWrite()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = HmiApplication.Build([.. fixture.ServerArgs("dev")], services =>
        {
            services.AddSingleton(new AdsTargets("local:851", "1.2.3.4.5.6"));
            services.AddSingleton<IAdsWriteClientFactory>(fake);
        });
        var catalog = fixture.Snapshot().Tags.Data;
        var candidate = catalog with
        {
            Devices = [.. catalog.Devices, new("a", "beckhoff-ads", true, Ads: new("1.2.3.4.5.6")),
                new("b", "beckhoff-ads", true, Ads: new("127.0.0.1.1.1"))],
            Tags = [.. catalog.Tags, new("cmd", "Cmd", "bool", "rw", "a", Address: new(Ads: new("GVL.shared", "BOOL"))),
                new("protected", "Protected", "bool", "ro", "b", Address: new(Ads: new("\uFEFFgvl.SHARED\u0085", "BOOL")))]
        };
        var report = await Session(app).ValidateTagCandidateAsync(
            JsonSerializer.SerializeToUtf8Bytes(candidate, HmiJson.Options), null, Ct);
        Assert.Contains(report.Diagnostics, d => d is { Code: "HMI_WRITE_ALIAS", Severity: "error" });
        Assert.Empty(fake.Events);
    }

    [Theory]
    [InlineData("coil", 7, "coil", 7)]
    [InlineData("uint32", 7, "uint16", 8)]
    [InlineData("uint16", 8, "float32", 7)]
    public async Task PhysicalOverlapIncludesTheSecondRegister(string raw, int start, string other, int offset)
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        var address = raw == "coil" ? new ModbusAddress("coil", start, WriteFunc: "fc05") :
            new ModbusAddress("holdingRegister", start, WriteFunc: raw == "uint16" ? "fc06" : "fc16") { RawType = raw };
        await using var app = ModbusApp(fixture, peer, address, configure: catalog => catalog with
        {
            Devices = [.. catalog.Devices, catalog.Devices.Single(d => d.Id == "mb") with { Id = "second" }],
            Tags = [.. catalog.Tags, new("protected", "Protected", other == "coil" ? "bool" : other, "ro", "second",
                Address: new(Modbus: other == "coil" ? new("coil", offset) :
                    new("holdingRegister", offset) { RawType = other }))]
        });
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI_WRITE_ALIAS");
        var result = await Write(Session(app), raw == "coil" ? new(Setpoint, ToJson(true), true) : Set());
        Assert.Equal("PHYSICAL_ADDRESS_CONFLICT", result.Code);
        Assert.False(peer.HasPendingConnection);
    }

    [Theory]
    [InlineData("min", "1e-400")]
    [InlineData("max", "9999999999999999999999999999.99")]
    [InlineData("step", "1.0000000000000000000000000000001")]
    public void AllLimitTokensMustRoundTripAsDecimal(string key, string number)
    {
        using var fixture = new SampleProject();
        fixture.Edit("tags.json", doc => doc["tags"]![4]!["writeLimits"] =
            System.Text.Json.Nodes.JsonNode.Parse("{\"" + key + "\":" + number + "}"));
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Path == "/tags/4/writeLimits/" + key);
    }

    [Fact]
    public async Task PhysicalGateSerializesDifferentLogicalDevicesAndReleasesCancelledWaiters()
    {
        using var fixture = new SampleProject();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fake = new FakeAds { OnRead = token => { entered.TrySetResult(); return release.Task.WaitAsync(token); } };
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Devices = [.. catalog.Devices, catalog.Devices.Single(d => d.Id == "ads") with { Id = "other" }],
            Tags = [.. catalog.Tags, new("second", "Second", "bool", "rw", "other",
                Address: new(Ads: new("GVL.second", "BOOL")), AllowWrite: true)]
        });
        Assert.True(fixture.Load().Report.Valid);
        var session = Session(app);
        Assert.True(session.AdsChanges.TryRead(out var plan));
        foreach (var device in plan.Devices)
        {
            await AdsReading(session, device, device.Id == "ads"
                ? new TagRuntimeValue(Setpoint, ToJson(10), "good", 1) : Value("second", false, "good"));
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(1, true, AdsStateKind.Run, 1, 1, 1, 1, []), Ct);
        }
        var first = Write(session, Set());
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        var command = new WriteCommand("second", ToJson(true), true);
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var cancelled = session.WriteAsync(await Confirm(session, command), "", null, Operator, cancel.Token);
        Assert.False(cancelled.IsCompleted);
        cancel.Cancel();
        Assert.False((await cancelled).Ok);
        var queued = Write(session, command);
        Assert.False(queued.IsCompleted);
        Assert.Equal(1, session.DeviceGateCount);
        Assert.Single(fake.Events, e => e == "connect");
        release.SetResult();
        Assert.True((await first).Ok);
        Assert.True((await queued).Ok);
        Assert.Equal(0, session.DeviceGateCount);
        Assert.True(fake.Events.IndexOf("dispose") < fake.Events.LastIndexOf("connect"));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AdsDropsInflightAndLateCyclesUntilAFreshMeasurement(bool unknown)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Task Poll(long cycle, long at, int value, string quality = "good") =>
            session.ApplyAdsAsync(device, new AdsPollEvent.Batch(at, 0, 1,
                [new(Setpoint, ToJson(value), quality, at)], [], quality == "good")
                { CycleStartedMs = cycle, CycleSymbolVersion = 1 }, Ct);
        fake.OnRead = async _ =>
        {
            await Poll(start, start, 50);
            Assert.Equal(10, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
            if (unknown) throw new IOException();
        };
        var result = await Write(session, Set());
        Assert.Equal(unknown ? "state_unknown" : "ok", result.Result);
        var current = (await session.CaptureAsync(true)).Values![Setpoint];
        await Poll(start, current.TsMs + 1, 60);
        await Poll(current.TsMs, current.TsMs + 2, 70);
        Assert.Same(current, (await session.CaptureAsync(true)).Values![Setpoint]);
        fake.OnRead = null;
        if (unknown)
        {
            await Poll(current.TsMs + 1, current.TsMs + 3, 80, "bad");
            Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await Write(session, Set(30) with { AcknowledgeUnknown = true })).Code);
        }
        await Poll(current.TsMs + 4, current.TsMs + 4, 40);
        Assert.Equal(40, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        Assert.True((await Write(session, Set(30))).Ok);
    }

    [Fact]
    public async Task OldSymbolOrConnectionCannotInvalidateTheNewReading()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        fake.OnRead = async _ =>
        {
            await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsReloaded(5, 1, 2, 4, [], []), Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(6, 0, 1, [new(Setpoint, ToJson(30), "good", 6)],
                [], true) { CycleSymbolVersion = 2 }, Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(6, true, AdsStateKind.Run, 2, 4, 1, 1, []), Ct);
        };
        Assert.Equal("STALE_READBACK", (await Write(session, Set())).Code);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 10;
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now, 0, 1,
            [new(Setpoint, ToJson(10), "good", now)], [], true) { CycleSymbolVersion = 1 }, Ct);
        Assert.Equal(30, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(now, "lost", "lost", []), Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now, 0, 1, [new(Setpoint, ToJson(40), "good", now)],
            [], true) { ConnectionGeneration = 2, CycleSymbolVersion = 2 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(now, true, AdsStateKind.Run, 2, 1, 1, 1, [])
            { ConnectionGeneration = 2 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(now + 1, "late", "late",
            [new(Setpoint, HmiJson.Null, "bad", now + 1)]) { ConnectionGeneration = 1 }, Ct);
        Assert.Equal(40, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        Assert.Equal("connected", (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads").State);
    }

    [Fact]
    public async Task WoNeedsNewConnectionAndFreshInterlocksToResumeAfterUnknown()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds { OnRead = _ => throw new IOException() };
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        var close = new WriteCommand(Close, ToJson(true), true);
        Assert.Equal("state_unknown", (await Write(session, close)).Result);
        fake.OnRead = null;
        await Task.Delay(15, Ct);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(now, "lost", "lost", []), Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Attempt(now, true) { ConnectionGeneration = 2 }, Ct);
        Assert.False((await Write(session, close)).Ok);
        Task Sample(string id) => session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now, 0, 1,
            [new(id, ToJson(false), "good", now)], [], true) { ConnectionGeneration = 2, CycleSymbolVersion = 1 }, Ct);
        await Sample(Trip);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(now, true, AdsStateKind.Run, 1, 4, 1, 1, [])
            { ConnectionGeneration = 2 }, Ct);
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, close)).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
        await Sample(Interlock);
        Assert.True((await Write(session, close)).Ok);
    }

    [Theory]
    [InlineData("self")]
    [InlineData("alias")]
    [InlineData("\uFEFF")]
    [InlineData("\u0085")]
    public async Task ScreenInterlockCannotReferToItselfAnAliasOrWhitespace(string binding)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        fixture.Edit(ScreenFile, doc => doc["nodes"]![1]!["tagBindings"]!["interlock"] = binding switch
        {
            "self" => Close, "alias" => Interlock, _ => binding
        });
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(t => t.Id == Close ? t with { Access = "rw" } :
                binding == "alias" && t.Id == Interlock ? t with { Address = new(Ads: new("GVL." + Close, "BOOL")) } : t).ToArray()
        });
        Assert.Contains(fixture.Load().Report.Diagnostics, d => d.Code == "HMI_INTERLOCK_TARGET");
        var session = Session(app);
        var device = await SeedAds(session);
        await AdsReading(session, device, Value(Close, false, "good"));
        Assert.Equal("BLOCKED_INTERLOCK", (await Write(session, new(Close, ToJson(true), true, "main", "qf"))).Code);
        Assert.Empty(fake.Events);
    }

    [Theory]
    [InlineData("handle")]
    [InlineData("read")]
    public async Task AdsClientAlsoDetectsAChangedSymbolBetweenPolls(string phase)
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        Task ChangeVersion(CancellationToken _)
        {
            fake.SymbolVersion = 2;
            return Task.CompletedTask;
        }
        if (phase == "handle") fake.OnHandle = ChangeVersion;
        else fake.OnRead = ChangeVersion;
        var result = await Write(session, Set());
        Assert.Equal(phase == "handle" ? "driver_error" : "state_unknown", result.Result);
        Assert.Equal(phase == "handle" ? 0 : 1, fake.Events.Count(e => e.StartsWith("send:")));
        Assert.Equal(["release:17", "dispose"], fake.Events.TakeLast(2));
        if (phase == "read")
            Assert.Equal("bad", (await session.CaptureAsync(true)).Values![Setpoint].Quality);
    }

    [Fact]
    public async Task UnknownWinsOverAReplacementConnectionThatReadBeforeTheTimeout()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(tag => tag.Id == Setpoint ? tag with
                { Alarm = new(true, H: 15), History = new(true, "cov") } : tag).ToArray()
        });
        var session = Session(app);
        var device = await SeedAds(session);
        fake.OnRead = async _ =>
        {
            var at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            await session.ApplyAdsAsync(device, new AdsPollEvent.Disconnected(at, "lost", "lost",
                [new(Setpoint, HmiJson.Null, "bad", at)]), Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(at, 0, 1,
                [new(Setpoint, ToJson(50), "good", at)], [], true) { ConnectionGeneration = 2, CycleSymbolVersion = 1 }, Ct);
            await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(at, true, AdsStateKind.Run, 1, 1, 1, 1, [])
                { ConnectionGeneration = 2 }, Ct);
            throw new TimeoutException();
        };
        var result = await Write(session, Set());
        Assert.Equal("state_unknown", result.Result);
        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("bad", point.Quality);
        Assert.Equal(result.TsMs, point.TsMs);
        using var db = fixture.OpenDatabase();
        using var sql = db.CreateCommand();
        sql.CommandText = "SELECT COUNT(*) FROM alarm_events WHERE tag_id='set'";
        Assert.Equal(0L, sql.ExecuteScalar());
        sql.CommandText = "SELECT COUNT(*) FROM tag_history WHERE tag_id='set' AND val_num=50";
        Assert.Equal(0L, sql.ExecuteScalar());
        var now = point.TsMs + 1;
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now, 0, 1,
            [new(Setpoint, ToJson(30), "good", now)], [], true) { ConnectionGeneration = 2, CycleSymbolVersion = 1 }, Ct);
        Assert.Equal(30, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
    }

    [Fact]
    public async Task UnversionedScreenRebindingCannotReuseOldConfirmation()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        await SeedAds(session);
        var proof = await Confirm(session, new(Close, ToJson(true), true, "main", "qf"));
        fixture.Edit(ScreenFile, doc => doc["nodes"]![1]!["tagBindings"]!["interlock"] = Trip);
        await session.ReloadAsync();
        Assert.Equal("STALE_NODE_BINDING", (await Submit(session, proof)).Code);
        Assert.Empty(fake.Events);
        fixture.Edit(ScreenFile, doc => doc["revision"] = 8);
        await session.ReloadAsync();
        Assert.True((await Write(session, proof)).Ok);
    }

    [Fact]
    public async Task RenamingAWriteOnlyTargetCannotClearTheUnknownState()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds { OnSend = _ => throw new IOException() };
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = [.. catalog.Tags, new("pulse", "Pulse", "bool", "wo", "ads",
                Address: new(Ads: new("GVL.pulse", "BOOL")), AllowWrite: true)]
        });
        var session = Session(app);
        await SeedAds(session);
        Assert.Equal("state_unknown", (await Write(session, new("pulse", ToJson(true), true))).Result);
        fake.OnSend = null;
        fixture.Edit("tags.json", doc => doc["tags"]!.AsArray().Single(t => t!["id"]!.GetValue<string>() == "pulse")!
            ["id"] = "renamed");
        await session.ReloadAsync();
        await SeedAds(session);
        Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await Write(session, new("renamed", ToJson(true), true))).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
    }

    [Fact]
    public async Task ModbusRejectsRoundedIntegerEngineeringValuesBeforeOpeningTheSocket()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register() with { Scale = 2 }, dataType: "int32");
        var session = Session(app);
        await SeedModbus(session);
        Assert.Equal("INVALID_VALUE", (await Write(session, Set(5))).Code);
        Assert.False(peer.HasPendingConnection);
    }

    [Fact]
    public async Task ModbusRejectsOldGenerationSamplesAndLateSuccessAfterReconnect()
    {
        using var fixture = new SampleProject();
        using var peer = new ModbusLoopbackPeer();
        await using var app = ModbusApp(fixture, peer, Register());
        var session = Session(app);
        var device = await SeedModbus(session);
        Task Sample(long at, long generation, int value) => session.ApplyModbusAsync(device,
            new ModbusPollEvent.Block(at, device.Blocks[0], [new(Setpoint, ToJson(value), "good", at)], [], true)
                { ConnectionGeneration = generation }, Ct);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Disconnected(2, "lost", "lost"), Ct);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Attempt(3, true) { ConnectionGeneration = 2 }, Ct);
        await Sample(4, 1, 40);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Completed(4, true, null) { ConnectionGeneration = 1 }, Ct);
        Assert.Equal("DRIVER_ERROR", (await Write(session, Set())).Code);
        Assert.False(peer.HasPendingConnection);
        await Sample(5, 2, 30);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Completed(5, true, null) { ConnectionGeneration = 2 }, Ct);
        await Sample(6, 1, 40);
        Assert.Equal(30, (await session.CaptureAsync(true)).Values![Setpoint].Value.GetInt32());
        using var deadline = Deadline();
        Assert.True((await CompleteModbus(Write(session, Set()), peer, deadline.Token)).Result.Ok);
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task OldSymbolVersionSampleAfterReloadCannotClearUnknownFenceOrActiveAlarm()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake, configure: catalog => catalog with
        {
            Tags = catalog.Tags.Select(tag => tag.Id == Setpoint
                ? tag with { Alarm = new(true, H: 15) } : tag).ToArray()
        });
        var session = Session(app);
        var device = await SeedAds(session);

        // Raise the H alarm with a good version-1 sample before the uncertain write.
        await AdsReading(session, device, new TagRuntimeValue(Setpoint, ToJson(30), "good", 1));
        using (var db = fixture.OpenDatabase())
        using (var sql = db.CreateCommand())
        {
            sql.CommandText = "SELECT state FROM alarm_events WHERE tag_id='set'";
            Assert.Equal("active_unack", sql.ExecuteScalar());
        }

        fake.OnSend = _ => throw new IOException();
        var unknown = await Write(session, Set(20));
        Assert.Equal("state_unknown", unknown.Result);
        fake.OnSend = null;
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values![Setpoint].Quality);

        // Poller reloads symbols to version 2 while the unknown write fence is active.
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 100;
        var invalidated = new TagRuntimeValue[] { new(Setpoint, HmiJson.Null, "bad", now) };
        await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsChanging(now, invalidated)
            { CycleStartedMs = now, CycleSymbolVersion = 2 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsReloaded(now + 1, 1, 2, 4, [], invalidated)
            { CycleStartedMs = now, CycleSymbolVersion = 2 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(now + 2, true, AdsStateKind.Run, 2, 4, 1, 1, [])
            { CycleStartedMs = now, CycleSymbolVersion = 2 }, Ct);

        // A fresh version-2 reading keeps the device online; then a late version-1 sample for the
        // alarmed tag arrives with a timestamp newer than every write fence.
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(now + 3, 0, 1,
            [new(Trip, ToJson(false), "good", now + 3)], [], true)
            { CycleStartedMs = now, CycleSymbolVersion = 2 }, Ct);
        Assert.Equal("good", (await session.CaptureAsync(true)).Values![Trip].Quality);
        var late = now + 5;
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(late, 0, 1,
            [new(Setpoint, ToJson(0), "good", late)], [], true)
            { CycleStartedMs = now, CycleSymbolVersion = 1 }, Ct);

        var point = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("bad", point.Quality);
        Assert.Equal(JsonValueKind.Null, point.Value.ValueKind);
        Assert.Equal("PREVIOUS_WRITE_UNKNOWN", (await Write(session, Set(20))).Code);
        Assert.Single(fake.Events, e => e.StartsWith("send:"));
        using (var db = fixture.OpenDatabase())
        using (var sql = db.CreateCommand())
        {
            sql.CommandText = "SELECT state FROM alarm_events WHERE tag_id='set'";
            Assert.Equal("active_unack", sql.ExecuteScalar());
        }
    }

    [Fact, Trait("Gate", "Gate-2")]
    public async Task UnstableSymbolsChangingV3ThenNextCycleV4RecoveryAdmitsSamplesAndRejectsLateVersions()
    {
        using var fixture = new SampleProject();
        var fake = new FakeAds();
        await using var app = AdsApp(fixture, fake);
        var session = Session(app);
        var device = await SeedAds(session);
        Assert.Equal("connected", (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads").State);

        // An unstable cycle publishes SymbolsChanging(v2) then SymbolsChanging(v3) and ends without
        // SymbolsReloaded / Batch / Completed, so the device stops being online.
        var start = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 1000;
        var invalidated = device.TagIds
            .Select(id => new TagRuntimeValue(id, HmiJson.Null, "bad", start)).ToArray();
        await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsChanging(start, invalidated)
            { CycleStartedMs = start, CycleSymbolVersion = 2 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsChanging(start + 1, invalidated)
            { CycleStartedMs = start, CycleSymbolVersion = 3 }, Ct);
        var stalled = (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads");
        Assert.NotEqual("connected", stalled.State);
        Assert.Equal(3u, stalled.SymbolVersion);
        Assert.Equal("bad", (await session.CaptureAsync(true)).Values![Setpoint].Quality);

        // Next cycle: the PLC recovers at v4 and the poller publishes SymbolsChanging(v4) before the batch.
        var next = start + 10;
        await session.ApplyAdsAsync(device, new AdsPollEvent.Attempt(next, false)
            { CycleStartedMs = next, CycleSymbolVersion = null }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.SymbolsChanging(next + 1, invalidated)
            { CycleStartedMs = next, CycleSymbolVersion = 4 }, Ct);
        var recovered = new[]
        {
            new TagRuntimeValue(Trip, ToJson(false), "good", next + 2),
            new TagRuntimeValue(Interlock, ToJson(false), "good", next + 2),
            new TagRuntimeValue(Status, ToJson(false), "good", next + 2),
            new TagRuntimeValue(Setpoint, ToJson(40), "good", next + 2),
        };
        await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(next + 2, 0, 1, recovered, [], true)
            { CycleStartedMs = next, CycleSymbolVersion = 4 }, Ct);
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(next + 3, true, AdsStateKind.Run, 4, 4, 1, 1, [])
            { CycleStartedMs = next, CycleSymbolVersion = 4 }, Ct);

        var online = (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads");
        Assert.Equal("connected", online.State);
        Assert.Equal(4u, online.SymbolVersion);
        var v4 = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("good", v4.Quality);
        Assert.Equal(40, v4.Value.GetInt32());
        fake.SymbolVersion = 4;
        Assert.True((await Write(session, Set())).Ok);

        // Late v1/v2/v3 samples must still be rejected after v4 was accepted.
        var lateAt = next + 10;
        foreach (var version in new uint[] { 1, 2, 3 })
        {
            await session.ApplyAdsAsync(device, new AdsPollEvent.Batch(lateAt + version, 0, 1,
                [new TagRuntimeValue(Setpoint, ToJson(99), "good", lateAt + version)], [], true)
                { CycleStartedMs = next, CycleSymbolVersion = version }, Ct);
        }
        var afterLate = (await session.CaptureAsync(true)).Values![Setpoint];
        Assert.Equal("good", afterLate.Quality);
        Assert.Equal(20, afterLate.Value.GetInt32());
        Assert.Equal("connected", (await session.DeviceStatusAsync(Ct)).Devices.Single(d => d.DeviceId == "ads").State);
    }

    private static CancellationTokenSource Deadline()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        source.CancelAfter(TimeSpan.FromSeconds(12));
        return source;
    }

    private static async Task<WriteCommand> Confirm(ProjectSession session, WriteCommand command)
    {
        var project = (await session.CaptureAsync()).Project;
        return command with
        {
            ClientCommandId = Guid.NewGuid().ToString("N"),
            ExpectedTagsEtag = $"\"{project.Tags.Etag}\"",
            ExpectedScreenRevision = command.ScreenId is { } id ? project.Screens.GetValueOrDefault(id)?.Data.Revision : null
        };
    }

    private static Task<WriteResult> Submit(ProjectSession session, WriteCommand confirmed) =>
        session.WriteAsync(confirmed, "loopback", null, Operator, Ct);

    private static async Task<WriteResult> Write(ProjectSession session, WriteCommand command) =>
        await Submit(session, await Confirm(session, command));

    private static ModbusAddress Register() => new("holdingRegister", 7, WriteFunc: "fc06") { RawType = "uint16" };

    private static ProjectSession Session(WebApplication app) => app.Services.GetRequiredService<ProjectSession>();

    private static async Task<IReadOnlyList<AuditEntry>> Audit(WebApplication app) =>
        (await app.Services.GetRequiredService<IAuditReader>().QueryAsync(new(), Ct)).Items;

    // Direct session tests feed real polling events without starting hosted services.
    // The HTTP tests start only a loopback Modbus device. No test opens an ADS router.
    private static WebApplication AdsApp(SampleProject fixture, FakeAds fake, bool enabled = true, bool allowed = true,
        int timeoutMs = 5000, ModbusLoopbackPeer? peer = null, Func<TagCatalog, TagCatalog>? configure = null)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        var tags = catalog.Tags.Select(tag => tag.Id == "temperature" ? tag : tag with
        {
            DeviceId = "ads",
            AllowWrite = tag.Access is "rw" or "wo" ? true : null,
            Address = new(Ads: new("GVL." + tag.Id, "BOOL")),
            Interlocks = tag.Id == Close ? [Trip] : null
        }).ToList();
        tags.Add(new(Trip, Trip, "bool", "ro", "ads", Address: new(Ads: new("GVL.trip", "BOOL"))));
        tags.Add(new(Setpoint, Setpoint, "int16", "rw", "ads", Address: new(Ads: new("GVL.set", "INT")),
            WriteLimits: new(0, 100, 10), AllowWrite: true));
        if (peer is not null)
        {
            catalog = catalog with
            {
                Devices = [.. catalog.Devices, new("mb", "modbus-tcp", true,
                    Modbus: new(9, peer.Endpoint.Address.ToString(), peer.Endpoint.Port))]
            };
            tags.Add(new("other", "Other", "uint16", "rw", "mb",
                Address: new(Modbus: Register() with { Offset = 1 }), WriteLimits: new(0, 100), AllowWrite: true));
        }
        var configured = catalog with
        {
            Devices = [.. catalog.Devices, new("ads", "beckhoff-ads", enabled,
                Ads: new("1.2.3.4.5.6", 31001, TimeoutMs: timeoutMs))],
            Tags = tags
        };
        fixture.Save("tags.json", configure?.Invoke(configured) ?? configured);
        fixture.Edit("project.json", json => json["dataSourceMode"] = "live");
        if (configure is null) Assert.True(fixture.Load().Report.Valid);
        return HmiApplication.Build([.. fixture.ServerArgs("dev"), "--HMI_ALLOW_LIVE_CONTROL=true",
            "--HMI_ADS_TARGETS=" + (allowed ? AdsTarget : ""), "--HMI_MODBUS_TCP_TARGETS=" + peer?.Target],
            services => services.AddSingleton<IAdsWriteClientFactory>(fake));
    }

    private static async Task<AdsPollingDevice> SeedAds(ProjectSession session)
    {
        Assert.True(session.AdsChanges.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        await AdsReading(session, device, Value(Trip, false, "good"), Value(Interlock, false, "good"),
            Value(Status, false, "good"), new(Setpoint, ToJson(10), "good", 1));
        await session.ApplyAdsAsync(device, new AdsPollEvent.Completed(1, true, AdsStateKind.Run, 1, 4, 1, 1, []), Ct);
        return device;
    }

    private static Task<bool> AdsReading(ProjectSession session, AdsPollingDevice device, params TagRuntimeValue[] values) =>
        session.ApplyAdsAsync(device, new AdsPollEvent.Batch(1, 0, 1, values, [], true), Ct);

    private static WebApplication ModbusApp(SampleProject fixture, ModbusLoopbackPeer peer, ModbusAddress address,
        bool unlocked = true, bool allowed = true, string? dataType = null, bool? grant = true,
        Func<TagCatalog, TagCatalog>? configure = null)
    {
        var catalog = fixture.Snapshot().Tags.Data;
        var configured = catalog with
        {
            Devices = [.. catalog.Devices, new("mb", "modbus-tcp", true, 60_000,
                Modbus: new(9, peer.Endpoint.Address.ToString(), peer.Endpoint.Port))],
            Tags = [.. catalog.Tags, new(Setpoint, Setpoint, dataType ?? (address.RawType is null ? "bool" : "float64"), "rw", "mb",
                Address: new(Modbus: address), AllowWrite: grant, WriteLimits: address.RawType is null ? null :
                    new(decimal.MinValue, decimal.MaxValue))]
        };
        fixture.Save("tags.json", configure?.Invoke(configured) ?? configured);
        fixture.Edit("project.json", json => json["dataSourceMode"] = "live");
        var options = fixture.ServerArgs("dev").ToList();
        options.Add("--HMI_MODBUS_TCP_TARGETS=" + (allowed ? peer.Target : ""));
        if (unlocked) options.Add("--HMI_ALLOW_LIVE_CONTROL=true");
        return HmiApplication.Build(options.ToArray(), services => services.AddSingleton<IAdsWriteClientFactory>(new FakeAds()));
    }

    private static async Task<ModbusPollingDevice> SeedModbus(ProjectSession session, string id = Setpoint)
    {
        Assert.True(session.ModbusChanges.TryRead(out var plan));
        var device = Assert.Single(plan.Devices);
        var block = Assert.Single(device.Blocks);
        var sample = new TagRuntimeValue(id, block.IsBitArea ? ToJson(false) : ToJson(10), "good", 1);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Block(1, block, [sample], [], true), Ct);
        await session.ApplyModbusAsync(device, new ModbusPollEvent.Completed(1, true, null), Ct);
        return device;
    }

    private sealed class FakeAds : IAdsWriteClientFactory
    {
        public List<string> Events { get; } = [];
        public TaskCompletionSource Disposed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public AdsStateKind State { get; set; } = AdsStateKind.Run;
        public uint SymbolVersion { get; set; } = 1;
        public byte[]? Response { get; set; }
        public Func<CancellationToken, Task>? OnHandle { get; set; }
        public Func<CancellationToken, Task>? OnSend { get; set; }
        public Func<CancellationToken, Task>? OnRead { get; set; }
        public IAdsWriteClient Create() => new Client(this);

        private sealed class Client(FakeAds owner) : IAdsWriteClient
        {
            private ReadOnlyMemory<byte> _data;

            public Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
            {
                owner.Events.Add("connect");
                Assert.Equal(AdsTarget, endpoint.ToString());
                return Task.CompletedTask;
            }

            public Task<AdsStateKind> ReadStateAsync(CancellationToken ct)
            {
                owner.Events.Add("state");
                return Task.FromResult(owner.State);
            }

            public Task<uint> ReadSymbolVersionAsync(CancellationToken ct) => Task.FromResult(owner.SymbolVersion);

            public async Task<uint> CreateVariableHandleAsync(string symbolPath, CancellationToken ct)
            {
                owner.Events.Add("handle:" + symbolPath);
                if (owner.OnHandle is not null) await owner.OnHandle(ct);
                return 17;
            }

            public Task CheckSymbolAsync(string symbolPath, AdsTypeMapping type, int byteLength, CancellationToken ct)
            {
                owner.Events.Add($"check:{type.NormalizedRawType}:{byteLength}");
                return Task.CompletedTask;
            }

            public Task WriteAsync(uint handle, ReadOnlyMemory<byte> data, CancellationToken ct)
            {
                owner.Events.Add($"send:{handle}:{Convert.ToHexString(data.Span)}");
                _data = data;
                return owner.OnSend?.Invoke(ct) ?? Task.CompletedTask;
            }

            public async Task<ReadOnlyMemory<byte>> ReadAsync(uint handle, int byteLength, CancellationToken ct)
            {
                owner.Events.Add($"read:{handle}:{byteLength}");
                if (owner.OnRead is not null) await owner.OnRead(ct);
                return owner.Response ?? _data;
            }

            public Task ReleaseVariableHandleAsync(uint handle, CancellationToken ct)
            {
                owner.Events.Add($"release:{handle}");
                return Task.CompletedTask;
            }

            public ValueTask DisposeAsync()
            {
                owner.Events.Add("dispose");
                owner.Disposed.TrySetResult();
                return ValueTask.CompletedTask;
            }
        }
    }
}
