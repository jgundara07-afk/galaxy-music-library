import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, toErrorPayload } from './errors.mjs';
import { scanInbox } from './inbox.mjs';
import { validatePartialChanges } from './metadata.mjs';
import { randomId } from './tools.mjs';
import { isLosslessFormat } from './db.mjs';
import { enrichTrack } from './enrichment.mjs';
import { runResearch, researchInfo } from './research.mjs';
import { explainTrack } from './provenance.mjs';
import { LABEL_TEXT, SOURCE_CEILING_TEXT } from './quality.mjs';
import { computeUpgradeQueue } from './upgrade.mjs';
import { applyVaultMarkdown, buildVaultPlan, noteMarkdown, readVaultNote, sha256Text } from './vault.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'galaxy-music-library', version: '0.2.0' };

function appNotRunning() {
  return new AppError('app_not_running', 'Galaxy Music Library is not open. Open the app, then try the playback command again.', {
    status: 503,
    recovery: 'Open Galaxy Music Library and keep its window open, then retry.',
  });
}

function jsonRpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

// ---------- live player command channel (backend <-> open app window) ----------

export function createCommandBus() {
  const pending = new Map();
  const waiters = new Map();
  let report = null;
  return {
    send(payload, waitMs = 2500) {
      const id = randomId(6);
      const command = { id, ...payload, type: payload.type, createdAt: new Date().toISOString() };
      pending.set(id, command);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          waiters.delete(id);
          reject(appNotRunning());
        }, waitMs);
        waiters.set(id, { resolve, reject, timer });
      });
    },
    peek() {
      const first = pending.values().next();
      return first.done ? null : first.value;
    },
    ack({ id, ok, result, error } = {}) {
      const command = pending.get(String(id || ''));
      if (!command) return false;
      pending.delete(String(id));
      const waiter = waiters.get(String(id));
      if (waiter) {
        clearTimeout(waiter.timer);
        waiters.delete(String(id));
        if (ok) waiter.resolve(result ?? { ok: true });
        else waiter.reject(new AppError('command_failed', String(error || 'The app could not run that command.'), { status: 400 }));
      }
      return true;
    },
    setReport(body) {
      report = { ...(body || {}), at: Date.now() };
      return report;
    },
    nowPlaying() {
      if (report && Date.now() - Number(report.at || 0) <= 15000) return { ...report, fresh: true };
      return null;
    },
    close() {
      for (const waiter of waiters.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(appNotRunning());
      }
      pending.clear();
      waiters.clear();
    },
  };
}

// ---------- runtime info + HTTP backend client used by the stdio process ----------

export function runtimeInfoPath(dataDir) {
  return path.join(dataDir, 'server-runtime.json');
}

export function writeRuntimeInfo(dataDir, info) {
  try {
    fs.writeFileSync(runtimeInfoPath(dataDir), JSON.stringify({ ...info, updatedAt: new Date().toISOString() }), 'utf8');
  } catch {
    // runtime info is best effort
  }
}

export function removeRuntimeInfo(dataDir, port) {
  try {
    const current = JSON.parse(fs.readFileSync(runtimeInfoPath(dataDir), 'utf8'));
    if (!port || current.port === port) fs.unlinkSync(runtimeInfoPath(dataDir));
  } catch {
    // ignore
  }
}

export function readRuntimeInfo(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimeInfoPath(dataDir), 'utf8'));
    return parsed && Number(parsed.port) ? parsed : null;
  } catch {
    return null;
  }
}

