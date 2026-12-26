# Galaxy Windows Proof Checklist (for Jatin)

Purpose: close the target-proof gaps in `docs/PROOF-MATRIX.md`. Buffy's Linux/headless runs do not count for these items. Record each item as PASS or FAIL with date, tester, and the evidence file you captured. Nothing is claimed as proven until this is done.

Run everything in PowerShell as your normal user. Galaxy version for this sprint: **0.2.0**, unsigned.

Evidence helper: after the Windows build, run

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows-proof.ps1
```

It runs the 15 steps in order (pull, install, build, demo-moat, doctor, prepare runtime, tauri build, installer checksum, SmartScreen path, launch exe, real library import, speakers, MCP edit rollback, mini-player, phone PWA), prints each step, the command, PASS or FAIL or BLOCKED, the output path and the next exact fix, and never prints a token. It never deletes the library or the DB. It makes a safe copy of `galaxy.db` in the evidence folder and reminds you to back up `%LOCALAPPDATA%\GalaxyMusic` before any schema migration. It writes `windows-proof-evidence\<timestamp>\evidence.md` plus the shell log path (`tauri-shell.log`), the doctor JSON, and installer SHA-256 checksums. Attach that folder at acceptance. Use `-NonInteractive` to mark the manual steps BLOCKED instead of prompting.

---

## 1. Windows Tauri/NSIS clean-profile install

Do this on a fresh Windows user profile (or a new local Windows account) that has never run Galaxy.

1. Build on the build machine:
   ```powershell
   git pull origin main
   npm install
   npm test
   npm run build
   npm run prepare:runtime
   npm run tauri:build
   ```
2. Publish the installer checksum. Run:
   ```powershell
   Get-FileHash .\src-tauri\target\release\bundle\nsis\*.exe -Algorithm SHA256 | Format-List
   ```
   Copy the path, size, and SHA-256 into the evidence file. If the installer is at `src-tauri\target\release\nsis\x64\nsis-output.exe`, hash that file too and note which one you installed.
3. Sign in to the fresh profile. Copy the installer to it and run it.
4. SmartScreen: because the installer is unsigned, Windows may show "Windows protected your PC". Record the exact click path you see: **More info → Run anyway** (or whatever your Windows build shows). If no warning appears, record "no SmartScreen warning seen". Never claim the installer is signed.
5. Choose the per-user install location, finish the install, and launch Galaxy from the Start menu. Confirm the window opens with the starfield and the library screen loads.
6. Confirm the bundled runtime works offline: disconnect the network (or turn on airplane mode), launch Galaxy again, and confirm the library screen loads and a local file plays.
7. Record app data paths. In PowerShell:
   ```powershell
   Get-ChildItem "$env:LOCALAPPDATA\GalaxyMusic" | Select-Object Name, Mode, Length
   ```
   Expect `galaxy.db`, `Library\`, `Covers\`, `Inbox\`, `Vault\`, `Backups\`, and `tauri-shell.log`.
8. Capture the shell log: copy `%LOCALAPPDATA%\GalaxyMusic\tauri-shell.log` into the evidence folder. `scripts\windows-proof.ps1` does this for you.
9. Record: `node server\doctor.mjs` output (the script saves JSON). Confirm version 0.2.0, WAL journal, and required tools found.

Record: PASS/FAIL, date, tester, installer SHA-256, SmartScreen wording, shell log file.

## 1.5 Uninstall / reinstall preserves library

1. Import at least 2 tracks and confirm they appear in Library.
2. Settings → Apps → Galaxy Music Library → Uninstall. Do not delete `%LOCALAPPDATA%\GalaxyMusic` if asked.
3. Check that `%LOCALAPPDATA%\GalaxyMusic\galaxy.db` and `Library\` still exist.
4. Install the same installer again and launch. Confirm the 2 tracks, playlists, and plays are still there.
5. Play one track to confirm the library path still resolves.

Record: PASS/FAIL, date, tester, screenshot of the restored library.

## 2. Real speakers / headphones

Use real speakers or wired headphones. Volume at a safe level.

1. **EQ presets**: play a track, open Now Playing → EQ. Switch Flat, Bass, Treble. Confirm the sound changes clearly and the curve moves.
2. **Crossfade**: set crossfade to 2.0 s or 3.0 s. Near the end of a track, press Next. Confirm both tracks blend with no click and no loudness jump.
3. **Pause mid-fade**: start a 2–3 s crossfade near the end of a track. Press Pause during the blend. Confirm audio stops cleanly, the app does not freeze, and Resume continues without a pop or a stuck fade.
4. **Skip during fade**: play the fade again and press Next and Previous during it. Confirm the queue and the player state stay correct.
5. **ReplayGain**: switch Off, Track, Album on tracks with ReplayGain tags. Confirm the volume change matches the tags.
6. **OS media keys in background**: click another window so Galaxy is in the background. Press the keyboard Play/Pause, Next, Previous keys. Confirm Galaxy responds.
7. **Device switch**: while a track plays, switch Windows output from speakers to headphones (or Bluetooth). Confirm playback continues and the EQ and volume still apply.

Record each item PASS/FAIL with what you heard and saw. A headless measurement is not a substitute.

## 3. Live services

1. **MusicBrainz**: with network on and offline mode off, open a track in the metadata editor and run a MusicBrainz lookup. Confirm candidates appear and a high-confidence match can be applied.
2. **Offline mode**: turn offline mode on (or set `GALAXY_OFFLINE=1`) and run the lookup again. Confirm the clear offline message appears and nothing hangs.
3. **LRCLIB**: open a track with no local `.lrc`, run the online lyrics lookup. Confirm synced lyrics appear, the active line follows playback, click-to-seek works, and the offset buttons shift the lines. Turn offline mode on and confirm the clear offline message.
4. **One permitted YouTube link**: pick one video you own or have permission to save. In Add Music, tick the permission box, paste the link, import. Confirm the track imports once and a second import of the same link is skipped. Optional script run:
   ```powershell
   node scripts\verify-youtube.mjs "https://www.youtube.com/watch?v=<id>"
   ```
5. **Rate limit / cache**: repeat a MusicBrainz lookup for the same track a few times quickly. Confirm the app stays usable and shows a clear message if the service rate-limits. Confirm repeated lookups reuse the cache (no error or hang).
6. Record the exact error text you see for offline mode.

Record: PASS/FAIL per service, date, tester, network used (yes/no).

## 4. Real MCP client (record the proven ChatGPT edit)

Already proven by Jatin on 2026-12-26 01:42 PST: ChatGPT MCP connected to Galaxy and edited the Galaxy app. To complete the proof record, add these details to `docs/PROOF-MATRIX.md` row 0.6 at acceptance:

1. Client path: ChatGPT web with OpenAI Secure MCP Tunnel, or ChatGPT desktop. State which one.
2. Tools called: for example `search_library`, then `update_track_metadata` with `dry_run: true`, then `dry_run: false`.
3. Edit applied: track id, field, old value, new value. Screenshot the change in Galaxy.
4. Audit entry: open Settings → AI and MCP → Recent MCP activity, confirm the call appears, export the log to `galaxy-mcp-audit.json` and attach it.
5. Rollback: undo the edit from the metadata undo journal or batch backup, confirm the old value returns, screenshot it.
6. Token hygiene: screenshot Settings → AI and MCP with the token masked. If the token was ever shown in a screenshot before slice 0, click Regenerate token and confirm the old token now gets 401 (optional check).

Claude Desktop and Cursor stay optional. Do not claim they were tested.

## 5. Token mask, reveal, rotate in the Windows app

1. Open Settings → AI and MCP. Confirm the Token box shows 32 mask dots, not the token.
2. Click Reveal token. Confirm the token appears, the button says Hide token, and it hides itself after about 15 seconds.
3. Click Copy token while masked. Paste into a scratch file. Confirm it is the real token (length 48 hex) and then delete the scratch file.
4. Click Regenerate token. Confirm the toast says old tokens no longer work, the box shows masks again, and the old token gets HTTP 401 from `POST http://127.0.0.1:<mcp port>/mcp`.
5. Confirm no token appears in the audit list, the exported audit JSON, or `tauri-shell.log`.

