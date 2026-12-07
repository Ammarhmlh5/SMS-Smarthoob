param(
  [ValidateSet('Menu', 'Start', 'Stop', 'Restart', 'Status')]
  [string]$Action = 'Menu'
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$NodePath = (Get-Command node.exe -ErrorAction Stop).Source
$ExpoEntry = Join-Path $ProjectRoot 'node_modules\expo\bin\cli'
$BackendEntry = Join-Path $ProjectRoot 'backend\server.mjs'
$AdminEntry = Join-Path $ProjectRoot 'admin-console\node_modules\vite\bin\vite.js'
$MobilePort = 8081
$WebPort = 8083
$ApiPort = 3001
$AdminPort = 5173
$StateDirectory = Join-Path $env:LOCALAPPDATA 'SMS-Smarthoob'
$StatePath = Join-Path $StateDirectory 'processes.json'
$LogDirectory = Join-Path $StateDirectory 'logs'

foreach ($requiredFile in @(
  @{ Path = $ExpoEntry; Install = "npm install" },
  @{ Path = $BackendEntry; Install = "Check that $ProjectRoot is a complete project checkout." },
  @{ Path = $AdminEntry; Install = "npm --prefix admin-console install" }
)) {
  if (-not (Test-Path -LiteralPath $requiredFile.Path)) {
    throw "Required project file is missing: $($requiredFile.Path). $($requiredFile.Install)"
  }
}

$script:State = @{ MobilePid = $null; WebPid = $null; ApiPid = $null; AdminPid = $null }

if (Test-Path -LiteralPath $StatePath) {
  $savedState = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
  $script:State.MobilePid = $savedState.MobilePid
  $script:State.WebPid = $savedState.WebPid
  $script:State.ApiPid = $savedState.ApiPid
  $script:State.AdminPid = $savedState.AdminPid
}

function Save-State {
  New-Item -ItemType Directory -Path $StateDirectory -Force | Out-Null
  $script:State | ConvertTo-Json | Set-Content -LiteralPath $StatePath -Encoding utf8
}

function Test-ManagedProcess {
  param(
    [string]$Slot,
    [string]$EntryPoint
  )

  $processId = $script:State[$Slot]
  if (-not $processId) {
    return $false
  }

  $processInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
  return ($processInfo -and $processInfo.CommandLine -and
    $processInfo.CommandLine.IndexOf($EntryPoint, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

function Test-LocalPort {
  param([int]$Port)

  $client = [Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.ConnectAsync('127.0.0.1', $Port)
    return $connection.Wait(300) -and $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Get-ConfiguredApiPort {
  $envFile = Join-Path $ProjectRoot '.env.local'
  if (-not (Test-Path -LiteralPath $envFile)) {
    return $ApiPort
  }

  $portLine = Get-Content -LiteralPath $envFile |
    Where-Object { $_ -match '^\s*LOCAL_API_PORT\s*=' } |
    Select-Object -Last 1
  if ($portLine) {
    $value = ($portLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
    if ([string]::IsNullOrWhiteSpace($value)) {
      return $ApiPort
    }
    $port = 0
    if (-not [int]::TryParse($value, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
      throw 'LOCAL_API_PORT in .env.local must be a valid TCP port.'
    }
    return $port
  }

  return $ApiPort
}

function Start-TrackedProcess {
  param(
    [string]$Slot,
    [string[]]$Arguments,
    [string]$WorkingDirectory = $ProjectRoot,
    [switch]$Interactive
  )

  New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
  $argumentLine = (($Arguments | ForEach-Object {
    if ($_ -match '\s') { '"' + $_.Replace('"', '\"') + '"' } else { $_ }
  }) -join ' ')
  if ($Interactive) {
    $process = Start-Process -FilePath $NodePath -ArgumentList $argumentLine `
      -WorkingDirectory $WorkingDirectory -WindowStyle Normal -PassThru
  } else {
    $stdout = Join-Path $LogDirectory "$Slot.out.log"
    $stderr = Join-Path $LogDirectory "$Slot.err.log"
    $process = Start-Process -FilePath $NodePath -ArgumentList $argumentLine `
      -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $stdout `
      -RedirectStandardError $stderr -WindowStyle Hidden -PassThru
  }

  $script:State[$Slot] = $process.Id
  Save-State
  Write-Host "Started $Slot (PID $($process.Id))."
}

function Wait-ForPort {
  param(
    [int]$Port,
    [string]$Slot,
    [int]$TimeoutSeconds = 60,
    [string]$FailureHint = "Check logs in $LogDirectory."
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do {
    if (-not (Test-ManagedProcess -Slot $Slot -EntryPoint $script:Entries[$Slot])) {
      throw "$Slot stopped before port $Port became available. $FailureHint"
    }
    if (Test-LocalPort -Port $Port) {
      return
    }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)

  throw "Timed out waiting for $Slot on port $Port. $FailureHint"
}

function Stop-TrackedProcess {
  param(
    [string]$Slot,
    [string]$EntryPoint
  )

  $processId = $script:State[$Slot]
  if (-not $processId) {
    Write-Host "$Slot is not running."
    return
  }

  $processInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
  if (-not $processInfo) {
    Write-Host "$Slot is already stopped."
  } elseif (-not $processInfo.CommandLine -or
    $processInfo.CommandLine.IndexOf($EntryPoint, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Write-Warning "PID $processId no longer belongs to $Slot; it was not stopped."
  } else {
    Stop-Process -Id $processId -Force
    $deadline = (Get-Date).AddSeconds(10)
    do {
      Start-Sleep -Milliseconds 200
      $remaining = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
      $stillManaged = $remaining -and $remaining.CommandLine -and
        $remaining.CommandLine.IndexOf($EntryPoint, [StringComparison]::OrdinalIgnoreCase) -ge 0
    } while ($stillManaged -and (Get-Date) -lt $deadline)
    if ($stillManaged) {
      throw "Could not confirm that $Slot (PID $processId) stopped."
    }
    Write-Host "Stopped $Slot (PID $processId)."
  }

  $script:State[$Slot] = $null
  Save-State
}

function Start-Project {
  $apiPort = Get-ConfiguredApiPort
  $startMobile = -not (Test-ManagedProcess -Slot 'MobilePid' -EntryPoint $ExpoEntry)
  $startWeb = -not (Test-ManagedProcess -Slot 'WebPid' -EntryPoint $ExpoEntry)
  $startAdmin = -not (Test-ManagedProcess -Slot 'AdminPid' -EntryPoint $AdminEntry)
  $targets = @(
    @{ Slot = 'ApiPid'; Name = 'Local API'; EntryPoint = $BackendEntry; Port = $apiPort },
    @{ Slot = 'MobilePid'; Name = 'Mobile Expo'; EntryPoint = $ExpoEntry; Port = $MobilePort },
    @{ Slot = 'WebPid'; Name = 'Web'; EntryPoint = $ExpoEntry; Port = $WebPort },
    @{ Slot = 'AdminPid'; Name = 'Admin console'; EntryPoint = $AdminEntry; Port = $AdminPort }
  )

  foreach ($target in $targets) {
    if (-not (Test-ManagedProcess -Slot $target.Slot -EntryPoint $target.EntryPoint) -and
      (Test-LocalPort -Port $target.Port)) {
      throw "Port $($target.Port) for $($target.Name) is already in use by a process this manager does not own."
    }
  }

  if (-not (Test-ManagedProcess -Slot 'ApiPid' -EntryPoint $BackendEntry)) {
    $apiArgs = @()
    if (Test-Path -LiteralPath (Join-Path $ProjectRoot '.env.local')) {
      $apiArgs += '--env-file=.env.local'
    } else {
      Write-Warning 'The root .env.local is missing; the local API will start without its PostgreSQL settings.'
    }
    $apiArgs += $BackendEntry
    Start-TrackedProcess -Slot 'ApiPid' -Arguments $apiArgs
    Wait-ForPort -Port $apiPort -Slot 'ApiPid'
  }

  if ($startMobile) {
    Start-TrackedProcess -Slot 'MobilePid' `
      -Arguments @($ExpoEntry, 'start', '--go', '--host', 'lan', '--port', "$MobilePort") `
      -Interactive
    Wait-ForPort -Port $MobilePort -Slot 'MobilePid' `
      -FailureHint 'Check the Expo terminal window for the startup error.'
  }

  if ($startWeb) {
    Start-TrackedProcess -Slot 'WebPid' `
      -Arguments @($ExpoEntry, 'start', '--web', '--host', 'localhost', '--port', "$WebPort")
    Wait-ForPort -Port $WebPort -Slot 'WebPid'
  }

  if ($startAdmin) {
    Start-TrackedProcess -Slot 'AdminPid' -Arguments @($AdminEntry, '--host', '127.0.0.1') `
      -WorkingDirectory (Join-Path $ProjectRoot 'admin-console')
    Wait-ForPort -Port $AdminPort -Slot 'AdminPid'
  }

  if ($startWeb) {
    Start-Process "http://localhost:$WebPort"
  }
  if ($startAdmin) {
    Start-Process "http://127.0.0.1:$AdminPort"
  }
  Write-Host "Mobile Expo: scan the QR code in its terminal window with Expo Go (port $MobilePort)."
  Write-Warning 'Expo Go does not include every native module; use a development build for features such as PDF.'
  Write-Host "Web: http://localhost:$WebPort"
  Write-Host "Local API: http://127.0.0.1:$apiPort"
  Write-Host "Admin console: http://127.0.0.1:$AdminPort"
}

function Stop-Project {
  Stop-TrackedProcess -Slot 'AdminPid' -EntryPoint $AdminEntry
  Stop-TrackedProcess -Slot 'ApiPid' -EntryPoint $BackendEntry
  Stop-TrackedProcess -Slot 'WebPid' -EntryPoint $ExpoEntry
  Stop-TrackedProcess -Slot 'MobilePid' -EntryPoint $ExpoEntry
}

function Show-Status {
  $apiPort = Get-ConfiguredApiPort
  foreach ($target in @(
    @{ Slot = 'MobilePid'; Name = 'Mobile Expo'; EntryPoint = $ExpoEntry; Port = $MobilePort },
    @{ Slot = 'WebPid'; Name = 'Web'; EntryPoint = $ExpoEntry; Port = $WebPort },
    @{ Slot = 'ApiPid'; Name = 'Local API'; EntryPoint = $BackendEntry; Port = $apiPort },
    @{ Slot = 'AdminPid'; Name = 'Admin console'; EntryPoint = $AdminEntry; Port = $AdminPort }
  )) {
    if (Test-ManagedProcess -Slot $target.Slot -EntryPoint $target.EntryPoint) {
      $portText = if ($target.Port) { " on port $($target.Port)" } else { '' }
      Write-Host "$($target.Name): running (PID $($script:State[$target.Slot]))$portText"
    } elseif ($script:State[$target.Slot]) {
      Write-Host "$($target.Name): not running (stale or unmanaged PID recorded)"
    } else {
      Write-Host "$($target.Name): stopped"
    }
  }
}

$script:Entries = @{
  MobilePid = $ExpoEntry
  WebPid = $ExpoEntry
  ApiPid = $BackendEntry
  AdminPid = $AdminEntry
}

function Invoke-ProjectAction {
  param([string]$SelectedAction)

  switch ($SelectedAction) {
    'Start' { Start-Project }
    'Stop' { Stop-Project }
    'Restart' { Stop-Project; Start-Project }
    'Status' { Show-Status }
  }
}

if ($Action -ne 'Menu') {
  Invoke-ProjectAction -SelectedAction $Action
  exit 0
}

do {
  Write-Host ''
  Write-Host 'SMS-Smarthoob project manager'
  Write-Host '1. Start all services'
  Write-Host '2. Stop all services'
  Write-Host '3. Restart all services'
  Write-Host '4. Show service status'
  Write-Host '5. Exit'
  $choice = Read-Host 'Choose an option'

  try {
    switch ($choice) {
      '1' { Invoke-ProjectAction -SelectedAction 'Start' }
      '2' { Invoke-ProjectAction -SelectedAction 'Stop' }
      '3' { Invoke-ProjectAction -SelectedAction 'Restart' }
      '4' { Invoke-ProjectAction -SelectedAction 'Status' }
      '5' { }
      default { Write-Host 'Please choose 1, 2, 3, 4, or 5.' -ForegroundColor Yellow }
    }
  } catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
  }
} while ($choice -ne '5')
