# Galaxy Windows proof evidence collector.
# Read-only: writes only inside .\windows-proof-evidence\<timestamp>\ .
# Run after `npm run tauri:build` on Windows:
#   powershell -ExecutionPolicy Bypass -File scripts\windows-proof.ps1

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$outDir = Join-Path $repo "windows-proof-evidence\$stamp"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$evidence = New-Object System.Collections.Generic.List[string]

function Add-Line([string]$text) {
  $evidence.Add($text)
  Write-Host $text
}

Add-Line "# Galaxy Windows proof evidence"
Add-Line ""
Add-Line "- Captured: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')"
Add-Line "- Computer: $env:COMPUTERNAME"
Add-Line "- User: $env:USERNAME"
Add-Line "- Windows: $((Get-CimInstance Win32_OperatingSystem).Caption) build $((Get-CimInstance Win32_OperatingSystem).BuildNumber)"
Add-Line ""

# 1. Toolchain versions
Add-Line "## Toolchain"
foreach ($cmd in @('node', 'npm', 'git', 'rustc', 'cargo')) {
  $found = Get-Command $cmd -ErrorAction SilentlyContinue
  if ($found) {
    $ver = (& $cmd --version 2>&1 | Select-Object -First 1)
    Add-Line "- ${cmd}: $ver"
  } else {
    Add-Line "- ${cmd}: not found"
  }
}
$pkg = Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json
Add-Line "- package.json version: $($pkg.version)"
$conf = Get-Content (Join-Path $repo 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
Add-Line "- tauri.conf.json version: $($conf.version)"
Add-Line ""

# 2. Installer checksums
Add-Line "## Installer checksums"
$candidates = @(
  (Join-Path $repo 'src-tauri\target\release\bundle\nsis'),
  (Join-Path $repo 'src-tauri\target\release\nsis\x64')
)
$foundInstaller = $false
foreach ($dir in $candidates) {
  if (Test-Path $dir) {
    Get-ChildItem $dir -Filter *.exe -ErrorAction SilentlyContinue | ForEach-Object {
      $foundInstaller = $true
      $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
      $sizeMb = [math]::Round($_.Length / 1MB, 2)
      Add-Line "- $($_.FullName)"
      Add-Line "  - size: $sizeMb MB"
      Add-Line "  - SHA256: $hash"
      Add-Line "  - signed: $(if ($_.VersionInfo -and $_.VersionInfo.FileVersion) { 'file version ' + $_.VersionInfo.FileVersion } else { 'unknown' })"
    }
  }
}
if (-not $foundInstaller) {
  Add-Line "- No installer found. Run 'npm run tauri:build' first."
}
Add-Line "- Signing: installer is unsigned. SmartScreen warning is expected and documented in docs\WINDOWS-PROOF-CHECKLIST.md."
Add-Line ""

# 3. Shell log and app data
Add-Line "## App data folder"
$dataDir = if ($env:GALAXY_DATA_DIR) { $env:GALAXY_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'GalaxyMusic' }
Add-Line "- Data folder: $dataDir"
if (Test-Path $dataDir) {
  Get-ChildItem $dataDir | ForEach-Object { Add-Line "  - $($_.Name) ($(if ($_.PSIsContainer) { 'folder' } else { "$([math]::Round($_.Length / 1KB, 1)) KB" }))" }
} else {
  Add-Line "  - folder does not exist yet (launch Galaxy once)"
}
Add-Line ""

Add-Line "## Shell log"
$shellLog = Join-Path $dataDir 'tauri-shell.log'
if (Test-Path $shellLog) {
  Copy-Item $shellLog (Join-Path $outDir 'tauri-shell.log') -Force
  Add-Line "- Captured: tauri-shell.log ($((Get-Item $shellLog).Length) bytes)"
  Add-Line "  - last lines:"
  Get-Content $shellLog -Tail 15 | ForEach-Object { Add-Line "    $_" }
} else {
  Add-Line "- tauri-shell.log not found at $shellLog"
}
Add-Line ""

# 4. Doctor report
Add-Line "## Doctor report"
$doctorJson = Join-Path $outDir 'doctor.json'
try {
  $doctorOut = & node (Join-Path $repo 'server\doctor.mjs') --json 2>&1
  $doctorOut | Set-Content -Path $doctorJson -Encoding UTF8
  Add-Line "- Saved: doctor.json"
} catch {
  Add-Line "- Doctor failed: $($_.Exception.Message)"
}
Add-Line ""

# 5. Redaction check for the MCP token
Add-Line "## Token hygiene check"
$db = Join-Path $dataDir 'galaxy.db'
$tokenChecked = $false
if ((Test-Path $db) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  $token = & node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); try { const row = db.prepare(\"SELECT value FROM settings WHERE key = 'mcpHttpToken'\").get(); process.stdout.write(row ? String(row.value) : ''); } catch { process.stdout.write(''); } db.close();" $db 2>$null
  if ($token -and $token.Length -ge 32) {
    $tokenChecked = $true
    $hits = @()
    if (Test-Path $shellLog) {
      if (Select-String -Path $shellLog -SimpleMatch -Pattern $token -Quiet) { $hits += 'tauri-shell.log' }
    }
    Add-Line "- Token length: $($token.Length) hex characters (value not written here)"
    Add-Line "- Token found in tauri-shell.log: $(if ($hits -contains 'tauri-shell.log') { 'YES - ROTATE THE TOKEN' } else { 'no' })"
    Add-Line "- Audit check: open Settings -> AI and MCP -> Export log and search the JSON for the token. The E2E suite asserts the audit never stores it."
  }
}
if (-not $tokenChecked) {
  Add-Line "- Token not read (database missing or empty). Open Galaxy once, then run this script again."
}
Add-Line ""

# 6. Checklist status template
Add-Line "## Checklist status (fill in by hand)"
Add-Line ""
foreach ($item in @(
  '1. Clean-profile install (fresh user profile, SmartScreen path, first launch, bundled runtime, app data paths, shell log)',
  '1.5 Uninstall/reinstall preserves library',
  '2. Real speakers/headphones (EQ, crossfade, pause mid-fade, skip during fade, ReplayGain, media keys, device switch)',
  '3. Live services (MusicBrainz, LRCLIB, one permitted YouTube link, offline errors, rate limit/cache)',
  '4. Real MCP client (ChatGPT edit path, tools, edit, audit, rollback)',
  '5. Token mask, reveal auto-hide, copy, rotate on Windows',
  '6. Windows vault watcher (sync once, loop guard, tamper, orphan, regenerate backup)',
  '7. Origin-change queue restore on Windows'
)) {
  Add-Line "- [ ] $item -> PASS / FAIL / not run. Date: ____ Tester: ____ Evidence: ____"
}

$evidencePath = Join-Path $outDir 'evidence.md'
$evidence | Set-Content -Path $evidencePath -Encoding UTF8
Write-Host ""
Write-Host "Evidence written to: $evidencePath"
