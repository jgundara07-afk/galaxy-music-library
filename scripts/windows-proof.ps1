# Galaxy Windows proof script (Jatin's Windows machine).
# Runs the 15 proof steps in order, prints the step, the command, the result
# (PASS / FAIL / BLOCKED), the output paths and the next exact fix.
# It never prints the MCP token.
#
# Read-only for your library: it never deletes the library, the database, the
# vault or the backups. It writes only inside .\windows-proof-evidence\<stamp>\.
# It makes a safe copy of galaxy.db into the evidence folder before anything
# else, and reminds you to back up before any schema migration.
#
# Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File scripts\windows-proof.ps1
# Add -NonInteractive to mark the manual steps BLOCKED instead of prompting.

param(
  [switch]$NonInteractive
)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outDir = Join-Path $repo "windows-proof-evidence\$stamp"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$evidencePath = Join-Path $outDir 'evidence.md'
$evidence = New-Object System.Collections.Generic.List[string]
$results = New-Object System.Collections.Generic.List[object]
$dataDir = if ($env:GALAXY_DATA_DIR) { $env:GALAXY_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'GalaxyMusic' }
$shellLog = Join-Path $dataDir 'tauri-shell.log'
$dbPath = Join-Path $dataDir 'galaxy.db'

function Add-Line([string]$text) {
  $evidence.Add($text)
  Write-Host $text
}

function Add-StepResult([string]$id, [string]$name, [string]$cmd, [string]$result, [string]$output, [string]$fix) {
  $results.Add([pscustomobject]@{ Step = $id; Name = $name; Command = $cmd; Result = $result; Output = $output; NextFix = $fix })
  Add-Line "### Step $id - $name"
  Add-Line "- Command: $cmd"
  Add-Line "- Result: $result"
  Add-Line "- Output: $output"
  Add-Line "- Next exact fix: $fix"
  Add-Line ""
  Write-Host "  result: $result"
  Write-Host "  output: $output"
  Write-Host "  next exact fix: $fix"
  Write-Host ""
}

function Invoke-AutoStep([string]$id, [string]$name, [string]$cmd, [string]$logName, [string]$fix) {
  Write-Host "[$id/15] $name"
  Write-Host "  command: $cmd"
  $logPath = Join-Path $outDir $logName
  $output = & cmd.exe /c "$cmd 2>&1"
  $code = $LASTEXITCODE
  $output | Set-Content -Path $logPath -Encoding UTF8
  $result = if ($code -eq 0) { 'PASS' } else { 'FAIL' }
  $nextFix = if ($code -eq 0) { 'None. Continue to the next step.' } else { $fix }
  Add-StepResult $id $name $cmd $result $logPath $nextFix
}

function Invoke-ManualStep([string]$id, [string]$name, [string]$check, [string]$fix) {
  Write-Host "[$id/15] $name"
  Write-Host "  check: $check"
  $result = 'BLOCKED'
  if (-not $NonInteractive) {
    $answer = Read-Host "  Type P for PASS, F for FAIL, or Enter for BLOCKED (not run yet)"
    if ($answer -match '^(p|pass)$') { $result = 'PASS' }
    elseif ($answer -match '^(f|fail)$') { $result = 'FAIL' }
  }
  $nextFix = if ($result -eq 'PASS') { 'None. Continue to the next step.' } else { $fix }
  Add-StepResult $id $name $check $result (Join-Path $outDir 'evidence.md') $nextFix
}

Add-Line "# Galaxy Windows proof evidence"
Add-Line ""
Add-Line "- Captured: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')"
Add-Line "- Computer: $env:COMPUTERNAME"
Add-Line "- Windows: $((Get-CimInstance Win32_OperatingSystem).Caption) build $((Get-CimInstance Win32_OperatingSystem).BuildNumber)"
Add-Line "- Evidence folder: $outDir"
Add-Line "- Shell log path: $shellLog"
Add-Line "- App data folder: $dataDir"
Add-Line ""
Add-Line "> Backup reminder: this script never deletes the library, the database, the vault or the backups. Before any schema migration or reinstall, copy '$dataDir' (galaxy.db, Library, Covers, Vault, Backups) to another drive. A safe copy of galaxy.db is placed in this evidence folder."
Add-Line ""

