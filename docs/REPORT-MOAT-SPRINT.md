# Galaxy Moat Sprint Report

Date: 2026-12-26. Branch: `main`. App version: 0.2.0. Slice 5 is closed on Linux/headless. Windows proof, a real local model run, live sources, real speakers and migration on Jatin's real database stay pending on Jatin's machine. Every number below comes from a run on the current code in this turn (code commit `5fda348`; this report is committed immediately after it). Fixture, mock and synthetic data are labeled as such.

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