Record: PASS/FAIL, date, tester, screenshots with the token masked only.

## 6. Windows vault watcher

1. Settings → AI and MCP → Generate vault. Confirm notes exist under `%LOCALAPPDATA%\GalaxyMusic\Vault\Artists\...`.
2. Turn on Watch folder.
3. Open one note in Notepad, add a line under `## AI Notes`, save. Wait 3 seconds. Confirm Settings shows the sync applied 1, and Galaxy shows the note text on the track.
4. Wait another 3 seconds. Confirm the next sync applies 0 (hash loop guard) and the file does not change.
5. Change `file_path` in a note's frontmatter, save. Confirm the sync reports it rejected and the file is untouched (tamper rejection).
6. Add a stray `My note.md` in the vault folder. Confirm it is listed as an orphan and is not deleted.
7. Click Generate vault. Confirm the tampered note is restored and a backup exists under `%LOCALAPPDATA%\GalaxyMusic\Backups\vault\`.

Record: PASS/FAIL, date, tester, evidence file paths.

## 7. Origin-change queue restore on Windows

1. Load 3 tracks, turn shuffle on, repeat all, set volume to about 60%, and pause mid-track (for example at 0:20).
2. Close Galaxy completely.
3. Start the server on a different port (for example `node server\index.mjs --port 4400` from the repo, with `GALAXY_DATA_DIR` pointing at your data folder) and open `http://127.0.0.1:4400/` in Edge or Chrome. Or install the updated shell so it opens on a new port.
4. Confirm the queue, current track, queue index, shuffle, repeat, volume, and position come back from SQLite.
5. For the stronger check, clear site data for the old origin, reload, and confirm the state still returns.
6. Also check the built 0.2.0 shell: close and reopen it and confirm the session returns.

