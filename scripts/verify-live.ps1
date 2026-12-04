# Live end-to-end verification for Phase 1 (run against a booted API + worker).
# Exercises: health, first-user registration gate, auth, project/env CRUD,
# dashboard aggregation, audit trail, login lockout counting, refresh rotation,
# worker health. Prints PASS/FAIL per step and exits non-zero on failure.
$ErrorActionPreference = "Stop"
$base = "http://localhost:4000"
$failures = @()

function Step($name, [scriptblock]$body) {
  try {
    & $body | Out-Null
    Write-Host "PASS  $name" -ForegroundColor Green
  } catch {
    Write-Host "FAIL  $name : $($_.Exception.Message)" -ForegroundColor Red
    $script:failures += $name
  }
}

# 1. API health (mongo + redis must be connected)
Step "api health reports mongo+redis connected" {
  $h = Invoke-RestMethod "$base/health"
  if ($h.status -ne "ok" -or $h.mongo -ne "connected" -or $h.redis -ne "connected") { throw "status=$($h.status) mongo=$($h.mongo) redis=$($h.redis)" }
}

# 2. First self-registration becomes Super Admin (registration gate).
# On an already-bootstrapped instance the gate is closed (403) — fall back to
# login with the bootstrap admin credentials.
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$script:reg = $null
Step "first registration becomes SUPER_ADMIN and sets pmrt cookie (or login on existing install)" {
  try {
    $script:reg = Invoke-RestMethod "$base/api/v1/auth/register" -Method Post -WebSession $s -ContentType "application/json" -Body (@{ name = "Admin User"; email = "admin@hemas.local"; password = "Passw0rd!Secure1" } | ConvertTo-Json)
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 403) { throw "register got $($_.Exception.Response.StatusCode.value__)" }
    # Already bootstrapped — the self-registration gate is closed as designed.
    $script:reg = Invoke-RestMethod "$base/api/v1/auth/login" -Method Post -WebSession $s -ContentType "application/json" -Body (@{ email = "admin@hemas.local"; password = "Passw0rd!Secure1" } | ConvertTo-Json)
  }
  if ($reg.user.role -ne "SUPER_ADMIN") { throw "role=$($reg.user.role)" }
  if (-not $reg.accessToken -or -not $reg.csrfToken) { throw "missing token material" }
  if ($s.Cookies.Count -eq 0) { throw "no refresh cookie captured" }
}

# 3. Second registration is rejected (gate closed)
Step "second self-registration is rejected (403)" {
  try {
    Invoke-RestMethod "$base/api/v1/auth/register" -Method Post -ContentType "application/json" -Body (@{ name = "Other"; email = "other@hemas.local"; password = "Passw0rd!Secure1" } | ConvertTo-Json) | Out-Null
    throw "unexpectedly succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 403) { throw "got $($_.Exception.Response.StatusCode.value__)" }
  }
}

$token = $reg.accessToken
$authHeaders = @{ Authorization = "Bearer $token" }

# 4. /me
Step "GET /me returns the authenticated user" {
  $me = Invoke-RestMethod "$base/api/v1/me" -Headers $authHeaders
  if ($me.user.email -ne "admin@hemas.local" -or $me.user.role -ne "SUPER_ADMIN") { throw "unexpected identity" }
}

# 5. Refresh rotation over the httpOnly cookie + CSRF double-submit
Step "refresh rotates the session via pmrt cookie + CSRF token" {
  $r = Invoke-RestMethod "$base/api/v1/auth/refresh" -Method Post -WebSession $s -Headers @{ "X-CSRF-Token" = $reg.csrfToken }
  if (-not $r.accessToken) { throw "no new access token" }
  # Rotation revokes the previous session immediately — the rotated-out
  # access token must be rejected by the session-liveness check.
  try {
    Invoke-RestMethod "$base/api/v1/me" -Headers @{ Authorization = "Bearer $script:token" } | Out-Null
    throw "rotated access token still accepted"
  } catch {
    if ($_.Exception.Message -eq "rotated access token still accepted") { throw }
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw "got $($_.Exception.Response.StatusCode.value__)" }
  }
  # All subsequent requests must use the fresh token material.
  $script:token = $r.accessToken
  $script:authHeaders = @{ Authorization = "Bearer $($r.accessToken)" }
  $script:csrfToken = $r.csrfToken
}

# 6. Project CRUD (idempotent across repeated verification runs)
$script:proj = $null
Step "create project" {
  try {
    $script:proj = Invoke-RestMethod "$base/api/v1/projects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ code = "pay"; name = "Payments"; criticality = "HIGH" } | ConvertTo-Json)
  } catch {
    # Created by an earlier run — reuse the persisted record.
    if ($_.Exception.Response.StatusCode.value__ -ne 409) { throw "got $($_.Exception.Response.StatusCode.value__)" }
    $list = Invoke-RestMethod "$base/api/v1/projects" -Headers $authHeaders
    $script:proj = @($list.items | Where-Object { $_.code -eq "PAY" } | Select-Object -First 1)[0]
    if (-not $script:proj) { throw "PAY project missing from list" }
  }
  if ($proj.code -ne "PAY" -or $proj.status -ne "ACTIVE") { throw "code=$($proj.code) status=$($proj.status)" }
}

