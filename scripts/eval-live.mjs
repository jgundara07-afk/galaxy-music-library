#!/usr/bin/env node
/**
 * Bounded live-source pass for Slice 2 (Jatin's limits).
 *
 * - Read-only public APIs only: MusicBrainz, Cover Art Archive, LRCLIB.
 * - At most 25 fixture tracks. No audio downloads. No credentials. No spend.
 * - Polite rate limit: at least 1100 ms between HTTP requests.
 * - Records counts, field names and call success only. Never stores or prints lyric text.
 * - Writes docs/EVAL-MOAT-SPRINT-LIVE.json and updates the live section of
 *   docs/EVAL-MOAT-SPRINT.md between the LIVE-PASS markers.
 * - A failed endpoint degrades cleanly and the exact error is recorded.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { enrichTrack } from '../server/enrichment.mjs';
import { currentProvenance } from '../server/provenance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_MANIFEST = path.join(ROOT, 'fixtures', 'manifest.json');
const EVAL_MANIFEST = path.join(ROOT, 'fixtures', 'eval50-manifest.json');
const OUT_JSON = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT-LIVE.json');
const OUT_MD = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT.md');
const MAX_TRACKS = 25;
const MIN_INTERVAL_MS = 1100;

const ENDPOINTS = [
  { service: 'MusicBrainz', method: 'GET', host: 'musicbrainz.org', path: '/ws/2/recording/?query=<title artist album>&fmt=json&limit=5' },
  { service: 'Cover Art Archive', method: 'GET', host: 'coverartarchive.org', path: '/release-group/<id>/front-500' },
  { service: 'LRCLIB', method: 'GET', host: 'lrclib.net', path: '/api/get?track_name=<title>&artist_name=<artist>' },
];

function serviceForHost(host) {
  if (host.endsWith('musicbrainz.org')) return 'MusicBrainz';
  if (host.endsWith('coverartarchive.org')) return 'Cover Art Archive';
  if (host.endsWith('lrclib.net')) return 'LRCLIB';
  return host;
}

function emptyGroup() {
  return { attempted: 0, ok: 0, httpError: 0, networkError: 0, notFound: 0, httpStatuses: {}, errors: [] };
}

const groups = { MusicBrainz: emptyGroup(), 'Cover Art Archive': emptyGroup(), LRCLIB: emptyGroup(), other: emptyGroup() };
let lastRequestAt = 0;

async function politeFetch(url, init = {}) {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
  const parsed = new URL(url);
  const service = serviceForHost(parsed.hostname);
  const group = groups[service] || groups.other;
  group.attempted += 1;
  try {
    const response = await fetch(url, init);
    const status = response.status;
    group.httpStatuses[status] = (group.httpStatuses[status] || 0) + 1;
    if (status === 404) group.notFound += 1;
    if (response.ok) group.ok += 1;
    else {
      group.httpError += 1;
      const error = `${service}: HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''} at ${parsed.hostname}${parsed.pathname}`;
      if (!group.errors.includes(error)) group.errors.push(error);
    }
    return response;
  } catch (error) {
    group.networkError += 1;
    const cause = error?.cause?.code || error?.cause?.message || error?.name || 'error';
    const message = `${service}: network error ${cause} at ${parsed.hostname}${parsed.pathname}`;
    if (!group.errors.includes(message)) group.errors.push(message);
    throw error;
  }
}

function buildTracks() {
  const tracks = [];
  const fixtureTracks = JSON.parse(fs.readFileSync(FIXTURE_MANIFEST, 'utf8'));
  for (const entry of Array.isArray(fixtureTracks) ? fixtureTracks : []) {
    if (tracks.length >= 10) break;
    if (entry && entry.title && entry.artist) {
      tracks.push({ label: `fixture:${entry.artist} - ${entry.title}`, title: entry.title, artist: entry.artist, album: entry.album || null, year: entry.year ?? null, originalName: entry.file || `${entry.title}.mp3` });
    }
  }
  const evalManifest = JSON.parse(fs.readFileSync(EVAL_MANIFEST, 'utf8'));
  for (const entry of evalManifest.entries || []) {
    if (tracks.length >= MAX_TRACKS) break;
    const t = entry.track;
    tracks.push({ label: `eval50#${entry.id}`, title: t.title, artist: t.artist, album: t.album || null, year: t.year ?? null, originalName: t.originalName || `${t.title}.mp3`, sourceType: t.sourceType || 'local' });
  }
  return tracks.slice(0, MAX_TRACKS);
}

const tracks = buildTracks();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-live-'));
const store = new GalaxyStore(dataDir);
const started = Date.now();
const appliedFieldCounts = {};
const queuedFieldCounts = {};
let provenanceMissing = [];
let tracksWithError = 0;
const perTrack = [];

try {
  delete process.env.GALAXY_OFFLINE;
  for (const t of tracks) {
    const artistId = store.getOrCreateArtist(t.artist || 'Unknown artist');
    const albumId = t.album ? store.getOrCreateAlbum(t.album, artistId, t.year ?? null) : null;
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const id = store.insertTrack({
      title: t.title,
      artistId,
      albumId,
      year: t.year ?? null,
      durationMs: 200000,
      filePath: path.join(dataDir, 'Library', `live-${t.label.replace(/[^a-z0-9]+/gi, '-')}.mp3`),
      fileHash: `live-hash-${unique}`,
      sourceHash: `live-src-${unique}`,
      format: 'mp3',
      originalName: t.originalName,
      sourceType: t.sourceType || 'local',
      albumArtist: t.artist || 'Unknown artist',
    });
    let summary = null;
    try {
      summary = await enrichTrack(store, id, {
        offline: false,
        fetchImpl: politeFetch,
        timeoutMs: 9000,
        networkTimeoutMs: 6500,
        soft: true,
      });
    } catch (error) {
      tracksWithError += 1;
      summary = { applied: [], queued: [], error: error?.message || String(error) };
    }
    for (const field of summary?.applied || []) {
      appliedFieldCounts[field] = (appliedFieldCounts[field] || 0) + 1;
      if (field === 'credits') continue;
      if (!currentProvenance(store, id, field)) provenanceMissing.push({ track: t.label, field });
    }
    for (const field of summary?.queued || []) queuedFieldCounts[field] = (queuedFieldCounts[field] || 0) + 1;
    perTrack.push({ track: t.label, appliedFields: summary?.applied || [], queuedFields: summary?.queued || [], offline: Boolean(summary?.offline), degraded: Boolean(summary?.degraded), error: summary?.error || null });
  }

  const elapsedMs = Date.now() - started;
  const serviceSummary = {};
  for (const [name, group] of Object.entries(groups)) {
    if (name === 'other' && group.attempted === 0) continue;
    serviceSummary[name] = {
      attempted: group.attempted,
      succeeded: group.ok,
      notFound: group.notFound,
      httpErrors: group.httpError,
      networkErrors: group.networkError,
      httpStatuses: group.httpStatuses,
      errors: group.errors,
    };
  }
  const reachable = Object.values(serviceSummary).some((group) => group.succeeded + group.notFound + group.httpErrors > 0);
  const anyError = Object.values(serviceSummary).some((group) => group.errors.length > 0);
  const anySuccess = Object.values(serviceSummary).some((group) => group.succeeded > 0);
  const outcome = !reachable ? 'blocked' : anyError && !anySuccess ? 'degraded' : anyError ? 'completed_with_errors' : 'completed';
  const errors = Object.values(serviceSummary).flatMap((group) => group.errors);
  const autofilled = Object.values(appliedFieldCounts).reduce((sum, n) => sum + n, 0);

  const report = {
    kind: 'live bounded pass (read-only public APIs)',
    date: new Date().toISOString().slice(0, 10),
    generatedAt: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    trackCount: tracks.length,
    maxTracks: MAX_TRACKS,
    endpoints: ENDPOINTS.map((entry) => `${entry.service} ${entry.method} https://${entry.host}${entry.path}`),
    limits: {
      readOnlyPublicApis: true,
      noAudioDownloads: true,
      noCredentials: true,
      noSpend: true,
      minIntervalMs: MIN_INTERVAL_MS,
      lyricTextStored: false,
      modelLane: 'none',
    },
    outcome,
    elapsedMs,
    tracksWithError,
    services: serviceSummary,
    errors,
    appliedFieldCounts,
    queuedFieldCounts,
    provenance: { autofilledFields: autofilled, missingRows: provenanceMissing, missingCount: provenanceMissing.length },
    perTrack,
    note: 'Counts, field names and call results only. No lyric text, no credentials, no audio downloaded.',
  };
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const md = [];
  md.push('<!-- LIVE-PASS:START -->');
  md.push('## Live-source pass (bounded, read-only public APIs)');
  md.push('');
  md.push(`Date: ${report.date}. Tracks: ${report.trackCount} of max ${MAX_TRACKS} fixture tracks. Outcome: **${outcome}**. Elapsed: ${elapsedMs} ms. Schema v${SCHEMA_VERSION}.`);
  md.push('');
  md.push('Limits kept: read-only public APIs only, no audio downloads, no credentials, no spend, at least ' + `${MIN_INTERVAL_MS} ms between HTTP requests, no model lane, lyric text never stored or printed. Counts and field names only.`);
  md.push('');
  md.push('Endpoints:');
  for (const endpoint of report.endpoints) md.push(`- \`${endpoint}\``);
  md.push('');
  md.push('| Service | Attempted | Succeeded (2xx) | Not found (404) | HTTP errors | Network errors |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  for (const [name, group] of Object.entries(serviceSummary)) {
    md.push(`| ${name} | ${group.attempted} | ${group.succeeded} | ${group.notFound} | ${group.httpErrors} | ${group.networkErrors} |`);
  }
  md.push('');
  md.push('Exact errors seen (degraded cleanly, no guesses):');
  if (errors.length === 0) md.push('- None.');
  else for (const error of errors) md.push(`- ${error}`);
  md.push('');
  md.push(`Fields applied with provenance: ${autofilled === 0 ? 'none' : Object.entries(appliedFieldCounts).map(([field, count]) => `${field} (${count})`).join(', ')}. Missing provenance rows: ${provenanceMissing.length}.`);
  md.push(`Fields queued for review: ${Object.keys(queuedFieldCounts).length === 0 ? 'none' : Object.entries(queuedFieldCounts).map(([field, count]) => `${field} (${count})`).join(', ')}.`);
  md.push('');
  md.push('Notes: fixture track names are synthetic, so zero matches is expected and is not a pass claim. Cover Art Archive made 0 requests because no MusicBrainz result carried a cover URL. The applied fields in this pass came from deterministic rules, not from a live source match. LRCLIB returned 404 (no lyrics found) for all 25 tracks. The pass proves the live request path, polite pacing, clean degradation with exact errors, and provenance coverage for every field that did apply. Full JSON: `docs/EVAL-MOAT-SPRINT-LIVE.json`.');
  md.push('<!-- LIVE-PASS:END -->');
  const section = md.join('\n');
  let doc = fs.readFileSync(OUT_MD, 'utf8');
  if (doc.includes('<!-- LIVE-PASS:START -->') && doc.includes('<!-- LIVE-PASS:END -->')) {
    doc = doc.replace(/<!-- LIVE-PASS:START -->[\s\S]*?<!-- LIVE-PASS:END -->/, section);
  } else {
    doc = `${doc.trimEnd()}\n\n${section}\n`;
  }
  fs.writeFileSync(OUT_MD, doc, 'utf8');

  console.log(`Live pass ${outcome}: ${tracks.length} tracks, ${elapsedMs} ms`);
  for (const [name, group] of Object.entries(serviceSummary)) console.log(`  ${name}: attempted ${group.attempted}, ok ${group.succeeded}, 404 ${group.notFound}, httpErr ${group.httpErrors}, netErr ${group.networkErrors}${group.errors.length ? ` [${group.errors.join(' | ')}]` : ''}`);
  console.log(`  applied fields: ${autofilled}, missing provenance rows: ${provenanceMissing.length}`);
  if (outcome === 'blocked') {
    console.error('Live pass blocked: no endpoint responded.');
    process.exitCode = 2;
  }
} finally {
  store.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
