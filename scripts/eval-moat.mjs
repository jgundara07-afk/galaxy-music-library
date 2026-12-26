#!/usr/bin/env node
/**
 * Metadata eval50 runner (spec 7.1). Reads fixtures/eval50-manifest.json,
 * runs the real enrichment pipeline against fixture official-source data
 * (labeled fixture, not live network, no model), and writes
 * docs/EVAL-MOAT-SPRINT.json plus docs/EVAL-MOAT-SPRINT.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { enrichTrack } from '../server/enrichment.mjs';
import { currentProvenance } from '../server/provenance.mjs';
import { detectDuplicates, normalizeKey, normalizePersonKey } from '../server/rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'fixtures', 'eval50-manifest.json');
const OUT_JSON = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT.json');
const OUT_MD = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT.md');

const TARGETS = {
  titleArtist: 98,
  displayYear: 95,
  version: 90,
  producerRecall: 80,
  fabricated: 0,
  reviewRateMax: 25,
  provenanceCoverage: 100,
};

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const manifestHash = crypto.createHash('sha256').update(JSON.stringify(manifest.entries)).digest('hex');

function fixtureSources(entry) {
  const src = entry.sources || {};
  const citationBase = { sourceType: 'musicbrainz', source: 'MusicBrainz', url: manifest.mbUrl, quote: 'MusicBrainz recording data', evidenceTier: 'structured', confidence: 92, retrievedAt: '2026-12-26T10:00:00.000Z' };
  return {
    kind: 'fixture',
    offline: !src.musicbrainz && src.musicbrainz !== undefined ? false : false,
    label: 'fixture official sources (labeled, not live network)',
    async musicbrainz() {
      if (!src.musicbrainz) return { ok: true, recordings: [] };
      return { citation: citationBase, ...src.musicbrainz };
    },
    async fetchCover() {
      if (!src.coverBytes) return null;
      // 1x1 transparent PNG fixture bytes.
      return { buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), contentType: 'image/png' };
    },
    async fetchLyrics() {
      if (src.lyrics) return { ok: true, status: 'ok', syncedLyrics: src.lyrics.synced || null, plainLyrics: src.lyrics.plain || null };
      return { ok: true, status: 'not_found' };
    },
  };
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-eval50-'));
const store = new GalaxyStore(dataDir);
const started = Date.now();
const recordById = new Map();
const results = [];
const failures = [];
const appliedFieldsTotal = { count: 0, withProvenance: 0, missing: [] };
let queuedFieldCount = 0;
let evaluatedFieldCount = 0;

try {
  for (const entry of manifest.entries) {
    const t = entry.track;
    const artistId = store.getOrCreateArtist(t.artist || 'Unknown artist');
    const albumId = t.album ? store.getOrCreateAlbum(t.album, artistId, t.year ?? null) : null;
    const durationMs = t.durationMs || 200000;
    const id = store.insertTrack({
      title: t.title,
      artistId,
      albumId,
      year: t.year ?? null,
      genre: t.genre ?? null,
      durationMs,
      filePath: path.join(dataDir, 'Library', `eval-${entry.id}.mp3`),
      fileHash: t.fileHash || `eval-hash-${entry.id}`,
      sourceHash: t.sourceHash || `eval-src-${entry.id}`,
      format: 'mp3',
      originalName: t.originalName,
      sourceType: t.sourceType || 'local',
      albumArtist: t.artist || 'Unknown artist',
    });
    if (t.musicbrainzRecordingId) store.db.prepare('UPDATE tracks SET musicbrainz_recording_id = ? WHERE id = ?').run(t.musicbrainzRecordingId, id);
    recordById.set(entry.id, id);
  }

  for (const entry of manifest.entries) {
    const trackId = recordById.get(entry.id);
    const summary = await enrichTrack(store, trackId, { sources: fixtureSources(entry), offline: false });
    const track = store.getTrack(trackId);
    const row = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(trackId);
    const credits = store.db.prepare('SELECT person_name, role FROM track_credits WHERE track_id = ?').all(trackId);
    const samples = store.db.prepare('SELECT * FROM track_samples WHERE track_id = ?').all(trackId);
    const exp = entry.expected;
    const applied = summary?.applied || [];
    const queued = summary?.queued || [];
    queuedFieldCount += queued.length;
    evaluatedFieldCount += 6;

    // Provenance coverage: every autofilled field must have an applied provenance row.
    for (const field of applied) {
      appliedFieldsTotal.count += 1;
      if (currentProvenance(store, trackId, field)) appliedFieldsTotal.withProvenance += 1;
      else appliedFieldsTotal.missing.push({ id: entry.id, field });
    }

    const checks = {
      title: normalizeKey(track.title) === normalizeKey(exp.title),
      artist: normalizePersonKey(track.artist) === normalizePersonKey(exp.artist),
      displayYear: (track.year ?? null) === (exp.displayYear ?? null),
      version: (row.version_type || 'unknown') === (exp.versionType || 'studio'),
    };
    const extra = {};
    if (exp.album !== undefined) extra.album = normalizeKey(track.album || '') === normalizeKey(exp.album || '');
    if (exp.releaseStatus !== undefined) extra.releaseStatus = (row.release_status || 'unknown') === exp.releaseStatus;
    if (exp.explicit !== undefined) extra.explicit = row.explicit == null ? false : Boolean(row.explicit) === exp.explicit;
    if (exp.era !== undefined) extra.era = (row.era || null) === exp.era;

    // Producer recall and credit fabrication.
    const producerCredits = credits.filter((c) => c.role === 'producer').map((c) => normalizePersonKey(c.person_name));
    const featuredCredits = credits.filter((c) => c.role === 'featured_artist').map((c) => normalizePersonKey(c.person_name));
    const expectedProducers = (exp.producers || []).map(normalizePersonKey);
    const expectedFeatured = (exp.featured || []).map(normalizePersonKey);
    const producersFound = exp.producers ? expectedProducers.filter((name) => producerCredits.includes(name)) : null;
    const producersFabricated = exp.producers ? producerCredits.filter((name) => !expectedProducers.includes(name)) : producerCredits;
    const featuredFabricated = featuredCredits.filter((name) => !expectedFeatured.includes(name));
    const unexpectedFeatured = exp.featured ? [] : featuredCredits;
    const fabricated = [];
    for (const field of exp.unknown || []) {
      let value = null;
      if (field === 'album') value = track.album;
      else if (field === 'displayYear') value = track.year;
      else if (field === 'cover') value = row.cover_file;
      else if (field === 'genre') value = row.genre;
      else if (field === 'releaseStatus') value = row.release_status === 'unknown' ? null : row.release_status;
      else if (field === 'era') value = row.era;
      else if (field === 'samples') value = samples.length > 0 ? samples.length : null;
      else if (field === 'lyrics') value = row.lyrics_plain || row.lyrics_synced;
      if (value != null && value !== '' && value !== 0) fabricated.push({ field, value });
    }
    if (producersFabricated.length > 0) fabricated.push({ field: 'producer_credits', value: producersFabricated });
    if (featuredFabricated.length > 0) fabricated.push({ field: 'featured_credits', value: featuredFabricated });
    if (exp.cover === true && !row.cover_file) checks.cover = false;
    if (exp.cover === false && row.cover_file) fabricated.push({ field: 'cover', value: row.cover_file });

    for (const [field, ok] of Object.entries(checks)) {
      if (!ok) failures.push({ id: entry.id, category: entry.category, field, expected: exp[field] ?? exp.displayYear, actual: field === 'displayYear' ? track.year ?? null : field === 'title' ? track.title : field === 'artist' ? track.artist : field === 'version' ? row.version_type : null, note: exp.review || null });
    }
    for (const [field, ok] of Object.entries(extra)) {
      if (!ok) failures.push({ id: entry.id, category: entry.category, field, expected: exp[field], actual: field === 'album' ? track.album : field === 'releaseStatus' ? row.release_status : field === 'explicit' ? row.explicit : row.era, note: exp.review || null });
    }
    if (exp.producers && producersFound.length !== expectedProducers.length) {
      failures.push({ id: entry.id, category: entry.category, field: 'producer_recall', expected: exp.producers, actual: credits.filter((c) => c.role === 'producer').map((c) => c.person_name) });
    }
    results.push({
      id: entry.id,
      category: entry.category,
      trackId,
      checks,
      extraChecks: extra,
      applied,
      queued,
      rejected: summary?.rejected || 0,
      producers: { expected: exp.producers || [], found: producersFound, fabricated: producersFabricated },
      fabricated,
      expectedReview: exp.review || null,
      final: { title: track.title, artist: track.artist, album: track.album, year: track.year, versionType: row.version_type, releaseStatus: row.release_status, explicit: row.explicit, era: row.era },
    });
  }

  // Duplicate detection.
  const dupInput = manifest.entries.map((entry) => {
    const row = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(recordById.get(entry.id));
    return {
      id: entry.id,
      title: row.title,
      artist: store.getTrack(Number(row.id)).artist,
      durationMs: Number(row.duration_ms),
      fileHash: row.file_hash,
      sourceHash: row.source_hash,
      musicbrainzRecordingId: row.musicbrainz_recording_id,
      chromaprintFingerprint: row.chromaprint_fingerprint,
      acoustid: row.acoustid,
    };
  });
  const detected = detectDuplicates(dupInput);
  const duplicateResults = (manifest.expectedDuplicates || []).map((expected) => {
    const found = detected.find((group) => group.kind === expected.kind && expected.pair.every((id) => group.trackIds.includes(id)));
    return { ...expected, found: Boolean(found), detectedRelation: found?.relation || null };
  });
  const falseDuplicates = detected.filter((group) => {
    if (manifest.expectedDuplicates.some((expected) => expected.kind === group.kind && expected.pair.every((id) => group.trackIds.includes(id)))) return false;
    // Any group containing track 33 (the live version) is a false duplicate.
    return group.trackIds.includes(33);
  });

  const byCategory = {};
  for (const entry of results) {
    if (!byCategory[entry.category]) byCategory[entry.category] = { count: 0, title: 0, artist: 0, displayYear: 0, version: 0, failures: 0 };
    const bucket = byCategory[entry.category];
    bucket.count += 1;
    for (const field of ['title', 'artist', 'displayYear', 'version']) if (entry.checks[field]) bucket[field] += 1;
    if (failures.some((f) => f.id === entry.id)) bucket.failures += 1;
  }

  const pct = (num, den) => (den === 0 ? 0 : Math.round((num / den) * 1000) / 10);
  const total = results.length;
  const titleOk = results.filter((r) => r.checks.title).length;
  const artistOk = results.filter((r) => r.checks.artist).length;
  const yearOk = results.filter((r) => r.checks.displayYear).length;
  const versionOk = results.filter((r) => r.checks.version).length;
  const withProducerSource = results.filter((r) => r.producers.expected.length > 0);
  const producerExpected = withProducerSource.reduce((sum, r) => sum + r.producers.expected.length, 0);
  const producerFound = withProducerSource.reduce((sum, r) => sum + (r.producers.found?.length || 0), 0);
  const fabricatedCount = results.reduce((sum, r) => sum + r.fabricated.length, 0);
  const duplicateCorrect = duplicateResults.filter((d) => d.found).length;
  const reviewRate = pct(queuedFieldCount, evaluatedFieldCount);
  const provenanceCoverage = pct(appliedFieldsTotal.withProvenance, appliedFieldsTotal.count);
  const elapsedMs = Date.now() - started;

  const summary = {
    eval: manifest.name,
    generatedAt: new Date().toISOString(),
    manifestExpectedRecordedAt: manifest.recordedAt,
    manifestSha256: manifestHash,
    schemaVersion: SCHEMA_VERSION,
    modelLane: 'none (deterministic rules + fixture official sources; no model, no live network)',
    costCents: 0,
    elapsedMs,
    trackCount: total,
    metrics: {
      titleAccuracy: { correct: titleOk, total, pct: pct(titleOk, total), target: TARGETS.titleArtist },
      artistAccuracy: { correct: artistOk, total, pct: pct(artistOk, total), target: TARGETS.titleArtist },
      titleArtistAccuracy: { correct: titleOk + artistOk, total: total * 2, pct: pct(titleOk + artistOk, total * 2), target: TARGETS.titleArtist },
      displayYearAccuracy: { correct: yearOk, total, pct: pct(yearOk, total), target: TARGETS.displayYear },
      versionAccuracy: { correct: versionOk, total, pct: pct(versionOk, total), target: TARGETS.version },
      producerRecall: { found: producerFound, expected: producerExpected, pct: pct(producerFound, producerExpected), target: TARGETS.producerRecall, tracksWithProducerSource: withProducerSource.length },
      fabricatedFields: { count: fabricatedCount, target: TARGETS.fabricated },
      reviewRate: { queuedFields: queuedFieldCount, evaluatedFields: evaluatedFieldCount, pct: reviewRate, targetMax: TARGETS.reviewRateMax },
      provenanceCoverage: { autofilledFields: appliedFieldsTotal.count, withAppliedProvenance: appliedFieldsTotal.withProvenance, pct: provenanceCoverage, target: TARGETS.provenanceCoverage, missing: appliedFieldsTotal.missing },
      duplicateDetection: { correct: duplicateCorrect, expected: duplicateResults.length, pct: pct(duplicateCorrect, duplicateResults.length), falseDuplicates: falseDuplicates.length },
    },
    deltas: [],
    byCategory,
    duplicateResults,
    falseDuplicates,
    failures,
    perTrack: results,
  };
  const checkDelta = (name, actual, target, op) => {
    const pass = op === 'max' ? actual <= target : actual >= target;
    summary.deltas.push({ metric: name, actual, target, operator: op === 'max' ? '<=' : '>=', pass, delta: Math.round((actual - target) * 10) / 10 });
  };
  checkDelta('titleArtistAccuracy %', summary.metrics.titleArtistAccuracy.pct, TARGETS.titleArtist, 'min');
  checkDelta('displayYearAccuracy %', summary.metrics.displayYearAccuracy.pct, TARGETS.displayYear, 'min');
  checkDelta('versionAccuracy %', summary.metrics.versionAccuracy.pct, TARGETS.version, 'min');
  checkDelta('producerRecall %', summary.metrics.producerRecall.pct, TARGETS.producerRecall, 'min');
  checkDelta('fabricatedFields', fabricatedCount, TARGETS.fabricated, 'max');
  checkDelta('reviewRate %', reviewRate, TARGETS.reviewRateMax, 'max');
  checkDelta('provenanceCoverage %', provenanceCoverage, TARGETS.provenanceCoverage, 'min');

  fs.writeFileSync(OUT_JSON, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  const md = [];
  md.push('# Galaxy Metadata Eval50 Report (first run, Slice 2)');
  md.push('');
  md.push(`Generated: ${summary.generatedAt}. Schema v${SCHEMA_VERSION}. Manifest expected values recorded: ${manifest.recordedAt}. Manifest SHA-256: \`${manifestHash}\`.`);
  md.push('');
  md.push('Source data in this run is **fixture official-source data** stored in `fixtures/eval50-manifest.json` (labeled fixture, not live network). The model lane is **none**: deterministic rules plus structured official fixtures only. Cost: 0 cents. Elapsed: ' + `${elapsedMs} ms.`);
  md.push('');
  md.push('## Targets vs actual (honest deltas)');
  md.push('');
  md.push('| Metric | Actual | Target | Delta | Result |');
  md.push('| --- | --- | --- | --- | --- |');
  for (const delta of summary.deltas) {
    md.push(`| ${delta.metric} | ${delta.actual} | ${delta.operator} ${delta.target} | ${delta.delta > 0 ? '+' : ''}${delta.delta} | ${delta.pass ? 'PASS' : 'MISS'} |`);
  }
  md.push('');
  md.push('## Per category accuracy');
  md.push('');
  md.push('| Category | Tracks | Title | Artist | Display year | Version | Tracks with any failure |');
  md.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const [category, bucket] of Object.entries(byCategory)) {
    md.push(`| ${category} | ${bucket.count} | ${bucket.title}/${bucket.count} | ${bucket.artist}/${bucket.count} | ${bucket.displayYear}/${bucket.count} | ${bucket.version}/${bucket.count} | ${bucket.failures} |`);
  }
  md.push('');
  md.push('## Other measured checks');
  md.push('');
  md.push(`- Duplicate detection: ${duplicateCorrect}/${duplicateResults.length} expected pairs found; false duplicates on the live-version control: ${falseDuplicates.length}.`);
  md.push(`- Provenance coverage: ${appliedFieldsTotal.withProvenance}/${appliedFieldsTotal.count} autofilled fields have an applied provenance row (${provenanceCoverage}%).`);
  md.push(`- Fabricated fields: ${fabricatedCount}.`);
  md.push(`- Review rate: ${queuedFieldCount} queued fields out of ${evaluatedFieldCount} evaluated fields (${reviewRate}%). Evaluated fields = 6 per track (title, artist, album, display year, version, release status).`);
  md.push('');
  md.push('## Failures');
  md.push('');
  if (failures.length === 0) md.push('None.');
  else {
    md.push('| # | Category | Field | Expected | Actual | Note |');
    md.push('| --- | --- | --- | --- | --- | --- |');
    for (const failure of failures) {
      md.push(`| ${failure.id} | ${failure.category} | ${failure.field} | ${JSON.stringify(failure.expected)} | ${JSON.stringify(failure.actual)} | ${failure.note || ''} |`);
    }
  }
  md.push('');
  md.push('## Honest limits');
  md.push('');
  md.push('- This run uses fixture official-source responses, not the live MusicBrainz/Cover Art Archive/LRCLIB network.');
  md.push('- Wrong embedded year entries with a gap over one year are queued for review with both citations and keep the old year until a human accepts. That is counted as a display-year miss in the table above.');
  md.push('- Credits and samples display and edit are delivered in track detail with user provenance, edit, delete and revert. Credits from embedded text also carry a provenance row. The explain drawer, completeness bar, review queue citations, Settings enrichment run and live-source pass are covered by E2E and screenshots.');
  md.push('- JSON data: `docs/EVAL-MOAT-SPRINT.json`.');
  let liveBlock = '';
  try {
    const previous = fs.existsSync(OUT_MD) ? fs.readFileSync(OUT_MD, 'utf8') : '';
    for (const pattern of [/<!-- LIVE-PASS:START -->[\s\S]*?<!-- LIVE-PASS:END -->/, /<!-- LIVE-REAL:START -->[\s\S]*?<!-- LIVE-REAL:END -->/]) {
      const match = pattern.exec(previous);
      if (match) liveBlock += `\n\n${match[0]}`;
    }
  } catch {
    liveBlock = '';
  }
  fs.writeFileSync(OUT_MD, `${md.join('\n')}\n${liveBlock}\n`, 'utf8');

  console.log(`Eval50 complete: ${elapsedMs} ms`);
  console.log(`title ${titleOk}/${total}, artist ${artistOk}/${total}, displayYear ${yearOk}/${total}, version ${versionOk}/${total}`);
  console.log(`producer recall ${producerFound}/${producerExpected}, fabricated ${fabricatedCount}, review rate ${reviewRate}%, provenance ${appliedFieldsTotal.withProvenance}/${appliedFieldsTotal.count}`);
  console.log(`duplicates ${duplicateCorrect}/${duplicateResults.length}, false duplicates ${falseDuplicates.length}, failures ${failures.length}`);
  for (const delta of summary.deltas) console.log(`  ${delta.pass ? 'PASS' : 'MISS'} ${delta.metric}: actual ${delta.actual} vs ${delta.operator} ${delta.target} (delta ${delta.delta})`);
} finally {
  store.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
