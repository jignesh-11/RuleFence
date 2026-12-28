# One-shot idempotent local setup for RuleFence on Windows (PowerShell).
# Usage:  powershell -ExecutionPolicy Bypass -File .\scripts\setup-local.ps1
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

Write-Host "=== 1. Checking prerequisites ==="
foreach ($cmd in @('node', 'npm', 'git')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "'$cmd' is not installed. Install Node.js >= 22.20 LTS and Git for Windows first."
    }
}
Write-Host ("node: {0} | npm: {1}" -f (node -v), (npm -v))

Write-Host "=== 2. Ensuring pinned OpenSpec CLI (1.13.2) ==="
$osVer = ''
try { $osVer = (openspec --version 2>$null).Trim() } catch { }
if ($osVer -ne '1.13.2') {
    Write-Host ("Installing @fission-ai/openspec@1.13.2 (found: {0})..." -f $(if ($osVer) { $osVer } else { 'none' }))
    npm install -g @fission-ai/openspec@1.13.2
} else {
    Write-Host "openspec: $osVer (already pinned)"
}

Write-Host "=== 3. Checking Shopify CLI ==="
if (-not (Get-Command shopify -ErrorAction SilentlyContinue)) {
    Write-Host "Shopify CLI not found - installing @shopify/cli globally..."
    npm install -g @shopify/cli
} else {
    Write-Host ("shopify: {0}" -f (shopify version))
}

Write-Host "=== 4. Installing npm workspace dependencies ==="
npm install

Write-Host "=== 5. Ensuring local .env (never committed) ==="
if ((-not (Test-Path -LiteralPath '.env')) -and (Test-Path -LiteralPath '.env.example')) {
    Copy-Item -LiteralPath '.env.example' -Destination '.env'
    Write-Host "Created .env from .env.example"
} else {
    Write-Host ".env already exists (preserved)"
}

Write-Host "=== 6. Initializing local Prisma SQLite DB ==="
npm run setup

Write-Host "=== 7. Disabling OpenSpec telemetry ==="
if ([Environment]::GetEnvironmentVariable('OPENSPEC_TELEMETRY', 'User') -ne '0') {
    [Environment]::SetEnvironmentVariable('OPENSPEC_TELEMETRY', '0', 'User')
    Write-Host "Set OPENSPEC_TELEMETRY=0 for current Windows user."
} else {
    Write-Host "OPENSPEC_TELEMETRY=0 already set."
}
$env:OPENSPEC_TELEMETRY = '0'

Write-Host "=== 8. Running health checks & unit tests ==="
openspec doctor
node .pdlc/config-check.cjs
node .pdlc/model-gate.cjs
npm test

Write-Host ""
Write-Host "Setup complete! Next steps:"
Write-Host "  1. Authenticate Shopify CLI:  shopify auth login"
Write-Host "  2. Open agy in this folder and read HOME-HANDOFF.md to pick up where you left off."
