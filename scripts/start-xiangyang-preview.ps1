param(
    [switch]$NoBrowser,
    [string]$Screen = 'special-bench'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 5180
$url = "http://127.0.0.1:$port"
$project = Join-Path $root 'projects\xiangyang-crrc'
$web = Join-Path $root 'frontend\dist'
$manifests = Join-Path $root 'schemas\widget-manifests.bundle.json'

function Test-XiangyangPreview {
    try {
        $info = Invoke-RestMethod -Uri "$url/api/project" -TimeoutSec 3 -UseBasicParsing
        return $info.project.id -eq 'xiangyang-crrc' -and
            $info.project.dataSourceMode -eq 'simulator' -and
            $info.liveControlEnabled -eq $false
    } catch {
        return $false
    }
}

if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
    if (-not (Test-XiangyangPreview)) {
        throw "Port $port is already in use by another service. No process was stopped."
    }
} else {
    $source = Join-Path $root 'backend\Hmi.Server\bin\Release\net10.0'
    if (!(Test-Path "$source\Hmi.Server.exe") -or !(Test-Path "$web\index.html")) {
        throw 'Build the preview first with scripts\verify.ps1.'
    }
    if ((Get-Content -LiteralPath "$project\project.json" -Encoding UTF8 -Raw | ConvertFrom-Json).dataSourceMode -ne 'simulator') {
        throw 'Preview requires a simulator project.'
    }
    # Use a private binary copy so a running preview never locks the next Release build.
    $dir = Join-Path $root '.runtime\preview-xiangyang-5180'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Get-ChildItem -LiteralPath $source | Copy-Item -Destination $dir -Recurse -Force
    $exe = Join-Path $dir 'Hmi.Server.exe'
    $command = @(
        "`"$exe`"", "--urls=$url", "`"--webroot=$web`"", "`"--HMI_PROJECT_DIR=$project`"",
        "`"--HMI_MANIFESTS_PATH=$manifests`"", '--HMI_MODE=dev', '--HMI_ALLOW_LIVE_CONTROL=false',
        '--HMI_MODBUS_TCP_TARGETS=', '--HMI_S7_TARGETS=', '--HMI_ADS_TARGETS=',
        '--Logging:EventLog:LogLevel:Default=None'
    ) -join ' '
    # Windows starts the local process independently of the launching terminal.
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow = [uint16]0}
    $process = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $command
        CurrentDirectory = $root
        ProcessStartupInformation = $startup
    }
    if ($process.ReturnValue -ne 0) { throw "Could not start preview server (Windows error $($process.ReturnValue))." }
    $until = (Get-Date).AddSeconds(20)
    while (-not (Test-XiangyangPreview)) {
        if ((Get-Date) -ge $until -or !(Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue)) {
            throw 'Xiangyang CRRC preview server did not become ready. Check the build and project configuration.'
        }
        Start-Sleep -Milliseconds 300
    }
}

$targetUrl = "$url/?mode=display&screen=$Screen"
Write-Host "Xiangyang CRRC preview ready at $targetUrl"
if (-not $NoBrowser) { Start-Process -FilePath $targetUrl }
