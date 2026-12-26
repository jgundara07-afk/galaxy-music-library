# Galaxy Moat Sprint Report

Date: 2026-12-26. Branch: `main`. App version: 0.2.0.

Target rule: Linux and headless proof is from Buffy's cloud VM. It does not count as Windows, real-speaker, live-service on Jatin's machine, or bit-perfect proof. Windows items stay pending target proof in `docs/PROOF-MATRIX.md` and `docs/WINDOWS-PROOF-CHECKLIST.md`.

## Slice 0 and Slice 1 (summary)

- Slice 0: proof matrix, Windows checklist, MCP token masked by default with 15 s auto-hide and rotate, version 0.2.0, README lossless fix. Commit `6c7c4e3`. Accepted.
- Slice 1: schema v6 migration with pre-migration backup, rollback script, kill-mid-migration test, doctor readiness rows for fpcalc, local model and AcoustID, empty states in Settings and track detail. Commit `9a73313`. Accepted.

## Slice 2: Metadata core deterministic

Status: complete on Linux and headless. Windows UI and the Windows live-source repeat stay pending Jatin. Commits: `c680f3b` (turn 1), `4e23e22` (turn 2), turn 3 commit in `git log` on `main`.

### What was built

- `server/rules.mjs`: pure deterministic rules with no network and no model. Unicode and punctuation normalize, producer tag stripping, featured split, alias resolution, album artist coalesce, compilation and disc guard, version detection from title and filename tokens, explicit and clean pair, duplicate detection (exact hash, fingerprint, fuzzy), date resolution, source hierarchy thresholds and completeness weights. Unit tests per rule.
- `server/provenance.mjs`: every autofilled field writes a provenance row with source type, name, URL, evidence tier, confidence, quote and retrieved date. Rejected alternatives are stored with `applied=0` and a reason. User edits outrank all and are never overwritten. Revert field restores the previous value with a user row. Undo journal rows are kept.
- `server/enrichment.mjs`: resumable batch over 1000 tracks, per-track timeout, cache, rate limit, offline gate. Deterministic rules first, then official structured sources: MusicBrainz, Cover Art Archive, LRCLIB. fpcalc and AcoustID stay optional and detected in doctor. Completeness score follows spec 3.6 weights with a missing field list.
- Track detail: Enrich button, completeness bar and missing list, Explain drawer (field, value, tier, confidence, source link, quote, retrieved date, rejected alternatives, Edit, Revert), credits and samples display and edit with user provenance, add, edit, delete and revert, honest empty states. Dates panel lists each date with Explain links.
- Review queue: candidate citations with source, tier, value, confidence, quote, URL and retrieved date; Accept, Reject, Edit; v6 extra fields in the diff; conflict reviews state that sources disagree and nothing is chosen.
- Settings: Enrich library button, status counts, job list, offline label, and a live pass label read from `docs/EVAL-MOAT-SPRINT-LIVE.json`.

### Eval50 (fixture official sources, labeled fixture, no live network, no model)

- Manifest: `fixtures/eval50-manifest.json`, 50 tracks in 13 categories. Expected values recorded before tuning. Unknown correct answers are marked. Runner: `npm run eval`. Report: `docs/EVAL-MOAT-SPRINT.md`, data: `docs/EVAL-MOAT-SPRINT.json`.
- Title 50/50 (100%). Artist 50/50 (100%). Title+artist 100% against target 98% (delta +2).
- Display year 49/50 (98%) against target 95% (delta +3).
- Version type 50/50 (100%) against target 90% (delta +10).
- Producer recall 4/4 (100%) against target 80% (delta +20).
- Fabricated fields 0 against target 0 (delta 0).
- Review rate 0.3% against target at most 25% (delta -24.7).
- Provenance coverage 160/160 autofilled fields have an applied provenance row (100%).
- Duplicates 2/2 expected pairs found, 0 false duplicates on the live-version control.
- Honest failure, not tuned: entry 5 (`unreleased_leak_dates`). Leaked date sources differ: 2022 on MusicBrainz and 2025 on Wikipedia, a gap over one year. The pipeline queues `enrichment-date-conflict` with both citations and keeps the embedded year 2024 until a human accepts. It is counted as a display-year miss. No month or day was invented.

### Live-source pass 1: fixture tracks (bounded, read-only public APIs)

- Report entry 1 in `docs/EVAL-MOAT-SPRINT-LIVE.json` and LIVE-PASS section in `docs/EVAL-MOAT-SPRINT.md`.
- Limits: 25 fixture tracks, read-only public APIs, at least 1100 ms between requests, no audio downloads, no credentials, no spend, no lyric text stored or printed, no model.
- Outcome: `completed_with_errors`, 54192 ms.
- MusicBrainz: 25 attempted, 10 HTTP 200, 15 HTTP 503. Exact error recorded: `MusicBrainz: HTTP 503 Service Temporarily Unavailable at musicbrainz.org/ws/2/recording/`.
- LRCLIB: 25 attempted, all 25 HTTP 404 (synthetic fixture names, no lyrics found). Exact error recorded: `LRCLIB: HTTP 404 Not Found at lrclib.net/api/get`.
- Cover Art Archive: 0 requests because no MusicBrainz result carried a cover URL.
- Applied fields 45 (version_type 25, release_status 2, title 8, credits 4, artist 6), all from deterministic rules. No live source match applied a field in this pass. Missing provenance rows: 0.

### Live-source pass 2: real public-domain and traditional titles (bounded)

- Script: `scripts/eval-live-real.mjs` (`npm run eval:live-real`). Report entry 2 in `docs/EVAL-MOAT-SPRINT-LIVE.json` and LIVE-REAL section in `docs/EVAL-MOAT-SPRINT.md`.
- Titles (5, public domain or traditional): Amazing Grace (Traditional), Greensleeves (Traditional), Scarborough Fair (Traditional), Swan Lake (Pyotr Ilyich Tchaikovsky), Clair de Lune (Claude Debussy).
- Limits: read-only MusicBrainz and Cover Art Archive only. LRCLIB was not called. No audio or cover image downloaded. No credentials, no spend. At least 2000 ms between MusicBrainz requests. HTTP 503 retried at most two times with backoff 3000 ms then 6000 ms.
- Outcome: `completed`, 22038 ms. Tracks matched 5/5 with score 100.
- MusicBrainz: 11 attempted, 10 HTTP 200, 1 HTTP 503. The 503 happened on a release lookup. It was retried after 3000 ms and then succeeded. Retries used: 1, exhausted: 0.
- Cover Art Archive: 5 attempted, 2 HTTP 200 (cover URL recorded for Greensleeves and Clair de Lune), 3 HTTP 404 (no cover for those releases). No image was downloaded.
- Credits: requested from MusicBrainz release artist relations for every matched release. 0 credit rows came back from these releases. No credit was invented.
- Live match wrote provenance rows: yes, on all 5 tracks. Fields written by live MusicBrainz provenance: `album` (5), `musicbrainz_recording_id` (5), `released_date` (5), `release_status` (4). Display year rule then wrote `year` (5) from the sourced release date. Deterministic rule wrote `version_type` (5). All applied fields carry provenance rows: 29/29, missing 0.
- Cover URL stored only, no cover field applied because no image was downloaded.
- Accuracy note: this pass proves the live match path writes provenance with source, URL, quote, confidence and retrieved date. It is a 5-track smoke pass with clear public-domain matches, not an accuracy benchmark. No live accuracy percentage is claimed.

