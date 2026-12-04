# Phase 1 verification helper (Windows PowerShell)
# Runs typecheck + unit tests and prints the result summary.
# Usage: .\scripts\verify.ps1

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "=== Typecheck ==="
npm run typecheck
$typecheckOk = $LASTEXITCODE -eq 0

Write-Host "=== Unit tests ==="
npm test
$testsOk = $LASTEXITCODE -eq 0

Write-Host ""
Write-Host "=== Summary ==="
if ($typecheckOk) { Write-Host "[PASS] typecheck" -ForegroundColor Green } else { Write-Host "[FAIL] typecheck" -ForegroundColor Red }
if ($testsOk) { Write-Host "[PASS] unit tests" -ForegroundColor Green } else { Write-Host "[FAIL] unit tests" -ForegroundColor Red }
if (-not ($typecheckOk -and $testsOk)) { exit 1 }
Write-Host "All checks passed."
