# LinkedIn screenshot pack

Folder: `docs/screenshots/linkedin/`. Built by `npm run screenshots:linkedin` (`scripts/screenshots-linkedin.mjs`).

All screens use the generated fixture library (10 fixture tracks, generated cover art, fixture lyrics and fixture research transcript). No real library, no private folder paths, no real artwork, no copyrighted lyrics beyond app fixtures, no tokens and no invented metrics.

Each caption is one factual line. Add the label shown in the caption whenever the screen is a fixture, a preview or unproven.

| File | Screen | Caption |
| --- | --- | --- |
| `01-immersive-lyrics-gap-1440.png` | Immersive lyrics during an instrumental gap | Fixture lyrics in immersive mode: an 8.9 s instrumental gap, 59% filled, with Play, 5 s back and 5 s forward controls (fixture track, 1440 preview). |
| `02-metadata-provenance-explain-drawer-1440.png` | Metadata provenance explain drawer | Explain drawer for a leaked date: source title, evidence quote, confidence 92/100 and the rejected alternative with its reason (fixture library, 1440 preview). |
| `03-quality-spectrogram-evidence-1440.png` | Quality spectrogram evidence dialog | Quality evidence view: spectrogram, cutoff 16.76 kHz, shelf 95.1 dB per kHz and wording that says evidence, not a verdict (synthetic calibration fixture, 1440 preview). |
| `04-research-review-citations-1440.png` | Research review queue with citations | Review queue candidate with two citations: each proposed field carries its quote, source and confidence and nothing applies until you accept (fixture transcript, not live, 1440 preview). |
| `05-cleaned-library-after-delta-1440.png` | Library after the delta cleanup | Library after the delta cleanup: one pill filter row, one track count, muted Unknown badges and generated cover art (fixture library, 1440 preview). |
| `06-mcp-settings-masked-audit-1440.png` | MCP settings token masked, with the audit line | AI and MCP settings: the token is masked by default and the recent activity line shows `mcp_token_rotate` with no token in it (fixture app, 1440 preview). |
| `07-mini-player-preview-labeled-1440.png` | Mini-player route preview, labeled | Mini-player route preview in the browser, labeled as a Linux preview with always-on-top, tray and shortcuts blocked until the Windows compile (preview only, unproven on Windows, 1440 preview). |
| `08-mobile-pwa-preview-labeled-375.png` | Mobile PWA preview, labeled | Mobile preview labeled "Cached library preview only. Not streaming or sync of the same library." (fixture library, phone install not tested, 375 preview). |

Notes:
- Image 06 is a two-part crop of the same fixture screen: the masked token block and the audit block, composed so no local folder paths appear.
- Image 03 shows the synthetic calibration track "Signal Lost (Transcode Demo)" by "Calibration Fixture"; it is not a real song.
- The labels "fixture", "preview" and "unproven on Windows" are factual status labels, not claims of a finished Windows build.