# Safe backup copy of the database. Copies only; never modifies or deletes the source.
$backupDir = Join-Path $outDir 'backup'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
if (Test-Path $dbPath) {
  Copy-Item $dbPath (Join-Path $backupDir 'galaxy.db') -Force -ErrorAction SilentlyContinue
  Add-Line "- Backup copy of galaxy.db: $(Join-Path $backupDir 'galaxy.db')"
} else {
  Add-Line "- Backup copy of galaxy.db: not found at $dbPath yet (launch Galaxy once first)"
}
Add-Line ""

# Toolchain snapshot (versions only, no secrets).
Add-Line "## Toolchain"
foreach ($cmd in @('node', 'npm', 'git', 'rustc', 'cargo')) {
  $found = Get-Command $cmd -ErrorAction SilentlyContinue
  if ($found) { Add-Line "- ${cmd}: $((& $cmd --version 2>&1 | Select-Object -First 1))" }
  else { Add-Line "- ${cmd}: not found" }
}
Add-Line ""
Add-Line "## Steps"
Add-Line ""

# 1. Pull
Invoke-AutoStep '1' 'Pull latest main' 'git pull origin main' '01-pull.log' 'Check the branch (git status), network access and that you are in the repo folder. Run: git pull origin main'

# 2. Install
Invoke-AutoStep '2' 'Install dependencies' 'npm install' '02-install.log' 'Check Node 22+ (node --version) and network access. Delete node_modules only if install fails, then run: npm install'

# 3. Build
Invoke-AutoStep '3' 'Build the app' 'npm run build' '03-build.log' 'Read the first error in 03-build.log. Fix the reported file, then run: npm run build'

# 4. Demo moat
Invoke-AutoStep '4' 'Run the demo moats' 'node scripts/demo-moat.mjs' '04-demo-moat.log' 'Read the FAIL line in 04-demo-moat.log. Confirm no other Galaxy process uses the demo data, then run: node scripts/demo-moat.mjs'

# 5. Doctor
Write-Host '[5/15] Run the doctor report'
Write-Host '  command: node server/doctor.mjs --json'
$doctorJson = Join-Path $outDir 'doctor.json'
$doctorText = & node (Join-Path $repo 'server\doctor.mjs') --json 2>&1
$doctorCode = $LASTEXITCODE
$doctorText | Set-Content -Path $doctorJson -Encoding UTF8
$doctorResult = if ($doctorCode -eq 0) { 'PASS' } else { 'FAIL' }
Add-StepResult '5' 'Run the doctor report' 'node server/doctor.mjs --json' $doctorResult $doctorJson $(if ($doctorCode -eq 0) { 'None. Continue to the next step.' } else { 'Open doctor.json and fix each "missing" tool it lists (node, ffmpeg, ffprobe, yt-dlp). Then run: node server/doctor.mjs --json' })
Write-Host ""

# 6. Prepare runtime
Invoke-AutoStep '6' 'Prepare the bundled runtime' 'npm run prepare:runtime' '06-prepare-runtime.log' 'Check network access for the runtime download and disk space. Run: npm run prepare:runtime'

# 7. Tauri build
Invoke-AutoStep '7' 'Build the Windows app and installer' 'npm run tauri:build' '07-tauri-build.log' 'Read 07-tauri-build.log. Rust missing: install rustup (stable MSVC). MSVC missing: install Visual Studio Build Tools with "Desktop development with C++. Then run: npm run tauri:build'

