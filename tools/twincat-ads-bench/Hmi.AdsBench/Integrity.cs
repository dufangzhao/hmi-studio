using System.Security.Cryptography;
using System.Text;

namespace Hmi.AdsBench;

public sealed record SampleIntegrity(
    string Label,
    int FileCount,
    long TotalBytes,
    string TreeSha256,
    int ContentHashedFileCount,
    int MetadataOnlyFileCount,
    int ExcludedVolatileFileCount,
    IReadOnlyDictionary<string, string> KeyFileHashes);

public sealed record IntegritySnapshot(
    string HashAlgorithm,
    string TreeHashScheme,
    SampleIntegrity ExternalUntitled3Tc3,
    SampleIntegrity HistoricalFameView200423,
    SampleIntegrity HistoricalScreenshots);

public static class Integrity
{
    public const string Scheme =
        "SHA-256 over concat(sorted '<fileSha256>  <forward-slash-relative-path>\\n' lines); " +
        "an exclusively locked file contributes 'LOCKED:<byteLength>:<lastWriteTimeUtcTicks>' instead of content; " +
        "TwinCAT session lock files (*.~u, refreshed by an external IDE process) are excluded from the hash and counted separately";

    public static IntegritySnapshot Compute(string repoRoot, string externalRoot)
    {
        var externalKeyHashes = new[] { "Application.tmc" };
        var external = HashDirectory(externalRoot, "external-project-untitled3-tc3", externalKeyHashes);
        var fameView = HashDirectory(
            Path.Combine(repoRoot, "东方电气上位机_200423"),
            "historical-fameview-reference",
            []);
        var screenshots = HashDirectory(
            Path.Combine(repoRoot, "界面截图"),
            "historical-screenshots",
            []);
        return new IntegritySnapshot("SHA-256", Scheme, external, fameView, screenshots);
    }

    public static bool Matches(IntegritySnapshot before, IntegritySnapshot after) =>
        SameSample(before.ExternalUntitled3Tc3, after.ExternalUntitled3Tc3) &&
        SameSample(before.HistoricalFameView200423, after.HistoricalFameView200423) &&
        SameSample(before.HistoricalScreenshots, after.HistoricalScreenshots);

    public static SampleIntegrity HashDirectory(string root, string label, IReadOnlyList<string> keyFileNames)
    {
        var fullRoot = Path.GetFullPath(root);
        if (!Directory.Exists(fullRoot))
            throw new DirectoryNotFoundException($"Read-only sample directory is missing for '{label}'.");

        var files = Directory.EnumerateFiles(fullRoot, "*", SearchOption.AllDirectories)
            .Select(path => (Full: path, Relative: Path.GetRelativePath(fullRoot, path).Replace('\\', '/')))
            .OrderBy(item => item.Relative, StringComparer.Ordinal)
            .ToArray();

        var manifest = new StringBuilder();
        var keyHashes = new SortedDictionary<string, string>(StringComparer.Ordinal);
        long totalBytes = 0;
        int contentHashed = 0, metadataOnly = 0, excludedVolatile = 0;

        foreach (var file in files)
        {
            if (IsVolatileSessionLockFile(Path.GetFileName(file.Full)))
            {
                // TwinCAT/IDE session lock files (*.~u, *.~u~) are actively rewritten/renamed by
                // an external process and are skipped before any FileInfo or open call.
                excludedVolatile++;
                continue;
            }
            var info = new FileInfo(file.Full);
            long length;
            string? hash = null;
            try
            {
                using var stream = new FileStream(
                    file.Full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                length = stream.Length;
                hash = Convert.ToHexStringLower(SHA256.HashData(stream));
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                // A file exclusively locked by another process (for example an IDE index) must not be
                // touched or forced open. Bind its metadata into the deterministic tree hash instead.
                length = info.Length;
                metadataOnly++;
                manifest.Append("LOCKED:").Append(length).Append(':')
                    .Append(info.LastWriteTimeUtc.Ticks).Append("  ").Append(file.Relative).Append('\n');
            }

            totalBytes += length;
            if (hash is not null)
            {
                contentHashed++;
                manifest.Append(hash).Append("  ").Append(file.Relative).Append('\n');
                foreach (var keyName in keyFileNames)
                {
                    if (string.Equals(Path.GetFileName(file.Full), keyName, StringComparison.OrdinalIgnoreCase))
                        keyHashes[keyName] = hash;
                }
            }
        }

        if (keyFileNames.Count > 0)
        {
            foreach (var keyName in keyFileNames)
            {
                if (!keyHashes.ContainsKey(keyName))
                    throw new IOException($"Expected key file '{keyName}' could not be read in '{label}'.");
            }
        }

        var treeHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(manifest.ToString())));
        return new SampleIntegrity(label, contentHashed + metadataOnly, totalBytes, treeHash, contentHashed,
            metadataOnly, excludedVolatile, new SortedDictionary<string, string>(keyHashes, StringComparer.Ordinal));
    }

    private static bool IsVolatileSessionLockFile(string fileName) =>
        fileName.Contains("~u", StringComparison.OrdinalIgnoreCase) ||
        fileName.EndsWith(".lck", StringComparison.OrdinalIgnoreCase);

    private static bool SameSample(SampleIntegrity first, SampleIntegrity second) =>
        first.FileCount == second.FileCount &&
        first.TotalBytes == second.TotalBytes &&
        string.Equals(first.TreeSha256, second.TreeSha256, StringComparison.Ordinal) &&
        first.ContentHashedFileCount == second.ContentHashedFileCount &&
        first.MetadataOnlyFileCount == second.MetadataOnlyFileCount &&
        first.KeyFileHashes.Count == second.KeyFileHashes.Count &&
        first.KeyFileHashes.All(pair =>
            second.KeyFileHashes.TryGetValue(pair.Key, out var value) &&
            string.Equals(pair.Value, value, StringComparison.Ordinal));
}
