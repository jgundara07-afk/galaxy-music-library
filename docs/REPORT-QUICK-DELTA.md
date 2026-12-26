# Galaxy Quick Delta Report (turn 2 of 3)

Reviewed HEAD: `e839259` (turn 1 commit `68afcce`). Repo: `jgundara07-afk/galaxy-music-library`, branch `main`. Date: 2026-12-26. Builder: Buffy. Reviewer and final judge: Jatin. Orchestrator: Muse.

Status language: **built** = code and build pass; **proven on Linux/headless** = script assertions, tests and screenshots on Buffy's VM; **unproven** = needs Jatin's target machine. No Windows, real-speaker, live-model, live-YouTube or real-listening-history proof is claimed here.

## Delta item status

| # | Delta item | Status |
| --- | --- | --- |
| 1 | Library visual slop cleanup | **Closed** (turn 1) on Linux/headless; Windows UI repeat pending |
| 2 | Token safety verify | **Closed** (turn 1) on Linux/headless; Windows UI repeat pending |
| 3 | README and demo claims honesty | **Closed** (turn 1); Windows proof stays with Jatin |
| 4 | Fixture labels live vs stub in app | **Closed** (turn 2) on Linux/headless; Windows UI repeat pending |
| 5 | Research empty and error states | **Closed** (turn 2) on Linux/headless; live model run stays with Jatin |
| 6 | Quality inconclusive explanation | **Closed** (turn 2) on Linux/headless; Windows UI repeat pending |
| 7 | Mini-player compile risk docs | **Closed** (turn 2): docs and status done; native shell **Blocked: needs Jatin on Windows** |
| 8 | Windows proof script polish | Open (turn 3) |
| 9 | LinkedIn screenshot pack | Open (turn 3) |
| 10 | Tests and report | Turn 2 report done; final close waits for turn 3 |

Scored by Buffy on Linux scope: 4 of 4 turn 2 items closed (100% of turn 2 scope). Delta total: 7 of 10 items closed, pending Jatin's acceptance.

## Item 4 — fixture labels live vs stub in the app (closed)

- **Search/add:** each unknown-rights result now says `Unknown rights: wishlist only. No download happens.` (`search-add-unknown-no-download-*`). The panel intro says it never downloads a file, the wishlist count says `wishlist only, never a download`, and every wishlist entry says `Wishlist entry only. Not downloaded.`
- **Mobile PWA:** the sidebar note and the standalone top bar now say `Cached library preview only. Not streaming or sync of the same library. Phone install is not tested here.` No streaming or sync claim remains.
- **YouTube playlist:** the proof uses the labeled fixture stub `fixtures/youtube-playlist-stub.json` only; README and this report say so. Live yt-dlp failures now map through `classifyYouTubePlaylistError` to plain reasons for private (or members-only), deleted, region locked and age restricted playlists, each with `Nothing was downloaded.` A new backend test covers all four cases.
- **Research:** the proof uses the **fixture transcript** lane (`fixture-transcript`) and **mock endpoints**; no live model was called. Doctor now prints the live model lane with the exact model and endpoint, or says the lane is unavailable with the model and endpoint (for example `local lane unavailable (model qwen2.5:7b-instruct at http://127.0.0.1:11434)`), and `no model lane` when none is set. The `Model` line in `node server/doctor.mjs` shows lane, model and endpoint.
- **Taste graph:** `scripts/demo-moat.mjs` now seeds 5 labeled fixture plays through `POST /api/plays` and prints `PASS fixture taste graph (seeded fixture plays, not real listening history): seeded_plays=5, counted_plays=5, dj_picks=10, ...`. This report and the demo label them as seeded fixture plays, not real listening history. The real-history empty state (`Not enough plays yet`, no picks, no graph shape) is unchanged and covered by `tests/taste.test.mjs`.
- **No placeholder copy:** the proof script scans visible text on library, add, settings, review, taste and now playing for `lorem ipsum`, `coming soon`, `placeholder text` and `TODO`; none found. Labels are short and factual.

## Item 5 — research empty and error states (closed)

- **No model configured:** Research shows a one-line setup note (`Research needs a local Ollama or llama.cpp model. Enrich (deterministic rules) still works without one.`), the full Ollama/llama.cpp hint, and `Retry research`. The Enrich button stays enabled and deterministic enrichment still runs (asserted in the proof script and by API call).
- **Model offline / timeout / source fetch fail / MusicBrainz 503:** calls fail with a plain job error, one retry is made on the model call (`tests/research.test.mjs` timeout test: 2 attempts, status `error`, track row unchanged), source fetches that fail are skipped and cached rows in `research_sources` are kept (`source fetch stores ... caches, and respects robots and rate limit` test). The UI error panel says `Cached sources were kept. No result was invented and no field was changed.` and offers **Retry research**. The proof clicked Retry against a closed local port (`127.0.0.1:9`), saw the job log record `unavailable` for the `local` lane, and asserted the track row is byte-identical before and after.
- **No citations found:** research returns nothing, nothing is queued, unknown fields stay unknown, the review queue shows the honest `Nothing to review` empty state, and the explain drawer shows a `Missing fields` block.
- **Validator / injection reject:** rejected proposals are now stored on the queued review as `Rejected proposals (not applied)` with the field, proposed value and reason (for example `Reason: quote_not_in_excerpt`), and the review says the track row is unchanged. Rejected values never enter the candidate or the citations list and are never applied. When every proposal is rejected, the research panel lists the rejected field and reason (`research-rejected`). New backend test: `validator rejection reason is stored on the queued review detail and nothing is applied`.

