/**
 * Field provenance (spec 3.5). Every autofilled field writes a row with its
 * source, evidence tier, confidence, quote and retrieved date. Rejected
 * alternatives are stored with applied=0 and a reason. User edits outrank all
 * and are never overwritten by enrichment.
 */
import { AppError } from './errors.mjs';
import { PROVENANCE_SOURCE_TYPES, EVIDENCE_TIERS } from './db.mjs';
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
export const PROVENANCE_FIELDS = [...LEGACY_FIELDS, ...Object.keys(EXTRA_FIELD_COLUMNS)];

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
      `INSERT INTO metadata_provenance (track_id, field, value_json, source_type, source_name, source_url, evidence_tier, confidence, quote, retrieved_at, applied, superseded_by, job_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

/** Writes a field value into the tracks table (or cover/lyrics helpers). */
export function writeTrackField(store, trackId, field, value) {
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
    });
    supersedePrior(store, trackId, field, provenanceId);
    writeTrackField(store, trackId, field, entry.value);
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
    const result = applyFieldWithProvenance(store, trackId, {
      field,
      value,
      candidate: {
        sourceType: sourceType === 'user_edit' ? 'user_edit' : sourceType,
        sourceName: citation.source || 'Review accept',
        sourceUrl: citation.url || null,
        evidenceTier: 'user',
        confidence: 100,
        quote: citation.quote || null,
        retrievedAt: nowIso(),
      },
      confidence: 100,
      note: 'accepted in review queue',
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
  const restoredValue = previous ? previous.value : null;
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
      note: 'field reverted',
    });
    if (previous) store.db.prepare('UPDATE metadata_provenance SET superseded_by = ? WHERE id = ?').run(newId, previous.id);
    writeTrackField(store, trackId, field, restoredValue);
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
    const rejected = list.filter((row) => !row.applied && !(row.note || '').startsWith('reverted'));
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
      canRevert: Boolean(current),
      history,
      rejected: rejected.map((row) => ({ id: row.id, value: row.value, sourceType: row.sourceType, sourceName: row.sourceName, tier: row.evidenceTier, confidence: row.confidence, quote: row.quote, note: row.note, retrievedAt: row.retrievedAt })),
    });
  }
  const order = [...PROVENANCE_FIELDS, ...fields.map((entry) => entry.field)];
  fields.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
  return { trackId: Number(trackId), fields };
}