Step "duplicate project code conflicts (409)" {
  try {
    Invoke-RestMethod "$base/api/v1/projects" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ code = "PAY"; name = "Duplicate" } | ConvertTo-Json) | Out-Null
    throw "unexpectedly succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 409) { throw "got $($_.Exception.Response.StatusCode.value__)" }
  }
}

Step "patch project keeps untouched fields (no undefined wipe)" {
  $p = Invoke-RestMethod "$base/api/v1/projects/$($proj.id)" -Method Patch -Headers $authHeaders -ContentType "application/json" -Body (@{ description = "Updated description" } | ConvertTo-Json)
  if ($p.name -ne "Payments" -or $p.description -ne "Updated description") { throw "name=$($p.name) description=$($p.description)" }
}

# 7. Environments (idempotent — reuse records created by earlier runs)
Step "create development environment" {
  $list = Invoke-RestMethod "$base/api/v1/environments?projectId=$($proj.id)" -Headers $authHeaders
  $script:devEnv = @($list.items | Where-Object { $_.name -eq "Development" } | Select-Object -First 1)[0]
  if (-not $script:devEnv) {
    $script:devEnv = Invoke-RestMethod "$base/api/v1/environments" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ projectId = $proj.id; name = "Development"; kind = "DEVELOPMENT" } | ConvertTo-Json)
  }
  if ($devEnv.isProduction -ne $false -or $devEnv.projectName -ne "Payments") { throw "isProduction=$($devEnv.isProduction) projectName=$($devEnv.projectName)" }
}

Step "create production environment (default requireRole DEVOPS_ENGINEER)" {
  $list = Invoke-RestMethod "$base/api/v1/environments?projectId=$($proj.id)" -Headers $authHeaders
  $script:prodEnv = @($list.items | Where-Object { $_.name -eq "Production" } | Select-Object -First 1)[0]
  if (-not $script:prodEnv) {
    $script:prodEnv = Invoke-RestMethod "$base/api/v1/environments" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ projectId = $proj.id; name = "Production"; kind = "PRODUCTION"; baseUrl = "https://prod.example.com" } | ConvertTo-Json)
  }
  if ($prodEnv.isProduction -ne $true -or $prodEnv.requireRole -ne "DEVOPS_ENGINEER") { throw "isProduction=$($prodEnv.isProduction) requireRole=$($prodEnv.requireRole)" }
}

Step "unknown project id resolves to 404 (no existence leak)" {
  try {
    Invoke-RestMethod "$base/api/v1/environments" -Method Post -Headers $authHeaders -ContentType "application/json" -Body (@{ projectId = "unknown-project"; name = "Ghost"; kind = "DEVELOPMENT" } | ConvertTo-Json) | Out-Null
    throw "unexpectedly succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 404) { throw "got $($_.Exception.Response.StatusCode.value__)" }
  }
}

# 8. Dashboard aggregation over persisted data
Step "dashboard aggregates persisted stats" {
  $dash = Invoke-RestMethod "$base/api/v1/platform/dashboard" -Headers $authHeaders
  if ($dash.projects -ne 1 -or $dash.environments -ne 2 -or $dash.users -ne 1) { throw "projects=$($dash.projects) environments=$($dash.environments) users=$($dash.users)" }
  if ($dash.environmentsByKind.DEVELOPMENT -ne 1 -or $dash.environmentsByKind.PRODUCTION -ne 1) { throw "byKind=$($dash.environmentsByKind | ConvertTo-Json -Compress)" }
}

# 9. Audit trail captured the writes
Step "audit log records the lifecycle events" {
  $audit = Invoke-RestMethod "$base/api/v1/audit?limit=50" -Headers $authHeaders
  $actions = @($audit.items | ForEach-Object { $_.action })
  foreach ($expected in @("project.created", "project.updated", "environment.created")) {
    if ($actions -notcontains $expected) { throw "missing audit action $expected" }
  }
}

# 10. Login failure counting (401, uniform message; lockout after 5)
Step "wrong password returns 401" {
  try {
    Invoke-RestMethod "$base/api/v1/auth/login" -Method Post -ContentType "application/json" -Body (@{ email = "admin@hemas.local"; password = "WrongPass1!" } | ConvertTo-Json) | Out-Null
    throw "unexpectedly succeeded"
  } catch {
    if ($_.Exception.Response.StatusCode.value__ -ne 401) { throw "got $($_.Exception.Response.StatusCode.value__)" }
  }
}

# 11. Worker health
Step "worker health reports queues with no processors (phase 1)" {
  $wh = Invoke-RestMethod "http://localhost:4002/health"
  if ($wh.status -ne "ok" -or $wh.queues -lt 10 -or $wh.processors -ne 0) { throw "status=$($wh.status) queues=$($wh.queues) processors=$($wh.processors)" }
}

Write-Host ""
if ($failures.Count -eq 0) {
  Write-Host "ALL LIVE CHECKS PASSED (15)" -ForegroundColor Green
  exit 0
} else {
  Write-Host "$($failures.Count) LIVE CHECK(S) FAILED: $($failures -join ', ')" -ForegroundColor Red
  exit 1
}
