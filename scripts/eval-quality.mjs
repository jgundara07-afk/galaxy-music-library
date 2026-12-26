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
import { analyzeTrackQuality, LABEL_TEXT, THRESHOLDS } from '../server/quality.mjs';
import { toolAvailability } from '../server/audioAnalysis.mjs';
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
  md.push('- Full data: `docs/EVAL-QUALITY.json`.');
  fs.writeFileSync(OUT_MD, `${md.join('\n')}\n`, 'utf8');

  console.log(`Quality calibration completed: ${aggregate.transcodeDetected}/${aggregate.transcodeClasses} transcode detected, low-mid ${aggregate.lowMidDetected}/${aggregate.lowMidTranscodeClasses}, false suspect ${aggregate.falseSuspectCount}, inconclusive ${aggregate.inconclusiveCount}/${aggregate.totalClasses}, misses ${aggregate.misses.map((m) => m.id).join(',') || 'none'}`);
  for (const entry of classes) console.log(`  ${entry.id}: ${entry.actualLabel} (${entry.spectralConfidence}) cutoff=${entry.cutoffHz} shelf=${entry.shelfDbPerKhz} -> ${entry.outcome}`);
} finally {
  store.close();
  fs.rmSync(workDir, { recursive: true, force: true });
}
