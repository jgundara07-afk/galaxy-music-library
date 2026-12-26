# Galaxy Moat Sprint Report

Date: 2026-12-26. Branch: `main`. App version: 0.2.0. Slices 0–6 are closed on Linux/headless; **Slice 6 is closed at 7 of 7 items on Linux scope and the whole sprint is 7 of 7 slices closed on Linux scope (100%)**. Target-environment verification (Windows desktop/tray, real speakers, real listening history, phone install, real database migration, live local model, live sources and a live YouTube playlist if wanted) stays pending on Jatin's machine. Sections 2 and 5 keep the Slice 5 anchor-run numbers from code commit `5fda348`; the Slice 6 close receipt is in section 9. Fixture, mock and synthetic data are labeled as such.

## 1. Opening: what this sprint set out to prove

- **Metadata:** Galaxy fills missing track details from rules and cited official sources, keeps a source record for every filled field, and leaves unknown fields empty.
- **Research:** Galaxy can ask an open model for missing details with citations, but every suggestion is only a candidate for human review and never writes a track row by itself.
- **Quality:** Galaxy checks audio files locally and shows evidence labels, including an honest inconclusive count, and it never deletes, replaces or converts a file without the user's action.

## 2. Results table

| Moat | Claim | Exact result on current code | Commit | How it was measured |
| --- | --- | --- | --- | --- |
| Metadata | Missing details are filled with provenance and zero fabricated fields. | Demo copy: 14 fields applied, 14/14 have an applied source record (100%), 0 fabricated, completeness total 262 → 289, Silver Thread 15 → 42, Track 09 album/year stay empty. Eval50: title 50/50, artist 50/50, title+artist 100%, display year 49/50 = 98%, version 50/50 = 100%, producer recall 4/4 = 100%, review rate 1/300 = 0.3%, provenance 160/160 = 100%, duplicates 2/2, 0 false duplicates, 1 known review-queue failure. | `5fda348` | `npm run demo:moat` and `npm run eval` on Linux/headless. Demo uses deterministic rules plus one labeled fixture official-source response. Eval50 uses fixture official-source data, no model. |
| Research | Open-model research queues cited candidates and never writes the track row. | Demo copy: fixture lane job 11, 2 candidates (`leaked_date`, `release_status`), review 1 pending, 0 fields applied, track row and provenance rows unchanged, citations marked fixture. MCP: 16 tools, five new tools with strict schemas, dry-run safe, research/value marked not official. | `5fda348` | `npm run demo:moat`; backend, unit and E2E tests with fixture transcript and mock loopback/cloud endpoints. No live model. |
| Quality | Labels come from local evidence and the inconclusive count is reported honestly. | Demo copy: 10/10 `lossy_source_ceiling` (generated MP3 fixtures), 0 unverified/unknown labels. Calibration: 10/11 classes = 90.9%, transcode 7/8 = 87.5%, non-hard-case 6/7 = 85.7%, MP3 320 detected yes, false suspects 0/3 = 0%, controls not suspect 2/2, inconclusive 3/11 = 27.3%, provenance rows 11/11, single miss `aac_256_to_flac`. | `5fda348` | `npm run demo:moat` and `npm run eval:quality` on Linux with real local ffmpeg/ffprobe 7.0.2. Calibration audio is synthetic. |

### Eval50 detail (current run, fixture official sources, no model)

Run: `npm run eval` -> `docs/EVAL-MOAT-SPRINT.json`, `docs/EVAL-MOAT-SPRINT.md`. Generated `2026-12-26T15:08:49.952Z`, schema v9, report elapsed 2322 ms (wall 3047 ms), manifest SHA-256 `7ceac0e77f295a21094d3698fdb660af41171cdf1943c6f247c17a01b6425c64` unchanged, cost 0 cents. No eval entry was tuned.

| Metric | Actual | Target | Result |
| --- | --- | --- | --- |
| title accuracy | 50/50 = 100% | >= 98% | PASS |
| artist accuracy | 50/50 = 100% | >= 98% | PASS |
| title+artist accuracy | 100/100 = 100% | >= 98% | PASS |
| display year accuracy | 49/50 = 98% | >= 95% | PASS |
| version accuracy | 50/50 = 100% | >= 90% | PASS |
| producer recall | 4/4 = 100% (3 tracks with producer source) | >= 80% | PASS |
| fabricated fields | 0 | <= 0 | PASS |
| review rate | 1 queued / 300 evaluated = 0.3% | <= 25% | PASS |
| provenance coverage | 160/160 = 100% | >= 100% | PASS |
| duplicate detection | 2/2 pairs, 0 false duplicates | 2/2 | PASS |

Failure 5: `unreleased_leak_dates`, field `displayYear`, expected 2022, actual 2024. The leaked date sources differ by more than one year, so Galaxy queues both citations for review and keeps the embedded year until a human accepts. This is counted as a display-year miss. All seven target checks match the earlier turn; only run time changed (767 ms in turn 1 to 2322 ms now).

### Quality calibration detail (current run, synthetic audio)

Run: `npm run eval:quality` -> `docs/EVAL-QUALITY.json`, `docs/EVAL-QUALITY.md`. Date 2026-12-26, schema v9, report elapsed 13669 ms (wall 14275 ms). Tools: ffmpeg 7.0.2-static and ffprobe 7.0.2-static; fpcalc not found (optional, not used). Pipeline: real `analyzeTrackQuality` path. AAC 256 stays a measured miss; the higher-resolution experiment matched baseline and stays disabled.

| Class | Expected | Actual label | Confidence | Cutoff kHz | Shelf dB/kHz | HF floor dB | RMS dBFS | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flac_original | verified_lossless | verified_lossless | consistent | 21.90 | 0.0 | -13.4 | -22.3 | PASS |
| mp3_128_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 16.76 | 95.3 | -73.7 | -22.7 | DETECTED |
| mp3_192_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 18.83 | 96.3 | -73.9 | -22.5 | DETECTED |
| mp3_256_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 19.52 | 96.5 | -74.2 | -22.3 | DETECTED |
| mp3_320_to_flac (hard case) | suspect_transcode | suspect_transcode | likely_transcode | 20.20 | 96.7 | -74.2 | -22.3 | DETECTED |
| aac_128_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 17.29 | 101.1 | -74.1 | -22.3 | DETECTED |
| aac_256_to_flac | suspect_transcode | lossless_container_unverified | consistent | 21.90 | 0.0 | -13.4 | -22.3 | MISS |
| opus_96_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 20.37 | 63.9 | -73.4 | -22.3 | DETECTED |
| opus_160_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 20.37 | 63.7 | -73.3 | -22.3 | DETECTED |
| flac_dark_filtered_control | not_suspect_inconclusive | lossless_container_unverified | inconclusive | 17.52 | 4.2 | -59.7 | -22.4 | INCONCLUSIVE |
| flac_quiet_control | not_suspect_inconclusive | lossless_container_unverified | inconclusive | 21.90 | 0.0 | -13.4 | -48.3 | INCONCLUSIVE |

