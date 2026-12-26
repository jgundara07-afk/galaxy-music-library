/**
 * Lossless upgrade queue, wishlist, careful replace flow and storage budget
 * (Slice 3, spec 6.5). Galaxy never downloads, converts or replaces a file on
 * its own. A replace only runs when the user supplies an imported better file
 * and confirms it. Every old asset goes to the archive folder. Undo restores it.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError } from './errors.mjs';
import { decodePcm, welchPsd } from './audioAnalysis.mjs';
import { analyzeTrackQuality } from './quality.mjs';
import { sha256File } from './tools.mjs';
import { FINGERPRINT_MIN_SIMILARITY, baseTitle, compareFingerprints, evaluateMatch, normalizeText, versionSignature } from './upgradeMatch.mjs';

export const REPLACEMENT_DESTINATIONS = ['Bandcamp', 'Qobuz', 'CD', 'Artist purchase'];
export const ARCHIVE_RELATIVE = path.join('Archive', 'replacements');

export const STORAGE_PROJECTIONS = {
  minutesPerTrack: 4,
  flac1000: { tracks: 1000, minutesPerTrack: 4, gbMin: 20, gbMax: 28, note: '1000 FLAC tracks at about 4 minutes each. Estimate only; real size depends on bit depth, sample rate and content.' },
  mp3_320_1000: { tracks: 1000, minutesPerTrack: 4, bitrateKbps: 320, gb: 9.6, note: '1000 MP3 320 kbps tracks at about 4 minutes each. Lossy: lossless cannot be restored from it.' },
};

const LABEL_STRENGTH = {
  unknown: 0,
  suspect_transcode: 1,
  lossy_source_ceiling: 2,
  lossy_high: 3,
  lossless_container_unverified: 4,
  verified_lossless: 5,
};

const LABEL_TEXT = {
  verified_lossless: 'Verified Lossless',
  lossless_container_unverified: 'Lossless Container Unverified',
  suspect_transcode: 'Suspect Transcode',
  lossy_high: 'Lossy High',
  lossy_source_ceiling: 'Lossy Source Ceiling',
  unknown: 'Unknown',
};

const nowIso = () => new Date().toISOString();
const GiB = 1024 ** 3;
const gb = (bytes) => Math.round((Number(bytes || 0) / GiB) * 1000) / 1000;

function randomId() {
  return crypto.randomBytes(6).toString('hex');
}

function centeredUnit(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const centered = values.map((value) => value - mean);
  const norm = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? centered.map((value) => value / norm) : centered;
}

/**
 * Local acoustic fingerprint from decoded PCM: a coarse log-spectrum shape
 * plus a loudness envelope. No network, no fpcalc required. Two encodes of the
 * same recording (lossy and lossless) score high; different recordings score low.
 */
export async function computeAudioFingerprint(filePath) {
  const decoded = await decodePcm(filePath);
  if (!decoded.ok || !decoded.samples || decoded.samples.length === 0) {
    return { ok: false, method: 'local_pcm_spectral_envelope_v1', error: decoded.error || 'The audio could not be decoded for fingerprinting.' };
  }
  const psd = welchPsd(decoded.samples, decoded.sampleRate, { maxFrames: 160 });
  if (!psd) return { ok: false, method: 'local_pcm_spectral_envelope_v1', error: 'The decoded audio was too short to fingerprint.' };
  const bandCount = 24;
  const minHz = 100;
  const maxHz = 16000;
  const edges = [];
  for (let i = 0; i <= bandCount; i += 1) edges.push(minHz * (maxHz / minHz) ** (i / bandCount));
  const binAt = (hz) => Math.max(0, Math.min(psd.psdDb.length - 1, Math.round(hz / psd.binHz)));
  const bands = [];
  for (let i = 0; i < bandCount; i += 1) {
    const start = binAt(edges[i]);
    const end = Math.max(start, binAt(edges[i + 1]) - 1);
    let sum = 0;
    let count = 0;
    for (let b = start; b <= end; b += 1) {
      sum += psd.psdDb[b];
      count += 1;
    }
    bands.push(count > 0 ? sum / count : -120);
  }
  const spectral = centeredUnit(bands);

  const segments = 48;
  const segLen = Math.max(1, Math.floor(decoded.samples.length / segments));
  const envelopeDb = [];
  for (let s = 0; s < segments; s += 1) {
    let sumSq = 0;
    const start = s * segLen;
    const end = Math.min(decoded.samples.length, start + segLen);
    for (let i = start; i < end; i += 1) sumSq += decoded.samples[i] * decoded.samples[i];
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    envelopeDb.push(20 * Math.log10(Math.max(rms, 1e-6)));
  }
  const envelope = centeredUnit(envelopeDb);
  return { ok: true, method: 'local_pcm_spectral_envelope_v1', spectral, envelope };
}

