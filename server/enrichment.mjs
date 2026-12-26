/**
 * Enrichment pipeline (spec sections 3, 4, 5 partial).
 * Runs deterministic rules, then official structured sources (MusicBrainz,
 * Cover Art Archive, LRCLIB), applies fields only with provenance rows, and
 * queues conflicts and low-confidence candidates for human review.
 * Resumable batch, per-track job timeout, cache, rate limit, offline gate.
 * Never requires fpcalc or a model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cleanFilename } from './text.mjs';
import { searchRecordings, fetchCoverBytes, coverExtensionFor } from './musicbrainz.mjs';
import { fetchLrclib, classifyLyrics } from './lyrics.mjs';
import { randomId } from './tools.mjs';
import { AppError } from './errors.mjs';
import { RELEASE_STATUSES } from './db.mjs';
import * as rules from './rules.mjs';
import {
  applyAutoCredits,
  applyFieldWithProvenance,
  applyReviewedCandidate,
  applySourceList,
  currentProvenance,
  explainTrack,
  recordProvenance,
  recordRejected,
  revertField,
  userEditedFields,
  EXTRA_FIELD_COLUMNS,
  PROVENANCE_FIELDS,
} from './provenance.mjs';

const nowIso = () => new Date().toISOString();

export const ENRICHMENT_FIELDS = [
  'title',
  'artist',
  'album',
  'genre',
  'year',
  'recorded_date',
  'leaked_date',
  'released_date',
  'uploaded_date',
  'release_status',
  'version_type',
  'era',
  'explicit',
  'musical_key',
  'bpm',
  'musicbrainz_recording_id',
  'musicbrainz_release_id',
  'recording_id',
  'isrc',
  'cover',
  'lyrics',
];

function readRow(store, trackId) {
  return store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
}

function fieldCurrent(store, trackId, field) {
  const row = readRow(store, trackId);
  if (!row) return null;
  switch (field) {
    case 'title':
      return row.title;
    case 'artist':
      return store.getTrack(Number(trackId))?.artist ?? null;
    case 'album':
      return store.getTrack(Number(trackId))?.album ?? null;
    case 'genre':
      return row.genre;
    case 'year':
      return row.year == null ? null : Number(row.year);
    case 'albumArtist':
      return row.album_artist;
    case 'cover':
      return row.cover_file;
    case 'lyrics':
      return row.lyrics_plain || row.lyrics_synced;
    default:
      return EXTRA_FIELD_COLUMNS[field] ? row[EXTRA_FIELD_COLUMNS[field]] ?? null : null;
  }
}

// ---------- real official sources (online only) ----------

function createRealSources(store, options) {
  const offline = Boolean(options.offline ?? process.env.GALAXY_OFFLINE === '1');
  const fetchImpl = options.fetchImpl;
  const networkTimeoutMs = Number(options.networkTimeoutMs) || 3500;
  let labeled = false;
  return {
    kind: 'official',
    label: 'official sources (MusicBrainz, Cover Art Archive, LRCLIB)',
    offline,
    get networkTouched() {
      return labeled;
    },
    async musicbrainz(track) {
      if (offline) return { ok: false, offline: true, recordings: [] };
      const cacheKey = `enrich:mb:${String(track.title || '').toLowerCase()}|${String(track.artist || '').toLowerCase()}|${String(track.album || '').toLowerCase()}`;
      const cached = store.getLyricsCache(cacheKey);
      if (cached) return cached;
      labeled = true;
      const recordings = await searchRecordings({ title: track.title, artist: track.artist, album: track.album || '' }, { fetchImpl, timeoutMs: networkTimeoutMs });
      const payload = { ok: true, recordings };
      store.setLyricsCache(cacheKey, payload);
      return payload;
    },
    async fetchCover(url) {
      if (offline) return null;
      labeled = true;
      return fetchCoverBytes(url, { fetchImpl, timeoutMs: networkTimeoutMs });
    },
    async fetchLyrics(track) {
      if (offline) return { ok: false, offline: true, status: 'offline' };
      labeled = true;
      try {
        return await fetchLrclib(store, track, { fetch: fetchImpl, timeoutMs: networkTimeoutMs });
      } catch {
        return { ok: false, reason: 'network' };
      }
    },
  };
}

// ---------- deterministic step ----------

function deterministicCandidates(store, track, row) {
  const results = [];
  const producer = rules.stripProducerTags(track.title || '');
  const featured = rules.extractFeatured(producer.title, track.artist || '');
  const cleanTitle = rules.normalizeUnicode(featured.title);
  const cleanArtist = rules.normalizeUnicode(featured.artist);
  const sourceTags = track.sourceType === 'youtube' ? 'youtube_metadata' : 'embedded_tag';
  const tagTier = track.sourceType === 'youtube' ? 'fan' : 'structured';
  const tagName = track.sourceType === 'youtube' ? 'YouTube upload metadata' : 'Embedded tags';
  if (producer.producers.length > 0 || featured.featured.length > 0 || cleanTitle !== track.title || cleanArtist !== track.artist) {
    results.push({
      kind: 'normalize',
      title: cleanTitle,
      artist: cleanArtist,
      featured: featured.featured,
      producers: producer.producers,
      sourceType: sourceTags,
      sourceName: tagName,
      evidenceTier: tagTier,
      confidence: 90,
      quote: `Embedded text: "${track.title}" / "${track.artist}"`,
    });
  }
  const filename = track.originalName || path.basename(track.filePath || track.filePath || '') || '';
  const parsedFile = cleanFilename(filename);
  const version = rules.detectVersion({ title: cleanTitle, filename, durationMs: track.durationMs, referenceDurationMs: null });
  results.push({ kind: 'version', versionType: version.versionType, tokens: version.tokens, explicitMarker: version.explicitMarker, cleanMarker: version.cleanMarker, filename, parsedFile });
  return results;
}

async function runDeterministic(store, track, row, ctx) {
  const { jobId, batchId } = ctx;
  const det = deterministicCandidates(store, track, row);
  const version = det.find((entry) => entry.kind === 'version');
  const userFields = userEditedFields(store, track.id);
  // Messy titles: when tags are missing, junk, or the source is a YouTube upload, parse the original file name.
  const parsed = version?.parsedFile || { title: '', artist: '', year: null };
  const messyTags = track.sourceType === 'youtube' || !track.artist || /^unknown artist$/i.test(track.artist) || /official|lyric|visuali[sz]er|topic|\[hd\]|1080p|720p|4k/i.test(track.title || '');
  let norm = det.find((entry) => entry.kind === 'normalize');
  if (messyTags && parsed.title) {
    const producersFromFile = rules.stripProducerTags(parsed.title);
    const featuredFromFile = rules.extractFeatured(producersFromFile.title, parsed.artist || '');
    norm = {
      kind: 'normalize',
      title: rules.normalizeUnicode(featuredFromFile.title),
      artist: rules.normalizeUnicode(featuredFromFile.artist || (track.artist && !/^unknown artist$/i.test(track.artist) ? track.artist : 'Unknown artist')),
      featured: featuredFromFile.featured,
      producers: producersFromFile.producers,
      sourceType: 'filename',
      sourceName: 'Filename parse',
      evidenceTier: 'structured',
      confidence: 75,
      quote: `File name: "${track.originalName || track.title}"`,
      filenameYear: parsed.year,
    };
  }

  if (norm && !userFields.has('title') && norm.title && norm.title !== track.title) {
    const result = applyFieldWithProvenance(store, track.id, {
      field: 'title',
      value: norm.title,
      candidate: { sourceType: norm.sourceType, sourceName: norm.sourceName, evidenceTier: norm.evidenceTier, confidence: norm.confidence, quote: norm.quote },
      confidence: norm.confidence,
      note: 'deterministic rule: normalized title',
      jobId,
      batchId,
    });
    if (result.applied) ctx.applied.add('title');
  }
  if (norm && !userFields.has('artist') && norm.artist && norm.artist !== track.artist) {
    const result = applyFieldWithProvenance(store, track.id, {
      field: 'artist',
      value: norm.artist,
      candidate: { sourceType: norm.sourceType, sourceName: norm.sourceName, evidenceTier: norm.evidenceTier, confidence: norm.confidence, quote: norm.quote },
      confidence: norm.confidence,
      note: 'deterministic rule: featured artist split',
      jobId,
      batchId,
    });
    if (result.applied) ctx.applied.add('artist');
  }
  // Credits: featured artists and producer tags from embedded text. One provenance row covers the credits list.
  if (norm && (norm.featured.length > 0 || norm.producers.length > 0)) {
    const creditEntries = [
      ...norm.featured.map((name) => ({ personName: name, role: 'featured_artist' })),
      ...norm.producers.map((name) => ({ personName: name, role: 'producer' })),
    ];
    const creditResult = applyAutoCredits(
      store,
      track.id,
      creditEntries,
      {
        sourceType: norm.sourceType,
        sourceName: norm.sourceName,
        evidenceTier: norm.evidenceTier,
        confidence: norm.confidence,
        quote: `Credit text in title/artist: "${track.title}" / "${track.artist}"`,
      },
      { jobId, batchId, confidence: norm.confidence, note: 'deterministic rule: featured/producer credits' },
    );
    if (creditResult.applied) ctx.applied.add('credits');
  }
  // Version type, release status and explicit marker from tokens.
  if (version && !userFields.has('version_type') && version.versionType && version.versionType !== 'unknown') {
    const currentVersion = row.version_type || 'unknown';
    if (currentVersion === 'unknown' || currentVersion === 'studio' || currentVersion === 'explicit' || currentVersion === 'clean' || currentVersion !== version.versionType) {
      const result = applyFieldWithProvenance(store, track.id, {
        field: 'version_type',
        value: version.versionType,
        candidate: { sourceType: 'deterministic_rule', sourceName: 'Version rule', evidenceTier: 'structured', confidence: 80, quote: `Title/filename tokens: ${version.tokens.join(', ') || version.versionType}` },
        confidence: 80,
        note: 'deterministic rule: version tokens',
        jobId,
        batchId,
      });
      if (result.applied) ctx.applied.add('version_type');
    }
  }
  if (version && (version.explicitMarker || version.cleanMarker) && !userFields.has('explicit')) {
    const explicitValue = version.cleanMarker && !version.explicitMarker ? 0 : 1;
    const explicitResult = applyFieldWithProvenance(store, track.id, {
      field: 'explicit',
      value: explicitValue,
      candidate: { sourceType: 'deterministic_rule', sourceName: 'Explicit marker rule', evidenceTier: 'structured', confidence: 85, quote: `Title/filename marker: ${version.explicitMarker ? 'explicit' : 'clean'}` },
      confidence: 85,
      note: 'deterministic rule: explicit/clean marker',
      jobId,
      batchId,
    });
    if (explicitResult.applied) ctx.applied.add('explicit');
  }
  if (version && version.tokens.includes('leak') && !userFields.has('release_status')) {
    const result = applyFieldWithProvenance(store, track.id, {
      field: 'release_status',
      value: 'leaked',
      candidate: { sourceType: 'deterministic_rule', sourceName: 'Status rule', evidenceTier: 'structured', confidence: 80, quote: 'Title/filename says leak' },
      confidence: 80,
      note: 'deterministic rule: leak token',
      jobId,
      batchId,
    });
    if (result.applied) ctx.applied.add('release_status');
  } else if (version && version.tokens.includes('unreleased') && !userFields.has('release_status')) {
    const result = applyFieldWithProvenance(store, track.id, {
      field: 'release_status',
      value: 'unreleased',
      candidate: { sourceType: 'deterministic_rule', sourceName: 'Status rule', evidenceTier: 'structured', confidence: 80, quote: 'Title/filename says unreleased' },
      confidence: 80,
      note: 'deterministic rule: unreleased token',
      jobId,
      batchId,
    });
    if (result.applied) ctx.applied.add('release_status');
  }
  return version;
}

// ---------- official structured step ----------

function queueReview(store, trackId, candidate, citations, confidence, current) {
  const existing = store.db
    .prepare("SELECT id FROM metadata_reviews WHERE track_id = ? AND status = 'pending' AND kind IN ('enrichment', 'enrichment-date-conflict') ORDER BY id DESC LIMIT 1")
    .get(Number(trackId));
  if (existing) {
    store.db
      .prepare('UPDATE metadata_reviews SET kind = ?, confidence = ?, current_json = ?, candidate_json = ?, candidates_json = ? WHERE id = ?')
      .run(candidate.__kind || 'enrichment', Number(confidence) || 0, JSON.stringify(current || {}), JSON.stringify(candidate.public || candidate), JSON.stringify(citations || []), Number(existing.id));
    return Number(existing.id);
  }
  const review = store.createReview({
    trackId,
    kind: candidate.__kind || 'enrichment',
    confidence: Number(confidence) || 0,
    current: current || {},
    candidate: candidate.public || candidate,
    candidates: citations || [],
  });
  return review.id;
}

function makeReviewCandidate(store, trackId, res, citations, confidence, currentSnapshot) {
  const pending = store.db
    .prepare("SELECT id, candidate_json, candidates_json, confidence FROM metadata_reviews WHERE track_id = ? AND status = 'pending' AND kind = 'enrichment' ORDER BY id DESC LIMIT 1")
    .get(Number(trackId));
  const prevCandidate = pending ? JSON.parse(pending.candidate_json || '{}') : {};
  const prevCitations = pending ? JSON.parse(pending.candidates_json || '[]') : [];
  const mergedCandidate = { ...prevCandidate, [res.field]: res.value };
  const mergedCitations = [...prevCitations, ...citations];
  const mergedConfidence = Math.max(pending ? Number(pending.confidence) || 0 : 0, confidence || 0);
  if (pending) {
    store.db
      .prepare('UPDATE metadata_reviews SET confidence = ?, current_json = ?, candidate_json = ?, candidates_json = ? WHERE id = ?')
      .run(mergedConfidence, JSON.stringify(currentSnapshot || {}), JSON.stringify(mergedCandidate), JSON.stringify(mergedCitations), Number(pending.id));
    return Number(pending.id);
  }
  const review = store.createReview({ trackId, kind: 'enrichment', confidence: mergedConfidence, current: currentSnapshot || {}, candidate: mergedCandidate, candidates: mergedCitations });
  return review.id;
}

async function runOfficial(store, track, ctx) {
  const { sources, jobId, batchId } = ctx;
  const offline = Boolean(sources.offline);
  const userFields = userEditedFields(store, track.id);
  const row = readRow(store, track.id);
  // Combine already applied deterministic values with stored values for conflict checks.
  const currentOf = (field) => {
    const rowNow = readRow(store, track.id);
    if (field === 'artist') return store.getTrack(track.id)?.artist ?? null;
    if (field === 'album') return store.getTrack(track.id)?.album ?? null;
    if (field === 'title') return rowNow.title;
    if (field === 'year') return rowNow.year == null ? null : Number(rowNow.year);
    return EXTRA_FIELD_COLUMNS[field] ? rowNow[EXTRA_FIELD_COLUMNS[field]] ?? null : null;
  };
  let degraded = false;
  let mbResult = { ok: false, offline, recordings: [] };
  if (!offline) {
    try {
      mbResult = (await ctx.sources.musicbrainz(track)) || mbResult;
    } catch (error) {
      mbResult = { ok: false, error: error?.message || 'MusicBrainz failed', recordings: [] };
    }
    if (mbResult.ok === false && !mbResult.offline) degraded = true;
  } else {
    degraded = true;
  }
  const recordings = Array.isArray(mbResult.recordings) ? mbResult.recordings : [];
  const best = recordings
    .filter((rec) => rec && rec.title)
    .sort((a, b) => {
      const scoreA = (Number(a.score) || 0) + (a.artist && track.artist && rules.normalizePersonKey(a.artist) === rules.normalizePersonKey(track.artist) ? 5 : 0);
      const scoreB = (Number(b.score) || 0) + (b.artist && track.artist && rules.normalizePersonKey(b.artist) === rules.normalizePersonKey(track.artist) ? 5 : 0);
      return scoreB - scoreA;
    })[0] || null;

  const applyOrQueue = (field, value, rawCandidate, confidence, options = {}) => {
    if (value === undefined || value === null || value === '') return;
    const candidate = {
      ...rawCandidate,
      sourceType: rawCandidate?.sourceType || 'musicbrainz',
      sourceName: rawCandidate?.sourceName || rawCandidate?.source || 'Official source',
      sourceUrl: rawCandidate?.sourceUrl || rawCandidate?.url || null,
    };
    if (userFields.has(field)) {
      recordRejected(store, { trackId: track.id, field, value, sourceType: candidate.sourceType, sourceName: candidate.sourceName, sourceUrl: candidate.sourceUrl, evidenceTier: candidate.evidenceTier, confidence, quote: candidate.quote, reason: 'user_edit_outranks', jobId });
      return;
    }
    const current = currentOf(field);
    const effectiveCurrent = ['release_status', 'version_type'].includes(field) && current === 'unknown' ? null : current;
    if (!options.forceApply && !options.selfNormalized) {
      const same = effectiveCurrent == null && value == null
        ? true
        : effectiveCurrent != null && value != null && (typeof value === 'number' || typeof effectiveCurrent === 'number'
          ? Number(effectiveCurrent) === Number(value)
          : rules.normalizeKey(String(effectiveCurrent)) === rules.normalizeKey(String(value)));
      if (same) return;
    }
    if (rules.resolveField) {
      const hasCurrent = effectiveCurrent != null && effectiveCurrent !== '';
      const shouldQueue = options.forceApply ? false : rules.resolveField({ field, candidates: [{ ...candidate, value, confidence }], current: options.selfNormalized ? null : hasCurrent ? current : null });
      const decision = options.forceApply ? { action: 'auto_apply', rejected: [], confidence } : shouldQueue;
      if (!options.selfNormalized && decision.action === 'keep_user') return;
      if (decision.action === 'queue' || (decision.action === 'none')) {
        ctx.queued.add(field);
        ctx.pendingReview = makeReviewCandidate(store, track.id, { field, value }, [citationOf(candidate, field, value)], confidence, { ...ctx.currentSnapshot() });
        return;
      }
      const result = applyFieldWithProvenance(store, track.id, {
        field,
        value,
        candidate,
        confidence: decision.confidence ?? confidence,
        rejected: decision.rejected || [],
        note: options.note || null,
        jobId,
        batchId,
      });
      if (result.applied) {
        ctx.applied.add(field);
        for (const rejected of decision.rejected || []) ctx.rejectedCount += 1;
      }
    }
  };

  if (best) {
    const retrievedAt = nowIso();
    const recordingUrl = best.recordingId ? `https://musicbrainz.org/recording/${best.recordingId}` : best.sourceUrl || null;
    const citation = {
      sourceType: 'musicbrainz',
      source: best.source || 'MusicBrainz',
      url: recordingUrl,
      quote: `MusicBrainz recording: "${best.title}" by ${best.artist || 'unknown'}${best.album ? ` on "${best.album}"` : ''}${best.score != null ? ` (match ${best.score})` : ''}`,
      evidenceTier: 'structured',
      confidence: Number.isFinite(Number(best.score)) ? Math.min(100, Math.max(0, Number(best.score))) : 90,
      retrievedAt,
    };
    const structuredConfidence = Math.min(100, Math.max(0, Number.isFinite(Number(best.score)) ? Number(best.score) : 92));
    applyOrQueue('title', rules.normalizeUnicode(best.title), citation, structuredConfidence, {});
    if (best.artist) applyOrQueue('artist', rules.normalizeUnicode(best.artist), citation, structuredConfidence, {});
    if (best.album) applyOrQueue('album', rules.normalizeUnicode(best.album), citation, Math.min(structuredConfidence, 90), {});
    if (best.recordingId) {
      applyOrQueue('musicbrainz_recording_id', best.recordingId, citation, 98, { forceApply: !userFields.has('musicbrainz_recording_id') ? false : false });
    }
    if (best.year) {
      // released_date keeps month/day only when the source provides them; otherwise the year alone.
      const releasedValue = rules.normalizeDate(best.firstReleaseDate || String(best.year)) || String(best.year);
      applyOrQueue('released_date', releasedValue, citation, structuredConfidence, {});
    }
    // Cover Art Archive cover when the track has none.
    if (!userFields.has('cover') && !currentOf('cover') && (best.coverUrl || best.releaseGroupId)) {
      const coverUrl = best.coverUrl || (best.releaseGroupId ? `https://coverartarchive.org/release-group/${best.releaseGroupId}/front-500` : null);
      if (coverUrl) {
        try {
          const fetched = await ctx.sources.fetchCover(coverUrl);
          if (fetched && fetched.buffer) {
            const ext = coverExtensionFor(fetched.contentType || 'image/jpeg');
            const fileName = `cover-enrich-${track.id}-${randomId(4)}.${ext}`;
            fs.mkdirSync(store.coversDir, { recursive: true });
            fs.writeFileSync(path.join(store.coversDir, fileName), fetched.buffer);
            applyFieldWithProvenance(store, track.id, {
              field: 'cover',
              value: fileName,
              candidate: {
                sourceType: 'cover_art_archive',
                sourceName: 'Cover Art Archive',
                sourceUrl: coverUrl,
                evidenceTier: 'structured',
                confidence: 90,
                quote: `Cover Art Archive front cover for release group ${best.releaseGroupId || 'linked release'}`,
                retrievedAt,
              },
              confidence: 90,
              note: 'official cover',
              jobId,
              batchId,
            });
            ctx.applied.add('cover');
          }
        } catch {
          degraded = true;
        }
      }
    }
  }

  // Supplemental structured dates and status from the source provider (fixture or extended MusicBrainz data).
  const extraDates = mbResult.dates || {};
  const dateCitationBase = mbResult.citation || {
    sourceType: 'musicbrainz',
    source: 'MusicBrainz',
    url: best?.recordingId ? `https://musicbrainz.org/recording/${best.recordingId}` : 'https://musicbrainz.org',
    quote: 'MusicBrainz first release and recording data',
    evidenceTier: 'structured',
    confidence: 92,
    retrievedAt: nowIso(),
  };
  const dateMap = { recorded: 'recorded_date', leaked: 'leaked_date', released: 'released_date', uploaded: 'uploaded_date' };
  for (const [key, field] of Object.entries(dateMap)) {
    const entry = extraDates[key];
    if (!entry) continue;
    const rawValue = typeof entry === 'string' ? entry : entry.value;
    const value = rules.normalizeDate(rawValue);
    if (!value) continue;
    const citation = { ...dateCitationBase, ...(typeof entry === 'object' ? entry.citation || {} : {}), field };
    const altRaw = typeof entry === 'object' && Array.isArray(entry.alternatives) ? entry.alternatives : [];
    const rejected = [];
    const conflicting = [];
    for (const alt of altRaw) {
      const altValue = rules.normalizeDate(typeof alt === 'string' ? alt : alt?.value);
      if (!altValue || (alt.citation && alt.citation.source && alt.citation.source === citation.source && rules.normalizeKey(alt.citation.url || '') === rules.normalizeKey(citation.url || ''))) continue;
      const altCitation = typeof alt === 'object' ? alt.citation || null : null;
      if (rules.datesConflict(value, altValue)) conflicting.push({ value: altValue, citation: altCitation });
      rejected.push({ value: altValue, sourceType: altCitation?.sourceType || dateCitationBase.sourceType || 'musicbrainz', sourceName: altCitation?.source || 'Other source', sourceUrl: altCitation?.url || null, evidenceTier: 'structured', confidence: 70, quote: altCitation?.quote || null, rejectedReason: 'lower_priority_date_source' });
    }
    if (conflicting.length > 0) {
      ctx.queued.add(field);
      const citations = [citation, ...conflicting.map((entry2) => ({ ...(entry2.citation || {}), value: entry2.value, field }))];
      queueReview(store, track.id, { __kind: 'enrichment-date-conflict', public: {} }, citations, 70, { ...ctx.currentSnapshot() });
      for (const conflict of conflicting) {
        recordRejected(store, { trackId: track.id, field, value: conflict.value, sourceType: conflict.citation?.sourceType || dateCitationBase.sourceType || 'musicbrainz', sourceName: conflict.citation?.source || 'Other source', sourceUrl: conflict.citation?.url || null, evidenceTier: 'structured', confidence: 70, quote: conflict.citation?.quote || null, reason: 'date_conflict_over_one_year', jobId });
        ctx.rejectedCount += 1;
      }
      continue;
    }
    applyOrQueue(field, value, citation, Number(citation.confidence) || 92, { forceApply: !userFields.has(field) && !currentOf(field) ? false : false });
    if (rejected.length > 0) {
      const applied = currentProvenance(store, track.id, field);
      for (const alt of rejected) {
        recordRejected(store, { trackId: track.id, field, value: alt.value, sourceType: alt.sourceType || dateCitationBase.sourceType || 'musicbrainz', sourceName: alt.sourceName, sourceUrl: alt.sourceUrl, evidenceTier: 'structured', confidence: alt.confidence, quote: alt.quote, reason: alt.rejectedReason, jobId });
        ctx.rejectedCount += 1;
      }
      if (applied) ctx.applied.add(field);
    }
  }
  if (mbResult.releaseStatus && !userFields.has('release_status')) {
    const value = String(mbResult.releaseStatus);
    if (RELEASE_STATUSES.includes(value)) applyOrQueue('release_status', value, { ...dateCitationBase, field: 'release_status' }, Number(dateCitationBase.confidence) || 92, {});
  }
  // Structured credits from a source provider (for example MusicBrainz release artist relations).
  if (Array.isArray(mbResult.credits) && mbResult.credits.length > 0 && !userFields.has('credits')) {
    const creditCitation = mbResult.creditCitation || dateCitationBase;
    const creditResult = applySourceList(
      store,
      track.id,
      'credits',
      mbResult.credits,
      {
        sourceType: creditCitation.sourceType || dateCitationBase.sourceType || 'musicbrainz',
        sourceName: creditCitation.source || 'MusicBrainz',
        sourceUrl: creditCitation.url || null,
        evidenceTier: 'structured',
        confidence: Number(creditCitation.confidence) || 88,
        quote: creditCitation.quote || 'MusicBrainz release artist relations',
        retrievedAt: nowIso(),
      },
      { jobId, batchId, note: 'credits from MusicBrainz release relations' },
    );
    if (creditResult.applied) ctx.applied.add('credits');
  }
  if (mbResult.era && !userFields.has('era')) {
    const eraCitation = typeof mbResult.era === 'object' ? { ...dateCitationBase, ...(mbResult.era.citation || {}), field: 'era' } : { ...dateCitationBase, field: 'era' };
    const eraValue = typeof mbResult.era === 'object' ? mbResult.era.value : mbResult.era;
    if (eraValue) applyOrQueue('era', String(eraValue), eraCitation, Number(eraCitation.confidence) || 90, {});
  }

  // Display year rule: released > leaked (leaked/unreleased) > recorded > uploaded.
  const after = readRow(store, track.id);
  const resolved = rules.resolveDisplayYear({
    releaseStatus: after.release_status || 'unknown',
    dates: {
      recorded: after.recorded_date,
      leaked: after.leaked_date,
      released: after.released_date,
      uploaded: after.uploaded_date,
    },
  });
  if (resolved.conflict) {
    ctx.queued.add('year');
    queueReview(store, track.id, { __kind: 'enrichment-date-conflict', public: {} }, resolved.conflicts.flatMap((entry) => entry.citations || []), 60, { ...ctx.currentSnapshot() });
  } else if (resolved.displayYear && Number(after.year) !== resolved.displayYear && !userFields.has('year')) {
    // The display year is derived from sourced dates, never from the embedded year tag.
    // An embedded year that differs is stored as a rejected alternative with its citation (not silent, not overwritten by a tag).
    if (after.year != null && Number(after.year) !== resolved.displayYear) {
      recordRejected(store, {
        trackId: track.id,
        field: 'year',
        value: Number(after.year),
        sourceType: 'embedded_tag',
        sourceName: 'Embedded tags',
        evidenceTier: 'structured',
        confidence: 60,
        quote: `Embedded year tag: ${after.year}`,
        reason: 'embedded_year_outranked_by_sourced_date',
        jobId,
      });
      ctx.rejectedCount += 1;
    }
    const result = applyFieldWithProvenance(store, track.id, {
      field: 'year',
      value: resolved.displayYear,
      candidate: {
        sourceType: 'deterministic_rule',
        sourceName: `Display year rule (${resolved.displayLabel})`,
        evidenceTier: 'structured',
        confidence: 90,
        quote: `Display year from ${resolved.displaySource || 'date'}: ${resolved.detail[resolved.displaySource] || resolved.displayYear}`,
        retrievedAt: nowIso(),
      },
      confidence: 90,
      note: 'display year cache from dates',
      jobId,
      batchId,
    });
    if (result.applied) ctx.applied.add('year');
  }

  // LRCLIB lyrics when the track has none.
  if (!userFields.has('lyrics') && !currentOf('lyrics')) {
    try {
      const payload = await ctx.sources.fetchLyrics(track);
      if (payload && payload.ok !== false && payload.status === 'ok') {
        const syncedText = payload.syncedLyrics || '';
        const plainText = payload.plainLyrics || '';
        let synced = [];
        let plain = String(plainText).trim();
        if (syncedText) {
          const classified = classifyLyrics(syncedText);
          if (classified) {
            synced = classified.synced;
            if (!plain) plain = classified.plain || '';
          }
        }
        if (plain || synced.length > 0) {
          const lyricsUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(track.title || '')}&artist_name=${encodeURIComponent(track.artist || '')}`;
          const candidate = {
            sourceType: 'lrclib',
            sourceName: 'LRCLIB',
            sourceUrl: lyricsUrl,
            evidenceTier: 'reference',
            confidence: 85,
            quote: String(plain || synced.map((line) => line.text).join(' ')).slice(0, 160),
            retrievedAt: nowIso(),
          };
          ctx.applied.add('lyrics');
          const result = applyFieldWithProvenance(store, track.id, {
            field: 'lyrics',
            value: plain || synced.map((line) => line.text).join('\n'),
            candidate,
            confidence: 85,
            note: 'lyrics from LRCLIB',
            jobId,
            batchId,
          });
          if (result.applied) {
            store.setTrackLyrics(track.id, { plain: plain || null, syncedJson: synced.length > 0 ? JSON.stringify(synced) : null, source: 'lrclib' });
          }
          recordProvenance(store, {
            trackId: track.id,
            field: 'lyrics_source',
            value: 'lrclib',
            sourceType: 'lrclib',
            sourceName: 'LRCLIB',
            sourceUrl: lyricsUrl,
            evidenceTier: 'reference',
            confidence: 85,
            quote: candidate.quote,
            retrievedAt: candidate.retrievedAt,
            applied: true,
            jobId,
            note: 'lyrics source',
          });
        }
      } else if (payload && payload.status === 'not_found') {
        recordRejected(store, { trackId: track.id, field: 'lyrics', value: null, sourceType: 'lrclib', sourceName: 'LRCLIB', evidenceTier: 'reference', confidence: 0, reason: 'not_found', jobId });
        ctx.rejectedCount += 1;
      }
    } catch {
      degraded = true;
    }
  }
  return { degraded, matched: Boolean(best), offline };
}

function citationOf(candidate, field, value) {
  return {
    field,
    value,
    sourceType: candidate.sourceType,
    source: candidate.sourceName,
    url: candidate.sourceUrl || null,
    quote: candidate.quote || null,
    evidenceTier: candidate.evidenceTier || 'structured',
    confidence: candidate.confidence,
    retrievedAt: candidate.retrievedAt || nowIso(),
  };
}

// ---------- completeness ----------

export function completenessForTrack(store, trackId) {
  const row = readRow(store, trackId);
  if (!row) return null;
  const track = store.getTrack(trackId);
  const credits = store.db.prepare('SELECT role FROM track_credits WHERE track_id = ?').all(Number(trackId));
  let moodTags = [];
  try {
    moodTags = row.mood_tags_json ? JSON.parse(row.mood_tags_json) : [];
  } catch {
    moodTags = [];
  }
  return rules.completenessScore({
    title: row.title,
    artist: track?.artist || null,
    recordingId: row.recording_id,
    musicbrainzRecordingId: row.musicbrainz_recording_id,
    isrc: row.isrc,
    year: row.year,
    releaseStatus: row.release_status,
    recordedDate: row.recorded_date,
    leakedDate: row.leaked_date,
    releasedDate: row.released_date,
    uploadedDate: row.uploaded_date,
    credits,
    cover: Boolean(row.cover_file || track?.coverUrl),
    lyrics: Boolean(row.lyrics_plain || row.lyrics_synced),
    bpm: row.bpm,
    musicalKey: row.musical_key,
    loudnessLufs: row.loudness_lufs,
    genre: row.genre,
    language: row.language,
    moodTags,
  });
}

function startJob(store, trackId, kind, lane) {
  const info = store.db
    .prepare('INSERT INTO enrichment_jobs (track_id, kind, status, attempts, lane, started_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
    .run(trackId == null ? null : Number(trackId), kind, 'running', lane || 'deterministic', nowIso(), nowIso());
  return Number(info.lastInsertRowid);
}

function finishJob(store, jobId, status, error = null) {
  store.db.prepare('UPDATE enrichment_jobs SET status = ?, finished_at = ?, error = ? WHERE id = ?').run(status, nowIso(), error, Number(jobId));
}

/**
 * Enriches one track. Resolves with a summary. Never throws for a single
 * track failure when options.soft is true (batch uses soft mode).
 */