Record: PASS/FAIL, date, tester, ports used.

## 7.5 Live-source pass capture (Slice 2, read-only public APIs)

Goal: repeat the same bounded live run on Windows and attach the output. Windows stays the target proof.

Limits (same as the Linux run): read-only public APIs only (MusicBrainz, Cover Art Archive, LRCLIB), at most 25 fixture tracks, no audio downloads, no credentials, no spend. The script waits at least 1100 ms between HTTP requests. It stores counts, field names and call results only. It never stores or prints lyric text.

1. Open PowerShell in the repo root on the Windows machine.
2. Clear the offline gate for this run only:
   `Remove-Item Env:GALAXY_OFFLINE -ErrorAction SilentlyContinue`
3. Run the bounded pass:
   `node scripts\eval-live.mjs`
4. Read the console summary. It prints one line per service: attempted, ok, 404, HTTP errors, network errors, plus applied fields and missing provenance rows. Exit code 0 means the pass completed or degraded with exact errors. Exit code 2 means blocked: no endpoint responded.
5. Open `docs\EVAL-MOAT-SPRINT-LIVE.json` and `docs\EVAL-MOAT-SPRINT.md` (section between `LIVE-PASS:START` and `LIVE-PASS:END`). Confirm:
   - `date`, `trackCount` (25 or fewer), `outcome` (`completed`, `completed_with_errors`, `degraded` or `blocked`), and `elapsedMs` are present.
   - `endpoints` lists MusicBrainz, Cover Art Archive and LRCLIB.
   - `services` shows counts per endpoint and `errors` lists the exact HTTP or network error if one happened.
   - `provenance.missingCount` is 0, or the missing rows are listed.
   - No lyric text appears anywhere in either file. Search for a known lyric line and confirm no hit.
6. Start the app, open Settings, scroll to Enrichment. Confirm the `Live-source pass` box shows the date, track count, endpoints and outcome from the JSON file.
7. If MusicBrainz returns HTTP 503 on some calls, that is a normal public-API rate limit on a shared address. Record the exact count and do not retry in a loop.
8. Run `git status` and attach the changed evidence files. Do not paste lyric text into the report or screenshots.

Record: PASS/FAIL per endpoint, date, tester, Windows version, outcome value, exact errors, and the attached JSON path.

## 7.6 Real-title live pass capture (Slice 2, turn 3, tight limits)

Goal: repeat the real-title pass on Windows and attach the output. This pass proves a live MusicBrainz match writes provenance rows.

Limits: at most 5 real public-domain or traditional titles, read-only MusicBrainz and Cover Art Archive only. Do NOT call LRCLIB in this pass. At least 2000 ms between MusicBrainz requests. HTTP 503 gets two retries with backoff (3000 ms, 6000 ms), then the failure is recorded and the pass moves on. No audio downloads, no cover image downloads, no credentials, no spend, no lyric text stored, printed or screenshotted. The cover URL is stored only.

1. Open PowerShell in the repo root on the Windows machine.
2. Clear the offline gate for this run only:
   `Remove-Item Env:GALAXY_OFFLINE -ErrorAction SilentlyContinue`
3. Run the bounded real-title pass:
   `node scripts\eval-live-real.mjs`
   The script takes about 25 to 60 seconds because of the 2 s MusicBrainz spacing.