export function computeUpgradeQueue(store) {
  const rows = store.db
    .prepare(
      `SELECT t.id, t.title, COALESCE(ar.name, '') AS artist, al.title AS album,
              t.duration_ms, t.format, t.size_bytes, t.liked, t.isrc, t.musicbrainz_recording_id,
              t.version_type, t.added_at,
              COALESCE(tq.quality_label, 'unknown') AS quality_label,
              COALESCE(tq.source_ceiling, 'unknown') AS source_ceiling,
              tq.acquisition_source,
              (SELECT COUNT(*) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS plays,
              (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.track_id = t.id) AS playlist_count
       FROM tracks t
       JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       LEFT JOIN track_quality tq ON tq.track_id = t.id
       ORDER BY t.id`,
    )
    .all();
  const candidates = [];
  for (const row of rows) {
    const label = LABEL_TEXT[row.quality_label] ? row.quality_label : 'unknown';
    if (label === 'verified_lossless') continue;
    const plays = Number(row.plays || 0);
    const liked = Boolean(row.liked);
    const playlistCount = Number(row.playlist_count || 0);
    const reasons = [];
    let score = 3; // Missing verified lossless is the base reason.
    if (plays > 0) {
      reasons.push(`Played ${plays} ${plays === 1 ? 'time' : 'times'}`);
      score += Math.min(plays, 60);
    }
    if (liked) {
      reasons.push('Liked');
      score += 6;
    }
    if (playlistCount > 0) {
      reasons.push(`In ${playlistCount} ${playlistCount === 1 ? 'playlist' : 'playlists'}`);
      score += Math.min(playlistCount * 2, 8);
    }
    if (label === 'suspect_transcode') {
      reasons.push('Suspect Transcode: evidence of a likely lossy ancestor');
      score += 12;
    } else if (label === 'lossy_source_ceiling') {
      reasons.push('Lossy source ceiling (permanent): lossless cannot be restored from a lossy source');
      score += 10;
    } else if (label === 'lossy_high') {
      reasons.push('Lossy High: a lossless copy would remove lossy generation loss');
      score += 8;
    } else if (label === 'lossless_container_unverified') {
      reasons.push('Lossless Container Unverified: not verified lossless yet');
      score += 5;
    } else {
      reasons.push('Unknown: analysis is pending, so it is not verified lossless');
      score += 1;
    }
    if (label !== 'verified_lossless' && label !== 'lossless_container_unverified' && label !== 'unknown') reasons.push('Not verified lossless');
    candidates.push({
      trackId: Number(row.id),
      title: row.title,
      artist: row.artist,
      album: row.album || null,
      durationMs: Number(row.duration_ms || 0),
      format: row.format,
      sizeBytes: Number(row.size_bytes || 0),
      liked,
      plays,
      playlistCount,
      qualityLabel: label,
      labelText: LABEL_TEXT[label],
      sourceCeiling: row.source_ceiling || 'unknown',
      acquisitionSource: row.acquisition_source || null,
      isrc: row.isrc || null,
      musicbrainzRecordingId: row.musicbrainz_recording_id || null,
      versionType: row.version_type || 'unknown',
      score,
      reasons,
    });
  }
  candidates.sort((a, b) => b.score - a.score || b.plays - a.plays || Number(b.liked) - Number(a.liked) || a.trackId - b.trackId);
  candidates.forEach((candidate, index) => {
    candidate.rank = index + 1;
  });
  const byLabel = {};
  for (const candidate of candidates) byLabel[candidate.qualityLabel] = (byLabel[candidate.qualityLabel] || 0) + 1;
  return {
    generatedAt: nowIso(),
    archiveDir: path.join(store.dataDir, ARCHIVE_RELATIVE),
    candidates,
    summary: {
      totalTracks: rows.length,
      candidates: candidates.length,
      verifiedLossless: rows.length - candidates.length,
      byLabel,
      withPlays: candidates.filter((candidate) => candidate.plays > 0).length,
      liked: candidates.filter((candidate) => candidate.liked).length,
      suspectOrLossyCeiling: candidates.filter((candidate) => ['suspect_transcode', 'lossy_source_ceiling'].includes(candidate.qualityLabel)).length,
    },
    wishlist: {
      generatedAt: nowIso(),
      columns: ['title', 'artist', 'isrc', 'musicbrainzRecordingId', 'qualityLabel', 'plays', 'liked', 'reasons'],
      purchaseFrom: REPLACEMENT_DESTINATIONS,
      note: 'Buy or rip a lossless copy from one of these sources. Galaxy does not download, search or add tracks for you in this slice.',
      rows: candidates.map((candidate) => ({
        title: candidate.title,
        artist: candidate.artist,
        isrc: candidate.isrc || '',
        musicbrainzRecordingId: candidate.musicbrainzRecordingId || '',
        qualityLabel: candidate.labelText,
        plays: candidate.plays,
        liked: candidate.liked,
        purchaseFrom: REPLACEMENT_DESTINATIONS,
        reasons: candidate.reasons.join('; '),
      })),
    },
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function wishlistCsv(queue) {
  const header = ['title', 'artist', 'isrc', 'musicbrainz_recording_id', 'quality_label', 'plays', 'liked', 'purchase_from', 'reasons'];
  const lines = [header.join(',')];
  for (const row of queue.wishlist.rows) {
    lines.push(
      [
        row.title,
        row.artist,
        row.isrc,
        row.musicbrainzRecordingId,
        row.qualityLabel,
        row.plays,
        row.liked ? 'yes' : 'no',
        row.purchaseFrom.join(' / '),
        row.reasons,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function computeStorageBudget(store) {
  const queue = computeUpgradeQueue(store);
  const rows = store.db
    .prepare(
      `SELECT COALESCE(tq.quality_label, 'unknown') AS quality_label, COUNT(*) AS tracks, COALESCE(SUM(t.size_bytes), 0) AS bytes
       FROM tracks t LEFT JOIN track_quality tq ON tq.track_id = t.id
       GROUP BY COALESCE(tq.quality_label, 'unknown')`,
    )
    .all();
  const byLabelMap = Object.fromEntries(Object.keys(LABEL_TEXT).map((label) => [label, { label, labelText: LABEL_TEXT[label], tracks: 0, bytes: 0, gb: 0 }]));
  let totalBytes = 0;
  let totalTracks = 0;
  for (const row of rows) {
    const label = byLabelMap[row.quality_label] ? row.quality_label : 'unknown';
    const bytes = Number(row.bytes || 0);
    byLabelMap[label].tracks += Number(row.tracks || 0);
    byLabelMap[label].bytes += bytes;
    totalBytes += bytes;
    totalTracks += Number(row.tracks || 0);
  }
  for (const entry of Object.values(byLabelMap)) entry.gb = gb(entry.bytes);
  const archiveRoot = path.join(store.dataDir, ARCHIVE_RELATIVE);
  let archiveBytes = 0;
  let archiveFiles = 0;
  try {
    if (fs.existsSync(archiveRoot)) {
      const walk = (dir) => {
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, item.name);
          if (item.isDirectory()) walk(full);
          else {
            archiveBytes += fs.statSync(full).size;
            archiveFiles += 1;
          }
        }
      };
      walk(archiveRoot);
    }
  } catch {
    // Archive listing is best effort; storage numbers still work without it.
  }
  const secondsPerTrack = STORAGE_PROJECTIONS.minutesPerTrack * 60;
  const flacGbMin = STORAGE_PROJECTIONS.flac1000.gbMin;
  const flacGbMax = STORAGE_PROJECTIONS.flac1000.gbMax;
  const bytesPerSecondMin = (flacGbMin * GiB) / (STORAGE_PROJECTIONS.flac1000.tracks * secondsPerTrack);
  const bytesPerSecondMax = (flacGbMax * GiB) / (STORAGE_PROJECTIONS.flac1000.tracks * secondsPerTrack);
  let queueCurrentBytes = 0;
  let queueDurationMs = 0;
  for (const candidate of queue.candidates) {
    queueCurrentBytes += candidate.sizeBytes;
    queueDurationMs += candidate.durationMs;
  }
  const queueSeconds = queueDurationMs / 1000;
  const projectedMinBytes = queueSeconds * bytesPerSecondMin;
  const projectedMaxBytes = queueSeconds * bytesPerSecondMax;
  const budgetGb = Number(store.getSetting('storageBudgetGb', '0')) || 0;
  const libraryGb = gb(totalBytes);
  const archiveGb = gb(archiveBytes);
  const budgetExceeded = budgetGb > 0 && totalBytes > budgetGb * GiB;
  return {
    generatedAt: nowIso(),
    tracks: totalTracks,
    bytes: totalBytes,
    gb: libraryGb,
    byLabel: Object.values(byLabelMap),
    archive: { dir: archiveRoot, files: archiveFiles, bytes: archiveBytes, gb: archiveGb },
    budgetGb,
    budgetExceeded,
    budgetWarning: budgetExceeded
      ? `Your library is ${libraryGb} GB and your warning budget is ${budgetGb} GB. This is a warning only. Nothing is blocked.`
      : budgetGb > 0
        ? `Your library is ${libraryGb} GB and your warning budget is ${budgetGb} GB. The library is under budget.`
        : 'No warning budget is set. Set one to get a warning when the library grows past it. A budget only warns and never blocks.',
    projections: {
      ...STORAGE_PROJECTIONS,
      queue: {
        candidates: queue.candidates.length,
        tracks: queue.candidates.length,
        durationMs: queueDurationMs,
        currentGb: gb(queueCurrentBytes),
        flacGbMin: gb(projectedMinBytes),
        flacGbMax: gb(projectedMaxBytes),
        increaseGbMin: gb(Math.max(0, projectedMinBytes - queueCurrentBytes)),
        increaseGbMax: gb(Math.max(0, projectedMaxBytes - queueCurrentBytes)),
        note: 'Current upgrade queue if every candidate gets a FLAC copy. Old files stay in the archive folder until you remove them yourself.',
      },
    },
  };
}

function audit(store, { trackId = null, replacementId = null, action, actor = 'local_user', detail = null }) {
  const info = store.db
    .prepare('INSERT INTO quality_audit (track_id, replacement_id, action, actor, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(trackId == null ? null : Number(trackId), replacementId == null ? null : Number(replacementId), action, actor || 'local_user', detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail), nowIso());
  return Number(info.lastInsertRowid);
}

function qualityRow(store, trackId) {
  const row = store.db.prepare('SELECT * FROM track_quality WHERE track_id = ?').get(Number(trackId));
  return row ? { ...row } : null;
}

function restoreQualityRow(store, trackId, snapshot) {
  if (!snapshot) {
    store.db.prepare('DELETE FROM track_quality WHERE track_id = ?').run(Number(trackId));
    return;
  }
  const fields = [
    'codec', 'container', 'bit_depth', 'sample_rate', 'bitrate', 'encoder', 'source_ceiling', 'acquisition_source',
    'transformations_json', 'quality_label', 'spectral_cutoff_hz', 'spectral_shelf_db_per_khz', 'spectral_confidence',
    'spectrogram_file', 'analyzed_at', 'quality_notes',
  ];
  const existing = store.db.prepare('SELECT 1 AS found FROM track_quality WHERE track_id = ?').get(Number(trackId));
  if (existing) {
    store.db
      .prepare(`UPDATE track_quality SET ${fields.map((field) => `${field} = ?`).join(', ')}, updated_at = ? WHERE track_id = ?`)
      .run(...fields.map((field) => snapshot[field] ?? null), nowIso(), Number(trackId));
  } else {
    store.db
      .prepare(`INSERT INTO track_quality (track_id, ${fields.join(', ')}, updated_at) VALUES (?, ${fields.map(() => '?').join(', ')}, ?)`)
      .run(Number(trackId), ...fields.map((field) => snapshot[field] ?? null), nowIso());
  }
}

function simulatedFailure(failAt, name) {
  if (failAt === name) throw new Error(`Simulated failure at ${name}.`);
}

function cleanupFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Best effort cleanup.
  }
}

export function listReplacements(store, trackId) {
  const rows = store.db.prepare('SELECT * FROM asset_replacements WHERE track_id = ? ORDER BY id DESC').all(Number(trackId));
  const auditRows = store.db.prepare('SELECT * FROM quality_audit WHERE track_id = ? ORDER BY id DESC LIMIT 50').all(Number(trackId));
  return {
    archiveDir: path.join(store.dataDir, ARCHIVE_RELATIVE),
    replacements: rows.map((row) => ({
      id: Number(row.id),
      trackId: Number(row.track_id),
      state: row.state,
      actor: row.actor,
      sourceTrackId: row.source_track_id == null ? null : Number(row.source_track_id),
      sourceTitle: row.source_title || null,
      reason: row.reason || null,
      oldFileHash: row.old_file_hash,
      oldFormat: row.old_format,
      oldSizeBytes: row.old_size_bytes == null ? null : Number(row.old_size_bytes),
      archivePath: row.archive_path,
      newFileHash: row.new_file_hash,
      newFormat: row.new_format,
      newSizeBytes: row.new_size_bytes == null ? null : Number(row.new_size_bytes),
      newArchivePath: row.new_archive_path || null,
      createdAt: row.created_at,
      undoneAt: row.undone_at || null,
      canUndo: row.state === 'completed',
    })),
    audit: auditRows.map((row) => ({
      id: Number(row.id),
      trackId: row.track_id == null ? null : Number(row.track_id),
      replacementId: row.replacement_id == null ? null : Number(row.replacement_id),
      action: row.action,
      actor: row.actor,
      detail: row.detail || null,
      createdAt: row.created_at,
    })),
  };
}

/**
 * Check whether a supplied file can upgrade a track. It never changes audio.
 * A version or remaster mismatch is blocked and routed to the version graph.
 */
export async function checkUpgradeMatch(store, trackId, options = {}) {
  const targetId = Number(trackId);
  const sourceId = Number(options.sourceTrackId);
  const actor = options.actor || 'local_user';
  const targetRaw = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(targetId);
  const sourceRaw = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(sourceId);
  if (!targetRaw) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
  if (!sourceRaw) throw new AppError('source_not_found', 'The replacement file is not in your library.', { status: 404, recovery: 'Import the better file with Add music first, then choose it here.' });
  if (targetId === sourceId) {
    return { ok: false, blocked: true, reasonCode: 'same_track', reason: 'Choose a different imported file. A track cannot replace itself.', target: { trackId: targetId, title: targetRaw.title } };
  }
  const target = store.getTrack(targetId);
  const source = store.getTrack(sourceId);
  const targetQuality = store.getMetadataExtra(targetId).quality;
  const targetLabel = targetQuality?.qualityLabel || 'unknown';
  const targetFile = store.getTrackFile(targetId);
  const sourceFile = store.getTrackFile(sourceId);
  const result = {
    ok: false,
    blocked: false,
    target: { trackId: targetId, title: target.title, artist: target.artist, qualityLabel: targetLabel, labelText: LABEL_TEXT[targetLabel], format: target.format, durationMs: target.durationMs },
    source: { trackId: sourceId, title: source.title, artist: source.artist, format: source.format, durationMs: source.durationMs },
    fingerprint: null,
    durationDeltaMs: null,
    metadata: null,
    version: null,
    versionLinked: false,
    sourceQuality: null,
  };
  const block = (reasonCode, reason, extra = {}) => ({ ...result, ...extra, ok: false, blocked: true, reasonCode, reason });

  if (!targetFile?.file_path || !fs.existsSync(targetFile.file_path)) return block('target_file_missing', 'The current file for this track is not on disk. The track was not changed.');
  if (!sourceFile?.file_path || !fs.existsSync(sourceFile.file_path)) return block('source_file_missing', 'The supplied replacement file is not on disk. Import it again with Add music. The track was not changed.');
  if (targetLabel === 'verified_lossless') return block('target_already_verified', 'This track is already Verified Lossless. No upgrade is needed.');

  const durationDeltaMs = Math.abs(Number(target.durationMs || 0) - Number(source.durationMs || 0));
  const toleranceMs = Math.max(1500, Math.round(Number(target.durationMs || 0) * 0.02));
  result.durationDeltaMs = durationDeltaMs;
  if (durationDeltaMs > toleranceMs) {
    return block('duration_mismatch', `Duration differs by ${(durationDeltaMs / 1000).toFixed(1)} s (limit ${(toleranceMs / 1000).toFixed(1)} s). This looks like a different recording or edit, so the upgrade is blocked.`);
  }

  const extraTarget = store.getMetadataExtra(targetId).identity;
  const extraSource = store.getMetadataExtra(sourceId).identity;
  if (extraTarget.chromaprintFingerprint && extraSource.chromaprintFingerprint && extraTarget.chromaprintFingerprint !== extraSource.chromaprintFingerprint) {
    return block('fingerprint_mismatch', 'The stored audio fingerprints differ. This is a different recording, so the upgrade is blocked.');
  }
  const [targetFp, sourceFp] = await Promise.all([computeAudioFingerprint(targetFile.file_path), computeAudioFingerprint(sourceFile.file_path)]);
  if (!targetFp.ok || !sourceFp.ok) {
    result.fingerprint = { ok: false, method: 'local_pcm_spectral_envelope_v1', error: targetFp.error || sourceFp.error };
    return block('fingerprint_unavailable', `The audio fingerprint could not be measured (${targetFp.error || sourceFp.error}). Nothing was changed. Make sure ffmpeg is available, then try again.`);
  }
  const comparison = compareFingerprints(targetFp, sourceFp);
  result.fingerprint = { ok: true, method: targetFp.method, ...comparison };
  const decision = evaluateMatch({
    durationDeltaMs,
    toleranceMs,
    fingerprintSimilarity: comparison.similarity,
    targetTitle: target.title,
    sourceTitle: source.title,
    targetArtist: target.artist,
    sourceArtist: source.artist,
    targetAlbum: target.album,
    sourceAlbum: source.album,
    targetVersionType: targetRaw.version_type,
    sourceVersionType: sourceRaw.version_type,
    chromaprintMatch: true,
  });
  const targetTitleBase = baseTitle(target.title);
  const sourceTitleBase = baseTitle(source.title);
  const artistMatch = normalizeText(target.artist) === normalizeText(source.artist);
  const titleMatch = targetTitleBase === sourceTitleBase;
  const targetVersionSig = versionSignature(target.title, target.album, targetRaw.version_type);
  const sourceVersionSig = versionSignature(source.title, source.album, sourceRaw.version_type);
  const versionTypesCompatible = !(targetRaw.version_type && sourceRaw.version_type && targetRaw.version_type !== 'unknown' && sourceRaw.version_type !== 'unknown' && targetRaw.version_type !== sourceRaw.version_type);
  const isRemaster = targetVersionSig.some((token) => token.startsWith('remaster')) || sourceVersionSig.some((token) => token.startsWith('remaster'));
  const relation = isRemaster ? 'remaster_of' : 'version_of';
  result.metadata = {
    titleBaseMatch: titleMatch,
    artistMatch,
    targetTitleBase,
    sourceTitleBase,
    targetVersionSignature: targetVersionSig,
    sourceVersionSignature: sourceVersionSig,
    versionTypesCompatible,
    versionMismatch: decision.reasonCode === 'version_or_remaster_mismatch' || versionTypesCompatible === false,
    relation,
  };
  result.version = { mismatch: result.metadata.versionMismatch, relation, targetSignature: targetVersionSig, sourceSignature: sourceVersionSig };
  if (decision.reasonCode === 'fingerprint_mismatch') {
    return block('fingerprint_mismatch', `The audio fingerprint similarity is ${comparison.similarity} (minimum ${FINGERPRINT_MIN_SIMILARITY}). This does not look like the same recording, so the upgrade is blocked.`);
  }
  if (decision.reasonCode === 'metadata_mismatch') {
    const what = !artistMatch ? 'artist' : 'title';
    return block('metadata_mismatch', `The ${what} does not match this recording. The upgrade is blocked so the wrong file is not attached.`);
  }
  if (decision.reasonCode === 'version_or_remaster_mismatch') {
    let versionLinked = false;
    if (options.linkVersion !== false) {
      const linkId = store.linkTrackVersion(targetId, sourceId, relation, 'quality_upgrade_blocked', 1);
      versionLinked = Boolean(linkId);
      audit(store, {
        trackId: targetId,
        action: 'replace_blocked',
        actor,
        detail: { reasonCode: 'version_or_remaster_mismatch', relation, sourceTrackId: sourceId, sourceTitle: source.title, targetSignature: targetVersionSig, sourceSignature: sourceVersionSig, versionLinked },
      });
    }
    return block(
      'version_or_remaster_mismatch',
      `This is a ${isRemaster ? 'remaster' : 'different version'}, not the same version. The upgrade is blocked and the two tracks are linked in the version graph instead of overwriting anything.`,
      { versionLinked, version: { mismatch: true, relation, targetSignature: targetVersionSig, sourceSignature: sourceVersionSig } },
    );
  }

  const usage = store.getTrackUsage(sourceId);
  if (usage.plays > 0 || usage.liked || usage.playlists > 0 || usage.hasNotes) {
    return block('source_in_use', 'The chosen source track already has plays, likes, playlist entries or notes. Pick the freshly imported copy so no listening history is lost.', { sourceUsage: usage });
  }

  // Analyze the supplied file as the user's stated source. This writes only the source track's quality row.
  const acquisitionOrigin = options.acquisitionOrigin ? String(options.acquisitionOrigin).toLowerCase() : 'unknown';
  const acquisitionSource = options.acquisitionSource || (acquisitionOrigin === 'cd_rip' ? 'CD rip' : acquisitionOrigin);
  const sourceQuality = await analyzeTrackQuality(store, sourceId, { dataDir: store.dataDir, acquisitionOrigin, acquisitionSource });
  result.sourceQuality = {
    qualityLabel: sourceQuality?.qualityLabel || 'unknown',
    labelText: LABEL_TEXT[sourceQuality?.qualityLabel || 'unknown'],
    codec: sourceQuality?.codec || null,
    container: sourceQuality?.container || null,
    sourceCeiling: sourceQuality?.sourceCeiling || 'unknown',
    spectralConfidence: sourceQuality?.spectralConfidence || null,
    evidence: sourceQuality?.evidence || null,
  };
  const sourceLabel = sourceQuality?.qualityLabel || 'unknown';
  const sourceLossless = ['flac', 'alac', 'wav', 'aiff', 'ape', 'wv', 'pcm'].some((codec) => String(sourceQuality?.codec || '').toLowerCase().includes(codec));
  if (!sourceLossless) {
    return block('source_not_lossless', 'The supplied file is not a lossless audio file. Only a lossless file can upgrade a track.');
  }
  if (LABEL_STRENGTH[sourceLabel] <= LABEL_STRENGTH[targetLabel]) {
    return block(
      'source_not_better',
      `The supplied file is ${LABEL_TEXT[sourceLabel]}, which is not a stronger label than ${LABEL_TEXT[targetLabel]}. The upgrade is blocked.`,
    );
  }
  return { ...result, ok: true, blocked: false, reasonCode: 'matched', reason: `Matched by fingerprint (${comparison.similarity}), duration (${durationDeltaMs} ms difference) and metadata. The supplied file is ${LABEL_TEXT[sourceLabel]}.` };
}

function destinationFor(oldPath, newExt) {
  const dir = path.dirname(oldPath);
  const oldExt = path.extname(oldPath);
  const base = path.basename(oldPath, oldExt);
  let candidate = path.join(dir, `${base}${newExt}`);
  if (candidate === oldPath) candidate = path.join(dir, `${base}-upgraded${newExt}`);
  if (fs.existsSync(candidate)) candidate = path.join(dir, `${base}-upgraded-${randomId()}${newExt}`);
  return candidate;
}

/**
 * Replace the file asset of one track with a supplied imported file.
 * Match check -> staged copy + checksum -> archive old asset + checksum ->
 * transaction pointer swap -> re-analyze -> archive source copy. Any failure
 * before the swap completes leaves the original file and track untouched.
 */
export async function replaceTrackAsset(store, trackId, options = {}) {
  const targetId = Number(trackId);
  const actor = options.actor || 'local_user';
  const failAt = options.failAt || null;
  const check = await checkUpgradeMatch(store, targetId, options);
  if (check.blocked) {
    audit(store, { trackId: targetId, action: 'replace_blocked', actor, detail: { reasonCode: check.reasonCode, reason: check.reason, sourceTrackId: options.sourceTrackId || null } });
    return { ok: false, blocked: true, ...check };
  }
  const sourceId = Number(options.sourceTrackId);
  const targetRaw = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(targetId);
  const sourceRaw = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(sourceId);
  const oldFilePath = targetRaw.file_path;
  const sourceFilePath = sourceRaw.file_path;
  const oldQuality = qualityRow(store, targetId);
  const archiveDir = path.join(store.dataDir, ARCHIVE_RELATIVE, `${targetId}-${Date.now()}-${randomId()}`);
  let stagedPath = null;
  let newDestination = null;
  let archivePath = null;
  let sourceArchivePath = null;
  let replacementId = null;
  let oldTrackSnapshot = null;
  let releasedSourceHash = null;
  try {
    if (!fs.existsSync(oldFilePath)) throw new Error('The current track file is missing on disk.');
    if (!fs.existsSync(sourceFilePath)) throw new Error('The supplied replacement file is missing on disk.');
    const oldHash = await sha256File(oldFilePath);
    const suppliedHash = await sha256File(sourceFilePath);
    fs.mkdirSync(archiveDir, { recursive: true });

    // 1. Staged copy with checksum.
    const ext = path.extname(sourceFilePath) || `.${sourceRaw.format || 'flac'}`;
    stagedPath = path.join(store.tmpDir, `upgrade-stage-${targetId}-${randomId()}${ext}`);
    fs.copyFileSync(sourceFilePath, stagedPath);
    simulatedFailure(failAt, 'stage_copy');
    const stagedHash = await sha256File(stagedPath);
    simulatedFailure(failAt, 'stage_checksum');
    if (stagedHash !== suppliedHash) throw new Error('The staged copy checksum does not match the supplied file.');

    // 2. Archive copy of the old asset (verified copy; original stays in place for now).
    archivePath = path.join(archiveDir, `old-${path.basename(oldFilePath)}`);
    fs.copyFileSync(oldFilePath, archivePath);
    simulatedFailure(failAt, 'archive_copy');
    const archivedHash = await sha256File(archivePath);
    if (archivedHash !== oldHash) throw new Error('The archived old file checksum does not match the original.');

    // 3. New active file copy + checksum.
    newDestination = destinationFor(oldFilePath, ext);
    fs.copyFileSync(stagedPath, newDestination);
    simulatedFailure(failAt, 'new_copy');
    const newHash = await sha256File(newDestination);
    if (newHash !== suppliedHash) throw new Error('The new active file checksum does not match the supplied file.');
    const newFormat = ext.replace(/^\./, '').toLowerCase();
    oldTrackSnapshot = {
      file_path: targetRaw.file_path,
      file_hash: targetRaw.file_hash,
      source_hash: targetRaw.source_hash,
      format: targetRaw.format,
      bitrate: targetRaw.bitrate,
      sample_rate: targetRaw.sample_rate,
      size_bytes: targetRaw.size_bytes,
      updated_at: targetRaw.updated_at,
    };
    const newSize = fs.statSync(newDestination).size;

    // 4. Transaction pointer swap. Recording identity, metadata, plays, likes,
    // playlists, notes, provenance and user edits stay on the same track row.
    const movedAt = nowIso();
    releasedSourceHash = `released-source-${sourceId}-${crypto.randomUUID().slice(0, 8)}`;
    store.transaction(() => {
      simulatedFailure(failAt, 'swap');
      // The imported source row shares the same file hash until it is consumed.
      // Release its unique hash inside this transaction so the target can take it.
      store.db.prepare('UPDATE tracks SET file_hash = ?, source_hash = ? WHERE id = ?').run(releasedSourceHash, `released-source-src-${sourceId}`, sourceId);
      store.db
        .prepare('UPDATE tracks SET file_path = ?, file_hash = ?, source_hash = ?, format = ?, size_bytes = ?, updated_at = ? WHERE id = ?')
        .run(newDestination, newHash, suppliedHash, newFormat, newSize, movedAt, targetId);
      const info = store.db
        .prepare(
          `INSERT INTO asset_replacements (
             track_id, state, actor, source_track_id, source_title, reason,
             old_file_path, old_file_hash, old_source_hash, old_format, old_bitrate, old_sample_rate, old_size_bytes, old_quality_json,
             archive_path, new_file_path, new_file_hash, new_source_hash, new_format, new_size_bytes, created_at
           ) VALUES (?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          targetId, actor, sourceId, sourceRaw.title, options.note || null,
          oldFilePath, oldHash, oldTrackSnapshot.source_hash || null, oldTrackSnapshot.format || null, oldTrackSnapshot.bitrate ?? null, oldTrackSnapshot.sample_rate ?? null, Number(oldTrackSnapshot.size_bytes || 0), JSON.stringify(oldQuality),
          archivePath, newDestination, newHash, suppliedHash, newFormat, newSize, movedAt,
        );
      replacementId = Number(info.lastInsertRowid);
      simulatedFailure(failAt, 'swap_after_insert');
      audit(store, { trackId: targetId, replacementId, action: 'replace', actor, detail: { sourceTrackId: sourceId, sourceTitle: sourceRaw.title, oldFileHash: oldHash, newFileHash: newHash, archivePath, newFile: newDestination, fingerprint: check.fingerprint, durationDeltaMs: check.durationDeltaMs, metadata: check.metadata } });
    });

    // 5. Re-analyze the new file so the label reflects the new asset. If this
    // fails, restore the old pointer and quality row; the old file is still in place.
    let newQuality;
    try {
      simulatedFailure(failAt, 'analyze');
      newQuality = await analyzeTrackQuality(store, targetId, { dataDir: store.dataDir, acquisitionOrigin: options.acquisitionOrigin || 'unknown', acquisitionSource: options.acquisitionSource || options.acquisitionOrigin || 'unknown' });
      if (!newQuality?.analyzedAt || newQuality.qualityLabel === 'unknown') throw new Error('Quality analysis did not produce a label for the new file.');
    } catch (analysisError) {
      store.transaction(() => {
        store.db
          .prepare('UPDATE tracks SET file_path = ?, file_hash = ?, source_hash = ?, format = ?, bitrate = ?, sample_rate = ?, size_bytes = ?, updated_at = ? WHERE id = ?')
          .run(oldTrackSnapshot.file_path, oldTrackSnapshot.file_hash, oldTrackSnapshot.source_hash || null, oldTrackSnapshot.format, oldTrackSnapshot.bitrate ?? null, oldTrackSnapshot.sample_rate ?? null, oldTrackSnapshot.size_bytes ?? null, oldTrackSnapshot.updated_at || nowIso(), targetId);
        restoreQualityRow(store, targetId, oldQuality);
        store.db.prepare("UPDATE asset_replacements SET state = 'failed', new_archive_path = ? WHERE id = ?").run(newDestination, replacementId);
        audit(store, { trackId: targetId, replacementId, action: 'replace_failed', actor, detail: { stage: 'analyze', error: analysisError.message, restored: true } });
      });
      cleanupFile(newDestination);
      throw analysisError;
    }
    simulatedFailure(failAt, 'after_swap');
    store.db.prepare('UPDATE asset_replacements SET new_quality_json = ? WHERE id = ?').run(JSON.stringify(qualityRow(store, targetId)), replacementId);

    // 6. The old asset is safely archived with a verified checksum. Remove the
    // active copy only after the swap and analysis succeed.
    try {
      if (fs.existsSync(oldFilePath)) fs.unlinkSync(oldFilePath);
    } catch (removeError) {
      audit(store, { trackId: targetId, replacementId, action: 'replace_warning', actor, detail: { stage: 'remove_old_active_copy', error: removeError.message, note: 'The verified archive copy exists; the old active file could not be removed.' } });
    }

    // 7. Consume the freshly imported source duplicate: archive its file and remove its row.
    try {
      sourceArchivePath = path.join(archiveDir, `source-${path.basename(sourceFilePath)}`);
      const sourceHashCheck = await sha256File(sourceFilePath);
      if (sourceHashCheck === suppliedHash) {
        fs.copyFileSync(sourceFilePath, sourceArchivePath);
        if ((await sha256File(sourceArchivePath)) === suppliedHash) {
          store.deleteTrack(sourceId);
          if (fs.existsSync(sourceFilePath)) fs.unlinkSync(sourceFilePath);
          store.db.prepare('UPDATE asset_replacements SET new_source_archive_path = ? WHERE id = ?').run(sourceArchivePath, replacementId);
        }
      }
    } catch (sourceCleanupError) {
      audit(store, { trackId: targetId, replacementId, action: 'replace_warning', actor, detail: { stage: 'consume_source_import', error: sourceCleanupError.message, note: 'The upgraded track is safe. The imported source copy was left in the library.' } });
    }

    audit(store, { trackId: targetId, replacementId, action: 'replace_completed', actor, detail: { labelBefore: oldQuality?.quality_label || 'unknown', labelAfter: newQuality.qualityLabel, archivePath, newFile: newDestination, sourceTrackId: sourceId } });
    return {
      ok: true,
      blocked: false,
      replacement: listReplacements(store, targetId).replacements.find((item) => item.id === replacementId) || null,
      track: store.getTrack(targetId),
      quality: newQuality,
      archivePath,
      archiveDir,
      audit: listReplacements(store, targetId).audit.slice(0, 3),
    };
  } catch (error) {
    // Clean staged and new files on any failure. The original file is never removed.
    const current = store.db.prepare('SELECT file_path FROM tracks WHERE id = ?').get(targetId);
    if (current && oldTrackSnapshot && current.file_path !== oldTrackSnapshot.file_path) {
      store.transaction(() => {
        store.db
          .prepare('UPDATE tracks SET file_path = ?, file_hash = ?, source_hash = ?, format = ?, bitrate = ?, sample_rate = ?, size_bytes = ?, updated_at = ? WHERE id = ?')
          .run(oldTrackSnapshot.file_path, oldTrackSnapshot.file_hash, oldTrackSnapshot.source_hash || null, oldTrackSnapshot.format, oldTrackSnapshot.bitrate ?? null, oldTrackSnapshot.sample_rate ?? null, oldTrackSnapshot.size_bytes ?? null, oldTrackSnapshot.updated_at || nowIso(), targetId);
        restoreQualityRow(store, targetId, oldQuality);
      });
    }
    // If the swap transaction committed and a later step failed, restore the
    // imported source row's unique hashes so it remains a normal library track.
    try {
      if (releasedSourceHash) {
        const sourceNow = store.db.prepare('SELECT file_hash FROM tracks WHERE id = ?').get(sourceId);
        if (sourceNow && sourceNow.file_hash === releasedSourceHash) {
          store.db.prepare('UPDATE tracks SET file_hash = ?, source_hash = ? WHERE id = ?').run(sourceRaw.file_hash, sourceRaw.source_hash || null, sourceId);
        }
      }
    } catch {
      // Best effort restore; the original track is the important one.
    }
    cleanupFile(stagedPath);
    if (newDestination && fs.existsSync(newDestination) && newDestination !== oldFilePath) {
      const pointed = store.db.prepare('SELECT file_path FROM tracks WHERE id = ?').get(targetId)?.file_path;
      if (pointed !== newDestination) cleanupFile(newDestination);
    }
    try {
      if (replacementId) store.db.prepare("UPDATE asset_replacements SET state = 'failed' WHERE id = ?").run(replacementId);
    } catch {
      // ignore
    }
    try {
      audit(store, { trackId: targetId, replacementId, action: 'replace_failed', actor, detail: { stage: failAt || 'unknown', error: error.message } });
    } catch {
      // ignore audit failure on failure path
    }
    throw new AppError('replace_failed', 'The replacement did not finish. The original file is still in place and the track still works.', {
      status: 500,
      recovery: 'Nothing was lost. Close the dialog, check the file and try again.',
      detail: error.message,
    });
  }
}

/** Undo the latest completed replacement: restore the previous asset and quality label. */
export async function undoReplacement(store, trackId, options = {}) {
  const targetId = Number(trackId);
  const actor = options.actor || 'local_user';
  const failAt = options.failAt || null;
  const replacement = store.db.prepare("SELECT * FROM asset_replacements WHERE track_id = ? AND state = 'completed' ORDER BY id DESC LIMIT 1").get(targetId);
  if (!replacement) {
    throw new AppError('no_replacement', 'There is no completed replacement to undo for this track.', { status: 400, recovery: 'Only a replaced track can be restored.' });
  }
  const replacementId = Number(replacement.id);
  const currentRaw = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(targetId);
  const oldQuality = replacement.old_quality_json ? JSON.parse(replacement.old_quality_json) : null;
  const archivePath = replacement.archive_path;
  let restorePath = null;
  let restoredStage = null;
  let currentArchivePath = null;
  try {
    if (!fs.existsSync(archivePath)) throw new Error('The archived previous file is missing from the archive folder.');
    if ((await sha256File(archivePath)) !== replacement.old_file_hash) throw new Error('The archived previous file checksum does not match the recorded hash.');
    const currentPath = currentRaw.file_path;
    if (!fs.existsSync(currentPath)) throw new Error('The current track file is missing on disk.');
    const currentHash = await sha256File(currentPath);
    if (currentHash !== replacement.new_file_hash) throw new Error('The current track file checksum does not match the replacement record. Undo stopped to avoid mixing files.');
    const undoArchiveDir = path.join(store.dataDir, ARCHIVE_RELATIVE, `${targetId}-${Date.now()}-${randomId()}-undo`);
    fs.mkdirSync(undoArchiveDir, { recursive: true });
    currentArchivePath = path.join(undoArchiveDir, `replaced-${path.basename(currentPath)}`);
    fs.copyFileSync(currentPath, currentArchivePath);
    simulatedFailure(failAt, 'undo_archive');
    if ((await sha256File(currentArchivePath)) !== currentHash) throw new Error('The archived replacement file checksum check failed.');
    const ext = path.extname(archivePath);
    restoredStage = path.join(store.tmpDir, `undo-restore-${targetId}-${randomId()}${ext}`);
    fs.copyFileSync(archivePath, restoredStage);
    simulatedFailure(failAt, 'undo_stage');
    if ((await sha256File(restoredStage)) !== replacement.old_file_hash) throw new Error('The staged restore copy checksum does not match the previous file.');
    restorePath = replacement.old_file_path;
    if (fs.existsSync(restorePath)) restorePath = path.join(path.dirname(restorePath), `${path.basename(restorePath, path.extname(restorePath))}-restored-${randomId()}${ext}`);
    fs.mkdirSync(path.dirname(restorePath), { recursive: true });
    fs.copyFileSync(restoredStage, restorePath);
    simulatedFailure(failAt, 'undo_restore_copy');
    if ((await sha256File(restorePath)) !== replacement.old_file_hash) throw new Error('The restored active file checksum check failed.');
    const restoredSize = fs.statSync(restorePath).size;
    const undoneAt = nowIso();
    store.transaction(() => {
      simulatedFailure(failAt, 'undo_swap');
      store.db
        .prepare('UPDATE tracks SET file_path = ?, file_hash = ?, source_hash = ?, format = ?, bitrate = ?, sample_rate = ?, size_bytes = ?, updated_at = ? WHERE id = ?')
        .run(restorePath, replacement.old_file_hash, replacement.old_source_hash || null, replacement.old_format || null, replacement.old_bitrate ?? null, replacement.old_sample_rate ?? null, restoredSize, undoneAt, targetId);
      restoreQualityRow(store, targetId, oldQuality);
      store.db.prepare("UPDATE asset_replacements SET state = 'undone', undone_at = ?, new_archive_path = ? WHERE id = ?").run(undoneAt, currentArchivePath, replacementId);
      audit(store, { trackId: targetId, replacementId, action: 'undo', actor, detail: { restoredFile: restorePath, restoredFileHash: replacement.old_file_hash, previousArchivePath: archivePath, replacedFileArchivedAt: currentArchivePath } });
    });
    // Remove the replaced file from the active library only after its archive copy and the swap succeed.
    try {
      if (fs.existsSync(currentPath)) fs.unlinkSync(currentPath);
    } catch {
      // The archive copy exists; leaving the active copy is safe.
    }
    cleanupFile(restoredStage);
    return {
      ok: true,
      track: store.getTrack(targetId),
      quality: store.getMetadataExtra(targetId).quality,
      replacement: listReplacements(store, targetId).replacements.find((item) => item.id === replacementId) || null,
      restoredArchivePath: archivePath,
      audit: listReplacements(store, targetId).audit.slice(0, 3),
    };
  } catch (error) {
    cleanupFile(restoredStage);
    if (restorePath && currentRaw.file_path !== restorePath) {
      const pointed = store.db.prepare('SELECT file_path FROM tracks WHERE id = ?').get(targetId)?.file_path;
      if (pointed !== restorePath) cleanupFile(restorePath);
    }
    try {
      audit(store, { trackId: targetId, replacementId, action: 'undo_failed', actor, detail: { stage: failAt || 'unknown', error: error.message } });
    } catch {
      // ignore
    }
    throw new AppError('undo_failed', 'Undo did not finish. The current replacement file is still in place and the track still works.', {
      status: 500,
      recovery: 'Nothing was lost. Check the archive folder and try Undo again.',
      detail: error.message,
    });
  }
}
