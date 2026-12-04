# Local development helper (Windows PowerShell)
# Starts infrastructure (MongoDB + Redis) via Docker Compose and runs API + Web.
# Usage: .\scripts\dev.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[1/4] Checking dependencies..."
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is required (>= 20). Install from https://nodejs.org" }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw "Docker is required. Install Docker Desktop from https://www.docker.com/products/docker-desktop" }

Write-Host "[2/4] Starting infrastructure (mongo, redis)..."
docker compose up -d mongo redis

Write-Host "[3/4] Installing dependencies..."
npm install

if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
    Write-Warning "Created .env from .env.example — review ADMIN_EMAIL / ADMIN_PASSWORD before first login."
}

Write-Host "[4/4] Starting API (port 4000) and Web (port 5173)..."
Write-Host "Press Ctrl+C to stop."
npm run dev:api
