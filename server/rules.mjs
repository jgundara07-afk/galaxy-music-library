/**
 * Pure deterministic metadata rules (spec section 4).
 * No network, no model, no file system, no clock. Every function is a pure
 * mapping from inputs to outputs so the rules can be unit tested directly.
 */
import { stripDiacritics } from './text.mjs';

// ---------- text normalisation ----------

/** Unicode NFC, straight quotes and dashes, collapse whitespace. */
export function normalizeUnicode(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercase, no diacritics, no punctuation. Used for comparisons and person keys. */
export function normalizeKey(value) {
  return stripDiacritics(normalizeUnicode(value))
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePersonKey(name) {
  return normalizeKey(name);
}

// ---------- producer tags ----------

const PRODUCER_BRACKET = /[([{]\s*(?:prod(?:uced|uction)?\.?|producer)\s*(?:by)?\s+([^)\]}]+)[)\]}]/gi;
const PRODUCER_TRAIL = /\s+(?:prod(?:uced|uction)?\.?\s*(?:by)?\s+)([^,;]+)$/i;

/** Removes producer tags from a title and returns them. Never invents a producer. */
export function stripProducerTags(title) {
  let text = normalizeUnicode(title);
  const producers = [];
  text = text.replace(PRODUCER_BRACKET, (_whole, names) => {
    for (const name of String(names).split(/,|\band\b|&|\//i)) {
      const clean = normalizeUnicode(name);
      if (clean) producers.push(clean);
    }
    return ' ';
  });
  let match = PRODUCER_TRAIL.exec(text);
  while (match) {
    for (const name of String(match[1]).split(/,|\band\b|&|\//i)) {
      const clean = normalizeUnicode(name);
      if (clean) producers.push(clean);
    }
    text = text.slice(0, match.index);
    match = PRODUCER_TRAIL.exec(text);
  }
  return { title: normalizeUnicode(text), producers: [...new Set(producers)] };
}

// ---------- featured artists ----------

const FEAT_MARKER = /(?:feat\.?|ft\.?|featuring|f\/)\s+/i;

function splitFeaturedNames(raw) {
  return String(raw)
    .split(/\s*(?:,|\/|&|\+|\band\b|\bx\b|\bwith\b)\s*/i)
    .map((name) => normalizeUnicode(name))
    .filter(Boolean);
}

/**
 * Extracts featured artists from title brackets, trailing title text, or the
 * artist string ("A feat. B"). Returns the cleaned title, the main artist, and
 * the featured names. The main artist is never changed unless it carried the
 * feat marker itself.
 */
export function extractFeatured(title, artist = '') {
  let cleanTitle = normalizeUnicode(title);
  let cleanArtist = normalizeUnicode(artist);
  const featured = [];

  // Title brackets: "Song (feat. X & Y)" or "[ft. Z]".
  const bracket = /\s*[([{]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]}]+)[)\]}]\s*/i;
  let match = bracket.exec(cleanTitle);
  while (match) {
    featured.push(...splitFeaturedNames(match[1]));
    cleanTitle = normalizeUnicode(cleanTitle.slice(0, match.index) + ' ' + cleanTitle.slice(match.index + match[0].length));
    match = bracket.exec(cleanTitle);
  }
  // Trailing title text: "Song feat. X".
  const trailing = /\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i;
  match = trailing.exec(cleanTitle);
  if (match) {
    featured.push(...splitFeaturedNames(match[1]));
    cleanTitle = normalizeUnicode(cleanTitle.slice(0, match.index));
  }
  // Artist string: "Main feat. Guest".
  if (FEAT_MARKER.test(cleanArtist)) {
    const artistMatch = /^(.*?)\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i.exec(cleanArtist);
    if (artistMatch) {
      cleanArtist = normalizeUnicode(artistMatch[1]);
      featured.push(...splitFeaturedNames(artistMatch[2]));
    }
  }
  return { title: cleanTitle, artist: cleanArtist, featured: [...new Set(featured.filter(Boolean))] };
}

// ---------- aliases ----------

/**
 * Resolves an artist name through a known alias list. aliases entries are
 * { alias, canonical } or { names: [...], canonical }. Unknown names pass through.
 */