Aggregate numbers are identical to the earlier turn (10/11, 7/8, 6/7, 0 false suspects, 3/11 inconclusive, 11/11 provenance, one AAC 256 miss). Per-class cutoff and shelf values move slightly between runs because the synthetic set is generated fresh each run. Fixtures and thresholds were not changed.

### Demo script output (current run)

Command: `npm run demo:moat -- --screenshots` (wall 41.1 s including six screenshots). It copies the 10-track demo library to a temp folder, starts one headless offline app on a temp data folder, and walks the three moats in order. Actual output:

```
PASS moat 1 metadata: applied_fields=14, provenance=14/14 (100%), fabricated_fields=0, completeness_total=262->289, Silver Thread completeness=15->42, Silver Thread album=Soft Signals year=2022, Track 09 album/year stay empty, sources=fixture official source (labeled, not live) + deterministic rule
PASS moat 2 quality: demo_labels=lossy_source_ceiling:10 (Lossy Source Ceiling), demo_unverified_or_unknown_labels=0/10, calibration_classes=10/11 (90.9%), transcode=7/8 (87.5%), low_mid=6/7 (85.7%), mp3_320_detected=true, false_suspects=0, controls_not_suspect=2/2, inconclusive=3/11 (27.3%), miss=aac_256_to_flac (expected suspect_transcode, got lossless_container_unverified, confidence consistent, cutoff 21902 Hz, shelf 0 dB/kHz), provenance_rows=11/11; real local ffprobe/ffmpeg analysis, no label guessed
PASS moat 3 research: lane=fixture, fixture=true, model=fixture-transcript, job_id=11, candidates=2 (leaked_date,release_status), review_id=1, review_status=pending, track_row_unchanged=true, provenance_unchanged=true, applied_fields=0, citations_fixture=true; nothing written to the track row
DEMO PASS: all three moats proved on a copy of the demo library. Fixture data stays labeled; no live model or live network request.
```

The script fails loudly and exits non-zero if any moat claim is false: missing provenance, any fabricated field, wrong or invented demo data, missing ffmpeg/ffprobe, calibration numbers that differ, a non-fixture research lane, a missing candidate, an applied research field, or a changed track/provenance row.

## 3. Honest limits and blocked items

### Where the proof is fixture, mock or synthetic

- **Eval50 metadata:** official-source responses are **fixture data** in `fixtures/eval50-manifest.json` (labeled fixture, not live network). Model lane is none. No live MusicBrainz, Cover Art Archive or LRCLIB call runs in `npm run eval`.
- **Quality calibration and demo quality:** audio is **synthetic** (12 s stereo 44.1 kHz pink noise plus tones generated with ffmpeg; the demo library is 10 generated tone fixtures). No real copyrighted music is analyzed here. AAC 256 to FLAC is a measured miss.
- **Demo moat 1:** deterministic rules plus **one labeled fixture official-source response** for Silver Thread (`musicbrainz.org/release-group/fixture-silver-thread`, recording `mb-silver-thread`). No live source lookup.
- **Demo moat 3:** the **fixture transcript** lane (`model=fixture-transcript`, source `fixture://galaxy-demo/research-transcript`). UI labels it `Fixture transcript (not live)` and `fixture (not live)`.
- **MCP, research lanes and UI research tests:** loopback Ollama/llama.cpp and cloud endpoints are **mock HTTP responses** in backend and E2E tests; cloud job-log screenshots use a mock cloud endpoint. No live model or live cloud request is made in these tests. Fixture runs show the fixture label in UI copy.
- **Screenshots:** demo states come from the demo copy with a labeled fixture source, fixture research candidate and synthetic calibration audio. The `mcp-*` and `research-*` screenshots come from the app seeded with fixture/mock data; the settings token is masked in every screenshot.
- **Live-source passes (earlier commits):** Slice 2 ran two bounded read-only live passes. Fixture-track pass (`5249308`): outcome `completed_with_errors`, 25 tracks, MusicBrainz 10 HTTP 200 / 15 HTTP 503, LRCLIB 25 HTTP 404, no field applied from a live match. Real-title pass (`5249308`): outcome `completed`, 5 tracks, 5/5 matched score 100, MusicBrainz 10 HTTP 200 / 1 HTTP 503 retried once, Cover Art Archive 2 HTTP 200 / 3 HTTP 404, LRCLIB 0 calls, no cover image downloaded. Neither is an accuracy benchmark and live accuracy is not claimed.

### Blocked items: exact reason and who can prove

