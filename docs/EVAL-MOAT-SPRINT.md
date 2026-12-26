# Galaxy Metadata Eval50 Report (first run, Slice 2)

Generated: 2026-12-26T10:52:45.595Z. Schema v6. Manifest expected values recorded: 2026-12-26T10:00:00.000Z. Manifest SHA-256: `7ceac0e77f295a21094d3698fdb660af41171cdf1943c6f247c17a01b6425c64`.

Source data in this run is **fixture official-source data** stored in `fixtures/eval50-manifest.json` (labeled fixture, not live network). The model lane is **none**: deterministic rules plus structured official fixtures only. Cost: 0 cents. Elapsed: 870 ms.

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
- Provenance coverage: 152/152 autofilled fields have an applied provenance row (100%).
- Fabricated fields: 0.
- Review rate: 1 queued fields out of 300 evaluated fields (0.3%). Evaluated fields = 6 per track (title, artist, album, display year, version, release status).

## Failures

| # | Category | Field | Expected | Actual | Note |
| --- | --- | --- | --- | --- | --- |
| 5 | unreleased_leak_dates | displayYear | 2022 | 2024 | leaked date sources differ by more than one year; must queue both citations and keep embedded year |

## Honest limits

- This run uses fixture official-source responses, not the live MusicBrainz/Cover Art Archive/LRCLIB network.
- Wrong embedded year entries with a gap over one year are queued for review with both citations and keep the old year until a human accepts. That is counted as a display-year miss in the table above.
- Credits and samples data are written by the engine; the dedicated credits and samples editing UI stays for turn 2 of Slice 2. The explain drawer, completeness bar, review queue citations and Settings enrichment run are delivered and covered by E2E and screenshots.
- JSON data: `docs/EVAL-MOAT-SPRINT.json`.
