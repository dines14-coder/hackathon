# Verification helper (Windows PowerShell)
# Runs typecheck + unit tests for BOTH deployable halves (backend, frontend)
# and prints the result summary.
# Usage: .\scripts\verify.ps1

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$allOk = $true

foreach ($side in @("backend", "frontend")) {
    Write-Host "=== [$side] Typecheck ==="
    npm run typecheck --prefix $side
    if ($LASTEXITCODE -ne 0) { $allOk = $false }

    Write-Host "=== [$side] Unit tests ==="
    npm test --prefix $side
    if ($LASTEXITCODE -ne 0) { $allOk = $false }
}

Write-Host ""
Write-Host "=== Summary ==="
if ($allOk) {
    Write-Host "[PASS] backend + frontend typecheck and unit tests" -ForegroundColor Green
} else {
    Write-Host "[FAIL] one or more checks failed (see output above)" -ForegroundColor Red
    exit 1
}
Write-Host "All checks passed."