Screenshots: `1440-research-no-model.png`, `1440-research-error.png`, `1440-review-rejected-reason.png`, `1440-explain-missing-fields.png`, `1440-review-empty.png`, `375-research-no-model.png`, `375-research-error.png`. All viewed; no token visible.

## Item 6 — quality inconclusive explanation (closed)

- Inconclusive state now shows: `Evidence is not enough to call this lossless or a transcode. Dark, lo-fi, vinyl and quiet audio can look like a transcode. Galaxy will not guess.` This copy appears in the quality evidence dialog (`evidence-inconclusive`) and in the track detail quality block (`quality-inconclusive`).
- The spectrogram evidence dialog now shows cutoff, shelf, confidence, source ceiling, **transformations**, and a `What would verify a lossless origin` block (`evidence-verify`): a credible lossless acquisition source plus a spectrum consistent with lossless up to the passband limit and no steep shelf, and it states this stays evidence, not proof.
- `docs/EVAL-QUALITY.md` gained a `Known limits (no detector certainty)` section: AAC 256 to FLAC is a measured miss, MP3 320 is a hard case, inconclusive is valid, synthetic files only. README quality row and does-not-claim list match.
- Suspect wording stays evidence only (`evidence wording, not a verdict`; `never changes, deletes or replaces the audio file`). No FAKE stamp appears; the proof asserts `FAKE` is absent from the suspect dialog. Nothing is auto-deleted or auto-replaced.
- Screenshots: `1440-quality-inconclusive.png`, `1440-quality-suspect.png` (seeded fixture quality rows for display proof only, not a new calibration run). Both viewed.

## Item 7 — mini-player compile risk docs (closed; native shell blocked)

- New `docs/MINI-PLAYER-STATUS.md`: states the Tauri shell was **not compiled or executed on Linux**, gives exact Windows compile steps (prerequisites, `npm ci`, `npm run build`, `prepare:runtime`, `npm run tauri:build`, checks with screenshots), lists likely failure points (Rust toolchain, MSVC/Windows SDK, WebView2 runtime, tray icon, global shortcuts, DPI scaling, multi-monitor), and notes the route preview fallback label.
- Doctor now returns `miniPlayer: { routePreview, nativeShell, fallbackLabel }` and prints a `Mini-player` line: route preview available at `/mini-player`; native shell `unproven: the Tauri shell is not compiled on Linux; needs Jatin on Windows`. Settings shows `mini-player-status`: `Route preview available at /mini-player. Native always-on-top shell, tray and global shortcuts are unproven until the Windows compile.`
- README and `scripts/demo-moat.mjs` make no always-on-top, tray or shortcut claim. The demo prints: `Mini-player: route preview /mini-player available (shared backend state); native always-on-top shell, tray and global shortcuts unproven — blocked: needs Jatin on Windows.`
- Screenshots: `1440-settings-mini-player-status.png`, `375-settings-mini-player-status.png`. Viewed.
- `blocked: needs Jatin on Windows` for compiling and running the native mini window, tray and global shortcuts, and for a screenshot over another app.

## Checks run (turn 2)

| Check | Result |
| --- | --- |
| `npm run build` | Pass (Vite 4.2 s after final text fix) |
| Unit (`npm run test:unit`) | 111/111 pass, 11 files, 2.07 s |
| Backend (`npm run test:backend`) | 125/125 pass (2 new tests: YouTube live error wording, validator rejection on review detail) |
| E2E (`npm run test:e2e`) | 38/38 pass, 118.2 s |
| `node scripts/demo-moat.mjs` | 4 PASS: fixture moat 1, live moat 2 with synthetic calibration, fixture moat 3, fixture taste graph with 5 seeded fixture plays |
| `node scripts/screenshots-quick-delta-t2.mjs` | Pass; 13 screenshots saved, all assertions passed |

## Blocked / unproven

- `blocked: needs Jatin on Windows` for the native mini-player compile, always-on-top/tray/shortcut proof, Windows installer, real speakers, live Qwen, iPhone install and live YouTube playlist import.
- Windows UI look of the turn 2 states is unproven until Jatin looks on his machine.
- Live model, live YouTube and real listening history are not run; fixture transcript, mock endpoints, fixture playlist stub and seeded fixture plays are labeled as such.

## Commit

Turn 2: see `git log` on `main` (commit after `68afcce`). Pushed to `jgundara07-afk/galaxy-music-library` `main`. Nothing was committed to The-Valut.

Turn 3 comes from Muse.
