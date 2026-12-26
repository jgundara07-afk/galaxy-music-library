# Galaxy Metadata Eval50 Report (first run, Slice 2)

> **Label: fixture.** Every number in this report is a fixture number. Official-source data is the labeled fixture manifest, not live network data, and no live model was used. These numbers do not claim live accuracy.

Generated: 2026-12-26T15:08:49.952Z. Schema v9. Manifest expected values recorded: 2026-12-26T10:00:00.000Z. Manifest SHA-256: `7ceac0e77f295a21094d3698fdb660af41171cdf1943c6f247c17a01b6425c64`.

Source data in this run is **fixture official-source data** stored in `fixtures/eval50-manifest.json` (labeled fixture, not live network). The model lane is **none**: deterministic rules plus structured official fixtures only. Cost: 0 cents. Elapsed: 2322 ms.

## Targets vs actual (honest deltas)

| Metric | Actual | Target | Delta | Result |
| --- | --- | --- | --- | --- |
| titleArtistAccuracy % | 100 | >= 98 | +2 | PASS |
| displayYearAccuracy % | 98 | >= 95 | +3 | PASS |
| versionAccuracy % | 100 | >= 90 | +10 | PASS |
| producerRecall % | 100 | >= 80 | +20 | PASS |
| fabricatedFields | 0 | <= 0 | 0 | PASS |
| reviewRate % | 0.3 | <= 25 | -24.7 | PASS |
| provenanceCoverage % | 100 | >= 100 | 0 | PASS |

## Per category accuracy

| Category | Tracks | Title | Artist | Display year | Version | Tracks with any failure |
| --- | --- | --- | --- | --- | --- | --- |
| unreleased_leak_dates | 5 | 5/5 | 5/5 | 4/5 | 5/5 | 1 |
| featured | 4 | 4/4 | 4/4 | 4/4 | 4/4 | 0 |
| compilations | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| versions | 8 | 8/8 | 8/8 | 8/8 | 8/8 | 0 |
| messy_youtube_names | 6 | 6/6 | 6/6 | 6/6 | 6/6 | 0 |
| missing_covers | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| duplicate_versions | 4 | 4/4 | 4/4 | 4/4 | 4/4 | 0 |
| non_english | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| explicit_clean | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| samples | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 0 |
| producer_credits | 3 | 3/3 | 3/3 | 3/3 | 3/3 | 0 |
| era | 2 | 2/2 | 2/2 | 2/2 | 2/2 | 0 |
| wrong_embedded_year | 4 | 4/4 | 4/4 | 4/4 | 4/4 | 0 |

## Other measured checks

- Duplicate detection: 2/2 expected pairs found; false duplicates on the live-version control: 0.
- Provenance coverage: 160/160 autofilled fields have an applied provenance row (100%).
- Fabricated fields: 0.
- Review rate: 1 queued fields out of 300 evaluated fields (0.3%). Evaluated fields = 6 per track (title, artist, album, display year, version, release status).

## Failures

| # | Category | Field | Expected | Actual | Note |
| --- | --- | --- | --- | --- | --- |
| 5 | unreleased_leak_dates | displayYear | 2022 | 2024 | leaked date sources differ by more than one year; must queue both citations and keep embedded year |

## Honest limits

- This run uses fixture official-source responses, not the live MusicBrainz/Cover Art Archive/LRCLIB network.
- Wrong embedded year entries with a gap over one year are queued for review with both citations and keep the old year until a human accepts. That is counted as a display-year miss in the table above.
- Credits and samples display and edit are delivered in track detail with user provenance, edit, delete and revert. Credits from embedded text also carry a provenance row. The explain drawer, completeness bar, review queue citations, Settings enrichment run and live-source pass are covered by E2E and screenshots.
- JSON data: `docs/EVAL-MOAT-SPRINT.json`.


<!-- LIVE-PASS:START -->
## Live-source pass (bounded, read-only public APIs)

Date: 2026-12-26. Tracks: 25 of max 25 fixture tracks. Outcome: **completed_with_errors**. Elapsed: 54192 ms. Schema v6.

Limits kept: read-only public APIs only, no audio downloads, no credentials, no spend, at least 1100 ms between HTTP requests, no model lane, lyric text never stored or printed. Counts and field names only.

Endpoints:
- `MusicBrainz GET https://musicbrainz.org/ws/2/recording/?query=<title artist album>&fmt=json&limit=5`
- `Cover Art Archive GET https://coverartarchive.org/release-group/<id>/front-500`
- `LRCLIB GET https://lrclib.net/api/get?track_name=<title>&artist_name=<artist>`

| Service | Attempted | Succeeded (2xx) | Not found (404) | HTTP errors | Network errors |
| --- | --- | --- | --- | --- | --- |
| MusicBrainz | 25 | 10 | 0 | 15 | 0 |
| Cover Art Archive | 0 | 0 | 0 | 0 | 0 |
| LRCLIB | 25 | 0 | 25 | 25 | 0 |

