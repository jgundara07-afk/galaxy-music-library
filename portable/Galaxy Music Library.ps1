<#
.SYNOPSIS
  Galaxy Music Library - portable launcher (no install, no Tauri required).

.DESCRIPTION
  Starts the bundled Node server from ..\runtime (or .\runtime) on a free port,
  waits for its GALAXY_READY line and opens the app in an Edge app window
  (or the default browser with -UseDefaultBrowser). The Node server is stopped
  when the app window closes.

  This is the fallback launcher for machines where the Tauri desktop exe cannot
  be used. It uses the same runtime assembled by scripts/prepare-runtime.mjs.

.PARAMETER UseDefaultBrowser
  Open the app in the default browser instead of an Edge app window. The server
  keeps running until you press Enter in this console (or close the console).

.PARAMETER NoBrowser
  Start the server and print the URL without opening a browser (for testing).

.PARAMETER TimeoutSeconds
  How long to wait for the server's GALAXY_READY line (default 30).
#>
[CmdletBinding()]
param(
  [switch]$UseDefaultBrowser,
  [switch]$NoBrowser,
  [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeCandidates = @(
  (Join-Path (Split-Path -Parent $Here) 'runtime'),
  (Join-Path $Here 'runtime')
)
$Runtime = $RuntimeCandidates | Where-Object { Test-Path (Join-Path $_ 'node\node.exe') } | Select-Object -First 1
if (-not $Runtime) {
  Write-Host 'Galaxy Music Library runtime was not found.' -ForegroundColor Red
  Write-Host 'Run "node scripts/prepare-runtime.mjs" in the project folder (or copy the runtime folder next to portable\).'
  exit 1
}
$Runtime = (Resolve-Path $Runtime).Path

$Node = Join-Path $Runtime 'node\node.exe'
$Server = Join-Path $Runtime 'server\index.mjs'
$ServerDir = Join-Path $Runtime 'server'
$Tools = Join-Path $Runtime 'tools\bin'
foreach ($required in @($Node, $Server, (Join-Path $Tools 'ffmpeg.exe'), (Join-Path $Tools 'ffprobe.exe'), (Join-Path $Tools 'yt-dlp.exe'), (Join-Path $Runtime 'dist\index.html'))) {
  if (-not (Test-Path $required)) {
    Write-Host "Runtime is incomplete: missing $required" -ForegroundColor Red
    Write-Host 'Re-run "node scripts/prepare-runtime.mjs" in the project folder.'
    exit 1
  }
}

# Child process environment (restored afterwards).
$saved = @{}
foreach ($name in 'GALAXY_FFMPEG', 'GALAXY_FFPROBE', 'GALAXY_YTDLP', 'GALAXY_TOOLS_DIR', 'PATH') {
  $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$env:GALAXY_FFMPEG = Join-Path $Tools 'ffmpeg.exe'
$env:GALAXY_FFPROBE = Join-Path $Tools 'ffprobe.exe'
$env:GALAXY_YTDLP = Join-Path $Tools 'yt-dlp.exe'
$env:GALAXY_TOOLS_DIR = $Tools
$env:PATH = "$Tools;$(Join-Path $Runtime 'node');$env:PATH"

$stamp = [Guid]::NewGuid().ToString('N')
$outFile = Join-Path $env:TEMP "galaxy-launch-$stamp.out"
$errFile = Join-Path $env:TEMP "galaxy-launch-$stamp.err"

$proc = $null
try {
  # Start-Process joins -ArgumentList with spaces without quoting, so the
  # server path (which contains spaces) must be quoted explicitly.
  $nodeArgs = '--disable-warning=ExperimentalWarning "' + $Server + '" --port 0'
  $proc = Start-Process -FilePath $Node `
    -ArgumentList $nodeArgs `
    -WorkingDirectory $ServerDir -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $outFile -RedirectStandardError $errFile

  $port = $null
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if ($proc.HasExited) { break }
    if (Test-Path $outFile) {
      $fs = $null
      try {
        # The redirection file is held open by the child: open it shared.
        $fs = [System.IO.File]::Open($outFile, 'Open', 'Read', 'ReadWrite')
        $reader = New-Object System.IO.StreamReader($fs)
        $text = $reader.ReadToEnd()
        $reader.Close()
        if ($text -match 'GALAXY_READY\s+(\d+)') { $port = [int]$Matches[1]; break }
      } catch {
      } finally {
        if ($fs) { $fs.Close() }
      }
    }
    Start-Sleep -Milliseconds 100
  }

  if (-not $port) {
    Write-Host 'Galaxy Music Library server did not start.' -ForegroundColor Red
    if (Test-Path $errFile) { Get-Content $errFile -ErrorAction SilentlyContinue | Write-Host }
    exit 1
  }

  $url = "http://127.0.0.1:$port/"
  $health = $null
  try { $health = Invoke-RestMethod -Uri "${url}api/health" -TimeoutSec 10 } catch { }
  if (-not $health -or -not $health.ok) {
    Write-Host "Server started on $url but the health check failed." -ForegroundColor Red
    exit 1
  }
  Write-Host "Galaxy Music Library is running at $url (PID $($proc.Id))" -ForegroundColor Cyan

  if ($NoBrowser) {
    Write-Host 'NoBrowser mode: server stays up until you press Enter.'
    [void](Read-Host)
    exit 0
  }

  if (-not $UseDefaultBrowser) {
    $edgeCandidates = @(
      (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
      (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe')
    )
    $edgeExe = $edgeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  }

  if (-not $UseDefaultBrowser -and $edgeExe) {
    $profileDir = Join-Path $env:LOCALAPPDATA 'GalaxyMusic\portable-edge-profile'
    New-Item -ItemType Directory -Force $profileDir | Out-Null
    $edgeArgs = @(
      "--app=$url",
      "--user-data-dir=`"$profileDir`"",
      '--window-size=1440,920',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=msEdgeSidebarV2,msEdgeDiscoverPane',
      '--disable-background-mode'
    )
    $launchTime = Get-Date
    Start-Process -FilePath $edgeExe -ArgumentList $edgeArgs | Out-Null
    Write-Host "Opened the Galaxy app window in Edge. Close the window to stop the server."
    # Track the dedicated-profile Edge processes instead of the launched PID:
    # Edge may hand off to another browser process, and several helper
    # processes share the profile while the app window is open.
    $seenEdge = $false
    $zeroSince = $null
    while ($true) {
      Start-Sleep -Milliseconds 1500
      $edgeCount = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*$profileDir*" }).Count
      if ($edgeCount -gt 0) {
        $seenEdge = $true
        $zeroSince = $null
      } elseif ($seenEdge) {
        if ($null -eq $zeroSince) { $zeroSince = Get-Date }
        if (((Get-Date) - $zeroSince).TotalSeconds -ge 4) {
          Write-Host 'App window closed.'
          break
        }
      } elseif (((Get-Date) - $launchTime).TotalSeconds -ge 20) {
        Write-Host 'Edge did not stay open; stopping the server.'
        break
      }
    }
  } else {
    Write-Host 'Opening the default browser...'
    Start-Process $url | Out-Null
    Write-Host 'Press Enter here to stop the Galaxy Music Library server.'
    [void](Read-Host)
  }
} finally {
  if ($proc -and -not $proc.HasExited) {
    & taskkill.exe /PID $proc.Id /T /F *> $null
    try { $proc.WaitForExit(5000) | Out-Null } catch { }
  }
  foreach ($name in $saved.Keys) {
    if ($null -eq $saved[$name]) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue } else { Set-Item "Env:$name" $saved[$name] }
  }
  Remove-Item -Force $outFile, $errFile -ErrorAction SilentlyContinue
}