export async function enrichTrack(store, trackId, options = {}) {
  const track = store.getTrack(trackId);
  if (!track) return null;
  const timeoutMs = Number(options.timeoutMs) || 8000;
  const batchId = options.batchId || `enr-${randomId(6)}`;
  const lane = options.sources ? 'fixture' : 'deterministic+official';
  const jobId = startJob(store, trackId, 'enrich', lane);
  const ctx = {
    jobId,
    batchId,
    sources: options.sources || createRealSources(store, options),
    applied: new Set(),
    queued: new Set(),
    rejectedCount: 0,
    pendingReview: null,
    currentSnapshot: () => {
      const row = readRow(store, trackId);
      const t = store.getTrack(trackId);
      return {
        title: row.title,
        artist: t?.artist,
        album: t?.album || null,
        genre: row.genre,
        year: row.year,
        recorded_date: row.recorded_date,
        leaked_date: row.leaked_date,
        released_date: row.released_date,
        uploaded_date: row.uploaded_date,
        release_status: row.release_status,
        version_type: row.version_type,
      };
    },
  };
  const work = (async () => {
    // 1. Deterministic rules.
    await runDeterministic(store, track, readRow(store, trackId), ctx);
    // 2. Official structured sources.
    const official = await runOfficial(store, track, ctx);
    // 3. Completeness and status.
    const completeness = completenessForTrack(store, trackId);
    const degraded = Boolean(official.degraded && !options.sources);
    const status = degraded ? 'partial' : 'done';
    store.db
      .prepare('UPDATE tracks SET enrichment_status = ?, enrichment_score = ?, last_enriched_at = ?, enrichment_error = ? WHERE id = ?')
      .run(status, completeness.score, nowIso(), degraded ? 'One or more official sources were unavailable; deterministic results kept.' : null, Number(trackId));
    finishJob(store, jobId, status);
    return {
      trackId: Number(trackId),
      jobId,
      applied: [...ctx.applied],
      queued: [...ctx.queued],
      rejected: ctx.rejectedCount,
      completeness,
      status,
      offline: Boolean(official.offline),
      degraded,
    };
  })();

  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new AppError('enrich_timeout', 'Enrichment timed out for this track.', { status: 504 })), timeoutMs);
  });
  try {
    const summary = await Promise.race([work, timeout]);
    clearTimeout(timer);
    return summary;
  } catch (error) {
    clearTimeout(timer);
    // Do not leave a half-applied job: applied fields already carry provenance and undo rows.
    finishJob(store, jobId, 'error', error?.message || 'Enrichment failed.');
    store.db.prepare("UPDATE tracks SET enrichment_status = 'error', enrichment_error = ? WHERE id = ?").run(String(error?.message || 'Enrichment failed.').slice(0, 300), Number(trackId));
    if (options.soft) return { trackId: Number(trackId), jobId, error: error?.message || 'Enrichment failed.', status: 'error', applied: [...ctx.applied], queued: [...ctx.queued], rejected: ctx.rejectedCount };
    throw error;
  }
}