export function resolveAlias(name, aliases = []) {
  const key = normalizePersonKey(name);
  if (!key) return normalizeUnicode(name);
  for (const entry of aliases) {
    if (!entry || !entry.canonical) continue;
    const names = [entry.alias, entry.canonical, ...(Array.isArray(entry.names) ? entry.names : [])].filter(Boolean);
    if (names.some((candidate) => normalizePersonKey(candidate) === key)) return normalizeUnicode(entry.canonical);
  }
  return normalizeUnicode(name);
}

// ---------- album artist coalesce, compilation and disc grouping ----------

/**
 * Coalesces album artist. A compilation with mixed track artists uses
 * "Various Artists"; otherwise the album artist falls back to the track artist.
 */
export function coalesceAlbumArtist({ trackArtist, albumArtist, albumArtists = [], compilation = false, trackCount = 1 }) {
  const distinct = [...new Set(albumArtists.map(normalizePersonKey).filter(Boolean))];
  if (compilation || (trackCount >= 4 && distinct.length >= 4)) return { albumArtist: 'Various Artists', compilation: true, reason: 'mixed_artists' };
  const cleanAlbumArtist = normalizeUnicode(albumArtist);
  if (cleanAlbumArtist) return { albumArtist: cleanAlbumArtist, compilation: false, reason: 'album_artist' };
  if (albumArtists.length > 1 && distinct.length === 1) return { albumArtist: normalizeUnicode(albumArtists[0]), compilation: false, reason: 'single_album_artist' };
  return { albumArtist: normalizeUnicode(trackArtist || 'Unknown artist'), compilation: false, reason: 'track_artist' };
}

/** Disc grouping guard: multi-disc albums group by (album, disc), never merge discs. */
export function discGroupKey(albumId, discNumber) {
  const disc = Number.isInteger(Number(discNumber)) && Number(discNumber) > 0 ? Number(discNumber) : 1;
  return `${albumId == null ? 'no-album' : albumId}#${disc}`;
}

export function groupTracksByDisc(tracks = []) {
  const groups = new Map();
  for (const track of tracks) {
    const key = discGroupKey(track.albumId, track.discNumber);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(track);
  }
  return [...groups.entries()].map(([key, items]) => ({ key, albumId: items[0]?.albumId ?? null, discNumber: Math.max(1, Number(items[0]?.discNumber) || 1), trackIds: items.map((t) => t.id) }));
}

// ---------- version detection ----------

const VERSION_PATTERNS = [
  ['live', /\blive\b/i],
  ['remix', /\bremix\b|\brmx\b|\bbootleg\b|\bflip\b/i],
  ['acoustic', /\bacoustic\b/i],
  ['demo', /\bdemo\b/i],
  ['unreleased', /\bunreleased\b/i],
  ['leak', /\bleak(?:ed)?\b/i],
  ['snippet', /\bsnippet\b|\bpreview\b/i],
  ['instrumental', /\binstrumental\b|\binst\.\b/i],
  ['remaster', /\bremaster(?:ed)?\b/i],
  ['radio_edit', /\bradio\s+edit\b/i],
  ['sped_up', /\bsped\s*up\b|\bspeed\s*up\b|\bnightcore\b/i],
  ['slowed', /\bslowed\b|\breverb\b/i],
];

const EXPLICIT_MARKERS = /\bexplicit\b|\bdirty\b/i;
const CLEAN_MARKERS = /\bclean\b(?:\s+version)?\b/i;

/** Detects version type from title, filename tokens, and duration delta. */
export function detectVersion({ title = '', filename = '', durationMs = null, referenceDurationMs = null } = {}) {
  const text = `${normalizeUnicode(title)} ${normalizeUnicode(String(filename || '').replace(/\.[a-z0-9]{1,6}$/i, '').replace(/[_]+/g, ' '))}`;
  const tokens = [];
  let versionType = 'studio';
  for (const [name, pattern] of VERSION_PATTERNS) {
    if (pattern.test(text)) {
      tokens.push(name);
      if (versionType === 'studio') versionType = name;
    }
  }
  let explicitMarker = false;
  let cleanMarker = false;
  if (!VERSION_PATTERNS.some(([name, pattern]) => name !== 'live' && name !== 'remix' && name !== 'acoustic' && name !== 'demo' && name !== 'instrumental' && pattern.test(text))) {
    if (EXPLICIT_MARKERS.test(text)) {
      explicitMarker = true;
      versionType = 'explicit';
    } else if (CLEAN_MARKERS.test(text)) {
      cleanMarker = true;
      versionType = 'clean';
    }
  }
  const durations = Number(durationMs) > 0 && Number(referenceDurationMs) > 0;
  const durationDeltaMs = durations ? Math.abs(Number(durationMs) - Number(referenceDurationMs)) : null;
  const differentCut = durations ? durationDeltaMs > Math.max(5000, Number(referenceDurationMs) * 0.08) : false;
  return { versionType, tokens, explicitMarker, cleanMarker, durationDeltaMs, differentCut };
}

