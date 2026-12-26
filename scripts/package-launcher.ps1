param(
  [string]$OutDir = "dist/HmiPlatform-win-x64",
  [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$resolvedOut = if ([System.IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $repoRoot $OutDir }
$stageDir = Join-Path $repoRoot ".runtime\launcher-publish-stage"

Write-Host "==> [1/4] Build frontend production bundle"
if (-not $SkipFrontendBuild) {
  pnpm --dir (Join-Path $repoRoot "frontend") build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$frontendDist = Join-Path $repoRoot "frontend\dist"
if (-not (Test-Path (Join-Path $frontendDist "index.html"))) {
  throw "Frontend dist/index.html not found at $frontendDist"
}

Write-Host "==> [2/4] Publish self-contained single-file HmiLauncher.exe (win-x64)"
if (Test-Path $stageDir) {
  Remove-Item -LiteralPath $stageDir -Recurse -Force
}

dotnet publish (Join-Path $repoRoot "backend\Hmi.Launcher\Hmi.Launcher.csproj") `
  -c Release `
  -r win-x64 `
  --self-contained true `
  -p:PublishSingleFile=true `
  -p:IncludeNativeLibrariesForSelfExtract=false `
  -p:IncludeAllContentForSelfExtract=false `
  -p:EnableCompressionInSingleFile=true `
  -p:DebugType=none `
  -p:DebugSymbols=false `
  -o $stageDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$exeSource = Join-Path $stageDir "HmiLauncher.exe"
if (-not (Test-Path $exeSource)) {
  throw "Published HmiLauncher.exe not found at $exeSource"
}

Write-Host "==> [3/4] Assemble portable directory at $resolvedOut"
if (Test-Path $resolvedOut) {
  Remove-Item -LiteralPath $resolvedOut -Recurse -Force
}
New-Item -ItemType Directory -Path $resolvedOut -Force | Out-Null

# Copy single-file executable (and any non-PDB runtime sidecars / license notices)
Get-ChildItem -LiteralPath $stageDir -File | Where-Object {
  $_.Extension -notin @(".pdb") -and $_.Name -ne "Hmi.Server.runtimeconfig.json"
} | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $resolvedOut $_.Name) -Force
}

# Ensure HmiLauncher.exe carries standard Medium integrity even when packaged inside
# a workspace directory that inherited a Low Mandatory Level NTFS label (which otherwise
# causes Windows MIC to demote the launcher and block opening tabs in Medium-IL Edge).
$exeOut = Join-Path $resolvedOut "HmiLauncher.exe"
if (Get-Command icacls -ErrorAction SilentlyContinue) {
  & icacls $exeOut /setintegritylevel Medium | Out-Null
}

# Copy frontend static webroot
Copy-Item -LiteralPath $frontendDist -Destination (Join-Path $resolvedOut "wwwroot") -Recurse -Force

# Copy schemas + widget manifest bundle
$schemasOut = Join-Path $resolvedOut "schemas"
New-Item -ItemType Directory -Path $schemasOut -Force | Out-Null
Get-ChildItem -LiteralPath (Join-Path $repoRoot "schemas") -Filter "*.json" -File | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $schemasOut $_.Name) -Force
}

# Copy runtime AI assets (skills/ + docs/widget-reference.md)
$skillsSrc = Join-Path $repoRoot "skills"
if (Test-Path $skillsSrc) {
  Copy-Item -LiteralPath $skillsSrc -Destination (Join-Path $resolvedOut "skills") -Recurse -Force
}
$widgetRefSrc = Join-Path $repoRoot "docs\widget-reference.md"
if (Test-Path $widgetRefSrc) {
  $docsOut = Join-Path $resolvedOut "docs"
  New-Item -ItemType Directory -Path $docsOut -Force | Out-Null
  Copy-Item -LiteralPath $widgetRefSrc -Destination (Join-Path $docsOut "widget-reference.md") -Force
}

# Copy ONLY clean empty default project (projects/blank) without any .hmi-runtime database leftovers
$blankSrc = Join-Path $repoRoot "projects\blank"
$blankOut = Join-Path $resolvedOut "projects\blank"
New-Item -ItemType Directory -Path $blankOut -Force | Out-Null
Get-ChildItem -LiteralPath $blankSrc -Force | Where-Object {
  $_.Name -ne ".hmi-runtime"
} | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $blankOut $_.Name) -Recurse -Force
}

Write-Host "==> [4/4] Clean staging directory & report package summary"
Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue

$exeInfo = Get-Item -LiteralPath (Join-Path $resolvedOut "HmiLauncher.exe")
$totalBytes = (Get-ChildItem -LiteralPath $resolvedOut -Recurse -File | Measure-Object -Property Length -Sum).Sum
$exeMb = [math]::Round($exeInfo.Length / 1MB, 1)
$totalMb = [math]::Round($totalBytes / 1MB, 1)

Write-Host ""
Write-Host "PACKAGE_OK: $resolvedOut"
Write-Host "  HmiLauncher.exe : $exeMb MB"
Write-Host "  Total package   : $totalMb MB"
Write-Host "  Bundled project : projects/blank (empty default)"