# 8. Installer checksum
Write-Host '[8/15] Installer checksum'
Write-Host '  command: Get-FileHash on the NSIS installer *.exe (SHA256)'
$checksumPath = Join-Path $outDir 'installer-sha256.txt'
$candidates = @(
  (Join-Path $repo 'src-tauri\target\release\bundle\nsis'),
  (Join-Path $repo 'src-tauri\target\release\nsis\x64')
)
$lines = New-Object System.Collections.Generic.List[string]
foreach ($dir in $candidates) {
  if (Test-Path $dir) {
    Get-ChildItem $dir -Filter *.exe -ErrorAction SilentlyContinue | ForEach-Object {
      $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
      $sizeMb = [math]::Round($_.Length / 1MB, 2)
      $lines.Add("$($_.FullName)")
      $lines.Add("  size: $sizeMb MB")
      $lines.Add("  SHA256: $hash")
      $lines.Add("  signed: no (unsigned installer; SmartScreen warning is expected)")
    }
  }
}
$lines | Set-Content -Path $checksumPath -Encoding UTF8
if ($lines.Count -gt 0) {
  Add-StepResult '8' 'Installer checksum' 'Get-FileHash <nsis installer>.exe -Algorithm SHA256' 'PASS' $checksumPath 'None. Continue to the next step.'
} else {
  Add-StepResult '8' 'Installer checksum' 'Get-FileHash <nsis installer>.exe -Algorithm SHA256' 'FAIL' $checksumPath 'No installer found. Run step 7: npm run tauri:build. Then rerun this script.'
}
Write-Host ""

# 9. SmartScreen path (manual)
Invoke-ManualStep '9' 'SmartScreen path' 'Install the unsigned installer on a clean profile and record the exact SmartScreen wording and click path (for example More info -> Run anyway).' 'If no installer exists, run step 7. If SmartScreen blocked the install, choose More info -> Run anyway and record the exact wording in evidence.md.'

# 10. Launch exe and shell log
Write-Host '[10/15] Launch the installed app'
Write-Host '  check: launch Galaxy from the Start menu and confirm the library screen loads'
$shellCaptured = Join-Path $outDir 'tauri-shell.log'
if (Test-Path $shellLog) {
  Copy-Item $shellLog $shellCaptured -Force -ErrorAction SilentlyContinue
  Write-Host "  shell log captured: $shellCaptured (source: $shellLog)"
} else {
  Write-Host "  shell log not found yet: $shellLog (launch Galaxy once, then rerun this script)"
}
$launchResult = 'BLOCKED'
if (-not $NonInteractive) {
  $answer = Read-Host '  Did the installed Galaxy window open and load the library? Type P for PASS, F for FAIL, or Enter for BLOCKED'
  if ($answer -match '^(p|pass)$') { $launchResult = 'PASS' }
  elseif ($answer -match '^(f|fail)$') { $launchResult = 'FAIL' }
}
Add-StepResult '10' 'Launch the installed app' 'Start menu -> Galaxy Music Library; shell log copied if present' $launchResult $shellCaptured $(if ($launchResult -eq 'PASS') { 'None. Continue to the next step.' } else { "If the window does not open, open $shellLog and read the last lines. Install WebView2 Evergreen runtime if it is missing, then launch again." })

# 11. Real library import (manual)
Invoke-ManualStep '11' 'Real library import' 'Import at least 2 real tracks from a folder on this PC. Confirm they appear in Library and play.' 'If import fails, open Settings -> Library folder, confirm the folder exists and is readable, then import again. Record the error text in evidence.md.'

# 12. Real speakers (manual)
Invoke-ManualStep '12' 'Real speakers or headphones' 'Play a track. Check EQ, crossfade, pause mid-fade, skip during fade, ReplayGain, media keys and a device switch.' 'If no sound, pick the output device in Settings -> Playback and check Windows volume mixer. Record which check failed in evidence.md.'