/** True when two titles differ only by an explicit/clean marker. */
export function detectExplicitCleanPair(a = {}, b = {}) {
  const strip = (value) =>
    normalizeKey(
      normalizeUnicode(value)
        .replace(/[([{]\s*(?:explicit|clean|dirty)(?:\s+version)?\s*[)\]}]\s*/gi, ' ')
        .replace(/\b(?:explicit|clean|dirty)(?:\s+version)?\b/gi, ' '),
    );
  const titleA = strip(a.title);
  const titleB = strip(b.title);
  if (!titleA || titleA !== titleB) return false;
  const artistA = normalizePersonKey(extractFeatured(a.artist || '', '').artist || a.artist || '');
  const artistB = normalizePersonKey(extractFeatured(b.artist || '', '').artist || b.artist || '');
  if (artistA && artistB && artistA !== artistB) return false;
  const markersA = detectVersion({ title: a.title });
  const markersB = detectVersion({ title: b.title });
  const explicit = (markersA.explicitMarker && markersB.cleanMarker) || (markersB.explicitMarker && markersA.cleanMarker);
  return explicit;
}

// ---------- dates (spec 3.2) ----------

/** Accepts YYYY, YYYY-MM, YYYY-MM-DD only. Never adds a month or day. */
export function normalizeDate(value) {
  if (value == null) return null;
  const text = normalizeUnicode(value);
  if (!text) return null;
  const yearOnly = /^((?:19|20)\d{2})$/.exec(text);
  if (yearOnly) return yearOnly[1];
  const month = /^((?:19|20)\d{2})-(\d{2})$/.exec(text);
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) return `${month[1]}-${month[2]}`;
  const day = /^((?:19|20)\d{2})-(\d{2})-(\d{2})$/.exec(text);
  if (day) {
    const y = Number(day[1]);
    const m = Number(day[2]);
    const d = Number(day[3]);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (m >= 1 && m <= 12 && d >= 1 && probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d) return `${day[1]}-${day[2]}-${day[3]}`;
  }
  return null;
}

/** Precision label by length. Null for an empty or invalid date. */
export function datePrecision(value) {
  const date = normalizeDate(value);
  if (!date) return null;
  if (date.length === 4) return 'year';
  if (date.length === 7) return 'month';
  return 'day';
}

export function dateYear(value) {
  const date = normalizeDate(value);
  return date ? Number(date.slice(0, 4)) : null;
}

/** Two dates conflict when their years differ by more than one year. */
export function datesConflict(a, b) {
  const ya = dateYear(a);
  const yb = dateYear(b);
  if (ya == null || yb == null) return false;
  return Math.abs(ya - yb) > 1;
}

function pickDateEntry(entry) {
  if (entry == null) return null;
  if (typeof entry === 'string') {
    const value = normalizeDate(entry);
    return value ? { value, citation: null, alternatives: [] } : null;
  }
  if (typeof entry === 'object') {
    const value = normalizeDate(entry.value);
    return value ? { value, citation: entry.citation || null, alternatives: Array.isArray(entry.alternatives) ? entry.alternatives : [] } : null;
  }
  return null;
}

/**
 * Display year priority: released when status is released, else leaked when
 * status is leaked or unreleased, else recorded, else uploaded (labeled upload
 * year). If sources for the selected date differ by more than one year, no
 * silent pick is made: conflict is true and displayYear is null.
 */