Exact errors seen (degraded cleanly, no guesses):
- MusicBrainz: HTTP 503 Service Temporarily Unavailable at musicbrainz.org/ws/2/recording/
- LRCLIB: HTTP 404 Not Found at lrclib.net/api/get

Fields applied with provenance: version_type (25), release_status (2), title (8), credits (4), artist (6). Missing provenance rows: 0.
Fields queued for review: none.

Notes: fixture track names are synthetic, so zero matches is expected and is not a pass claim. Cover Art Archive made 0 requests because no MusicBrainz result carried a cover URL. The applied fields in this pass came from deterministic rules, not from a live source match. LRCLIB returned 404 (no lyrics found) for all 25 tracks. The pass proves the live request path, polite pacing, clean degradation with exact errors, and provenance coverage for every field that did apply. Full JSON: `docs/EVAL-MOAT-SPRINT-LIVE.json`.
<!-- LIVE-PASS:END -->

<!-- LIVE-REAL:START -->
## Real-title live pass (bounded, public-domain and traditional titles)

Date: 2026-12-26. Tracks: 5 of max 5. Outcome: **completed**. Elapsed: 22038 ms. Schema v6.

Limits kept: read-only MusicBrainz and Cover Art Archive only, no LRCLIB calls, no audio downloads, no cover image downloads, no credentials, no spend, at least 2000 ms between MusicBrainz requests, HTTP 503 retried at most 2 times with backoff 3000 ms then 6000 ms, no lyric text stored or printed.

Titles: "Amazing Grace" by Traditional (traditional hymn, public domain); "Greensleeves" by Traditional (traditional English folk, public domain); "Scarborough Fair" by Traditional (traditional English ballad, public domain); "Swan Lake" by Pyotr Ilyich Tchaikovsky (classical ballet score, public domain); "Clair de Lune" by Claude Debussy (classical piano piece, public domain).

Endpoints:
- `MusicBrainz GET https://musicbrainz.org/ws/2/recording/?query=<title artist>&fmt=json&limit=5`
- `MusicBrainz GET https://musicbrainz.org/ws/2/release/<releaseId>?inc=artist-rels+release-groups&fmt=json`
- `Cover Art Archive GET https://coverartarchive.org/release-group/<releaseGroupId> (JSON, stores cover URL only)`

| Service | Attempted | Succeeded (2xx) | Not found (404) | HTTP errors | Network errors | Retries used | Retries exhausted |
| --- | --- | --- | --- | --- | --- | --- | --- |
| MusicBrainz | 11 | 10 | 0 | 1 | 0 | 1 | 0 |
| Cover Art Archive | 5 | 2 | 3 | 0 | 0 | 0 | 0 |

Exact errors seen that ended a request:
- None.

Transient errors that recovered after retry:
- MusicBrainz: HTTP 503 at musicbrainz.org/ws/2/release/ed854d07-a07a-4b50-a6cf-ebb55e9f336f (release lookup) - retried after 3000 ms

Credits: requested from MusicBrainz release artist relations for every matched release; 0 credit rows were returned by the matched releases. No credit was invented.

Live match wrote provenance row: **yes**. Tracks matched: 5. Tracks with live-source provenance rows: 5.

| Input title | Input artist | Match | Score | Live fields with provenance | Cover URL |
| --- | --- | --- | --- | --- | --- |
| Amazing Grace | Traditional | Amazing Grace by [traditional] | 100 | album, musicbrainz_recording_id, released_date, release_status | none |
| Greensleeves | Traditional | "Greensleeves" by [traditional] | 100 | album, musicbrainz_recording_id, released_date, release_status | https://coverartarchive.org/release-group/86ac3ed6-5773-450e-9040-64a6c317d41c/front-500 |
| Scarborough Fair | Traditional | Scarborough Fair by [traditional] | 100 | album, musicbrainz_recording_id, released_date, release_status | none |
| Swan Lake | Pyotr Ilyich Tchaikovsky | Swan Lake by Pyotr Ilyich Tchaikovsky | 100 | album, musicbrainz_recording_id, released_date | none |
| Clair de Lune | Claude Debussy | Clair de Lune by Claude Debussy | 100 | album, musicbrainz_recording_id, released_date, release_status | https://coverartarchive.org/release-group/60055861-b3bf-4f5a-808e-fcb0b4ff7b2a/front-500 |

All applied fields in this pass: version_type (5), album (5), musicbrainz_recording_id (5), released_date (5), release_status (4), year (5). Missing provenance rows: 0.

Notes: every applied field has a provenance row with source, quote, confidence and retrieved date. Cover URL is stored only; no cover image or audio was downloaded. LRCLIB was not called in this pass. Full data: `docs/EVAL-MOAT-SPRINT-LIVE.json` (entries array, second entry).
<!-- LIVE-REAL:END -->
