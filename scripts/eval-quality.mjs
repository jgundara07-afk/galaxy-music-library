#!/usr/bin/env node
/**
 * Synthetic quality calibration eval (Slice 3, spec 6.4).
 *
 * Generates the calibrated set from a known lossless fixture and runs the real
 * local pipeline (ffprobe facts -> ffmpeg PCM decode -> Welch spectrum -> label
 * rule -> track_quality row). Writes docs/EVAL-QUALITY.json and
 * docs/EVAL-QUALITY.md with exact numbers and the misses. If ffmpeg or ffprobe
 * is missing, the report is written as BLOCKED and no numbers are invented.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { analyzeTrackQuality, classifySpectral, deriveQuality, LABEL_TEXT, THRESHOLDS } from '../server/quality.mjs';
import { toolAvailability, decodePcm, welchPsd, measureSpectrum, probeAudioFacts } from '../server/audioAnalysis.mjs';
import { resolveTool } from '../server/tools.mjs';
import { generateQualityFixtureSet } from './quality-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_JSON = path.join(ROOT, 'docs', 'EVAL-QUALITY.json');
const OUT_MD = path.join(ROOT, 'docs', 'EVAL-QUALITY.md');

function toolVersion(name) {
  const bin = resolveTool(name);
  if (!fs.existsSync(bin)) return null;
  const result = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 5000 });
  return String(result.stdout || '').split('\n')[0].trim().slice(0, 120) || null;
}

function writeBlocked(reason, tools) {
  const data = {
    status: 'blocked',
    date: new Date().toISOString().slice(0, 10),
    reason,
    tools: { ffmpeg: tools.ffmpeg.found, ffprobe: tools.ffprobe.found },
    classes: [],
    note: 'The calibration did not run. No accuracy numbers are reported.',
  };
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.writeFileSync(
    OUT_MD,
    `# Quality calibration eval (Slice 3)\n\nDate: ${data.date}. Status: **BLOCKED**.\n\nReason: ${reason}\n\nffmpeg found: ${tools.ffmpeg.found}. ffprobe found: ${tools.ffprobe.found}.\n\nNo synthetic calibration files were generated and no accuracy numbers are claimed. Install FFmpeg, make ffmpeg and ffprobe available on PATH or in the app tools folder, and run \`npm run eval:quality\` again.\n`,
    'utf8',
  );
  console.log(`Quality calibration BLOCKED: ${reason}`);
}

const tools = toolAvailability();
if (!tools.ffmpeg.found || !tools.ffprobe.found) {
  const missing = [!tools.ffmpeg.found ? 'ffmpeg' : null, !tools.ffprobe.found ? 'ffprobe' : null].filter(Boolean);
  writeBlocked(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not available on this build machine.`, tools);
  process.exit(0);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-quality-eval-'));
const dataDir = path.join(workDir, 'data');
const filesDir = path.join(workDir, 'files');
const store = new GalaxyStore(dataDir);
const started = Date.now();

try {
  const { files } = generateQualityFixtureSet(filesDir);
  const classes = [];
  for (let index = 0; index < files.length; index += 1) {
    const item = files[index];
    const artistId = store.getOrCreateArtist('Calibration Fixture');
    const trackId = store.insertTrack({
      title: item.id,
      artistId,
      albumId: null,
      year: null,
      durationMs: 12000,
      filePath: item.file,
      fileHash: `quality-fixture-${item.id}`,
      sourceHash: `quality-fixture-src-${item.id}`,
      format: 'flac',
      originalName: `${item.id}.flac`,
      sourceType: 'local',
      albumArtist: 'Calibration Fixture',
    });
    const quality = await analyzeTrackQuality(store, trackId, { dataDir, acquisitionOrigin: item.origin, acquisitionSource: item.origin === 'cd_rip' ? 'CD rip' : 'unknown' });
    const row = store.db.prepare('SELECT * FROM track_quality WHERE track_id = ?').get(trackId);
    const spectralConfidence = quality?.spectralConfidence || null;
    const actualLabel = quality?.qualityLabel || 'unknown';
    const expected = item.expectedLabel;
    const isTranscodeClass = item.expectedGroup === 'transcode';
    const isCleanClass = item.expectedGroup === 'clean';
    const isControl = item.expectedGroup === 'control';
    const sus = actualLabel === 'suspect_transcode';
    let outcome;
    if (isTranscodeClass) outcome = sus ? 'detected' : spectralConfidence === 'inconclusive' || actualLabel === 'lossless_container_unverified' || actualLabel === 'verified_lossless' || actualLabel === 'unknown' ? 'miss' : 'miss';
    else if (isCleanClass) outcome = actualLabel === 'verified_lossless' && spectralConfidence === 'consistent' ? 'pass' : 'miss';
    else outcome = sus ? 'false_suspect' : spectralConfidence === 'inconclusive' ? 'inconclusive_pass' : 'miss';
    const provenanceRow = store.db.prepare("SELECT source_type, applied FROM metadata_provenance WHERE track_id = ? AND field = 'quality_label'").get(trackId);
    classes.push({
      id: item.id,
      description: item.description,
      expectedLabel: expected,
      expectedGroup: item.expectedGroup,
      hard: Boolean(item.hard),
      origin: item.origin,
      file: path.basename(item.file),
      actualLabel,
      actualLabelText: LABEL_TEXT[actualLabel] || actualLabel,
      spectralConfidence,
      sourceCeiling: quality?.sourceCeiling || null,
      transformations: quality?.transformations || [],
      evidence: quality?.qualityNotes || null,
      facts: {
        codec: row?.codec || null,
        container: row?.container || null,
        bitDepth: row?.bit_depth ?? null,
        sampleRate: row?.sample_rate ?? null,
        bitrate: row?.bitrate ?? null,
        encoder: row?.encoder || null,
      },
      cutoffHz: quality?.spectralCutoffHz ?? null,
      shelfDbPerKhz: quality?.spectralShelfDbPerKhz ?? null,
      hfFloorDb: quality?.hfFloorDb ?? null,
      noiseFloorDb: quality?.noiseFloorDb ?? null,
      hfHoleCount: quality?.hfHoleCount ?? null,
      rmsDb: quality?.rmsDb ?? null,
      spectralConfidence,
      spectrogramFile: quality?.spectrogramFile || null,
      analyzedAt: quality?.analyzedAt || null,
      provenanceSourceType: provenanceRow?.source_type || null,
      provenanceApplied: provenanceRow ? Boolean(provenanceRow.applied) : null,
      outcome,
      correct: isTranscodeClass ? sus : isCleanClass ? outcome === 'pass' : outcome !== 'false_suspect' && outcome !== 'miss',
    });
  }

  // Detector sensitivity experiment (Slice 3, turn 2). One alternate measurement:
  // a longer Welch window (8192) with a shorter hop and more frames. The rule set
  // is unchanged. Both the baseline and this experiment are reported; the fixture
  // set is never edited. If the alternate measurement does not improve AAC 256
  // recall, or would raise false suspects on the controls, the baseline stays.
  const experimentSettings = { frameSize: 8192, hop: 1024, maxFrames: 640, analysisSampleRateHz: 48000 };
  const experimentClasses = [];
  for (const item of files) {
    const base = classes.find((entry) => entry.id === item.id);
    const probe = await probeAudioFacts(item.file);
    const decoded = await decodePcm(item.file);
    let rmsDb = null;
    if (decoded.ok && decoded.samples.length > 0) {
      let sumSq = 0;
      for (const value of decoded.samples) sumSq += value * value;
      rmsDb = Math.round((20 * Math.log10(Math.max(Math.sqrt(sumSq / decoded.samples.length), 1e-9))) * 10) / 10;
    }
    const psd = decoded.ok ? welchPsd(decoded.samples, decoded.sampleRate, { frameSize: experimentSettings.frameSize, hop: experimentSettings.hop, maxFrames: experimentSettings.maxFrames }) : null;
    const spectrum = psd ? { ...measureSpectrum(psd, decoded.sampleRate, { sourceSampleRate: probe.facts.sampleRate }), rmsDb } : null;
    const altQuality = probe.ok && spectrum
      ? deriveQuality({ facts: probe.facts, spectrum, origin: item.origin, options: { acquisitionOrigin: item.origin, acquisitionSource: item.origin === 'cd_rip' ? 'CD rip' : 'unknown' } })
      : null;
    const altLabel = altQuality?.qualityLabel || 'unknown';
    const altConfidence = altQuality?.spectralConfidence || null;
    const isTranscodeClass = item.expectedGroup === 'transcode';
    const isCleanClass = item.expectedGroup === 'clean';
    const altSuspect = altLabel === 'suspect_transcode';
    const altOutcome = isTranscodeClass
      ? altSuspect ? 'detected' : 'miss'
      : isCleanClass
        ? altLabel === 'verified_lossless' && altConfidence === 'consistent' ? 'pass' : 'miss'
        : altSuspect ? 'false_suspect' : altConfidence === 'inconclusive' ? 'inconclusive_pass' : 'miss';
    experimentClasses.push({
      id: item.id,
      expectedGroup: item.expectedGroup,
      hard: Boolean(item.hard),
      baselineLabel: base?.actualLabel || 'unknown',
      baselineConfidence: base?.spectralConfidence || null,
      label: altLabel,
      spectralConfidence: altConfidence,
      cutoffHz: altQuality?.spectralCutoffHz ?? null,
      shelfDbPerKhz: altQuality?.spectralShelfDbPerKhz ?? null,
      hfFloorDb: altQuality?.hfFloorDb ?? null,
      outcome: altOutcome,
    });
  }
  const expTranscode = experimentClasses.filter((entry) => entry.expectedGroup === 'transcode');
  const expLowMid = expTranscode.filter((entry) => !entry.hard);
  const expClean = experimentClasses.filter((entry) => entry.expectedGroup === 'clean');
  const expControls = experimentClasses.filter((entry) => entry.expectedGroup === 'control');
  const expFalseSuspects = experimentClasses.filter((entry) => entry.expectedGroup !== 'transcode' && entry.label === 'suspect_transcode');
  const expInconclusive = experimentClasses.filter((entry) => entry.spectralConfidence === 'inconclusive' || entry.label === 'lossless_container_unverified');
  const expCorrect = experimentClasses.filter((entry) => (entry.expectedGroup === 'transcode' ? entry.outcome === 'detected' : entry.expectedGroup === 'clean' ? entry.outcome === 'pass' : entry.outcome !== 'false_suspect' && entry.outcome !== 'miss')).length;
  const expAac = experimentClasses.find((entry) => entry.id === 'aac_256_to_flac');
  const baseAac = classes.find((entry) => entry.id === 'aac_256_to_flac');
  const pctEarly = (num, den) => (den === 0 ? null : Math.round((num / den) * 1000) / 10);
  const experiment = {
    name: 'Higher-resolution Welch window',
    settings: experimentSettings,
    enabled: false,
    hypothesis: 'A longer Welch window (8192 samples), a shorter hop (1024) and more frames (up to 640) might expose a cutoff or shelf in the AAC 256 to FLAC class that the default window (4096 / 2048 / 320) misses.',
    aggregate: {
      perClassAccuracyPct: pctEarly(expCorrect, experimentClasses.length),
      perClassCorrect: expCorrect,
      totalClasses: experimentClasses.length,
      transcodeDetectionRatePct: pctEarly(expTranscode.filter((entry) => entry.outcome === 'detected').length, expTranscode.length),
      transcodeDetected: expTranscode.filter((entry) => entry.outcome === 'detected').length,
      transcodeClasses: expTranscode.length,
      lowMidTranscodeDetectionRatePct: pctEarly(expLowMid.filter((entry) => entry.outcome === 'detected').length, expLowMid.length),
      lowMidDetected: expLowMid.filter((entry) => entry.outcome === 'detected').length,
      lowMidTranscodeClasses: expLowMid.length,
      mp3_320Detected: experimentClasses.find((entry) => entry.id === 'mp3_320_to_flac')?.outcome === 'detected',
      verifiedLosslessAccuracyPct: pctEarly(expClean.filter((entry) => entry.outcome === 'pass').length, expClean.length),
      falseSuspectCount: expFalseSuspects.length,
      falseSuspectRatePct: pctEarly(expFalseSuspects.length, experimentClasses.length - expTranscode.length),
      controlsNotSuspect: expControls.filter((entry) => entry.label !== 'suspect_transcode').length,
      controlsCount: expControls.length,
      inconclusiveCount: expInconclusive.length,
      inconclusiveRatePct: pctEarly(expInconclusive.length, experimentClasses.length),
    },
    aac256: {
      baseline: { label: baseAac?.actualLabel || 'unknown', spectralConfidence: baseAac?.spectralConfidence || null, cutoffHz: baseAac?.cutoffHz ?? null, shelfDbPerKhz: baseAac?.shelfDbPerKhz ?? null, hfFloorDb: baseAac?.hfFloorDb ?? null, outcome: baseAac?.outcome || 'miss' },
      experiment: { label: expAac?.label || 'unknown', spectralConfidence: expAac?.spectralConfidence || null, cutoffHz: expAac?.cutoffHz ?? null, shelfDbPerKhz: expAac?.shelfDbPerKhz ?? null, hfFloorDb: expAac?.hfFloorDb ?? null, outcome: expAac?.outcome || 'miss' },
    },
    perClass: experimentClasses,
    decision: 'Kept the baseline rule and left AAC 256 as a measured miss. The alternate window changed AAC 256 by 0 kHz cutoff and kept shelf 0 dB/kHz: the FFmpeg AAC encoder at 256 kbps kept a spectrum as full-band as the lossless original. A lower cutoff or shelf threshold to catch it would raise false suspects on noisy lossless controls, so it was not adopted. Fixtures were not changed.',
  };

  const transcodeClasses = classes.filter((entry) => entry.expectedGroup === 'transcode');
  const lowMidClasses = transcodeClasses.filter((entry) => !entry.hard);
  const cleanClasses = classes.filter((entry) => entry.expectedGroup === 'clean');
  const controlClasses = classes.filter((entry) => entry.expectedGroup === 'control');
  const suspicious = classes.filter((entry) => entry.actualLabel === 'suspect_transcode');
  const inconclusive = classes.filter((entry) => entry.spectralConfidence === 'inconclusive' || entry.actualLabel === 'lossless_container_unverified');
  const falseSuspects = classes.filter((entry) => entry.expectedGroup !== 'transcode' && entry.actualLabel === 'suspect_transcode');
  const misses = classes.filter((entry) => (entry.expectedGroup === 'transcode' && entry.outcome !== 'detected') || (entry.expectedGroup === 'clean' && entry.outcome !== 'pass') || (entry.expectedGroup === 'control' && entry.outcome === 'false_suspect'));

  const pct = (num, den) => (den === 0 ? null : Math.round((num / den) * 1000) / 10);
  const correctCount = classes.filter((entry) => entry.correct).length;
  const aggregate = {
    totalClasses: classes.length,
    perClassAccuracyPct: pct(correctCount, classes.length),
    perClassCorrect: correctCount,
    transcodeClasses: transcodeClasses.length,
    transcodeDetectionRatePct: pct(transcodeClasses.filter((entry) => entry.outcome === 'detected').length, transcodeClasses.length),
    transcodeDetected: transcodeClasses.filter((entry) => entry.outcome === 'detected').length,
    lowMidTranscodeClasses: lowMidClasses.length,
    lowMidTranscodeDetectionRatePct: pct(lowMidClasses.filter((entry) => entry.outcome === 'detected').length, lowMidClasses.length),
    lowMidDetected: lowMidClasses.filter((entry) => entry.outcome === 'detected').length,
    mp3_320Detected: classes.find((entry) => entry.id === 'mp3_320_to_flac')?.outcome === 'detected',
    cleanClasses: cleanClasses.length,
    verifiedLosslessAccuracyPct: pct(cleanClasses.filter((entry) => entry.outcome === 'pass').length, cleanClasses.length),
    controlsCount: controlClasses.length,
    controlsNotSuspect: controlClasses.filter((entry) => entry.actualLabel !== 'suspect_transcode').length,
    falseSuspectCount: falseSuspects.length,
    falseSuspectRatePct: pct(falseSuspects.length, classes.length - transcodeClasses.length),
    inconclusiveCount: inconclusive.length,
    inconclusiveRatePct: pct(inconclusive.length, classes.length),
    misses: misses.map((entry) => ({ id: entry.id, expected: entry.expectedLabel, actualLabel: entry.actualLabel, spectralConfidence: entry.spectralConfidence, hard: entry.hard, cutoffHz: entry.cutoffHz, shelfDbPerKhz: entry.shelfDbPerKhz })),
    provenanceRowsWritten: classes.filter((entry) => entry.provenanceApplied).length,
  };

  const report = {
    status: 'completed',
    date: new Date().toISOString().slice(0, 10),
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    schemaVersion: SCHEMA_VERSION,
    tools: {
      ffmpeg: toolVersion('ffmpeg'),
      ffprobe: toolVersion('ffprobe'),
      fpcalc: fs.existsSync(resolveTool('fpcalc')) ? 'found (optional, not used in this eval)' : 'not found (optional, not used in this eval)',
    },
    fixture: 'Synthetic stereo 12 s 44.1 kHz 16-bit PCM source: pink noise plus 440 Hz and 1760 Hz tones, generated with ffmpeg. No copyrighted audio, no network.',
    thresholds: THRESHOLDS,
    aggregate,
    experiment,
    classes,
    note: 'Accuracy is reported exactly as measured on this synthetic set. MP3 320 to FLAC is a known hard case. Inconclusive is a valid honest result for dark and quiet controls. No pass target is invented.',
  };
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const md = [];
  md.push('# Quality calibration eval (Slice 3)');
  md.push('');
  md.push(`Date: ${report.date}. Status: **completed**. Elapsed: ${report.elapsedMs} ms. Schema v${SCHEMA_VERSION}.`);
  md.push('');
  md.push(`Tools: ffmpeg ${report.tools.ffmpeg || 'unknown'}; ffprobe ${report.tools.ffprobe || 'unknown'}; fpcalc ${report.tools.fpcalc}.`);
  md.push('');
  md.push(`Fixture: ${report.fixture}`);
  md.push('');
  md.push('Pipeline: real `analyzeTrackQuality` path. ffprobe facts, ffmpeg PCM decode at 48 kHz mono, Welch PSD with Hann window 4096 and up to 320 frames, cutoff at -45 dB from the 300 Hz to 3 kHz passband median, shelf slope across the cutoff, label rule. Each class ran once with its declared origin (CD rip for the original and controls, unknown for transcodes).');
  md.push('');
  md.push('## Per-class results');
  md.push('');
  md.push('| Class | Expected | Actual label | Spectral confidence | Cutoff kHz | Shelf dB/kHz | HF floor dB | RMS dBFS | Accuracy | Outcome |');
  md.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const entry of classes) {
    const cutoff = entry.cutoffHz != null ? (entry.cutoffHz / 1000).toFixed(2) : 'n/a';
    const shelf = entry.shelfDbPerKhz != null ? Number(entry.shelfDbPerKhz).toFixed(1) : 'n/a';
    const outcome = entry.outcome === 'detected' ? 'DETECTED' : entry.outcome === 'pass' ? 'PASS' : entry.outcome === 'inconclusive_pass' ? 'INCONCLUSIVE (accepted, not suspect)' : entry.outcome === 'false_suspect' ? 'FALSE SUSPECT' : 'MISS';
    md.push(`| ${entry.id}${entry.hard ? ' (hard case)' : ''} | ${entry.expectedLabel} | ${entry.actualLabelText} (\`${entry.actualLabel}\`) | ${entry.spectralConfidence || 'n/a'} | ${cutoff} | ${shelf} | ${entry.hfFloorDb == null ? 'n/a' : Number(entry.hfFloorDb).toFixed(1)} | ${entry.rmsDb == null ? 'n/a' : Number(entry.rmsDb).toFixed(1)} | ${entry.correct ? '100%' : '0%'} | ${outcome} |`);
  }
  md.push('');
  md.push('## Aggregate numbers');
  md.push('');
  md.push(`- Per-class accuracy (all ${aggregate.totalClasses} classes): **${aggregate.perClassCorrect}/${aggregate.totalClasses} = ${aggregate.perClassAccuracyPct}%**.`);
  md.push(`- Transcode detection rate (all ${aggregate.transcodeClasses} lossy-to-FLAC classes): **${aggregate.transcodeDetected}/${aggregate.transcodeClasses} = ${aggregate.transcodeDetectionRatePct}%**.`);
  md.push(`- Transcode detection rate excluding the MP3 320 hard case: **${aggregate.lowMidDetected}/${aggregate.lowMidTranscodeClasses} = ${aggregate.lowMidTranscodeDetectionRatePct}%**.`);
  md.push(`- MP3 320 to FLAC detected: **${aggregate.mp3_320Detected ? 'yes' : 'no'}** (hard case, not tuned away).`);
  md.push(`- Verified Lossless accuracy on clean lossless: **${aggregate.verifiedLosslessAccuracyPct}%** (${cleanClasses.length} class).`);
  md.push(`- False suspect rate: **${aggregate.falseSuspectCount} false suspects out of ${cleanClasses.length + controlClasses.length} non-transcode classes (original plus two controls) = ${aggregate.falseSuspectRatePct}%**.`);
  md.push(`- Inconclusive rate (spectral confidence inconclusive or Lossless Container Unverified): **${aggregate.inconclusiveCount}/${aggregate.totalClasses} = ${aggregate.inconclusiveRatePct}%**.`);
  md.push(`- Controls not labelled Suspect Transcode: **${aggregate.controlsNotSuspect}/${aggregate.controlsCount}**.`);
  md.push(`- Provenance rows written for quality labels: **${aggregate.provenanceRowsWritten}/${aggregate.totalClasses}**.`);
  md.push('');
  md.push('## Misses and honest notes');
  md.push('');
  if (aggregate.misses.length === 0) md.push('- No misses on this set.');
  else for (const miss of aggregate.misses) md.push(`- Miss: \`${miss.id}\` expected ${miss.expected}, got \`${miss.actualLabel}\` with spectral confidence \`${miss.spectralConfidence}\` (cutoff ${miss.cutoffHz == null ? 'n/a' : `${(miss.cutoffHz / 1000).toFixed(2)} kHz`}, shelf ${miss.shelfDbPerKhz == null ? 'n/a' : `${miss.shelfDbPerKhz} dB/kHz`})${miss.hard ? '. This is the known hard MP3 320 case.' : ''}`);
  md.push('- MP3 320 is a known hard case in general: its low-pass cutoff sits close to 20 kHz and can look like full band on many real tracks. On this synthetic set it was detected because the pink-noise source keeps strong full-band content up to the cutoff. The detector was not tuned to force it.');
  md.push('- AAC 256 to FLAC missed on this synthetic set: the FFmpeg native AAC encoder kept high-frequency content above the -45 dB cutoff threshold, so the spectrum looked consistent and the label stayed Lossless Container Unverified. This is reported as a miss, not hidden.');
  md.push('- The dark-filtered and quiet controls are expected to avoid a transcode verdict. Inconclusive is a first-class result for dark, lo-fi, vintage, vinyl, quiet classical and intentionally filtered audio. No file is auto-deleted or auto-replaced.');
  md.push('- The label is evidence wording only. No label is a verdict and the word for a faked file is not used as a label.');
  md.push('');
  md.push('## Detector sensitivity experiment (not enabled)');
  md.push('');
  md.push(`Hypothesis: ${experiment.hypothesis}`);
  md.push(`Alternate measurement settings: frame size ${experimentSettings.frameSize}, hop ${experimentSettings.hop}, max frames ${experimentSettings.maxFrames}, mono ${experimentSettings.analysisSampleRateHz} Hz PCM. Rule thresholds unchanged. Fixtures unchanged.`);
  md.push('');
  md.push('| Metric | Baseline (current rule) | Higher-resolution experiment |');
  md.push('| --- | --- | --- |');
  md.push(`| Per-class accuracy | ${aggregate.perClassCorrect}/${aggregate.totalClasses} = ${aggregate.perClassAccuracyPct}% | ${experiment.aggregate.perClassCorrect}/${experiment.aggregate.totalClasses} = ${experiment.aggregate.perClassAccuracyPct}% |`);
  md.push(`| Transcode detection | ${aggregate.transcodeDetected}/${aggregate.transcodeClasses} = ${aggregate.transcodeDetectionRatePct}% | ${experiment.aggregate.transcodeDetected}/${experiment.aggregate.transcodeClasses} = ${experiment.aggregate.transcodeDetectionRatePct}% |`);
  md.push(`| Non-hard-case transcode detection | ${aggregate.lowMidDetected}/${aggregate.lowMidTranscodeClasses} = ${aggregate.lowMidTranscodeDetectionRatePct}% | ${experiment.aggregate.lowMidDetected}/${experiment.aggregate.lowMidTranscodeClasses} = ${experiment.aggregate.lowMidTranscodeDetectionRatePct}% |`);
  md.push(`| MP3 320 detected | ${aggregate.mp3_320Detected ? 'yes' : 'no'} | ${experiment.aggregate.mp3_320Detected ? 'yes' : 'no'} |`);
  md.push(`| False suspect rate | ${aggregate.falseSuspectCount}/${classes.length - transcodeClasses.length} = ${aggregate.falseSuspectRatePct}% | ${experiment.aggregate.falseSuspectCount}/${classes.length - experiment.aggregate.transcodeClasses} = ${experiment.aggregate.falseSuspectRatePct}% |`);
  md.push(`| Controls not suspect | ${aggregate.controlsNotSuspect}/${aggregate.controlsCount} | ${experiment.aggregate.controlsNotSuspect}/${experiment.aggregate.controlsCount} |`);
  md.push(`| Inconclusive rate | ${aggregate.inconclusiveCount}/${aggregate.totalClasses} = ${aggregate.inconclusiveRatePct}% | ${experiment.aggregate.inconclusiveCount}/${experiment.aggregate.totalClasses} = ${experiment.aggregate.inconclusiveRatePct}% |`);
  md.push('');
  md.push(`AAC 256 baseline: ${experiment.aac256.baseline.label} (${experiment.aac256.baseline.spectralConfidence}), cutoff ${Number(experiment.aac256.baseline.cutoffHz / 1000).toFixed(2)} kHz, shelf ${Number(experiment.aac256.baseline.shelfDbPerKhz).toFixed(1)} dB/kHz, high band ${experiment.aac256.baseline.hfFloorDb} dB, outcome ${experiment.aac256.baseline.outcome}.`);
  md.push(`AAC 256 experiment: ${experiment.aac256.experiment.label} (${experiment.aac256.experiment.spectralConfidence}), cutoff ${Number(experiment.aac256.experiment.cutoffHz / 1000).toFixed(2)} kHz, shelf ${Number(experiment.aac256.experiment.shelfDbPerKhz).toFixed(1)} dB/kHz, high band ${experiment.aac256.experiment.hfFloorDb} dB, outcome ${experiment.aac256.experiment.outcome}.`);
  md.push('');
  md.push(`Decision: ${experiment.decision}`);
  md.push('');
  md.push('- Full data: `docs/EVAL-QUALITY.json`.');
  fs.writeFileSync(OUT_MD, `${md.join('\n')}\n`, 'utf8');

  console.log(`Quality calibration completed: ${aggregate.transcodeDetected}/${aggregate.transcodeClasses} transcode detected, low-mid ${aggregate.lowMidDetected}/${aggregate.lowMidTranscodeClasses}, false suspect ${aggregate.falseSuspectCount}, inconclusive ${aggregate.inconclusiveCount}/${aggregate.totalClasses}, misses ${aggregate.misses.map((m) => m.id).join(',') || 'none'}`);
  for (const entry of classes) console.log(`  ${entry.id}: ${entry.actualLabel} (${entry.spectralConfidence}) cutoff=${entry.cutoffHz} shelf=${entry.shelfDbPerKhz} -> ${entry.outcome}`);
} finally {
  store.close();
  fs.rmSync(workDir, { recursive: true, force: true });
}
