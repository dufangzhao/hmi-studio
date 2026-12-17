using TwinCAT.Ads;

namespace Hmi.Runtime.Ads;

public enum AdsStateKind
{
    Invalid = 0,
    Idle = 1,
    Reset = 2,
    Init = 3,
    Start = 4,
    Run = 5,
    Stop = 6,
    SaveConfig = 7,
    LoadConfig = 8,
    PowerFailure = 9,
    PowerGood = 10,
    Error = 11,
    Shutdown = 12,
    Suspend = 13,
    Resume = 14,
    Config = 15,
    Reconfig = 16,
    Stopping = 17,
    Incompatible = 18,
    Exception = 19,
    Unknown = 255,
}

public static class AdsErrorCodes
{
    public const int NoError = (int)AdsErrorCode.NoError;
    public const int TargetPortNotFound = (int)AdsErrorCode.TargetPortNotFound;
    public const int TargetMachineNotFound = (int)AdsErrorCode.TargetMachineNotFound;
    public const int DeviceInvalidGroup = (int)AdsErrorCode.DeviceInvalidGroup;
    public const int DeviceInvalidOffset = (int)AdsErrorCode.DeviceInvalidOffset;
    public const int DeviceInvalidSize = (int)AdsErrorCode.DeviceInvalidSize;
    public const int DeviceSymbolNotFound = (int)AdsErrorCode.DeviceSymbolNotFound;
    public const int DeviceSymbolVersionInvalid = (int)AdsErrorCode.DeviceSymbolVersionInvalid;
    public const int DeviceInvalidState = (int)AdsErrorCode.DeviceInvalidState;
    public const int DeviceSymbolNotActive = (int)AdsErrorCode.DeviceSymbolNotActive;
    public const int ClientSyncTimeout = (int)AdsErrorCode.ClientSyncTimeOut;
    public const int ClientPortNotOpen = (int)AdsErrorCode.ClientPortNotOpen;

    public static bool IsHandleInvalidation(int errorCode) => errorCode is
        DeviceSymbolNotFound or
        DeviceInvalidSize or
        DeviceSymbolVersionInvalid or
        DeviceSymbolNotActive or
        DeviceInvalidGroup or
        DeviceInvalidOffset;

    public static string Format(int errorCode, string? errorName = null)
    {
        if (!string.IsNullOrWhiteSpace(errorName)) return $"{errorName} (0x{errorCode:X})";
        var enumName = Enum.IsDefined(typeof(AdsErrorCode), (AdsErrorCode)errorCode)
            ? ((AdsErrorCode)errorCode).ToString()
            : null;
        return enumName is not null ? $"{enumName} (0x{errorCode:X})" : $"0x{errorCode:X}";
    }
}

public sealed record AdsDeviceStateInfo(
    AdsStateKind State,
    short RawAdsState,
    ushort DeviceState,
    uint? SymbolVersion = null)
{
    public bool IsRunning => State == AdsStateKind.Run;
}

public sealed record AdsHandleCreateResult(
    string SymbolPath,
    uint Handle,
    int ErrorCode,
    string? ErrorName = null)
{
    public bool Succeeded => ErrorCode == AdsErrorCodes.NoError && Handle != 0;
}

public sealed record AdsHandleReadRequest(uint Handle, int ByteLength);

public sealed record AdsHandleReadItem(
    uint Handle,
    int ErrorCode,
    ReadOnlyMemory<byte> Data,
    string? ErrorName = null)
{
    public bool Succeeded => ErrorCode == AdsErrorCodes.NoError;
}

public sealed record AdsSumReadResult(
    int OverallErrorCode,
    IReadOnlyList<AdsHandleReadItem> Items,
    string? OverallErrorName = null)
{
    public bool OverallSucceeded => OverallErrorCode == AdsErrorCodes.NoError;
}

public sealed class AdsClientException(string code, string message, int? adsErrorCode = null, Exception? innerException = null)
    : Exception(message, innerException)
{
    public string Code { get; } = code;
    public int? AdsErrorCode { get; } = adsErrorCode;
}

/// <summary>
/// Strictly read-only ADS transport abstraction. By design, no write, control-state mutation,
/// or symbol mutation methods exist on this contract.
/// </summary>
public interface IAdsReadOnlyClient : IAsyncDisposable
{
    Task ConnectAsync(AdsEndpoint endpoint, TimeSpan timeout, CancellationToken ct);
    Task<AdsDeviceStateInfo> ReadStateAsync(CancellationToken ct);
    Task<IReadOnlyList<AdsRawSymbol>> LoadSymbolsAsync(CancellationToken ct);
    Task<IReadOnlyList<AdsHandleCreateResult>> CreateVariableHandlesAsync(IReadOnlyList<string> symbolPaths, CancellationToken ct);
    Task ReleaseVariableHandlesAsync(IReadOnlyList<uint> handles, CancellationToken ct);
    Task<AdsSumReadResult> SumHandleReadAsync(IReadOnlyList<AdsHandleReadRequest> requests, CancellationToken ct);
}

public interface IAdsReadOnlyClientFactory
{
    IAdsReadOnlyClient Create();
}
