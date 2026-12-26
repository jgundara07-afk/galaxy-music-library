import { resolveTool, runProcess } from './tools.mjs';

/**
 * ReplayGain support: read embedded replaygain_track_gain / replaygain_album_gain
 * tags when present, otherwise estimate a gain from ffmpeg volumedetect's
 * mean_volume. Estimates target -18 dBFS and are clamped to ±12 dB for safety.
 * This is a WebAudio gain adjustment, not an audiophile loudness standard.
 */

export function clampReplayGainDb(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.min(12, Math.max(-12, number)) * 100) / 100;
}

/** Parses a tag like "-3.50 dB" or "+2.1 dB". Returns the raw dB number, or null. */
export function parseReplayGainTag(value) {
  if (value == null) return null;
  const match = /([+-]?\d+(?:\.\d+)?)\s*dB/i.exec(String(value));
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isFinite(number) ? number : null;
}

/** Estimated gain from ffmpeg volumedetect mean_volume (dBFS). */
export function gainFromMeanVolume(meanDb) {
  const number = Number(meanDb);
  if (!Number.isFinite(number)) return null;
  return clampReplayGainDb(-18 - number);
}

export function parseMeanVolume(text) {
  const match = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(String(text || ''));
  if (!match) return null;
  const number = Number(match[1]);
  return Number.isFinite(number) ? number : null;
}

export async function measureMeanVolume(filePath, deps = {}) {
  const ffmpeg = deps.ffmpeg || resolveTool('ffmpeg');
  const run = deps.runProcess || runProcess;
  try {
    const result = await run(
      ffmpeg,
      ['-hide_banner', '-nostats', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
      { timeoutMs: deps.timeoutMs || 30000 },
    );
    return parseMeanVolume(result?.stderr);
  } catch {
    return null;
  }
}

function lowerTags(probe) {
  const tags = {};
  for (const source of [probe?.format?.tags, probe?.audio?.tags]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      const k = String(key).toLowerCase();
      if (value != null && tags[k] === undefined) tags[k] = String(value);
    }
  }
  return tags;
}

/**
 * Stores ReplayGain values on a track right after import. Never throws: import
 * must succeed even when the measurement tool is unavailable.
 */
export async function enrichReplayGain(store, trackId, filePath, probe = null, deps = {}) {
  try {
    const tags = lowerTags(probe || {});
    const trackTag = parseReplayGainTag(tags['replaygain_track_gain'] ?? tags['replaygain_track_gain_db']);
    const albumTag = parseReplayGainTag(tags['replaygain_album_gain'] ?? tags['replaygain_album_gain_db']);
    if (trackTag != null) {
      store.setTrackReplayGain(trackId, {
        trackGainDb: clampReplayGainDb(trackTag),
        albumGainDb: albumTag != null ? clampReplayGainDb(albumTag) : null,
        source: 'tag',
      });
      return { trackGainDb: clampReplayGainDb(trackTag), albumGainDb: albumTag != null ? clampReplayGainDb(albumTag) : null, source: 'tag' };
    }
    const meanDb = await measureMeanVolume(filePath, deps);
    const gain = gainFromMeanVolume(meanDb);
    if (gain == null) return null;
    store.setTrackReplayGain(trackId, { trackGainDb: gain, albumGainDb: null, source: 'estimate' });
    return { trackGainDb: gain, albumGainDb: null, source: 'estimate', meanVolumeDb: meanDb };
  } catch {
    return null;
  }
}