### Proof counts at Slice 2 close

- Build: pass.
- Unit: 75/75 pass.
- Backend: 71/71 pass (45 V2 + 14 rules + 7 enrichment + 5 credits/samples).
- E2E: 33/33 pass.
- Eval50: numbers above, one honest failure (entry 5).
- Screenshots: 65 at 1440x900 and 375x812, including credits and samples, explain drawer, review citations, live pass label and live-matched track detail with provenance.

### What stays pending on Jatin's Windows machine

- Windows UI check for Slice 2 screens: credits and samples edit and revert, explain drawer, review queue citations, Settings enrichment and live pass label.
- Windows repeat of the fixture-track live pass with `docs/WINDOWS-PROOF-CHECKLIST.md` §7.5.
- Windows repeat of the real-title live pass with the steps below (add §7.6 note in the checklist).
- Windows install, migration with real user data, real speakers and live-service proof as listed in the proof matrix.

## Slice 3: Lossless quality truth (turn 1 of up to 3)

Status: turn 1 delivered on Linux and headless. Later-turn UI items (badges on rows, album summary, Lossless only filter, Verified only toggle, spectrogram evidence view, upgrade queue, replace flow with archive and undo, storage budget panel) are not built yet. Bit-perfect playback is not claimed.

### Quality schema and recording identity

- `track_quality` in schema v6 already holds every column listed in spec 6.1: `track_id`, `codec`, `container`, `bit_depth`, `sample_rate`, `bitrate`, `encoder`, `source_ceiling` (`lossless_source`, `lossy_source`, `unknown`), `acquisition_source`, `transformations_json`, `quality_label`, `spectral_cutoff_hz`, `spectral_shelf_db_per_khz`, `spectral_confidence`, `spectrogram_file`, `analyzed_at`, `quality_notes`.
- No new schema bump was needed. The existing v6 migration creates the table with the backup and rollback pattern, and `tests/migration.test.mjs` still proves backup, idempotent reopen, rollback and kill-mid-migration. New quality tests assert every column and that recording identity (`recording_id`, `musicbrainz_recording_id`) stays on `tracks`, separate from the replaceable file asset (`file_hash`, `file_path`, `format`). Analysis never changes file hash, file path or recording identity.
- "Migrate safely" therefore means the v6 migration that introduced `track_quality` is the migration path, and this slice does not alter it. Windows migration with real data remains a target-proof item in `docs/PROOF-MATRIX.md` row 1.1.

### Local analysis and label rules

- `server/audioAnalysis.mjs`: ffprobe reads codec, container, bit depth, sample rate, bitrate, encoder, duration and channels. ffmpeg decodes up to 180 s to mono 16-bit PCM at 48 kHz; Welch PSD uses a Hann window of 4096 with up to 320 frames. It measures effective cutoff (first bin above -45 dB from the 300 Hz to 3 kHz passband median, searched up to the source Nyquist minus 150 Hz), shelf steepness in dB per kHz across the cutoff, HF holes, high band floor, noise floor, RMS and peak. A spectrogram thumbnail is rendered with ffmpeg to `Spectrograms/spectrogram-track-<id>-<time>.png`.
- `server/quality.mjs`: pure label rules plus storage and the per-track analyze entry point. A quality label write also records an `audio_analysis` provenance row with quote, confidence and date when the label is not Unknown. Nothing auto-deletes, auto-replaces or converts a file.
- Missing ffprobe or ffmpeg keeps the track Unknown and writes the exact reason in `quality_notes`; the UI shows that reason. No codec fact or label is guessed.
- Labels are exactly: Verified Lossless, Lossless Container Unverified, Suspect Transcode, Lossy High, Lossy Source Ceiling, Unknown. Evidence wording is used; no verdict word.
- Verified Lossless needs a lossless codec, a consistent spectrum and a credible lossless origin (CD rip, purchased, Bandcamp, artist or official).
- Suspect Transcode needs lossless container plus steep cutoff evidence (shelf at least 30 dB/kHz, high band at most -45 dB below passband, cutoff ratio under 0.96 of source Nyquist). The text says evidence of a likely lossy ancestor and "not a verdict".
- Inconclusive is first class: gentle rolloff (dark, filtered, vinyl, vintage) stays Lossless Container Unverified; quiet signal (RMS below -38 dBFS) also stays inconclusive. Neither is called a transcode.
- Source ceiling is permanent. YouTube, SoundCloud, stream rip or known lossy download maps to `lossy_source`, and a lossless container from that origin stays Lossy Source Ceiling. Re-analysis with a later "credible" hint cannot upgrade it. A YouTube Opus file is Lossy Source Ceiling even at a high bitrate.
- Lossy High tiers: MP3 256 kbps and up, AAC 224 kbps and up, Opus 144 kbps and up, Vorbis/WMA/generic 192 kbps and up. Lower-bitrate lossy files and all lossy-origin files stay Lossy Source Ceiling. Thresholds live in `THRESHOLDS` in `server/quality.mjs`.
- Signal card in track detail (inside the existing metadata dialog): label pill, source ceiling text with "(permanent)" for lossy sources, evidence wording, codec/container/bit depth/sample rate/bitrate/encoder facts, spectral confidence, cutoff and shelf, transformations, analyzed time, acquisition source, spectrogram thumbnail, and an Analyze audio / Analyze again button. Before analysis the label is Unknown and the card says why. No token is shown.
- API: `POST /api/tracks/:id/quality/analyze`, `GET /api/tracks/:id/spectrogram` (PNG when a thumbnail exists), `GET /api/quality/labels`. Audio is local only; the analysis makes no network call.

### Synthetic calibration eval (spec 6.4)

