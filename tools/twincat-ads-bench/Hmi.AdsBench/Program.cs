using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Hmi.AdsBench;

public static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    public static async Task<int> Main(string[] args)
    {
        try
        {
            return await RunAsync(args);
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"AdsBench failed: {error.GetType().Name}: {SanitizeMessage(error.Message)}");
            return 1;
        }
    }

    private static async Task<int> RunAsync(string[] args)
    {
        var options = ParseArguments(args);
        var repoRoot = Path.GetFullPath(options.RepoRoot ?? Environment.CurrentDirectory);
        var externalRoot = options.ExternalRoot
            ?? Environment.GetEnvironmentVariable("HMI_ADS_BENCH_EXTERNAL_ROOT");
        if (string.IsNullOrWhiteSpace(externalRoot))
            throw new ArgumentException(
                "Missing external read-only sample root. Pass --external-root <dir> or set HMI_ADS_BENCH_EXTERNAL_ROOT.");
        externalRoot = Path.GetFullPath(externalRoot);
        var outputPath = Path.GetFullPath(options.OutputPath
            ?? Path.Combine(repoRoot, "tools", "twincat-ads-bench", "results", "bench-metrics.json"));

        if (options.VerifyIntegrityOnly)
            return VerifyIntegrityOnly(repoRoot, externalRoot, outputPath);

        // Baseline hashes MUST be captured before any copy or parse of read-only samples.
        var before = Integrity.Compute(repoRoot, externalRoot);

        var tempDirectory = Path.Combine(Path.GetTempPath(), "hmi-ads-bench-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tempDirectory);
        var tempTmcPath = Path.Combine(tempDirectory, "Application.tmc");
        bool tempCopyDeleted;
        bool tempDirectoryRemoved;
        TmcBenchmark tmcBenchmark;
        BackendScaleBenchmarks scaleBenchmarks;
        try
        {
            var sourceTmc = Directory.EnumerateFiles(externalRoot, "Application.tmc", SearchOption.AllDirectories)
                .SingleOrDefault() ?? throw new FileNotFoundException(
                "Expected exactly one Application.tmc inside the external read-only sample root.");
            File.Copy(sourceTmc, tempTmcPath, overwrite: false);

            var parsed = TmcParser.Parse(tempTmcPath);
            Console.WriteLine(
                $"TMC isolated copy parsed: dataTypes={parsed.DataTypeCount}, symbols={parsed.DataAreaSymbolCount}, " +
                $"rawLeaves={parsed.RawLeafCount}, userRawLeaves={parsed.UserRawLeafCount}, " +
                $"maxNestingDepth={parsed.MaxNestingDepth}.");

            tmcBenchmark = await Benchmarks.RunTmcBenchmarkAsync(parsed, "ads-tmc");
            Console.WriteLine(
                $"TMC symbol tree: bindableLeaves={tmcBenchmark.FullExpansion.SystemFilterEnabled.BindableLeafCount}, " +
                $"search={tmcBenchmark.Search.ResultCount}, batches={tmcBenchmark.PollingPipeline.BatchCount}.");

            scaleBenchmarks = await Benchmarks.RunBackendScaleBenchmarksAsync();
            Console.WriteLine(
                "Backend scales completed: " +
                string.Join(", ", scaleBenchmarks.Scales.Select(scale =>
                    $"{scale.PointCount}pt zeroLatencyP95={scale.ZeroLatencyEngine.CycleMs.P95}ms " +
                    $"simRttP95={scale.SimulatedLanRtt.CycleMs.P95}ms")) + ".");
        }
        finally
        {
            DeleteTempWorkspace(tempDirectory, tempTmcPath, out tempCopyDeleted, out tempDirectoryRemoved);
        }

        if (!tempCopyDeleted || !tempDirectoryRemoved)
            throw new IOException("Temporary benchmark workspace was not fully removed.");

        var after = Integrity.Compute(repoRoot, externalRoot);
        var identical = Integrity.Matches(before, after);
        if (!identical)
            throw new InvalidOperationException("Read-only sample SHA-256 baseline changed during the benchmark run.");

        var output = BuildOutput(tmcBenchmark, scaleBenchmarks, before, after, identical,
            tempCopyDeleted, tempDirectoryRemoved);
        var json = JsonSerializer.Serialize(output, JsonOptions) + "\n";
        AssertSanitized(json, repoRoot, externalRoot);
        JsonDocument.Parse(json);

        Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
        await File.WriteAllTextAsync(outputPath, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        Console.WriteLine($"Wrote sanitized benchmark metrics: {Path.GetRelativePath(repoRoot, outputPath).Replace('\\', '/')}");
        Console.WriteLine("Read-only integrity before/after: identical=true; temporary workspace removed=true.");
        return 0;
    }

    private sealed record ParsedArguments(
        string? RepoRoot,
        string? ExternalRoot,
        string? OutputPath,
        bool VerifyIntegrityOnly);

    private static ParsedArguments ParseArguments(string[] args)
    {
        string? repoRoot = null;
        string? externalRoot = null;
        string? outputPath = null;
        var verifyOnly = false;
        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            string? Next()
            {
                if (i + 1 >= args.Length) throw new ArgumentException($"Missing value for {arg}.");
                return args[++i];
            }
            switch (arg)
            {
                case "--repo-root": repoRoot = Next(); break;
                case "--external-root": externalRoot = Next(); break;
                case "--output": outputPath = Next(); break;
                case "--verify-integrity-only": verifyOnly = true; break;
                default: throw new ArgumentException($"Unknown argument: {arg}");
            }
        }
        return new ParsedArguments(repoRoot, externalRoot, outputPath, verifyOnly);
    }

    private static Dictionary<string, object?> BuildOutput(
        TmcBenchmark tmcBenchmark,
        BackendScaleBenchmarks scaleBenchmarks,
        IntegritySnapshot before,
        IntegritySnapshot after,
        bool identical,
        bool tempCopyDeleted,
        bool tempDirectoryRemoved)
    {
        return new Dictionary<string, object?>
        {
            ["schemaVersion"] = "1.0",
            ["task"] = "WP-8-07A",
            ["title"] = "Offline reproducible TwinCAT ADS read-only benchmark suite (100/500/1000/5000 points)",
            ["generatedAtUtc"] = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture),
            ["measurementLayers"] = new Dictionary<string, object?>
            {
                ["tmcSymbolTree"] = "offline isolated %TEMP% copy of read-only Application.tmc; real AdsSymbolTreeBuilder",
                ["backendAdsPipeline"] =
                    "offline high-fidelity in-memory IAdsReadOnlyClient -> real AdsSymbolTreeBuilder, AdsPollingPlan, " +
                    "AdsPoller, AdsValueDecoder and InMemoryTagStore; no network, no ADS router, no physical PLC",
                ["frontendVirtualTree"] =
                    "offline Node microbench of real frontend/src/tags/import/adsTree.ts " +
                    "(flattenAdsTree/computeVirtualWindow)",
                ["liveTwinCatValidation"] = "not executed in WP-8-07A; deferred to WP-8-07B",
            },
            ["environment"] = new Dictionary<string, object?>
            {
                ["runtime"] = "net10.0",
                ["framework"] = RuntimeInformation.FrameworkDescription,
                ["osFamily"] = RuntimeInformation.IsOSPlatform(OSPlatform.Windows) ? "Windows" : "Other",
                ["processorCount"] = Environment.ProcessorCount,
                ["is64BitProcess"] = Environment.Is64BitProcess,
                ["processArchitecture"] = RuntimeInformation.ProcessArchitecture.ToString(),
            },
            ["readOnlyIntegrity"] = new Dictionary<string, object?>
            {
                ["hashAlgorithm"] = "SHA-256",
                ["treeHashScheme"] = Integrity.Scheme,
                ["lockedFilePolicy"] =
                    "A file exclusively locked by another process is never modified or forced open; " +
                    "its byte length and lastWriteTimeUtc ticks bind into the deterministic tree hash " +
                    "(metadataOnlyFileCount in each before/after summary). " +
                    "TwinCAT session lock files (*.~u, actively refreshed by an external IDE process) " +
                    "are never opened and are counted in excludedVolatileFileCount.",
                ["before"] = SnapshotNode(before),
                ["after"] = SnapshotNode(after),
                ["identical"] = identical,
                ["temporaryWorkspace"] = new Dictionary<string, object?>
                {
                    ["location"] = "system-temp",
                    ["tempCopyDeleted"] = tempCopyDeleted,
                    ["tempDirectoryRemoved"] = tempDirectoryRemoved,
                },
            },
            ["untitled3Tc3SymbolTree"] = tmcBenchmark,
            ["backendScaleBenchmarks"] = scaleBenchmarks,
            ["liveTwinCatValidation"] = new Dictionary<string, object?>
            {
                ["status"] = "not-run",
                ["deferredTo"] = "WP-8-07B",
                ["note"] =
                    "All metrics in this file are offline high-fidelity controllable benchmark results. " +
                    "No TwinCAT service, ADS port, TcXaeShell process or physical PLC was touched.",
            },
        };
    }

    private static JsonObject SnapshotNode(IntegritySnapshot snapshot) => new()
    {
        ["externalUntitled3Tc3"] = JsonSerializer.SerializeToNode(snapshot.ExternalUntitled3Tc3, JsonOptions),
        ["historicalFameView200423"] = JsonSerializer.SerializeToNode(snapshot.HistoricalFameView200423, JsonOptions),
        ["historicalScreenshots"] = JsonSerializer.SerializeToNode(snapshot.HistoricalScreenshots, JsonOptions),
    };

    private static int VerifyIntegrityOnly(string repoRoot, string externalRoot, string outputPath)
    {
        if (!File.Exists(outputPath))
            throw new FileNotFoundException("Benchmark metrics file does not exist for integrity re-verification.");
        var text = File.ReadAllText(outputPath, Encoding.UTF8);
        var root = JsonNode.Parse(text)?.AsObject()
            ?? throw new InvalidDataException("Benchmark metrics file is not a JSON object.");
        var integrity = root["readOnlyIntegrity"]?.AsObject()
            ?? throw new InvalidDataException("Benchmark metrics file has no readOnlyIntegrity node.");
        var beforeNode = integrity["before"]
            ?? throw new InvalidDataException("Benchmark metrics file has no readOnlyIntegrity.before node.");

        var current = Integrity.Compute(repoRoot, externalRoot);
        var currentNode = SnapshotNode(current);
        var matches = JsonNode.DeepEquals(beforeNode, currentNode);
        integrity["after"] = currentNode;
        integrity["identical"] = matches;
        root["integrityReverifiedAtUtc"] = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture);

        var json = root.ToJsonString(JsonOptions) + "\n";
        AssertSanitized(json, repoRoot, externalRoot);
        JsonDocument.Parse(json);
        File.WriteAllText(outputPath, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        Console.WriteLine($"Integrity re-verification after all benchmarks: identical={matches.ToString().ToLowerInvariant()}.");
        return matches ? 0 : 1;
    }

    private static void DeleteTempWorkspace(string tempDirectory, string tempTmcPath,
        out bool tempCopyDeleted, out bool tempDirectoryRemoved)
    {
        tempCopyDeleted = false;
        tempDirectoryRemoved = false;
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                if (File.Exists(tempTmcPath)) File.Delete(tempTmcPath);
                if (Directory.Exists(tempDirectory)) Directory.Delete(tempDirectory, recursive: true);
            }
            catch (IOException) when (attempt < 2)
            {
                Thread.Sleep(50);
            }
            catch (UnauthorizedAccessException) when (attempt < 2)
            {
                Thread.Sleep(50);
            }
            tempCopyDeleted = !File.Exists(tempTmcPath);
            tempDirectoryRemoved = !Directory.Exists(tempDirectory);
            if (tempCopyDeleted && tempDirectoryRemoved) break;
        }
    }

    private static void AssertSanitized(string json, string repoRoot, string externalRoot)
    {
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        foreach (var forbidden in new[] { repoRoot, externalRoot, profile }.Where(value => !string.IsNullOrWhiteSpace(value)))
        {
            if (json.Contains(forbidden, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Sanitization check failed: output contains an absolute local path.");
        }
        if (Regex.IsMatch(json, @"[A-Za-z]:\\"))
            throw new InvalidOperationException("Sanitization check failed: output contains a drive-qualified path.");
        if (Regex.IsMatch(json, @"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])"))
            throw new InvalidOperationException("Sanitization check failed: output contains an IPv4 address.");
    }

    private static string SanitizeMessage(string message)
    {
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!string.IsNullOrEmpty(profile))
            message = message.Replace(profile, "<user-profile>", StringComparison.OrdinalIgnoreCase);
        return Regex.Replace(message, @"[A-Za-z]:\\[^\s""']+", "<local-path>");
    }
}
