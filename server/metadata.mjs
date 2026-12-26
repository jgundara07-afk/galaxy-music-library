import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError } from './errors.mjs';
import { moveFileSync, safeUnlink } from './fsUtil.mjs';
import { parsePositiveInt, parseYear } from './text.mjs';
import { generateThumbnails, probeMedia, randomId, retagAudio, sha256File } from './tools.mjs';
import { applyReviewedCandidate, recordUserEditFields } from './provenance.mjs';
import { CREDIT_ROLES, RELEASE_STATUSES, VERSION_TYPES } from './db.mjs';
import { normalizeDate } from './rules.mjs';

const MAX_COVER_BYTES = 8 * 1024 * 1024;
export const MAX_BATCH_TRACKS = 200;

export const METADATA_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'year', 'genre', 'trackNumber', 'discNumber'];

function detectImage(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export function decodeCoverInput(cover) {
  if (!cover || typeof cover !== 'object') {
    throw new AppError('invalid_cover', 'That cover image could not be read.', {
      recovery: 'Choose a JPG, PNG, or WebP image under 8 MB.',
    });
  }
  let base64 = String(cover.dataBase64 || '');
  const dataUrl = base64.match(/^data:([^;]+);base64,(.*)$/s);
  if (dataUrl) base64 = dataUrl[2];
  base64 = base64.replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new AppError('invalid_cover', 'That cover image could not be read.', {
      recovery: 'Choose a JPG, PNG, or WebP image under 8 MB.',
    });
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_COVER_BYTES) {
    throw new AppError('cover_too_large', 'That cover image is larger than 8 MB.', {
      recovery: 'Choose a smaller JPG, PNG, or WebP image, then try again.',
    });
  }
  const ext = detectImage(buffer);
  if (!ext) {
    throw new AppError('invalid_cover', 'That file is not a JPG, PNG, or WebP image.', {
      recovery: 'Choose a JPG, PNG, or WebP image, then try again.',
    });
  }
  return { buffer, ext };
}

function validateOne(key, value) {
  switch (key) {
    case 'title': {
      const title = String(value ?? '').trim();
      if (!title) throw new AppError('invalid_title', 'Add a title before saving.', { recovery: 'Type the track title, then save again.' });
      if (title.length > 200) throw new AppError('invalid_title', 'That title is too long.', { recovery: 'Keep the title under 200 characters.' });
      return title;
    }
    case 'artist': {
      const artist = String(value ?? '').trim();
      if (!artist) throw new AppError('invalid_artist', 'Add an artist before saving.', { recovery: 'Type the artist name, then save again.' });
      if (artist.length > 160) throw new AppError('invalid_artist', 'That artist name is too long.', { recovery: 'Keep the artist name under 160 characters.' });
      return artist;
    }
    case 'albumArtist': {
      const albumArtist = String(value ?? '').trim();
      if (albumArtist.length > 160) throw new AppError('invalid_album_artist', 'That album artist name is too long.', { recovery: 'Keep the album artist under 160 characters.' });
      return albumArtist || null;
    }
    case 'album': {
      const album = String(value ?? '').trim();
      if (album.length > 200) throw new AppError('invalid_album', 'That album name is too long.', { recovery: 'Keep the album name under 200 characters.' });
      return album || null;
    }
    case 'trackNumber': {
      let n = value;
      if (typeof n === 'string') n = n.trim() === '' ? null : parsePositiveInt(n);
      if (n === '' || n === undefined) n = null;
      if (n === null) return null;
      n = Number(n);
      if (!Number.isInteger(n) || n < 1 || n > 999) {
        throw new AppError('invalid_track_number', 'Track number must be a whole number between 1 and 999.', {
          recovery: 'Enter a track number like 1 or leave it blank.',
        });
      }
      return n;
    }
    case 'discNumber': {
      let n = value;
      if (typeof n === 'string') n = n.trim() === '' ? null : parsePositiveInt(n);
      if (n === '' || n === undefined) n = null;
      if (n === null) return null;
      n = Number(n);
      if (!Number.isInteger(n) || n < 1 || n > 99) {
        throw new AppError('invalid_disc_number', 'Disc number must be a whole number between 1 and 99.', {
          recovery: 'Enter a disc number like 1 or leave it blank.',
        });
      }
      return n;
    }
    case 'year': {
      let y = value;
      if (typeof y === 'string') y = y.trim() === '' ? null : parseYear(y);
      if (y === '' || y === undefined) y = null;
      if (y === null) return null;
      y = Number(y);
      if (!Number.isInteger(y) || y < 1900 || y > 2100) {
        throw new AppError('invalid_year', 'Year must be between 1900 and 2100.', {
          recovery: 'Enter a four-digit year like 2024 or leave it blank.',
        });
      }
      return y;
    }
    case 'genre': {
      const genre = value ? String(value).trim().slice(0, 80) : '';
      return genre || null;
    }
    default:
      return undefined;
  }
}