- Runner: `npm run eval:quality` (`scripts/eval-quality.mjs`, fixture generator `scripts/quality-fixtures.mjs`). Report: `docs/EVAL-QUALITY.md`, data: `docs/EVAL-QUALITY.json`. ffmpeg and ffprobe were found on this build machine (ffmpeg 7.0.2-static). fpcalc is not found and is optional; it was not used.
- Source: synthetic stereo 12 s 44.1 kHz 16-bit PCM with pink noise plus 440 Hz and 1760 Hz tones, generated with ffmpeg. No copyrighted audio, no network. Elapsed 5732 ms (latest run; exact value in JSON).
- Per-class accuracy: **10/11 = 90.9%**.
  - Original FLAC with CD-rip origin: Verified Lossless, consistent, cutoff 21.9 kHz, shelf 0, RMS -22.2 dBFS. PASS.
  - MP3 128 to FLAC: Suspect Transcode, cutoff 16.76 kHz, shelf 95.3 dB/kHz. DETECTED.
  - MP3 192 to FLAC: Suspect Transcode, cutoff 18.82 kHz, shelf 96.7 dB/kHz. DETECTED.
  - MP3 256 to FLAC: Suspect Transcode, cutoff 19.52 kHz, shelf 96.9 dB/kHz. DETECTED.
  - MP3 320 to FLAC: Suspect Transcode, cutoff 20.20 kHz, shelf 96.9 dB/kHz. DETECTED on this synthetic set. MP3 320 is still a known hard case in general; the detector was not tuned to force it.
  - AAC 128 to FLAC: Suspect Transcode, cutoff 17.29 kHz, shelf 101.0 dB/kHz. DETECTED.
  - AAC 256 to FLAC: **MISS**. Label Lossless Container Unverified, spectral confidence consistent, cutoff 21.9 kHz, shelf 0. The FFmpeg native AAC encoder kept HF content above the threshold on this synthetic source. Reported as a miss, not hidden.
  - Opus 96 to FLAC: Suspect Transcode, cutoff 20.38 kHz, shelf 63.5 dB/kHz. DETECTED.
  - Opus 160 to FLAC: Suspect Transcode, cutoff 20.37 kHz, shelf 63.8 dB/kHz. DETECTED.
  - Dark-filtered FLAC control (low-pass 5.5 kHz): Lossless Container Unverified, spectral confidence inconclusive, cutoff 17.56 kHz, shelf 4.2 dB/kHz. Accepted inconclusive, not suspect.
  - Quiet FLAC control (-26 dB): Lossless Container Unverified, spectral confidence inconclusive (quiet signal), RMS -48.2 dBFS. Accepted inconclusive, not suspect.
- Transcode detection: **7/8 = 87.5%**; excluding the MP3 320 hard case **6/7 = 85.7%**. (The one miss is AAC 256, so the non-hard-case rate is lower than the all-case rate here.)
- False suspect rate: **0/3 = 0%** (original plus two controls).
- Inconclusive rate (spectral confidence inconclusive or Lossless Container Unverified): **3/11 = 27.3%** (AAC 256 miss, dark control, quiet control).
- Controls not labelled Suspect Transcode: **2/2**. Verified Lossless accuracy on the clean lossless class: **100%**. Provenance rows written for quality labels: **11/11**.
- Exact numbers and cutoff values: `docs/EVAL-QUALITY.md` and `docs/EVAL-QUALITY.json`.

### Proof counts for Slice 3 turn 1

- Build: pass (`tsc -b` and vite build).
- Unit: 75/75 pass.
- Backend: 81/81 pass (includes 10 new quality tests: label rules, evidence wording, source ceiling, missing tools, schema and recording identity, real local analysis, API analyze and spectrogram).
- E2E: 34/34 pass, 134.2 s (new slice 3 turn 1 check).
- Quality calibration: numbers above, one honest miss (AAC 256 to FLAC).
- Screenshots: 69 at 1440x900 and 375x812, including `quality-verified` and `quality-suspect` signal cards from real local analysis of synthetic calibration tracks seeded into the screenshot library. Viewed at both sizes: no token visible, no horizontal overflow.

### What stays pending on Jatin's Windows machine (Slice 3 turn 1)

- Windows repeat of `npm run eval:quality` with bundled or installed ffmpeg/ffprobe, and the Windows UI check for the signal card, using `docs/WINDOWS-PROOF-CHECKLIST.md` §7.7.
- Windows check that missing ffmpeg or ffprobe keeps the label Unknown with the exact reason.
- Later-turn items list above; Windows install, migration with real data and real speakers remain pending from earlier slices.


## Slice 3: Lossless quality truth (turn 2 of 3)

Turn 2 adds the quality surfaces and one measured detector experiment. Upgrade queue, replace flow with archive and undo, track 47 acceptance test and storage budget panel stay for turn 3. No file is converted, deleted or replaced.

### Quality surfaces (spec section 8)

- Row quality badge: every track row now shows its stored quality label as text, using the existing badge tokens (frame, raised fill, mono type, border). It is never colour alone. The label is the exact section 6.2 text: Verified Lossless, Lossless Container Unverified, Suspect Transcode, Lossy High, Lossy Source Ceiling, Unknown. An unanalysed track shows Unknown. After analysis the row updates without a page reload. Library and search APIs now include `qualityLabel` on each track (left join on `track_quality` in `server/db.mjs`).
- Album quality summary: shown on every album card in the Albums grid and in the album detail header. When all files share a label it states that label (an album of unanalysed files says Unknown (analysis pending)). When files differ it states the weakest label plainly, for example "Labels differ. Weakest: Lossy Source Ceiling" or "Labels differ. Weakest: Suspect Transcode". The summary never hides a weak file or shows only a colour mark.
- Weakest-label order (lowest to highest): Unknown (pending analysis), Suspect Transcode, Lossy Source Ceiling, Lossy High, Lossless Container Unverified, Verified Lossless. Unknown counts as weakest because leaving a file unanalysed is an omission, not a pass.
- Lossless only filter and Verified only toggle: both sit in the track list filter bar with text labels and counts. They combine with the existing All tracks / Needs review / From this PC / From links chips, the search box and the sort selector.
  - Lossless only shows tracks whose container is lossless and whose source is not a known lossy ceiling: Verified Lossless, Lossless Container Unverified and Suspect Transcode. Unknown stays out until analysis runs, and lossy labels stay out. Suspect Transcode stays visible with its label because hiding it would omit evidence.
  - Verified only shows only Verified Lossless tracks.
  - Both toggles can be active at the same time; the result is the intersection (Verified Lossless tracks). URL parameters are `lossless=1` and `verified=1`, and Clear filters resets them along with search and the source chip.
- Spectrogram evidence view: opened from the track row menu item Quality evidence or from the Quality evidence button in the Signal and quality card. It shows the stored spectrogram thumbnail, cutoff (kHz), shelf (dB per kHz), confidence (Consistent spectrum, Evidence of a likely lossy ancestor, or Inconclusive), analyzed date and time in UTC, the evidence sentence, codec facts and the permanent source ceiling. The evidence wording has no verdict word. When a track is not analysed it shows the Unknown label and says analysis is pending, with no invented values and no spectrogram. Loading and fetch-error states are separate and honest ("Loading stored quality evidence..." and an error with Try again). If ffmpeg is missing and no thumbnail was made, the view says so.
- Empty state in the track list explains that no tracks match the quality filters and that Unknown tracks stay out of Lossless only until analysis runs. Clear filters is offered.

### Detector quality experiment (AAC 256)

