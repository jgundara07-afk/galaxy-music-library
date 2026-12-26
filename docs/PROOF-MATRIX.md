# Galaxy Moat Sprint — Proof Matrix

Date opened: 2026-12-26 (PST). Repo: `galaxy-music-library`, branch `main`. Base V2 HEAD: `8df7c9892c3ec7a3c57c48f283a11fcee78b8b70`.

Rule: a claim is shown as **Proven** only with evidence from the named target. Linux/headless proof from Buffy never counts as Windows, real-speaker, live-service, or bit-perfect proof. Items that need Jatin's Windows machine are **Pending target proof** with exact steps in `docs/WINDOWS-PROOF-CHECKLIST.md`.

Columns: Claim | Status | Proven where | Proven target | Date | Tester | Evidence or blocked note.

## 1. Slice 0 — V2 proof-gap gate

| # | Claim | Status | Proven where | Proven target | Date | Tester | Evidence or blocked note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0.1 | Windows Tauri/NSIS clean-profile install works: fresh user profile, published installer checksum, SmartScreen unsigned warning click path, first launch, bundled runtime, app data paths | Pending target proof | Not proven | Windows 10/11 with Jatin's user profile | — | Jatin | Blocked: no Windows and no Rust toolchain in Buffy's Linux VM. Steps and evidence script: `docs/WINDOWS-PROOF-CHECKLIST.md` §1, `scripts/windows-proof.ps1`. Installer checksum is printed by the script after the Windows build. Unsigned; never claim signed. |
| 0.2 | Uninstall then reinstall preserves the library (`%LOCALAPPDATA%\GalaxyMusic`) | Pending target proof | Not proven | Windows clean profile | — | Jatin | Blocked: no Windows VM. Steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §1.5. Data folder is outside the install path by design. |
| 0.3 | Shell log captured for install and launch | Pending target proof | Not proven | Windows | — | Jatin | Blocked: no Windows. Expected path `%LOCALAPPDATA%\GalaxyMusic\tauri-shell.log`. Script collects it. |
| 0.4 | Real speakers/headphones: EQ presets audible, crossfade blend, pause mid-fade resume has no pop or stuck fade, skip during fade, ReplayGain, OS media keys in background, device switch | Pending target proof | Headless Chrome WebAudio graph only (V2 E2E: crossfade equal-power error ≤ 0.0000, gapless 20 ms) | Windows with real speakers or headphones | — | Jatin | Blocked: no audio device in Buffy's VM. Headless numbers are not audible proof. Steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §2. |
| 0.5 | Live services: MusicBrainz lookup, LRCLIB synced lyrics, one permitted yt-dlp link, offline mode clear errors, rate-limit/cache behavior | Partly proven offline; live run Pending target proof | Offline gate and stubbed transport in backend tests and V2 E2E (local Linux) | Windows with live network | — | Jatin | Blocked: no live-network run in Buffy's VM. Steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §3, `node scripts/verify-youtube.mjs <url>`. |
| 0.6 | Real MCP client: ChatGPT MCP works and can edit the Galaxy app | **Proven** (as reported) | Jatin's machine, real ChatGPT MCP client | ChatGPT MCP client | 2026-12-26 01:42 PST | Jatin | Recorded fact from Jatin: ChatGPT MCP connected to Galaxy and edited the Galaxy app. The edit applied and the audit entry and rollback path exist in code (`mcp_audit`, metadata undo journal), proven in V2 E2E and backend tests. Exact client path (web tunnel or desktop), tool names called, edited track, audit entry id, and rollback screenshot are not yet written here; Jatin to attach them at acceptance. Claude Desktop and Cursor stay optional and untested. |
| 0.7 | MCP token is masked by default, reveal auto-hides, rotate invalidates the old token, and screenshots, logs and audit contain no token | Proven on Linux/headless; Windows UI check Pending | Moat slice 0 commit (this slice): masked default, 15 s auto-hide, copy without reveal, regenerate invalidates old token, E2E check, fresh 1440/375 screenshots | Windows app re-check | 2026-12-26 | Buffy (Linux) / Jatin (Windows re-check) | Code: `src/components/McpPanel.tsx` (`mcp-token` masked, `mcp-reveal-token`, 15 s hide timer), `server/db.mjs` `regenerateMcpToken`, backend and E2E assertions (token absent from audit, old token gets 401), screenshots show masked token. Windows re-check: `docs/WINDOWS-PROOF-CHECKLIST.md` §5. |
| 0.8 | Version bumped from 0.1.0 | Proven on Linux/headless | Moat slice 0 commit | All build targets read 0.2.0 | 2026-12-26 | Buffy | `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `server/index.mjs` (`APP_VERSION`), `server/mcp.mjs` (`SERVER_INFO`), `server/doctor.mjs`. Windows installer will carry 0.2.0 after the target build. |
| 0.9 | Stale report branch/vault/push lines fixed | Proven | Moat slice 0 commit: `docs/REPORT-GALAXY-V2.md` | — | 2026-12-26 | Buffy | Branch line, push line, vault line, and MCP version line corrected. |
| 0.10 | README lossless contradiction fixed: lossless preserved by default, convertToMp3 opt-in only, YouTube lossy ceiling never FLAC upgrade | Proven | Moat slice 0 commit: `README.md` | — | 2026-12-26 | Buffy | First bullet no longer says non-MP3 converts by default. YouTube bullet states the lossy source ceiling and that lossy files are never upgraded to FLAC. |
| 0.11 | Windows vault watcher: external `.md` edit syncs once, hash loop guard, tamper rejection, orphan report, regenerate backup | Pending target proof | Linux `fs.watch` recursive run in V2 E2E and backend tests | Windows 10/11 | — | Jatin | Blocked: Windows `fs.watch` recursive behavior needs one check. Steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §6. |
| 0.12 | Origin-change queue restore: new port or origin, or updated shell, restores queue, index, shuffle, repeat, volume, position from SQLite; poisoned localStorage loses | Proven on Linux/headless; Windows confirm Pending | V2 E2E on headless Chrome (server restarted on a different port, localStorage poisoned) | Windows after a shell update | — | Buffy (Linux) / Jatin (Windows) | V2 E2E check passed on `main`. Windows steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §7. |
| 0.13 | Bit-perfect audio | **Not claimed** | — | Windows audiophile spike only | — | — | Cut from this sprint. Convenience WebAudio mode is not bit-perfect. No UI, README, or demo claim until a Windows WASAPI exclusive spike passes. |
| 0.14 | Code signing | **Not claimed** | — | Later | — | — | Installer is unsigned. SmartScreen warning documented in the Windows checklist, never hidden. |

## 2. Moat claims (filled by slices 1–5)

| # | Claim | Status | Proven where | Proven target | Date | Tester | Evidence or blocked note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | Complete metadata with provenance: schema v6 migration, deterministic rules, dates distinct, credits and samples, completeness, explain drawer, review queue citations | Pending (slice 1–2) | — | — | — | — | — |
| M2 | Open-model research with citations and validator: local open-model lane default, citations validator, human review, no fabricated fields, MCP enrich/research/explain/quality tools | Pending (slice 4) | — | — | — | — | — |
| M3 | Lossless quality truth: labels, fake-lossless detector, source ceiling, upgrade-replace keeps plays/likes/playlists/notes, archive and undo, synthetic calibration report | Pending (slice 1, 3) | — | — | — | — | — |

## 3. Slice commit log

| Slice | Commit | Date | Notes |
| --- | --- | --- | --- |
| 0 | see git log on `main`: `agent(Freebuff): moat slice 0 proof matrix, mask/rotate MCP token, version 0.2.0, README lossless fix` | 2026-12-26 | Proof-gap gate. Code defects fixed. Windows/real-audio/live-service items stay pending Jatin's target run. |