export function resolveDisplayYear({ releaseStatus = 'unknown', dates = {} } = {}) {
  const normalized = {
    recorded: pickDateEntry(dates.recorded),
    leaked: pickDateEntry(dates.leaked),
    released: pickDateEntry(dates.released),
    uploaded: pickDateEntry(dates.uploaded),
  };
  const conflicts = [];
  for (const field of ['recorded', 'leaked', 'released', 'uploaded']) {
    const entry = normalized[field];
    if (!entry) continue;
    for (const alt of entry.alternatives) {
      const altValue = normalizeDate(typeof alt === 'string' ? alt : alt?.value);
      if (!altValue) continue;
      if (datesConflict(entry.value, altValue)) {
        conflicts.push({
          field,
          a: entry.value,
          b: altValue,
          citations: [entry.citation, typeof alt === 'object' ? alt.citation || null : null].filter(Boolean),
        });
      }
    }
  }
  const status = String(releaseStatus || 'unknown');
  let source = null;
  if (status === 'released' && normalized.released) source = 'released';
  else if ((status === 'leaked' || status === 'unreleased') && normalized.leaked) source = 'leaked';
  else if (normalized.recorded) source = 'recorded';
  else if (normalized.uploaded) source = 'uploaded';
  else if (normalized.released) source = 'released';
  if (conflicts.length > 0) {
    return {
      displayYear: null,
      displaySource: null,
      displayLabel: null,
      conflict: true,
      conflicts,
      detail: {
        recorded: normalized.recorded?.value || null,
        leaked: normalized.leaked?.value || null,
        released: normalized.released?.value || null,
        uploaded: normalized.uploaded?.value || null,
      },
    };
  }
  const chosen = source ? normalized[source] : null;
  return {
    displayYear: chosen ? dateYear(chosen.value) : null,
    displaySource: source,
    displayLabel: source === 'uploaded' ? 'upload year' : source,
    conflict: false,
    conflicts: [],
    detail: {
      recorded: normalized.recorded?.value || null,
      leaked: normalized.leaked?.value || null,
      released: normalized.released?.value || null,
      uploaded: normalized.uploaded?.value || null,
    },
  };
}

// ---------- source hierarchy, thresholds and conflict resolution ----------

export const IDENTITY_FIELDS = ['title', 'artist', 'album', 'year', 'version_type', 'release_status', 'recorded_date', 'leaked_date', 'released_date', 'uploaded_date'];

const SOURCE_RANKS = {
  user_edit: 100,
  official_artist: 95,
  musicbrainz: 90,
  discogs: 88,
  cover_art_archive: 85,
  lrclib: 85,
  acoustid: 82,
  wikidata: 80,
  wikipedia: 78,
  genius: 72,
  press: 68,
  audio_analysis: 75,
  deterministic_rule: 60,
  open_model_research: 40,
  youtube_metadata: 30,
};

/** Source rank for a field. Embedded tags are high for title/artist, low for year/credits. */
export function sourceRank(sourceType, field = '') {
  if (sourceType === 'embedded_tag') return ['title', 'artist', 'album'].includes(field) ? 62 : 52;
  if (sourceType === 'filename') return 42;
  return SOURCE_RANKS[sourceType] ?? 50;
}

function sameValue(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return normalizeKey(a) === normalizeKey(b);
}

/**
 * Resolves a field from candidate values using the source hierarchy and the
 * thresholds: structured 90+ auto-apply; 75-89 apply with provenance and undo;
 * below 75 queue for review. Identity conflicts queue regardless. Model
 * fields always queue for human review.
 */
