import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Real app identifier required by LRCLIB. No personal contact data. */
export const LRCLIB_USER_AGENT =
  'GalaxyMusicLibrary/0.2 (local desktop music library; https://github.com/jgundara07-afk/galaxy-music-library)';

const LEAD_TIMESTAMPS = /^(?:\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/;
const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

function stampToMs(match) {
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const fractionRaw = match[3] || '';
  const fraction = fractionRaw ? Number(fractionRaw.padEnd(3, '0').slice(0, 3)) / 1000 : 0;
  return Math.round((minutes * 60 + seconds + fraction) * 1000);
}

/**
 * Parses LRC text into timed lines. Lines without a leading timestamp are kept
 * as plain lyrics. Metadata tags such as [ar:...] are ignored for display.
 */
export function parseLrc(text) {
  const lines = [];
  const plainLines = [];
  const seen = new Set();
  const addPlain = (value) => {
    const clean = value.trim();
    if (clean && !plainLines.includes(clean)) plainLines.push(clean);
  };
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const lead = LEAD_TIMESTAMPS.exec(line);
    if (lead) {
      const stamps = [...lead[0].matchAll(STAMP)].map(stampToMs);
      const body = line.slice(lead[0].length).trim();
      for (const timeMs of stamps) {
        const key = `${timeMs}\u0000${body}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push({ timeMs, text: body || '♪' });
      }
      if (body) addPlain(body);
      continue;
    }
    // Metadata tags like [ti:Title] or [offset:+0] are not lyric lines.
    if (/^\[[a-zA-Z#]+:[^\]]*\]$/.test(line)) continue;
    addPlain(line);
  }
  lines.sort((a, b) => a.timeMs - b.timeMs || a.text.localeCompare(b.text));
  return { synced: lines, plain: plainLines.join('\n') };
}

export function plainFromSynced(synced) {
  return synced
    .map((line) => line.text)
    .filter((text) => text && text !== '♪')
    .join('\n');
}

/** Classifies raw lyric text into synced lines and plain text. */
export function classifyLyrics(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const parsed = parseLrc(raw);
  const hasSynced = parsed.synced.length > 0;
  const plain = parsed.plain || (hasSynced ? plainFromSynced(parsed.synced) : '');
  if (!hasSynced && !plain) return null;
  return {
    raw,
    synced: hasSynced ? parsed.synced : [],
    hasSynced,
    plain: plain || null,
  };
}

/** Reads USLT/LYRICS style tags through ffprobe format tags. */
export async function readEmbeddedLyrics(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  let tags = {};
  try {
    tags = JSON.parse(result.stdout).format?.tags || {};
  } catch {
    return null;
  }
  for (const [key, value] of Object.entries(tags)) {
    if (!/lyric|^uslt/i.test(key)) continue;
    if (typeof value !== 'string' || !value.trim()) continue;
    const classified = classifyLyrics(value);
    if (classified) return { ...classified, tag: key };
  }
  return null;
}

function sidecarCandidates(fileRow) {
  const candidates = [];
  const addFor = (filePath) => {
    if (!filePath) return;
    const ext = path.extname(filePath);
    if (!ext) return;
    candidates.push(filePath.slice(0, -ext.length) + '.lrc');
    candidates.push(filePath.slice(0, -ext.length) + '.LRC');
  };
  addFor(fileRow.file_path);
  addFor(fileRow.original_path || null);
  addFor(fileRow.inbox_source || null);
  return [...new Set(candidates)];
}

/** Looks for an .lrc sidecar beside the managed file or the original/inbox source. */
export function readSidecarLyrics(fileRow) {
  if (!fileRow) return null;
  for (const candidate of sidecarCandidates(fileRow)) {
    let text;
    try {
      if (!fs.existsSync(candidate)) continue;
      const stat = fs.statSync(candidate);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      text = fs.readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }
    const classified = classifyLyrics(text);
    if (classified) return { ...classified, filePath: candidate };
  }
  return null;
}

/**
 * Looks up lyrics on LRCLIB using a local cache table. Callers decide whether
 * online lookup is allowed (offline mode never calls this).
 */
export async function fetchLrclib(store, track, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'unavailable' };
  const params = new URLSearchParams({ track_name: track.title || '', artist_name: track.artist || '' });
  if (track.album) params.set('album_name', track.album);
  if (track.durationMs) params.set('duration', String(Math.round(track.durationMs / 1000)));
  const cacheKey = `lrclib:${String(track.title || '').toLowerCase()}|${String(track.artist || '').toLowerCase()}|${Math.round((track.durationMs || 0) / 1000)}`;
  const cached = store.getLyricsCache(cacheKey);
  if (cached) return cached;
  let payload;
  try {
    const response = await fetchImpl(`https://lrclib.net/api/get?${params.toString()}`, {
      headers: { 'User-Agent': LRCLIB_USER_AGENT, Accept: 'application/json' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(deps.timeoutMs || 8000) : undefined,
    });
    if (response.status === 404) {
      payload = { ok: true, status: 'not_found' };
    } else if (!response.ok) {
      return { ok: false, reason: 'http_error', status: response.status };
    } else {
      const data = await response.json();
      payload = {
        ok: true,
        status: 'ok',
        syncedLyrics: typeof data?.syncedLyrics === 'string' ? data.syncedLyrics : null,
        plainLyrics: typeof data?.plainLyrics === 'string' ? data.plainLyrics : null,
      };
    }
  } catch (error) {
    return { ok: false, reason: 'network', message: error?.message || 'Network error' };
  }
  store.setLyricsCache(cacheKey, payload);
  return payload;
}

/**
 * Collects lyrics for one track in source order:
 * embedded tags, .lrc sidecar, optional LRCLIB lookup (cached), stored copy.
 */
export async function collectLyrics(store, trackId, options = {}) {
  const track = store.getTrack(trackId);
  if (!track) return null;
  const file = store.getTrackFile(trackId) || {};
  const offline = Boolean(options.offline);
  const online = Boolean(options.online);

  // 1. Embedded lyrics tag (USLT / LYRICS).
  let embedded = null;
  try {
    embedded = await readEmbeddedLyrics(file.file_path);
  } catch {
    embedded = null;
  }
  if (embedded) {
    store.setTrackLyrics(trackId, {
      plain: embedded.plain,
      syncedJson: embedded.hasSynced ? JSON.stringify(embedded.synced) : null,
      source: 'embedded',
    });
    return { ...store.getTrackLyrics(trackId), onlineBlocked: false };
  }

  // 2. Local .lrc sidecar beside the managed file or the source file.
  const sidecar = readSidecarLyrics(file);
  if (sidecar) {
    store.setTrackLyrics(trackId, {
      plain: sidecar.plain,
      syncedJson: sidecar.hasSynced ? JSON.stringify(sidecar.synced) : null,
      source: 'sidecar',
    });
    return { ...store.getTrackLyrics(trackId), onlineBlocked: false };
  }

  const existing = store.getTrackLyrics(trackId);
  if (existing.plain || (existing.synced && existing.synced.length > 0)) {
    return { ...existing, onlineBlocked: false };
  }

  // 3. LRCLIB lookup, only when online search is allowed.
  if (online) {
    if (offline) {
      return { ...existing, onlineBlocked: true, message: 'Offline mode is on. Galaxy did not search online for lyrics.' };
    }
    const payload = await fetchLrclib(store, track, options.deps || {});
    if (payload.ok === false) {
      return { ...existing, onlineBlocked: false, message: 'Galaxy could not reach LRCLIB. Check your connection and try again.' };
    }
    if (payload.status === 'ok') {
      const syncedText = payload.syncedLyrics || '';
      const plainText = payload.plainLyrics || '';
      let synced = [];
      let plain = plainText.trim();
      if (syncedText) {
        const classified = classifyLyrics(syncedText);
        if (classified) {
          synced = classified.synced;
          if (!plain) plain = classified.plain || '';
        }
      }
      if (plain || synced.length > 0) {
        store.setTrackLyrics(trackId, {
          plain: plain || null,
          syncedJson: synced.length > 0 ? JSON.stringify(synced) : null,
          source: 'lrclib',
        });
        return { ...store.getTrackLyrics(trackId), onlineBlocked: false };
      }
    }
    return { ...existing, onlineBlocked: false, message: 'LRCLIB has no lyrics for this track.' };
  }

  return { ...existing, onlineBlocked: false };
}
