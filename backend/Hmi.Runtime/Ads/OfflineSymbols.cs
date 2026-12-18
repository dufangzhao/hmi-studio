namespace Hmi.Runtime.Ads;

/// <summary>Uploaded bytes with a logical relative name. Path is never a host file path.</summary>
public sealed record OfflineInputFile(string Path, byte[] Content);

public sealed record OfflineSymbolSet(
    string Origin,
    string? PlcProject,
    IReadOnlyList<AdsRawSymbol> Roots,
    bool Complete,
    IReadOnlyList<string> Warnings);