export function resolveField({ field, candidates = [], current = null } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return { action: 'none', field, value: null, reason: 'no_candidates' };
  const scored = candidates
    .filter((candidate) => candidate && candidate.value !== undefined && candidate.value !== null && candidate.value !== '')
    .map((candidate) => {
      const rank = sourceRank(candidate.sourceType || 'unknown', field);
      const given = candidate.confidence == null ? rank : Number(candidate.confidence);
      const confidence = Math.max(0, Math.min(100, Math.min(given, rank)));
      return { ...candidate, rank, confidence };
    })
    .sort((a, b) => b.rank - a.rank || b.confidence - a.confidence || String(a.sourceName || '').localeCompare(String(b.sourceName || '')));
  if (scored.length === 0) return { action: 'none', field, value: null, reason: 'no_candidates' };
  const best = scored[0];
  const rejected = scored.slice(1).map((candidate) => ({
    ...candidate,
    rejectedReason: candidate.rank === best.rank && sameValue(candidate.value, best.value) ? 'duplicate' : candidate.rank < best.rank ? 'lower_priority_source' : 'lower_confidence',
  }));
  if (best.sourceType === 'user_edit') {
    return { action: 'keep_user', field, value: best.value, candidate: best, confidence: 100, rejected, reason: 'user_edit_outranks_all' };
  }
  if (best.sourceType === 'open_model_research' || best.evidenceTier === 'model_inference') {
    return { action: 'queue', field, value: best.value, candidate: best, confidence: best.confidence, rejected, reason: 'model_fields_need_human_review' };
  }
  const identity = IDENTITY_FIELDS.includes(field);
  const isDateField = ['year', 'recorded_date', 'leaked_date', 'released_date', 'uploaded_date'].includes(field);
  const dateConflict = isDateField && current != null && best.value != null && datesConflict(String(current), String(best.value));
  const conflict = isDateField ? dateConflict : current != null && current !== '' && !sameValue(current, best.value);
  if (identity && conflict) {
    return { action: 'queue', field, value: best.value, candidate: best, confidence: best.confidence, rejected, reason: 'identity_conflict' };
  }
  const structured = ['official', 'structured'].includes(best.evidenceTier || 'structured');
  if (structured && best.confidence >= 90) {
    return { action: 'auto_apply', field, value: best.value, candidate: best, confidence: best.confidence, rejected, reason: 'structured_high_confidence' };
  }
  if (best.confidence >= 75) {
    return { action: 'apply_undo', field, value: best.value, candidate: best, confidence: best.confidence, rejected, reason: 'medium_confidence_with_undo' };
  }
  return { action: 'queue', field, value: best.value, candidate: best, confidence: best.confidence, rejected, reason: 'below_threshold' };
}

// ---------- duplicate and version detection ----------

function fuzzyDurationMatch(a, b) {
  const da = Number(a.durationMs) || 0;
  const db = Number(b.durationMs) || 0;
  if (da <= 0 || db <= 0) return false;
  return Math.abs(da - db) <= Math.max(3000, Math.min(da, db) * 0.03);
}

/**
 * Finds duplicate candidates and same-recording links. Never deletes anything.
 * Returns a list of { kind, relation, trackIds, confidence }.
 */
export function detectDuplicates(tracks = []) {
  const groups = [];
  const seenPairs = new Set();
  const addGroup = (kind, relation, ids, confidence) => {
    const unique = [...new Set(ids)].sort((a, b) => a - b);
    if (unique.length < 2) return;
    for (let i = 0; i < unique.length; i += 1) {
      for (let j = i + 1; j < unique.length; j += 1) {
        const key = `${unique[i]}:${unique[j]}`;
        if (seenPairs.has(key)) return;
        seenPairs.add(key);
      }
    }
    groups.push({ kind, relation, trackIds: unique, confidence });
  };
  const bucket = (items, keyFn, kind, relation, confidence) => {
    const map = new Map();
    for (const track of items) {
      const keys = keyFn(track);
      for (const key of keys) {
        if (!key) continue;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(track.id);
      }
    }
    for (const ids of map.values()) addGroup(kind, relation, ids, confidence);
  };
  const valid = tracks.filter((track) => track && track.id != null);
  bucket(valid, (t) => [t.fileHash && `f:${t.fileHash}`, t.sourceHash && `s:${t.sourceHash}`], 'exact_hash', 'duplicate_candidate', 100);
  bucket(valid, (t) => [t.musicbrainzRecordingId && `mb:${t.musicbrainzRecordingId}`, t.chromaprintFingerprint && `fp:${t.chromaprintFingerprint}`, t.acoustid && `ac:${t.acoustid}`], 'fingerprint', 'same_recording', 95);

  // Fuzzy title/artist/duration for pairs not already linked.
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      const a = valid[i];
      const b = valid[j];
      const key = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
      if (seenPairs.has(key)) continue;
      const titleA = normalizeKey(extractFeatured(a.title, '').title);
      const titleB = normalizeKey(extractFeatured(b.title, '').title);
      const artistA = normalizePersonKey(extractFeatured('', a.artist || '').artist);
      const artistB = normalizePersonKey(extractFeatured('', b.artist || '').artist);
      if (titleA && titleA === titleB && artistA && artistA === artistB && fuzzyDurationMatch(a, b)) {
        addGroup('fuzzy', 'duplicate_candidate', [a.id, b.id], 80);
      }
    }
  }
  return groups;
}

