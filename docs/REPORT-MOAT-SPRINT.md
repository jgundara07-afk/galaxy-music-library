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