4. Read the console summary: outcome, MusicBrainz attempted/ok/httpErr/retries/exhausted, Cover Art Archive attempted/ok/404, and one line per title with matched, score, live fields and cover URL.
5. Open `docs\EVAL-MOAT-SPRINT-LIVE.json`, `entries[1]` (kind `real_titles`), and the section between `LIVE-REAL:START` and `LIVE-REAL:END` in `docs/EVAL-MOAT-SPRINT.md`. Confirm:
   - `trackCount` is 5 or fewer and `limits.lrclibCalled` is `false`.
   - `retries.log` lists any HTTP 503 and the backoff used. `errors` lists only failures that ended a request.
   - `liveMatchWroteProvenance` is true or false, and `matches[].liveMatchedFields` lists the fields per track.
   - `provenance.missingCount` is 0.
   - No lyric text appears anywhere. Search for a known lyric line and confirm no hit.
6. Start the app, open Settings, scroll to Enrichment. Confirm the `Real-title live pass` box shows date, track count, endpoints, outcome and the live match count.
7. Open track detail for a matched title from the pass. Click Explain on `Album` or `Released date`. Confirm the MusicBrainz source link, quote, confidence and retrieved date.
8. Run `git status` and attach the changed evidence files. Do not paste lyric text into the report or screenshots.

Record: PASS/FAIL per service, date, tester, Windows version, outcome value, live fields written, retries used, exact errors, and the attached JSON path.

## 7.7 Quality analysis capture (Slice 3, turn 1)

Goal: repeat the local quality calibration and UI check on Windows. Everything is local: no network, no copyrighted audio, only synthetic files generated on this PC.

1. Open PowerShell in the repo root on the Windows machine. Confirm ffmpeg and ffprobe are available (bundled tools folder or PATH):
   `ffmpeg -version` and `ffprobe -version`
2. Run the calibration:
   `node scripts\eval-quality.mjs`
   If either tool is missing, the script writes status `blocked` in `docs/EVAL-QUALITY.md` and exits 0 without numbers. That is the honest result. Record it and install FFmpeg to continue.
3. Open `docs\EVAL-QUALITY.md` and `docs\EVAL-QUALITY.json`. Confirm status `completed`, the per-class table with cutoff and shelf values, the aggregate numbers, and the listed misses (AAC 256 to FLAC on the Linux run). Confirm no pass target was invented.
4. Start the app and open track detail for a lossy MP3 (for example First Light). Scroll to Signal and quality. Before analysis the label must be Unknown with a reason. Click Analyze audio.
5. Confirm the label becomes Lossy Source Ceiling, source ceiling says Lossy source (permanent), the evidence text describes a lossy MP3 and has no verdict word, facts show Codec MP3, and the analyzed time is set. Click Analyze again and confirm the label stays the same.
6. If you can, open a FLAC from a trustworthy purchase or CD rip with a full-band spectrum and confirm Verified Lossless. Open a FLAC made from an MP3 and confirm Suspect Transcode with cutoff evidence and "not a verdict" wording.
7. Missing tool check: close the app, set `$env:GALAXY_FFMPEG='C:\missing\ffmpeg.exe'`, start the API or app again, run Analyze on a fresh track. The label must stay Unknown and the card must say ffmpeg is missing. Remove the variable afterwards.
8. Attach `docs\EVAL-QUALITY.md`, `docs\EVAL-QUALITY.json` and 1440x900 and 375x812 screenshots of the signal card. Confirm no token is visible and no horizontal overflow happens.

Record: PASS/FAIL for calibration, PASS/FAIL for UI label and permanent ceiling, PASS/FAIL for missing tool Unknown, date, tester, Windows version, exact aggregate numbers, misses listed, and the attached files.

## 7.8 Quality surfaces capture (Slice 3, turn 2)

Goal: repeat the quality surface checks on Windows at 1440x900 and 375x812. Everything is local and uses synthetic calibration files.

1. Run `node scripts\eval-quality.mjs` again and open `docs\EVAL-QUALITY.md`. Confirm the new "Detector sensitivity experiment (not enabled)" section lists both the baseline and higher-resolution numbers, and that AAC 256 remains a measured miss. Confirm no fixture file was edited.
2. Start the app. On the Library screen confirm each track row shows a text quality badge. Unanalysed tracks must say Unknown. Analyze a track in track detail and confirm its row badge changes to the stored label without a page reload.
3. Open Albums. Confirm each album card shows a quality summary line. Open an album with mixed labels (for example one FLAC from a trustworthy purchase or CD rip and one FLAC made from an MP3) and confirm the card and album header say "Labels differ. Weakest: ..." with the weakest label stated plainly.
4. On the Library screen turn on Lossless only. Confirm Unknown and lossy rows leave the list, and search and sort still work. Turn on Verified only too. Confirm only Verified Lossless rows remain and both toggle buttons show pressed. Try a search with no match and confirm the empty state is honest and Clear filters restores the full list.
5. Open the row menu for an analysed track and choose Quality evidence. Confirm the stored spectrogram, cutoff, shelf, confidence, analyzed date and UTC time, and the evidence sentence with no verdict word. Open Quality evidence for an unanalysed track and confirm it says Unknown and analysis is pending with no spectrogram or invented values.
6. Capture 1440x900 and 375x812 screenshots of: row list with badges, album summary, both filters active, and the evidence view. Confirm no token is visible, no horizontal overflow happens, and no console errors appear.