// ---------- completeness (spec 3.6) ----------

export const COMPLETENESS_WEIGHTS = { identity: 25, dates: 15, credits: 20, cover: 10, lyrics: 10, musical: 10, taxonomy: 10 };

/**
 * Weighted completeness score out of 100 plus the missing field list.
 * Input: { title, artist, recordingId, musicbrainzRecordingId, isrc,
 *          year, releaseStatus, recordedDate, leakedDate, releasedDate, uploadedDate,
 *          credits: [{role}], cover: bool, lyrics: bool,
 *          bpm, musicalKey, loudnessLufs, genre, language, moodTags }
 */
export function completenessScore(input = {}) {
  const missing = [];
  const sections = {};
  const add = (name, score, max, items) => {
    sections[name] = { score, max };
    for (const item of items) missing.push(item);
  };

  // Identity 25: title, artist, and one stable id (or ISRC).
  let identity = 0;
  const identityMissing = [];
  if (input.title) identity += 7;
  else identityMissing.push('title');
  if (input.artist) identity += 8;
  else identityMissing.push('artist');
  if (input.musicbrainzRecordingId || input.recordingId || input.isrc) identity += 10;
  else identityMissing.push('recording_id');
  add('identity', identity, 25, identityMissing);

  // Dates 15: at least one date and a known release status.
  let dates = 0;
  const dateMissing = [];
  if (input.releasedDate) dates += 7;
  else dateMissing.push('released_date');
  if (input.recordedDate || input.leakedDate) dates += 4;
  else dateMissing.push('recorded_or_leaked_date');
  if (input.releaseStatus && input.releaseStatus !== 'unknown') dates += 4;
  else dateMissing.push('release_status');
  add('dates', dates, 15, dateMissing);

  // Credits 20: producer/writer credits carry the weight; artist credits partial.
  const credits = Array.isArray(input.credits) ? input.credits : [];
  const hasCraftCredit = credits.some((credit) => ['producer', 'co_producer', 'writer', 'composer', 'mixer', 'mastering', 'engineer', 'arranger'].includes(credit.role));
  const hasAnyCredit = credits.some((credit) => credit.role !== 'primary_artist');
  let creditScore = 0;
  const creditMissing = [];
  if (hasCraftCredit) creditScore = 20;
  else if (hasAnyCredit) {
    creditScore = 10;
    creditMissing.push('producer_credit');
  } else creditMissing.push('producer_credit');
  add('credits', creditScore, 20, creditMissing);

  // Cover 10.
  add('cover', input.cover ? 10 : 0, 10, input.cover ? [] : ['cover']);

  // Lyrics 10.
  add('lyrics', input.lyrics ? 10 : 0, 10, input.lyrics ? [] : ['lyrics']);

  // Musical 10: bpm 4, key 3, loudness 3.
  let musical = 0;
  const musicalMissing = [];
  if (input.bpm) musical += 4;
  else musicalMissing.push('bpm');
  if (input.musicalKey) musical += 3;
  else musicalMissing.push('musical_key');
  if (input.loudnessLufs != null) musical += 3;
  else musicalMissing.push('loudness');
  add('musical', musical, 10, musicalMissing);

  // Genre / mood / language 10: genre 4, language 3, mood tags 3.
  let taxonomy = 0;
  const taxonomyMissing = [];
  if (input.genre) taxonomy += 4;
  else taxonomyMissing.push('genre');
  if (input.language) taxonomy += 3;
  else taxonomyMissing.push('language');
  if (Array.isArray(input.moodTags) && input.moodTags.length > 0) taxonomy += 3;
  else taxonomyMissing.push('mood_tags');
  add('taxonomy', taxonomy, 10, taxonomyMissing);

  const score = Object.values(sections).reduce((sum, section) => sum + section.score, 0);
  return { score, sections, missing };
}
