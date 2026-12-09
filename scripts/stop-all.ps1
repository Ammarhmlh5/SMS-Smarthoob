$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $ProjectRoot

Write-Host "1/2 Stopping Backend API, Web, Mobile, and Admin Console..." -ForegroundColor Yellow
powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'manage-local-project.ps1') -Action Stop

Write-Host "2/2 Stopping local Supabase (Docker)..." -ForegroundColor Yellow
cmd /c npx supabase stop

Write-Host "`nAll services stopped." -ForegroundColor Green