/**
 * Resumable batch enrichment. Skips tracks already done unless force is set.
 * Sequential with per-track timeout; safe to stop and rerun.
 */
export async function runEnrichmentBatch(store, options = {}) {
  const limit = Math.max(1, Math.min(5000, Number(options.limit) || 1000));
  const force = options.force === true;
  let ids;
  if (Array.isArray(options.trackIds) && options.trackIds.length > 0) {
    ids = options.trackIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  } else if (force) {
    ids = store.db.prepare('SELECT id FROM tracks ORDER BY id').all().map((row) => Number(row.id));
  } else {
    ids = store.db.prepare("SELECT id FROM tracks WHERE COALESCE(enrichment_status, 'pending') != 'done' ORDER BY id").all().map((row) => Number(row.id));
  }
  ids = ids.slice(0, limit);
  const batchId = `enr-batch-${randomId(6)}`;
  const results = [];
  let failed = 0;
  let appliedCount = 0;
  let queuedCount = 0;
  for (const id of ids) {
    const summary = await enrichTrack(store, id, { ...options, batchId, soft: true });
    if (!summary) continue;
    results.push(summary);
    if (summary.status === 'error') failed += 1;
    appliedCount += summary.applied?.length || 0;
    queuedCount += summary.queued?.length || 0;
    if (options.rateLimitMs && !options.sources) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(options.rateLimitMs))));
  }
  const statusCounts = {};
  for (const row of store.db.prepare('SELECT COALESCE(enrichment_status, ?) AS status, COUNT(*) AS n FROM tracks GROUP BY status').all('pending')) {
    statusCounts[row.status] = Number(row.n);
  }
  return { batchId, total: ids.length, processed: results.length, appliedFields: appliedCount, queuedFields: queuedCount, failed, results, statusCounts };
}

