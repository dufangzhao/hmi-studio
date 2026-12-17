using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Hmi.Core;
using Hmi.Runtime;
using Hmi.Runtime.Ads;

namespace Hmi.AdsBench;

public static class Benchmarks
{
    public const string OfflineLayer = "offline-high-fidelity-inmemory-ads-transport";
    private const int ReadBatchSize = 250;
    private const int WarmupCycles = 5;
    private const int MeasuredCycles = 100;
    private static readonly (string RawType, string HmiType, int Percent)[] TypeMix =
    [
        ("LREAL", "float64", 65),
        ("BOOL", "bool", 12),
        ("UINT", "uint16", 8),
        ("INT", "int16", 6),
        ("REAL", "float32", 5),
        ("WORD", "uint16", 2),
        ("UDINT", "uint32", 1),
        ("STRING(64)", "string", 1),
    ];

    public static IReadOnlyDictionary<string, int> TypeMixPercent =>
        TypeMix.ToDictionary(item => item.RawType, item => item.Percent, StringComparer.Ordinal);

    public static async Task<TmcBenchmark> RunTmcBenchmarkAsync(TmcParseSummary parsed, string deviceId)
    {
        if (parsed.UserRawLeafCount != 2938 || parsed.MaxNestingDepth != 6)
            throw new InvalidOperationException(
                $"TMC integrity baseline mismatch: userLeaves={parsed.UserRawLeafCount}, depth={parsed.MaxNestingDepth}.");

        var topEnabled = Measure(() =>
            AdsSymbolTreeBuilder.Build(parsed.Roots, new AdsSymbolQuery(ExcludeSystemVars: true)));
        var topDisabled = Measure(() =>
            AdsSymbolTreeBuilder.Build(parsed.Roots, new AdsSymbolQuery(ExcludeSystemVars: false)));

        var (leaves, flattenMs) = MeasureAndReturn(() => AdsSymbolTreeBuilder.FlattenBindableLeaves(
            parsed.Roots, excludeSystemVars: true, expandArrays: true,
            maxNodes: AdsSymbolTreeBuilder.HardMaxNodes,
            maxArrayExpand: AdsSymbolTreeBuilder.HardMaxArrayExpand));
        var (allLeaves, allFlattenMs) = MeasureAndReturn(() => AdsSymbolTreeBuilder.FlattenBindableLeaves(
            parsed.Roots, excludeSystemVars: false, expandArrays: true,
            maxNodes: AdsSymbolTreeBuilder.HardMaxNodes,
            maxArrayExpand: AdsSymbolTreeBuilder.HardMaxArrayExpand));

        if (leaves.Count != 2938)
            throw new InvalidOperationException($"Expected 2938 bindable leaves, got {leaves.Count}.");
        if (allLeaves.Count != 3012)
            throw new InvalidOperationException($"Expected 3012 bindable leaves with system vars, got {allLeaves.Count}.");

        var depth = leaves.Max(node => node.SymbolPath.Count(ch => ch == '.'));
        if (depth != 6)
            throw new InvalidOperationException($"Expected max nesting depth 6, got {depth}.");

        var topLevelBench = new TopLevelLoadBench(
            ToTopLevelStats(topEnabled.Result, topEnabled.ElapsedMs, excludeSystemVars: true),
            ToTopLevelStats(topDisabled.Result, topDisabled.ElapsedMs, excludeSystemVars: false));

        var fullExpansion = new FullExpansionBench(
            new FullExpansionStats(true, leaves.Count, depth, Distribution(leaves), Round(flattenMs)),
            new FullExpansionStats(false, allLeaves.Count, depth, Distribution(allLeaves), Round(allFlattenMs)),
            allLeaves.Count - leaves.Count,
            parsed.RawLeafCount,
            parsed.SystemRawLeafCount,
            parsed.RawLeafTypeDistribution);

        var qualifiedLeaves = leaves.Where(node => node.SymbolPath.StartsWith("global_variable.", StringComparison.Ordinal)).ToArray();
        if (qualifiedLeaves.Length == 0)
            throw new InvalidOperationException("Qualified-only GVL root 'global_variable' was not found.");
        var qualifiedGvl = new QualifiedOnlyGvlBench(
            "global_variable",
            qualifiedLeaves.Length,
            qualifiedLeaves.Take(3).Select(node => node.SymbolPath).ToArray());

        var arrays = BuildArrayBench(parsed.Roots);
        var search = BuildSearchBench(parsed.Roots);
        var pipeline = await RunTmcPipelineAsync(leaves, deviceId);
        var nonDestructive = RunNonDestructiveImport(leaves, deviceId);

        return new TmcBenchmark(
            "offline-tmc-isolated-copy",
            parsed.DataTypeCount,
            parsed.DataAreaSymbolCount,
            parsed.Roots.Count,
            parsed.RawLeafCount,
            parsed.SystemRawLeafCount,
            parsed.UserRawLeafCount,
            parsed.RawLeafTypeDistribution,
            topLevelBench,
            fullExpansion,
            qualifiedGvl,
            arrays,
            search,
            pipeline,
            nonDestructive);
    }

    private static TopLevelLoadStats ToTopLevelStats(
        AdsSymbolTreeResult result, double elapsedMs, bool excludeSystemVars) =>
        new(excludeSystemVars,
            result.TotalCount,
            result.VisibleCount,
            result.SystemHiddenCount,
            result.BindableCount,
            result.Truncated,
            Round(elapsedMs));

