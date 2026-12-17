using System.Buffers.Binary;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Hmi.Runtime;
using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class AdsPollerTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void ReadOnlyClientContractsAndImplementationExposeZeroWriteMethods()
    {
        var expectedInterfaceMethods = new[]
        {
            nameof(IAdsReadOnlyClient.ConnectAsync),
            nameof(IAdsReadOnlyClient.ReadStateAsync),
            nameof(IAdsReadOnlyClient.LoadSymbolsAsync),
            nameof(IAdsReadOnlyClient.CreateVariableHandlesAsync),
            nameof(IAdsReadOnlyClient.ReleaseVariableHandlesAsync),
            nameof(IAdsReadOnlyClient.SumHandleReadAsync),
        };

        var interfaceMethods = typeof(IAdsReadOnlyClient)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Select(m => m.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();
        Assert.Equal(expectedInterfaceMethods.OrderBy(n => n, StringComparer.Ordinal).ToArray(), interfaceMethods);

        var forbiddenKeywords = new[] { "Write", "SetValue", "WriteControl", "SumWrite", "Mutate", "ChangeState" };

        var adsTypes = typeof(IAdsReadOnlyClient).Assembly
            .GetTypes()
            .Where(t => string.Equals(t.Namespace, "Hmi.Runtime.Ads", StringComparison.Ordinal))
            .ToArray();
        Assert.NotEmpty(adsTypes);

        foreach (var type in adsTypes)
        {
            var methods = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly);
            foreach (var method in methods)
            {
                foreach (var keyword in forbiddenKeywords)
                {
                    Assert.DoesNotContain(keyword, method.Name, StringComparison.OrdinalIgnoreCase);
                }
            }
        }

        // TwinCatAdsReadOnlyClient must expose only the IAdsReadOnlyClient + DisposeAsync surface publicly.
        var publicImplMethods = typeof(TwinCatAdsReadOnlyClient)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Select(m => m.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();
        var expectedImplMethods = expectedInterfaceMethods
            .Append(nameof(IAsyncDisposable.DisposeAsync))
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();
        Assert.Equal(expectedImplMethods, publicImplMethods);
    }

    [Fact]
    public async Task TwinCatClientGuardsUnconnectedAndDisposedCallsWithoutTouchingRouter()
    {
        await using var client = new TwinCatAdsReadOnlyClient();

        var stateEx = await Assert.ThrowsAsync<AdsClientException>(() => client.ReadStateAsync(Ct));
        Assert.Equal("HMI_ADS_NOT_CONNECTED", stateEx.Code);

        var symEx = await Assert.ThrowsAsync<AdsClientException>(() => client.LoadSymbolsAsync(Ct));
        Assert.Equal("HMI_ADS_NOT_CONNECTED", symEx.Code);

        var createEx = await Assert.ThrowsAsync<AdsClientException>(() => client.CreateVariableHandlesAsync(["GVL.X"], Ct));
        Assert.Equal("HMI_ADS_NOT_CONNECTED", createEx.Code);

        var sumEx = await Assert.ThrowsAsync<AdsClientException>(() => client.SumHandleReadAsync([new AdsHandleReadRequest(1, 4)], Ct));
        Assert.Equal("HMI_ADS_NOT_CONNECTED", sumEx.Code);

        // Release before connect is a safe no-op
        await client.ReleaseVariableHandlesAsync([1u, 2u], Ct);
        await client.ReleaseVariableHandlesAsync([], Ct);

        // Dispose is idempotent and blocks subsequent calls
        await client.DisposeAsync();
        await client.DisposeAsync();

        await Assert.ThrowsAsync<ObjectDisposedException>(() =>
            client.ConnectAsync(new AdsEndpoint("local", 851), TimeSpan.FromSeconds(1), Ct));
        await Assert.ThrowsAsync<ObjectDisposedException>(() => client.ReadStateAsync(Ct));
    }

    [Fact]
    public async Task TwinCatClientConcurrentDisposeAsyncIsIdempotentAndBlocksSubsequentCalls()
    {
        var client = new TwinCatAdsReadOnlyClient();
        var tasks = Enumerable.Range(0, 32).Select(_ => Task.Run(async () =>
        {
            await client.DisposeAsync();
            await client.DisposeAsync();
        }, Ct)).ToArray();
        await Task.WhenAll(tasks);
        await client.DisposeAsync();
        await client.ReleaseVariableHandlesAsync([1u, 2u], Ct);

        await Assert.ThrowsAsync<ObjectDisposedException>(() => client.ReadStateAsync(Ct));
        await Assert.ThrowsAsync<ObjectDisposedException>(() => client.LoadSymbolsAsync(Ct));
        await Assert.ThrowsAsync<ObjectDisposedException>(() =>
            client.ConnectAsync(new AdsEndpoint("local", 851), TimeSpan.FromSeconds(1), Ct));
    }

    [Fact]
    public void PollingPlanEvaluatesAllowlistModesValidationAndContinuingTags()
    {
        var tags = new[]
        {
            MakeAdsTag("t_ok", "ads1", "GVL.Temp", "LREAL", "float64"),
            MakeAdsTag("t_wo", "ads1", "GVL.Cmd", "BOOL", "bool", access: "wo"),
            MakeAdsTag("t_lint", "ads1", "GVL.Bad64", "LINT", "int32"),
            MakeAdsTag("t_mismatch", "ads1", "GVL.IntAsFloat", "INT", "float32"),
            new TagDefinition("t_mixed", "Mixed", "float32", "ro", "ads1",
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", 0), Ads: new AdsAddress("GVL.Mix", "REAL"))),
            new TagDefinition("t_mb", "ModbusTag", "uint16", "ro", "mb1",
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", 0)))
        };

        var adsDevice = new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 250,
            Ads: new AdsDevice("192.168.10.20.1.1", 851, TimeoutMs: 1500, ReadBatchSize: 100));
        var disabledAds = new DeviceDefinition("ads_off", "beckhoff-ads", false,
            Ads: new AdsDevice("local", 851));
        var mbDevice = new DeviceDefinition("mb1", "modbus-tcp", true,
            Modbus: new ModbusDevice(1, "127.0.0.1", 502));

        // 1. Empty allowlist blocks ADS device with explicit unconfigured-env message; non-ADS ignored
        var liveSnapshot = MakeSnapshot("live", [adsDevice, disabledAds, mbDevice], tags);
        var blockedEmpty = new AdsPollingPlan(liveSnapshot, new AdsTargets(null));
        Assert.Empty(blockedEmpty.Devices);
        Assert.Equal(2, blockedEmpty.Snapshot().Devices.Count);
        var blockedDev = Assert.Single(blockedEmpty.Snapshot().Devices, d => d.DeviceId == "ads1");
        Assert.Equal("blocked", blockedDev.State);
        Assert.Contains("HMI_ADS_TARGETS", blockedDev.Message);
        Assert.Contains(blockedDev.Issues, i => i.Code == "HMI_ADS_TARGET_BLOCKED");
        Assert.Equal("disabled", Assert.Single(blockedEmpty.Snapshot().Devices, d => d.DeviceId == "ads_off").State);

        // 2. Non-matching allowlist still blocks
        var blockedOther = new AdsPollingPlan(liveSnapshot, new AdsTargets("local:851"));
        Assert.Empty(blockedOther.Devices);
        Assert.Equal("blocked", Assert.Single(blockedOther.Snapshot().Devices, d => d.DeviceId == "ads1").State);

        // 3. Simulator mode reports simulated and schedules no ADS polling
        var simPlan = new AdsPollingPlan(MakeSnapshot("simulator", [adsDevice], tags), new AdsTargets("192.168.10.20.1.1:851"));
        Assert.Empty(simPlan.Devices);
        Assert.Equal("simulated", Assert.Single(simPlan.Snapshot().Devices).State);

        // 4. Allowed target compiles only readable valid ADS tags and records issues for invalid ones
        var allowedTargets = new AdsTargets("192.168.10.20.1.1:851");
        var plan1 = new AdsPollingPlan(liveSnapshot, allowedTargets);
        var polling = Assert.Single(plan1.Devices);
        Assert.Equal("ads1", polling.Id);
        Assert.Equal(100, polling.ReadBatchSize);
        Assert.Equal(TimeSpan.FromMilliseconds(250), polling.Interval);
        Assert.Equal(TimeSpan.FromMilliseconds(1500), polling.Timeout);
        Assert.Equal(["t_ok"], polling.TagIds);
        var initialIssues = Assert.Single(plan1.Snapshot().Devices, d => d.DeviceId == "ads1").Issues;
        Assert.Contains(initialIssues, i => i.Code == "HMI_ADS_UNSUPPORTED_TYPE" && i.TagId == "t_lint");
        Assert.Contains(initialIssues, i => i.Code == "HMI_ADS_TYPE_MISMATCH" && i.TagId == "t_mismatch");
        Assert.Contains(initialIssues, i => i.Code == "HMI_ADS_MIXED_ADDRESS" && i.TagId == "t_mixed");

        // 5. ContinuingTags preserves matching source across plan reloads and drops changed symbol paths
        var plan2Same = new AdsPollingPlan(liveSnapshot, allowedTargets, plan1);
        Assert.Equal(["t_ok"], plan2Same.ContinuingTags(plan1).Select(t => t.Id).ToArray());

        var changedTags = tags.Select(t => t.Id == "t_ok"
            ? MakeAdsTag("t_ok", "ads1", "GVL.TempRenamed", "LREAL", "float64")
            : t).ToArray();
        var plan3Changed = new AdsPollingPlan(MakeSnapshot("live", [adsDevice], changedTags), allowedTargets, plan1);
        Assert.Empty(plan3Changed.ContinuingTags(plan1));
    }

    [Theory]
    [InlineData(AdsStateKind.Stop)]
    [InlineData(AdsStateKind.Config)]
    [InlineData(AdsStateKind.Error)]
    public async Task RunToStoppedStateToRunImmediatelyInvalidatesAllTagsWithoutReadingHandles(AdsStateKind stoppedState)
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var tagTemp = MakeAdsTag("t_temp", "ads1", "GVL.Temp", "REAL", "float32");
        var tagFlag = MakeAdsTag("t_flag", "ads1", "GVL.Flag", "BOOL", "bool");
        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851))],
            [tagTemp, tagFlag]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        fake.SetSymbol("GVL.Temp", FloatBytes(42.5f));
        fake.SetSymbol("GVL.Flag", [1]);
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, (short)AdsStateKind.Run, 0, SymbolVersion: 1);

        var factory = new FakeAdsClientFactory(() => fake);
        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();

        var run = new AdsPoller(factory, clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            // Cycle 1: PLC Run -> handles created, values published as good
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            var c1 = await Next<AdsPollEvent.Completed>(events, ct);
            Assert.True(c1.HasGood);
            Assert.Equal(2, c1.ActiveHandleCount);
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);
            Assert.Equal(1, fake.SumReadCalls);

            var tempRun1 = store.Get("t_temp")!;
            Assert.Equal("good", tempRun1.Quality);
            Assert.Equal(42.5f, tempRun1.Value.GetSingle());
            var continuityBeforeStop = tempRun1.ContinuityId;
            Assert.NotNull(continuityBeforeStop);

            // Switch PLC to Stop/Config/Error while fake client STILL has cached handle values ready
            fake.State = new AdsDeviceStateInfo(stoppedState, (short)stoppedState, 0, SymbolVersion: null);
            var sumReadsBeforeStop = fake.SumReadCalls;
            var releasesBeforeStop = fake.ReleasedHandles.Count;

            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            var stopped = await Next<AdsPollEvent.PlcStopped>(events, ct);
            Assert.Equal(stoppedState, stopped.AdsState);
            Assert.Equal(2, stopped.InvalidatedValues.Count);
            Assert.All(stopped.InvalidatedValues, v =>
            {
                Assert.Equal("bad", v.Quality);
                Assert.Equal(JsonValueKind.Null, v.Value.ValueKind);
            });

            // Red line: SumHandleReadAsync must NOT be called when PLC is not Run, and active handles must be released
            Assert.Equal(sumReadsBeforeStop, fake.SumReadCalls);
            Assert.Equal(releasesBeforeStop + 2, fake.ReleasedHandles.Count);

            var devStopped = Assert.Single(plan.Snapshot().Devices);
            Assert.Equal("plc_stopped", devStopped.State);
            Assert.Equal(stoppedState.ToString(), devStopped.AdsState);
            Assert.Equal(0, devStopped.ActiveHandleCount);
            Assert.Contains(devStopped.Issues, i => i.Code == "HMI_ADS_PLC_STOPPED");

            // InMemoryTagStore must immediately show bad + null continuity (trend break)
            Assert.Equal("bad", store.Get("t_temp")!.Quality);
            Assert.Null(store.Get("t_temp")!.ContinuityId);
            Assert.Equal("bad", store.Get("t_flag")!.Quality);

            // Cycle 3: PLC returns to Run -> fresh handles created, good values restored with a NEW ContinuityId
            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, (short)AdsStateKind.Run, 0, SymbolVersion: 2);
            fake.SetSymbol("GVL.Temp", FloatBytes(55.0f));

            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            var c3 = await Next<AdsPollEvent.Completed>(events, ct);
            Assert.True(c3.HasGood);
            Assert.Equal(2u, c3.SymbolVersion);
            Assert.Equal(2, c3.ActiveHandleCount);
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);

            var tempRecovered = store.Get("t_temp")!;
            Assert.Equal("good", tempRecovered.Quality);
            Assert.Equal(55.0f, tempRecovered.Value.GetSingle());
            Assert.NotNull(tempRecovered.ContinuityId);
            Assert.True(tempRecovered.ContinuityId > continuityBeforeStop);

            // Wait until poller parks at interval delay before cancelling so teardown releases handles
            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }

        // Finally block released all active handles and disposed the client
        Assert.Equal(1, fake.DisposeCount);
        Assert.Empty(fake.OpenHandles);
    }

    [Fact]
    public async Task SymbolVersionChangeRebuildsHandlesAndIsolatesDeletedSymbol()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851))],
            [
                MakeAdsTag("t_a", "ads1", "GVL.A", "INT", "int16"),
                MakeAdsTag("t_b", "ads1", "GVL.B", "INT", "int16"),
            ]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        fake.SetSymbol("GVL.A", Int16Bytes(10));
        fake.SetSymbol("GVL.B", Int16Bytes(20));
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            // Cycle 1: both good
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal(10, store.Get("t_a")!.Value.GetInt32());
            Assert.Equal(20, store.Get("t_b")!.Value.GetInt32());

            // Online download: SymbolVersion 1 -> 2, GVL.B removed, GVL.A updated to 99
            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 2);
            fake.RemoveSymbol("GVL.B");
            fake.SetSymbol("GVL.A", Int16Bytes(99));

            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            var reloaded = await Next<AdsPollEvent.SymbolsReloaded>(events, ct);
            Assert.Equal(1u, reloaded.PreviousSymbolVersion);
            Assert.Equal(2u, reloaded.CurrentSymbolVersion);
            Assert.Equal(1, reloaded.ActiveHandleCount);
            Assert.Single(reloaded.MissingSymbolIssues, i => i.TagId == "t_b" && i.Code == "HMI_ADS_SYMBOL_UNAVAILABLE");
            Assert.Single(reloaded.InvalidatedValues, v => v.Id == "t_b" && v.Quality == "bad");

            await Next<AdsPollEvent.Batch>(events, ct);
            var completed = await Next<AdsPollEvent.Completed>(events, ct);
            Assert.True(completed.HasGood);
            Assert.Equal(1, completed.ActiveHandleCount);

            // GVL.A continues refreshing normally while GVL.B is isolated as bad
            Assert.Equal("good", store.Get("t_a")!.Quality);
            Assert.Equal(99, store.Get("t_a")!.Value.GetInt32());
            Assert.Equal("bad", store.Get("t_b")!.Quality);
            Assert.Equal(JsonValueKind.Null, store.Get("t_b")!.Value.ValueKind);

            var status = Assert.Single(plan.Snapshot().Devices);
            Assert.Equal("partial", status.State);
            Assert.Equal(2u, status.SymbolVersion);
            Assert.Contains(status.Issues, i => i.TagId == "t_b" && i.Code == "HMI_ADS_SYMBOL_UNAVAILABLE");

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }

        Assert.Empty(fake.OpenHandles);
    }

    [Fact]
    public async Task SinglePointInvalidSizeRebuildsOnceIsolatesFailingTagAndRecoversAfterSymbolVersionChange()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851))],
            [
                MakeAdsTag("t_ok", "ads1", "GVL.Ok", "DINT", "int32"),
                MakeAdsTag("t_resized", "ads1", "GVL.Resized", "REAL", "float32"),
            ]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        fake.SetSymbol("GVL.Ok", Int32Bytes(100));
        fake.SetSymbol("GVL.Resized", FloatBytes(1.5f));
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            // Cycle 1: normal
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal(1, fake.CreateHandlesCalls);

            // Inject persistent DeviceInvalidSize on GVL.Resized without SymbolVersion bump
            fake.SetReadError("GVL.Resized", AdsErrorCodes.DeviceInvalidSize);
            fake.SetSymbol("GVL.Ok", Int32Bytes(200));

            // Cycle 2: fails read -> triggers ONE rebuild -> retries read -> still fails -> isolated as bad while t_ok stays good
            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct); // initial read seeing DeviceInvalidSize
            await Next<AdsPollEvent.SymbolsReloaded>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct); // retry read after rebuild
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal(2, fake.CreateHandlesCalls);
            Assert.Equal("good", store.Get("t_ok")!.Quality);
            Assert.Equal(200, store.Get("t_ok")!.Value.GetInt32());
            Assert.Equal("bad", store.Get("t_resized")!.Quality);
            Assert.Equal("partial", Assert.Single(plan.Snapshot().Devices).State);

            // Cycle 3: same persistent DeviceInvalidSize must NOT trigger a rebuild storm
            fake.SetSymbol("GVL.Ok", Int32Bytes(300));
            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal(2, fake.CreateHandlesCalls);
            Assert.Equal(300, store.Get("t_ok")!.Value.GetInt32());
            Assert.Equal("bad", store.Get("t_resized")!.Quality);

            // Cycle 4: SymbolVersion changes and PLC fixes variable size -> recovers automatically
            fake.ClearReadError("GVL.Resized");
            fake.SetSymbol("GVL.Resized", FloatBytes(9.25f));
            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 2);

            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.SymbolsReloaded>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);
            Assert.Equal("good", store.Get("t_resized")!.Quality);
            Assert.Equal(9.25f, store.Get("t_resized")!.Value.GetSingle());

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }
    }

    [Fact]
    public async Task SinglePointHandleNotFoundRebuildsRecoversOrIsolatesAndPrunesStaleBatchIssuesWhenBatchCountShrinks()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        // ReadBatchSize = 2 with 3 tags => Batch 0 (t0, t1), Batch 1 (t2).
        // When t0 is deleted and t2 recovers from NaN, batchCount shrinks from 2 to 1 and stale _batchIssues[1] must be pruned!
        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851, ReadBatchSize: 2))],
            [
                MakeAdsTag("t0", "ads1", "GVL.T0", "REAL", "float32"),
                MakeAdsTag("t1", "ads1", "GVL.T1", "REAL", "float32"),
                MakeAdsTag("t2", "ads1", "GVL.T2", "REAL", "float32"),
            ]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        fake.SetSymbol("GVL.T0", FloatBytes(1.0f));
        fake.SetSymbol("GVL.T1", FloatBytes(2.0f));
        fake.SetSymbol("GVL.T2", FloatBytes(3.0f));
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            // Cycle 1: all good across 2 batches
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);

            // Cycle 2: t0 handle invalidated & removed from PLC; t2 returns NaN in Batch 1
            fake.SetReadError("GVL.T0", AdsErrorCodes.DeviceSymbolNotFound);
            fake.RemoveSymbol("GVL.T0");
            fake.SetSymbol("GVL.T2", FloatBytes(float.NaN));

            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct); // Batch 0 (t0 bad, t1 good)
            await Next<AdsPollEvent.Batch>(events, ct); // Batch 1 (t2 NaN decode error)
            await Next<AdsPollEvent.SymbolsReloaded>(events, ct); // Rebuild drops t0; readablePoints shrinks from 3 to 2 (1 batch)
            await Next<AdsPollEvent.Completed>(events, ct);

            var statusAfterCycle2 = Assert.Single(plan.Snapshot().Devices);
            Assert.Equal("partial", statusAfterCycle2.State);
            Assert.Contains(statusAfterCycle2.Issues, i => i.TagId == "t0" && i.Code == "HMI_ADS_SYMBOL_UNAVAILABLE");
            Assert.Contains(statusAfterCycle2.Issues, i => i.TagId == "t2" && i.Code == "HMI_ADS_NONFINITE_VALUE");

            // Cycle 3: t2 recovers to finite 30.0f inside the ONLY remaining batch (Batch 0)
            fake.SetSymbol("GVL.T2", FloatBytes(30.0f));
            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            var b3 = await Next<AdsPollEvent.Batch>(events, ct);
            Assert.Equal(1, b3.BatchCount);
            await Next<AdsPollEvent.Completed>(events, ct);

            // Stale Batch 1 issue for t2 MUST be pruned; only t0's missing-symbol handle issue remains
            var statusAfterCycle3 = Assert.Single(plan.Snapshot().Devices);
            Assert.Equal("good", store.Get("t2")!.Quality);
            Assert.Equal(30.0f, store.Get("t2")!.Value.GetSingle());
            var remainingIssue = Assert.Single(statusAfterCycle3.Issues);
            Assert.Equal("t0", remainingIssue.TagId);
            Assert.Equal("HMI_ADS_SYMBOL_UNAVAILABLE", remainingIssue.Code);

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }
    }

    [Fact]
    public async Task OverallSumReadInvalidationAbortsAndRetriesAfterHandleRebuild()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851))],
            [MakeAdsTag("t1", "ads1", "GVL.Val", "DINT", "int32")]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        fake.SetSymbol("GVL.Val", Int32Bytes(777));
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
        fake.NextOverallSumReadError = AdsErrorCodes.DeviceSymbolVersionInvalid;

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.SymbolsReloaded>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            var completed = await Next<AdsPollEvent.Completed>(events, ct);

            Assert.True(completed.HasGood);
            Assert.Equal(2, fake.CreateHandlesCalls);
            Assert.Equal("good", store.Get("t1")!.Quality);
            Assert.Equal(777, store.Get("t1")!.Value.GetInt32());
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }
    }

    [Fact]
    public async Task ReadsFiveThousandTagsInTwentyBatchesOf250AndReleasesAllHandlesOnShutdown()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        const int totalTags = 5000;
        var tags = new List<TagDefinition>(totalTags);
        var fake = new FakeAdsReadOnlyClient();

        for (var i = 0; i < totalTags; i++)
        {
            var path = $"GVL_Bench.Var_{i:D4}";
            var id = $"tag_{i:D4}";
            switch (i % 6)
            {
                case 0:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "BOOL", "bool"));
                    fake.SetSymbol(path, [(byte)(i % 2)]);
                    break;
                case 1:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "INT", "int16"));
                    fake.SetSymbol(path, Int16Bytes((short)(i - 2500)));
                    break;
                case 2:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "DINT", "int32"));
                    fake.SetSymbol(path, Int32Bytes(i * 10));
                    break;
                case 3:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "REAL", "float32"));
                    fake.SetSymbol(path, FloatBytes(i * 0.5f));
                    break;
                case 4:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "LREAL", "float64"));
                    fake.SetSymbol(path, DoubleBytes(i * 1.25));
                    break;
                default:
                    tags.Add(MakeAdsTag(id, "ads_bench", path, "STRING(16)", "string", stringLength: 16));
                    var strBuf = new byte[17];
                    Encoding.ASCII.GetBytes($"V{i:D4}").CopyTo(strBuf, 0);
                    fake.SetSymbol(path, strBuf);
                    break;
            }
        }

        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 7);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads_bench", "beckhoff-ads", true, PollIntervalMs: 500, Ads: new AdsDevice("local", 851))],
            tags);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        Assert.Equal(AdsPollingPlan.DefaultReadBatchSize, device.ReadBatchSize);
        Assert.Equal(20, device.BatchCount);

        var store = new InMemoryTagStore();
        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();

        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            await Next<AdsPollEvent.Attempt>(events, ct);

            for (var batchIndex = 0; batchIndex < 20; batchIndex++)
            {
                var batch = await Next<AdsPollEvent.Batch>(events, ct);
                Assert.Equal(batchIndex, batch.BatchIndex);
                Assert.Equal(20, batch.BatchCount);
                Assert.Equal(250, batch.Values.Count);
                Assert.Empty(batch.Issues);
                Assert.True(batch.HasGood);
            }

            var completed = await Next<AdsPollEvent.Completed>(events, ct);
            Assert.True(completed.HasGood);
            Assert.Equal(5000, completed.ActiveHandleCount);
            Assert.Equal(20, completed.BatchCount);
            Assert.Equal(7u, completed.SymbolVersion);

            Assert.Equal(20, fake.CreateHandlesCalls);
            Assert.All(fake.CreateBatchSizes, size => Assert.Equal(250, size));
            Assert.Equal(20, fake.SumReadCalls);
            Assert.All(fake.SumReadBatchSizes, size => Assert.Equal(250, size));

            // Spot-check decoded values across all 6 type categories
            var all = store.Snapshot();
            Assert.Equal(totalTags, all.Count);
            Assert.All(all.Values, v => Assert.Equal("good", v.Quality));
            Assert.False(all["tag_0000"].Value.GetBoolean());
            Assert.Equal(-2499, all["tag_0001"].Value.GetInt32());
            Assert.Equal(20, all["tag_0002"].Value.GetInt32());
            Assert.Equal(1.5f, all["tag_0003"].Value.GetSingle());
            Assert.Equal(5.0, all["tag_0004"].Value.GetDouble());
            Assert.Equal("V0005", all["tag_0005"].Value.GetString());
            Assert.Equal("V4997", all["tag_4997"].Value.GetString());

            var status = Assert.Single(plan.Snapshot().Devices);
            Assert.Equal("connected", status.State);
            Assert.Equal(5000, status.ActiveHandleCount);
            Assert.Equal(20, status.BatchCount);

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(500), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }

        Assert.Equal(20, fake.ReleaseBatchSizes.Count);
        Assert.Equal(5000, fake.ReleasedHandles.Count);
        Assert.Empty(fake.OpenHandles);
        Assert.Equal(1, fake.DisposeCount);
    }

    [Fact]
    public async Task DisconnectAndTimeoutApplyExponentialBackoffResetOnRecoveryAndReleaseInFinally()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 300, Ads: new AdsDevice("local", 851, TimeoutMs: 1000))],
            [MakeAdsTag("t1", "ads1", "GVL.X", "INT", "int16")]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var attemptNumber = 0;
        var createdClients = new List<FakeAdsReadOnlyClient>();
        var factory = new FakeAdsClientFactory(() =>
        {
            var current = ++attemptNumber;
            var client = new FakeAdsReadOnlyClient();
            client.SetSymbol("GVL.X", Int16Bytes(123));
            client.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
            if (current <= 7)
            {
                // First 7 attempts fail: attempt 1 hangs until timeout; attempts 2..7 throw AdsClientException
                if (current == 1)
                    client.HangConnect = true;
                else
                    client.ConnectException = new AdsClientException("HMI_ADS_CONNECT_FAILED", "Target unreachable", AdsErrorCodes.TargetMachineNotFound);
            }
            createdClients.Add(client);
            return client;
        });

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(factory, clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            var expectedBackoffs = new[] { 1, 2, 4, 8, 16, 30, 30 };
            for (var i = 0; i < expectedBackoffs.Length; i++)
            {
                var attempt = await Next<AdsPollEvent.Attempt>(events, ct);
                Assert.Equal(i > 0, attempt.Retry);

                var connectDeadline = await NextTimer(clock, TimeSpan.FromSeconds(1), ct);
                if (i == 0)
                    connectDeadline.Fire(); // Trigger 1s connect timeout

                var disconnected = await Next<AdsPollEvent.Disconnected>(events, ct);
                Assert.Equal(i == 0 ? "HMI_ADS_TIMEOUT" : "HMI_ADS_CONNECT_FAILED", disconnected.Code);
                Assert.Equal("bad", Assert.Single(disconnected.InvalidatedValues).Quality);
                Assert.Equal("disconnected", Assert.Single(plan.Snapshot().Devices).State);

                (await NextTimer(clock, TimeSpan.FromSeconds(expectedBackoffs[i]), ct)).Fire();
            }

            // Attempt 8 recovers -> Retry was true on this attempt, then resets backoff for next cycle
            var recoveryAttempt = await Next<AdsPollEvent.Attempt>(events, ct);
            Assert.True(recoveryAttempt.Retry);
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // Connect deadline
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // ReadState deadline
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // CreateHandles deadline
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // SumRead deadline

            await Next<AdsPollEvent.Batch>(events, ct);
            var completed = await Next<AdsPollEvent.Completed>(events, ct);
            Assert.True(completed.HasGood);
            Assert.Equal("connected", Assert.Single(plan.Snapshot().Devices).State);
            Assert.Equal(123, store.Get("t1")!.Value.GetInt32());

            // Next cycle uses normal PollIntervalMs (300ms) with Retry == false
            (await NextTimer(clock, TimeSpan.FromMilliseconds(300), ct)).Fire();
            var normalAttempt = await Next<AdsPollEvent.Attempt>(events, ct);
            Assert.False(normalAttempt.Retry);
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // ReadState deadline
            await NextTimer(clock, TimeSpan.FromSeconds(1), ct); // SumRead deadline
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);

            await NextTimer(clock, TimeSpan.FromMilliseconds(300), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }

        // Every created client was disposed, and the recovered client released its handles in finally
        Assert.Equal(8, createdClients.Count);
        Assert.All(createdClients, c => Assert.Equal(1, c.DisposeCount));
        Assert.Empty(createdClients[^1].OpenHandles);
        Assert.Single(createdClients[^1].ReleasedHandles);
    }

    [Fact]
    public async Task SharedSymbolPathDeduplicatesHandlesAndIsolatesPerTagInvalidSizeWithoutRebuildStorm()
    {
        using var deadline = TestDeadline();
        var ct = deadline.Token;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);

        var snapshot = MakeSnapshot("live",
            [new DeviceDefinition("ads1", "beckhoff-ads", true, PollIntervalMs: 200, Ads: new AdsDevice("local", 851))],
            [
                MakeAdsTag("t_short", "ads1", "GVL.Name", "STRING(16)", "string", stringLength: 16),
                MakeAdsTag("t_long", "ads1", "GVL.Name", "STRING(32)", "string", stringLength: 32),
            ]);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = Assert.Single(plan.Devices);
        var store = new InMemoryTagStore();

        var fake = new FakeAdsReadOnlyClient();
        var buf17 = new byte[17];
        Encoding.ASCII.GetBytes("PLC-01").CopyTo(buf17, 0);
        fake.SetSymbol("GVL.Name", buf17);
        fake.SetReadLengthError("GVL.Name", 33, AdsErrorCodes.DeviceInvalidSize);
        fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);

        var clock = new ControlledTime();
        var events = Channel.CreateUnbounded<AdsPollEvent>();
        var run = new AdsPoller(new FakeAdsClientFactory(() => fake), clock).RunAsync(device, (ev, _) =>
        {
            var changes = plan.Apply(device, ev);
            if (changes.Count > 0) store.Apply(changes);
            events.Writer.TryWrite(ev);
            return ValueTask.CompletedTask;
        }, stop.Token);

        try
        {
            // Cycle 1: 1 unique handle created for GVL.Name; t_short succeeds while t_long triggers one-shot rebuild
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.SymbolsReloaded>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);

            Assert.Equal(2, fake.CreateHandlesCalls);
            Assert.All(fake.CreateBatchSizes, size => Assert.Equal(1, size));
            Assert.Equal("good", store.Get("t_short")!.Quality);
            Assert.Equal("PLC-01", store.Get("t_short")!.Value.GetString());
            Assert.Equal("bad", store.Get("t_long")!.Quality);

            // Cycle 2: t_short succeeding must NOT clear t_long's one-shot rebuild guard -> zero extra rebuilds!
            (await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct)).Fire();
            await Next<AdsPollEvent.Attempt>(events, ct);
            await Next<AdsPollEvent.Batch>(events, ct);
            await Next<AdsPollEvent.Completed>(events, ct);

            Assert.Equal(2, fake.CreateHandlesCalls);
            Assert.Equal("good", store.Get("t_short")!.Quality);
            Assert.Equal("bad", store.Get("t_long")!.Quality);

            await NextIntervalTimer(clock, TimeSpan.FromMilliseconds(200), ct);
        }
        finally
        {
            await stop.CancelAsync();
            await AssertCanceledAsync(run, ct);
        }
    }

    private static TagDefinition MakeAdsTag(
        string id,
        string deviceId,
        string symbolPath,
        string rawType,
        string dataType,
        string access = "ro",
        int? stringLength = null) =>
        new(id, id, dataType, access, deviceId,
            Address: new TagAddress(Ads: new AdsAddress(symbolPath, rawType, stringLength)));

    private static ProjectSnapshot MakeSnapshot(
        string mode,
        IReadOnlyList<DeviceDefinition> devices,
        IReadOnlyList<TagDefinition> tags)
    {
        var project = new ProjectDefinition(HmiJson.SchemaVersion, "ads-test", "ADS Test", "main", "engineering-light", mode,
            [new("main", "Main", "screens/main.json")]);
        var catalog = new TagCatalog(HmiJson.SchemaVersion, devices, tags);
        return new ProjectSnapshot(
            "ads-test",
            new ProjectFile<ProjectDefinition>("project.json", project, JsonSerializer.SerializeToElement(project, HmiJson.Options), [], "p1"),
            new ProjectFile<TagCatalog>("tags.json", catalog, JsonSerializer.SerializeToElement(catalog, HmiJson.Options), [], "t1"),
            new ProjectFile<WidgetBundle>("widgets.json", SampleProject.Bundle, JsonSerializer.SerializeToElement(SampleProject.Bundle, HmiJson.Options), [], "w1"),
            new Dictionary<string, ProjectFile<ScreenDefinition>>(StringComparer.Ordinal));
    }

    private static byte[] Int16Bytes(short value)
    {
        var buf = new byte[2];
        BinaryPrimitives.WriteInt16LittleEndian(buf, value);
        return buf;
    }

    private static byte[] Int32Bytes(int value)
    {
        var buf = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(buf, value);
        return buf;
    }

    private static byte[] FloatBytes(float value)
    {
        var buf = new byte[4];
        BinaryPrimitives.WriteSingleLittleEndian(buf, value);
        return buf;
    }

    private static byte[] DoubleBytes(double value)
    {
        var buf = new byte[8];
        BinaryPrimitives.WriteDoubleLittleEndian(buf, value);
        return buf;
    }

    private static CancellationTokenSource TestDeadline()
    {
        var source = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        source.CancelAfter(TimeSpan.FromSeconds(15));
        return source;
    }

    private static async Task<T> Next<T>(Channel<AdsPollEvent> events, CancellationToken ct) where T : AdsPollEvent =>
        Assert.IsType<T>(await events.Reader.ReadAsync(ct));

    private static async Task<ControlledTime.Timer> NextTimer(ControlledTime clock, TimeSpan expectedDelay, CancellationToken ct)
    {
        var timer = await clock.Timers.Reader.ReadAsync(ct);
        Assert.Equal(expectedDelay, timer.Delay);
        return timer;
    }

    private static async Task<ControlledTime.Timer> NextIntervalTimer(ControlledTime clock, TimeSpan expectedDelay, CancellationToken ct)
    {
        while (true)
        {
            var timer = await clock.Timers.Reader.ReadAsync(ct);
            if (timer.IsDisposed) continue;
            Assert.Equal(expectedDelay, timer.Delay);
            return timer;
        }
    }

    private static async Task AssertCanceledAsync(Task run, CancellationToken ct)
    {
        try
        {
            await run.WaitAsync(ct);
        }
        catch (OperationCanceledException) when (run.IsCanceled)
        {
        }
        Assert.True(run.IsCanceled);
    }

    private sealed class FakeAdsClientFactory(Func<IAdsReadOnlyClient> factory) : IAdsReadOnlyClientFactory
    {
        public IAdsReadOnlyClient Create() => factory();
    }

    private sealed class FakeAdsReadOnlyClient : IAdsReadOnlyClient
    {
        private readonly Dictionary<string, byte[]> _symbols = new(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, int> _readErrorsByPath = new(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<(string Path, int ByteLength), int> _readErrorsByPathAndLength = new();
        private readonly Dictionary<uint, string> _handleToPath = new();
        private uint _nextHandle = 1;

        public AdsDeviceStateInfo State { get; set; } = new(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
        public bool HangConnect { get; set; }
        public Exception? ConnectException { get; set; }
        public int? NextOverallSumReadError { get; set; }

        public int CreateHandlesCalls { get; private set; }
        public int SumReadCalls { get; private set; }
        public int DisposeCount { get; private set; }
        public List<int> CreateBatchSizes { get; } = [];
        public List<int> SumReadBatchSizes { get; } = [];
        public List<int> ReleaseBatchSizes { get; } = [];
        public List<uint> ReleasedHandles { get; } = [];
        public IReadOnlyCollection<uint> OpenHandles => _handleToPath.Keys;

        public void SetSymbol(string path, byte[] bytes) => _symbols[path] = bytes;
        public void RemoveSymbol(string path) => _symbols.Remove(path);
        public void SetReadError(string path, int errorCode) => _readErrorsByPath[path] = errorCode;
        public void SetReadLengthError(string path, int byteLength, int errorCode) =>
            _readErrorsByPathAndLength[(path.ToUpperInvariant(), byteLength)] = errorCode;
        public void ClearReadError(string path) => _readErrorsByPath.Remove(path);

        public async Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            if (HangConnect)
                await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            if (ConnectException is not null)
                throw ConnectException;
        }

        public Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            return Task.FromResult(State);
        }

        public Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            return Task.FromResult<IReadOnlyList<AdsRawSymbol>>([]);
        }

        public Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(
            IReadOnlyList<string> symbolPaths, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            CreateHandlesCalls++;
            CreateBatchSizes.Add(symbolPaths.Count);

            var results = new AdsHandleCreateResult[symbolPaths.Count];
            for (var i = 0; i < symbolPaths.Count; i++)
            {
                var path = symbolPaths[i];
                if (_symbols.ContainsKey(path))
                {
                    var handle = _nextHandle++;
                    _handleToPath[handle] = path;
                    results[i] = new AdsHandleCreateResult(path, handle, AdsErrorCodes.NoError);
                }
                else
                {
                    results[i] = new AdsHandleCreateResult(path, 0u, AdsErrorCodes.DeviceSymbolNotFound, "DeviceSymbolNotFound");
                }
            }
            return Task.FromResult<IReadOnlyList<AdsHandleCreateResult>>(results);
        }

        public Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            ReleaseBatchSizes.Add(handles.Count);
            foreach (var handle in handles)
            {
                ReleasedHandles.Add(handle);
                _handleToPath.Remove(handle);
            }
            return Task.CompletedTask;
        }

        public Task<AdsSumReadResult> SumHandleReadAsync(
            IReadOnlyList<AdsHandleReadRequest> requests, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            SumReadCalls++;
            SumReadBatchSizes.Add(requests.Count);

            if (NextOverallSumReadError is { } overallErr)
            {
                NextOverallSumReadError = null;
                return Task.FromResult(new AdsSumReadResult(overallErr, [], AdsErrorCodes.Format(overallErr)));
            }

            var items = new AdsHandleReadItem[requests.Count];
            for (var i = 0; i < requests.Count; i++)
            {
                var req = requests[i];
                if (!_handleToPath.TryGetValue(req.Handle, out var path))
                {
                    items[i] = new AdsHandleReadItem(req.Handle, AdsErrorCodes.DeviceSymbolNotFound, ReadOnlyMemory<byte>.Empty, "DeviceSymbolNotFound");
                    continue;
                }

                if (_readErrorsByPathAndLength.TryGetValue((path.ToUpperInvariant(), req.ByteLength), out var lenErr))
                {
                    items[i] = new AdsHandleReadItem(req.Handle, lenErr, ReadOnlyMemory<byte>.Empty);
                    continue;
                }

                if (_readErrorsByPath.TryGetValue(path, out var errCode))
                {
                    items[i] = new AdsHandleReadItem(req.Handle, errCode, ReadOnlyMemory<byte>.Empty);
                    continue;
                }

                if (!_symbols.TryGetValue(path, out var data))
                {
                    items[i] = new AdsHandleReadItem(req.Handle, AdsErrorCodes.DeviceSymbolNotFound, ReadOnlyMemory<byte>.Empty, "DeviceSymbolNotFound");
                    continue;
                }

                items[i] = new AdsHandleReadItem(req.Handle, AdsErrorCodes.NoError, data);
            }

            return Task.FromResult(new AdsSumReadResult(AdsErrorCodes.NoError, items));
        }

        public ValueTask DisposeAsync()
        {
            DisposeCount++;
            return ValueTask.CompletedTask;
        }
    }

    private sealed class ControlledTime : TimeProvider
    {
        private long _ticks;
        public Channel<Timer> Timers { get; } = Channel.CreateUnbounded<Timer>();
        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override long GetTimestamp() => Interlocked.Read(ref _ticks);
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddTicks(GetTimestamp());

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new Timer(dueTime, () =>
            {
                Interlocked.Add(ref _ticks, dueTime.Ticks);
                callback(state);
            });
            Timers.Writer.TryWrite(timer);
            return timer;
        }

        public sealed class Timer(TimeSpan delay, Action callback) : ITimer
        {
            private int _disposed;
            public TimeSpan Delay { get; } = delay;
            public bool IsDisposed => Volatile.Read(ref _disposed) != 0;
            public void Fire()
            {
                if (Interlocked.Exchange(ref _disposed, 1) == 0) callback();
            }
            public bool Change(TimeSpan dueTime, TimeSpan period) => throw new NotSupportedException("Only one-shot timers are used.");
            public void Dispose() => Interlocked.Exchange(ref _disposed, 1);
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }
}