/** Full validation for the single-track editor payload. */
export function validateMetadataInput(payload) {
  const fields = {
    title: validateOne('title', payload.title),
    artist: validateOne('artist', payload.artist),
    album: validateOne('album', payload.album),
    albumArtist: payload.albumArtist !== undefined ? validateOne('albumArtist', payload.albumArtist) : undefined,
    trackNumber: validateOne('trackNumber', payload.trackNumber),
    discNumber: payload.discNumber !== undefined ? validateOne('discNumber', payload.discNumber) : undefined,
    year: validateOne('year', payload.year),
    genre: validateOne('genre', payload.genre),
  };
  return fields;
}

/** Partial validation for batch edits. Only keys that are present are validated. */
export function validatePartialChanges(changes) {
  if (!changes || typeof changes !== 'object') {
    throw new AppError('invalid_changes', 'No changes were given.', { recovery: 'Fill in at least one field to change.' });
  }
  const out = {};
  for (const key of METADATA_FIELDS) {
    if (changes[key] === undefined) continue;
    out[key] = validateOne(key, changes[key]);
  }
  if (Object.keys(out).length === 0) {
    throw new AppError('no_changes', 'Choose at least one field to change.', { recovery: 'Fill in the fields you want to apply, then preview again.' });
  }
  return out;
}

function trackToFields(track) {
  return {
    title: track.title,
    artist: track.artist,
    album: track.album || null,
    albumArtist: track.albumArtist || track.artist,
    trackNumber: track.trackNumber ?? null,
    discNumber: track.discNumber ?? null,
    year: track.year ?? null,
    genre: track.genre ?? null,
  };
}

/**
 * Single metadata service for every tag write: the editor, the review queue,
 * batch edits, inbox imports, vault edits, and MCP writes. Every write takes a
 * backup snapshot first, verifies the new file, replaces atomically, updates the
 * database in a transaction, and records an undo entry.
 */
export class MetadataService {
  constructor(store, deps = {}) {
    this.store = store;
    this.deps = {
      retagAudio,
      probeMedia,
      sha256File,
      generateThumbnails,
      ...deps,
    };
  }

