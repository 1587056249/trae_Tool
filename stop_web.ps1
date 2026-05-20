$ErrorActionPreference = 'SilentlyContinue'

$ROOT = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ROOT

$PORT = 8787

Write-Host "[GitHubExplainer] Stopping web server..." -ForegroundColor Cyan

$pids = @()
try {
  $pids = @(Get-NetTCPConnection -LocalPort $PORT -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
} catch {}

if ($pids.Count -eq 0) {
  Write-Host "No process is listening on port $PORT." -ForegroundColor Green
  exit 0
}

Write-Host "Killing PID(s) listening on port ${PORT}: $($pids -join ', ')" -ForegroundColor Yellow
foreach ($pid in $pids) {
  try { Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue } catch {}
}

Start-Sleep -Milliseconds 500
Write-Host "Stopped." -ForegroundColor Green