- Tried one better measurement only: a longer Welch window (8192 samples instead of 4096), a shorter hop (1024 instead of 2048) and more frames (up to 640 instead of 320). Rule thresholds and fixtures were not changed.
- Both numbers are published in `docs/EVAL-QUALITY.md` and `docs/EVAL-QUALITY.json` (`experiment` block):
  - Baseline (current rule): per-class 10/11 = 90.9%; transcode 7/8 = 87.5%; non-hard-case 6/7 = 85.7%; false suspect 0/3 = 0%; inconclusive 3/11 = 27.3%; controls not suspect 2/2; MP3 320 detected.
  - Higher-resolution experiment: per-class 10/11 = 90.9%; transcode 7/8 = 87.5%; non-hard-case 6/7 = 85.7%; false suspect 0/3 = 0%; inconclusive 3/11 = 27.3%; controls not suspect 2/2; MP3 320 detected.
  - AAC 256 baseline: Lossless Container Unverified, consistent, cutoff 21.90 kHz, shelf 0.0 dB/kHz, high band -13.3 dB, outcome miss.
  - AAC 256 experiment: Lossless Container Unverified, consistent, cutoff 21.90 kHz, shelf 0.0 dB/kHz, high band -13.2 dB, outcome miss.
- Decision: keep the current rule and leave AAC 256 as a measured miss. The alternate window changed AAC 256 by 0 kHz cutoff and kept shelf 0 dB/kHz. The FFmpeg native AAC encoder at 256 kbps kept a spectrum as full-band as the lossless original on this synthetic source. Lowering cutoff or shelf thresholds to catch it would risk false suspects on noisy lossless content, including the controls. No fixture was adjusted.

### Proof counts for Slice 3 turn 2

- Build: pass (`tsc -b` and vite build).
- Unit: 89/89 pass (14 new tests in `src/lib/quality.test.ts` for badge text rules, Lossless only and Verified only filters, filter + search + sort combination, album weakest-label summary and pending handling).
- Backend: 81/81 pass. The existing quality API test now also asserts that library and search rows carry `qualityLabel` for badges and filters.
- E2E: 35/35 checks pass in 97.0 s. The new slice 3 turn 2 check covers row badge Unknown before analysis and the stored label after, library API labels, seeded mixed-label album summary on the card and album header, Lossless only with title sort and search, both filters active, honest empty state, spectrogram evidence view values and wording, pending evidence view with no fake spectrogram, and cleanup of seeded test tracks.
- Quality calibration: baseline and experiment numbers above; AAC 256 remains the one measured miss.
- Screenshots: 77 at 1440x900 and 375x812, including fresh `quality-row-badges`, `quality-album-summary`, `quality-filters` and `quality-evidence` at both sizes. Viewed at both sizes: text labels visible without colour, weakest album label stated plainly, both filters pressed, spectrogram thumbnail and cutoff/shelf/confidence/analyzed date present, evidence sentence says "not a verdict", no token visible, no horizontal overflow, no console errors.

### What stays pending on Jatin's Windows machine (Slice 3 turn 2)

- Windows checks in `docs/WINDOWS-PROOF-CHECKLIST.md` §7.7 and §7.8: repeat calibration, check badges, album summary, both filters, evidence view and pending state at 1440x900 and 375x812.
- Turn 3 items stay pending: upgrade queue with export wishlist, replace flow with staged checksum, transaction pointer swap, preserved plays/likes/playlists/notes/edits, archive folder, undo and audit, track 47 acceptance test, storage budget panel.
- Never claim bit-perfect playback. Never convert a file without the user's action.

## Slice 3 close: Lossless quality truth (turn 3 of 3)

Status: **Slice 3 complete on Linux and headless. Windows UI, calibration and real-data repeats stay pending Jatin.** Bit-perfect playback is not claimed. Galaxy never downloads, converts or replaces a file without the user's action. Turn 3 commit is in `git log` on `main`.

### Upgrade queue and wishlist (spec 6.5)

- `server/upgrade.mjs` computes the upgrade queue from real data: plays (counted plays capped at 60 points), liked state, playlist membership, suspect or lossy ceiling evidence, missing Verified Lossless, and unverified/unknown state. Each candidate carries its rank, score and plain-text reasons (for example Played 47 times, Liked, In 1 playlist, Lossy source ceiling (permanent): lossless cannot be restored from a lossy source, Not verified lossless). Verified Lossless tracks are not candidates.
- New page `/upgrade` (nav item Upgrade) lists every candidate with rank, label badge, plays, liked state, playlist count, format, ISRC and MusicBrainz ID when known, reasons, and a Replace with better file button. It also explains the flow, links to Add music, and shows the archive folder path.
- Wishlist export: `GET /api/upgrade/wishlist.csv` downloads a CSV with title, artist, ISRC, MusicBrainz recording ID, quality label, plays, liked, purchase sources and reasons. Purchase sources are Bandcamp, Qobuz, CD and artist purchase. No download expansion and no search-and-add were added in this slice.

### Replace flow with archive, undo and audit

- Schema v7 migration adds `asset_replacements` and `quality_audit` tables plus the `storageBudgetGb` setting. Migration tests and schema assertions updated from v6 to v7. The existing pre-migration backup, idempotent reopen and rollback path still cover it.
- Match check (`POST /api/tracks/:id/quality/replace/check`): the supplied file must already be imported through Add music. Matching checks duration tolerance (max 1500 ms or 2%), stored chromaprint conflict when present, local PCM spectral/envelope fingerprint similarity (minimum 0.80), then base title and artist metadata. A version or remaster mismatch (for example Remastered 2011 or Live) blocks the upgrade, writes a `replace_blocked` audit row, and links the two tracks in `track_versions` through `store.linkTrackVersion` (`remaster_of` or `version_of`) instead of overwriting anything. Duration, fingerprint, metadata and target-already-verified mismatches also block with an honest reason. A source track that already has plays, likes, playlist entries or notes is refused so no listening history is lost.
- Replace (`POST /api/tracks/:id/quality/replace`): requires explicit user confirmation after a passing check. Steps: staged copy with checksum, archive copy of the old asset with checksum, new active file copy with checksum, one transaction pointer swap on the track's file asset (`file_path`, `file_hash`, `source_hash`, `format`, `size_bytes`), re-analysis of the new file, then removal of the old active copy only after the archive copy is verified. The track row and recording identity do not change, so plays, likes, playlists, notes, provenance, metadata and user edits stay. The freshly imported duplicate source row is consumed only after success; its file is archived too.
- Old assets go to `<dataDir>/Archive/replacements/<trackId>-<timestamp>-<random>/old-<name>`. Never a silent delete. Undo (`POST /api/tracks/:id/quality/replace/undo`) verifies the archived checksum, archives the current replaced file, stages and checks the restore copy, swaps the pointer back and restores the previous quality row from `old_quality_json`, state becomes `undone`; the archived file remains as a record. Audit rows in `quality_audit` record who (`local_user`), what (`replace`, `replace_completed`, `replace_failed`, `replace_blocked`, `undo`, `undo_failed`) and when (UTC timestamp), and history is available at `GET /api/tracks/:id/quality/replacements`.
- Failure handling: any failure before or during the swap leaves the original file in place and the track working. The backend test injects failures at `stage_copy`, `stage_checksum`, `archive_copy`, `new_copy`, `swap`, `swap_after_insert`, `analyze` and `after_swap`; each time the pointer, format, file checksum, quality label, plays and source row stay intact, a `replace_failed` audit row is written, and a clean replace plus undo still works afterwards.