  #stamp() {
    return new Date().toISOString().replace(/[:.]/g, '-');
  }

  #backupFile(trackId, filePath) {
    if (!filePath || !fs.existsSync(filePath)) return null;
    fs.mkdirSync(this.store.tagsBackupDir, { recursive: true });
    const safeName = path.basename(filePath).replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80);
    const backupPath = path.join(this.store.tagsBackupDir, `${this.#stamp()}-${Number(trackId)}-${randomId(3)}-${safeName}`);
    fs.copyFileSync(filePath, backupPath);
    return backupPath;
  }

  #restoreFile(backupPath, targetPath) {
    if (!backupPath || !fs.existsSync(backupPath)) throw new AppError('backup_missing', 'The backup copy for this track is missing.', { recovery: 'The track could not be rolled back. Check the Backups/tags folder.' });
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const temp = path.join(path.dirname(targetPath), `.galaxy-restore-${randomId()}`);
    fs.copyFileSync(backupPath, temp);
    moveFileSync(temp, targetPath);
  }

  buildDiff(trackId, changes) {
    const track = this.store.getTrack(trackId);
    if (!track) return null;
    const current = trackToFields(track);
    const diff = [];
    for (const [field, value] of Object.entries(changes)) {
      if (METADATA_FIELDS.includes(field) && (current[field] ?? null) !== (value ?? null)) {
        diff.push({ field, from: current[field] ?? null, to: value ?? null });
      }
    }
    return { trackId: track.id, title: track.title, artist: track.artist, current, diff, changed: diff.length > 0 };
  }

  previewBatch(trackIds, rawChanges) {
    const changes = validatePartialChanges(rawChanges);
    const ids = [...new Set((trackIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (ids.length === 0) throw new AppError('no_tracks', 'Select at least one track.', { recovery: 'Pick the tracks you want to change, then preview again.' });
    if (ids.length > MAX_BATCH_TRACKS) throw new AppError('batch_too_large', `A batch can change up to ${MAX_BATCH_TRACKS} tracks at once.`, { recovery: 'Select fewer tracks and try again.' });
    const tracks = [];
    const missing = [];
    for (const id of ids) {
      const entry = this.buildDiff(id, changes);
      if (!entry) missing.push(id);
      else if (entry.changed) tracks.push(entry);
    }
    return { changes, requested: ids.length, affected: tracks.length, unchanged: ids.length - missing.length - tracks.length, missing, tracks };
  }

  /** Applies validated field changes plus an optional cover to one managed track. */
  async applyToTrack(trackId, rawChanges, options = {}) {
    const track = this.store.getTrack(trackId);
    const file = this.store.getTrackFile(trackId);
    if (!track || !file) {
      throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
    }
    const changes = {};
    for (const key of METADATA_FIELDS) {
      if (rawChanges[key] !== undefined) changes[key] = rawChanges[key];
    }
    const coverChange = rawChanges.cover ? decodeCoverInput(rawChanges.cover) : null;
    const removeCover = rawChanges.removeCover === true && !rawChanges.cover;
    const source = options.source || 'edit';

    const prior = {
      fields: trackToFields(track),
      fileHash: file.file_hash,
      sizeBytes: Number(file.size_bytes) || 0,
      bitrate: file.bitrate == null ? null : Number(file.bitrate),
      coverFile: file.cover_file || null,
      thumbFile: file.thumb_file || null,
      confidence: Number(file.metadata_confidence) || 0,
      needsReview: Boolean(file.needs_review),
    };

    const next = { ...prior.fields };
    for (const [key, value] of Object.entries(changes)) next[key] = value;
    if (next.albumArtist === null || next.albumArtist === undefined || next.albumArtist === '') next.albumArtist = next.artist;

    const diff = [];
    for (const field of METADATA_FIELDS) {
      if ((prior.fields[field] ?? null) !== (next[field] ?? null)) diff.push({ field, from: prior.fields[field] ?? null, to: next[field] ?? null });
    }
    const coverChanged = Boolean(coverChange) || removeCover;
    if (diff.length === 0 && !coverChanged) {
      // Confirming a review without field changes still records the decision.
      if (options.confidence === undefined) {
        return { trackId: track.id, changed: false, batchId: options.batchId || null, diff: [], track: this.store.getTrack(trackId) };
      }
      const confirmBatchId = options.batchId || `mb-${randomId(6)}`;
      const confirmBackup = this.#backupFile(track.id, file.file_path);
      const confirmAfter = { ...prior, fields: { ...next }, confidence: options.confidence, needsReview: options.needsReview ?? false };
      this.store.transaction(() => {
        this.store.updateTrackMetadata(track.id, { confidence: confirmAfter.confidence, needsReview: confirmAfter.needsReview });
        this.store.addUndoEntry({ batchId: confirmBatchId, trackId: track.id, backupPath: confirmBackup, prior, after: confirmAfter, source });
      });
      return { trackId: track.id, changed: true, batchId: confirmBatchId, backupPath: confirmBackup, diff: [], track: this.store.getTrack(trackId) };
    }

    const batchId = options.batchId || `mb-${randomId(6)}`;
    const ext = path.extname(file.file_path).toLowerCase();
    const canRetag = fs.existsSync(file.file_path);
    const ts = nowIso();

    // 1. Backup snapshot before anything else.
    const backupPath = this.#backupFile(track.id, file.file_path);

    let newCoverFile = null;
    let newCoverPath = null;
    let newThumbFile = file.thumb_file || null;
    let coverFileField = undefined;
    let thumbFileField = undefined;
    if (coverChange) {
      newCoverFile = `cover-edit-${randomId(8)}.${coverChange.ext}`;
      newCoverPath = path.join(this.store.coversDir, newCoverFile);
      fs.writeFileSync(newCoverPath, coverChange.buffer);
      coverFileField = newCoverFile;
      const thumbs = await this.deps.generateThumbnails(newCoverPath, this.store.thumbsDir, path.basename(newCoverFile, path.extname(newCoverFile)));
      newThumbFile = thumbs.files.medium || null;
      thumbFileField = newThumbFile;
    } else if (removeCover) {
      coverFileField = null;
      thumbFileField = null;
      newThumbFile = null;
    }

    const existingCoverPath = prior.coverFile ? path.join(this.store.coversDir, prior.coverFile) : null;
    const coverForTags = newCoverPath || (coverChange || removeCover ? null : existingCoverPath && fs.existsSync(existingCoverPath) ? existingCoverPath : null);

    let tempOutput = null;
    let replaced = false;
    let newHash = prior.fileHash;
    let newSize = prior.sizeBytes;
    let newBitrate = prior.bitrate;
    try {
      // 2. Write tags into a temp file next to the managed copy, then verify it.
      if (canRetag) {
        tempOutput = path.join(path.dirname(file.file_path), `.galaxy-write-${randomId()}${ext}`);
        const tags = {
          title: next.title,
          artist: next.artist,
          album: next.album,
          albumArtist: next.albumArtist,
          trackNumber: next.trackNumber,
          discNumber: next.discNumber,
          year: next.year,
          genre: next.genre,
        };
        await this.deps.retagAudio(file.file_path, tempOutput, tags, ext === '.mp3' ? coverForTags : null, ext);
        let probe;
        try {
          probe = await this.deps.probeMedia(tempOutput);
        } catch (error) {
          throw new AppError('tag_verify_failed', 'The updated file did not pass verification, so nothing was changed.', {
            recovery: 'The original file was kept. Try saving again.',
            detail: error.message,
          });
        }
        const beforeMs = Number(file.duration_ms) || 0;
        if (probe.durationMs <= 0 || Math.abs(probe.durationMs - beforeMs) > Math.max(250, beforeMs * 0.05)) {
          throw new AppError('tag_verify_failed', 'The updated file did not pass verification, so nothing was changed.', {
            recovery: 'The original file was kept. Try saving again.',
          });
        }
        newHash = await this.deps.sha256File(tempOutput);
        newSize = fs.statSync(tempOutput).size;
        newBitrate = probe.bitrate || newBitrate;
        // 3. Atomic replace (rename over the managed copy).
        moveFileSync(tempOutput, file.file_path);
        tempOutput = null;
        replaced = true;
      }

      // 4. Database transaction + undo journal.
      const after = {
        fields: { ...next },
        fileHash: newHash,
        sizeBytes: newSize,
        bitrate: newBitrate,
        coverFile: coverFileField === undefined ? prior.coverFile : coverFileField,
        thumbFile: thumbFileField === undefined ? prior.thumbFile : thumbFileField,
        confidence: options.confidence ?? 100,
        needsReview: options.needsReview ?? false,
      };
      try {
        this.store.transaction(() => {
          const update = {
            title: next.title,
            artist: next.artist,
            album: next.album || '',
            albumArtist: next.albumArtist,
            trackNumber: next.trackNumber,
            discNumber: next.discNumber,
            year: next.year,
            genre: next.genre,
            confidence: after.confidence,
            needsReview: after.needsReview,
          };
          if (coverFileField !== undefined) update.coverFile = coverFileField;
          if (thumbFileField !== undefined) update.thumbFile = thumbFileField;
          this.store.updateTrackMetadata(track.id, update);
          if (replaced) {
            this.store.updateTrackAfterRetag(track.id, { fileHash: newHash, sizeBytes: newSize, bitrate: newBitrate });
          }
          this.store.addUndoEntry({ batchId, trackId: track.id, backupPath, prior, after, source });
          // Every user edit writes user-tier provenance so enrichment never overwrites it.
          const editFields = Object.fromEntries(diff.map((entry) => [entry.field, entry.to]));
          if (Object.keys(editFields).length > 0) {
            recordUserEditFields(this.store, track.id, editFields, {
              source,
              batchId,
              backupPath,
              sourceName: source === 'mcp' ? 'Agent edit via MCP' : source === 'review' ? 'Review queue edit' : 'Manual edit in Galaxy',
            });
          }
        });
      } catch (error) {
        // Roll the file back if the database write failed.
        if (replaced && backupPath) {
          try {
            this.#restoreFile(backupPath, file.file_path);
          } catch {
            // best effort; the backup copy still exists in Backups/tags
          }
        }
        throw error;
      }
    } catch (error) {
      if (tempOutput) safeUnlink(tempOutput);
      if (newCoverPath) safeUnlink(newCoverPath);
      throw error;
    }

    // 5. Cleanup old cover art if nothing else uses it.
    if ((newCoverFile || removeCover) && prior.coverFile && prior.coverFile !== newCoverFile) {
      if (!this.store.isCoverReferenced(prior.coverFile)) safeUnlink(path.join(this.store.coversDir, prior.coverFile));
    }
    if (prior.thumbFile && prior.thumbFile !== newThumbFile && !this.#thumbReferenced(prior.thumbFile)) {
      safeUnlink(path.join(this.store.thumbsDir, prior.thumbFile));
    }

    return { trackId: track.id, changed: true, batchId, backupPath, diff, track: this.store.getTrack(trackId) };
  }

  #thumbReferenced(thumbFile) {
    return Boolean(this.store.db.prepare('SELECT 1 AS found FROM tracks WHERE thumb_file = ? LIMIT 1').get(thumbFile));
  }

  async applyBatch(trackIds, rawChanges, options = {}) {
    const preview = this.previewBatch(trackIds, rawChanges);
    const batchId = options.batchId || `mb-${randomId(6)}`;
    const results = [];
    for (const entry of preview.tracks) {
      try {
        const result = await this.applyToTrack(entry.trackId, preview.changes, { ...options, batchId, source: options.source || 'batch' });
        results.push({ trackId: entry.trackId, ok: true, changed: result.changed, title: result.track?.title || entry.title });
      } catch (error) {
        results.push({
          trackId: entry.trackId,
          ok: false,
          title: entry.title,
          error: { code: error.code || 'write_failed', message: error.message || 'This track could not be updated.' },
        });
      }
    }
    const applied = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok);
    return { batchId, changes: preview.changes, applied, failed, results, unaffected: preview.unchanged, missing: preview.missing };
  }

  /** Restores managed files and DB rows from the Backups/tags snapshots. */
  rollbackBatch(batchId, trackId = null) {
    const entries = this.store.listUndoBatch(batchId).filter((entry) => entry.status === 'applied' && (trackId === null || entry.trackId === Number(trackId)));
    if (entries.length === 0) {
      throw new AppError('nothing_to_rollback', 'There is nothing to roll back for this batch.', { status: 404, recovery: 'The batch may already have been rolled back.' });
    }
    const results = [];
    for (const entry of entries) {
      const file = this.store.getTrackFile(entry.trackId);
      if (!file || !this.store.getTrack(entry.trackId)) {
        results.push({ trackId: entry.trackId, ok: false, error: 'The track is no longer in your library.' });
        continue;
      }
      const hadBackup = Boolean(entry.backupPath && fs.existsSync(entry.backupPath));
      const fileChanged = entry.prior.fileHash !== entry.after.fileHash || entry.prior.sizeBytes !== entry.after.sizeBytes;
      try {
        if (fileChanged || hadBackup) {
          if (hadBackup) this.#restoreFile(entry.backupPath, file.file_path);
        }
        this.store.transaction(() => {
          const f = entry.prior.fields;
          this.store.updateTrackMetadata(entry.trackId, {
            title: f.title,
            artist: f.artist,
            album: f.album || '',
            albumArtist: f.albumArtist,
            trackNumber: f.trackNumber,
            discNumber: f.discNumber,
            year: f.year,
            genre: f.genre,
            coverFile: entry.prior.coverFile,
            thumbFile: entry.prior.thumbFile,
            confidence: entry.prior.confidence,
            needsReview: entry.prior.needsReview,
          });
          if (hadBackup) {
            this.store.updateTrackAfterRetag(entry.trackId, { fileHash: entry.prior.fileHash, sizeBytes: entry.prior.sizeBytes, bitrate: entry.prior.bitrate });
          }
          this.store.markUndoReverted(entry.id);
        });
        results.push({ trackId: entry.trackId, ok: true });
      } catch (error) {
        results.push({ trackId: entry.trackId, ok: false, error: error.message || 'Rollback failed for this track.' });
      }
    }
    return { batchId, rolledBack: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), results };
  }

  async acceptReview(reviewId, overrideFields = null) {
    const review = this.store.getReview(reviewId);
    if (!review) throw new AppError('review_not_found', 'That review item no longer exists.', { status: 404, recovery: 'Go back to the review queue.' });
    if (review.status !== 'pending') throw new AppError('review_resolved', 'That review item was already handled.', { status: 409, recovery: 'Refresh the review queue.' });
    const sourceFields = { ...(review.candidate || {}), ...(overrideFields || {}) };
    if (review.kind === 'research') {
      // Research candidates are written only through the research provenance path:
      // model_inference tier, validator confidence, citation and model stored.
      const fields = {};
      for (const key of METADATA_FIELDS) {
        if (sourceFields[key] !== undefined) fields[key] = validatePartialChanges({ [key]: sourceFields[key] })[key];
      }
      for (const [key, raw] of Object.entries(sourceFields)) {
        if (METADATA_FIELDS.includes(key)) continue;
        if (key.endsWith('_date')) {
          const value = normalizeDate(raw);
          if (value) fields[key] = value;
        } else if (key === 'release_status' && RELEASE_STATUSES.includes(raw)) fields[key] = raw;
        else if (key === 'version_type' && VERSION_TYPES.includes(raw)) fields[key] = raw;
        else if (['era', 'subgenre', 'language', 'musical_key', 'explicit', 'bpm', 'energy', 'danceability', 'valence', 'loudness_lufs'].includes(key)) fields[key] = raw;
        else if (key === 'credits' && Array.isArray(raw)) {
          const list = raw
            .map((entry) => ({ personName: String(entry?.personName || entry?.person || '').trim(), role: String(entry?.role || '').trim(), personMbid: entry?.personMbid || null }))
            .filter((entry) => entry.personName && CREDIT_ROLES.includes(entry.role));
          if (list.length > 0) fields.credits = list;
        } else if (key === 'samples' && Array.isArray(raw)) {
          const list = raw
            .map((entry) => ({ sampledTitle: String(entry?.sampledTitle || entry?.title || '').trim(), sampledArtist: String(entry?.sampledArtist || entry?.artist || '').trim(), sampledYear: entry?.sampledYear ?? null }))
            .filter((entry) => entry.sampledTitle && entry.sampledArtist);
          if (list.length > 0) fields.samples = list;
        }
      }
      if (Object.keys(fields).length === 0) {
        throw new AppError('no_changes', 'This research item has no usable fields.', { recovery: 'Reject the candidate to clear it.' });
      }
      const result = applyReviewedCandidate(this.store, review.trackId, fields, review.candidates || []);
      this.store.resolveReview(review.id, 'accepted', fields);
      return { trackId: review.trackId, changed: result.changed, diff: [], applied: result.applied, track: this.store.getTrack(review.trackId) };
    }
    const changes = {};
    for (const key of METADATA_FIELDS) {
      const value = overrideFields && overrideFields[key] !== undefined ? overrideFields[key] : review.candidate[key];
      if (value === undefined) continue;
      // Keep validator rules consistent with batch edits.
      const validated = validatePartialChanges({ [key]: value });
      changes[key] = validated[key];
    }
    // Extra schema v6 fields (distinct dates, version, release status) from enrichment reviews.
    const extraChanges = {};
    for (const [key, raw] of Object.entries(sourceFields)) {
      if (METADATA_FIELDS.includes(key)) continue;
      if (key.endsWith('_date')) {
        const value = normalizeDate(raw);
        if (value) extraChanges[key] = value;
        continue;
      }
      if (key === 'release_status' && RELEASE_STATUSES.includes(raw)) extraChanges[key] = raw;
      else if (key === 'version_type' && VERSION_TYPES.includes(raw)) extraChanges[key] = raw;
      else if (['era', 'subgenre', 'language', 'musical_key', 'explicit', 'bpm', 'energy', 'danceability', 'valence', 'loudness_lufs'].includes(key)) extraChanges[key] = raw;
    }
    if (Object.keys(changes).length === 0 && Object.keys(extraChanges).length === 0) {
      throw new AppError('no_changes', 'This review item has no suggested changes.', { recovery: 'Edit the track by hand instead.' });
    }
    const appliedChanges = { ...changes, ...extraChanges };
    let result = { trackId: review.trackId, changed: false, diff: [], track: this.store.getTrack(review.trackId) };
    if (Object.keys(changes).length > 0) {
      result = await this.applyToTrack(review.trackId, changes, { source: 'review', confidence: 100, needsReview: false });
    }
    if (Object.keys(extraChanges).length > 0) {
      const extraResult = applyReviewedCandidate(this.store, review.trackId, extraChanges, review.candidates || []);
      result = { ...result, changed: result.changed || extraResult.changed, track: this.store.getTrack(review.trackId) };
    }
    this.store.resolveReview(review.id, 'accepted', appliedChanges);
    return result;
  }

  rejectReview(reviewId) {
    const review = this.store.getReview(reviewId);
    if (!review) throw new AppError('review_not_found', 'That review item no longer exists.', { status: 404, recovery: 'Go back to the review queue.' });
    this.store.resolveReview(review.id, 'rejected');
    return this.store.getReview(review.id);
  }
}

function nowIso() {
  return new Date().toISOString();
}

/** Keeps the old single-track entry point, now routed through MetadataService. */
export async function saveTrackMetadata(store, trackId, payload, deps = {}) {
  const existing = store.getTrack(trackId);
  if (!existing) {
    throw new AppError('track_not_found', 'That track is no longer in your library.', {
      status: 404,
      recovery: 'Go back to the library and choose another track.',
    });
  }
  const fields = validateMetadataInput(payload);
  const service = deps.service || new MetadataService(store, deps);
  const changes = {
    title: fields.title,
    artist: fields.artist,
    album: fields.album,
    albumArtist: fields.albumArtist !== undefined ? fields.albumArtist : fields.artist,
    trackNumber: fields.trackNumber,
    discNumber: fields.discNumber !== undefined ? fields.discNumber : existing.discNumber ?? null,
    year: fields.year,
    genre: fields.genre,
  };
  if (payload.cover) changes.cover = payload.cover;
  if (payload.removeCover === true && !payload.cover) changes.removeCover = true;
  const result = await service.applyToTrack(trackId, changes, { source: 'single', confidence: 100, needsReview: false });
  store.resolvePendingReviewsForTrack(trackId, 'accepted', { fields });
  return store.getTrack(trackId);
}
