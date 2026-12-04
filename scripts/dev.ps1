# Local development helper (Windows PowerShell)
# Starts infrastructure (MongoDB + Redis) via the backend compose stack and
# runs the API + worker (backend/) and Web (frontend/) dev servers.
# Usage: .\scripts\dev.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[1/5] Checking dependencies..."
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is required (>= 20). Install from https://nodejs.org" }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker is required. Install Docker Desktop from https://www.docker.com/products/docker-desktop" }

Write-Host "[2/5] Starting infrastructure (mongo, redis)..."
docker compose -f backend/docker-compose.yml up -d mongo redis

Write-Host "[3/5] Installing dependencies (backend + frontend)..."
npm install --prefix backend
npm install --prefix frontend

if (-not (Test-Path backend/.env)) {
    Copy-Item backend/.env.example backend/.env
    Write-Warning "Created backend/.env from backend/.env.example — review ADMIN_EMAIL / ADMIN_PASSWORD before first login."
}

Write-Host "[4/5] Starting API (port 4000) and worker (port 4002) in the background..."
Start-Process -FilePath "npm" -ArgumentList "run","dev:worker","--prefix","backend" -WorkingDirectory $root -WindowStyle Hidden

Write-Host "[5/5] Starting API (foreground) — Ctrl+C to stop."
Write-Host "In another terminal: cd frontend; npm run dev   (web on port 5173)"
npm run dev:api --prefix backend