### Acceptance test: track 47

`tests/upgrade.test.mjs` creates a library where the target is literally track 47, with 47 counted plays, liked state, a playlist entry, notes, a user genre edit and a user provenance row, as a lossy MP3 (Lossy Source Ceiling). A verified lossless FLAC of the same recording is supplied through the existing import API. After check and replace: track id and recording identity stay, plays stay 47, liked stays, playlist membership stays, notes, genre and provenance rows stay, label becomes Verified Lossless, the old MP3 is in the archive with a matching SHA-256 and the old active path is gone, and the audit rows record replace by `local_user` with timestamps. Undo restores the old file path, checksum and `lossy_source_ceiling` label while plays, liked, playlist and notes stay, the archived old file remains as a record, and an undo audit row is written.

### Storage budget panel

Settings → Storage budget (`GET /api/storage/budget`, `PATCH /api/settings` `storageBudgetGb`): shows library size by every quality label (tracks and GB), archive folder file count and size, fixed projections (FLAC 1000 tracks at about 4 minutes: 20 to 28 GB; MP3 320 1000 tracks: 9.6 GB), the projected FLAC size for the current upgrade queue (current size, projected range and increase), and a user-set warning budget saved in settings. When the exact library bytes pass the budget, a warning says it is a warning only and nothing is blocked; imports, playback and upgrades are never blocked. Budget value is accepted from 0 to 100000 GB with 0.001 GB precision; 0 turns the warning off.

### Calibration numbers and measured limit (unchanged)

- Per-class accuracy: 10/11 = 90.9%. Transcode detection: 7/8 = 87.5%. Non-hard-case: 6/7 = 85.7%. False suspect: 0/3 = 0%. Inconclusive: 3/11 = 27.3%. Controls not suspect: 2/2. MP3 320 detected on this synthetic source.
- AAC 256 to FLAC stays a **measured miss** (Lossless Container Unverified, consistent, cutoff 21.90 kHz, shelf 0.0 dB/kHz). The higher-resolution experiment matched the baseline numbers with no improvement. Logged as a measured limit and not pursued further; no fixture or threshold was changed.

### Proof counts for Slice 3 turn 3 and close

- Build: pass (`tsc -b` and vite build).
- Unit: 96/96 pass (7 new tests in `tests/upgrade-helpers.test.ts` for match rules, mismatch blocks, version/remaster routing, fingerprint similarity, GB formatting, warning budget input validation and acquisition/audit labels).
- Backend: 87/87 pass (6 new tests in `tests/upgrade.test.mjs`: queue ranking and wishlist export, storage budget projections and warn-only behavior, track 47 acceptance with replace and undo, mismatch blocks including version graph and source-in-use refusal, and mid-way failure rollback at every stage). Schema migration expectations updated to v7.
- E2E: 36/36 checks pass in 100.8 s. The new slice 3 turn 3 check covers the upgrade queue rank and reasons, wishlist CSV download with ISRC/MusicBrainz ID/title/artist and purchase destinations, replace dialog match check, replace and archive with checksum, label becomes Verified Lossless, 47 plays/liked/playlist/notes/genre stay, source duplicate consumed, archive file present, undo restores file and label with audit rows, storage budget panel by label, projections 20 to 28 GB and 9.6 GB, current queue projection, warning budget exceeded warning with Nothing is blocked (library unchanged), turning the warning back off, and cleanup so later library counts are preserved.
- Screenshots: 83 total at 1440x900 and 375x812, including fresh `upgrade-queue`, `upgrade-replace-dialog` and `storage-budget` at both sizes. Viewed at both sizes: queue shows rank, reasons, plays/liked/playlist and lossy ceiling; replace dialog shows archive path, checksum note, audit who/what/when, undo action and the four flow steps; storage budget panel at 1440 shows library size by label, fixed projections, queue projection, warning budget and the warn-only exceeded message, and at 375 shows summary without overflow. No token visible, no horizontal overflow, no console errors.
- Calibration numbers and AAC 256 measured miss are above; untouched in turn 3.

### What stays pending on Jatin's Windows machine (Slice 3 close)

- Windows checks in `docs/WINDOWS-PROOF-CHECKLIST.md` §7.9 for upgrade queue, wishlist CSV export, replace check and block (remaster version graph), replace with archive, undo, stats/notes preservation and storage budget panel at 1440x900 and 375x812.
- Earlier Slice 3 Windows checks stay pending: §7.7 repeat calibration, labels, signal card, missing-tool Unknown; §7.8 badges, album summary, both filters, evidence view.
- Windows install, migration with real user data, real speakers and live-service repeats remain pending from earlier slices as listed in `docs/PROOF-MATRIX.md`.
- Slice 4 and Slice 6 were not touched. AAC 256 stays a measured limit. Bit-perfect playback is not claimed.

**Slice 3 is complete on Linux and headless. Pending Windows target proof stays listed above.**

## Slice 4 turn 1: open-model research protocol and lanes

### What shipped

- `server/researchCore.mjs` holds pure query plan, cloud privacy allowlist, untrusted-data delimiters, source rank caps, robots parsing, date precision checks, cost estimate and actual-cost helpers, and the validator.
- `server/research.mjs` holds the three lanes (local Ollama or llama.cpp loopback, optional OpenRouter cloud off by default, no model), source fetch with allowlist, robots.txt, per-host rate limit and `research_sources` cache, job log rows in `enrichment_jobs`, review queue candidates and labeled fixture transcript.
- Validator rejections each have a test: no citation, quote not in excerpt, date without source, credit without source, sample without source, confidence above source-rank cap, field outside schema, month or day invented from a year-only source, model outranking official, plus tool-call rejection and unknown shape.
- Prompt injection fixtures put instructions inside a fetched page and inside a track title. The validator rejects both, nothing queues and the track stays unchanged.
- Cloud privacy test captures the outbound request and fails if file path, play history, note text or the raw token appears. Raw cloud key is never returned by settings, status or jobs.
- Local model tests use loopback mock servers: Ollama retry once with strict JSON schema and low temperature; llama.cpp OpenAI-compatible endpoint with `response_format` json_schema and low temperature; timeout after two attempts; unavailable lane makes no request and fakes no response. Cloud tests cover missing key, per-track cap with zero requests, batch cap stopping with a partial report, estimate before run and actual cost in the job log.
- Doctor reports endpoint and model found or missing with the exact Ollama/llama.cpp install hint and degraded label. Local lane works with ffmpeg present and fpcalc absent.
- Settings has a Research panel for lane, local endpoint/model, cloud model/key, per-track and batch cost caps, privacy labels and degraded status. Review queue shows a Research candidate badge and checked citations; acceptance and explain provenance stay for later turns.
- Schema v8 migration adds `research_sources` (URL, title, retrieved date, excerpt, hash, rank, fixture flag).

