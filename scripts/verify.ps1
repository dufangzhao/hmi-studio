param(
  [switch]$FullBackend
)

$ErrorActionPreference = "Stop"

Write-Host "==> [1/6] Backend build (Release)"
dotnet build backend/HmiPlatform.sln -c Release --nologo
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> [2/6] Backend architecture & core tests"
$env:HMI_TEST_CLI_DLL = (Resolve-Path "backend/Hmi.Cli/bin/Release/net10.0/hmi.dll").Path
if ($FullBackend) {
  & "backend/tests/Hmi.Core.Tests/bin/Release/net10.0/Hmi.Core.Tests.exe"
} else {
  & "backend/tests/Hmi.Core.Tests/bin/Release/net10.0/Hmi.Core.Tests.exe" -class "Hmi.Core.Tests.ArchitectureGuardTests"
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> [3/6] Default blank project CLI check"
dotnet run --project backend/Hmi.Cli --no-build -c Release -- check projects/blank --manifests schemas/widget-manifests.bundle.json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> [4/6] Frontend widget-ref, architecture guard & typecheck"
node frontend/scripts/gen-widget-ref.mjs --check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node frontend/scripts/check-architecture.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm --dir frontend exec tsc --noEmit
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> [5/6] Frontend test suite"
pnpm --dir frontend test -- --run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> [6/6] Frontend production build"
pnpm --dir frontend build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "VERIFY_ALL_OK"