    private static OneBasedArraysBench BuildArrayBench(IReadOnlyList<AdsRawSymbol> roots)
    {
        var plcChildren = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(ParentPath: "PLC_PRG", MaxNodes: 1000, ExcludeSystemVars: true));
        var alNode = plcChildren.Nodes.SingleOrDefault(node => node.SymbolPath == "PLC_PRG.AL")
            ?? throw new InvalidOperationException("PLC_PRG.AL node not found.");
        var alElements = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(ParentPath: "PLC_PRG.AL", ExpandArrays: true, MaxNodes: 100, ExcludeSystemVars: true));
        var oneDimThree = BuildArrayInfo(roots, "global_variable.A_fix", "global_variable", 3);
        var oneDimSix = new OneBasedArrayInfo(
            alNode.SymbolPath,
            alNode.ArrayBounds ?? "",
            ParseBounds(alNode.ArrayBounds),
            alElements.Nodes.Count,
            new[] { alElements.Nodes.First().SymbolPath, alElements.Nodes.Last().SymbolPath });

        var ob1Children = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(ParentPath: "PLC_PRG.ob1", MaxNodes: 1000, ExcludeSystemVars: true));
        var relativeNode = ob1Children.Nodes.SingleOrDefault(node => node.SymbolPath == "PLC_PRG.ob1.relative")
            ?? throw new InvalidOperationException("PLC_PRG.ob1.relative node not found.");
        var relativeElements = AdsSymbolTreeBuilder.Build(roots,
            new AdsSymbolQuery(ParentPath: "PLC_PRG.ob1.relative", ExpandArrays: true, MaxNodes: 100, ExcludeSystemVars: true));
        if (relativeElements.Nodes.Count != 18 || alElements.Nodes.Count != 6)
            throw new InvalidOperationException("1-based array expansion counts do not match the TMC sample.");
        var twoDim = new OneBasedArrayInfo(
            relativeNode.SymbolPath,
            relativeNode.ArrayBounds ?? "",
            ParseBounds(relativeNode.ArrayBounds),
            relativeElements.Nodes.Count,
            new[]
            {
                relativeElements.Nodes.First(node => node.SymbolPath.EndsWith("[1,1]", StringComparison.Ordinal)).SymbolPath,
                relativeElements.Nodes.First(node => node.SymbolPath.EndsWith("[1,6]", StringComparison.Ordinal)).SymbolPath,
                relativeElements.Nodes.Last().SymbolPath,
            });
        return new OneBasedArraysBench(oneDimThree, oneDimSix, twoDim);

        static OneBasedArrayInfo BuildArrayInfo(IReadOnlyList<AdsRawSymbol> roots, string path, string parent, int expected)
        {
            var parentNodes = AdsSymbolTreeBuilder.Build(roots,
                new AdsSymbolQuery(ParentPath: parent, MaxNodes: 1000, ExcludeSystemVars: true));
            var arrayNode = parentNodes.Nodes.SingleOrDefault(node => node.SymbolPath == path)
                ?? throw new InvalidOperationException($"Array node '{path}' not found.");
            var elements = AdsSymbolTreeBuilder.Build(roots,
                new AdsSymbolQuery(ParentPath: path, ExpandArrays: true, MaxNodes: 100, ExcludeSystemVars: true));
            if (elements.Nodes.Count != expected)
                throw new InvalidOperationException($"Array '{path}' expanded to {elements.Nodes.Count} instead of {expected}.");
            return new OneBasedArrayInfo(
                path,
                arrayNode.ArrayBounds ?? "",
                ParseBounds(arrayNode.ArrayBounds),
                elements.Nodes.Count,
                new[] { elements.Nodes.First().SymbolPath, elements.Nodes.Last().SymbolPath });
        }
    }

    private static IReadOnlyList<OneBasedArrayDimension> ParseBounds(string? bounds)
    {
        if (string.IsNullOrWhiteSpace(bounds)) return [];
        var text = bounds.Trim();
        if (text.StartsWith('[') && text.EndsWith(']')) text = text[1..^1];
        var list = new List<OneBasedArrayDimension>();
        foreach (var part in text.Split(',', StringSplitOptions.TrimEntries))
        {
            var pieces = part.Split("..", StringSplitOptions.TrimEntries);
            if (pieces.Length != 2 ||
                !int.TryParse(pieces[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out var lower) ||
                !int.TryParse(pieces[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out var upper))
                throw new InvalidOperationException($"Invalid array bounds '{bounds}'.");
            list.Add(new OneBasedArrayDimension(lower, upper, upper - lower + 1));
        }
        return list;
    }

    private static SearchBench BuildSearchBench(IReadOnlyList<AdsRawSymbol> roots)
    {
        var query = new AdsSymbolQuery(Search: "PoseObserver", MaxNodes: 500, ExcludeSystemVars: true);
        var warmup = AdsSymbolTreeBuilder.Build(roots, query);
        var elapsed = new double[5];
        AdsSymbolTreeResult result = warmup;
        for (var i = 0; i < elapsed.Length; i++)
        {
            var stopwatch = Stopwatch.StartNew();
            result = AdsSymbolTreeBuilder.Build(roots, query);
            stopwatch.Stop();
            elapsed[i] = stopwatch.Elapsed.TotalMilliseconds;
        }
        Array.Sort(elapsed);
        return new SearchBench(
            "PoseObserver",
            result.VisibleCount,
            result.TotalCount,
            result.Truncated,
            Round(elapsed[elapsed.Length / 2]),
            Round(elapsed[0]),
            elapsed.Length,
            result.Nodes.Take(5).Select(node => node.SymbolPath).ToArray());
    }

    private static async Task<TmcPipelineBench> RunTmcPipelineAsync(
        IReadOnlyList<AdsSymbolNode> leaves, string deviceId)
    {
        var deviceDefinition = new DeviceDefinition(deviceId, "beckhoff-ads", true, PollIntervalMs: 10,
            Ads: new AdsDevice("local", 851, TimeoutMs: 2000, ReadBatchSize: ReadBatchSize, ExcludeSystemVars: true));
        var tags = leaves.Select(leaf => ToTag(leaf, deviceId)).ToArray();
        var snapshot = MakeSnapshot("live", [deviceDefinition], tags);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = plan.Devices.Single();
        if (device.Points.Count != leaves.Count || device.BatchCount != (leaves.Count + ReadBatchSize - 1) / ReadBatchSize)
            throw new InvalidOperationException("TMC polling plan point or batch count mismatch.");

        var data = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < device.Points.Count; i++)
        {
            var point = device.Points[i];
            data[point.SymbolPath] = DataBytes.Encode(point.RawType, i, point.ReadByteLength);
        }

        var fake = new InMemoryAdsClient(data);
        var store = new InMemoryTagStore();
        var goodTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stopTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var recoveryTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cts = new CancellationTokenSource();
        var goodCycles = 0;
        var stopSeen = false;
        var recoverySignaled = false;
        var pollTask = new AdsPoller(new InMemoryAdsClientFactory(() => fake), TimeProvider.System).RunAsync(device,
            (update, _) =>
            {
                var changes = plan.Apply(device, update);
                if (changes.Count > 0) StoreBridge.Apply(store, changes);
                switch (update)
                {
                    case AdsPollEvent.Completed completed when !stopSeen && completed.HasGood:
                        goodCycles++;
                        if (goodCycles >= 3) goodTcs.TrySetResult();
                        break;
                    case AdsPollEvent.PlcStopped when !stopSeen:
                        stopSeen = true;
                        stopTcs.TrySetResult();
                        break;
                    case AdsPollEvent.Completed completed when stopSeen && completed.HasGood && !recoverySignaled:
                        recoverySignaled = true;
                        recoveryTcs.TrySetResult();
                        break;
                }
                return ValueTask.CompletedTask;
            }, cts.Token);

        int adsBadCount = 0, adsNullCount = 0, numericContinuityClearedCount = 0, sumReadsDuringStopCycle = 0;
        int adsGoodCount = 0, adsBadAfterRecovery = 0, numericIncreasedCount = 0, numericExpectedCount = 0;
        var allNumericIncreased = false;
        var stoppedPlanState = "";
        var numericPreStop = new Dictionary<string, long?>(StringComparer.Ordinal);
        try
        {
            await goodTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var preStop = store.Snapshot();
            var allGoodBeforeStop = preStop.Count == leaves.Count &&
                                    preStop.Values.All(value => value.Quality == "good");
            if (!allGoodBeforeStop)
                throw new InvalidOperationException("TMC pipeline did not publish all good values before stop.");
            foreach (var pair in preStop)
            {
                if (pair.Value.Value.ValueKind == JsonValueKind.Number && pair.Value.ContinuityId is not null)
                    numericPreStop[pair.Key] = pair.Value.ContinuityId;
            }
            var expectedNumeric = leaves.Count(leaf => leaf.HmiType is "float64" or "float32" or "uint16" or "int16" or "uint32" or "int32");
            if (numericPreStop.Count != expectedNumeric)
                throw new InvalidOperationException("TMC numeric continuity count mismatch.");

            var sumReadsBeforeStop = fake.SumReadCalls;
            fake.State = new AdsDeviceStateInfo(AdsStateKind.Stop, 6, 0, SymbolVersion: null);
            await stopTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var atStop = store.Snapshot();
            adsBadCount = atStop.Values.Count(value => value.Quality == "bad");
            adsNullCount = atStop.Values.Count(value => value.Value.ValueKind == JsonValueKind.Null);
            numericContinuityClearedCount = numericPreStop.Keys.Count(id =>
                atStop.TryGetValue(id, out var value) && value.ContinuityId is null);
            sumReadsDuringStopCycle = fake.SumReadCalls - sumReadsBeforeStop;
            stoppedPlanState = plan.Snapshot().Devices.Single().State;
            if (adsBadCount != leaves.Count || adsNullCount != leaves.Count ||
                numericContinuityClearedCount != numericPreStop.Count ||
                sumReadsDuringStopCycle != 0 || stoppedPlanState != "plc_stopped")
                throw new InvalidOperationException("TMC stop transition verification failed.");

            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 2);
            await recoveryTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var atRecovery = store.Snapshot();
            adsGoodCount = atRecovery.Values.Count(value => value.Quality == "good");
            adsBadAfterRecovery = atRecovery.Values.Count(value => value.Quality == "bad");
            numericExpectedCount = numericPreStop.Count;
            numericIncreasedCount = numericPreStop.Count(pair =>
                atRecovery.TryGetValue(pair.Key, out var value) &&
                value.Quality == "good" &&
                value.ContinuityId is long current &&
                pair.Value is long previous &&
                current > previous);
            allNumericIncreased = numericIncreasedCount == numericExpectedCount;
            if (adsGoodCount != leaves.Count || adsBadAfterRecovery != 0 || !allNumericIncreased)
                throw new InvalidOperationException("TMC run recovery verification failed.");
        }
        finally
        {
            cts.Cancel();
            try { await pollTask; }
            catch (OperationCanceledException) { }
        }

        var finalPlan = plan.Snapshot().Devices.Single();
        var handlesReleased = fake.OpenHandles == 0;
        var disposeCount = fake.DisposeCount;
        if (!handlesReleased || disposeCount != 1)
            throw new InvalidOperationException("TMC pipeline client did not clean up handles on exit.");

        return new TmcPipelineBench(
            OfflineLayer,
            leaves.Count,
            ReadBatchSize,
            device.BatchCount,
            3,
            true,
            numericPreStop.Count,
            Distribution(leaves),
            new StopTransitionBench("Stop", 6, stoppedPlanState, adsBadCount, adsNullCount,
                numericContinuityClearedCount, sumReadsDuringStopCycle),
            new RecoveryTransitionBench("Run", 5, adsGoodCount, adsBadAfterRecovery,
                numericIncreasedCount, numericExpectedCount, allNumericIncreased),
            finalPlan.ActiveHandleCount,
            finalPlan.State,
            handlesReleased,
            disposeCount,
            true);
    }

    private static NonDestructiveImportBench RunNonDestructiveImport(
        IReadOnlyList<AdsSymbolNode> leaves, string deviceId)
    {
        var initialTags = leaves.Select(leaf => ToTag(leaf, deviceId)).ToList();
        var curatedIds = new HashSet<string>(StringComparer.Ordinal);
        var curatedTags = new List<TagDefinition>(initialTags.Count);
        foreach (var tag in initialTags)
        {
            if (curatedIds.Count < 120 && tag.DataType is "float64" or "float32" or "uint16" or "int16" or "uint32" or "int32")
            {
                var n = curatedIds.Count + 1;
                var curated = tag with
                {
                    Name = $"工程保留测点-{n:D3}",
                    Unit = "℃",
                    Group = "bench-curated",
                    Format = "0.00",
                    Alarm = new AlarmConfig(Enabled: true, Hh: 120, H: 100, L: 20, Ll: 0,
                        Deadband: 0.5, DelaySec: 5, Priority: "high"),
                    History = new HistoryConfig(Enabled: true, Mode: "interval", IntervalSec: 10,
                        Deadband: 0.1, RetentionDays: 90),
                };
                curatedIds.Add(curated.Id);
                curatedTags.Add(curated);
                continue;
            }
            curatedTags.Add(tag);
        }
        if (curatedIds.Count != 120) throw new InvalidOperationException("Curated import subset mismatch.");

        var devices = new[]
        {
            new DeviceDefinition(deviceId, "beckhoff-ads", true, PollIntervalMs: 1000,
                Ads: new AdsDevice("local", 851)),
        };
        var cleanCatalog = new TagCatalog(HmiJson.SchemaVersion, devices, curatedTags);

        var cleanWatch = Stopwatch.StartNew();
        var cleanPreview = SimulatePreviewAndMerge(cleanCatalog, deviceId, leaves);
        cleanWatch.Stop();
        var cleanMerged = cleanPreview.MergedCatalog;
        var cleanCurated = CountCuratedPreserved(cleanCatalog, cleanMerged, curatedIds);
        var cleanValidationErrors = ValidateCatalog(cleanCatalog, cleanMerged);
        if (cleanPreview.Outcome.Preserved != leaves.Count || cleanPreview.Outcome.Create != 0 ||
            cleanPreview.Outcome.Conflict != 0 || cleanPreview.Outcome.Unsupported != 0 ||
            cleanCurated.Preserved != 480 || cleanValidationErrors != 0)
            throw new InvalidOperationException("Clean non-destructive re-import verification failed.");

        var cleanStats = new NonDestructiveImportStats(
            leaves.Count,
            cleanPreview.Outcome.Preserved,
            cleanPreview.Outcome.Create,
            cleanPreview.Outcome.Conflict,
            cleanPreview.Outcome.Unsupported,
            curatedIds.Count,
            cleanCurated.Checks,
            cleanCurated.Preserved,
            0,
            cleanValidationErrors,
            Round(cleanWatch.Elapsed.TotalMilliseconds));

        var removeIds = new HashSet<string>(StringComparer.Ordinal);
        for (var i = curatedTags.Count - 1; i >= 0 && removeIds.Count < 40; i--)
        {
            if (!curatedIds.Contains(curatedTags[i].Id)) removeIds.Add(curatedTags[i].Id);
        }
        if (removeIds.Count != 40) throw new InvalidOperationException("Could not select 40 removal targets.");

        var conflictIndices = new List<int>();
        for (var i = 0; i < curatedTags.Count && conflictIndices.Count < 12; i++)
        {
            if (!curatedIds.Contains(curatedTags[i].Id) && !removeIds.Contains(curatedTags[i].Id))
                conflictIndices.Add(i);
        }
        if (conflictIndices.Count != 12) throw new InvalidOperationException("Could not select 12 conflict targets.");

        var mixedTags = new List<TagDefinition>(curatedTags.Count - removeIds.Count);
        var conflictOriginals = new Dictionary<string, string>(StringComparer.Ordinal);
        var conflictIndexSet = conflictIndices.ToHashSet();
        for (var i = 0; i < curatedTags.Count; i++)
        {
            var tag = curatedTags[i];
            if (removeIds.Contains(tag.Id)) continue;
            if (conflictIndexSet.Contains(i))
            {
                var existing = tag;
                tag = existing with { DataType = WrongDataType(existing.DataType) };
                conflictOriginals[existing.Id] = JsonSerializer.Serialize(existing with { DataType = tag.DataType }, HmiJson.Options);
            }
            mixedTags.Add(tag);
        }
        var mixedCatalog = new TagCatalog(HmiJson.SchemaVersion, devices, mixedTags);
        var mixedWatch = Stopwatch.StartNew();
        var mixedPreview = SimulatePreviewAndMerge(mixedCatalog, deviceId, leaves);
        mixedWatch.Stop();
        if (mixedPreview.Outcome.Preserved != 2886 || mixedPreview.Outcome.Create != 40 ||
            mixedPreview.Outcome.Conflict != 12 || mixedPreview.Outcome.Unsupported != 0)
            throw new InvalidOperationException(
                $"Mixed re-import counts unexpected: preserved={mixedPreview.Outcome.Preserved}, " +
                $"create={mixedPreview.Outcome.Create}, conflict={mixedPreview.Outcome.Conflict}.");

        var mixedById = mixedPreview.MergedCatalog.Tags.ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var conflictsUnchanged = conflictOriginals.Count(pair =>
            mixedById.TryGetValue(pair.Key, out var merged) &&
            string.Equals(JsonSerializer.Serialize(merged, HmiJson.Options), pair.Value, StringComparison.Ordinal));
        var mixedCurated = CountCuratedPreserved(mixedCatalog, mixedPreview.MergedCatalog, curatedIds);
        var mixedValidationErrors = ValidateCatalog(mixedCatalog, mixedPreview.MergedCatalog);
        if (conflictsUnchanged != 12 || mixedCurated.Preserved != 480 || mixedValidationErrors != 12 ||
            mixedPreview.MergedCatalog.Tags.Count != leaves.Count)
            throw new InvalidOperationException("Mixed non-destructive re-import verification failed.");

        var mixedStats = new NonDestructiveImportStats(
            leaves.Count,
            mixedPreview.Outcome.Preserved,
            mixedPreview.Outcome.Create,
            mixedPreview.Outcome.Conflict,
            mixedPreview.Outcome.Unsupported,
            curatedIds.Count,
            mixedCurated.Checks,
            mixedCurated.Preserved,
            conflictsUnchanged,
            mixedValidationErrors,
            Round(mixedWatch.Elapsed.TotalMilliseconds));

        return new NonDestructiveImportBench(
            "offline-real-HMI-model-and-type-mapper",
            ["name", "unit", "alarm", "history"],
            cleanStats,
            mixedStats);

        static string WrongDataType(string dataType) => dataType switch
        {
            "float64" => "float32",
            "float32" => "float64",
            "bool" => "int16",
            "uint16" => "uint32",
            "int16" => "int32",
            "uint32" => "uint16",
            "string" => "int16",
            _ => "bool",
        };
    }

    private sealed record PreviewOutcome(int Create, int Preserved, int Conflict, int Unsupported);
    private sealed record PreviewMergeResult(PreviewOutcome Outcome, TagCatalog MergedCatalog);

    private static PreviewMergeResult SimulatePreviewAndMerge(
        TagCatalog catalog, string deviceId, IReadOnlyList<AdsSymbolNode> leaves)
    {
        var existingBySymbol = new Dictionary<string, TagDefinition>(StringComparer.OrdinalIgnoreCase);
        foreach (var tag in catalog.Tags)
        {
            if (!string.Equals(tag.DeviceId, deviceId, StringComparison.Ordinal)) continue;
            var symbolPath = tag.Address?.Ads?.SymbolPath;
            if (symbolPath is null) continue;
            var normalized = ProjectValidator.TrimBlankText(symbolPath);
            if (normalized.Length == 0) continue;
            existingBySymbol.TryAdd(normalized, tag);
        }

        var usedIds = new HashSet<string>(catalog.Tags.Select(tag => tag.Id), StringComparer.Ordinal);
        var candidateTags = new List<TagDefinition>(leaves.Count);
        int create = 0, preserved = 0, conflict = 0, unsupported = 0;
        foreach (var leaf in leaves)
        {
            var symbolPath = ProjectValidator.TrimBlankText(leaf.SymbolPath);
            var mapping = AdsTypeMapper.Map(leaf.RawType);
            if (!mapping.Supported)
            {
                unsupported++;
                continue;
            }

            if (existingBySymbol.TryGetValue(symbolPath, out var existing))
            {
                if (!string.Equals(existing.DataType, mapping.HmiType, StringComparison.Ordinal))
                {
                    conflict++;
                    continue;
                }
                var existingAds = existing.Address?.Ads
                    ?? throw new InvalidOperationException("Existing ADS tag has no ADS address.");
                var normalizedAds = new AdsAddress(
                    symbolPath,
                    mapping.NormalizedRawType,
                    ResolveStringLength(mapping, leaf.StringLength, existingAds.StringLength),
                    existingAds.SourceIndexGroup,
                    existingAds.SourceIndexOffset);
                candidateTags.Add(existing with { Address = existing.Address! with { Ads = normalizedAds } });
                preserved++;
                continue;
            }

            var id = AllocateTagId(symbolPath, deviceId, usedIds);
            var name = string.IsNullOrWhiteSpace(leaf.Name) ? symbolPath : leaf.Name;
            var adsAddress = new AdsAddress(
                symbolPath,
                mapping.NormalizedRawType,
                ResolveStringLength(mapping, leaf.StringLength, null));
            candidateTags.Add(new TagDefinition(
                id,
                name,
                mapping.HmiType!,
                "ro",
                deviceId,
                Address: new TagAddress(Ads: adsAddress)));
            create++;
        }

        var mergedTags = catalog.Tags.ToList();
        var indexById = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var i = 0; i < mergedTags.Count; i++) indexById[mergedTags[i].Id] = i;
        var appended = new HashSet<string>(StringComparer.Ordinal);
        foreach (var candidate in candidateTags)
        {
            if (indexById.TryGetValue(candidate.Id, out var index))
            {
                var existing = mergedTags[index];
                if (!string.Equals(existing.DataType, candidate.DataType, StringComparison.Ordinal)) continue;
                var incomingAds = candidate.Address?.Ads;
                if (incomingAds is null) continue;
                mergedTags[index] = existing with
                {
                    Address = (existing.Address ?? new TagAddress()) with { Ads = incomingAds },
                };
                continue;
            }
            if (!appended.Add(candidate.Id)) continue;
            indexById[candidate.Id] = mergedTags.Count;
            mergedTags.Add(candidate);
        }

        var mergedCatalog = new TagCatalog(catalog.SchemaVersion, catalog.Devices, mergedTags);
        return new PreviewMergeResult(new PreviewOutcome(create, preserved, conflict, unsupported), mergedCatalog);

        static string AllocateTagId(string symbolPath, string deviceId, HashSet<string> usedIds)
        {
            if (usedIds.Add(symbolPath)) return symbolPath;
            var baseId = $"{deviceId}.{symbolPath}";
            if (usedIds.Add(baseId)) return baseId;
            for (var suffix = 2; ; suffix++)
            {
                var candidate = $"{baseId}_{suffix}";
                if (usedIds.Add(candidate)) return candidate;
            }
        }

        static int? ResolveStringLength(AdsTypeMapping mapping, int? requested, int? existing)
        {
            if (!mapping.IsString) return null;
            if (requested is { } length) return length;
            if (mapping.ExplicitStringLength is { } explicitLength) return explicitLength;
            return existing;
        }
    }

    private static (int Checks, int Preserved) CountCuratedPreserved(
        TagCatalog before, TagCatalog after, HashSet<string> curatedIds)
    {
        var afterById = after.Tags.ToDictionary(tag => tag.Id, StringComparer.Ordinal);
        var checks = 0;
        var preserved = 0;
        foreach (var original in before.Tags.Where(tag => curatedIds.Contains(tag.Id)))
        {
            if (!afterById.TryGetValue(original.Id, out var updated))
            {
                checks += 4;
                continue;
            }
            Compare(original.Name, updated.Name);
            Compare(original.Unit, updated.Unit);
            Compare(JsonSerializer.Serialize(original.Alarm, HmiJson.Options), JsonSerializer.Serialize(updated.Alarm, HmiJson.Options));
            Compare(JsonSerializer.Serialize(original.History, HmiJson.Options), JsonSerializer.Serialize(updated.History, HmiJson.Options));
            continue;

            void Compare(string? expected, string? actual)
            {
                checks++;
                if (string.Equals(expected, actual, StringComparison.Ordinal)) preserved++;
            }
        }
        return (checks, preserved);
    }

    private static int ValidateCatalog(TagCatalog previous, TagCatalog candidate)
    {
        var snapshot = MakeSnapshot("live", previous.Devices, previous.Tags);
        var catalogFile = new ProjectFile<TagCatalog>(
            "tags.json",
            candidate,
            JsonSerializer.SerializeToElement(candidate, HmiJson.Options),
            [],
            "merged");
        return ProjectValidator.ValidateTags(snapshot, catalogFile).Count(diagnostic => diagnostic.Severity == "error");
    }

    private static TagDefinition ToTag(AdsSymbolNode leaf, string deviceId) =>
        new(leaf.SymbolPath,
            leaf.Name,
            leaf.HmiType ?? throw new InvalidOperationException($"Leaf '{leaf.SymbolPath}' has no HMI type."),
            "ro",
            deviceId,
            Address: new TagAddress(Ads: new AdsAddress(leaf.SymbolPath, leaf.RawType, leaf.StringLength)));

    public static async Task<BackendScaleBenchmarks> RunBackendScaleBenchmarksAsync()
    {
        var scales = new List<ScaleBenchmark>();
        foreach (var pointCount in new[] { 100, 500, 1000, 5000 })
            scales.Add(await RunScaleBenchmarkAsync(pointCount));
        var isolation = await RunMultiProtocolIsolationAsync();
        return new BackendScaleBenchmarks(
            OfflineLayer,
            "real AdsPollingPlan + AdsPoller + AdsValueDecoder + InMemoryTagStore over a controllable " +
            "in-memory IAdsReadOnlyClient (no network, no ADS router, no physical PLC); " +
            "historian/alarm/SignalR push are not included",
            WarmupCycles,
            MeasuredCycles,
            ReadBatchSize,
            TypeMixPercent,
            scales,
            isolation);
    }

    private sealed record MixedBuild(
        IReadOnlyList<AdsRawSymbol> RawRoots,
        IReadOnlyList<AdsSymbolNode> Nodes,
        List<TagDefinition> Tags,
        Dictionary<string, byte[]> Data,
        IReadOnlyDictionary<string, int> Distribution,
        double SymbolTreeBuildMs);

    private static MixedBuild BuildMixedPointSet(string prefix, int pointCount, string deviceId)
    {
        var specs = new List<(string Path, string Name, string RawType, string HmiType)>(pointCount);
        foreach (var (rawType, hmiType, percent) in TypeMix)
        {
            var count = pointCount * percent / 100;
            var code = TypeCode(rawType);
            for (var i = 0; i < count; i++)
            {
                var name = $"{code}_{i:D4}";
                specs.Add(($"{prefix}.{name}", name, rawType, hmiType));
            }
        }
        if (specs.Count != pointCount)
            throw new InvalidOperationException($"Mixed point set has {specs.Count} points instead of {pointCount}.");

        var rawRoots = new List<AdsRawSymbol>
        {
            new(prefix, prefix, "GVL",
                Children: specs.Select(spec => new AdsRawSymbol(spec.Path, spec.Name, spec.RawType)).ToArray(),
                IsContainer: true),
        };
        var stopwatch = Stopwatch.StartNew();
        var nodes = AdsSymbolTreeBuilder.FlattenBindableLeaves(
            rawRoots, excludeSystemVars: false, expandArrays: true,
            maxNodes: AdsSymbolTreeBuilder.HardMaxNodes,
            maxArrayExpand: AdsSymbolTreeBuilder.HardMaxArrayExpand);
        stopwatch.Stop();
        if (nodes.Count != pointCount)
            throw new InvalidOperationException($"Mixed tree expanded to {nodes.Count} leaves instead of {pointCount}.");
        var expectedByPath = specs.ToDictionary(spec => spec.Path, spec => spec.HmiType, StringComparer.Ordinal);
        foreach (var node in nodes)
        {
            if (!node.CanBind || node.HmiType is null)
                throw new InvalidOperationException($"Mixed leaf '{node.SymbolPath}' is not bindable.");
            if (!expectedByPath.TryGetValue(node.SymbolPath, out var expected) ||
                !string.Equals(node.HmiType, expected, StringComparison.Ordinal))
                throw new InvalidOperationException($"Mixed leaf '{node.SymbolPath}' mapped to '{node.HmiType}' instead of '{expected}'.");
        }

        var tags = nodes.Select(node => ToTag(node, deviceId)).ToList();
        var data = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < nodes.Count; i++)
        {
            var node = nodes[i];
            var mapping = AdsTypeMapper.Map(node.RawType);
            var byteLength = AdsValueDecoder.GetReadByteLength(mapping, node.StringLength);
            data[node.SymbolPath] = DataBytes.Encode(node.RawType, i, byteLength);
        }
        return new MixedBuild(rawRoots, nodes, tags, data, Distribution(nodes), Round(stopwatch.Elapsed.TotalMilliseconds));
    }

    private static string TypeCode(string rawType) => rawType switch
    {
        "LREAL" => "Lreal",
        "BOOL" => "Bool",
        "UINT" => "Uint",
        "INT" => "Int",
        "REAL" => "Real",
        "WORD" => "Word",
        "UDINT" => "Udint",
        "STRING(64)" => "String",
        _ => "Point",
    };

    private static async Task<ScaleBenchmark> RunScaleBenchmarkAsync(int pointCount)
    {
        const string deviceId = "ads-bench";
        var mixed = BuildMixedPointSet("Bench", pointCount, deviceId);
        var deviceDefinition = new DeviceDefinition(deviceId, "beckhoff-ads", true, PollIntervalMs: 1,
            Ads: new AdsDevice("local", 851, TimeoutMs: 2000, ReadBatchSize: ReadBatchSize));
        var snapshot = MakeSnapshot("live", [deviceDefinition], mixed.Tags);

        var planWatch = Stopwatch.StartNew();
        var initialPlan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var initialDevice = initialPlan.Devices.Single();
        planWatch.Stop();
        var expectedBatches = (pointCount + ReadBatchSize - 1) / ReadBatchSize;
        if (initialDevice.Points.Count != pointCount || initialDevice.BatchCount != expectedBatches)
            throw new InvalidOperationException($"Scale {pointCount}: polling plan mismatch.");

        var zero = await RunMeasuredCyclesAsync(snapshot, mixed.Data, rttMs: 0, captureMemory: true);
        var simulated = await RunMeasuredCyclesAsync(snapshot, mixed.Data, rttMs: 0.5, captureMemory: false);
        var versionRebuild = await RunVersionRebuildAsync(snapshot, mixed.Data);
        var invalidationRebuild = await RunInvalidationRebuildAsync(snapshot, mixed.Data);

        var zeroTransport = new TransportBench(
            "in-memory zero transport delay (pure HMI backend engine cost)",
            null,
            null,
            null,
            zero.Stats,
            Round(1000.0 / Math.Max(0.000001, zero.Stats.Mean)));
        var simulatedTransport = new TransportBench(
            "in-memory with 0.5 ms busy-wait injected per SumHandleRead batch (separate run)",
            0.5,
            expectedBatches,
            Round(0.5 * expectedBatches),
            simulated.Stats,
            Round(1000.0 / Math.Max(0.000001, simulated.Stats.Mean)));

        return new ScaleBenchmark(
            pointCount,
            expectedBatches,
            mixed.Distribution,
            mixed.SymbolTreeBuildMs,
            Round(mixed.SymbolTreeBuildMs + zero.InitialCreateMs),
            Round(planWatch.Elapsed.TotalMilliseconds),
            new HandleRegistrationStats(
                Round(zero.InitialCreateMs),
                zero.InitialCreateBatches,
                zero.InitialHandleCount,
                Round(zero.InitialCycleMs)),
            zeroTransport,
            simulatedTransport,
            new HandleRebuildBench(versionRebuild, invalidationRebuild),
            zero.Memory,
            zero.Verification);
    }

    private sealed record MemorySample(double GcHeapMB, double WorkingSetMB, int Gen0, int Gen2);

    private sealed record MeasuredRunResult(
        CycleStats Stats,
        MemoryDeltaBench Memory,
        double InitialCreateMs,
        int InitialCreateBatches,
        int InitialHandleCount,
        double InitialCycleMs,
        ScaleVerificationBench Verification);

    private static async Task<MeasuredRunResult> RunMeasuredCyclesAsync(
        ProjectSnapshot snapshot, IReadOnlyDictionary<string, byte[]> data, double rttMs, bool captureMemory)
    {
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = plan.Devices.Single();
        var fake = new InMemoryAdsClient(data)
        {
            SimulatedRttMsPerBatch = rttMs,
            State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1),
        };
        var store = new InMemoryTagStore();
        var cycles = new List<double>(MeasuredCycles);
        var completedCount = 0;
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var attemptStart = 0L;
        double initialCreateMs = 0, initialCycleMs = 0;
        var initialCreateBatches = 0;
        var initialHandleCount = 0;
        MemorySample? before = null;
        MemorySample? after = null;
        var cts = new CancellationTokenSource();

        var pollTask = new AdsPoller(new InMemoryAdsClientFactory(() => fake), TimeProvider.System).RunAsync(device,
            (update, _) =>
            {
                if (update is AdsPollEvent.Attempt)
                    attemptStart = Stopwatch.GetTimestamp();

                var changes = plan.Apply(device, update);
                if (changes.Count > 0) StoreBridge.Apply(store, changes);

                if (update is AdsPollEvent.Completed completed)
                {
                    completedCount++;
                    var elapsedMs = ElapsedMs(attemptStart);
                    if (completedCount == 1)
                    {
                        initialCycleMs = elapsedMs;
                        initialCreateMs = fake.CreateHandlesTotalMs;
                        initialCreateBatches = fake.CreateBatchSizes.Count;
                        initialHandleCount = fake.CreatedHandleCount;
                    }
                    if (completedCount > WarmupCycles && completedCount <= WarmupCycles + MeasuredCycles)
                        cycles.Add(elapsedMs);
                    if (completedCount == WarmupCycles && captureMemory)
                        before = CaptureMemory();
                    if (completedCount == WarmupCycles + MeasuredCycles)
                    {
                        if (captureMemory) after = CaptureMemory();
                        done.TrySetResult();
                    }
                }
                return ValueTask.CompletedTask;
            }, cts.Token);

        try
        {
            await done.Task.WaitAsync(TimeSpan.FromSeconds(60));
        }
        finally
        {
            cts.Cancel();
            try { await pollTask; }
            catch (OperationCanceledException) { }
        }

        if (cycles.Count != MeasuredCycles)
            throw new InvalidOperationException($"Expected {MeasuredCycles} measured cycles, got {cycles.Count}.");

        var storeSnapshot = store.Snapshot();
        var goodCount = storeSnapshot.Values.Count(value => value.Quality == "good");
        var badCount = storeSnapshot.Values.Count(value => value.Quality == "bad");
        if (storeSnapshot.Count != device.TagIds.Count || goodCount != device.TagIds.Count || badCount != 0)
            throw new InvalidOperationException("Store values were not all good after the measured run.");

        var status = plan.Snapshot().Devices.Single();
        var handlesReleased = fake.OpenHandles == 0;
        var disposeCount = fake.DisposeCount;
        if (!handlesReleased || disposeCount != 1)
            throw new InvalidOperationException("Client cleanup verification failed after measured run.");

        var stats = ComputeStats(cycles);
        var memory = captureMemory && before is not null && after is not null
            ? new MemoryDeltaBench(
                Round(before.GcHeapMB),
                Round(after.GcHeapMB),
                Round(after.GcHeapMB - before.GcHeapMB),
                Round(before.WorkingSetMB),
                Round(after.WorkingSetMB),
                Round(after.WorkingSetMB - before.WorkingSetMB),
                Math.Max(0, after.Gen0 - before.Gen0),
                Math.Max(0, after.Gen2 - before.Gen2))
            : new MemoryDeltaBench(0, 0, 0, 0, 0, 0, 0, 0);

        return new MeasuredRunResult(
            stats,
            memory,
            initialCreateMs,
            initialCreateBatches,
            initialHandleCount,
            initialCycleMs,
            new ScaleVerificationBench(
                storeSnapshot.Count,
                goodCount,
                badCount,
                status.State,
                status.AdsState ?? "",
                status.SymbolVersion,
                status.ActiveHandleCount,
                status.BatchCount,
                handlesReleased,
                disposeCount));
    }

    private const int RebuildProbeRounds = 5;

    private static async Task<HandleRebuildScenario> RunVersionRebuildAsync(
        ProjectSnapshot snapshot, IReadOnlyDictionary<string, byte[]> data)
    {
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = plan.Devices.Single();
        var fake = new InMemoryAdsClient(data)
        {
            State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1),
        };
        var store = new InMemoryTagStore();
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cts = new CancellationTokenSource();
        var attemptStart = 0L;
        var completed = 0;
        var roundsCompleted = 0;
        var baselineCreated = 0;
        var baselineReleased = 0;
        var baselineCreateMs = 0.0;
        var baselineReleaseMs = 0.0;
        var lastReleasedCount = 0;
        var lastCreatedCount = 0;
        var reloadSamples = new List<double>(RebuildProbeRounds);
        var lifecycleSamples = new List<double>(RebuildProbeRounds);
        var recoverySamples = new List<double>(RebuildProbeRounds);

        var pollTask = new AdsPoller(new InMemoryAdsClientFactory(() => fake), TimeProvider.System).RunAsync(device,
            (update, _) =>
            {
                if (update is AdsPollEvent.Attempt)
                    attemptStart = Stopwatch.GetTimestamp();

                var changes = plan.Apply(device, update);
                if (changes.Count > 0) StoreBridge.Apply(store, changes);

                switch (update)
                {
                    case AdsPollEvent.SymbolsReloaded:
                        reloadSamples.Add(ElapsedMs(attemptStart));
                        lifecycleSamples.Add(
                            (fake.ReleaseHandlesTotalMs - baselineReleaseMs) +
                            (fake.CreateHandlesTotalMs - baselineCreateMs));
                        lastReleasedCount = fake.ReleasedHandleCount - baselineReleased;
                        lastCreatedCount = fake.CreatedHandleCount - baselineCreated;
                        break;
                    case AdsPollEvent.Completed:
                        completed++;
                        if (completed == 1)
                        {
                            CaptureBaseline();
                            StartNextVersion();
                        }
                        else if (reloadSamples.Count > roundsCompleted)
                        {
                            recoverySamples.Add(ElapsedMs(attemptStart));
                            roundsCompleted++;
                            if (roundsCompleted >= RebuildProbeRounds)
                            {
                                done.TrySetResult();
                            }
                            else
                            {
                                CaptureBaseline();
                                StartNextVersion();
                            }
                        }
                        break;
                }
                return ValueTask.CompletedTask;
            }, cts.Token);

        try
        {
            await done.Task.WaitAsync(TimeSpan.FromSeconds(60));
        }
        finally
        {
            cts.Cancel();
            try { await pollTask; }
            catch (OperationCanceledException) { }
        }

        var snapshotAfter = store.Snapshot();
        if (snapshotAfter.Count != device.TagIds.Count ||
            snapshotAfter.Values.Any(value => value.Quality != "good"))
            throw new InvalidOperationException("SymbolVersion rebuild did not recover all values good.");
        if (reloadSamples.Count != RebuildProbeRounds || recoverySamples.Count != RebuildProbeRounds)
            throw new InvalidOperationException("SymbolVersion rebuild probe round count mismatch.");
        if (lastReleasedCount != device.Points.Count || lastCreatedCount != device.Points.Count)
            throw new InvalidOperationException("SymbolVersion rebuild handle counts mismatch.");
        if (fake.OpenHandles != 0 || fake.DisposeCount != 1)
            throw new InvalidOperationException("SymbolVersion rebuild cleanup failed.");

        return new HandleRebuildScenario(
            $"SymbolVersion changes across {RebuildProbeRounds} probe rounds (online change simulation)",
            lastReleasedCount,
            lastCreatedCount,
            RebuildProbeRounds,
            Round(Median(lifecycleSamples)),
            Round(Median(reloadSamples)),
            Round(Median(recoverySamples)),
            reloadSamples.Select(Round).ToArray());

        void CaptureBaseline()
        {
            baselineCreated = fake.CreatedHandleCount;
            baselineReleased = fake.ReleasedHandleCount;
            baselineCreateMs = fake.CreateHandlesTotalMs;
            baselineReleaseMs = fake.ReleaseHandlesTotalMs;
        }

        void StartNextVersion()
        {
            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0,
                SymbolVersion: (uint)(2 + roundsCompleted));
        }
    }

    private static async Task<HandleRebuildScenario> RunInvalidationRebuildAsync(
        ProjectSnapshot snapshot, IReadOnlyDictionary<string, byte[]> data)
    {
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var device = plan.Devices.Single();
        var fake = new InMemoryAdsClient(data)
        {
            State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1),
        };
        var store = new InMemoryTagStore();
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cts = new CancellationTokenSource();
        var attemptStart = 0L;
        var completed = 0;
        var roundsCompleted = 0;
        var baselineCreated = 0;
        var baselineReleased = 0;
        var baselineCreateMs = 0.0;
        var baselineReleaseMs = 0.0;
        var lastReleasedCount = 0;
        var lastCreatedCount = 0;
        var reloadSamples = new List<double>(RebuildProbeRounds);
        var lifecycleSamples = new List<double>(RebuildProbeRounds);
        var recoverySamples = new List<double>(RebuildProbeRounds);

        var pollTask = new AdsPoller(new InMemoryAdsClientFactory(() => fake), TimeProvider.System).RunAsync(device,
            (update, _) =>
            {
                if (update is AdsPollEvent.Attempt)
                    attemptStart = Stopwatch.GetTimestamp();

                var changes = plan.Apply(device, update);
                if (changes.Count > 0) StoreBridge.Apply(store, changes);

                switch (update)
                {
                    case AdsPollEvent.SymbolsReloaded:
                        reloadSamples.Add(ElapsedMs(attemptStart));
                        lifecycleSamples.Add(
                            (fake.ReleaseHandlesTotalMs - baselineReleaseMs) +
                            (fake.CreateHandlesTotalMs - baselineCreateMs));
                        lastReleasedCount = fake.ReleasedHandleCount - baselineReleased;
                        lastCreatedCount = fake.CreatedHandleCount - baselineCreated;
                        break;
                    case AdsPollEvent.Completed:
                        completed++;
                        if (completed == 1)
                        {
                            CaptureBaseline();
                            fake.NextOverallReadError = AdsErrorCodes.DeviceSymbolVersionInvalid;
                        }
                        else if (reloadSamples.Count > roundsCompleted)
                        {
                            recoverySamples.Add(ElapsedMs(attemptStart));
                            roundsCompleted++;
                            if (roundsCompleted >= RebuildProbeRounds)
                            {
                                done.TrySetResult();
                            }
                            else
                            {
                                CaptureBaseline();
                                fake.NextOverallReadError = AdsErrorCodes.DeviceSymbolVersionInvalid;
                            }
                        }
                        break;
                }
                return ValueTask.CompletedTask;
            }, cts.Token);

        try
        {
            await done.Task.WaitAsync(TimeSpan.FromSeconds(60));
        }
        finally
        {
            cts.Cancel();
            try { await pollTask; }
            catch (OperationCanceledException) { }
        }

        var snapshotAfter = store.Snapshot();
        if (snapshotAfter.Count != device.TagIds.Count ||
            snapshotAfter.Values.Any(value => value.Quality != "good"))
            throw new InvalidOperationException("All-handles-invalidated rebuild did not recover all values good.");
        if (reloadSamples.Count != RebuildProbeRounds || recoverySamples.Count != RebuildProbeRounds)
            throw new InvalidOperationException("All-handles-invalidated probe round count mismatch.");
        if (lastReleasedCount != device.Points.Count || lastCreatedCount != device.Points.Count)
            throw new InvalidOperationException("All-handles-invalidated rebuild handle counts mismatch.");
        if (fake.OpenHandles != 0 || fake.DisposeCount != 1)
            throw new InvalidOperationException("All-handles-invalidated cleanup failed.");

        return new HandleRebuildScenario(
            $"SumHandleRead overall DeviceSymbolVersionInvalid across {RebuildProbeRounds} probe rounds (all handles invalidated)",
            lastReleasedCount,
            lastCreatedCount,
            RebuildProbeRounds,
            Round(Median(lifecycleSamples)),
            Round(Median(reloadSamples)),
            Round(Median(recoverySamples)),
            reloadSamples.Select(Round).ToArray());

        void CaptureBaseline()
        {
            baselineCreated = fake.CreatedHandleCount;
            baselineReleased = fake.ReleasedHandleCount;
            baselineCreateMs = fake.CreateHandlesTotalMs;
            baselineReleaseMs = fake.ReleaseHandlesTotalMs;
        }
    }

    private static async Task<MultiProtocolIsolationBench> RunMultiProtocolIsolationAsync()
    {
        const int adsPointCount = 1000;
        const int otherOwnerPointCount = 150;
        const string adsDeviceId = "ads-iso";

        var adsBuild = BuildMixedPointSet("IsoAds", adsPointCount, adsDeviceId);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var simulatorTags = Enumerable.Range(0, otherOwnerPointCount)
            .Select(i => new TagDefinition(
                $"IsoSim.Sim_{i:D3}",
                $"sim_{i:D3}",
                "float64",
                "ro",
                "sim-iso",
                InitialValue: JsonSerializer.SerializeToElement(100.0 + i),
                InitialQuality: "good"))
            .ToList();
        var modbusTags = Enumerable.Range(0, otherOwnerPointCount)
            .Select(i => new TagDefinition(
                $"IsoModbus.Mb_{i:D3}",
                $"mb_{i:D3}",
                "uint16",
                "ro",
                "mb-iso",
                Address: new TagAddress(Modbus: new ModbusAddress("inputRegister", i))))
            .ToList();
        var allTags = new List<TagDefinition>(adsBuild.Tags.Count + simulatorTags.Count + modbusTags.Count);
        allTags.AddRange(adsBuild.Tags);
        allTags.AddRange(simulatorTags);
        allTags.AddRange(modbusTags);
        var devices = new[]
        {
            new DeviceDefinition(adsDeviceId, "beckhoff-ads", true, PollIntervalMs: 1,
                Ads: new AdsDevice("local", 851, TimeoutMs: 2000, ReadBatchSize: ReadBatchSize)),
            new DeviceDefinition("sim-iso", "simulator", true, PollIntervalMs: 1000),
            new DeviceDefinition("mb-iso", "modbus-tcp", true, PollIntervalMs: 1000,
                Modbus: new ModbusDevice(1)),
        };
        var snapshot = MakeSnapshot("live", devices, allTags);
        var plan = new AdsPollingPlan(snapshot, new AdsTargets("local:851"));
        var adsDevice = plan.Devices.Single();
        if (adsDevice.Id != adsDeviceId || adsDevice.Points.Count != adsPointCount || adsDevice.BatchCount != 4)
            throw new InvalidOperationException("Multi-protocol ADS plan mismatch.");

        var store = new InMemoryTagStore();
        var simulator = new SimulatorDriver(store);
        var driverOwned = adsBuild.Tags.Select(tag => tag.Id)
            .Concat(modbusTags.Select(tag => tag.Id))
            .ToHashSet(StringComparer.Ordinal);
        simulator.ConfigureLiveNonDriverTags(snapshot.Tags.Data, driverOwned, previousTags: null,
            previousDriverOwnedTagIds: null);

        var modbusUpdates = modbusTags
            .Select((tag, index) => new TagRuntimeValue(
                tag.Id,
                JsonSerializer.SerializeToElement((ushort)(200 + index)),
                "good",
                now))
            .ToArray();
        StoreBridge.Apply(store, modbusUpdates);

        var otherIds = simulatorTags.Select(tag => tag.Id)
            .Concat(modbusTags.Select(tag => tag.Id))
            .ToHashSet(StringComparer.Ordinal);
        var otherBefore = store.Snapshot();
        if (otherBefore.Count != 300 ||
            otherBefore.Values.Any(value => !otherIds.Contains(value.Id) || value.Quality != "good"))
            throw new InvalidOperationException("Other owner live values were not initialized as good.");

        var otherBaseline = otherIds.ToDictionary(
            id => id,
            id => otherBefore[id],
            StringComparer.Ordinal);

        var fake = new InMemoryAdsClient(adsBuild.Data)
        {
            State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1),
        };
        var initialGoodTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stopTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var recoveryTcs = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cts = new CancellationTokenSource();
        var goodCycles = 0;
        var stopSeen = false;
        var recoverySignaled = false;
        var pollTask = new AdsPoller(new InMemoryAdsClientFactory(() => fake), TimeProvider.System).RunAsync(adsDevice,
            (update, _) =>
            {
                var changes = plan.Apply(adsDevice, update);
                if (changes.Count > 0) StoreBridge.Apply(store, changes);
                switch (update)
                {
                    case AdsPollEvent.Completed completed when !stopSeen && completed.HasGood:
                        goodCycles++;
                        if (goodCycles >= 3) initialGoodTcs.TrySetResult();
                        break;
                    case AdsPollEvent.PlcStopped when !stopSeen:
                        stopSeen = true;
                        stopTcs.TrySetResult();
                        break;
                    case AdsPollEvent.Completed completed when stopSeen && completed.HasGood && !recoverySignaled:
                        recoverySignaled = true;
                        recoveryTcs.TrySetResult();
                        break;
                }
                return ValueTask.CompletedTask;
            }, cts.Token);

        int adsNumericCount = 0, adsBadCount = 0, adsNullCount = 0, adsContinuityCleared = 0;
        int adsGoodCount = 0, adsBadAfterRecovery = 0, numericIncreasedCount = 0, numericExpectedCount = 0;
        var allNumericIncreased = false;
        int otherGoodAtStop = 0, otherMutatedAtStop = 0, otherGoodAtRecovery = 0, otherMutatedAtRecovery = 0;
        var stoppedState = "";
        var stoppedAdsState = "";
        var preStopContinuity = new Dictionary<string, long?>(StringComparer.Ordinal);
        try
        {
            await initialGoodTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var preStop = store.Snapshot();
            var adsIds = adsBuild.Tags.Select(tag => tag.Id).ToHashSet(StringComparer.Ordinal);
            var adsGoodBeforeStop = adsIds.Count(id => preStop.TryGetValue(id, out var value) && value.Quality == "good");
            if (adsGoodBeforeStop != adsPointCount)
                throw new InvalidOperationException("ADS points were not all good before stop in isolation test.");
            foreach (var id in adsIds)
            {
                if (preStop[id].Value.ValueKind == JsonValueKind.Number && preStop[id].ContinuityId is not null)
                    preStopContinuity[id] = preStop[id].ContinuityId;
            }
            adsNumericCount = preStopContinuity.Count;
            if (adsNumericCount != 870)
                throw new InvalidOperationException($"Expected 870 numeric ADS points, got {adsNumericCount}.");
            if (!OtherOwnersMatch(preStop, otherBaseline, out _))
                throw new InvalidOperationException("Other owners changed before ADS stop.");

            fake.State = new AdsDeviceStateInfo(AdsStateKind.Stop, 6, 0, SymbolVersion: null);
            await stopTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var atStop = store.Snapshot();
            adsBadCount = adsIds.Count(id => atStop.TryGetValue(id, out var value) &&
                                             value.Quality == "bad" && value.Value.ValueKind == JsonValueKind.Null);
            adsNullCount = adsIds.Count(id => atStop.TryGetValue(id, out var value) &&
                                              value.Value.ValueKind == JsonValueKind.Null);
            adsContinuityCleared = preStopContinuity.Keys.Count(id => atStop[id].ContinuityId is null);
            otherGoodAtStop = otherIds.Count(id => atStop.TryGetValue(id, out var value) && value.Quality == "good");
            otherMutatedAtStop = OtherOwnersMatch(atStop, otherBaseline, out _) ? 0 : 1;
            if (adsBadCount != adsPointCount || adsNullCount != adsPointCount ||
                adsContinuityCleared != adsNumericCount || otherGoodAtStop != 300 ||
                otherMutatedAtStop != 0)
                throw new InvalidOperationException("Multi-protocol stop isolation verification failed.");
            var stoppedStatus = plan.Snapshot().Devices.Single();
            stoppedState = stoppedStatus.State;
            stoppedAdsState = stoppedStatus.AdsState ?? "";
            if (stoppedState != "plc_stopped" || stoppedAdsState != "Stop")
                throw new InvalidOperationException("ADS plan did not enter plc_stopped/Stop state.");

            fake.State = new AdsDeviceStateInfo(AdsStateKind.Run, 5, 0, SymbolVersion: 1);
            await recoveryTcs.Task.WaitAsync(TimeSpan.FromSeconds(20));
            var atRecovery = store.Snapshot();
            adsGoodCount = adsIds.Count(id => atRecovery.TryGetValue(id, out var value) && value.Quality == "good");
            adsBadAfterRecovery = adsIds.Count(id => atRecovery.TryGetValue(id, out var value) && value.Quality == "bad");
            numericExpectedCount = preStopContinuity.Count;
            numericIncreasedCount = preStopContinuity.Count(pair =>
                atRecovery.TryGetValue(pair.Key, out var value) &&
                value.Quality == "good" &&
                value.ContinuityId is long current &&
                pair.Value is long previous &&
                current > previous);
            allNumericIncreased = numericIncreasedCount == numericExpectedCount;
            otherGoodAtRecovery = otherIds.Count(id => atRecovery.TryGetValue(id, out var value) && value.Quality == "good");
            otherMutatedAtRecovery = OtherOwnersMatch(atRecovery, otherBaseline, out _) ? 0 : 1;
            if (adsGoodCount != adsPointCount || adsBadAfterRecovery != 0 || !allNumericIncreased ||
                otherGoodAtRecovery != 300 || otherMutatedAtRecovery != 0)
                throw new InvalidOperationException("Multi-protocol recovery isolation verification failed.");
        }
        finally
        {
            cts.Cancel();
            try { await pollTask; }
            catch (OperationCanceledException) { }
        }

        if (fake.OpenHandles != 0 || fake.DisposeCount != 1)
            throw new InvalidOperationException("Multi-protocol client cleanup failed.");

        return new MultiProtocolIsolationBench(
            "offline-high-fidelity-inmemory-shared-store",
            adsPointCount,
            adsNumericCount,
            adsDevice.BatchCount,
            [
                new OwnerIsolationSummary("simulator", otherOwnerPointCount, "good"),
                new OwnerIsolationSummary("modbusSimulated", otherOwnerPointCount, "good"),
            ],
            new MultiProtocolStopResult(
                stoppedAdsState,
                6,
                adsBadCount,
                adsNullCount,
                adsContinuityCleared,
                300,
                otherGoodAtStop,
                otherMutatedAtStop),
            new MultiProtocolRecoveryResult(
                "Run",
                5,
                adsGoodCount,
                adsBadAfterRecovery,
                numericIncreasedCount,
                numericExpectedCount,
                allNumericIncreased,
                otherGoodAtRecovery,
                otherMutatedAtRecovery),
            "Stop (AdsState=6) immediately publishes (null,'bad') to every ADS point and clears numeric " +
            "ContinuityId to null (trend break); Run recovery allocates strictly greater ContinuityId values " +
            "for every numeric ADS point while other protocol owners remain untouched and good.",
            true,
            fake.DisposeCount);
    }

    private static bool OtherOwnersMatch(
        IReadOnlyDictionary<string, TagRuntimeValue> current,
        IReadOnlyDictionary<string, TagRuntimeValue> baseline,
        out int changed)
    {
        changed = 0;
        foreach (var pair in baseline)
        {
            if (!current.TryGetValue(pair.Key, out var now))
            {
                changed++;
                continue;
            }
            if (!string.Equals(now.Quality, pair.Value.Quality, StringComparison.Ordinal) ||
                now.ContinuityId != pair.Value.ContinuityId ||
                !JsonElement.DeepEquals(now.Value, pair.Value.Value))
            {
                changed++;
            }
        }
        return changed == 0;
    }

    private static ProjectSnapshot MakeSnapshot(
        string mode, IReadOnlyList<DeviceDefinition> devices, IReadOnlyList<TagDefinition> tags)
    {
        var project = new ProjectDefinition(
            HmiJson.SchemaVersion,
            "ads-bench",
            "ADS Offline Benchmark",
            "main",
            "engineering-light",
            mode,
            [new("main", "Main", "screens/main.json")]);
        var catalog = new TagCatalog(HmiJson.SchemaVersion, devices, tags);
        return new ProjectSnapshot(
            "ads-bench",
            new ProjectFile<ProjectDefinition>(
                "project.json", project, JsonSerializer.SerializeToElement(project, HmiJson.Options), [], "p1"),
            new ProjectFile<TagCatalog>(
                "tags.json", catalog, JsonSerializer.SerializeToElement(catalog, HmiJson.Options), [], "t1"),
            new ProjectFile<WidgetBundle>(
                "widgets.json",
                new WidgetBundle(HmiJson.SchemaVersion, []),
                JsonSerializer.SerializeToElement(new WidgetBundle(HmiJson.SchemaVersion, []), HmiJson.Options),
                [],
                "w1"),
            new Dictionary<string, ProjectFile<ScreenDefinition>>(StringComparer.Ordinal));
    }

    private sealed record Measured<T>(T Result, double ElapsedMs);

    private static Measured<T> Measure<T>(Func<T> action)
    {
        var stopwatch = Stopwatch.StartNew();
        var result = action();
        stopwatch.Stop();
        return new Measured<T>(result, stopwatch.Elapsed.TotalMilliseconds);
    }

    private static (T Result, double ElapsedMs) MeasureAndReturn<T>(Func<T> action)
    {
        var stopwatch = Stopwatch.StartNew();
        var result = action();
        stopwatch.Stop();
        return (result, stopwatch.Elapsed.TotalMilliseconds);
    }

    private static IReadOnlyDictionary<string, int> Distribution(IEnumerable<AdsSymbolNode> nodes)
    {
        var counts = new SortedDictionary<string, int>(StringComparer.Ordinal);
        foreach (var node in nodes)
            counts[node.RawType] = counts.GetValueOrDefault(node.RawType) + 1;
        return counts;
    }

    private static CycleStats ComputeStats(IReadOnlyList<double> samples)
    {
        var sorted = samples.OrderBy(value => value).ToArray();
        var mean = sorted.Average();
        var under = sorted.Count(value => value <= 50.0);
        return new CycleStats(
            Round(mean),
            Round(sorted[0]),
            Round(Percentile(sorted, 0.50)),
            Round(Percentile(sorted, 0.95)),
            Round(Percentile(sorted, 0.99)),
            Round(sorted[^1]),
            sorted.Length,
            Round((double)under / sorted.Length),
            under);

        static double Percentile(double[] values, double percentile)
        {
            if (values.Length == 0) return 0;
            var rank = (int)Math.Ceiling(percentile * values.Length) - 1;
            return values[Math.Clamp(rank, 0, values.Length - 1)];
        }
    }

    private static double Median(IEnumerable<double> samples)
    {
        var sorted = samples.OrderBy(value => value).ToArray();
        if (sorted.Length == 0) return 0;
        var middle = sorted.Length / 2;
        return sorted.Length % 2 == 1
            ? sorted[middle]
            : (sorted[middle - 1] + sorted[middle]) / 2.0;
    }

    private static MemorySample CaptureMemory()
    {
        var heap = GC.GetTotalMemory(forceFullCollection: true) / (1024.0 * 1024.0);
        using var process = Process.GetCurrentProcess();
        process.Refresh();
        var workingSet = process.WorkingSet64 / (1024.0 * 1024.0);
        return new MemorySample(heap, workingSet, GC.CollectionCount(0), GC.CollectionCount(2));
    }

    private static double ElapsedMs(long startTimestamp) =>
        Stopwatch.GetElapsedTime(startTimestamp).TotalMilliseconds;

    private static double Round(double value) => Math.Round(value, 4, MidpointRounding.AwayFromZero);
}