### Proof counts for Slice 4 turn 1

- Build: pass (`tsc -b` and vite build).
- Unit: 104/104 pass (8 new tests in `tests/research-helpers.test.ts`).
- Backend: 111/111 pass (24 new tests in `tests/research.test.mjs`). Existing schema expectation updated to v8.
- E2E: 37/37 checks pass in 120.3 s. The new check covers settings lane none degraded label, exact install hint, fixture candidate queued with visible citation, track unchanged, job fields and cleanup.
- Screenshots: 89 total, including fresh `research-settings`, `research-degraded` and `research-candidate` at 1440x900 and 375x812. Viewed at both sizes: lane controls, degraded label with hint, candidate badge and citation card; no token visible, no horizontal overflow, no console errors.
- No live model run and no live web research happened in this turn. Local and cloud tests used mock endpoints; fixture output is labeled Fixture transcript (not live).

### Pending after turn 1

- Demo research case with review accept and explain drawer provenance, Research button flow in track detail, and MCP tools (`enrich_track`, `research_track`, `explain_metadata`, `quality_report`, `upgrade_candidates`) stay for later turns. Slice 6 was not touched.
- Windows repeats and a real local model run by Jatin stay pending on his machine.

## Slice 4 turn 2: demo case, review accept/reject/revert, explain provenance, Research button

Turn 2 builds on the turn 1 lanes and validator. Cost caps, privacy allowlist and injection defense are unchanged. No MCP tool was started and Slice 6 was not touched.

### What was built

- Demo research case with the fixture lane: one realistic demo track, `Paper Satellites (Vault Demo)` by The Lantern Set. The fixture transcript is labeled `Fixture transcript (not live)` and proposes 3 missing fields (`year`, `leaked_date`, `release_status`), each with a checked citation. The job is logged in `enrichment_jobs` with lane, model, attempts, status and cost; the track row stays untouched until review accept.
- Review accept, reject and revert for research candidates. The review card shows proposed value beside the current value and the source for each field. Accept writes the value with provenance source type `open_model_research`, evidence tier `model_inference` (never official), validator confidence (not boosted to 100), citation source title, URL, quote, retrieved date, model name and fixture flag. The note says `research candidate accepted by user`. Reject clears the candidate and leaves the track as it was. Revert restores the old value and keeps an audit line in provenance and the undo journal.
- Explain drawer research provenance: field, value, source title, source URL, retrieved date, model name, fixture label when the run was a fixture, validator confidence wording (`Confidence: 60 / 100`), `model_inference` tier and an explicit notice that this is model inference accepted by the user, not an official source. After revert, an `Audit line: reverted value` block shows the old value, source, tier, confidence, model, fixture label and reverted-by-user note.
- Research button in track detail with the lane privacy label always visible. While running it shows `Researching…` with the button disabled and a running message. The job log shows status, lane, model and cost in cents (cloud jobs marked cloud). On success with candidates it closes the editor and lands on the review queue. With the no-model lane the button is blocked with the clear reason, degraded label and exact Ollama/llama.cpp install hint (`ollama pull qwen2.5:7b-instruct`), and no result is invented. Empty states are plain facts: no research yet, research unavailable, and research returned nothing.
- Schema v9 migration adds `model` and `fixture` columns to `metadata_provenance` so explain and audit show model and fixture honestly.

### Proof counts for Slice 4 turn 2

- Build: pass (`tsc -b` and vite build).
- Unit: 104/104 pass (unchanged from turn 1).
- Backend: 114/114 pass (3 new tests in `tests/research.test.mjs` for accept, reject and revert; schema expectations updated to v9). Research tests now 27.
- E2E: 38/38 checks pass in 104.4 s. The new check covers no-model blocked button with install hint, no-research-yet state, fixture candidate with 3 checked citations and per-field source, accept with research provenance, explain drawer model/fixture/not-official fields, revert with audit line and undo row, Research button running state with mock loopback model and landing on review, reject clearing the candidate, returned-nothing empty state, and cloud job log cost in cents with a mock cloud endpoint. No live model or live web request happened.
- Screenshots: 103 total at 1440x900 and 375x812, including fresh `research-accepted-explain`, `research-reverted-audit`, `research-track-empty`, `research-unavailable`, `research-nothing`, `research-running` and `research-cloud-job-log` at both sizes. Viewed at both sizes: no token visible, no horizontal overflow, no console errors. Research value is labeled model inference / not official; fixture runs carry the fixture label; cloud job log shows cost in cents.
- Mock endpoints only: loopback model and cloud endpoints in E2E and screenshot scripts were mock HTTP responses. No live model run and no live web research claim is made. Fixture output stays labeled Fixture transcript (not live).

### Pending after turn 2

- MCP tools (`enrich_track`, `research_track`, `explain_metadata`, `quality_report`, `upgrade_candidates`) stay for turn 3. Slice 6 was not touched.
- Real local model run on Jatin's PC with Ollama or llama.cpp and a Qwen-class 7 to 14B model stays pending.
- Windows repeat of the research lanes, review accept/revert UI, explain drawer and Research button states stays pending.
- Cost caps, privacy allowlist and injection defense stay unchanged and still need the Windows repeat listed in the proof matrix.


## Slice 4 turn 3: MCP tool surface and Slice 4 close

All five Slice 4 MCP tools are exposed on the existing local MCP server (stdio and HTTP loopback) with the existing bearer token auth. The token stays masked by default in Settings → AI and MCP, and rotating it revokes the old token. Write tools stay off by default; `enrich_track` and `research_track` require Allow write tools. Each new tool has a strict input schema (`additionalProperties: false`) and returns a JSON object that names every returned field.

- `enrich_track` runs deterministic official enrichment (`offline: true`) for one track id and returns applied fields with provenance plus the current track, completeness and `user_locked_fields`. It never overwrites user-edited fields. `dry_run: true` returns a preview with no writes (`applied: []`, `provenance: []`).
- `research_track` runs the configured research lane for one track id and queues candidates only. It returns lane, model, availability, fixture flag, job id, candidate count, cost in cents, queued review id(s), candidates, label/error and an explicit `written_track_fields: []`. It never writes the track row or provenance. `dry_run: true` checks status only and starts no job.
- `explain_metadata` returns provenance for one field or the whole track: value, tier, source type, source title and URL, quote, retrieved date, confidence, model name, fixture flag, and explicit `research_value`, `official`, `not_official` and note fields so research values are marked as not official.
- `quality_report` returns for `scope: "library"` or `scope: "album"` (with `album_id`) the quality label per track, evidence summary, confidence class and text, inconclusive list, counts, weakest label/text, mixed/pending flags and summary text, using the same label, confidence and summary wording as the UI (`server/quality.mjs` constants and matching summary rules).
- `upgrade_candidates` returns the upgrade queue with reason per track (structured `reasons` and `reason_text`), read-only, with an optional `limit`.

