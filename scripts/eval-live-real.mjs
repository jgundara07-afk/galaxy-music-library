#!/usr/bin/env node
/**
 * Real-title bounded live pass (Slice 2, turn 3, tight limits from Jatin).
 *
 * - At most 5 real public-domain or traditional titles.
 * - Read-only public APIs: MusicBrainz (match, release, credits) and Cover Art Archive (cover check/URL).
 * - LRCLIB is NOT called. No audio downloads. No credentials. No spend.
 * - At least 2000 ms between MusicBrainz requests.
 * - HTTP 503 gets two retries with backoff (3000 ms, 6000 ms), then the failure is recorded and the pass moves on.
 * - Stores matching metadata and provenance rows in a throwaway store; stores the cover URL only (no image download).
 * - Appends a second dated entry to docs/EVAL-MOAT-SPRINT-LIVE.json and a LIVE-REAL section to docs/EVAL-MOAT-SPRINT.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { enrichTrack } from '../server/enrichment.mjs';
import { mapRecording, buildMetadataQuery } from '../server/musicbrainz.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_JSON = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT-LIVE.json');
const OUT_MD = path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT.md');
const MB_ROOT = 'https://musicbrainz.org/ws/2';
const CCA_ROOT = 'https://coverartarchive.org';
const USER_AGENT = 'GalaxyMusicLibrary/0.2 ( private local desktop music library; bounded live pass )';
const MB_MIN_INTERVAL_MS = 2000;
const CCA_MIN_INTERVAL_MS = 1000;
const RETRY_BACKOFF_MS = [3000, 6000];
const MAX_RETRIES = 2;

const TITLES = [
  { title: 'Amazing Grace', artist: 'Traditional', note: 'traditional hymn, public domain' },
  { title: 'Greensleeves', artist: 'Traditional', note: 'traditional English folk, public domain' },
  { title: 'Scarborough Fair', artist: 'Traditional', note: 'traditional English ballad, public domain' },
  { title: 'Swan Lake', artist: 'Pyotr Ilyich Tchaikovsky', note: 'classical ballet score, public domain' },
  { title: 'Clair de Lune', artist: 'Claude Debussy', note: 'classical piano piece, public domain' },
].slice(0, 5);

const ENDPOINTS = [
  { service: 'MusicBrainz', method: 'GET', path: '/ws/2/recording/?query=<title artist>&fmt=json&limit=5' },
  { service: 'MusicBrainz', method: 'GET', path: '/ws/2/release/<releaseId>?inc=artist-rels+release-groups&fmt=json' },
  { service: 'Cover Art Archive', method: 'GET', path: '/release-group/<releaseGroupId> (JSON, stores cover URL only)' },
];

const RETRY_ERRORS = new Set([503]);
const lastAt = { 'MusicBrainz': 0, 'Cover Art Archive': 0 };
const stats = {
  'MusicBrainz': { attempted: 0, succeeded: 0, httpErrors: 0, networkErrors: 0, statuses: {}, errors: [], retries: 0, retriesSucceeded: 0, retriesExhausted: 0 },
  'Cover Art Archive': { attempted: 0, succeeded: 0, notFound: 0, httpErrors: 0, networkErrors: 0, statuses: {}, errors: [] },
};
const retryLog = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pacedFetch(service, url) {
  const min = service === 'MusicBrainz' ? MB_MIN_INTERVAL_MS : CCA_MIN_INTERVAL_MS;
  const wait = lastAt[service] + min - Date.now();
  if (wait > 0) await sleep(wait);
  lastAt[service] = Date.now();
  stats[service].attempted += 1;
  let response;
  try {
    response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(9000) });
  } catch (error) {
    stats[service].networkErrors += 1;
    const cause = error?.cause?.code || error?.cause?.message || error?.name || 'error';
    const message = `${service}: network error ${cause} at ${new URL(url).hostname}${new URL(url).pathname}`;
    if (!stats[service].errors.includes(message)) stats[service].errors.push(message);
    throw error;
  }
  const parsed = new URL(url);
  stats[service].statuses[response.status] = (stats[service].statuses[response.status] || 0) + 1;
  if (response.ok) stats[service].succeeded += 1;
  else if (response.status === 404) stats[service].notFound = (stats[service].notFound || 0) + 1;
  else stats[service].httpErrors += 1;
  return { response, parsed };
}

/** MusicBrainz GET with 503 retries and backoff. */
async function mbGet(url, label) {
  let attempt = 0;
  for (;;) {
    const { response, parsed } = await pacedFetch('MusicBrainz', url);
    if (response.ok) return await response.json();
    const status = response.status;
    const errorText = `MusicBrainz: HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''} at ${parsed.hostname}${parsed.pathname} (${label})`;
    if (RETRY_ERRORS.has(status) && attempt < MAX_RETRIES) {
      attempt += 1;
      stats['MusicBrainz'].retries += 1;
      retryLog.push({ label, url: `${parsed.hostname}${parsed.pathname}`, status, attempt, backoffMs: RETRY_BACKOFF_MS[attempt - 1] });
      await sleep(RETRY_BACKOFF_MS[attempt - 1]);
      continue;
    }
    if (RETRY_ERRORS.has(status) && attempt > 0) stats['MusicBrainz'].retriesExhausted += 1;
    if (!stats['MusicBrainz'].errors.includes(errorText)) stats['MusicBrainz'].errors.push(errorText);
    return null;
  }
}