public static class DataBytes
{
    public static byte[] Encode(string rawType, int seed, int byteLength)
    {
        var data = new byte[byteLength];
        switch (rawType.ToUpperInvariant())
        {
            case "LREAL":
                BinaryPrimitives.WriteDoubleLittleEndian(data, 12.5 + (seed % 1000) * 0.25);
                break;
            case "REAL":
                BinaryPrimitives.WriteSingleLittleEndian(data, 4.5f + (seed % 1000) * 0.125f);
                break;
            case "BOOL":
            case "BIT":
                data[0] = (byte)(seed % 2 == 0 ? 1 : 0);
                break;
            case "INT":
                BinaryPrimitives.WriteInt16LittleEndian(data, (short)((seed % 200) - 100));
                break;
            case "SINT":
                data[0] = unchecked((byte)(sbyte)((seed % 200) - 100));
                break;
            case "UINT":
            case "WORD":
                BinaryPrimitives.WriteUInt16LittleEndian(data, (ushort)(seed % 65536));
                break;
            case "USINT":
            case "BYTE":
                data[0] = (byte)(seed % 256);
                break;
            case "DINT":
                BinaryPrimitives.WriteInt32LittleEndian(data, seed * 17 - 1000);
                break;
            case "UDINT":
            case "DWORD":
                BinaryPrimitives.WriteUInt32LittleEndian(data, unchecked((uint)(seed * 17 + 1000)));
                break;
            default:
                if (rawType.StartsWith("STRING(", StringComparison.OrdinalIgnoreCase))
                {
                    var payload = Encoding.UTF8.GetBytes($"BENCH-{seed:D4}");
                    Array.Copy(payload, data, Math.Min(payload.Length, Math.Max(0, data.Length - 1)));
                    break;
                }
                throw new InvalidOperationException($"No offline byte encoder for raw type '{rawType}'.");
        }
        return data;
    }
}