Rejections return plain readable errors with no stack trace and no secret: unknown track id, missing scope, malformed input (wrong type, unknown argument, non-object arguments) and a revoked token (HTTP 401 after rotate; the new token still works).

### What Slice 4 proves

- Open-model research is separated from official sources: candidates queue for review, only a human accept writes a track value, and accepted research provenance is labeled `open_model_research` / `model_inference` with a confidence below 100, citation URL/title/quote/retrieved date, model name, fixture flag and a not-official notice.
- The MCP surface lets an outside agent use Galaxy safely: strict schemas, explicit named JSON fields, token auth with masked default and rotate-revokes-old, write permission gate, dry-run support, read-only `explain_metadata` / `quality_report` / `upgrade_candidates`, and tests that assert `tracks` and `metadata_provenance` rows stay unchanged for every tool except the allowed `enrich_track` deterministic write. User-edited fields stay locked through `enrich_track`.
- Cost caps, privacy allowlist and injection defense from turn 1 are unchanged. Slice 5 and Slice 6 were not started.

### Honest note on fixtures and the model run

- All Linux tests and screenshots use fixture sources, a labeled fixture transcript, and mock HTTP loopback/cloud endpoints (`researchOptions.fetchImpl`) in place of a live model or live web. No live model run and no live web research are claimed here.
- Fixture output stays labeled fixture (not live), and mock/fixture results are not shown as official. `research_track` E2E/backend tests use mock HTTP responses only.
- A real local model run with Ollama or llama.cpp and a Qwen-class 7 to 14B model still needs Jatin's machine. That run is the remaining check before claiming live local-model behavior.

### Proof counts for Slice 4 turn 3 and close

- Build: pass (`tsc -b` and vite build).
- Unit: 104/104 pass (unchanged from turn 2).
- Backend: 115/115 pass (1 new test in `tests/mcp-research-tools.test.mjs`; existing `tests/vault-mcp.test.mjs` list expectation updated to 16 tools).
- E2E: 38/38 checks pass in 115.9 s. The MCP check now asserts 16 tools, strict schemas for the five new tools, and working read-only `explain_metadata`, `quality_report` and `upgrade_candidates` calls plus a plain missing-scope rejection.
- Screenshots: 105 total at 1440x900 and 375x812, including fresh `1440/375-mcp-audit` showing `explain_metadata`, `quality_report` and `upgrade_candidates` in Recent MCP activity alongside the masked token settings. Viewed at both sizes: no token visible, no stack trace, no horizontal overflow, no console errors.
- Test files: `tests/mcp-research-tools.test.mjs` covers strict schemas, dry-run safety, research provenance marked not official, quality wording, read-only upgrade queue, user-edit lock and the four rejection classes. Research tests from turns 1 and 2 stay green (27 research tests; 104 unit tests including 8 research helper tests).

### What still needs Jatin's machine (Slice 4 close)

- Real local model run on Jatin's PC with Ollama or llama.cpp and a Qwen-class 7 to 14B model (for example `qwen2.5:7b-instruct`), through the Research button and through MCP `research_track`, with a real citation page fetch and no fixture label on the live run.
- Windows repeat of the research lanes (local, cloud off by default with caps, no-model unavailable), the review accept/reject/revert UI, explain drawer provenance and the Research button running/empty/degraded states.
- Windows repeat of the MCP tools over stdio and HTTP loopback with the Windows token flow: `enrich_track`, `research_track`, `explain_metadata`, `quality_report`, `upgrade_candidates`, plus the rejections (unknown track id, missing scope, revoked token, malformed input).
- Windows checklist entries in `docs/WINDOWS-PROOF-CHECKLIST.md` for Slice 4 remain pending on that machine; cost caps, privacy allowlist and injection defense stay unchanged and need the same Windows repeat.

Slice 4 is complete on Linux at 100% of the Linux-turn scope, with real local-model behavior and Windows proof pending on Jatin's machine.

## Slice 5 turn 1: demo acceptance on one built app

Status: **Slice 5 turn 1 complete on Linux** (1 of up to 3 turns, about 33% of the slice turn plan). All numbers below come from real runs on the current code in this repo. No eval entry was tuned and no threshold was changed. Slice 6 was not started.

### Final eval50 metadata report (current code, schema v9)

Run: `npm run eval` -> `docs/EVAL-MOAT-SPRINT.json`, `docs/EVAL-MOAT-SPRINT.md`. Generated 2026-12-26T14:54:05.599Z. Manifest SHA-256 `7ceac0e77f295a21094d3698fdb660af41171cdf1943c6f247c17a01b6425c64` (unchanged). Elapsed 767 ms. Source data: fixture official-source data stored in `fixtures/eval50-manifest.json` (labeled fixture, not live network). Model lane: none. Cost: 0 cents.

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
| duplicate detection | 2/2 expected pairs, 0 false duplicates | 2/2 | PASS |

Failure 5: category `unreleased_leak_dates`, field `displayYear`, expected 2022, actual 2024, note "leaked date sources differ by more than one year; must queue both citations and keep embedded year". This is the known review-queue case, counted as a miss in the table above.

Compare with the earlier turn: no accuracy number dropped. All seven target checks have the same actual values as the earlier report. Only run time changed (334 ms earlier, 767 ms now) and schema is now v9. The per-category table also matches the earlier run (unreleased_leak_dates display year 4/5; all other categories clean).

### Final quality calibration (current code)

Run: `npm run eval:quality` -> `docs/EVAL-QUALITY.json`, `docs/EVAL-QUALITY.md`. Date 2026-12-26, schema v9, elapsed 6684 ms. Tools: ffmpeg 7.0.2-static and ffprobe 7.0.2-static; fpcalc not found (optional, not used). Source: synthetic stereo 12 s 44.1 kHz 16-bit PCM set generated with ffmpeg; no copyrighted audio, no network. Pipeline: real `analyzeTrackQuality` path (ffprobe facts, ffmpeg PCM decode, Welch PSD, label rule).

