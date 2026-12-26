/**
 * Field provenance (spec 3.5). Every autofilled field writes a row with its
 * source, evidence tier, confidence, quote and retrieved date. Rejected
 * alternatives are stored with applied=0 and a reason. User edits outrank all
 * and are never overwritten by enrichment.
 */
import { AppError } from './errors.mjs';
import { PROVENANCE_SOURCE_TYPES, EVIDENCE_TIERS, CREDIT_ROLES } from './db.mjs';
import { normalizePersonKey } from './rules.mjs';
import { randomId } from './tools.mjs';

const nowIso = () => new Date().toISOString();

/** Track columns that provenance can hold, and how to write each one. */
export const LEGACY_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'genre', 'year', 'trackNumber', 'discNumber'];
export const EXTRA_FIELD_COLUMNS = {
  recorded_date: 'recorded_date',
  leaked_date: 'leaked_date',
  released_date: 'released_date',
  uploaded_date: 'uploaded_date',
  release_status: 'release_status',
  version_type: 'version_type',
  era: 'era',
  explicit: 'explicit',
  language: 'language',
  subgenre: 'subgenre',
  mood_tags_json: 'mood_tags_json',
  recording_id: 'recording_id',
  musicbrainz_recording_id: 'musicbrainz_recording_id',
  musicbrainz_release_id: 'musicbrainz_release_id',
  isrc: 'isrc',
  acoustid: 'acoustid',
  chromaprint_fingerprint: 'chromaprint_fingerprint',
  bpm: 'bpm',
  musical_key: 'musical_key',
  energy: 'energy',
  danceability: 'danceability',
  valence: 'valence',
  loudness_lufs: 'loudness_lufs',
  cover: 'cover_file',
  lyrics: 'lyrics_plain',
  lyrics_source: 'lyrics_source',
};
export const LIST_FIELDS = ['credits', 'samples'];
export const PROVENANCE_FIELDS = [...LEGACY_FIELDS, ...Object.keys(EXTRA_FIELD_COLUMNS), ...LIST_FIELDS];

/** Normalises a credits list before it is stored in track_credits. */
export function normalizeCredits(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const personName = String(entry.personName ?? entry.person_name ?? '').trim().slice(0, 200);
    const role = String(entry.role ?? '').trim();
    if (!personName || !CREDIT_ROLES.includes(role)) continue;
    const personKey = normalizePersonKey(personName);
    if (!personKey || seen.has(`${personKey}|${role}`)) continue;
    seen.add(`${personKey}|${role}`);
    out.push({ personName, role, personMbid: entry.personMbid ?? entry.person_mbid ?? null });
  }
  return out;
}

/** Normalises a samples list before it is stored in track_samples. Never invents a year. */
export function normalizeSamples(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const sampledTitle = String(entry.sampledTitle ?? entry.sampled_title ?? '').trim().slice(0, 240) || null;
    const sampledArtist = String(entry.sampledArtist ?? entry.sampled_artist ?? '').trim().slice(0, 240) || null;
    const rawYear = entry.sampledYear ?? entry.sampled_year;
    let sampledYear = null;
    if (rawYear !== null && rawYear !== undefined && rawYear !== '') {
      const n = Number(rawYear);
      if (!Number.isInteger(n) || n < 1900 || n > 2100) continue;
      sampledYear = n;
    }
    if (!sampledTitle && !sampledArtist) continue;
    out.push({ sampledTitle, sampledArtist, sampledYear });
  }
  return out;
}

function ensureValid(sourceType, evidenceTier) {
  if (!PROVENANCE_SOURCE_TYPES.includes(sourceType)) {
    throw new AppError('invalid_source_type', `Unknown provenance source type: ${sourceType}`, { status: 400 });
  }
  const tier = evidenceTier || 'structured';
  if (!EVIDENCE_TIERS.includes(tier)) {
    throw new AppError('invalid_evidence_tier', `Unknown evidence tier: ${tier}`, { status: 400 });
  }
  return tier;
}

