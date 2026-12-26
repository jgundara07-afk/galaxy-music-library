# Galaxy Music Library

![Galaxy library on the generated demo fixture library](docs/screenshots/1440-library.png)

A private, local-first Windows desktop music library for the music you own, plus YouTube videos and playlists you have permission to save. No accounts, no sharing, no social feed, no recommendations, no telemetry, and no cloud sync.

**Status: beta, version 0.2.0.** Built and proven on Linux/headless only. Windows install, real speakers, live models, live YouTube and phone install are not proven yet. The matrix below says what is claimed and what is not.

## Install on Windows

Build from a fresh clone in PowerShell (full steps are under [Running the app](#running-the-app)):

```powershell
git clone https://github.com/jgundara07-afk/galaxy-music-library.git
cd galaxy-music-library
npm ci
npm run build
npm run prepare:runtime
npm run tauri:build
.\src-tauri\target\release\galaxy-music-library.exe
```

The per-user NSIS installer is written to `src-tauri\target\release\nsis\x64\nsis-output.exe` (also copied to `src-tauri\target\release\bundle\nsis\` when present). The installer is unsigned, so Windows SmartScreen shows a warning. The portable launcher `portable\Galaxy Music Library.cmd` runs the same bundled runtime without an install.

## Beta limits and claims matrix

| Claim | Status | Evidence and limits |
| --- | --- | --- |
| Metadata fill with provenance | Proven on Linux, **fixture** data | `eval50` numbers are **fixture** numbers: official-source data comes from `fixtures/eval50-manifest.json` (labeled fixture, not live network). Title 50/50, artist 50/50, display year 49/50, version 50/50, producer 4/4, fabricated fields 0, provenance 152/152, review rate 0.3%. Live MusicBrainz/Cover Art Archive/LRCLIB accuracy is not claimed. |
| Quality evidence labels | Proven on Linux, **synthetic** calibration | Calibration numbers are **synthetic**: generated 12 s tone and noise files in `scripts/quality-fixtures.mjs`, not copyrighted music. 10/11 classes correct, 7/8 transcodes detected, 0 false suspects, 3/11 inconclusive. Known limits: AAC 256 to FLAC is a measured miss, and MP3 320 is a hard case (detected in the synthetic run, still listed as hard). No detector certainty claim. Suspect wording is evidence only: no FAKE stamp, and nothing is auto-deleted or auto-replaced. |
| ChatGPT MCP edit | Proven by Jatin on 2026-12-26 | Reported fact: ChatGPT MCP connected to Galaxy and edited the Galaxy app. The edit applied; audit entry and rollback path exist in code and tests. Exact client path and track are not recorded here yet. Claude Desktop and Cursor stay optional and untested. |
| Research with citations | Fixture lane proven; live model unproven | Fixture transcript and mock endpoints are labeled. Live local Qwen (Ollama or llama.cpp) and live web sources are unproven until target proof. Research never writes track rows; candidates wait in review. |
| Local library, player V2, MCP token safety | Proven on Linux/headless | Backend, unit, E2E and screenshot checks in `docs/PROOF-MATRIX.md`. Windows UI repeat is pending. |
| Lossless default, YouTube lossy ceiling | Proven on Linux | Lossless files are preserved as lossless by default; MP3 conversion is opt-in. YouTube audio has a permanent lossy source ceiling and is never upgraded to FLAC. |
| Windows installer, real speakers, live Qwen, iPhone install, native mini-player shell, live YouTube | **Unproven** | Pending Jatin's Windows proof. The native mini-player shell, tray and global shortcuts are written but not compiled here; only the `/mini-player` route preview is proven. The YouTube playlist path is proven with a labeled fixture stub only; live import is not run. |

Galaxy does **not** claim: bit-perfect playback; search-any-song or downloading any track; a public download service; a signed installer; Windows proof from a Linux run; real-speaker proof; real-model or live-source accuracy; migration on a real user database; or detection of AAC 256 to FLAC. It does not claim a same-library streaming or sync feature on mobile: the mobile PWA is a cached library preview only. It does not claim trust that the native mini-player is always on top, has a working tray or global shortcuts until a Windows screenshot over another app exists.

### Mini-player status

The `/mini-player` route preview is available and shares the live local backend state. The native Tauri mini window, always-on-top flag, drag/snap, tray menu and global shortcuts are written in `src-tauri/src/main.rs` but were **not compiled or run on Linux**. They stay **unproven until Jatin compiles on Windows**. Doctor and Settings show this status as `mini-player-status`. Exact Windows compile steps and likely failure points are in [`docs/MINI-PLAYER-STATUS.md`](docs/MINI-PLAYER-STATUS.md).

## What it does

- **Add music** — import local audio files or a folder (MP3, M4A/AAC, FLAC, WAV, OGG/Opus, WMA, AIFF). Lossless formats (FLAC, WAV, AIFF, APE, WV, DSF, DFF, ALAC) are preserved as lossless by default. Conversion to MP3 is opt-in only: turn on `convertToMp3` in Settings, and the original file is still kept. Every file is copied into a managed library folder, SHA-256 deduplicated, processed in an all-or-nothing staging step, and interrupted imports are marked `interrupted` on restart. 10 generated tone fixtures with tags and procedural covers live in `fixtures/music/`.
- **Permitted YouTube links** — a single video link after ticking an explicit ownership/permission confirmation. The link is normalized to `https://www.youtube.com/watch?v=<id>` (playlist parameters stripped) and downloaded with `yt-dlp --no-playlist` into the same managed pipeline. Re-imports are deduplicated. Audio from YouTube has a lossy source ceiling. A lossy link is never shown as lossless, and a lossy file is never upgraded to FLAC.
- **YouTube playlist import (fixture stub proof)** — paste or drop a playlist link, expand entries with count, order, duration, channel and thumbnail before any download, select all, none or a range, and see each entry's rights before start. Unknown rights go to the wishlist only and never download. Blocked or duplicate entries never download. Pause, resume and cancel work, failures show per entry, and a finished playlist is created in source order with the permanent lossy source ceiling. Proven with `fixtures/youtube-playlist-stub.json` only; the live yt-dlp playlist path was not run.
- **Library** (primary screen) — 56 px rows, live filter by text, chips for All / Needs review / From this PC / From links, and sort by Recently added, Title, Artist, Album, Duration, or Play count. Long lists (over 40 rows) are virtualized with `@tanstack/react-virtual`.
- **Albums and playlists** — album grid (180 px cards) and album detail with Play all; playlists support create, rename, describe, add, reorder, remove, play, and delete with confirmation.
- **Search** — `/` or `Ctrl/Cmd+K` from anywhere; grouped Tracks / Albums / Playlists results, accent- and punctuation-insensitive, ranked title-first.
- **Now Playing and queue** — a pill player pinned at the bottom, full Now Playing screen with seek, shuffle, repeat (off / all / one), volume, a queue you can reorder by playing next, add to, jump to, or clear.
- **Stats** — computed only from real, counted plays: total plays, listening time, unique tracks, top artist, 14-day chart, most played tracks/artists/albums, and recent plays. Counted plays are private and stay on this PC. Clearing history asks for confirmation.
- **Metadata editor** — fix any track's title, artist, album, track number, year, and genre, upload cover art, or look up candidates on MusicBrainz (disabled when offline). Saving rewrites the MP3 ID3 tags and clears the review flag. An incomplete confidence score (< 90) flags a track for review; only a MusicBrainz match scoring above 90 is auto-applied.
- **Player V2** — WebAudio 10-band equalizer with presets, user presets, a live curve and limiter; equal-power crossfade; ReplayGain (off, track, album); gapless playback; and OS media keys through the Media Session API. The queue, queue index, shuffle, repeat, volume, EQ, crossfade and resume position are stored in SQLite (`player_session` and player settings). localStorage is only a fast cache that can be rebuilt from the database, so an origin or port change does not lose the queue.
- **Discovery** — full-text search with FTS5, including sidecar `.lrc` lyrics; liked tracks; smart views; artist pages; M3U8 export and import with a missing-file report; a lyrics panel with synced lines, click-to-seek, offset, and offline search message; Stats computed from counted plays.
- **Smart metadata** — an Inbox folder with an optional watcher, a filename cleaner, a review queue for low-confidence metadata, and a batch editor with a preview diff, backup, rollback and undo journal. MusicBrainz lookups are off when `GALAXY_OFFLINE=1`.
- **Markdown vault** — one-way generation from the database to `Vault/Artists/<artist>/<album>/<title>.md`, with guarded two-way sync for AI Notes and `ai_tags` (read-only `track_id` and `file_path`, rejected tampering, backup before overwrite, SHA-256 loop guard, optional folder watcher, orphan report without deletes).
- **AI and MCP** — a local MCP server over stdio (`server/mcp-stdio.mjs`) and Streamable HTTP on `127.0.0.1` with a bearer token. 16 tools and 5 resources; read-only by default; separate write and playback toggles; an audit log for every call with JSON export; config snippets for Claude Desktop, Cursor, Codex and ChatGPT, plus a safe config merge that backs up the file first. Playback tools run through the open Galaxy window and fail with a clear message when the app is closed.
- **Settings** — shows data and library locations, the MP3-conversion toggle, the AI and MCP panel, a JSON catalog backup export (catalog, playlists, history — no audio), and a safe move of the managed library folder to another drive.
- **Galaxy backdrop** — a Canvas starfield with 120 twinkling stars (3–6 s), constellation lines at 0.18 opacity, mouse parallax, an orbital pulse, and album glow. It turns off for `prefers-reduced-motion` and pauses when the window is hidden.

## What Galaxy claims and does not claim

Galaxy makes three core claims. Each has a proof status in [`docs/PROOF-MATRIX.md`](docs/PROOF-MATRIX.md) and a summary in [`docs/REPORT-MOAT-SPRINT.md`](docs/REPORT-MOAT-SPRINT.md). All `eval50` metadata numbers are fixture numbers and all quality calibration numbers are synthetic; see the matrix at the top.

- **Metadata:** Galaxy fills missing track details from rules and cited official sources. Every auto-filled field has a source record. Unknown fields stay empty. Research suggestions are not official and wait for human review.
- **Research:** Galaxy can use a local open model (Ollama or llama.cpp) or an optional cloud model to suggest missing details with citations. A validator checks each suggestion, and candidates wait in review. Research never writes a track row. Fixture and mock runs are labeled as such, not shown as live. No live model run is claimed.
- **Quality:** Galaxy checks audio locally and shows an evidence label (Verified Lossless, Lossless Container Unverified, Suspect Transcode, Lossy High, Lossy Source Ceiling, Unknown). Inconclusive is a valid result. Galaxy never automatically deletes, replaces or converts a file. A user-asked replace keeps the old file in an archive and supports undo. Calibration uses synthetic files; no detector certainty is claimed.

## MCP tools

The local MCP server runs over stdio (`server/mcp-stdio.mjs`) and Streamable HTTP on `http://127.0.0.1:4789/mcp`. A bearer token is required for HTTP. The token is masked by default in Settings → AI and MCP, and rotating it revokes the old token. Read tools work by default. Write tools (`enrich_track`, `research_track`, `update_track_metadata`, `batch_update_metadata`, `update_track_markdown`, `manage_playlist`, `import_inbox_scan`) need **Allow write tools**. Playback tools need **Allow playback control**.

**Tools**

- `search_library`, `get_listening_history`, `get_track_markdown`, `get_now_playing` — read library, history, vault note and player state.
- `enrich_track` — run deterministic official enrichment for one track id. Returns applied fields with provenance. Never overwrites user-edited fields. `dry_run: true` writes nothing.
- `research_track` — run the configured research lane for one track id. Queues candidates only and never writes the track row. Returns lane, job id, candidate count, cost in cents and fixture flag.
- `explain_metadata` — read provenance for a field or a whole track: value, tier, source title and URL, retrieved date, model name and fixture flag. Research values are marked `not_official: true`.
- `quality_report` — read quality label per track, evidence summary, confidence class and inconclusive list for `scope: "library"` or `scope: "album"` with `album_id`. Wording matches the UI.
- `upgrade_candidates` — read the upgrade queue with the reason per track. Read-only.
- `update_track_metadata`, `batch_update_metadata`, `update_track_markdown`, `manage_playlist`, `import_inbox_scan`, `control_playback`, `set_equalizer` — writes, vault edits, inbox scan and playback control with permission toggles.

All five metadata and research tools use a strict input schema (`additionalProperties: false`) and return a JSON object with named fields. Errors are plain text with no stack trace and no secret.

**Usage example** (HTTP transport, local token from Settings → AI and MCP):

```bash
curl -s http://127.0.0.1:4789/mcp \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"explain_metadata","arguments":{"track_id":1,"field":"year"}}}'
```

Use `"method":"tools/list"` to list every tool and its schema. Add `"dry_run": true` to `enrich_track` or `research_track` to check without writes.

**Proof:** `tests/mcp-research-tools.test.mjs` covers the five tools, strict schemas, dry-run safety, research provenance marked not official, quality wording, read-only upgrade queue, and plain errors for unknown track id, missing scope, malformed input and revoked token. See `docs/PROOF-MATRIX.md` row 4.10 and `docs/REPORT-MOAT-SPRINT.md` Slice 4 close.

## Running the app

### Desktop build (Tauri 2 shell)

The Tauri shell starts the bundled Node runtime (`runtime/node/node.exe runtime/server/index.mjs --port 0`), waits for `GALAXY_READY <port>` on stdout, opens the app window at `http://127.0.0.1:<port>/`, and terminates the Node process tree when the app exits.

| Artifact | Path |
| --- | --- |
| Shell executable | `src-tauri/target/release/galaxy-music-library.exe` |
| NSIS installer (per-user) | `src-tauri/target/release/nsis/x64/nsis-output.exe` (also copied to `src-tauri/target/release/bundle/nsis/` when present) |
| Bundled runtime | `runtime/` (`node/node.exe`, `server/`, `dist/`, `tools/bin/{ffmpeg,ffprobe,yt-dlp}.exe`) |

The release exe expects a `runtime/` folder next to itself (or as a Tauri resource). The installer ships `runtime/` as a resource. For a portable copy, place `galaxy-music-library.exe` and `runtime/` in the same folder.

#### Windows build from a fresh clone (PowerShell)

Requirements: Windows 10/11, Node.js 24+, Git, the Microsoft C++ Build Tools (Desktop development with C++), the WebView2 runtime, and Rust via rustup (`rustup default stable-msvc`).

```powershell
git clone https://github.com/jgundara07-afk/galaxy-music-library.git
git checkout main
cd galaxy-music-library
npm install
npm test
npm run build
npm run prepare:runtime
npm run tauri:build
node server/doctor.mjs
.\src-tauri\target\release\galaxy-music-library.exe
```

`npm run prepare:runtime` needs `yt-dlp.exe` in `tools/bin` and finds FFmpeg (or downloads a BtbN win64 shared build on first run); the Tauri build runs it again before compiling. The Windows proof steps are in [`docs/WINDOWS-PROOF-CHECKLIST.md`](docs/WINDOWS-PROOF-CHECKLIST.md) and the proof status is in [`docs/PROOF-MATRIX.md`](docs/PROOF-MATRIX.md).

### Portable launcher (no install, no Tauri)

[`portable/Galaxy Music Library.cmd`](portable) (wraps `Galaxy Music Library.ps1`) starts the same bundled runtime on a free port and opens an Edge app window; closing the window stops the server. Use `-UseDefaultBrowser` for the default browser or `-NoBrowser` to only start the server.

```powershell
portable\Galaxy Music Library.cmd
```

### Development

Requirements: Node.js 24+ (uses the built-in `node:sqlite`), `ffmpeg` and `ffprobe` on `PATH` (or in `tools/bin`), and `yt-dlp` in `tools/bin` or on `PATH` for link imports. The Rust toolchain is only needed to rebuild the Tauri shell.

```powershell
npm install
npm run dev          # API on http://127.0.0.1:4317 (API only) + Vite on http://localhost:5173
npm run build        # tsc -b && vite build -> dist/
npm run preview      # built UI + API on http://127.0.0.1:4317
```

## Commands

| Command | What it does |
| --- | --- |
| `npm test` | Backend `node:test` suites and Vitest unit tests |
| `npm run test:backend` | `node --test tests/*.test.mjs` (API, import pipeline, metadata, MusicBrainz gate, stats, playlists, backup, security, 1000-track library) |
| `npm run test:unit` | `vitest run` over `src/lib/*.test.ts` (format, search, sort, queue logic) |
| `npm run test:e2e` | `scripts/verify-e2e.mjs`: full acceptance journey in headless Chrome against the real server |
| `npm run verify` | `npm test` followed by `npm run test:e2e` |
| `npm run fixtures` | Regenerates the 10 tone fixtures and 3 covers in `fixtures/music/` with ffmpeg |
| `npm run screenshots` | Captures `docs/screenshots/` at 1440 x 900 and 375 x 812 |
| `npm run prepare:runtime` | Assembles `runtime/` (Node, server, `dist/`, tools) for the desktop shell |
| `npm run tauri:build` | Builds the Tauri shell + per-user NSIS installer (runs `prepare:runtime` first) |
| `node scripts/verify-youtube.mjs [url]` | One real-network YouTube import through the real `yt-dlp.exe` and ffmpeg in a throwaway data folder |

`npm run test:e2e` and `npm run screenshots` use an installed Chrome or Edge (path override: `CHROME_PATH`). The E2E suite stubs only the yt-dlp network transport so it stays deterministic; the real `yt-dlp.exe` network path can be exercised separately by `scripts/verify-youtube.mjs`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `/` or `Ctrl/Cmd+K` | Go to Search and focus the field |
| `Space` | Play / pause (ignored while typing or when a button/control has focus) |
| `M` | Mute / unmute |
| `ArrowLeft` / `ArrowRight` | Seek -5 s / +5 s |
| `?` | Open the shortcuts dialog |
| `Escape` | Clear search, or close the open dialog / menu |

## Data, privacy, and local security

- Data folder: `%LOCALAPPDATA%\GalaxyMusic` (override with `GALAXY_DATA_DIR`).
  - `galaxy.db` — SQLite database (`node:sqlite`, WAL mode) for catalog, playlists, play sessions, imports, and settings.
  - `Library/` — managed audio files grouped by `Artist/Album/` (movable in Settings).
  - `Covers/` — extracted or uploaded cover art.
  - `Temporary/` — staging area for in-flight imports (cleaned up on restart).
- The local server binds `127.0.0.1` only, validates the `Host` header against DNS rebinding, and checks the `Origin` header on mutating requests. There are no accounts and no telemetry; network access happens only for MusicBrainz lookups in the metadata editor and for a YouTube link you explicitly confirm. Set `GALAXY_OFFLINE=1` to disable MusicBrainz lookups.
- `GET /api/health` reports the bound port, versions, offline flag, and whether `ffmpeg`, `ffprobe`, and `yt-dlp` were found.

## How the rules work

- **Import rollback**: each file is written to `Temporary/` first, hashed, checked for duplicates (source SHA-256 and managed-file SHA-256), converted if needed, then moved into the library and recorded in one transaction. A failure leaves nothing half-imported; imports left running when the app closes become `interrupted`.
- **Metadata confidence**: embedded tags start at 100 when title, artist, album, and track number are present (the two deliberately incomplete fixtures start at 60 and 40). Scores below 90 put a track in **Needs review**; the editor shows the score and clears the flag to 100 when you save.
- **Counted plays**: a play session is keyed by a random session id. It counts once the track ends, or once you have listened to `min(30 s, max(1 s, floor(duration x 0.5)))` of real playback time (accumulated across pause/resume and seeks). Partial listens are kept as listening time but do not add a play. `DELETE /api/stats` (the "Clear history" button) removes all sessions.

## Project layout

```
galaxy-music-library/
  src/                    React + TypeScript UI (pages, components, lib stores/queries/logic)
  server/                 Node backend: index.mjs (HTTP API + static UI), db.mjs (SQLite store),
                          importer.mjs, metadata.mjs, musicbrainz.mjs, links.mjs, tools.mjs, ...
  src-tauri/              Tauri 2 shell (Rust) and NSIS bundle config
  portable/               Portable launcher (.cmd + .ps1) for the bundled runtime
  runtime/                Assembled locally by prepare:runtime; not committed
  scripts/                generate-fixtures, prepare-runtime, verify-e2e, verify-youtube, screenshots
  tests/                  Backend node:test suites + helpers (incl. fake yt-dlp transport)
  fixtures/               Generated MP3 fixtures, covers, manifest
  tools/bin/              Optional local tools; not committed
  public/                 favicon
```

