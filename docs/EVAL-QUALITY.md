# Quality calibration eval (Slice 3)

> **Label: synthetic.** Every number in this report comes from generated synthetic calibration files, not copyrighted music and not a real-world sample. No detector certainty is claimed.

Date: 2026-12-26. Status: **completed**. Elapsed: 13669 ms. Schema v9.

Tools: ffmpeg ffmpeg version 7.0.2-static https://johnvansickle.com/ffmpeg/  Copyright (c) 2000-2024 the FFmpeg developers; ffprobe ffprobe version 7.0.2-static https://johnvansickle.com/ffmpeg/  Copyright (c) 2007-2024 the FFmpeg developers; fpcalc not found (optional, not used in this eval).

Fixture: Synthetic stereo 12 s 44.1 kHz 16-bit PCM source: pink noise plus 440 Hz and 1760 Hz tones, generated with ffmpeg. No copyrighted audio, no network.

Pipeline: real `analyzeTrackQuality` path. ffprobe facts, ffmpeg PCM decode at 48 kHz mono, Welch PSD with Hann window 4096 and up to 320 frames, cutoff at -45 dB from the 300 Hz to 3 kHz passband median, shelf slope across the cutoff, label rule. Each class ran once with its declared origin (CD rip for the original and controls, unknown for transcodes).

## Per-class results

| Class | Expected | Actual label | Spectral confidence | Cutoff kHz | Shelf dB/kHz | HF floor dB | RMS dBFS | Accuracy | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| flac_original | verified_lossless | Verified Lossless (`verified_lossless`) | consistent | 21.90 | 0.0 | -13.4 | -22.3 | 100% | PASS |
| mp3_128_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 16.76 | 95.3 | -73.7 | -22.7 | 100% | DETECTED |
| mp3_192_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 18.83 | 96.3 | -73.9 | -22.5 | 100% | DETECTED |
| mp3_256_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 19.52 | 96.5 | -74.2 | -22.3 | 100% | DETECTED |
| mp3_320_to_flac (hard case) | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 20.20 | 96.7 | -74.2 | -22.3 | 100% | DETECTED |
| aac_128_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 17.29 | 101.1 | -74.1 | -22.3 | 100% | DETECTED |
| aac_256_to_flac | suspect_transcode | Lossless Container Unverified (`lossless_container_unverified`) | consistent | 21.90 | 0.0 | -13.4 | -22.3 | 0% | MISS |
| opus_96_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 20.37 | 63.9 | -73.4 | -22.3 | 100% | DETECTED |
| opus_160_to_flac | suspect_transcode | Suspect Transcode (`suspect_transcode`) | likely_transcode | 20.37 | 63.7 | -73.3 | -22.3 | 100% | DETECTED |
| flac_dark_filtered_control | not_suspect_inconclusive | Lossless Container Unverified (`lossless_container_unverified`) | inconclusive | 17.52 | 4.2 | -59.7 | -22.4 | 100% | INCONCLUSIVE (accepted, not suspect) |
| flac_quiet_control | not_suspect_inconclusive | Lossless Container Unverified (`lossless_container_unverified`) | inconclusive | 21.90 | 0.0 | -13.4 | -48.3 | 100% | INCONCLUSIVE (accepted, not suspect) |

## Known limits (no detector certainty)

- **AAC 256 to FLAC is a measured miss.** The synthetic AAC 256 transcode is labeled `lossless_container_unverified` (inconclusive), not `suspect_transcode`.
- **MP3 320 to FLAC is a hard case.** It was detected in this synthetic run, but it sits close to the passband limit and stays listed as hard. Do not claim it will always be caught.
- Inconclusive is a valid result. Dark, lo-fi, vinyl and quiet audio can look like a transcode, and Galaxy does not guess. Suspect wording is evidence only: no FAKE stamp, no auto-delete and no auto-replace.
- All numbers here come from synthetic generated files, not real music.

## Aggregate numbers

- Per-class accuracy (all 11 classes): **10/11 = 90.9%**.
- Transcode detection rate (all 8 lossy-to-FLAC classes): **7/8 = 87.5%**.
- Transcode detection rate excluding the MP3 320 hard case: **6/7 = 85.7%**.
- MP3 320 to FLAC detected: **yes** (hard case, not tuned away).
- Verified Lossless accuracy on clean lossless: **100%** (1 class).
- False suspect rate: **0 false suspects out of 3 non-transcode classes (original plus two controls) = 0%**.
- Inconclusive rate (spectral confidence inconclusive or Lossless Container Unverified): **3/11 = 27.3%**.
- Controls not labelled Suspect Transcode: **2/2**.
- Provenance rows written for quality labels: **11/11**.

## Misses and honest notes

- Miss: `aac_256_to_flac` expected suspect_transcode, got `lossless_container_unverified` with spectral confidence `consistent` (cutoff 21.90 kHz, shelf 0 dB/kHz)
- MP3 320 is a known hard case in general: its low-pass cutoff sits close to 20 kHz and can look like full band on many real tracks. On this synthetic set it was detected because the pink-noise source keeps strong full-band content up to the cutoff. The detector was not tuned to force it.
- AAC 256 to FLAC missed on this synthetic set: the FFmpeg native AAC encoder kept high-frequency content above the -45 dB cutoff threshold, so the spectrum looked consistent and the label stayed Lossless Container Unverified. This is reported as a miss, not hidden.
- The dark-filtered and quiet controls are expected to avoid a transcode verdict. Inconclusive is a first-class result for dark, lo-fi, vintage, vinyl, quiet classical and intentionally filtered audio. No file is auto-deleted or auto-replaced.
- The label is evidence wording only. No label is a verdict and the word for a faked file is not used as a label.

## Detector sensitivity experiment (not enabled)

Hypothesis: A longer Welch window (8192 samples), a shorter hop (1024) and more frames (up to 640) might expose a cutoff or shelf in the AAC 256 to FLAC class that the default window (4096 / 2048 / 320) misses.
Alternate measurement settings: frame size 8192, hop 1024, max frames 640, mono 48000 Hz PCM. Rule thresholds unchanged. Fixtures unchanged.

| Metric | Baseline (current rule) | Higher-resolution experiment |
| --- | --- | --- |
| Per-class accuracy | 10/11 = 90.9% | 10/11 = 90.9% |
| Transcode detection | 7/8 = 87.5% | 7/8 = 87.5% |
| Non-hard-case transcode detection | 6/7 = 85.7% | 6/7 = 85.7% |
| MP3 320 detected | yes | yes |
| False suspect rate | 0/3 = 0% | 0/3 = 0% |
| Controls not suspect | 2/2 | 2/2 |
| Inconclusive rate | 3/11 = 27.3% | 3/11 = 27.3% |

AAC 256 baseline: lossless_container_unverified (consistent), cutoff 21.90 kHz, shelf 0.0 dB/kHz, high band -13.4 dB, outcome miss.
AAC 256 experiment: lossless_container_unverified (consistent), cutoff 21.90 kHz, shelf 0.0 dB/kHz, high band -13.4 dB, outcome miss.

Decision: Kept the baseline rule and left AAC 256 as a measured miss. The alternate window changed AAC 256 by 0 kHz cutoff and kept shelf 0 dB/kHz: the FFmpeg AAC encoder at 256 kbps kept a spectrum as full-band as the lossless original. A lower cutoff or shelf threshold to catch it would raise false suspects on noisy lossless controls, so it was not adopted. Fixtures were not changed.

- Full data: `docs/EVAL-QUALITY.json`.
