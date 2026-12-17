namespace Hmi.AdsBench;

public sealed record CycleStats(
    double Mean,
    double Min,
    double P50,
    double P95,
    double P99,
    double Max,
    int SampleCount,
    double Under50MsRate,
    int Under50MsCount);

public sealed record TopLevelLoadStats(
    bool ExcludeSystemVars,
    int TotalCount,
    int VisibleCount,
    int SystemHiddenCount,
    int BindableCount,
    bool Truncated,
    double ElapsedMs);

public sealed record TopLevelLoadBench(TopLevelLoadStats SystemFilterEnabled, TopLevelLoadStats SystemFilterDisabled);

public sealed record FullExpansionStats(
    bool ExcludeSystemVars,
    int BindableLeafCount,
    int MaxNestingDepth,
    IReadOnlyDictionary<string, int> TypeDistribution,
    double ElapsedMs);

public sealed record FullExpansionBench(
    FullExpansionStats SystemFilterEnabled,
    FullExpansionStats SystemFilterDisabled,
    int SystemHiddenBindableLeafCount,
    int RawLeafCountIncludingUnsupported,
    int RawSystemLeafCount,
    IReadOnlyDictionary<string, int> RawLeafTypeDistribution);

public sealed record QualifiedOnlyGvlBench(string Root, int LeafCount, IReadOnlyList<string> SamplePaths);

public sealed record OneBasedArrayDimension(int LowerBound, int UpperBound, int ElementCount);

public sealed record OneBasedArrayInfo(
    string Path,
    string ArrayBounds,
    IReadOnlyList<OneBasedArrayDimension> Dimensions,
    int ElementCount,
    IReadOnlyList<string> SamplePaths);

public sealed record OneBasedArraysBench(OneBasedArrayInfo OneDimensionalThree, OneBasedArrayInfo OneDimensionalSix,
    OneBasedArrayInfo TwoDimensional);

public sealed record SearchBench(string Term, int ResultCount, int TotalMatched, bool Truncated,
    double ElapsedMsMedian, double ElapsedMsMin, int MeasuredRuns, IReadOnlyList<string> SamplePaths);

public sealed record StopTransitionBench(
    string AdsState,
    int RawAdsState,
    string PlanDeviceState,
    int AdsBadCount,
    int AdsNullCount,
    int NumericContinuityClearedCount,
    int SumReadCallsDuringStopCycle);

public sealed record RecoveryTransitionBench(
    string AdsState,
    int RawAdsState,
    int AdsGoodCount,
    int AdsBadCount,
    int NumericContinuityIncreasedCount,
    int NumericContinuityExpectedCount,
    bool AllNumericContinuityIdsIncreased);

public sealed record TmcPipelineBench(
    string Layer,
    int TagCount,
    int ReadBatchSize,
    int BatchCount,
    int InitialGoodCycles,
    bool AllGoodOnRun,
    int NumericLeafCount,
    IReadOnlyDictionary<string, int> TypeDistribution,
    StopTransitionBench Stop,
    RecoveryTransitionBench Recovery,
    int PlanActiveHandleCount,
    string PlanDeviceState,
    bool HandlesReleasedOnCleanup,
    int ClientDisposeCount,
    bool NoTwinCatNetworkUsed);

public sealed record NonDestructiveImportStats(
    int SelectedSymbols,
    int ExistingPreserved,
    int Created,
    int TypeConflicts,
    int Unsupported,
    int CuratedTags,
    int CuratedFieldChecks,
    int CuratedFieldsPreserved,
    int ConflictsUnchanged,
    int ValidationErrorCount,
    double ElapsedMs);

public sealed record NonDestructiveImportBench(
    string Layer,
    IReadOnlyList<string> PreservedFieldsContract,
    NonDestructiveImportStats CleanReimport,
    NonDestructiveImportStats MixedReimport);