/** Backend client for the standalone stdio process: talks HTTP to the running app. */
export function createHttpBackend(store) {
  const token = () => store.getSetting('mcpHttpToken', '');
  const base = () => {
    const info = readRuntimeInfo(store.dataDir);
    if (!info) throw appNotRunning();
    return `http://127.0.0.1:${info.port}`;
  };
  async function call(method, pathname, body) {
    let response;
    try {
      response = await fetch(`${base()}${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw appNotRunning();
    }
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const code = payload?.error?.code || 'backend_error';
      if (response.status === 503 || code === 'app_not_running') throw appNotRunning();
      throw new AppError(code, payload?.error?.message || 'Galaxy could not complete that command.', { status: response.status });
    }
    return payload;
  }
  return {
    kind: 'http',
    async send(payload) {
      const data = await call('POST', '/api/mcp/internal/command', payload);
      return data.result;
    },
    async nowPlaying() {
      try {
        const data = await call('GET', '/api/mcp/internal/now-playing');
        return data.report || null;
      } catch {
        return null;
      }
    },
  };
}

export function createLocalBackend(commandBus) {
  return {
    kind: 'local',
    send: (payload) => commandBus.send(payload),
    nowPlaying: () => commandBus.nowPlaying(),
  };
}

function regenerateNoteForTrack(store, trackId) {
  const entry = buildVaultPlan(store).find((item) => item.trackId === Number(trackId));
  if (!entry) return;
  const row = store.getVaultRow(trackId);
  if (!row) return;
  const content = noteMarkdown(store, row);
  fs.mkdirSync(path.dirname(entry.absPath), { recursive: true });
  fs.writeFileSync(entry.absPath, content, 'utf8');
  store.setVaultHash(entry.trackId, sha256Text(content));
}

// ---------- tools ----------

const TRACK_FIELD_KEYS = ['title', 'artist', 'album', 'albumArtist', 'trackNumber', 'discNumber', 'year', 'genre'];

function trackSummary(track) {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    album_artist: track.albumArtist,
    year: track.year,
    genre: track.genre,
    format: track.format,
    duration_sec: Math.round(track.durationMs / 100) / 10,
    liked: track.liked,
    needs_review: track.needsReview,
    lossless: isLosslessFormat(track.format),
  };
}

function requireTrack(store, rawId) {
  const trackId = Number(rawId);
  if (!Number.isInteger(trackId) || trackId <= 0) {
    throw new AppError('invalid_input', 'track_id must be a positive integer.', { status: 400, recovery: 'Use a valid track id from search_library.' });
  }
  const track = store.getTrack(trackId);
  if (!track) {
    throw new AppError('track_not_found', `Unknown track id: ${trackId}.`, { status: 404, recovery: 'Search the library for a valid track id.' });
  }
  return { trackId, track };
}

function userLockedFields(store, trackId) {
  return store.db
    .prepare("SELECT DISTINCT field FROM metadata_provenance WHERE track_id = ? AND source_type = 'user_edit' AND applied = 1 AND superseded_by IS NULL ORDER BY field")
    .all(Number(trackId))
    .map((row) => row.field);
}

function explainedField(entry) {
  const research = entry.sourceType === 'open_model_research';
  const official = !research && entry.tier === 'official';
  return {
    field: entry.field,
    value: entry.value,
    tier: entry.tier,
    source_type: entry.sourceType,
    source_title: entry.sourceName,
    source_url: entry.sourceUrl,
    quote: entry.quote,
    retrieved_at: entry.retrievedAt,
    confidence: entry.confidence,
    model: entry.model ?? null,
    fixture: Boolean(entry.fixture),
    research_value: research,
    official,
    not_official: !official,
    note: entry.note,
  };
}

const QUALITY_STRENGTH = {
  unknown: 0,
  suspect_transcode: 1,
  lossy_source_ceiling: 2,
  lossy_high: 3,
  lossless_container_unverified: 4,
  verified_lossless: 5,
};
const QUALITY_LABEL_KEYS = ['verified_lossless', 'lossless_container_unverified', 'suspect_transcode', 'lossy_high', 'lossy_source_ceiling', 'unknown'];

function normalizeQualityLabel(label) {
  return QUALITY_LABEL_KEYS.includes(label) ? label : 'unknown';
}

function confidenceText(confidence) {
  switch (confidence) {
    case 'consistent':
      return 'Consistent spectrum';
    case 'likely_transcode':
      return 'Evidence of a likely lossy ancestor';
    case 'inconclusive':
      return 'Inconclusive';
    default:
      return 'Not measured';
  }
}

function albumQualitySummary(labels) {
  const counts = Object.fromEntries(QUALITY_LABEL_KEYS.map((label) => [label, 0]));
  for (const label of labels) counts[normalizeQualityLabel(label)] += 1;
  if (labels.length === 0) {
    return { weakestLabel: null, labelText: 'Unknown', mixed: false, pending: false, counts, text: 'No tracks to summarize' };
  }
  let weakestLabel = 'verified_lossless';
  for (const label of labels) {
    const clean = normalizeQualityLabel(label);
    if (QUALITY_STRENGTH[clean] < QUALITY_STRENGTH[weakestLabel]) weakestLabel = clean;
  }
  const distinct = QUALITY_LABEL_KEYS.filter((label) => counts[label] > 0);
  const mixed = distinct.length > 1;
  const pending = counts.unknown > 0;
  const weakestText = LABEL_TEXT[weakestLabel];
  let text;
  if (!mixed) text = weakestLabel === 'unknown' ? 'Unknown (analysis pending)' : weakestText;
  else text = `Labels differ. Weakest: ${weakestText}${weakestLabel === 'unknown' ? ' (analysis pending)' : ''}`;
  return { weakestLabel, labelText: weakestText, mixed, pending, counts, text };
}

function validateToolArgs(def, args) {
  const schema = def.inputSchema || { type: 'object', properties: {} };
  if (args == null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new AppError('invalid_input', 'Tool arguments must be a JSON object.', { status: 400 });
  }
  const props = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        throw new AppError('invalid_input', `Unknown argument: ${key}.`, { status: 400, recovery: 'Use only the arguments listed in the tool input schema.' });
      }
    }
  }
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      throw new AppError('invalid_input', `Missing required argument: ${key}.`, { status: 400, recovery: 'Check the tool input schema.' });
    }
  }
  for (const [key, spec] of Object.entries(props)) {
    if (args[key] === undefined) continue;
    const value = args[key];
    if (spec.type === 'string' && typeof value !== 'string') throw new AppError('invalid_input', `Argument ${key} must be a string.`, { status: 400 });
    if (spec.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new AppError('invalid_input', `Argument ${key} must be a number.`, { status: 400 });
    if (spec.type === 'boolean' && typeof value !== 'boolean') throw new AppError('invalid_input', `Argument ${key} must be a boolean.`, { status: 400 });
    if (spec.type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new AppError('invalid_input', `Argument ${key} must be an object.`, { status: 400 });
    if (spec.type === 'array' && !Array.isArray(value)) throw new AppError('invalid_input', `Argument ${key} must be an array.`, { status: 400 });
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) throw new AppError('invalid_input', `Argument ${key} must be one of: ${spec.enum.join(', ')}.`, { status: 400 });
  }
  return args;
}

const TOOL_DEFS = [
  {
    name: 'search_library',
    description: 'Search the library with full-text metadata and lyrics, plus optional filters.',
    permission: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        genre: { type: 'string' },
        artist: { type: 'string' },
        unplayed_only: { type: 'boolean' },
        lossless_only: { type: 'boolean' },
        liked_only: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
    run: ({ store }, args) => {
      const query = String(args.query ?? '').trim();
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      let tracks = query ? store.searchTracks(query, { limit: 500 }).tracks : store.listTracks();
      const has = (value, needle) => String(value ?? '').toLowerCase().includes(String(needle ?? '').trim().toLowerCase());
      if (args.genre) tracks = tracks.filter((track) => has(track.genre, args.genre));
      if (args.artist) tracks = tracks.filter((track) => has(track.artist, args.artist) || has(track.albumArtist, args.artist));
      if (args.liked_only) tracks = tracks.filter((track) => track.liked);
      if (args.lossless_only) tracks = tracks.filter((track) => isLosslessFormat(track.format));
      if (args.unplayed_only) {
        const played = new Set(store.db.prepare('SELECT DISTINCT track_id FROM plays WHERE counted = 1').all().map((row) => Number(row.track_id)));
        tracks = tracks.filter((track) => !played.has(track.id));
      }
      return { query, count: Math.min(tracks.length, limit), total: tracks.length, tracks: tracks.slice(0, limit).map(trackSummary) };
    },
  },
  {
    name: 'get_listening_history',
    description: 'Recent counted listening history from the plays table.',
    permission: 'read',
    inputSchema: { type: 'object', properties: { days: { type: 'number' }, limit: { type: 'number' } } },
    run: ({ store }, args) => store.getHistory({ days: args.days ?? 30, limit: args.limit ?? 50 }),
  },
  {
    name: 'get_track_markdown',
    description: 'Read the markdown vault note for one track.',
    permission: 'read',
    inputSchema: { type: 'object', properties: { track_id: { type: 'number' } }, required: ['track_id'] },
    run: ({ store }, args) => {
      const note = readVaultNote(store, Number(args.track_id));
      return { track_id: note.trackId, path: note.relPath, generated: note.generated, markdown: note.markdown };
    },
  },
  {
    name: 'update_track_markdown',
    description: 'Write a vault note. Only AI Notes and ai_tags are applied; track_id and file_path are read-only.',
    permission: 'write',
    inputSchema: { type: 'object', properties: { track_id: { type: 'number' }, markdown_content: { type: 'string' } }, required: ['track_id', 'markdown_content'] },
    run: ({ store }, args) => {
      const result = applyVaultMarkdown(store, Number(args.track_id), String(args.markdown_content ?? ''));
      return { track_id: result.trackId, path: result.relPath, changed: result.changed, ai_tags: result.aiTags, ai_notes: result.aiNotes, backup_path: result.backupPath };
    },
  },
  {
    name: 'update_track_metadata',
    description: 'Update metadata fields on one track with a file backup and an undo entry. Use dry_run to preview.',
    permission: 'write',
    inputSchema: {
      type: 'object',
      properties: { track_id: { type: 'number' }, fields: { type: 'object' }, dry_run: { type: 'boolean' } },
      required: ['track_id', 'fields'],
    },
    run: async ({ store, metadata }, args) => {
      const trackId = Number(args.track_id);
      const raw = {};
      for (const key of TRACK_FIELD_KEYS) if (args.fields && args.fields[key] !== undefined) raw[key] = args.fields[key];
      const fields = validatePartialChanges(raw);
      const track = store.getTrack(trackId);
      if (!track) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Search the library for a valid track id.' });
      if (args.dry_run === true) {
        const diff = metadata.buildDiff(trackId, fields);
        return { track_id: trackId, dry_run: true, changed: Boolean(diff?.changed), diff: diff?.diff || [], current: diff?.current || null };
      }
      const result = await metadata.applyToTrack(trackId, fields, { source: 'mcp' });
      regenerateNoteForTrack(store, trackId);
      return { track_id: trackId, dry_run: false, changed: result.changed, batch_id: result.batchId, backup_path: result.backupPath || null, diff: result.diff || [], track: result.track ? trackSummary(result.track) : null };
    },
  },
  {
    name: 'batch_update_metadata',
    description: 'Preview or apply metadata changes to up to 200 tracks. Each write has a backup and undo entry.',
    permission: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        operations: { type: 'array', items: { type: 'object', properties: { track_id: { type: 'number' }, fields: { type: 'object' } }, required: ['track_id', 'fields'] } },
        dry_run: { type: 'boolean' },
      },
      required: ['operations'],
    },
    run: async ({ store, metadata }, args) => {
      const operations = Array.isArray(args.operations) ? args.operations : [];
      if (operations.length === 0) throw new AppError('no_operations', 'Include at least one operation.', { status: 400 });
      if (operations.length > 200) throw new AppError('batch_too_large', 'A batch can change up to 200 tracks at once.', { status: 400 });
      const dryRun = args.dry_run !== false;
      const batchId = `mcp-${randomId(6)}`;
      const results = [];
      for (const operation of operations) {
        const trackId = Number(operation?.track_id);
        const raw = {};
        for (const key of TRACK_FIELD_KEYS) if (operation?.fields && operation.fields[key] !== undefined) raw[key] = operation.fields[key];
        try {
          const fields = validatePartialChanges(raw);
          const track = store.getTrack(trackId);
          if (!track) {
            results.push({ track_id: trackId, ok: false, error: 'track_not_found' });
            continue;
          }
          if (dryRun) {
            const diff = metadata.buildDiff(trackId, fields);
            results.push({ track_id: trackId, ok: true, changed: Boolean(diff?.changed), diff: diff?.diff || [] });
          } else {
            const result = await metadata.applyToTrack(trackId, fields, { source: 'mcp', batchId });
            regenerateNoteForTrack(store, trackId);
            results.push({ track_id: trackId, ok: true, changed: result.changed, diff: result.diff || [], backup_path: result.backupPath || null });
          }
        } catch (error) {
          results.push({ track_id: trackId, ok: false, error: error.message || 'failed' });
        }
      }
      return { dry_run: dryRun, batch_id: dryRun ? null : batchId, total: operations.length, ok: results.filter((row) => row.ok).length, results };
    },
  },
  {
    name: 'manage_playlist',
    description: 'List, create, rename, delete, or change tracks in a playlist.',
    permission: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'rename', 'delete', 'add_tracks', 'remove_tracks'] },
        playlist_id: { type: 'number' },
        playlist_name: { type: 'string' },
        new_name: { type: 'string' },
        track_ids: { type: 'array', items: { type: 'number' } },
      },
      required: ['action'],
    },
    run: ({ store }, args) => {
      const action = String(args.action || '');
      const findPlaylist = () => {
        if (args.playlist_id != null) return store.getPlaylist(Number(args.playlist_id));
        if (args.playlist_name) {
          return store.listPlaylists().find((playlist) => playlist.name.toLowerCase() === String(args.playlist_name).trim().toLowerCase()) || null;
        }
        return null;
      };
      const requirePlaylist = () => {
        const playlist = findPlaylist();
        if (!playlist) throw new AppError('playlist_not_found', 'That playlist was not found.', { status: 404, recovery: 'Use action "list" to see playlist ids and names.' });
        return playlist;
      };
      const trackIds = Array.isArray(args.track_ids) ? args.track_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 2000) : [];
      if (action === 'list') return { playlists: store.listPlaylists() };
      if (action === 'create') {
        const name = String(args.playlist_name ?? args.new_name ?? '').trim();
        const playlist = store.createPlaylist(name, '');
        let added = 0;
        for (const trackId of trackIds) {
          try {
            const result = store.addTrackToPlaylist(playlist.id, trackId);
            if (result.added) added += 1;
          } catch {
            // skip unknown tracks; report count of added entries
          }
        }
        return { playlist: store.getPlaylist(playlist.id), added };
      }
      if (action === 'rename') {
        const playlist = requirePlaylist();
        const renamed = store.updatePlaylist(playlist.id, { name: args.new_name });
        return { playlist: renamed };
      }
      if (action === 'delete') {
        const playlist = requirePlaylist();
        return { deleted: store.deletePlaylist(playlist.id), playlist_id: playlist.id, name: playlist.name };
      }
      if (action === 'add_tracks') {
        const playlist = requirePlaylist();
        let added = 0;
        for (const trackId of trackIds) {
          const result = store.addTrackToPlaylist(playlist.id, trackId);
          if (result.added) added += 1;
        }
        return { playlist: store.getPlaylist(playlist.id), added };
      }
      if (action === 'remove_tracks') {
        const playlist = requirePlaylist();
        let removed = 0;
        for (const trackId of trackIds) {
          const result = store.removeTrackFromPlaylist(playlist.id, trackId);
          if (result.removed) removed += 1;
        }
        return { playlist: store.getPlaylist(playlist.id), removed };
      }
      throw new AppError('invalid_action', 'Unknown playlist action.', { status: 400, recovery: 'Use list, create, rename, delete, add_tracks, or remove_tracks.' });
    },
  },
  {
    name: 'control_playback',
    description: 'Control the open Galaxy window: play a track or queue, pause, resume, next, previous, seek, or set volume.',
    permission: 'playback',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['play', 'pause', 'resume', 'next', 'previous', 'seek', 'volume', 'queue'] },
        track_id: { type: 'number' },
        queue_track_ids: { type: 'array', items: { type: 'number' } },
        seek_seconds: { type: 'number' },
        volume: { type: 'number' },
      },
      required: ['action'],
    },
    run: async ({ store, backend }, args) => {
      const action = String(args.action || '');
      if (!['play', 'pause', 'resume', 'next', 'previous', 'seek', 'volume', 'queue'].includes(action)) {
        throw new AppError('invalid_action', 'Unknown playback action.', { status: 400 });
      }
      const command = { type: 'control_playback', action };
      if (args.track_id != null) {
        const trackId = Number(args.track_id);
        if (!store.getTrack(trackId)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Search the library for a valid track id.' });
        command.trackId = trackId;
      }
      if (Array.isArray(args.queue_track_ids)) {
        command.queueTrackIds = args.queue_track_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0 && store.getTrack(id)).slice(0, 2000);
      }
      if (args.seek_seconds != null) command.seekSeconds = Math.max(0, Number(args.seek_seconds) || 0);
      if (args.volume != null) command.volume = Math.min(1, Math.max(0, Number(args.volume)));
      if (action === 'play' && command.trackId == null && (!command.queueTrackIds || command.queueTrackIds.length === 0)) {
        throw new AppError('missing_track', 'Include track_id or queue_track_ids to play.', { status: 400 });
      }
      const result = await backend.send(command);
      return { action, result };
    },
  },
  {
    name: 'set_equalizer',
    description: 'Apply an EQ preset or set the preamp and 10 bands on the open Galaxy window.',
    permission: 'playback',
    inputSchema: {
      type: 'object',
      properties: {
        preset_name: { type: 'string' },
        preamp_db: { type: 'number' },
        bands_10: { type: 'array', items: { type: 'number' } },
      },
    },
    run: async ({ store, backend }, args) => {
      if (args.preset_name) {
        const name = String(args.preset_name).trim();
        const preset = store.listEqPresets().find((entry) => entry.name.toLowerCase() === name.toLowerCase());
        if (!preset) throw new AppError('preset_not_found', 'That EQ preset was not found.', { status: 404, recovery: 'Use Flat, Bass, Treble, Vocal, Galaxy, or a preset saved in Galaxy.' });
        const result = await backend.send({ type: 'set_equalizer', presetName: preset.name });
        return { preset_name: preset.name, result };
      }
      const bands = Array.isArray(args.bands_10) ? args.bands_10.map(Number) : [];
      if (bands.length !== 10 || bands.some((value) => !Number.isFinite(value))) {
        throw new AppError('invalid_bands', 'bands_10 must have 10 numbers between -12 and 12.', { status: 400 });
      }
      const clamp = (value) => Math.round(Math.min(12, Math.max(-12, value)) * 10) / 10;
      const payload = { type: 'set_equalizer', preampDb: clamp(Number(args.preamp_db ?? 0)), bands: bands.map(clamp) };
      const result = await backend.send(payload);
      return { preamp_db: payload.preampDb, bands_10: payload.bands, result };
    },
  },
  {
    name: 'get_now_playing',
    description: 'Read what is playing in the open Galaxy window, or the last saved session when the app is closed.',
    permission: 'read',
    inputSchema: { type: 'object', properties: {} },
    run: async ({ store, backend }) => nowPlayingPayload(store, backend),
  },
  {
    name: 'import_inbox_scan',
    description: 'Scan the inbox folder. A dry run reports what would be copied; a real scan requires write permission.',
    permission: 'write',
    inputSchema: { type: 'object', properties: { dry_run: { type: 'boolean' } } },
    run: async ({ store, offline }, args) => {
      const dryRun = args.dry_run !== false;
      const report = await scanInbox(store, { dryRun, offline });
      return {
        dry_run: dryRun,
        folder: report.folder,
        total: report.total,
        copied: report.copied,
        duplicates: report.duplicates,
        needsReview: report.needsReview,
        failed: report.failed,
        skipped: report.skipped,
        items: report.items.slice(0, 50),
      };
    },
  },
  {
    name: 'enrich_track',
    description: 'Run deterministic official enrichment for one track id. Returns applied fields with provenance. Never overwrites user-edited fields. Use dry_run to preview without writes.',
    permission: 'write',
    inputSchema: {
      type: 'object',
      properties: { track_id: { type: 'number' }, dry_run: { type: 'boolean' } },
      required: ['track_id'],
      additionalProperties: false,
    },
    run: async ({ store }, args) => {
      const { trackId } = requireTrack(store, args.track_id);
      const dryRun = args.dry_run === true;
      if (dryRun) {
        return {
          track_id: trackId,
          dry_run: true,
          job_id: null,
          status: 'dry_run',
          offline: true,
          degraded: false,
          applied: [],
          queued: [],
          rejected: 0,
          completeness_score: store.getMetadataExtra(trackId)?.completeness?.score ?? null,
          provenance: [],
          user_locked_fields: userLockedFields(store, trackId),
          track: trackSummary(store.getTrack(trackId)),
          note: 'Dry run: deterministic enrichment was not run. No fields or provenance rows were written.',
        };
      }
      const summary = await enrichTrack(store, trackId, { offline: true });
      if (!summary) throw new AppError('track_not_found', `Unknown track id: ${trackId}.`, { status: 404 });
      const explained = explainTrack(store, trackId).fields;
      const appliedSet = new Set(summary.applied || []);
      return {
        track_id: trackId,
        dry_run: false,
        job_id: summary.jobId,
        status: summary.status,
        offline: Boolean(summary.offline),
        degraded: Boolean(summary.degraded),
        applied: summary.applied || [],
        queued: summary.queued || [],
        rejected: Number(summary.rejected) || 0,
        completeness_score: summary.completeness?.score ?? null,
        provenance: explained.filter((entry) => appliedSet.has(entry.field)).map(explainedField),
        user_locked_fields: userLockedFields(store, trackId),
        track: trackSummary(store.getTrack(trackId)),
        note: 'Deterministic official enrichment only. User-edited fields are never touched.',
      };
    },
  },
  {
    name: 'research_track',
    description: 'Run the configured research lane for one track id. Queues candidates for review only and never writes the track row. Returns lane, job id, candidate count, cost in cents and fixture flag.',
    permission: 'write',
    inputSchema: {
      type: 'object',
      properties: { track_id: { type: 'number' }, dry_run: { type: 'boolean' } },
      required: ['track_id'],
      additionalProperties: false,
    },
    run: async ({ store, researchOptions }, args) => {
      const { trackId } = requireTrack(store, args.track_id);
      const dryRun = args.dry_run === true;
      if (dryRun) {
        const info = await researchInfo(store, { ...(researchOptions || {}), timeoutMs: researchOptions?.timeoutMs ?? 800 });
        return {
          track_id: trackId,
          dry_run: true,
          lane: info.status.lane,
          model: info.status.model || null,
          available: !info.status.degraded,
          fixture: false,
          job_id: null,
          candidate_count: 0,
          cost_cents: 0,
          queued_review_id: null,
          queued_review_ids: [],
          written_track_fields: [],
          applied: [],
          rejected_count: 0,
          missing_fields: [],
          candidates: [],
          label: 'Dry run: no model call, no candidates queued, no job written.',
          error: info.status.error || null,
        };
      }
      const summary = await runResearch(store, trackId, { ...(researchOptions || {}) });
      if (!summary) throw new AppError('track_not_found', `Unknown track id: ${trackId}.`, { status: 404 });
      const review = summary.reviewId ? store.getReview(summary.reviewId) : null;
      const candidates = (review?.candidates || []).map((entry) => ({
        field: entry.field,
        value: entry.value,
        source_title: entry.source || entry.sourceName || null,
        source_type: entry.sourceType || null,
        source_url: entry.url || null,
        quote: entry.quote || null,
        confidence: entry.confidence ?? null,
        tier: entry.evidenceTier || entry.tier || null,
        model: entry.model ?? null,
        fixture: Boolean(entry.fixture),
      }));
      return {
        track_id: trackId,
        dry_run: false,
        lane: summary.lane,
        model: summary.model || null,
        available: Boolean(summary.available),
        fixture: Boolean(summary.fixture),
        job_id: summary.jobId,
        candidate_count: summary.accepted?.length ?? candidates.length,
        cost_cents: Number(summary.job?.costCents ?? summary.actualCostCents ?? 0),
        queued_review_id: summary.reviewId ?? null,
        queued_review_ids: summary.queued || [],
        written_track_fields: [],
        applied: summary.applied || [],
        rejected_count: summary.rejected?.length ?? 0,
        missing_fields: summary.missingFields || [],
        candidates,
        label: summary.label || '',
        error: summary.error || null,
      };
    },
  },
  {
    name: 'explain_metadata',
    description: 'Read provenance for one field or a whole track: value, source tier, source title and URL, retrieved date, model name and fixture flag. Research values are marked as not official.',
    permission: 'read',
    inputSchema: {
      type: 'object',
      properties: { track_id: { type: 'number' }, field: { type: 'string' }, dry_run: { type: 'boolean' } },
      required: ['track_id'],
      additionalProperties: false,
    },
    run: ({ store }, args) => {
      const { trackId } = requireTrack(store, args.track_id);
      const all = explainTrack(store, trackId).fields;
      const wanted = args.field ? all.filter((entry) => entry.field === args.field) : all;
      return {
        track_id: trackId,
        dry_run: Boolean(args.dry_run),
        field_filter: args.field ?? null,
        field_found: args.field ? wanted.length > 0 : true,
        field_count: wanted.length,
        fields: wanted.map(explainedField),
        note: 'Research values are model inference accepted by the user, not official. Tier and confidence match the validator.',
      };
    },
  },
  {
    name: 'quality_report',
    description: 'Read the quality label per track, evidence summary, confidence class and inconclusive list for an album or the library. Labels describe evidence, not a verdict.',
    permission: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['library', 'album'] },
        album_id: { type: 'number' },
        dry_run: { type: 'boolean' },
      },
      required: ['scope'],
      additionalProperties: false,
    },
    run: ({ store }, args) => {
      const scope = args.scope;
      let album = null;
      if (scope === 'album') {
        if (args.album_id == null) throw new AppError('invalid_input', 'album_id is required when scope is "album".', { status: 400, recovery: 'Pass a valid album_id with scope "album" or use scope "library".' });
        const albumId = Number(args.album_id);
        if (!Number.isInteger(albumId) || albumId <= 0) throw new AppError('invalid_input', 'album_id must be a positive integer.', { status: 400 });
        album = store.db.prepare('SELECT id, title FROM albums WHERE id = ?').get(albumId) || null;
        if (!album) throw new AppError('album_not_found', `Unknown album id: ${albumId}.`, { status: 404 });
      } else if (args.album_id != null) {
        throw new AppError('invalid_input', 'album_id is only allowed when scope is "album".', { status: 400 });
      }
      const base = `SELECT t.id, t.title, COALESCE(ar.name, '') AS artist, al.title AS album,
          COALESCE(tq.quality_label, 'unknown') AS quality_label,
          COALESCE(tq.source_ceiling, 'unknown') AS source_ceiling,
          tq.spectral_confidence, tq.quality_notes, tq.analyzed_at
        FROM tracks t
        JOIN artists ar ON ar.id = t.artist_id
        LEFT JOIN albums al ON al.id = t.album_id
        LEFT JOIN track_quality tq ON tq.track_id = t.id`;
      const rows = scope === 'album' ? store.db.prepare(`${base} WHERE t.album_id = ? ORDER BY t.id`).all(Number(album.id)) : store.db.prepare(`${base} ORDER BY t.id`).all();
      const tracks = rows.map((row) => {
        const qualityLabel = normalizeQualityLabel(row.quality_label);
        const confidenceClass = row.spectral_confidence || 'not_measured';
        const evidenceSummary = row.quality_notes || (qualityLabel === 'unknown' ? 'Unknown (analysis pending)' : LABEL_TEXT[qualityLabel]);
        const sourceCeiling = row.source_ceiling || 'unknown';
        return {
          track_id: Number(row.id),
          title: row.title,
          artist: row.artist,
          album: row.album || null,
          quality_label: qualityLabel,
          label_text: LABEL_TEXT[qualityLabel],
          source_ceiling: sourceCeiling,
          source_ceiling_text: SOURCE_CEILING_TEXT[sourceCeiling] || SOURCE_CEILING_TEXT.unknown,
          confidence_class: confidenceClass,
          confidence_text: confidenceText(confidenceClass),
          evidence_summary: evidenceSummary,
          analyzed_at: row.analyzed_at || null,
          inconclusive: confidenceClass === 'inconclusive' || qualityLabel === 'unknown',
        };
      });
      const summary = albumQualitySummary(tracks.map((track) => track.quality_label));
      const inconclusiveTracks = tracks
        .filter((track) => track.inconclusive)
        .map((track) => ({
          track_id: track.track_id,
          title: track.title,
          confidence_class: track.confidence_class,
          confidence_text: track.confidence_text,
          evidence_summary: track.evidence_summary,
          reason: track.evidence_summary,
        }));
      return {
        scope,
        dry_run: Boolean(args.dry_run),
        album_id: album ? Number(album.id) : null,
        album_title: album ? album.title : null,
        library_total: Number(store.db.prepare('SELECT COUNT(*) AS n FROM tracks').get()?.n || 0),
        track_count: tracks.length,
        counts: summary.counts,
        weakest_label: summary.weakestLabel,
        weakest_label_text: summary.labelText,
        mixed: summary.mixed,
        pending: summary.pending,
        summary_text: summary.text,
        tracks,
        inconclusive_tracks: inconclusiveTracks,
        note: 'Labels describe evidence, not a verdict.',
      };
    },
  },
  {
    name: 'upgrade_candidates',
    description: 'Read the upgrade queue with the reason per track. Read-only; writes nothing to track rows.',
    permission: 'read',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' }, dry_run: { type: 'boolean' } },
      additionalProperties: false,
    },
    run: ({ store }, args) => {
      const queue = computeUpgradeQueue(store);
      const limit = args.limit == null ? queue.candidates.length : Math.max(1, Math.min(200, Number(args.limit) || 1));
      const candidates = queue.candidates.slice(0, limit).map((candidate) => ({
        rank: candidate.rank,
        track_id: candidate.trackId,
        title: candidate.title,
        artist: candidate.artist,
        album: candidate.album,
        quality_label: candidate.qualityLabel,
        label_text: candidate.labelText,
        source_ceiling: candidate.sourceCeiling,
        plays: candidate.plays,
        liked: candidate.liked,
        playlist_count: candidate.playlistCount,
        score: candidate.score,
        reasons: candidate.reasons,
        reason_text: candidate.reasons.join('; '),
        isrc: candidate.isrc,
        musicbrainz_recording_id: candidate.musicbrainzRecordingId,
      }));
      return {
        dry_run: Boolean(args.dry_run),
        library_total: queue.summary.totalTracks,
        candidate_count: queue.candidates.length,
        returned_count: candidates.length,
        verified_lossless: queue.summary.verifiedLossless,
        candidates,
        note: 'Read-only upgrade queue. Galaxy does not download, search or add tracks for you.',
      };
    },
  },
];

async function nowPlayingPayload(store, backend) {
  let report = null;
  try {
    report = await backend.nowPlaying();
  } catch {
    report = null;
  }
  if (report && report.fresh) {
    return {
      app_running: true,
      source: 'live',
      current_track_id: report.currentTrackId ?? null,
      title: report.title ?? null,
      artist: report.artist ?? null,
      is_playing: Boolean(report.isPlaying),
      position_ms: report.currentTimeMs ?? 0,
      duration_ms: report.durationMs ?? 0,
      queue_index: report.queueIndex ?? 0,
      queue_length: Array.isArray(report.queue) ? report.queue.length : Number(report.queue) || 0,
      volume: report.volume ?? 0.8,
      shuffle: Boolean(report.shuffle),
      repeat_mode: report.repeatMode || 'off',
      eq: report.eq || null,
    };
  }
  const session = store.getPlayerSession();
  const track = session?.currentTrackId != null ? store.getTrack(session.currentTrackId) : null;
  return {
    app_running: false,
    source: 'saved-session',
    message: 'Galaxy Music Library is not open. Showing the last saved player session.',
    current_track_id: session?.currentTrackId ?? null,
    title: track?.title ?? null,
    artist: track?.artist ?? null,
    is_playing: false,
    position_ms: session?.positionMs ?? 0,
    duration_ms: track?.durationMs ?? 0,
    queue_index: session?.queueIndex ?? 0,
    queue_length: session?.queue?.length ?? 0,
    volume: session?.volume ?? 0.8,
    shuffle: session?.shuffle ?? false,
    repeat_mode: session?.repeatMode || 'off',
    eq: null,
  };
}

const RESOURCE_DEFS = [
  { uri: 'music://library/summary', name: 'Library summary', description: 'Track, album, artist, playlist, play, and lossless counts.', mimeType: 'application/json' },
  { uri: 'music://player/now-playing', name: 'Now playing', description: 'Live player state, or the last saved session when the app is closed.', mimeType: 'application/json' },
  { uri: 'music://vault/{track_id}', name: 'Track markdown note', description: 'Markdown vault note for one track id.', mimeType: 'text/markdown' },
  { uri: 'music://playlists', name: 'Playlists', description: 'Playlists with their track ids.', mimeType: 'application/json' },
  { uri: 'music://stats/summary', name: 'Listening stats summary', description: 'Counted plays, listening time, and top tracks and artists.', mimeType: 'application/json' },
];

function summarizeArgs(args) {
  try {
    const text = JSON.stringify(args ?? {});
    return text.length > 220 ? `${text.slice(0, 217)}...` : text;
  } catch {
    return '';
  }
}

function summarizeResultText(data) {
  try {
    if (data && typeof data === 'object') {
      if (Array.isArray(data.tracks)) return `ok: ${data.count ?? data.tracks.length} tracks`;
      if (data.markdown) return `ok: note for track ${data.track_id}`;
      if (data.applied || data.rejected !== undefined) return `ok: ${JSON.stringify(data).slice(0, 120)}`;
      return `ok: ${Object.keys(data).slice(0, 6).join(', ')}`;
    }
    return String(data).slice(0, 120);
  } catch {
    return 'ok';
  }
}

/**
 * JSON-RPC 2.0 MCP handler shared by the HTTP loopback transport and the stdio binary.
 * context: { store, metadata, backend, offline, transport }
 */
export function createMcpHandler(context) {
  const { store, metadata, backend, offline, researchOptions } = context;

  async function callTool(name, args, transport) {
    const started = performance.now();
    const def = TOOL_DEFS.find((tool) => tool.name === name);
    if (!def) {
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
    }
    let permission = def.permission;
    // A dry run changes nothing, so previews stay available while write tools are off.
    if (args?.dry_run === true && ['update_track_metadata', 'batch_update_metadata', 'import_inbox_scan', 'enrich_track', 'research_track'].includes(name)) permission = 'read';
    if (name === 'import_inbox_scan' && args?.dry_run !== false) permission = 'read';
    const writeEnabled = store.getSetting('mcpWriteEnabled', '0') === '1';
    const playbackEnabled = store.getSetting('mcpPlaybackEnabled', '0') === '1';
    const audit = (status, resultText) => {
      store.addMcpAudit({
        transport,
        tool: name,
        permission,
        argsSummary: summarizeArgs(args),
        result: resultText,
        status,
        durationMs: performance.now() - started,
      });
    };
    try {
      const safeArgs = validateToolArgs(def, args);
      if (permission === 'write' && !writeEnabled) {
        throw new AppError('permission_denied', 'Permission denied: write tools are off. Turn on "Allow write tools" in Galaxy Settings → AI and MCP.', {
          status: 403,
          recovery: 'Open Galaxy Settings → AI and MCP and enable write tools, then try again.',
        });
      }
      if (permission === 'playback' && !playbackEnabled) {
        throw new AppError('permission_denied', 'Permission denied: playback control is off. Turn on "Allow playback control" in Galaxy Settings → AI and MCP.', {
          status: 403,
          recovery: 'Open Galaxy Settings → AI and MCP and enable playback control, then try again.',
        });
      }
      const data = await def.run({ store, metadata, backend, offline, researchOptions }, safeArgs);
      audit('ok', summarizeResultText(data));
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    } catch (error) {
      const status = error?.code === 'permission_denied' ? 'denied' : 'error';
      const message = error?.message || 'The tool failed.';
      audit(status, message);
      return { content: [{ type: 'text', text: message }], isError: true };
    }
  }

  async function readResource(uri) {
    if (uri === 'music://library/summary') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(store.getLibrarySummary(), null, 2) }] };
    }
    if (uri === 'music://player/now-playing') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await nowPlayingPayload(store, backend), null, 2) }] };
    }
    if (uri === 'music://playlists') {
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ playlists: store.listPlaylists() }, null, 2) }] };
    }
    if (uri === 'music://stats/summary') {
      const stats = store.getStats();
      const body = { summary: stats.summary, topTracks: stats.topTracks, topArtists: stats.topArtists, topAlbums: stats.topAlbums, recent: stats.recent };
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(body, null, 2) }] };
    }
    const vaultMatch = /^music:\/\/vault\/(\d+)$/.exec(String(uri || ''));
    if (vaultMatch) {
      const note = readVaultNote(store, Number(vaultMatch[1]));
      return { contents: [{ uri, mimeType: 'text/markdown', text: note.markdown }] };
    }
    throw new AppError('resource_not_found', `Unknown resource: ${uri}`, { status: 404 });
  }

  return {
    async handle(message, options = {}) {
      const transport = options.transport || 'http';
      if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return jsonRpcError(message?.id, -32600, 'Invalid JSON-RPC request.');
      }
      const isNotification = message.id === undefined || message.id === null;
      const id = message.id;
      const method = message.method;
      try {
        if (method.startsWith('notifications/')) return null;
        if (method === 'initialize') {
          const requested = String(message.params?.protocolVersion || PROTOCOL_VERSION);
          const supported = ['2025-06-18', '2025-03-26', '2024-11-05'];
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: supported.includes(requested) ? requested : PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
              serverInfo: SERVER_INFO,
              instructions: 'Local Galaxy Music Library server. Read-only by default. Write and playback tools need permission in Galaxy Settings → AI and MCP.',
            },
          };
        }
        if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
        if (method === 'tools/list') {
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: TOOL_DEFS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
          };
        }
        if (method === 'tools/call') {
          const name = message.params?.name;
          const args = message.params?.arguments ?? {};
          if (!name) return jsonRpcError(id, -32602, 'Missing tool name.');
          const result = await callTool(String(name), args, transport);
          return { jsonrpc: '2.0', id, result };
        }
        if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: RESOURCE_DEFS } };
        if (method === 'resources/read') {
          const uri = message.params?.uri;
          if (!uri) return jsonRpcError(id, -32602, 'Missing resource uri.');
          try {
            const result = await readResource(String(uri));
            return { jsonrpc: '2.0', id, result };
          } catch (error) {
            return jsonRpcError(id, -32002, error?.message || 'Resource not found.', { uri });
          }
        }
        if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
        if (method === 'logging/setLevel') return { jsonrpc: '2.0', id, result: {} };
        if (isNotification) return null;
        return jsonRpcError(id, -32601, `Method not found: ${method}`);
      } catch (error) {
        return jsonRpcError(id, -32603, error?.message || 'Internal error.');
      }
    },
  };
}

// ---------- HTTP loopback transport ----------

export function createMcpHttpServer({ mcp, store, port = 4789 }) {
  let server = null;
  let boundPort = null;
  let lastError = null;

  function tokenMatches(header) {
    const expected = store.getMcpToken();
    const value = String(header || '');
    const bearer = /^Bearer\s+(.+)$/i.exec(value);
    if (!bearer) return false;
    const given = Buffer.from(bearer[1].trim(), 'utf8');
    const want = Buffer.from(expected, 'utf8');
    if (given.length !== want.length) return false;
    return crypto.timingSafeEqual(given, want);
  }

  async function handleRequest(req, res) {
    const hostHeader = String(req.headers.host || '');
    const hostName = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (hostHeader && !['127.0.0.1', 'localhost', '::1'].includes(hostName)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'forbidden_host', message: 'MCP is only available on this PC.' } }));
      return;
    }
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'not_found', message: 'Use POST /mcp.' } }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
      res.end(JSON.stringify({ error: { code: 'method_not_allowed', message: 'Use POST /mcp.' } }));
      return;
    }
    if (!tokenMatches(req.headers.authorization)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'A valid bearer token is required. Copy the token from Galaxy Settings → AI and MCP.' } }));
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(jsonRpcError(null, -32600, 'Request too large.')));
        return;
      }
      chunks.push(chunk);
    }
    let parsed;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error.')));
      return;
    }
    const batch = Array.isArray(parsed);
    const messages = batch ? parsed : [parsed];
    const responses = [];
    for (const message of messages) {
      const response = await mcp.handle(message, { transport: 'http' });
      if (response !== null && response !== undefined) responses.push(response);
    }
    if (responses.length === 0) {
      res.writeHead(202, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const body = JSON.stringify(batch ? responses : responses[0]);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    res.end(body);
  }

  return {
    status() {
      return {
        running: Boolean(server),
        host: '127.0.0.1',
        port: boundPort,
        url: boundPort ? `http://127.0.0.1:${boundPort}/mcp` : null,
        error: lastError,
      };
    },
    async start() {
      lastError = null;
      server = http.createServer((req, res) => {
        handleRequest(req, res).catch((error) => {
          if (res.headersSent) {
            try {
              res.destroy();
            } catch {
              // ignore
            }
            return;
          }
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(jsonRpcError(null, -32603, error?.message || 'Internal error.')));
        });
      });
      server.keepAliveTimeout = 5000;
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
          });
        });
        boundPort = server.address().port;
      } catch (error) {
        lastError = error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : error.message;
        try {
          server.close();
        } catch {
          // ignore
        }
        server = null;
        boundPort = null;
      }
      return this.status();
    },
    async close() {
      if (server) {
        const closing = server;
        server = null;
        boundPort = null;
        await new Promise((resolve) => {
          closing.close(() => resolve());
          if (typeof closing.closeAllConnections === 'function') closing.closeAllConnections();
        });
      }
    },
  };
}

