$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $ProjectRoot

Write-Host "1/2 Starting local Supabase (Docker)..." -ForegroundColor Cyan
cmd /c npx supabase start

Write-Host "2/2 Starting Backend API, Web, Mobile, and Admin Console..." -ForegroundColor Cyan
powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'manage-local-project.ps1') -Action Start

Write-Host "`nAll services are running!" -ForegroundColor Green