| Class | Expected | Actual label | Confidence | Cutoff kHz | Shelf dB/kHz | HF floor dB | RMS dBFS | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flac_original | verified_lossless | verified_lossless | consistent | 21.90 | 0.0 | -13.2 | -22.2 | PASS |
| mp3_128_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 16.76 | 94.9 | -73.5 | -22.7 | DETECTED |
| mp3_192_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 18.83 | 96.5 | -73.7 | -22.5 | DETECTED |
| mp3_256_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 19.52 | 96.8 | -74.0 | -22.3 | DETECTED |
| mp3_320_to_flac (hard case) | suspect_transcode | suspect_transcode | likely_transcode | 20.21 | 96.3 | -74.0 | -22.3 | DETECTED |
| aac_128_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 17.29 | 101.6 | -73.9 | -22.3 | DETECTED |
| aac_256_to_flac | suspect_transcode | lossless_container_unverified | consistent | 21.90 | 0.0 | -13.3 | -22.3 | MISS |
| opus_96_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 20.38 | 63.2 | -73.3 | -22.3 | DETECTED |
| opus_160_to_flac | suspect_transcode | suspect_transcode | likely_transcode | 20.37 | 63.8 | -73.1 | -22.3 | DETECTED |
| flac_dark_filtered_control | not_suspect_inconclusive | lossless_container_unverified | inconclusive | 17.57 | 4.4 | -59.7 | -22.4 | INCONCLUSIVE |
| flac_quiet_control | not_suspect_inconclusive | lossless_container_unverified | inconclusive | 21.90 | 0.0 | -13.2 | -48.2 | INCONCLUSIVE |

Aggregate numbers: per-class accuracy 10/11 = 90.9%; transcode detection 7/8 = 87.5%; non-hard-case transcode detection 6/7 = 85.7%; MP3 320 hard case detected yes; clean verified lossless 100% (1 class); false suspect rate 0/3 = 0%; controls not suspect 2/2; inconclusive 3/11 = 27.3%; provenance rows 11/11; miss `aac_256_to_flac`.

Compare with the earlier turn: no aggregate number dropped. Per-class labels and outcomes are unchanged. Minor per-class measurement drift appears in cutoff/shelf/floor values from the freshly generated synthetic set (for example mp3_128 shelf 95.2 to 94.9 dB/kHz; opus_96 shelf 63.6 to 63.2; dark-filtered cutoff 17.59 to 17.57 kHz). The higher-resolution experiment matched the baseline again and stays disabled; fixtures and thresholds were not changed. AAC 256 stays a measured miss, not hidden.

### Full suite on current code

- Build: pass (`tsc -b` and vite build) in 13.5 s (measured 13524 ms).
- Unit: 104/104 pass in 2.59 s (10 files; measured 3230 ms wall).
- Backend: 115/115 pass in 70.0 s (node test runner measured 70012 ms; wall 70202 ms).
- E2E: 38/38 checks pass in 104.7 s (measured wall 105078 ms), including the 1000-track UI phase and mobile layout.
- Doctor: pass, 460 ms. Schema v9, Node v24.22.1, ffmpeg and ffprobe found, required tools found. Optional yt-dlp and fpcalc are not found. Model is not found at http://127.0.0.1:11434 (connection refused), so Research and Fingerprinting modes report degraded with their install hints. AcoustID key is not set. Offline: no.

### Demo script: `scripts/demo-moat.mjs` (`npm run demo:moat`)

The command copies the 10-track demo library (`fixtures/music` and `fixtures/manifest.json`) to a temp folder, starts one headless offline app on a temp data directory, and walks the three moats in order. It prints one PASS or FAIL line per moat with evidence and exits non-zero if any claim is false. Actual output on Linux:

```
PASS moat 1 metadata: applied_fields=14, provenance=14/14 (100%), fabricated_fields=0, completeness_total=262->289, Silver Thread completeness=15->42, Silver Thread album=Soft Signals year=2022, Track 09 album/year stay empty, sources=fixture official source (labeled, not live) + deterministic rule
PASS moat 2 quality: demo_labels=lossy_source_ceiling:10 (Lossy Source Ceiling), demo_unverified_or_unknown_labels=0/10, calibration_classes=10/11 (90.9%), transcode=7/8 (87.5%), low_mid=6/7 (85.7%), mp3_320_detected=true, false_suspects=0, controls_not_suspect=2/2, inconclusive=3/11 (27.3%), miss=aac_256_to_flac (expected suspect_transcode, got lossless_container_unverified, confidence consistent, cutoff 21902 Hz, shelf 0 dB/kHz), provenance_rows=11/11; real local ffprobe/ffmpeg analysis, no label guessed
PASS moat 3 research: lane=fixture, fixture=true, model=fixture-transcript, job_id=11, candidates=2 (leaked_date,release_status), review_id=1, review_status=pending, track_row_unchanged=true, provenance_unchanged=true, applied_fields=0, citations_fixture=true; nothing written to the track row
DEMO PASS: all three moats proved on a copy of the demo library. Fixture data stays labeled; no live model or live network request.
```

What each moat checks: moat 1 fails if any applied field lacks applied provenance, if any fabricated field appears, or if Silver Thread or Track 09 gets wrong or invented data. Moat 2 fails if ffmpeg/ffprobe is missing, if demo MP3 labels are not all Lossy Source Ceiling, or if the calibration aggregate differs from the published exact numbers (10/11, 7/8, 6/7, 0 false suspects, 3/11 inconclusive, single AAC 256 miss, 11/11 provenance). Moat 3 fails if the lane is not fixture, a candidate is not queued, research applies a field, or the track row or provenance rows change.

### Screenshots for the demo states

Six fresh screenshots at 1440x900 and 375x812, generated by `node scripts/demo-moat.mjs --screenshots` from the demo copy state (total screenshots now 111):

- `1440/375-demo-library-completeness`: Silver Thread metadata completeness 42/100, missing fields, explain field buttons, and the quality card.
- `1440/375-demo-track-provenance-quality`: Signal and quality card with the Lossy Source Ceiling badge, real quality evidence, and 7 provenance records.
- `1440/375-demo-research-candidate`: Review queue card for Paper Satellites with fixture label, two candidate fields (leaked date, release status), citations and not-applied wording.

Viewed at both sizes: no token visible, no horizontal overflow, no console errors. The research candidate shows the fixture label honestly.

### Honest limits and what stays blocked

- Eval50 uses fixture official-source data, not the live MusicBrainz/Cover Art Archive/LRCLIB network. The quality calibration uses generated synthetic audio, and demo moat 2 repeats that calibration. Demo moat 1 uses deterministic rules plus one labeled fixture official-source response; demo moat 3 uses the built-in fixture transcript. No live model and no live network request were made in this turn. Fixture and mock data stay labeled.
- Real local model run with Ollama or llama.cpp and a Qwen-class 7 to 14B model is blocked on this Linux VM: doctor reports no model at http://127.0.0.1:11434 (connection refused). Jatin can prove it on his machine through the Research button, MCP `research_track` and this demo script with a live local lane.
- Windows repeat is pending for the final eval50 and calibration numbers (ffmpeg and ffprobe needed in tools or PATH), the full suite, doctor, `npm run demo:moat`, and the six demo screenshots at 1440x900 and 375x812. Jatin can prove those on his Windows machine.
- fpcalc (Chromaprint/AcoustID) and yt-dlp are absent on this VM; doctor reports them clearly. They are optional for these three moats.
- Slice 5 has turns 2 and 3 remaining (if needed). Slice 6 was not started.
