$ErrorActionPreference = 'Stop'

$ROOT = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ROOT

$HOST_ADDR = '127.0.0.1'
$PORT = 8787
$URL = "http://$HOST_ADDR`:$PORT/"

Write-Host "[GitHubExplainer] Starting web server..." -ForegroundColor Cyan

function Stop-PortListener([int]$Port) {
  $pids = @()
  try {
    $pids = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  } catch {}

  if ($pids.Count -eq 0) { return }

  Write-Host "Port $Port is already in use by PID(s): $($pids -join ', ')" -ForegroundColor Yellow
  $ans = Read-Host "Stop them and continue? (Y/n)"
  if ($ans -and $ans.ToLower().StartsWith('n')) {
    throw "Port $Port is in use. Start cancelled."
  }
  foreach ($pid in $pids) {
    try { Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue } catch {}
  }
  Start-Sleep -Milliseconds 800
}

function Ensure-Venv() {
  if (Test-Path '.venv\Scripts\python.exe') { return }

  Write-Host "No .venv found. Creating venv and installing requirements..." -ForegroundColor Yellow
  if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 -m venv .venv
  } else {
    & python -m venv .venv
  }
  & .\.venv\Scripts\pip.exe install -r .\requirements.txt
}

Stop-PortListener -Port $PORT
Ensure-Venv

$python = Join-Path $ROOT '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
  throw "Python venv not found at: $python"
}

Write-Host "Launching backend: $URL" -ForegroundColor Cyan

# Run uvicorn in a new window so this script can exit.
$args = @('-m', 'uvicorn', 'app:app', '--host', $HOST_ADDR, '--port', "$PORT")
Start-Process -FilePath $python -WorkingDirectory $ROOT -ArgumentList $args

# Wait for the port to be ready
$deadline = (Get-Date).AddSeconds(20)
$ready = $false
while ((Get-Date) -lt $deadline) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $client.Connect($HOST_ADDR, $PORT)
    $client.Close()
    $ready = $true
    break
  } catch {
    Start-Sleep -Milliseconds 300
  }
}

if (-not $ready) {
  Write-Host "Backend might be starting slowly. You can open later: $URL" -ForegroundColor Yellow
} else {
  Start-Process $URL
  Write-Host "Browser opened: $URL" -ForegroundColor Green
}

Write-Host "Tip: Server keeps running; double-click stop_web.cmd to stop it." -ForegroundColor Gray