# 13. MCP edit rollback (manual) + token hygiene check
Write-Host '[13/15] MCP edit rollback'
Write-Host '  check: connect a real MCP client, make one edit, confirm the audit line and roll it back'
$tokenFound = 'not checked'
$tokenNote = 'Token not read (database missing or empty). Open Galaxy once, then rerun this script.'
if ((Test-Path $dbPath) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  $token = & node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); try { const row = db.prepare(\"SELECT value FROM settings WHERE key = 'mcpHttpToken'\").get(); process.stdout.write(row ? String(row.value) : ''); } catch { process.stdout.write(''); } db.close();" $dbPath 2>$null
  if ($token -and $token.Length -ge 32) {
    $tokenFound = 'no'
    Get-ChildItem $outDir -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
      if (Select-String -Path $_.FullName -SimpleMatch -Pattern $token -Quiet -ErrorAction SilentlyContinue) {
        $tokenFound = 'YES - rotate the token in Settings -> AI and MCP, then delete this evidence folder'
      }
    }
    $tokenNote = "Token length: $($token.Length) hex characters (value never printed). Token found in evidence files: $tokenFound"
  }
}
Write-Host "  token hygiene: $tokenNote"
$mcpResult = 'BLOCKED'
if (-not $NonInteractive) {
  $answer = Read-Host '  Did the MCP edit apply, log an audit line, and roll back? Type P for PASS, F for FAIL, or Enter for BLOCKED'
  if ($answer -match '^(p|pass)$') { $mcpResult = 'PASS' }
  elseif ($answer -match '^(f|fail)$') { $mcpResult = 'FAIL' }
}
if ($tokenFound -like 'YES*') { $mcpResult = 'FAIL' }
Add-Line "### Token hygiene for step 13"
Add-Line "- $tokenNote"
Add-Line ""
Add-StepResult '13' 'MCP edit rollback' 'Settings -> AI and MCP: connect client, one edit, audit line, rollback; token hygiene scan of evidence files' $mcpResult $outDir $(if ($mcpResult -eq 'PASS') { 'None. Continue to the next step.' } elseif ($tokenFound -like 'YES*') { 'Rotate the token in Settings -> AI and MCP, delete this evidence folder and rerun this script.' } else { 'Confirm the MCP client uses the current token and that Allow write tools is on. Check Settings -> AI and MCP -> Recent MCP activity for the edit line, then roll back from the same panel.' })

# 14. Mini-player (manual)
Write-Host '[14/15] Mini-player'
Write-Host '  check: open /mini-player for the route preview; compile the native Tauri shell and try always-on-top, tray and global shortcut over another app'
$miniResult = 'BLOCKED'
if (-not $NonInteractive) {
  $answer = Read-Host '  Did the native mini-player work over another app (always-on-top, tray, shortcut)? Type P for PASS, F for FAIL, or Enter for BLOCKED'
  if ($answer -match '^(p|pass)$') { $miniResult = 'PASS' }
  elseif ($answer -match '^(f|fail)$') { $miniResult = 'FAIL' }
}
Add-StepResult '14' 'Mini-player' 'Route preview /mini-player; native Tauri shell (always-on-top, tray, global shortcut) over another app' $miniResult (Join-Path $outDir 'evidence.md') $(if ($miniResult -eq 'PASS') { 'None. Continue to the next step.' } else { 'Route preview only: open /mini-player in the app. Native shell: run npm run tauri:build, launch the built exe and follow docs/MINI-PLAYER-STATUS.md failure points (Rust, MSVC, WebView2, tray, shortcut, DPI, multi-monitor).' })

# 15. Phone PWA (manual)
Invoke-ManualStep '15' 'Phone PWA preview' 'Install the PWA on a phone over the LAN preview and confirm it shows the cached library preview only (not streaming or sync).' 'If the phone cannot reach the PC, allow the LAN preview port in Windows Firewall (private network) and open the LAN URL shown in Settings. Reframe: cached library preview only; phone install is not tested on Linux.'

# Final summary
Add-Line "## Summary"
Add-Line ""
Add-Line "| Step | Name | Result | Output | Next exact fix |"
Add-Line "| --- | --- | --- | --- | --- |"
foreach ($row in $results) {
  Add-Line "| $($row.Step) | $($row.Name) | $($row.Result) | $($row.Output) | $($row.NextFix) |"
}
Add-Line ""
Add-Line "- Backup reminder: never delete '$dataDir' during cleanup. Back it up before any schema migration or reinstall."
Add-Line "- Shell log path: $shellLog"
$evidence | Set-Content -Path $evidencePath -Encoding UTF8

Write-Host "Evidence written to: $evidencePath"
Write-Host "Summary:"
foreach ($row in $results) {
  Write-Host ("  [{0}] {1}: {2}" -f $row.Step, $row.Name, $row.Result)
}