export function enrichmentStatus(store) {
  const jobs = store.db
    .prepare('SELECT * FROM enrichment_jobs ORDER BY id DESC LIMIT 30')
    .all()
    .map((row) => ({
      id: Number(row.id),
      trackId: row.track_id == null ? null : Number(row.track_id),
      kind: row.kind,
      status: row.status,
      attempts: Number(row.attempts),
      costCents: Number(row.cost_cents),
      model: row.model,
      lane: row.lane,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      error: row.error,
    }));
  const statusCounts = {};
  for (const row of store.db.prepare("SELECT COALESCE(enrichment_status, 'pending') AS status, COUNT(*) AS n FROM tracks GROUP BY enrichment_status").all()) {
    statusCounts[row.status] = Number(row.n);
  }
  const pendingReviews = Number(store.db.prepare("SELECT COUNT(*) AS n FROM metadata_reviews WHERE status = 'pending' AND kind IN ('enrichment', 'enrichment-date-conflict')").get().n);
  return {
    statusCounts,
    pendingReviews,
    recentJobs: jobs,
    lastError: jobs.find((job) => job.error)?.error || null,
    officialOffline: Boolean(store.db.prepare('SELECT 1 AS x').get()) && process.env.GALAXY_OFFLINE === '1',
  };
}

export { explainTrack, revertField, applyReviewedCandidate, currentProvenance, PROVENANCE_FIELDS };
