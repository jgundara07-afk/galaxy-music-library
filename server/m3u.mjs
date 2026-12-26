import path from 'node:path';
import { AppError } from './errors.mjs';

function managedRelativePath(libraryDir, filePath) {
  const rel = path.relative(libraryDir, filePath);
  return rel.split(path.sep).join('/');
}

/**
 * Builds an extended M3U playlist. Paths are relative to the managed library
 * folder so the file moves with the library. #GALAXY lines carry metadata.
 */
export function buildM3u8(playlist, entries, libraryDir) {
  const lines = ['#EXTM3U', `#PLAYLIST:${playlist.name}`];
  for (const { track, filePath } of entries) {
    lines.push(`#EXTINF:${Math.round((track.durationMs || 0) / 1000)},${track.artist} - ${track.title}`);
    lines.push(
      `#GALAXY:track_id=${track.id};album=${track.album || ''};album_artist=${track.albumArtist || ''};year=${track.year ?? ''};genre=${
        track.genre || ''
      }`,
    );
    lines.push(managedRelativePath(libraryDir, filePath));
  }
  return `${lines.join('\n')}\n`;
}

/** Parses an extended M3U playlist into entries with paths and metadata comments. */
export function parseM3u8(text) {
  const entries = [];
  let pending = null;
  const source = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const body = line.slice('#EXTINF:'.length);
      const comma = body.indexOf(',');
      const durationSec = Number(comma >= 0 ? body.slice(0, comma) : body) || 0;
      const display = comma >= 0 ? body.slice(comma + 1).trim() : '';
      const dash = display.indexOf(' - ');
      const artist = dash > 0 ? display.slice(0, dash).trim() : null;
      const title = dash > 0 ? display.slice(dash + 3).trim() : display || null;
      pending = { ...(pending || {}), durationSec, display, artist, title };
      continue;
    }
    if (line.startsWith('#GALAXY:')) {
      const meta = {};
      for (const part of line.slice('#GALAXY:'.length).split(';')) {
        const eq = part.indexOf('=');
        if (eq > 0) meta[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
      pending = { ...(pending || {}), meta };
      continue;
    }
    if (line.startsWith('#')) continue;
    entries.push({ ...(pending || {}), path: line });
    pending = null;
  }
  return entries;
}

/**
 * Imports an M3U8 playlist against the managed library. Only relative paths
 * inside the library are accepted; other entries are reported as missing.
 */
export function importM3u8(store, content, nameHint = '') {
  const parsed = parseM3u8(content);
  if (parsed.length === 0) {
    throw new AppError('empty_m3u8', 'This file has no track entries.', {
      status: 400,
      recovery: 'Export a playlist from Galaxy, or choose an .m3u8 file that lists track paths.',
    });
  }
  const tracks = store.listTracks();
  const byRelative = new Map();
  const byBasename = new Map();
  for (const track of tracks) {
    const file = store.getTrackFile(track.id);
    if (!file) continue;
    const rel = managedRelativePath(store.libraryDir, file.file_path).toLowerCase();
    byRelative.set(rel, track.id);
    const base = path.basename(file.file_path).toLowerCase();
    if (!byBasename.has(base)) byBasename.set(base, track.id);
  }
  const seen = new Set();
  const trackIds = [];
  const missing = [];
  for (const entry of parsed) {
    const rawPath = String(entry.path || '').trim();
    const clean = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    const lowered = clean.toLowerCase();
    if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || lowered.split('/').includes('..')) {
      missing.push({
        path: rawPath,
        title: entry.display || null,
        reason: clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) ? 'absolute_path' : 'invalid_path',
      });
      continue;
    }
    let trackId = byRelative.get(lowered) ?? byBasename.get(path.posix.basename(lowered)) ?? null;
    if (trackId == null && entry.meta?.track_id) {
      const candidate = Number(entry.meta.track_id);
      if (tracks.some((track) => track.id === candidate)) trackId = candidate;
    }
    if (trackId == null) {
      missing.push({ path: rawPath, title: entry.display || null, reason: 'missing' });
      continue;
    }
    if (seen.has(trackId)) continue;
    seen.add(trackId);
    trackIds.push(trackId);
  }
  if (trackIds.length === 0) {
    throw new AppError('no_tracks_matched', 'No tracks in this file match files in your library.', {
      status: 400,
      recovery: `${missing.length} ${missing.length === 1 ? 'entry was' : 'entries were'} not found in your library (${missing
        .slice(0, 3)
        .map((item) => item.path)
        .join(', ')}${missing.length > 3 ? ', ...' : ''}). Import the files first, then try again.`,
    });
  }
  const fromComment = /^#PLAYLIST:(.+)$/m.exec(String(content))?.[1]?.trim() || '';
  const name = (String(nameHint || '').trim() || fromComment || 'Imported playlist').slice(0, 80);
  const playlist = store.transaction(() => {
    const created = store.createPlaylist(name, 'Imported from an M3U8 file');
    for (const id of trackIds) store.addTrackToPlaylist(created.id, id);
    return store.getPlaylist(created.id);
  });
  return { playlist, imported: trackIds.length, total: parsed.length, missing };
}
