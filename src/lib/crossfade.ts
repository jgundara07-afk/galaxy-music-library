export type ReplayGainMode = 'off' | 'track' | 'album';

/**
 * Equal-power crossfade gains: outgoing = cos(p * π/2), incoming = sin(p * π/2).
 * out² + in² stays at 1 for every progress value, so loudness stays steady.
 */
export function equalPowerGains(progress: number): { out: number; in: number } {
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return { out: Math.cos((p * Math.PI) / 2), in: Math.sin((p * Math.PI) / 2) };
}

export function crossfadeProgress(elapsedMs: number, durationSec: number): number {
  if (!(durationSec > 0)) return 1;
  if (!Number.isFinite(elapsedMs)) return 0;
  return Math.min(1, Math.max(0, elapsedMs / (durationSec * 1000)));
}

/** Preload the next track when this many ms remain (at least 5 s, or fade + 1.5 s). */
export function preloadLeadMs(crossfadeSec: number): number {
  const fade = Number.isFinite(crossfadeSec) && crossfadeSec > 0 ? crossfadeSec : 0;
  return Math.max(5000, Math.round(fade * 1000) + 1500);
}

export function shouldStartCrossfade(remainingMs: number, crossfadeSec: number): boolean {
  if (!(crossfadeSec > 0)) return false;
  if (!Number.isFinite(remainingMs)) return false;
  return remainingMs <= crossfadeSec * 1000;
}

export function clampCrossfadeSec(value: number): number {
  const number = Number.isFinite(value) ? value : 0;
  return Math.round(Math.min(12, Math.max(0, number)) * 10) / 10;
}

export const REPLAYGAIN_LIMIT_DB = 12;

/** Linear gain for a ReplayGain value; Off or missing returns 1. Clamped to ±12 dB. */
export function replayGainLinear(gainDb: number | null | undefined): number {
  if (gainDb == null || !Number.isFinite(Number(gainDb))) return 1;
  const clamped = Math.min(REPLAYGAIN_LIMIT_DB, Math.max(-REPLAYGAIN_LIMIT_DB, Number(gainDb)));
  return 10 ** (clamped / 20);
}

/** Picks the ReplayGain value for a track under the given mode. */
export function pickReplayGainDb(
  mode: ReplayGainMode,
  track: { replayGainTrackDb?: number | null; replayGainAlbumDb?: number | null } | undefined | null,
): number | null {
  if (mode === 'off' || !track) return null;
  if (mode === 'album' && track.replayGainAlbumDb != null && Number.isFinite(track.replayGainAlbumDb)) return track.replayGainAlbumDb;
  if (track.replayGainTrackDb != null && Number.isFinite(track.replayGainTrackDb)) return track.replayGainTrackDb;
  return null;
}