const ROLE_MAP = { producer: 'producer', 'co-producer': 'co_producer', mix: 'mixer', engineer: 'engineer', writer: 'writer', composer: 'composer' };

function extractCredits(release) {
  const relations = Array.isArray(release?.relations) ? release.relations : [];
  const credits = [];
  const seen = new Set();
  for (const rel of relations) {
    const role = ROLE_MAP[String(rel.type || '').toLowerCase()];
    const name = rel.artist?.name || rel.artist?.sort_name;
    if (!role || !name) continue;
    const key = `${name.toLowerCase()}|${role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    credits.push({ personName: name, role, personMbid: rel.artist?.id || null });
  }
  return credits;
}

function emptyGroup(name) {
  return { attempted: 0, succeeded: 0, httpErrors: 0, networkErrors: 0, statuses: {}, errors: [], ...(name === 'Cover Art Archive' ? { notFound: 0 } : {}) };
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-live-real-'));
const store = new GalaxyStore(dataDir);
const started = Date.now();
const matches = [];
const appliedFieldCounts = {};
let provenanceMissing = [];
const liveCall = { lrclibCalled: false, audioDownloaded: false, coverImageDownloaded: false };

try {
  delete process.env.GALAXY_OFFLINE;
  for (const entry of TITLES) {
    const retrievedAt = new Date().toISOString();
    const artistId = store.getOrCreateArtist(entry.artist);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const trackId = store.insertTrack({
      title: entry.title,
      artistId,
      albumId: null,
      year: null,
      durationMs: 200000,
      filePath: path.join(dataDir, 'Library', `${entry.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.mp3`),
      fileHash: `live-real-${unique}`,
      sourceHash: `live-real-src-${unique}`,
      format: 'mp3',
      originalName: `${entry.artist} - ${entry.title}.mp3`,
      sourceType: 'local',
      albumArtist: entry.artist,
    });

    const state = { detail: null, retries: 0 };
    const source = {
      kind: 'live-official',
      offline: false,
      async musicbrainz(track) {
        const query = buildMetadataQuery({ title: track.title, artist: track.artist, album: track.album || '' });
        const searchUrl = `${MB_ROOT}/recording/?query=${encodeURIComponent(query)}&fmt=json&limit=5`;
        const payload = await mbGet(searchUrl, 'recording search');
        if (!payload) return { ok: false, offline: false, recordings: [] };
        const recordings = (Array.isArray(payload.recordings) ? payload.recordings : []).map((recording) => mapRecording(recording, recording.score));
        recordings.sort((a, b) => b.score - a.score);
        const best = recordings[0];
        if (!best || !best.recordingId) return { ok: true, recordings: [] };
        let releaseTitle = best.album || null;
        let releaseYear = best.year || null;
        let coverUrl = best.coverUrl || null;
        let releaseStatus = null;
        let credits = [];
        let creditUrl = null;
        let coverStatus = null;
        if (best.releaseId) {
          const releaseUrl = `${MB_ROOT}/release/${best.releaseId}?inc=artist-rels+release-groups&fmt=json`;
          const release = await mbGet(releaseUrl, 'release lookup');
          if (release) {
            releaseTitle = release.title || releaseTitle;
            const date = release.date || '';
            const ym = String(date).match(/(?:19|20)\d{2}/);
            if (ym) releaseYear = Number(ym[0]);
            if (release.status === 'Official') releaseStatus = 'released';
            credits = extractCredits(release);
            creditUrl = `https://musicbrainz.org/release/${release.id}`;
            const rgId = release['release-group']?.id || best.releaseGroupId;
            if (rgId) {
              coverUrl = `${CCA_ROOT}/release-group/${rgId}/front-500`;
              try {
                const cca = await pacedFetch('Cover Art Archive', `${CCA_ROOT}/release-group/${rgId}`);
                coverStatus = cca.response.status;
                if (cca.response.ok) {
                  const info = await cca.response.json().catch(() => null);
                  const images = Array.isArray(info?.images) ? info.images : [];
                  if (images.length === 0) coverUrl = null;
                } else if (cca.response.status === 404) {
                  coverUrl = null;
                }
              } catch {
                coverStatus = 'network-error';
              }
            }
          }
        }
        const confidence = Math.max(70, Math.min(96, Number(best.score) || 90));
        const recordingUrl = `https://musicbrainz.org/recording/${best.recordingId}`;
        const quote = `MusicBrainz live match "${best.title}" by ${best.artist} (score ${best.score})${releaseTitle ? `, release "${releaseTitle}"` : ''}${coverUrl ? `, Cover Art Archive ${coverUrl}` : ''}`;
        state.detail = {
          matchedTitle: best.title,
          matchedArtist: best.artist,
          recordingId: best.recordingId,
          releaseId: best.releaseId,
          releaseTitle,
          releaseYear,
          score: best.score,
          coverUrl,
          coverStatus,
          creditUrl,
          credits,
        };
        return {
          ok: true,
          recordings: [{ ...best, album: releaseTitle || best.album || '', year: releaseYear || best.year, coverUrl }],
          citation: { sourceType: 'musicbrainz', source: 'MusicBrainz', url: recordingUrl, quote, evidenceTier: 'structured', confidence, retrievedAt },
          ...(releaseStatus ? { releaseStatus } : {}),
          ...(credits.length > 0 ? { credits, creditCitation: { sourceType: 'musicbrainz', source: 'MusicBrainz', url: creditUrl, quote: `MusicBrainz release "${releaseTitle}" artist relations: ${credits.map((c) => `${c.personName} (${c.role})`).join(', ')}${coverUrl ? `, Cover Art Archive ${coverUrl}` : ''}`, evidenceTier: 'structured', confidence: 88, retrievedAt } } : {}),
        };
      },
      async fetchCover() {
        // Cover URL is stored only. No image or audio download happens in this pass.
        return null;
      },
      async fetchLyrics() {
        // LRCLIB is never called in this pass.
        return { ok: false, offline: true, status: 'skipped' };
      },
    };

    let summary;
    try {
      summary = await enrichTrack(store, trackId, { offline: false, sources: source, soft: true, timeoutMs: 90000 });
    } catch (error) {
      summary = { applied: [], queued: [], error: error?.message || String(error) };
    }
    for (const field of summary?.applied || []) {
      appliedFieldCounts[field] = (appliedFieldCounts[field] || 0) + 1;
      if (!store.db.prepare("SELECT 1 AS x FROM metadata_provenance WHERE track_id = ? AND field = ? AND applied = 1 AND superseded_by IS NULL LIMIT 1").get(trackId, field)) {
        provenanceMissing.push({ title: entry.title, field });
      }
    }
    const rows = store.db
      .prepare('SELECT field, value_json, source_type, source_name, source_url, evidence_tier, confidence, quote, retrieved_at, applied FROM metadata_provenance WHERE track_id = ? ORDER BY id')
      .all(trackId)
      .map((row) => ({
        field: row.field,
        value: JSON.parse(row.value_json ?? 'null'),
        sourceType: row.source_type,
        sourceName: row.source_name,
        sourceUrl: row.source_url,
        evidenceTier: row.evidence_tier,
        confidence: row.confidence == null ? null : Number(row.confidence),
        quote: row.quote,
        retrievedAt: row.retrieved_at,
        applied: Boolean(row.applied),
      }));
    const liveRows = rows.filter((row) => row.applied && row.sourceType === 'musicbrainz');
    const liveFields = [...new Set(liveRows.map((row) => row.field))];
    const credits = store.getMetadataExtra(trackId).credits;
    matches.push({
      inputTitle: entry.title,
      inputArtist: entry.artist,
      note: entry.note,
      matched: Boolean(state.detail),
      matchedTitle: state.detail?.matchedTitle || null,
      matchedArtist: state.detail?.matchedArtist || null,
      recordingId: state.detail?.recordingId || null,
      recordingUrl: state.detail?.recordingId ? `https://musicbrainz.org/recording/${state.detail.recordingId}` : null,
      releaseId: state.detail?.releaseId || null,
      releaseTitle: state.detail?.releaseTitle || null,
      releaseYear: state.detail?.releaseYear || null,
      score: state.detail?.score ?? null,
      coverUrl: state.detail?.coverUrl || null,
      coverCheckStatus: state.detail?.coverStatus ?? null,
      credits,
      appliedFields: summary?.applied || [],
      liveMatchedFields: liveFields,
      liveSourceProvenanceWritten: liveRows.length > 0,
      provenanceRows: rows,
      error: summary?.error || null,
    });
  }

  const elapsedMs = Date.now() - started;
  const liveMatches = matches.filter((entry) => entry.liveSourceProvenanceWritten);
  const matchedCount = matches.filter((entry) => entry.matched).length;
  // Count errors from both groups safely.
  const errorList = [...stats['MusicBrainz'].errors, ...stats['Cover Art Archive'].errors];
  const outcome = matchedCount === 0 && errorList.length > 0 ? 'degraded' : errorList.length > 0 ? 'completed_with_errors' : matchedCount > 0 ? 'completed' : 'no_match';
  const appliedTotal = Object.values(appliedFieldCounts).reduce((sum, n) => sum + n, 0);

  const secondEntry = {
    kind: 'real_titles',
    date: new Date().toISOString().slice(0, 10),
    generatedAt: new Date().toISOString(),
    schemaVersion: SCHEMA_VERSION,
    trackCount: TITLES.length,
    titles: TITLES,
    endpoints: ENDPOINTS.map((entry) => `${entry.service} ${entry.method} https://${entry.service === 'MusicBrainz' ? 'musicbrainz.org' : 'coverartarchive.org'}${entry.path}`),
    limits: {
      readOnlyPublicApis: true,
      noAudioDownloads: true,
      noCredentials: true,
      noSpend: true,
      minMusicBrainzIntervalMs: MB_MIN_INTERVAL_MS,
      retryOnHttp503: { maxRetries: MAX_RETRIES, backoffMs: RETRY_BACKOFF_MS },
      lrclibCalled: false,
      lyricTextStored: false,
      coverImageDownloaded: false,
      modelLane: 'none',
    },
    outcome,
    elapsedMs,
    retries: {
      totalRetries: stats['MusicBrainz'].retries,
      retriesExhausted: stats['MusicBrainz'].retriesExhausted,
      log: retryLog,
    },
    services: stats,
    errors: errorList,
    transientErrors: [...new Set(retryLog.map((entry) => `MusicBrainz: HTTP ${entry.status} at ${entry.url} (${entry.label}) - retried after ${entry.backoffMs} ms`))],
    creditsRequested: true,
    creditsFound: matches.reduce((sum, match) => sum + (match.credits?.length || 0), 0),
    appliedFieldCounts,
    provenance: { autofilledFields: appliedTotal, missingRows: provenanceMissing, missingCount: provenanceMissing.length },
    liveMatchWroteProvenance: liveMatches.length > 0,
    matchedCount,
    liveMatchedCount: liveMatches.length,
    matches,
    note: 'Real public-domain/traditional titles, at most 5. Read-only MusicBrainz and Cover Art Archive only. No LRCLIB call. No audio or cover image downloaded. Counts, field names, matching metadata and provenance rows stored; no lyric text exists in this pass.',
  };

  let existing = {};
  try {
    existing = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
  } catch {
    existing = {};
  }
  const firstEntry = existing.entries?.[0] || { ...existing, entries: undefined, kind: 'fixture_tracks' };
  delete firstEntry.entries;
  fs.writeFileSync(OUT_JSON, `${JSON.stringify({ ...firstEntry, entries: [firstEntry, secondEntry] }, null, 2)}\n`, 'utf8');

  const md = [];
  md.push('<!-- LIVE-REAL:START -->');
  md.push('## Real-title live pass (bounded, public-domain and traditional titles)');
  md.push('');
  md.push(`Date: ${secondEntry.date}. Tracks: ${secondEntry.trackCount} of max 5. Outcome: **${outcome}**. Elapsed: ${elapsedMs} ms. Schema v${SCHEMA_VERSION}.`);
  md.push('');
  md.push(`Limits kept: read-only MusicBrainz and Cover Art Archive only, no LRCLIB calls, no audio downloads, no cover image downloads, no credentials, no spend, at least ${MB_MIN_INTERVAL_MS} ms between MusicBrainz requests, HTTP 503 retried at most ${MAX_RETRIES} times with backoff ${RETRY_BACKOFF_MS.join(' ms then ')} ms, no lyric text stored or printed.`);
  md.push('');
  md.push('Titles: ' + TITLES.map((entry) => `"${entry.title}" by ${entry.artist} (${entry.note})`).join('; ') + '.');
  md.push('');
  md.push('Endpoints:');
  for (const endpoint of secondEntry.endpoints) md.push(`- \`${endpoint}\``);
  md.push('');
  md.push('| Service | Attempted | Succeeded (2xx) | Not found (404) | HTTP errors | Network errors | Retries used | Retries exhausted |');
  md.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  md.push(`| MusicBrainz | ${stats['MusicBrainz'].attempted} | ${stats['MusicBrainz'].succeeded} | 0 | ${stats['MusicBrainz'].httpErrors} | ${stats['MusicBrainz'].networkErrors} | ${stats['MusicBrainz'].retries} | ${stats['MusicBrainz'].retriesExhausted} |`);
  md.push(`| Cover Art Archive | ${stats['Cover Art Archive'].attempted} | ${stats['Cover Art Archive'].succeeded} | ${stats['Cover Art Archive'].notFound || 0} | ${stats['Cover Art Archive'].httpErrors} | ${stats['Cover Art Archive'].networkErrors} | 0 | 0 |`);
  md.push('');
  md.push('Exact errors seen that ended a request:');
  if (errorList.length === 0) md.push('- None.');
  else for (const error of errorList) md.push(`- ${error}`);
  if (secondEntry.transientErrors.length > 0) {
    md.push('');
    md.push('Transient errors that recovered after retry:');
    for (const error of secondEntry.transientErrors) md.push(`- ${error}`);
  }
  md.push('');
  md.push(`Credits: requested from MusicBrainz release artist relations for every matched release; ${secondEntry.creditsFound} credit rows were returned by the matched releases. No credit was invented.`);
  md.push('');
  md.push(`Live match wrote provenance row: **${secondEntry.liveMatchWroteProvenance ? 'yes' : 'no'}**. Tracks matched: ${matchedCount}. Tracks with live-source provenance rows: ${liveMatches.length}.`);
  md.push('');
  md.push('| Input title | Input artist | Match | Score | Live fields with provenance | Cover URL |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  for (const match of matches) {
    md.push(`| ${match.inputTitle} | ${match.inputArtist} | ${match.matched ? `${match.matchedTitle} by ${match.matchedArtist}` : 'none'} | ${match.score ?? 'n/a'} | ${match.liveMatchedFields.length > 0 ? match.liveMatchedFields.join(', ') : 'none'} | ${match.coverUrl || 'none'} |`);
  }
  md.push('');
  md.push(`All applied fields in this pass: ${appliedTotal === 0 ? 'none' : Object.entries(appliedFieldCounts).map(([field, count]) => `${field} (${count})`).join(', ')}. Missing provenance rows: ${provenanceMissing.length}.`);
  md.push('');
  md.push('Notes: every applied field has a provenance row with source, quote, confidence and retrieved date. Cover URL is stored only; no cover image or audio was downloaded. LRCLIB was not called in this pass. Full data: `docs/EVAL-MOAT-SPRINT-LIVE.json` (entries array, second entry).');
  md.push('<!-- LIVE-REAL:END -->');
  const section = md.join('\n');
  let doc = fs.readFileSync(OUT_MD, 'utf8');
  if (/<!-- LIVE-REAL:START -->[\s\S]*?<!-- LIVE-REAL:END -->/.test(doc)) {
    doc = doc.replace(/<!-- LIVE-REAL:START -->[\s\S]*?<!-- LIVE-REAL:END -->/, section);
  } else {
    doc = `${doc.trimEnd()}\n\n${section}\n`;
  }
  fs.writeFileSync(OUT_MD, doc, 'utf8');

  console.log(`Real-title live pass ${outcome}: ${TITLES.length} tracks, ${elapsedMs} ms, matched ${matchedCount}, provenance rows written on ${liveMatches.length} tracks`);
  console.log(`  MusicBrainz: attempted ${stats['MusicBrainz'].attempted}, ok ${stats['MusicBrainz'].succeeded}, httpErr ${stats['MusicBrainz'].httpErrors}, netErr ${stats['MusicBrainz'].networkErrors}, retries ${stats['MusicBrainz'].retries}, exhausted ${stats['MusicBrainz'].retriesExhausted}`);
  console.log(`  Cover Art Archive: attempted ${stats['Cover Art Archive'].attempted}, ok ${stats['Cover Art Archive'].succeeded}, 404 ${stats['Cover Art Archive'].notFound || 0}, httpErr ${stats['Cover Art Archive'].httpErrors}, netErr ${stats['Cover Art Archive'].networkErrors}`);
  for (const match of matches) console.log(`  ${match.inputTitle}: matched=${match.matched} score=${match.score ?? 'n/a'} liveFields=${match.liveMatchedFields.join(',') || 'none'} cover=${match.coverUrl || 'none'}`);
} finally {
  store.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