- **Real local model run (blocked on Linux VM; Jatin can prove):** doctor says `Model not found at http://127.0.0.1:11434. Connection refused. No local model server is listening on that address.` No Ollama or llama.cpp server or Qwen-class 7 to 14B model is installed in Buffy's VM. Jatin can prove it on his machine with Ollama or llama.cpp and a Qwen-class 7 to 14B model (for example `qwen2.5:7b-instruct`), through the Research button, MCP `research_track`, and `scripts/demo-moat.mjs` with a live local lane. Live cloud lane also needs Jatin's OpenRouter key (off by default; no key is set here).
- **Live sources and live network behavior (blocked on Linux VM for current proof; Jatin can prove):** current eval50 is fixture official-source data, not a live MusicBrainz/Cover Art Archive/LRCLIB run. Windows/live-network repeat is in `docs/WINDOWS-PROOF-CHECKLIST.md` §3, §7.5 and §7.6 (`node scripts/eval-live.mjs`, `node scripts/eval-live-real.mjs`, MusicBrainz/LRCLIB/one permitted YouTube link). Live accuracy is not claimed.
- **Windows repeat and Windows UI proof (blocked: no Windows in Buffy's Linux VM; Jatin can prove on Windows 10/11):** repeat eval50, quality calibration (ffmpeg and ffprobe in PATH or `tools/bin`), build, unit, backend, E2E with Chrome or Edge, doctor, `npm run demo:moat`, the full screenshot suite and the six demo screenshots at 1440x900 and 375x812; Windows app install/uninstall, vault watcher `fs.watch`, and MCP token UI re-check. Steps: `docs/WINDOWS-PROOF-CHECKLIST.md` §1, §4, §5, §6, §7. A real ChatGPT MCP edit was reported by Jatin on 2026-12-26 01:42 PST; the exact client path, tool names, edited track, audit entry and rollback screenshot are still to be attached by Jatin. Claude Desktop and Cursor stay untested.
- **Real speakers / headphones (blocked: no audio device in Buffy's VM; Jatin can prove on Windows with speakers or wired headphones):** headless Chrome WebAudio graph only (current E2E: crossfade 23 samples over 1949 ms, equal-power error <= 0.0000; gapless gap 26.8 ms; not audible proof). Sound checks for EQ presets, crossfade, pause mid-fade, ReplayGain, background media keys and device switch are in `docs/WINDOWS-PROOF-CHECKLIST.md` §2.
- **Migration on the real database (blocked: no access to Jatin's real user database; Jatin can prove on Windows with a copy of it):** schema v5 to v9 migration, backup, idempotent reopen, rollback and kill-mid-migration are proven on a V2-shaped database fixture and temporary databases on Linux only (`tests/migration.test.mjs`, `scripts/rollback-db.mjs`). Jatin should run the steps in `docs/WINDOWS-PROOF-CHECKLIST.md` §1 and row 1.1 on a copy of his real database.
- **Not claimed:** bit-perfect playback, signed installer, live local model behavior on this VM, live-source accuracy, Windows proof, real-speaker proof, real-database migration, AAC 256 to FLAC detection. Optional fpcalc (Chromaprint/AcoustID) and yt-dlp are not installed in this VM; doctor reports them with hints. AcoustID key is not set. Offline mode is `no`.

## 4. What a user can do today

- Add your own audio files or one permitted YouTube link. Edit any track's details. Galaxy fills missing details from rules and cited official sources when allowed, shows the source record and history for each field, lets you revert, and never overwrites your own edit. Unknown details stay empty.
- Run research from the track editor after installing a local model (Ollama or llama.cpp with a Qwen-class 7 to 14B model), or with your own cloud key if you turn cloud on. Suggested details with citations wait in the review queue. You can accept, reject or edit each one. Research never changes the track by itself, and research values are marked as model inference, not official.
- Analyze audio quality locally. See a plain label, the evidence, the spectrogram, album summaries and filters. Inconclusive is a normal result. Use the upgrade queue and wishlist to plan better purchases. If you replace a lossy file, Galaxy asks first, keeps the old file in an archive, keeps your plays, likes, playlists, notes and edits, and supports undo. It never auto-deletes, auto-replaces or auto-converts.
- Connect an AI assistant through the local MCP server. The token is masked by default and rotating it revokes the old one. Read tools work first; write and playback tools need separate switches. Research and enrichment tools have dry-run checks, each call is audited, and errors are plain text with no secret.
- Keep your library private on this PC: no account, no telemetry, no cloud sync. Markdown notes, playback queue, search, playlists, stats, equalizer, crossfade and ReplayGain work in the app. Bit-perfect playback is not claimed.

## 5. Full test, build and screenshot counts from the current code

All runs are Linux/headless on code commit `5fda348`, 2026-12-26. Wall times are measured from the command start to finish.

| Check | Result | Wall time | Notes |
| --- | --- | --- | --- |
| Build (`npm run build`) | pass | 42.5 s (42476 ms) | `tsc -b` and vite build; vite reported built in 16.17 s; chunk-size warning only. |
| Unit (`npm run test:unit`) | 104/104 pass | 5.6 s (5611 ms) | 10 test files; vitest duration 4.76 s. |
| Backend (`npm run test:backend`) | 115/115 pass | 121.7 s (121746 ms) | node test runner duration 121553.8 ms. |
| E2E (`npm run test:e2e`) | 38/38 pass | 142.8 s (142796 ms) | Script reported 141.8 s. One earlier run in this turn hit a queue-timing assertion on the slow VM; clean rerun passed 38/38. |
| Doctor (`npm run doctor`) | pass | 0.3 s (309 ms) | Schema v9, Node v24.22.1, ffmpeg/ffprobe found, required tools found; ytDlp/fpcalc absent; model connection refused; AcoustID key not set; research/fingerprinting degraded with hints. |
| Eval50 (`npm run eval`) | pass 7/7 targets | 3.0 s (3047 ms) | Report elapsed 2322 ms; fixture official-source data; 1 known failure. |
| Quality calibration (`npm run eval:quality`) | pass, 1 miss recorded | 14.3 s (14275 ms) | Report elapsed 13669 ms; synthetic audio; AAC 256 miss kept. |
| Demo (`npm run demo:moat -- --screenshots`) | all 3 moats PASS | 41.1 s (41132 ms) | Includes 6 demo screenshots. |
| Screenshots | 113 PNG files in `docs/screenshots/` | — | 111 existing at turn 1 plus 2 results-table images (`1440-moat-results-table`, `375-moat-results-table`); 6 demo state images refreshed this turn. |

Tests cover: rules, provenance, enrichment, metadata, import, library, links, player, stats, search/lyrics, migration, doctor, quality, upgrade, credits/samples, research (27 tests including 8 helper unit tests), vault/MCP, and the five Slice 4 MCP tools (strict schemas, dry-run safety, not-official marking, quality wording, upgrade queue and rejections). Existing E2E checks cover the full app journey including 1000-track UI, mobile layout, research flows with mock endpoints, MCP with 16 tools and the demo screenshot smoke.

## 6. Slice log (in order)

| Slice | Commit | Result |
| --- | --- | --- |
| 0 | `6c7c4e3` | Proof matrix, Windows checklist, MCP token masked by default with auto-hide and rotate, version 0.2.0, README lossless fix. Accepted. |
| 1 | `9a73313` | Schema v6 migration with backup, rollback script, kill-mid-migration test, doctor readiness rows, empty states. Accepted. |
| 2 (turn 1) | `c680f3b` | Deterministic metadata core, provenance, enrichment, explain drawer, review citations, eval50 report. |
| 2 (turn 2) | `4e23e22` | Credits and samples with user provenance, bounded live-source pass, review/explain polish. |
| 2 (turn 3) | `5249308` | Real-title bounded live pass (5/5 matched, 1 HTTP 503 retried, 3 cover 404s, no LRCLIB), Windows checklist §7.6, Slice 2 close. |
| 3 (turn 1) | `c05e1a9` | Quality schema, local ffprobe/ffmpeg analysis, six labels, calibration eval, signal card. |
| 3 (turn 2) | `be177ea` | Quality row badges, album summary, filters, evidence view, AAC 256 experiment published with miss kept. |
| 3 (turn 3) | `b71ae88` | Schema v7, upgrade queue and wishlist, careful replace with archive and undo, track 47 acceptance, storage budget, Slice 3 close. |
| 4 (turn 1) | `fad6a08` | Schema v8 research sources, three research lanes, validator, injection defense, privacy allowlist, cost caps, doctor, Settings panel. |
| 4 (turn 2) | `124ac90` | Schema v9 model/fixture provenance, fixture demo candidate, review accept/reject/revert with audit, explain drawer, Research button states. |
| 4 (turn 3) | `7bcc13b` | Five MCP tools with strict schemas, dry-run safety, not-official marking, README MCP section, Slice 4 close. |
| 5 (turn 1) | `5fda348` | Final eval50 and quality calibration numbers, `scripts/demo-moat.mjs`, six demo screenshots, Slice 5 turn 1. |
| 5 (turn 2) | this commit on `main` (after `5fda348`) | Final morning report in requested order, README claims section, proof matrix final rows, secret and label audit, results-table screenshots. Slice 5 closed on Linux; Windows, real model, live sources, real speakers and real-DB migration remain with Jatin. Slice 6 not started. |
| 6 (turn 1) | `2f472fa` | Rights-safe search/add with wishlist, mobile PWA preview with honest offline state, redesign prototype B toggle with Tidal Teal palette. Accepted. |
| 6 (turn 2) | this commit on `main` (after `2f472fa`) | Lyrics UI with immersive mode, local taste graph and DJ lite queue with plain reasons and skip/less-like feedback. Items 1–5 of 7 done (about 71%). |
| 6 (turn 3, close) | this commit on `main` (after `5998886`) | Desktop mini-player preview sharing the live backend, Tauri mini window/tray/global shortcuts/drag-snap/position-memory code (blocked: needs Jatin on Windows), YouTube playlist fixture-stub import with rights guard, selection, pause/resume/cancel, video-ID then fingerprint dedupe, source-order playlist and permanent lossy source ceiling. Item 6 desktop proof blocked on Windows; item 7 proven with fixture stub. Slice 6 closed at 7/7 items on Linux scope; whole sprint 7/7 slices closed on Linux scope. |

## 7. Slice 6 — turn 1 of 3 (in progress)

**Status:** turn 1 of 3 done. **3 of 7 items** are addressed in this turn (about 43% of Slice 6 items). Slice 6 is **not complete**. Turn 2 is now done too; see section 8. Turn 3 items are listed as not started below. Started after Slice 5 close (`422cf22` on `main`).

### Item 1 — Search and add, rights safe

- **Library search box:** the Library page now has a "Rights-safe search & add" panel with track title and artist fields. It searches the configured official source (MusicBrainz) through the existing `searchRecordings` function, so it uses the same request throttle. Results are cached in the existing `lyrics_cache` table under `search:add:mb:<title>|<artist>`.
- **Rights before add:** every result has a rights badge and note before any add:
  - **Confirmed free / public domain** only when the source has explicit free/public-domain evidence (`public_domain`, `cc0`, `cc-by`, `confirmed_free`, and similar allowlisted values).
  - **Unknown rights** by default when evidence is missing, custom, or unclear. Unknown is shown in amber and says "This is not permission to download." It is never a green light.
  - **Blocked for commercial download** when the source says blocked, not for commercial download, all rights reserved, or similar. The add button is disabled and the API returns HTTP 400 `rights_blocked` if called directly.
  - A client cannot post `confirmed_free` without evidence and get a green entry; the server stores it as `unknown`.
- **Add writes a wishlist entry only:** `POST /api/search/wishlist` stores title, artist, source, source link, rights state, rights note, `downloadClaim: false`, and `wishlistOnly: true` in the `searchWishlist` setting. `GET /api/search/wishlist` lists entries. It never downloads a file and never says a file was downloaded. The UI says "wishlist only, never a download" and each entry says "Wishlist entry only. Not downloaded."
- **Local path source ceiling:** a lossy local file stays lossy. The new backend test imports the fixture MP3 set, runs real local quality analysis, and asserts `lossy_source_ceiling` and `sourceCeiling: lossy_source`.
- **States:** empty results (`search-add-empty`), no network / unreachable source (`search-add-no-network`; offline mode returns `state: no_network` without touching the network), and duplicate result (`search-add-duplicate-*`, disabled add, "Already in your library as ...").
- **Tests:** `tests/search-add.test.mjs` has 3 tests and all pass: classifier branches, API rights branches, cache hit without second fetch, duplicate, offline, empty, network failure, missing query, wishlist add for confirmed and unknown, blocked rejection, spoofed green rejection, duplicate add, fixture labels, and local lossy ceiling.
- **Honest limit:** the tests and screenshots use a **fixture official-source response** labeled `Fixture official-source data (not live)` in the UI. Live MusicBrainz currently has no rights/license field, so live results from MusicBrainz default to `unknown`. Confirmed-free results need a source with explicit rights metadata. No live rights lookup or download was tested here.

### Item 2 — Mobile PWA preview

- **Manifest and icons:** `public/manifest.webmanifest` sets name, short name, `start_url: "/?source=pwa"` (opens the library), `display: standalone`, theme/background colors, and three PNG icons: 192, 512, and maskable 512 in `public/icons/`. `index.html` links the manifest, apple touch icon and mobile web app meta tags.
- **Service worker:** `public/sw.js` caches the app shell (shell page, manifest, favicon, icons, and runtime static assets). It deliberately skips `/api/` and `/media/` so it never serves fake library data. It is registered in production builds from `src/main.tsx`.
- **Offline state:** on a successful library load the app saves a library snapshot in `localStorage["galaxy.cachedLibrary.v1"]`. When the browser is offline, the app shell still loads from the service worker; the library loads from that snapshot and a banner says **"Offline, showing cached library. Connect to load fresh data and make changes."** If there is no snapshot, the library shows "Offline and no cached library yet" instead of an empty library that looks real.
- **Proof:** `scripts/screenshots-slice6.mjs` loads the app online, waits for the service worker to control the page, saves the cached snapshot, sets the browser offline, reloads, and asserts the offline banner and the cached library count are present with no empty state. It also captures the installed-style layout by emulating `display-mode: standalone` at 375x812.
- **Preview only:** UI copy in the standalone preview bar and navigation panel says: "Mobile preview: install on a phone is not tested here. Jatin can test install on his phone." Docs repeat this limit. Install on a real phone, the home-screen icon, and a real standalone launch were **not** tested here. Jatin can test install on his phone.

### Item 3 — Redesign prototype A/B

- **Real toggle:** the sidebar (desktop) and navigation sheet (mobile) have a `Prototype B` toggle with a `not final` badge and the note "Prototype, not final. The current design stays the default. Jatin picks later." It changes the same running app and components, uses the same data, and stores the choice in `localStorage["galaxy.design"]`. New sessions start on the current design.
- **Named palette:** `docs/DESIGN.md` now has design notes for the default **Cosmic Plum** tokens and the alternate **Tidal Teal** tokens. Prototype B changes the CSS custom properties, panel/control radii, and starfield opacity. It is clearly different but not a mockup image.
- **Label and default:** when Prototype B is on, a banner says "Prototype B visual direction. Prototype, not final. Jatin picks the final design later. The current design stays the default." The default load has no prototype banner and keeps Cosmic Plum.
- **Screenshots:** individual 1440x900 screenshots exist for library and now-playing in both directions; side-by-side 1440x900 images show both directions with the same data. Jatin picks the final direction later.

### Not done this turn / blocked

- **Real phone install (blocked here; Jatin can test):** no phone or physical mobile browser is attached to the Linux VM. Headless Chrome emulates `display-mode: standalone` and offline mode only. Jatin can test install on his phone.
- **Live official-source rights (blocked here; Jatin can prove):** tests and screenshots use a labeled fixture official-source response. Live MusicBrainz gives no rights field, so live results stay `unknown` unless a source returns explicit rights metadata. Jatin can repeat on his network.
- **Windows UI repeat (blocked here; Jatin can prove on Windows 10/11):** search panel, PWA preview and prototype toggle were proven in headless Chrome on Linux only.
- **Slice 6 items 4–7 not started:** lyrics UI, taste graph, mini-player widget and YouTube import wait for turn 2 and turn 3. Slice 6 remains in progress.

### Counts and build receipt for turn 1

All numbers came from runs in this turn on this working tree before the turn 1 commit:

- **Build:** pass, wall 17.8 s (17774 ms); Vite build 5.83 s. `dist/` includes the manifest, service worker and icons.
- **Unit tests:** 104/104 pass, 10 files, wall 2.5 s (2543 ms); Vitest duration 1.96 s.
- **Backend tests:** 118/118 pass, wall 60.0 s (59951 ms); runner duration 59.67 s. This includes the 3 new `tests/search-add.test.mjs` tests. (Before this turn: 115 tests.)
- **Screenshots:** 10 new screenshots, 123 PNG files total in `docs/screenshots/`. New: `1440/375-search-add-rights`, `375-pwa-installed-preview`, `375-pwa-offline`, `1440-redesign-library-current`, `1440-redesign-library-prototype`, `1440-redesign-now-playing-current`, `1440-redesign-now-playing-prototype`, `1440-redesign-library-side-by-side`, `1440-redesign-now-playing-side-by-side`.
- **Service worker offline reload:** passed in `scripts/screenshots-slice6.mjs` (real `context.setOffline(true)` + reload; cached library count present; offline banner present; no empty state).
- **E2E:** 38/38 checks pass, wall 129.2 s (129158 ms), script 128.3 s. The first invocation failed before any test because `CHROME_PATH` was not set; the rerun with headless Chrome passed. This is the existing E2E suite rerun after Slice 6 turn 1 changes. Headless measurements from this run: crossfade 28 samples over 1976 ms, equal-power error <= 0.0000; gapless gap 17.2 ms.


## 8. Slice 6 — turn 2 of 3 (completed in turn 2; see section 9 for close)

**Status (at turn 2 close):** turn 2 of 3 done. **5 of 7 items** were addressed across turns 1–2 (about 71% of Slice 6 items). Turn 3 (mini-player widget, item 6, and YouTube playlist import, item 7) was completed in the close turn; see section 9. Turn 2 started after accepted turn 1 commit `2f472fa` on `main`.

### Item 4 — Lyrics UI with immersive mode

- **Synced lyrics (`.lrc`) timestamps:** hidden by default. A `Show timestamps` / `Hide timestamps` toggle appears for timed lyrics and is remembered as pressed state; when off, no timestamp elements are rendered in the line list. The label says `Synced lyrics (.lrc)` with a note that timestamps are hidden by default and the toggle shows them for editing.
- **Plain lyrics:** the label is `Plain lyrics — timing is not available`. There is no timestamp toggle, no timed line list and no progress timing bar. In immersive mode plain lyrics show a banner with the same label and plain text only; no fake active line is invented.
- **Empty lyrics:** the panel says `No lyrics found.` with the real recovery text and `Galaxy never invents lyric lines. This track stays empty until a real source or file has lyrics.` No immersive button is shown when there are no lyrics.
- **Now Playing full view:** synced lyrics scroll in the existing panel, the active line follows the player clock, and clicking a line seeks to that line's timestamp with the offset applied. Unit tests cover the seek target with positive and negative offsets (never before zero).
- **Offset kept when the track changes:** the user offset is stored in `localStorage["galaxy.lyrics.offsetMs"]` and is used as the starting offset on every track, while the existing per-track offset API is still called so saved values and E2E restart checks keep working. The UI script sets `+500 ms` on the plain track, changes to First Light and confirms `+500 ms` is still shown and stored.
- **Immersive mode:** a body portal overlay with a blurred, darkened cover image (a gradient fallback exists for tracks with no cover), a dark scrim, one large active line, dim previous and next lines, and a progress bar that keeps filling across long instrumental gaps. The generated `.lrc` fixture has a 8.9 s gap between 4.6 s and 13.5 s; after an `ArrowRight` seek in the immersive view the bar is filled past 40% and the label reads `Instrumental gap`. The overlay uses fixed dark tokens (`#070b12` background, white active line, `#cbd5e1` neighbours, `#5eead4` accent) so it stays readable above both Cosmic Plum and Tidal Teal. Unit tests assert WCAG AA (>= 4.5:1) for active, neighbour and accent on the background, and main/soft text on both palette grounds.
- **Reduced motion:** the overlay reads `prefers-reduced-motion`; scripts/tests run with Playwright `reducedMotion: 'reduce'`, assert `data-reduced-motion="true"`, and CSS disables transitions in that mode. Lyric auto-scroll uses `behavior: 'auto'` when reduced motion is on.
- **Keyboard controls:** `Space` toggles play/pause, `ArrowLeft` / `ArrowRight` seek 5 s back or forward, `ArrowUp` / `ArrowDown` seek to the previous or next line, and `Escape` closes. The script presses each control and asserts the player or overlay changes.
- **Tests and fixtures:** 5 new unit tests in `src/lib/lyrics.test.ts` cover the shared/clamped offset, click seek, plain versus synced versus empty labels, long-gap progress and AA contrast. All lyric text in the repo, tests and screenshots is original generated fixture text; no copyrighted lyric text was added. No live lyric lookup was run in this turn.
- **Not claimed:** cover art above the overlay is the real fixture cover; real phone touch gestures and Windows rendering were not checked here.

### Item 5 — Taste graph AI DJ lite

- **Local-only source:** `server/tasteGraph.mjs` reads the local SQLite `plays` table joined to tracks, artists and albums, and explicit DJ feedback stored in the local settings table. Routes: `GET /api/taste/graph`, `GET /api/taste/dj?currentTrackId=`, `POST /api/taste/feedback`, `POST /api/taste/feedback/reset`. Every response states `localOnly: true`, `network: false`, `model: false`, `machineLearning: false`. There is no network request and no model call.
- **Readable panel:** the new `Taste & DJ` page (under Insights) shows real totals: sessions, counted plays, completed, short skips, listen time, unique tracks/artists/genres. With enough data it shows top artists and top genres with finish percent and real counts, top tracks by real plays, and recent plays with `Finished`, `Skipped` or `Counted play` badges. The 1440 screenshot shows 8 sessions, 6 counted plays, 5 finished (63%), 2 skips, 56 s, and Nova Vale 80% finished (4 of 5 sessions).
- **Not enough plays yet:** below 5 counted plays the page shows a clear `Not enough plays yet` panel with real counts and no graph shape or bars. The DJ panel shows `Not enough plays yet` and an empty pick list; it does not invent a pick or a reason. Both the 1-play and 0-play cases are tested; the screenshots use a separate 1-play database.
- **DJ queue:** picks up to 10 next tracks using simple readable rules from the real graph. Each pick has one plain reason line built from real counts, for example `You finish this artist 80% of the time (4 of 5 sessions).` Other picks use real artist/genre percentages or the honest line that the track or artist has not been played yet and is next in the library. No machine-learning claim appears; the panel says `No network. No model call. No machine learning. Reasons use only real counts from this PC.` The `Play DJ queue` button starts playback with the current picks as the queue.
- **Skip and Less like this:** `Skip` removes that track from the next picks; `Less like this` removes the track, its artist and its genre. Both call the local feedback route, update the graph and DJ queries, show the feedback counts, and visibly reorder/shorten the pick list. The backend test and the UI script both prove the change: after Skip, pick 1 changes and the skipped track is gone; after Less like this, the track, its artist and its genre are absent from the next picks. `Reset DJ feedback` restores the picks.
- **Tests:** `tests/taste.test.mjs` has 2 backend tests covering the honest not-enough state (1 play and 0 plays), real counts, the 80% artist line, 10 picks, plain reasons with no machine-learning wording, skip/less-like changes and exclusions, and reset.
- **Honest limits:** tests and screenshots seed play rows through the real `POST /api/plays` route on generated fixture tracks; this is real SQLite data, but it is fixture listening history, not Jatin's real listening history. A short session (`counted=0`) counts as a skip; a session past half-way that was not finished is a counted partial play, not a skip. Finish rate is completed sessions divided by all sessions for that artist or genre. The DJ uses deterministic local rules, not AI or machine learning, and does not learn beyond explicit feedback.

### Not done this turn / blocked

- **Item 6 mini-player widget and item 7 YouTube playlist import:** not started in turn 2; these are turn 3.
- **Real listening history (pending Jatin):** the taste graph and DJ were proven with seeded fixture plays on Linux. Jatin can repeat on his own listening history on Windows.
- **Windows UI repeat (pending Jatin):** lyrics panel, immersive mode, Tidal Teal overlay contrast, taste graph and DJ were proven in headless Chrome on Linux only.
- **Real phone install (still pending from turn 1):** not tested here; Jatin can test on his phone.
- **Live lyric lookup:** not run in this turn; fixture `.lrc` sidecar and plain-sidecar files were used.

### Counts and build receipt for turn 2

All numbers came from runs in this turn on this working tree before the turn 2 commit:

- **Build:** pass, wall 12.5 s (12524 ms); Vite build 4.41 s; TypeScript clean.
- **Unit tests:** 109/109 pass, 10 files, wall 2743 ms; Vitest duration 2.07 s. This includes 5 new lyrics tests (12 in `src/lib/lyrics.test.ts`, up from 7).
- **Backend tests:** 120/120 pass, wall 75.4 s (75361 ms); runner duration 75.22 s. This includes the 2 new `tests/taste.test.mjs` tests (up from 118).
- **E2E:** 38/38 checks pass, wall 100.8 s (100773 ms), script 100.3 s. Existing lyrics E2E step passed unchanged after the offset and immersive changes.
- **Screenshots:** 18 new screenshots, 141 PNG files total in `docs/screenshots/`. New at 1440x900: `1440-lyrics-now-playing`, `1440-lyrics-timestamps-on`, `1440-lyrics-immersive-gap`, `1440-lyrics-immersive-gap-prototype`, `1440-lyrics-immersive-plain`, `1440-lyrics-plain`, `1440-lyrics-empty`, `1440-taste-graph`, `1440-taste-dj`, `1440-taste-dj-after-feedback`, `1440-taste-not-enough`, `1440-taste-dj-not-enough`. New at 375x812: `375-lyrics-now-playing`, `375-lyrics-immersive-gap`, `375-taste-graph`, `375-taste-dj`, `375-taste-not-enough`, `375-taste-dj-not-enough`.
- **Screenshot script checks:** `scripts/screenshots-slice6-t2.mjs` fails on any missing behavior. It passed all assertions: timestamps hidden then toggled; click-to-seek; shared +500 ms offset across track change; keyboard seek/toggle/close; long-gap bar fill; plain no fake active line or timing; empty state; 80% artist row; skip and less-like removing picks in the UI and API; not-enough state with no graph shape or picks.
- **Secret and label audit:** no token, key or copyrighted lyric text was added in this turn. All screenshots were viewed at both sizes.


## 9. Slice 6 — turn 3 of 3 (close) and whole-sprint close

**Slice 6 status:** closed on Linux/headless at **7 of 7 items = 100%** of Slice 6 scope. Item 6 has a proven Linux preview (browser route `/mini-player` against the real local backend) and a written but **uncompiled/unverified** Tauri desktop shell; item 7 is proven with the labeled fixture playlist stub. Started after accepted turn 2 commit `5998886` on `main`; this close commit is on `main`.

**Whole-sprint status:** **7 of 7 slices closed on Linux/headless scope = 100%**. Slices 0–5 were closed earlier with their target-environment checks pending; Slice 6 is now closed on Linux scope too. The sprint is not 100% proven on target hardware: Windows desktop/tray proof, real speakers, real listening history, phone PWA install, real-database migration, a live local model run, live sources and a live YouTube playlist (if wanted) remain with Jatin. No new slice or item beyond Slice 6 items 6–7 was started.

### Item 6 — Desktop mini-player widget

- **What is proven on Linux/headless:** `/mini-player` is a separate small route outside `AppShell`. It has **no audio engine and no fake state**. It polls `GET /api/player/now-playing`, which returns the main window's live player report (TTL 15 s), and sends commands through `POST /api/player/command` onto the existing backend `commandBus`; the main window's existing command poll executes them through `executePlayerCommand` on the same Zustand player store and AudioEngine as the main UI. `executePlayerCommand` now also supports `toggle` and `set_liked` (the like path calls the same `POST /api/library/:id/like` API and notifies the library query).
- **Contents:** generated cover art, title, artist, like button (shared library row), previous, play/pause, next, scrub slider with current/duration time, volume slider, drag strip, hide button, and honest error/`Nothing playing` states. It uses existing tokens, `panel`, `icon-btn`, `Artwork`, `Slider`, `formatClock`; no new visual identity or polish pass. The main `PlayerBar` has an `Open mini player` button (Tauri `open_mini_player` command, browser popup fallback).
- **Linux screenshots:** `1440-mini-player-linux.png` and `375-mini-player-linux.png` are **Linux previews** and say so in the visible preview note: `Linux preview · browser route /mini-player · always-on-top, drag/snap, tray and global shortcuts blocked: needs Jatin on Windows`. They show the widget while the main page was playing fixture track First Light. Both were viewed at 1440x900 and 375x812; no token is visible.
- **Shared-state assertions in `scripts/screenshots-slice6-t3.mjs`:** mini pause changed both the main player button and backend report to paused; mini play restored both; mini scrub seek moved the live report to about 50%; mini volume changed shared volume; mini next/previous moved the shared queue and backend report; mini like set `liked=true` on the same library row; browser preview hide reported `blocked: needs Jatin on Windows`; main player bar shows `Open mini player`.
- **Desktop shell code (unverified here):** `src-tauri/src/main.rs` creates a hidden borderless mini window (`/mini-player`, always on top, skip taskbar, 408x178), saves/restores position in `%LOCALAPPDATA%/GalaxyMusic/mini-player.json`, snaps to monitor edges within 24 px, hides to tray on close, adds a tray menu (Show Galaxy, Show mini player, Play/Pause, Next, Previous, Hide mini player, Quit), registers Windows media keys and Ctrl+Alt+Space/Left/Right hotkeys in a thread and emits `galaxy://media-command` for the main AppShell listener (same player store actions and MediaSession state), and exposes `open_mini_player`, `hide_mini_player`, `mini_start_dragging`, `mini_snap`. `Cargo.toml` enables the `tray-icon` feature and `tauri.conf.json` enables `withGlobalTauri`. Drag handle and snap command exist in the page. **`blocked: needs Jatin on Windows`**: this VM has no Rust toolchain, WebKitGTK/GTK or Windows desktop, so the Rust code was not compiled or run, and a Windows screenshot over another app plus a tray state shot could not be captured.
- **Steps Jatin runs on Windows:** install Rust (rustup), Visual Studio Build Tools C++ workload and WebView2; run `npm ci`, `node scripts/prepare-runtime.mjs`, `npm run tauri:build`; launch Galaxy, play a track, click `Open mini player`; confirm the widget stays always-on-top over another app, drags and snaps to edges, remembers position after quit/relaunch, hides to tray and returns from the tray menu, and responds to OS media keys and Ctrl+Alt+Space / Ctrl+Alt+Left / Ctrl+Alt+Right; then repeat on a second monitor and non-100% DPI (currently **untested**) and capture the widget-over-another-app and tray-state screenshots. Report any Rust compile error before accepting desktop proof.
- **Multi-monitor and DPI:** labeled **untested**; snap/clamp math is unit-tested only for single virtual work areas (`src/lib/miniPlayer.test.ts`, 2 tests). No Windows or Tauri runtime proof was possible.

### Item 7 — YouTube playlist import (fixture stub only)

- **Input and expansion:** the Add music page now has a YouTube playlist panel. It accepts a pasted or dropped playlist URL (the drop zone reads the dropped link and expands it), validates playlist or `watch?...&list=` links and rejects a single video. Expansion shows title, channel, count, per-entry order, title, channel, duration, generated SVG fixture thumbnail and rights state before any download. The **fixture playlist stub** (`fixtures/youtube-playlist-stub.json`, 7 generated entries with generated tone audio references, labeled `Fixture playlist stub (not live YouTube data)`) is used for all proof; no real YouTube network call, no copyrighted audio, no real thumbnail and no lyric text is fetched or stored. The real yt-dlp metadata/download path is implemented in `server/tools.mjs`/`server/youtubePlaylist.mjs` but was not run; if a live playlist is wanted, Jatin must supply a link he has rights to use.
- **Selection and rights:** Select all, Select none, and Select range (from/to order) work. Blocked entries have disabled checkboxes and can never start a download. Unknown or missing rights are shown as `Unknown rights — wishlist only`, are marked `Never downloaded`, and on start are added to the wishlist through `addSearchWishlist` and never queued for download. Duplicate video IDs are detected before any download and disabled on re-expansion.
- **Progress:** starting a job shows percent bar, counts, current entry, per-entry status/message/error and Pause, Resume and Cancel controls. Pause holds the job (`paused` status, processed/imported counts do not move); Resume continues; Cancel stops the current step, marks remaining queued entries `cancelled` and creates no playlist for entries that did not import. Failures are honest and per entry (`failed`, `download_failed` fixture entry), with `Nothing was added for this entry.` and no track ID.
- **Dedupe and playlist:** dedupe is by video ID first (already in library or selected twice), then by audio fingerprint through the existing importer. On finish, imported entries form a Galaxy playlist in source order (verified `First Light`, `Low Gravity`; two tracks) with a link to open it. A fingerprint duplicate is not added twice. Job and entry text states `Lossy Source Ceiling`, `permanent`, and `no FLAC upgrade is claimed`; the quality route for imported tracks carries `lossy_source_ceiling` and the source ceiling message.
- **Tests:** `tests/youtube-playlist.test.mjs` has 3 passing backend tests covering the rights guard, dedupe by video ID then fingerprint, source-order playlist, permanent lossy source ceiling/no-FLAC-upgrade label, and pause/resume/cancel with honest per-entry failure. `scripts/screenshots-slice6-t3.mjs` re-proves the UI flows and asserts all labels and states.
- **Screenshots (all fixture-stub, generated fixture data):** `1440-youtube-playlist-preview-fixture.png` (expanded preview with count, order, duration, channel, thumbnails, rights and fixture label), `1440-youtube-playlist-rights-fixture.png` (unknown, blocked, missing rights and failing fixture entries), `1440-youtube-playlist-paused-fixture.png` (paused job with Resume/Cancel), `1440-youtube-playlist-completed-fixture.png` (2 imported, playlist link, source ceiling wording), `1440-youtube-playlist-cancelled-fixture.png` (paused then cancelled, 2 wishlist, 2 cancelled, no playlist), `375-youtube-playlist-preview-fixture.png` and `375-youtube-playlist-completed-fixture.png` at 375x812. All were viewed at both sizes; no token is visible, labels are visible, and the mobile layout has no horizontal overflow.

### Blocked items at Slice 6 close

- **Desktop mini-player shell (Windows only): `blocked: needs Jatin on Windows`.** Tauri always-on-top window, tray collapse/tray state shot, drag/snap on real desktop, remembered position between launches, global shortcuts and OS media keys could not be compiled or run here. Steps are in the item 6 section above and `docs/PROOF-MATRIX.md` row 6.7. Multi-monitor and DPI: **untested**.
- **Live YouTube playlist (optional, pending Jatin):** proof uses the fixture playlist stub only; real yt-dlp metadata/download was not run and no copyrighted audio was downloaded or stored. If Jatin wants a live check, he supplies a playlist URL he has rights to use; unknown rights still never download.
- **Prior blocked items still pending with Jatin:** Windows UI repeat (all slices, plus Windows screenshot/tray proof), PWA phone install, real listening history for taste/DJ, live rights metadata/lyrics, real local model run, live sources, real speakers/headphones, real-database migration on his copy of the DB, and the design direction pick (Cosmic Plum current vs Tidal Teal prototype).

### Decisions needed from Jatin

1. **Accept the Slice 6 and sprint close on Linux scope**, or name any item to reopen before he runs the Windows checklist.
2. **Windows desktop proof for item 6:** run the build/steps above, report any Rust compile error, and attach the Windows widget-over-another-app and tray state screenshots (plus multi-monitor/DPI result if he has a second monitor).
3. **Design direction:** pick Cosmic Plum (current default) or Tidal Teal (prototype B) after viewing the prototype screenshots; no final visual direction is chosen yet.
4. **Live YouTube playlist:** decide whether the fixture-stub proof is enough for item 7, or provide a playlist URL he has rights to for a live yt-dlp check. Until then no live YouTube request is made.
5. **Remaining target checks:** whether to run the older pending items now (real model, live sources/lyrics, real listening history, phone install, real-DB migration, speakers) or carry them as an explicit backlog.

### Counts and build receipt for turn 3 (close)

All numbers came from runs in this turn on the working tree before the close commit:

- **Build:** pass, `tsc -b && vite build`, command wall 12 s (rounded); Vite built in about 7 s on the final CSS rebuild; chunk-size warning only.
- **Unit tests:** 111/111 pass, 11 files, Vitest duration 1.73 s. This adds 2 new tests in `src/lib/miniPlayer.test.ts` (was 109/109 in 10 files).
- **Backend tests:** 123/123 pass, runner duration 54.25 s (54248 ms). This adds 3 new tests in `tests/youtube-playlist.test.mjs` (was 120/120).
- **E2E:** 38/38 checks pass, script reported 99.2 s. Existing suite rerun after this turn's changes with headless Chromium.
- **Screenshots:** 9 new PNGs, **150 total** in `docs/screenshots/`. New at 1440x900: `1440-mini-player-linux`, `1440-youtube-playlist-preview-fixture`, `1440-youtube-playlist-rights-fixture`, `1440-youtube-playlist-paused-fixture`, `1440-youtube-playlist-completed-fixture`, `1440-youtube-playlist-cancelled-fixture`. New at 375x812: `375-mini-player-linux`, `375-youtube-playlist-preview-fixture`, `375-youtube-playlist-completed-fixture`.
- **Screenshot script checks:** `scripts/screenshots-slice6-t3.mjs` passed all assertions (mini shared pause/play, seek, volume, next/previous, like via same library row, hide-to-tray blocked message, main open button; playlist 7 entries expanded with labels, blocked selection disabled, unknown wishlist wording, none/range/all selection, pause then resume to completed with 2 imported and source-order playlist, duplicate-video-ID re-expansion, pause then cancel with 2 wishlist/2 cancelled and no new tracks).
- **Secret and label audit:** no token, key or copyrighted audio/lyric content was added; new screenshots were viewed at 1440x900 and 375x812 and show no token. Fixture playlist stub, generated thumbnails/audio and Linux preview labels are visible.
- **Not compiled here:** `src-tauri/src/main.rs` and `Cargo.toml`/`tauri.conf.json` changes — no Rust toolchain or desktop environment in this VM. Desktop shell proof remains `blocked: needs Jatin on Windows`.