// ---------- config snippets and config merge ----------

function escapeToml(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function mcpScriptPath() {
  return path.join(__dirname, 'mcp-stdio.mjs');
}

export function buildMcpSnippets(store, httpStatus) {
  const command = process.execPath;
  const args = [mcpScriptPath()];
  const env = { GALAXY_DATA_DIR: store.dataDir };
  const stdioEntry = { command, args, env };
  const jsonBlock = JSON.stringify({ mcpServers: { galaxy: stdioEntry } }, null, 2);
  const codex = `[mcp_servers.galaxy]\ncommand = "${escapeToml(command)}"\nargs = ["${escapeToml(args[0])}"]\n\n[mcp_servers.galaxy.env]\nGALAXY_DATA_DIR = "${escapeToml(store.dataDir)}"\n`;
  const httpUrl = httpStatus?.url || `http://127.0.0.1:${store.getSetting('mcpHttpPort', '4789')}/mcp`;
  const chatgpt = [
    'ChatGPT desktop / web:',
    `Streamable HTTP endpoint on this PC: ${httpUrl}`,
    'Header: Authorization: Bearer <token from Galaxy Settings>',
    'ChatGPT web cannot reach 127.0.0.1 directly. Use OpenAI Secure MCP Tunnel to forward this loopback endpoint.',
    'Galaxy never exposes a public or unauthenticated MCP server.',
  ].join('\n');
  return {
    claude: jsonBlock,
    cursor: jsonBlock,
    codex,
    chatgpt,
    stdio: stdioEntry,
    http: { url: httpUrl },
  };
}

export function defaultClientConfigPath(client) {
  const home = process.env.HOME || process.env.USERPROFILE || process.cwd();
  if (client === 'claude') {
    if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
    if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
  }
  if (client === 'cursor') return path.join(home, '.cursor', 'mcp.json');
  throw new AppError('invalid_client', 'Config merge is available for Claude Desktop and Cursor.', {
    status: 400,
    recovery: 'Copy the Codex or ChatGPT snippet instead.',
  });
}

/** Merges one server entry into a JSON client config. Backs up the existing file first. */
export function mergeMcpConfig(filePath, entry, serverName = 'galaxy') {
  if (!filePath || !path.isAbsolute(filePath)) {
    throw new AppError('invalid_path', 'Enter a full path to the client config file.', { status: 400, recovery: 'Use a full path such as C:\\Users\\you\\.cursor\\mcp.json.' });
  }
  const exists = fs.existsSync(filePath);
  let existing = {};
  if (exists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      existing = parsed;
    } catch {
      throw new AppError('invalid_config', 'That config file is not valid JSON, so Galaxy left it unchanged.', {
        status: 400,
        recovery: 'Fix the JSON in that file, or add the copied snippet by hand.',
      });
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = exists ? `${filePath}.galaxy-backup-${stamp}` : null;
  if (exists) fs.copyFileSync(filePath, backupPath);
  const mcpServers = existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers) ? existing.mcpServers : {};
  const merged = { ...existing, mcpServers: { ...mcpServers, [serverName]: entry } };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return { path: filePath, backupPath, created: !exists, serverName, servers: Object.keys(merged.mcpServers) };
}

export function errorMessageForAudit(error) {
  try {
    return toErrorPayload(error).body.error.message;
  } catch {
    return 'error';
  }
}