/** Inserts one provenance row. value is stored as JSON. */
export function recordProvenance(store, entry) {
  const tier = ensureValid(entry.sourceType, entry.evidenceTier);
  const info = store.db
    .prepare(
      `INSERT INTO metadata_provenance (track_id, field, value_json, source_type, source_name, source_url, evidence_tier, confidence, quote, retrieved_at, applied, superseded_by, job_id, note, created_at, model, fixture)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(entry.trackId),
      String(entry.field),
      JSON.stringify(entry.value === undefined ? null : entry.value),
      entry.sourceType,
      entry.sourceName ? String(entry.sourceName).slice(0, 200) : null,
      entry.sourceUrl ? String(entry.sourceUrl).slice(0, 500) : null,
      tier,
      entry.confidence == null ? null : Math.max(0, Math.min(100, Number(entry.confidence))),
      entry.quote ? String(entry.quote).slice(0, 1000) : null,
      entry.retrievedAt || nowIso(),
      entry.applied ? 1 : 0,
      entry.supersededBy == null ? null : Number(entry.supersededBy),
      entry.jobId == null ? null : Number(entry.jobId),
      entry.note || null,
      entry.createdAt || nowIso(),
      entry.model ? String(entry.model).slice(0, 120) : null,
      entry.fixture ? 1 : 0,
    );
  return Number(info.lastInsertRowid);
}

/** Stores a rejected alternative with applied=0 and the reason. */
export function recordRejected(store, entry) {
  return recordProvenance(store, { ...entry, applied: false, note: entry.reason ? `rejected: ${entry.reason}` : entry.note || 'rejected' });
}

export function getProvenanceRow(store, id) {
  const row = store.db.prepare('SELECT * FROM metadata_provenance WHERE id = ?').get(Number(id));
  if (!row) return null;
  return {
    id: Number(row.id),
    trackId: Number(row.track_id),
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
    supersededBy: row.superseded_by == null ? null : Number(row.superseded_by),
    jobId: row.job_id == null ? null : Number(row.job_id),
    note: row.note,
    model: row.model || null,
    fixture: Boolean(row.fixture),
    createdAt: row.created_at || null,
  };
}

/** Current applied row for one field (applied and not superseded). */
export function currentProvenance(store, trackId, field) {
  const row = store.db
    .prepare('SELECT id FROM metadata_provenance WHERE track_id = ? AND field = ? AND applied = 1 AND superseded_by IS NULL ORDER BY id DESC LIMIT 1')
    .get(Number(trackId), field);
  return row ? getProvenanceRow(store, row.id) : null;
}

/** Fields the user has edited by hand or accepted in review. Enrichment never overwrites these. */
export function userEditedFields(store, trackId) {
  const rows = store.db
    .prepare("SELECT field FROM metadata_provenance WHERE track_id = ? AND source_type = 'user_edit' AND applied = 1 AND superseded_by IS NULL")
    .all(Number(trackId));
  return new Set(rows.map((row) => row.field));
}

function supersedePrior(store, trackId, field, newId) {
  store.db
    .prepare('UPDATE metadata_provenance SET superseded_by = ? WHERE track_id = ? AND field = ? AND applied = 1 AND superseded_by IS NULL AND id != ?')
    .run(Number(newId), Number(trackId), field, Number(newId));
}

/** Writes a field value into the tracks table (or cover/lyrics/list helpers). */
export function writeTrackField(store, trackId, field, value, provenanceId = null) {
  if (field === 'credits') {
    const list = normalizeCredits(value);
    store.db.prepare('DELETE FROM track_credits WHERE track_id = ?').run(Number(trackId));
    for (const entry of list) {
      store.db
        .prepare('INSERT INTO track_credits (track_id, person_name, person_key, person_mbid, role, source, confidence, provenance_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(Number(trackId), entry.personName, normalizePersonKey(entry.personName), entry.personMbid || null, entry.role, 'user_edit', 100, provenanceId, nowIso());
    }
    return;
  }
  if (field === 'samples') {
    const list = normalizeSamples(value);
    store.db.prepare('DELETE FROM track_samples WHERE track_id = ?').run(Number(trackId));
    for (const entry of list) {
      store.db
        .prepare('INSERT INTO track_samples (track_id, sampled_title, sampled_artist, sampled_year, source, confidence, provenance_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(Number(trackId), entry.sampledTitle, entry.sampledArtist, entry.sampledYear, 'user_edit', 100, provenanceId, nowIso());
    }
    return;
  }
  if (LEGACY_FIELDS.includes(field)) {
    if (field === 'trackNumber' || field === 'discNumber') {
      if (value != null && !Number.isInteger(Number(value))) return;
    }
    store.updateTrackMetadata(Number(trackId), { [field]: value });
    return;
  }
  const column = EXTRA_FIELD_COLUMNS[field];
  if (!column) throw new AppError('invalid_field', `Unknown metadata field: ${field}`, { status: 400 });
  if (field === 'mood_tags_json' || field === 'cover') {
    store.db.prepare(`UPDATE tracks SET ${column} = ?, updated_at = ? WHERE id = ?`).run(typeof value === 'string' || value == null ? value : JSON.stringify(value), nowIso(), Number(trackId));
    return;
  }
  if (field === 'lyrics') {
    store.setTrackLyrics(Number(trackId), { plain: value || null, syncedJson: null, source: value ? 'lrclib' : null });
    return;
  }
  if (field === 'lyrics_source') {
    store.db.prepare('UPDATE tracks SET lyrics_source = ?, updated_at = ? WHERE id = ?').run(value == null ? null : String(value), nowIso(), Number(trackId));
    return;
  }
  store.db.prepare(`UPDATE tracks SET ${column} = ?, updated_at = ? WHERE id = ?`).run(value === undefined ? null : value, nowIso(), Number(trackId));
}

export function readTrackFieldValue(store, trackId, field) {
  const row = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
  if (!row) return null;
  if (field === 'credits') {
    return store.db
      .prepare('SELECT person_name, role, person_mbid FROM track_credits WHERE track_id = ? ORDER BY id')
      .all(Number(trackId))
      .map((entry) => ({ personName: entry.person_name, role: entry.role, personMbid: entry.person_mbid || null }));
  }
  if (field === 'samples') {
    return store.db
      .prepare('SELECT sampled_title, sampled_artist, sampled_year FROM track_samples WHERE track_id = ? ORDER BY id')
      .all(Number(trackId))
      .map((entry) => ({ sampledTitle: entry.sampled_title, sampledArtist: entry.sampled_artist, sampledYear: entry.sampled_year == null ? null : Number(entry.sampled_year) }));
  }
  if (LEGACY_FIELDS.includes(field)) {
    const map = { albumArtist: row.album_artist, trackNumber: row.track_number, discNumber: row.disc_number };
    return map[field] !== undefined ? map[field] : row[field] ?? null;
  }
  if (field === 'lyrics') return row.lyrics_plain ?? null;
  const column = EXTRA_FIELD_COLUMNS[field];
  return column ? row[column] ?? null : null;
}

/**
 * Applies one autofilled field with its provenance row, rejected alternatives
 * (applied=0), and an undo journal entry. Skips and records nothing if the user
 * has edited the field by hand. Returns { applied, provenanceId }.
 */
export function applyFieldWithProvenance(store, trackId, entry) {
  const { field } = entry;
  const userFields = userEditedFields(store, trackId);
  if (userFields.has(field) && entry.candidate?.sourceType !== 'user_edit') {
    return { applied: false, skipped: 'user_edit_locked' };
  }
  const jobId = entry.jobId ?? null;
  const batchId = entry.batchId || `enr-${randomId(6)}`;
  const before = readTrackFieldValue(store, trackId, field);
  let provenanceId = null;
  store.transaction(() => {
    provenanceId = recordProvenance(store, {
      trackId,
      field,
      value: entry.value,
      sourceType: entry.candidate.sourceType,
      sourceName: entry.candidate.sourceName,
      sourceUrl: entry.candidate.sourceUrl,
      evidenceTier: entry.candidate.evidenceTier || 'structured',
      confidence: entry.confidence ?? entry.candidate.confidence,
      quote: entry.candidate.quote,
      retrievedAt: entry.candidate.retrievedAt || nowIso(),
      applied: true,
      jobId,
      note: entry.note || null,
      model: entry.candidate.model || null,
      fixture: Boolean(entry.candidate.fixture),
    });
    supersedePrior(store, trackId, field, provenanceId);
    writeTrackField(store, trackId, field, entry.value, provenanceId);
    for (const rejected of entry.rejected || []) {
      recordRejected(store, {
        trackId,
        field,
        value: rejected.value,
        sourceType: PROVENANCE_SOURCE_TYPES.includes(rejected.sourceType) ? rejected.sourceType : entry.candidate.sourceType,
        sourceName: rejected.sourceName,
        sourceUrl: rejected.sourceUrl,
        evidenceTier: rejected.evidenceTier || 'structured',
        confidence: rejected.confidence,
        quote: rejected.quote,
        retrievedAt: rejected.retrievedAt || nowIso(),
        reason: rejected.rejectedReason || rejected.reason || 'lower_priority',
        jobId,
      });
    }
    store.addUndoEntry({
      batchId,
      trackId,
      backupPath: null,
      prior: { fields: { [field]: before }, source: 'enrichment-field' },
      after: { fields: { [field]: entry.value }, source: 'enrichment-field', provenanceId },
      source: entry.undoSource || 'enrichment',
    });
  });
  return { applied: true, provenanceId, before };
}

/**
 * Records a user edit for every changed field. User provenance outranks all
 * other sources forever; enrichment skips these fields.
 */
export function recordUserEditFields(store, trackId, changes, options = {}) {
  const fields = Object.entries(changes || {}).filter(([, value]) => value !== undefined);
  if (fields.length === 0) return [];
  const ids = [];
  const batchId = options.batchId || `edit-${randomId(6)}`;
  for (const [field, value] of fields) {
    if (!PROVENANCE_FIELDS.includes(field)) continue;
    const before = readTrackFieldValue(store, trackId, field);
    const provenanceId = recordProvenance(store, {
      trackId,
      field,
      value,
      sourceType: 'user_edit',
      sourceName: options.sourceName || (options.source === 'review' ? 'Review queue edit' : 'Manual edit in Galaxy'),
      sourceUrl: null,
      evidenceTier: 'user',
      confidence: 100,
      quote: null,
      retrievedAt: nowIso(),
      applied: true,
      note: options.note || null,
    });
    supersedePrior(store, trackId, field, provenanceId);
    // A metadata apply batch already writes one undo row per track; only standalone edits journal per field.
    if (options.journal !== false && !options.batchId) {
      store.addUndoEntry({
        batchId,
        trackId,
        backupPath: options.backupPath || null,
        prior: { fields: { [field]: before }, source: 'user-edit-field' },
        after: { fields: { [field]: value }, source: 'user-edit-field', provenanceId },
        source: options.source || 'edit',
      });
    }
    ids.push(provenanceId);
  }
  return ids;
}

/** Applies a review candidate the user accepted or edited. Human decision, user tier. */
export function applyReviewedCandidate(store, trackId, fields, citations = []) {
  const applied = [];
  for (const [field, value] of Object.entries(fields || {})) {
    if (!PROVENANCE_FIELDS.includes(field)) continue;
    const before = readTrackFieldValue(store, trackId, field);
    if ((before ?? null) === (value ?? null)) continue;
    const citation = citations.find((entry) => entry && (entry.field === field || entry.field === '*')) || citations[0] || {};
    const sourceType = PROVENANCE_SOURCE_TYPES.includes(citation.sourceType) ? citation.sourceType : 'user_edit';
    const isResearch = sourceType === 'open_model_research';
    const fixture = Boolean(citation.fixture);
    const model = citation.model || null;
    const result = applyFieldWithProvenance(store, trackId, {
      field,
      value,
      candidate: {
        sourceType: sourceType === 'user_edit' ? 'user_edit' : sourceType,
        sourceName: isResearch ? (citation.sourceName || citation.source || 'Research citation') : (citation.source || 'Review accept'),
        sourceUrl: citation.url || null,
        evidenceTier: isResearch ? 'model_inference' : 'user',
        confidence: isResearch ? (citation.confidence == null ? null : Number(citation.confidence)) : 100,
        quote: citation.quote || null,
        retrievedAt: citation.retrievedAt || nowIso(),
        model,
        fixture,
      },
      confidence: isResearch ? (citation.confidence == null ? null : Number(citation.confidence)) : 100,
      note: isResearch
        ? `research candidate accepted by user${model ? `; model ${model}` : ''}${fixture ? '; fixture transcript (not live)' : ''}`
        : 'accepted in review queue',
      rejected: [],
      undoSource: 'review',
    });
    if (result.applied) applied.push({ field, provenanceId: result.provenanceId });
  }
  return { changed: applied.length > 0, applied };
}

/**
 * Reverts one field to its previous applied value. The current row becomes
 * applied=0 with a reverted note; a user_edit row records the restored value.
 */
export function revertField(store, trackId, field) {
  if (!PROVENANCE_FIELDS.includes(field)) throw new AppError('invalid_field', `Unknown metadata field: ${field}`, { status: 400 });
  const current = currentProvenance(store, trackId, field);
  if (!current) throw new AppError('nothing_to_revert', 'This field has no provenance history yet.', { status: 404, recovery: 'Nothing was autofilled for this field.' });
  const previousRow = store.db
    .prepare('SELECT id FROM metadata_provenance WHERE track_id = ? AND field = ? AND applied = 1 AND superseded_by = ? AND id != ? ORDER BY id DESC LIMIT 1')
    .get(Number(trackId), field, current.id, current.id);
  const previous = previousRow ? getProvenanceRow(store, previousRow.id) : null;
  const restoredValue = previous ? previous.value : (field === 'release_status' || field === 'version_type' ? 'unknown' : null);
  const before = readTrackFieldValue(store, trackId, field);
  let newId = null;
  store.transaction(() => {
    store.db.prepare("UPDATE metadata_provenance SET applied = 0, note = COALESCE(note || ' | ', '') || 'reverted by user' WHERE id = ?").run(current.id);
    if (previous) store.db.prepare('UPDATE metadata_provenance SET superseded_by = NULL WHERE id = ?').run(previous.id);
    newId = recordProvenance(store, {
      trackId,
      field,
      value: restoredValue,
      sourceType: 'user_edit',
      sourceName: previous ? `Reverted to previous value (${previous.sourceName || previous.sourceType})` : 'Reverted to empty',
      evidenceTier: 'user',
      confidence: 100,
      applied: true,
      note: current.sourceType === 'open_model_research' ? 'field reverted; audit line: research value removed by user' : 'field reverted',
    });
    if (previous) store.db.prepare('UPDATE metadata_provenance SET superseded_by = ? WHERE id = ?').run(newId, previous.id);
    writeTrackField(store, trackId, field, restoredValue, newId);
    store.addUndoEntry({
      batchId: `revert-${randomId(6)}`,
      trackId,
      backupPath: null,
      prior: { fields: { [field]: before }, source: 'revert-field' },
      after: { fields: { [field]: restoredValue }, source: 'revert-field', provenanceId: newId },
      source: 'revert',
    });
  });
  return { field, value: restoredValue, provenanceId: newId, previous: previous ? { value: previous.value, sourceType: previous.sourceType } : null };
}

/**
 * Adds autofilled credits (featured artists from titles, producer tags) with one
 * provenance row for the credits list. Never runs when the user has edited credits.
 */
export function applyAutoCredits(store, trackId, entries, candidate, options = {}) {
  const additions = normalizeCredits(entries);
  if (additions.length === 0) return { applied: false, added: 0 };
  if (userEditedFields(store, trackId).has('credits')) return { applied: false, skipped: 'user_edit_locked', added: 0 };
  const existing = readTrackFieldValue(store, trackId, 'credits') || [];
  const existingKeys = new Set(existing.map((item) => `${normalizePersonKey(item.personName)}|${item.role}`));
  const fresh = additions.filter((item) => !existingKeys.has(`${normalizePersonKey(item.personName)}|${item.role}`));
  if (fresh.length === 0) return { applied: false, added: 0 };
  const next = [...existing, ...fresh];
  const batchId = options.batchId || `enr-${randomId(6)}`;
  let provenanceId = null;
  store.transaction(() => {
    provenanceId = recordProvenance(store, {
      trackId,
      field: 'credits',
      value: next,
      sourceType: candidate.sourceType,
      sourceName: candidate.sourceName,
      sourceUrl: candidate.sourceUrl || null,
      evidenceTier: candidate.evidenceTier || 'structured',
      confidence: options.confidence ?? candidate.confidence,
      quote: candidate.quote,
      retrievedAt: candidate.retrievedAt || nowIso(),
      applied: true,
      jobId: options.jobId ?? null,
      note: options.note || 'credits from embedded text',
    });
    supersedePrior(store, trackId, 'credits', provenanceId);
    for (const item of fresh) {
      store.db
        .prepare('INSERT INTO track_credits (track_id, person_name, person_key, person_mbid, role, source, confidence, provenance_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(Number(trackId), item.personName, normalizePersonKey(item.personName), item.personMbid || null, item.role, candidate.sourceType, options.confidence ?? candidate.confidence ?? null, provenanceId, nowIso());
    }
    for (const item of existing) {
      store.db
        .prepare('UPDATE track_credits SET provenance_id = COALESCE(provenance_id, ?) WHERE track_id = ? AND person_key = ? AND role = ?')
        .run(provenanceId, Number(trackId), normalizePersonKey(item.personName), item.role);
    }
    store.addUndoEntry({
      batchId,
      trackId,
      backupPath: null,
      prior: { fields: { credits: existing }, source: 'enrichment-field' },
      after: { fields: { credits: next }, source: 'enrichment-field', provenanceId },
      source: 'enrichment',
    });
  });
  return { applied: true, added: fresh.length, provenanceId };
}

/**
 * Replaces a list field (credits or samples) with values from a structured source.
 * Writes one applied provenance row with the source citation and links every row.
 * Skipped when the user has edited that list.
 */
export function applySourceList(store, trackId, field, value, candidate, options = {}) {
  if (!LIST_FIELDS.includes(field)) throw new AppError('invalid_field', `Not a list field: ${field}`, { status: 400 });
  if (userEditedFields(store, trackId).has(field)) return { applied: false, skipped: 'user_edit_locked' };
  const normalised = field === 'credits' ? normalizeCredits(value) : normalizeSamples(value);
  if (normalised.length === 0) return { applied: false, empty: true };
  const before = readTrackFieldValue(store, trackId, field) || [];
  const batchId = options.batchId || `enr-${randomId(6)}`;
  let provenanceId = null;
  store.transaction(() => {
    provenanceId = recordProvenance(store, {
      trackId,
      field,
      value: normalised,
      sourceType: candidate.sourceType,
      sourceName: candidate.sourceName,
      sourceUrl: candidate.sourceUrl || null,
      evidenceTier: candidate.evidenceTier || 'structured',
      confidence: options.confidence ?? candidate.confidence,
      quote: candidate.quote,
      retrievedAt: candidate.retrievedAt || nowIso(),
      applied: true,
      jobId: options.jobId ?? null,
      note: options.note || null,
    });
    supersedePrior(store, trackId, field, provenanceId);
    store.db.prepare(field === 'credits' ? 'DELETE FROM track_credits WHERE track_id = ?' : 'DELETE FROM track_samples WHERE track_id = ?').run(Number(trackId));
    if (field === 'credits') {
      for (const entry of normalised) {
        store.db
          .prepare('INSERT INTO track_credits (track_id, person_name, person_key, person_mbid, role, source, confidence, provenance_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(Number(trackId), entry.personName, normalizePersonKey(entry.personName), entry.personMbid || null, entry.role, candidate.sourceType, options.confidence ?? candidate.confidence ?? null, provenanceId, nowIso());
      }
    } else {
      for (const entry of normalised) {
        store.db
          .prepare('INSERT INTO track_samples (track_id, sampled_title, sampled_artist, sampled_year, source, confidence, provenance_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(Number(trackId), entry.sampledTitle, entry.sampledArtist, entry.sampledYear, candidate.sourceType, options.confidence ?? candidate.confidence ?? null, provenanceId, nowIso());
      }
    }
    store.addUndoEntry({
      batchId,
      trackId,
      backupPath: null,
      prior: { fields: { [field]: before }, source: 'enrichment-field' },
      after: { fields: { [field]: normalised }, source: 'enrichment-field', provenanceId },
      source: options.undoSource || 'enrichment',
    });
  });
  return { applied: true, provenanceId, value: normalised };
}

/** User edit of the credits or samples list: user tier, supersedes the previous provenance row, undo row kept. */
export function recordUserListEdit(store, trackId, field, value, options = {}) {
  if (!LIST_FIELDS.includes(field)) throw new AppError('invalid_field', `Not a list field: ${field}`, { status: 400 });
  const normalised = field === 'credits' ? normalizeCredits(value) : normalizeSamples(value);
  const before = readTrackFieldValue(store, trackId, field) || [];
  let provenanceId = null;
  store.transaction(() => {
    provenanceId = recordProvenance(store, {
      trackId,
      field,
      value: normalised,
      sourceType: 'user_edit',
      sourceName: options.sourceName || 'Manual edit in Galaxy',
      sourceUrl: null,
      evidenceTier: 'user',
      confidence: 100,
      quote: null,
      retrievedAt: nowIso(),
      applied: true,
      note: options.note || (field === 'credits' ? 'credits edited by user' : 'samples edited by user'),
    });
    supersedePrior(store, trackId, field, provenanceId);
    writeTrackField(store, trackId, field, normalised, provenanceId);
    store.addUndoEntry({
      batchId: options.batchId || `edit-${randomId(6)}`,
      trackId,
      backupPath: null,
      prior: { fields: { [field]: before }, source: 'user-list-edit' },
      after: { fields: { [field]: normalised }, source: 'user-list-edit', provenanceId },
      source: options.source || 'edit',
    });
  });
  return { field, value: normalised, provenanceId };
}

/** Builds the explain drawer payload for one track. */
export function explainTrack(store, trackId) {
  const rows = store.db.prepare('SELECT id FROM metadata_provenance WHERE track_id = ? ORDER BY id').all(Number(trackId)).map((row) => getProvenanceRow(store, row.id));
  const byField = new Map();
  for (const row of rows) {
    if (!byField.has(row.field)) byField.set(row.field, []);
    byField.get(row.field).push(row);
  }
  const fields = [];
  for (const [field, list] of byField.entries()) {
    const current = [...list].reverse().find((row) => row.applied && row.supersededBy == null) || null;
    const reverted = list.filter((row) => !row.applied && (row.note || '').includes('reverted by user'));
    const rejected = list.filter((row) => !row.applied && !(row.note || '').includes('reverted by user'));
    const history = list.filter((row) => row.applied && row.id !== current?.id).map((row) => ({ id: row.id, value: row.value, sourceType: row.sourceType, sourceName: row.sourceName, tier: row.evidenceTier, confidence: row.confidence, retrievedAt: row.retrievedAt }));
    fields.push({
      field,
      value: current ? current.value : null,
      tier: current?.evidenceTier || null,
      sourceType: current?.sourceType || null,
      sourceName: current?.sourceName || null,
      sourceUrl: current?.sourceUrl || null,
      quote: current?.quote || null,
      retrievedAt: current?.retrievedAt || null,
      confidence: current?.confidence ?? null,
      note: current?.note || null,
      model: current?.model || null,
      fixture: Boolean(current?.fixture),
      canRevert: Boolean(current),
      history,
      rejected: rejected.map((row) => ({ id: row.id, value: row.value, sourceType: row.sourceType, sourceName: row.sourceName, tier: row.evidenceTier, confidence: row.confidence, quote: row.quote, note: row.note, retrievedAt: row.retrievedAt })),
      reverted: reverted.map((row) => ({ id: row.id, value: row.value, sourceType: row.sourceType, sourceName: row.sourceName, sourceUrl: row.sourceUrl, tier: row.evidenceTier, confidence: row.confidence, quote: row.quote, note: row.note, retrievedAt: row.retrievedAt, model: row.model || null, fixture: Boolean(row.fixture) })),
    });
  }
  const order = [...PROVENANCE_FIELDS, ...fields.map((entry) => entry.field)];
  fields.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
  return { trackId: Number(trackId), fields };
}