public sealed record TmcBenchmark(
    string Layer,
    int DataTypeCount,
    int DataAreaSymbolCount,
    int TopLevelRootCount,
    int RawLeafCount,
    int RawSystemLeafCount,
    int UserRawLeafCount,
    IReadOnlyDictionary<string, int> RawLeafTypeDistribution,
    TopLevelLoadBench TopLevelLoad,
    FullExpansionBench FullExpansion,
    QualifiedOnlyGvlBench QualifiedOnlyGvl,
    OneBasedArraysBench OneBasedArrays,
    SearchBench Search,
    TmcPipelineBench PollingPipeline,
    NonDestructiveImportBench NonDestructiveImport);

public sealed record HandleRegistrationStats(
    double InitialCreateMs,
    int InitialCreateBatches,
    int InitialHandleCount,
    double InitialCycleMs);

public sealed record TransportBench(
    string Transport,
    double? RttMsPerBatch,
    int? BatchesPerCycle,
    double? TheoreticalExtraRttMsPerCycle,
    CycleStats CycleMs,
    double EstimatedThroughputCyclesPerSec);

public sealed record HandleRebuildScenario(
    string Trigger,
    int ReleasedHandleCount,
    int CreatedHandleCount,
    int ProbeRounds,
    double ClientHandleLifecycleMs,
    double AttemptToSymbolsReloadedMs,
    double RecoveryCycleMs,
    IReadOnlyList<double> AttemptToSymbolsReloadedSamplesMs);

public sealed record HandleRebuildBench(HandleRebuildScenario SymbolVersionChange, HandleRebuildScenario AllHandlesInvalidated);

public sealed record MemoryDeltaBench(
    double GcHeapBeforeMB,
    double GcHeapAfterMB,
    double GcHeapDeltaMB,
    double WorkingSetBeforeMB,
    double WorkingSetAfterMB,
    double WorkingSetDeltaMB,
    int Gen0CollectionsDelta,
    int Gen2CollectionsDelta);

public sealed record ScaleVerificationBench(
    int StoreEntryCount,
    int GoodCount,
    int BadCount,
    string PlanDeviceState,
    string AdsState,
    uint? SymbolVersion,
    int ActiveHandleCount,
    int BatchCount,
    bool HandlesReleasedOnCleanup,
    int ClientDisposeCount);

public sealed record ScaleBenchmark(
    int PointCount,
    int BatchCount,
    IReadOnlyDictionary<string, int> TypeDistribution,
    double SymbolTreeBuildMs,
    double SymbolTreeAndHandleRegistrationMs,
    double TagCatalogAndPlanBuildMs,
    HandleRegistrationStats HandleRegistration,
    TransportBench ZeroLatencyEngine,
    TransportBench SimulatedLanRtt,
    HandleRebuildBench HandleRebuild,
    MemoryDeltaBench Memory,
    ScaleVerificationBench Verification);

public sealed record OwnerIsolationSummary(string OwnerKind, int PointCount, string ExpectedQuality);

public sealed record MultiProtocolStopResult(
    string AdsState,
    int RawAdsState,
    int AdsBadCount,
    int AdsNullValueCount,
    int AdsNumericContinuityClearedCount,
    int OtherOwnerTotal,
    int OtherOwnerGoodCount,
    int OtherOwnerMutatedCount);

public sealed record MultiProtocolRecoveryResult(
    string AdsState,
    int RawAdsState,
    int AdsGoodCount,
    int AdsBadCount,
    int NumericContinuityIncreasedCount,
    int NumericContinuityExpectedCount,
    bool AllNumericContinuityIdsIncreased,
    int OtherOwnerGoodCount,
    int OtherOwnerMutatedCount);

public sealed record MultiProtocolIsolationBench(
    string Layer,
    int AdsPointCount,
    int AdsNumericPointCount,
    int AdsBatchCount,
    IReadOnlyList<OwnerIsolationSummary> OtherOwners,
    MultiProtocolStopResult Stop,
    MultiProtocolRecoveryResult Recovery,
    string ContinuitySemantics,
    bool HandlesReleasedOnCleanup,
    int ClientDisposeCount);

public sealed record BackendScaleBenchmarks(
    string Layer,
    string TransportNote,
    int WarmupCycles,
    int MeasuredCycles,
    int ReadBatchSize,
    IReadOnlyDictionary<string, int> TypeMixPercent,
    IReadOnlyList<ScaleBenchmark> Scales,
    MultiProtocolIsolationBench MultiProtocolIsolation);
