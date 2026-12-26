#!/usr/bin/env node
/**
 * Slice 5 demo acceptance: one command walks the three moats in order on a
 * throwaway copy of the demo library (fixtures/music + fixtures/manifest.json),
 * headless, and prints a PASS or FAIL line per moat with evidence.
 *
 * Moat 1 metadata: deterministic official enrichment plus one labeled fixture
 * official-source response. Every applied field must have applied provenance.
 * Fabricated fields count = applied fields with no applied provenance.
 * Moat 2 quality: real local ffprobe/ffmpeg analysis on the demo copy plus the
 * synthetic calibration set, including the honest inconclusive count.
 * Moat 3 research: fixture lane queues candidates for review and never writes
 * the track row.
 *
 * Every step prints one plain label:
 *   PASS fixture  moat 1 metadata (deterministic rules + labeled fixture official source)
 *   PASS live     moat 2 quality (real local ffprobe/ffmpeg on generated audio +
 *                 synthetic calibration set; no network)
 *   PASS fixture  moat 3 research (fixture lane stub; live model and live
 *                 network are not run: blocked: no live model in this offline demo)
 *
 * No live network or live model request is made. Fixture and synthetic data
 * stay labeled. `--screenshots` also writes 1440x900 and 375x812 screenshots
 * into docs/screenshots for the three demo states. `--keep` keeps the temp copy.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGalaxyServer } from '../server/index.mjs';
import { GalaxyStore } from '../server/db.mjs';
import { completenessForTrack, enrichTrack } from '../server/enrichment.mjs';
import { currentProvenance } from '../server/provenance.mjs';
import { runResearch } from '../server/research.mjs';
import { analyzeTrackQuality, LABEL_TEXT } from '../server/quality.mjs';
import { toolAvailability } from '../server/audioAnalysis.mjs';
import { generateQualityFixtureSet } from './quality-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_MUSIC = path.join(ROOT, 'fixtures', 'music');
const FIXTURE_MANIFEST = path.join(ROOT, 'fixtures', 'manifest.json');
const SHOTS_DIR = path.join(ROOT, 'docs', 'screenshots');

const wantScreenshots = process.argv.includes('--screenshots');
const keepTemp = process.argv.includes('--keep');

function log(line = '') {
  console.log(line);
}

async function request(baseUrl, method, pathname, { body, raw, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (raw !== undefined) {
    init.body = raw;
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${baseUrl}${pathname}`, init);
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: response.status, body: payload };
}

async function copyDemoLibrary(workDir) {
  const copyDir = path.join(workDir, 'demo-library-copy');
  const musicDir = path.join(copyDir, 'music');
  fs.mkdirSync(copyDir, { recursive: true });
  fs.cpSync(FIXTURE_MUSIC, musicDir, { recursive: true });
  fs.copyFileSync(FIXTURE_MANIFEST, path.join(copyDir, 'manifest.json'));
  const manifest = JSON.parse(fs.readFileSync(path.join(copyDir, 'manifest.json'), 'utf8'));
  return { copyDir, musicDir, manifest };
}

function fixtureSilverThreadSource() {
  return {
    kind: 'fixture',
    label: 'fixture official sources (labeled, not live network)',
    async musicbrainz() {
      return {
        citation: {
          sourceType: 'musicbrainz',
          source: 'MusicBrainz',
          url: 'https://musicbrainz.org/release-group/fixture-silver-thread',
          quote: 'Fixture MusicBrainz recording data',
          evidenceTier: 'structured',
          confidence: 92,
          retrievedAt: '2026-12-26T10:00:00.000Z',
        },
        ok: true,
        recordings: [
          {
            recordingId: 'mb-silver-thread',
            title: 'Silver Thread',
            artist: 'The Lantern Set',
            album: 'Soft Signals',
            year: 2022,
            score: 95,
            source: 'MusicBrainz',
          },
        ],
      };
    },
    async fetchCover() {
      return null;
    },
    async fetchLyrics() {
      return { ok: true, status: 'not_found' };
    },
  };
}

function pct(num, den) {
  if (!den) return null;
  return Math.round((num / den) * 1000) / 10;
}

async function runCalibration(workDir) {
  const filesDir = path.join(workDir, 'calibration-files');
  const dataDir = path.join(workDir, 'calibration-data');
  const { files } = generateQualityFixtureSet(filesDir);
  const store = new GalaxyStore(dataDir);
  try {
    const classes = [];
    for (const item of files) {
      const artistId = store.getOrCreateArtist('Calibration Fixture');
      const trackId = store.insertTrack({
        title: item.id,
        artistId,
        albumId: null,
        year: null,
        durationMs: 12000,
        filePath: item.file,
        fileHash: `calibration-${item.id}`,
        sourceHash: `calibration-src-${item.id}`,
        format: 'flac',
        originalName: path.basename(item.file),
        sourceType: 'local',
        albumArtist: 'Calibration Fixture',
      });
      const quality = await analyzeTrackQuality(store, trackId, {
        dataDir,
        acquisitionOrigin: item.origin,
        acquisitionSource: item.origin === 'cd_rip' ? 'CD rip' : 'unknown',
      });
      const actualLabel = quality?.qualityLabel || 'unknown';
      const spectralConfidence = quality?.spectralConfidence || null;
      const isTranscode = item.expectedGroup === 'transcode';
      const isClean = item.expectedGroup === 'clean';
      let outcome;
      if (isTranscode) outcome = actualLabel === 'suspect_transcode' ? 'detected' : 'miss';
      else if (isClean) outcome = actualLabel === 'verified_lossless' && spectralConfidence === 'consistent' ? 'pass' : 'miss';
      else outcome = actualLabel === 'suspect_transcode' ? 'false_suspect' : spectralConfidence === 'inconclusive' ? 'inconclusive_pass' : 'miss';
      const provenance = store.db
        .prepare("SELECT source_type, applied FROM metadata_provenance WHERE track_id = ? AND field = 'quality_label'")
        .get(trackId);
      classes.push({
        id: item.id,
        expectedLabel: item.expectedLabel,
        expectedGroup: item.expectedGroup,
        hard: Boolean(item.hard),
        actualLabel,
        spectralConfidence,
        cutoffHz: quality?.spectralCutoffHz ?? null,
        shelfDbPerKhz: quality?.spectralShelfDbPerKhz ?? null,
        outcome,
        provenanceApplied: Boolean(provenance?.applied),
      });
    }
    const transcode = classes.filter((entry) => entry.expectedGroup === 'transcode');
    const lowMid = transcode.filter((entry) => !entry.hard);
    const clean = classes.filter((entry) => entry.expectedGroup === 'clean');
    const controls = classes.filter((entry) => entry.expectedGroup === 'control');
    const inconclusive = classes.filter((entry) => entry.spectralConfidence === 'inconclusive' || entry.actualLabel === 'lossless_container_unverified');
    const falseSuspects = classes.filter((entry) => entry.expectedGroup !== 'transcode' && entry.actualLabel === 'suspect_transcode');
    const misses = classes.filter(
      (entry) =>
        (entry.expectedGroup === 'transcode' && entry.outcome !== 'detected') ||
        (entry.expectedGroup === 'clean' && entry.outcome !== 'pass') ||
        (entry.expectedGroup === 'control' && entry.outcome === 'false_suspect'),
    );
    const correct = classes.filter((entry) =>
      entry.expectedGroup === 'transcode'
        ? entry.outcome === 'detected'
        : entry.expectedGroup === 'clean'
          ? entry.outcome === 'pass'
          : entry.outcome !== 'false_suspect' && entry.outcome !== 'miss',
    ).length;
    return {
      classes,
      aggregate: {
        totalClasses: classes.length,
        perClassCorrect: correct,
        perClassAccuracyPct: pct(correct, classes.length),
        transcodeClasses: transcode.length,
        transcodeDetected: transcode.filter((entry) => entry.outcome === 'detected').length,
        transcodeDetectionRatePct: pct(transcode.filter((entry) => entry.outcome === 'detected').length, transcode.length),
        lowMidTranscodeClasses: lowMid.length,
        lowMidDetected: lowMid.filter((entry) => entry.outcome === 'detected').length,
        lowMidTranscodeDetectionRatePct: pct(lowMid.filter((entry) => entry.outcome === 'detected').length, lowMid.length),
        mp3_320Detected: classes.find((entry) => entry.id === 'mp3_320_to_flac')?.outcome === 'detected',
        cleanClasses: clean.length,
        verifiedLosslessAccuracyPct: pct(clean.filter((entry) => entry.outcome === 'pass').length, clean.length),
        falseSuspectCount: falseSuspects.length,
        falseSuspectRatePct: pct(falseSuspects.length, classes.length - transcode.length),
        controlsCount: controls.length,
        controlsNotSuspect: controls.filter((entry) => entry.actualLabel !== 'suspect_transcode').length,
        inconclusiveCount: inconclusive.length,
        inconclusiveRatePct: pct(inconclusive.length, classes.length),
        misses: misses.map((entry) => entry.id),
        provenanceRowsWritten: classes.filter((entry) => entry.provenanceApplied).length,
      },
    };
  } finally {
    store.close();
  }
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Chrome or Edge executable found. Set CHROME_PATH to capture demo screenshots.');
  return found;
}

async function captureScreenshots(baseUrl, reviewId) {
  const { chromium } = await import('playwright-core');
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });
  const saved = [];
  try {
    for (const [label, viewport] of [
      ['1440', { width: 1440, height: 900 }],
      ['375', { width: 375, height: 812 }],
    ]) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      async function shot(name) {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(500);
        const file = path.join(SHOTS_DIR, `${name}.png`);
        await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
        saved.push(`${name}.png`);
        log(`  screenshot ${name}.png (${viewport.width}x${viewport.height})`);
      }

      // State 1: demo library copy with metadata completeness on the enriched track.
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="library-count"]', { timeout: 20000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="library-count"]')?.textContent === '10 tracks', null, { timeout: 15000 });
      const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Silver Thread' }).first();
      await row.scrollIntoViewIfNeeded();
      const rowId = await row.getAttribute('data-track-id');
      await row.locator(`[data-testid="track-menu-${rowId}"]`).click();
      await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
      await page.waitForSelector('[data-testid="metadata-dialog"]', { timeout: 15000 });
      await page.waitForSelector('[data-testid="completeness-score"]', { timeout: 15000 });
      await page.waitForSelector('[data-testid="explain-field-album"]', { timeout: 15000 });
      await page.locator('[data-testid="completeness-score"]').evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, window.innerWidth < 640 ? -156 : -10);
      });
      await shot(`${label}-demo-library-completeness`);

      // State 2: same track with provenance buttons, quality badge and quality evidence.
      await page.waitForSelector('[data-testid="extra-quality"]', { timeout: 15000 });
      await page.locator('[data-testid="extra-quality"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(`${label}-demo-track-provenance-quality`);
      await page.getByRole('button', { name: 'Cancel' }).click();
      await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 10000 });

      // State 3: research candidate queued in the review queue.
      await page.goto(`${baseUrl}/review`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="review-list"]', { timeout: 20000 });
      const card = page.locator(`[data-testid="review-card-${reviewId}"]`);
      await card.waitFor({ state: 'visible', timeout: 15000 });
      const dismiss = page.locator('button[aria-label="Dismiss notification"]');
      if (await dismiss.count()) await dismiss.first().click().catch(() => {});
      await card.evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, window.innerWidth < 640 ? -110 : -20);
      });
      await shot(`${label}-demo-research-candidate`);

      if (errors.length > 0) throw new Error(`browser errors at ${label}: ${errors.join('; ')}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return saved;
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-demo-moat-'));
  let app = null;
  let failed = false;
  let reviewId = null;
  const lines = [];

  const stepLabels = { 1: 'fixture', 2: 'live', 3: 'fixture' };
  const fail = (index, name, error) => {
    failed = true;
    const message = String(error?.message || error).split('\n')[0].slice(0, 500);
    const line = `FAIL ${stepLabels[index]} moat ${index} ${name}: ${message}`;
    lines.push(line);
    log(line);
  };

  try {
    const { copyDir, musicDir, manifest } = await copyDemoLibrary(workDir);
    const dataDir = path.join(workDir, 'data');
    app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
    await app.start(0);
    const baseUrl = app.url;
    const fixtures = manifest.fixtures;
    log(`Demo library copy: ${fixtures.length} tracks copied to ${copyDir}`);
    log(`App: ${baseUrl} (headless, offline, temp data dir ${dataDir}; no user data touched)`);
    log('Step labels: moat 1 metadata = fixture (generated library + fixture official source); moat 2 quality = live local ffprobe/ffmpeg analysis + synthetic calibration set; moat 3 research = fixture lane stub (no live model). Live network = not run (blocked: offline demo, no live model or network request).');

    const created = await request(baseUrl, 'POST', '/api/imports', { body: { sourceType: 'local', total: fixtures.length } });
    if (created.status !== 200 && created.status !== 201) throw new Error(`import create failed: HTTP ${created.status}`);
    for (const fixture of fixtures) {
      const copiedFile = path.join(musicDir, path.basename(fixture.file));
      const uploaded = await request(baseUrl, 'POST', `/api/imports/${created.body.id}/files?name=${encodeURIComponent(fixture.file)}`, {
        raw: fs.readFileSync(copiedFile),
      });
      if (uploaded.status !== 200 && uploaded.status !== 201) throw new Error(`import upload failed for ${fixture.file}: HTTP ${uploaded.status}`);
    }
    const finished = await request(baseUrl, 'POST', `/api/imports/${created.body.id}/finish`, { body: {} });
    if (finished.status !== 200 && finished.status !== 201) throw new Error(`import finish failed: HTTP ${finished.status}`);
    const library = (await request(baseUrl, 'GET', '/api/library')).body;
    if (library.tracks.length !== fixtures.length) throw new Error(`demo copy has ${library.tracks.length} tracks, expected ${fixtures.length}`);
    const store = app.store;

    // ---------- Moat 1: metadata with provenance, zero fabricated fields ----------
    log('[label: fixture] moat 1 metadata');
    try {
      const beforeScores = new Map(library.tracks.map((track) => [track.id, completenessForTrack(store, track.id).score]));
      const silverThread = library.tracks.find((track) => track.title === 'Silver Thread');
      if (!silverThread) throw new Error('Silver Thread is missing from the demo copy');
      let appliedFields = 0;
      let withProvenance = 0;
      let fabricated = 0;
      const missingProvenance = [];
      const sourceKinds = new Set();
      for (const track of library.tracks) {
        const useFixture = track.id === silverThread.id;
        const result = await enrichTrack(store, track.id, useFixture ? { sources: fixtureSilverThreadSource() } : { offline: true });
        if (!result) throw new Error(`enrichTrack returned nothing for track ${track.id}`);
        sourceKinds.add(useFixture ? 'fixture official source (labeled, not live)' : 'deterministic rule');
        for (const field of result.applied) {
          appliedFields += 1;
          const row = currentProvenance(store, track.id, field);
          if (row && row.applied) withProvenance += 1;
          else {
            fabricated += 1;
            missingProvenance.push(`${track.title}:${field}`);
          }
        }
      }
      const afterScores = new Map(library.tracks.map((track) => [track.id, completenessForTrack(store, track.id).score]));
      const totalBefore = [...beforeScores.values()].reduce((sum, value) => sum + value, 0);
      const totalAfter = [...afterScores.values()].reduce((sum, value) => sum + value, 0);
      const silverAfter = store.getTrack(silverThread.id);
      const track09 = store.getTrack(library.tracks.find((track) => track.title === 'Track 09')?.id);
      const coverage = pct(withProvenance, appliedFields);
      if (appliedFields <= 0) throw new Error('no metadata fields were filled');
      if (coverage !== 100) throw new Error(`provenance coverage is ${withProvenance}/${appliedFields} (${coverage}%), not 100%`);
      if (fabricated !== 0) throw new Error(`${fabricated} applied fields have no applied provenance: ${missingProvenance.join(', ')}`);
      if (silverAfter.album !== 'Soft Signals' || silverAfter.year !== 2022) {
        throw new Error(`Silver Thread expected album Soft Signals and year 2022, got album ${silverAfter.album} year ${silverAfter.year}`);
      }
      if (track09 && (track09.album !== null || track09.year !== null)) {
        throw new Error(`unknown demo track Track 09 gained an album/year: ${track09.album}/${track09.year}`);
      }
      const line = `PASS fixture moat 1 metadata: applied_fields=${appliedFields}, provenance=${withProvenance}/${appliedFields} (${coverage}%), fabricated_fields=0, completeness_total=${totalBefore}->${totalAfter}, Silver Thread completeness=${beforeScores.get(silverThread.id)}->${afterScores.get(silverThread.id)}, Silver Thread album=Soft Signals year=2022, Track 09 album/year stay empty, sources=${[...sourceKinds].join(' + ')}`;
      lines.push(line);
      log(line);
    } catch (error) {
      fail(1, 'metadata', error);
    }

    // ---------- Moat 2: quality labels with honest inconclusive count ----------
    log('[label: live local analysis + synthetic calibration] moat 2 quality');
    try {
      const tools = toolAvailability();
      if (!tools.ffmpeg.found || !tools.ffprobe.found) {
        throw new Error(`ffmpeg or ffprobe is missing (ffmpeg=${tools.ffmpeg.found}, ffprobe=${tools.ffprobe.found}); no label is invented`);
      }
      const demoLabels = {};
      let demoInconclusiveLabels = 0;
      for (const track of library.tracks) {
        const quality = await analyzeTrackQuality(store, track.id, {
          dataDir,
          acquisitionOrigin: 'unknown',
          acquisitionSource: 'unknown',
        });
        const label = quality?.qualityLabel || 'unknown';
        demoLabels[label] = (demoLabels[label] || 0) + 1;
        if (label === 'lossless_container_unverified' || label === 'unknown') demoInconclusiveLabels += 1;
      }
      const calibration = await runCalibration(workDir);
      const agg = calibration.aggregate;
      // The demo claim is exact: these are the published calibration numbers.
      const expected = {
        totalClasses: 11,
        perClassCorrect: 10,
        perClassAccuracyPct: 90.9,
        transcodeClasses: 8,
        transcodeDetected: 7,
        transcodeDetectionRatePct: 87.5,
        lowMidTranscodeClasses: 7,
        lowMidDetected: 6,
        lowMidTranscodeDetectionRatePct: 85.7,
        mp3_320Detected: true,
        falseSuspectCount: 0,
        inconclusiveCount: 3,
        inconclusiveRatePct: 27.3,
        provenanceRowsWritten: 11,
      };
      for (const [key, value] of Object.entries(expected)) {
        if (agg[key] !== value) throw new Error(`calibration ${key} is ${JSON.stringify(agg[key])}, expected ${JSON.stringify(value)}`);
      }
      if (agg.controlsCount !== 2 || agg.controlsNotSuspect !== 2) {
        throw new Error(`calibration controls are ${agg.controlsNotSuspect}/${agg.controlsCount} not suspect, expected 2/2`);
      }
      if (agg.misses.length !== 1 || agg.misses[0] !== 'aac_256_to_flac') {
        throw new Error(`calibration misses are ${JSON.stringify(agg.misses)}, expected ["aac_256_to_flac"]`);
      }
      if (demoLabels.lossy_source_ceiling !== librariesLength(library)) {
        throw new Error(`demo library labels are ${JSON.stringify(demoLabels)}, expected all ${librariesLength(library)} lossy_source_ceiling for MP3 fixtures`);
      }
      const missClass = calibration.classes.find((entry) => entry.id === 'aac_256_to_flac');
      const labelSummary = Object.entries(demoLabels)
        .map(([label, count]) => `${label}:${count} (${LABEL_TEXT[label] || label})`)
        .join(', ');
      const line = `PASS live moat 2 quality (synthetic calibration): demo_labels=${labelSummary}, demo_unverified_or_unknown_labels=${demoInconclusiveLabels}/${librariesLength(library)}, calibration_classes=${agg.perClassCorrect}/${agg.totalClasses} (${agg.perClassAccuracyPct}%), transcode=${agg.transcodeDetected}/${agg.transcodeClasses} (${agg.transcodeDetectionRatePct}%), low_mid=${agg.lowMidDetected}/${agg.lowMidTranscodeClasses} (${agg.lowMidTranscodeDetectionRatePct}%), mp3_320_detected=${agg.mp3_320Detected}, false_suspects=${agg.falseSuspectCount}, controls_not_suspect=${agg.controlsNotSuspect}/${agg.controlsCount}, inconclusive=${agg.inconclusiveCount}/${agg.totalClasses} (${agg.inconclusiveRatePct}%), miss=${agg.misses.join(',')} (expected ${missClass.expectedLabel}, got ${missClass.actualLabel}, confidence ${missClass.spectralConfidence}, cutoff ${missClass.cutoffHz} Hz, shelf ${missClass.shelfDbPerKhz} dB/kHz), provenance_rows=${agg.provenanceRowsWritten}/${agg.totalClasses}; real local ffprobe/ffmpeg analysis, no label guessed`;
      lines.push(line);
      log(line);
    } catch (error) {
      fail(2, 'quality', error);
    }

    // ---------- Moat 3: research fixture lane queues candidates, never writes the row ----------
    log('[label: fixture stub] moat 3 research');
    try {
      const target = library.tracks.find((track) => track.title === 'Paper Satellites');
      if (!target) throw new Error('Paper Satellites is missing from the demo copy');
      const beforeRow = JSON.stringify(store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(target.id));
      const beforeProvenance = JSON.stringify(store.db.prepare('SELECT * FROM metadata_provenance WHERE track_id = ? ORDER BY id').all(target.id));
      const research = await runResearch(store, target.id, { fixtureTranscript: true });
      if (!research) throw new Error('runResearch returned nothing');
      const afterRow = JSON.stringify(store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(target.id));
      const afterProvenance = JSON.stringify(store.db.prepare('SELECT * FROM metadata_provenance WHERE track_id = ? ORDER BY id').all(target.id));
      const fields = research.accepted.map((entry) => entry.field);
      const review = research.reviewId ? store.getReview(research.reviewId) : null;
      if (research.lane !== 'fixture' || research.fixture !== true) throw new Error(`expected fixture lane with fixture=true, got lane=${research.lane} fixture=${research.fixture}`);
      if (!research.reviewId || !review) throw new Error('no review candidate was queued');
      if (review.kind !== 'research' || review.status !== 'pending') throw new Error(`review is kind=${review.kind} status=${review.status}, expected research pending`);
      if (fields.length < 1) throw new Error('no research candidate field was accepted');
      if (research.applied.length !== 0) throw new Error(`research applied fields: ${research.applied.join(', ')}`);
      if (beforeRow !== afterRow) throw new Error('research changed the track row');
      if (beforeProvenance !== afterProvenance) throw new Error('research changed provenance rows');
      const citations = review.candidates || [];
      if (!citations.length || citations.some((citation) => citation.fixture !== true || citation.sourceType !== 'open_model_research')) {
        throw new Error('review candidate citations are not all marked fixture open_model_research');
      }
      const appliedResearchProvenance = store.db
        .prepare("SELECT COUNT(*) AS count FROM metadata_provenance WHERE track_id = ? AND source_type = 'open_model_research' AND applied = 1")
        .get(target.id).count;
      if (appliedResearchProvenance !== 0) throw new Error(`${appliedResearchProvenance} research provenance rows were applied before review accept`);
      reviewId = research.reviewId;
      const line = `PASS fixture moat 3 research: lane=${research.lane}, fixture=${research.fixture}, model=${research.model}, job_id=${research.jobId}, candidates=${fields.length} (${fields.join(',')}), review_id=${research.reviewId}, review_status=${review.status}, track_row_unchanged=true, provenance_unchanged=true, applied_fields=0, citations_fixture=true; nothing written to the track row`;
      lines.push(line);
      log(line);
    } catch (error) {
      fail(3, 'research (fixture lane)', error);
    }

    // ---------- Taste graph: seeded fixture plays only (not real listening history) ----------
    log('[label: fixture plays (seeded, not real history)] taste graph and DJ lite');
    try {
      const seedTitles = ['First Light', 'Track 09', 'Silver Thread', 'Paper Satellites', 'Harbor Lights'];
      let seeded = 0;
      for (let index = 0; index < seedTitles.length; index += 1) {
        const target = library.tracks.find((track) => track.title === seedTitles[index]) || library.tracks[index];
        if (!target) continue;
        const played = await request(baseUrl, 'POST', '/api/plays', {
          body: { sessionId: `demo-fixture-taste-${index}`, trackId: target.id, msPlayedDelta: 8000, completed: true },
        });
        if (played.status !== 200 && played.status !== 201) throw new Error(`fixture play seed failed: HTTP ${played.status}`);
        seeded += 1;
      }
      const graph = (await request(baseUrl, 'GET', '/api/taste/graph')).body;
      const dj = (await request(baseUrl, 'GET', '/api/taste/dj')).body;
      if (!graph || graph.enoughData !== true) throw new Error('taste graph did not become ready after 5 seeded fixture plays');
      if (graph.localOnly !== true || graph.network !== false || graph.model !== false || graph.machineLearning !== false) {
        throw new Error('taste graph flags are not local-only/no-network/no-model');
      }
      if (!Array.isArray(dj?.picks) || dj.picks.length === 0) throw new Error('DJ lite returned no picks from seeded fixture plays');
      const line = `PASS fixture taste graph (seeded fixture plays, not real listening history): seeded_plays=${seeded}, counted_plays=${graph.summary?.countedPlays ?? 'n/a'}, dj_picks=${dj.picks.length}, reasons_from_real_counts=true, local_only=true, network=false, model=false, machine_learning=false`;
      lines.push(line);
      log(line);
    } catch (error) {
      fail(4, 'taste graph (seeded fixture plays)', error);
    }

    // Mini-player claim: route preview only; native shell, tray and shortcuts are unproven until Windows proof.
    log('Mini-player: route preview /mini-player available (shared backend state); native always-on-top shell, tray and global shortcuts unproven — blocked: needs Jatin on Windows. No always-on-top, tray or shortcut claim is made here.');

    if (wantScreenshots) {
      if (!reviewId) throw new Error('cannot capture research candidate screenshot: moat 3 did not queue a review');
      log('Demo screenshots:');
      const saved = await captureScreenshots(baseUrl, reviewId);
      log(`Screenshots saved: ${saved.length} files in docs/screenshots`);
    }

    if (failed) {
      log('DEMO FAILED: at least one moat claim is false.');
      process.exitCode = 1;
    } else {
      log('DEMO PASS: three moats and the taste graph proved on a copy of the demo library. Labels: moat 1 fixture, moat 2 live local analysis with synthetic calibration, moat 3 fixture stub, taste graph seeded fixture plays (not real history). Live model/live network: blocked: not run (offline demo). Mini-player: route preview only; native shell unproven (blocked: needs Jatin on Windows).');
    }
  } catch (error) {
    console.error(`FAIL demo setup: ${error?.stack || error}`);
    process.exitCode = 1;
  } finally {
    if (app) await app.close().catch(() => {});
    if (!keepTemp) fs.rmSync(workDir, { recursive: true, force: true });
    else log(`Kept temp copy at ${workDir}`);
  }
}

function librariesLength(library) {
  return library.tracks.length;
}

main();