Record: PASS/FAIL for badges, album summary, both filters, evidence view, pending state and experiment table; date; tester; Windows version; exact card and album summary values seen; and the attached files.

## 7.9 Upgrade queue, replace flow and storage budget capture (Slice 3, turn 3)

Goal: repeat the upgrade queue, careful replace flow, undo and storage budget panel on Windows at 1440x900 and 375x812. Everything is local; use synthetic calibration files or copies of files you own. Never claim bit-perfect playback.

1. Prepare a lossy track with listening history: use a track you own or a synthetic MP3, play it (or use one with counted plays), like it, add it to a playlist, add a note and change its genre. Confirm its quality label is Lossy Source Ceiling or another lossy label.
2. Import a verified lossless copy of the same recording through Add music → Files. Use the same title, artist and album as the lossy track. Do not convert anything. Confirm the imported FLAC appears in the library.
3. Open Upgrade in the sidebar. Confirm the lossy track is a candidate with a rank, reasons (for example Played N times, Liked, In N playlist, Lossy Source Ceiling, Not verified lossless), plays, liked state, playlist count, and ISRC/MusicBrainz ID when set. Confirm the page says Galaxy does not download, search or add tracks, and lists Bandcamp, Qobuz, CD and artist purchase as wishlist purchase sources.
4. Click Export wishlist CSV and open the downloaded file. Confirm the header has title, artist, isrc, musicbrainz_recording_id, quality_label, plays, liked, purchase_from, reasons, and that the candidate row carries its ISRC, MusicBrainz ID, title and artist.
5. Click Replace with better file on the lossy candidate. Choose the imported lossless file and the correct acquisition origin (for example CD rip). Click Check match. Confirm it passes and shows fingerprint similarity, duration difference and metadata match.
6. Version mismatch block check: import (or use) a copy tagged as a remaster or live version of the same song, choose it in the dialog, and click Check match. Confirm it is blocked with a version or remaster mismatch message, says it was routed to the version graph with nothing replaced, and the original file and label are unchanged. Close the dialog without replacing.
7. Reopen the dialog for the lossy candidate and choose the correct same-version lossless file. Check match, then click Replace and archive old file. Confirm:
   - the new label is Verified Lossless;
   - plays, liked state, playlist membership, notes, metadata, genre and user edits stay unchanged;
   - the dialog shows the archive path under `Archive\replacements\...` and the archive checkbox/checksum note, plus audit rows with actor `local_user`, action and UTC time;
   - the old file exists in the archive folder and the old active path has the new file;
   - the newly imported duplicate source row is gone from the library.
8. Click Undo and restore previous file. Confirm the previous file is back with the previous lossy label, plays/likes/playlists/notes stay, the archived old file remains in the archive folder as a record, and an undo audit row is written.
9. Run `node --test tests\upgrade.test.mjs` on Windows. Confirm the mid-way failure test passes for every failure stage and the track 47 acceptance test passes.
10. Open Settings → Storage budget. Confirm library size by label, archive folder files/size, FLAC 1000 tracks at about 4 minutes = 20 to 28 GB, MP3 320 = 9.6 GB, and the current upgrade queue projection. Set a warning budget below the current library size and save. Confirm a warning appears that says it is a warning only and nothing is blocked, and that imports, playback and upgrades still work. Set the budget to 0 to turn the warning off.
11. Capture 1440x900 and 375x812 screenshots of: the upgrade queue with candidate reasons, the replace dialog showing the archive path and undo steps, and the storage budget panel. Confirm no token is visible, no horizontal overflow happens, and no console errors appear.

Record: PASS/FAIL for queue and wishlist CSV, match check, version mismatch block and version graph link, replace + archive + preserved stats/notes, undo, mid-way failure backend test, track 47 acceptance test, storage budget warn-only behavior, and screenshots; date; tester; Windows version; exact values seen; and attached files (CSV, archive path, screenshots).

## 8. Bit-perfect (not claimed)

No item here is required for this sprint. Do not claim bit-perfect audio in any demo. A future Windows WASAPI exclusive spike needs its own report.
