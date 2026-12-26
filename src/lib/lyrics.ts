import type { LyricLine } from './types';

/**
 * Offset convention: a positive offset shows lyrics later. A lyric line with
 * timeMs is shown when the player clock passes timeMs + offsetMs.
 */
export function findActiveLyricIndex(lines: LyricLine[], currentMs: number, offsetMs: number): number {
  if (!lines || lines.length === 0) return -1;
  const target = currentMs - offsetMs;
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeMs <= target) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** Player position to seek to when a lyric line is clicked. */
export function lyricSeekTarget(line: LyricLine, offsetMs: number): number {
  return Math.max(0, line.timeMs + offsetMs);
}

/** Display time of a lyric line after the offset is applied. */
export function lyricDisplayTime(line: LyricLine, offsetMs: number): number {
  return Math.max(0, line.timeMs + offsetMs);
}

export function formatLyricOffset(offsetMs: number): string {
  const sign = offsetMs > 0 ? '+' : offsetMs < 0 ? '−' : '';
  return `${sign}${Math.abs(offsetMs)} ms`;
}

/** Splits an FTS5 snippet with [brackets] into plain and highlighted parts. */
export function splitSnippet(snippet: string): Array<{ text: string; highlight: boolean }> {
  const parts: Array<{ text: string; highlight: boolean }> = [];
  const pattern = /\[([^\]]+)\]/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(snippet))) {
    if (match.index > lastIndex) parts.push({ text: snippet.slice(lastIndex, match.index), highlight: false });
    parts.push({ text: match[1], highlight: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < snippet.length) parts.push({ text: snippet.slice(lastIndex), highlight: false });
  return parts;
}

export const LYRIC_OFFSET_STORAGE_KEY = 'galaxy.lyrics.offsetMs';
export const LYRIC_OFFSET_LIMIT_MS = 60000;
export const LONG_INSTRUMENTAL_GAP_MS = 8000;

/** Keeps lyric offsets in the same one-minute range as the server. */
export function clampLyricOffset(offsetMs: number): number {
  return Math.max(-LYRIC_OFFSET_LIMIT_MS, Math.min(LYRIC_OFFSET_LIMIT_MS, Math.round(Number(offsetMs) || 0)));
}

function lyricStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Returns the user's one shared offset, or null when none was saved yet. */
export function readStoredLyricOffset(): number | null {
  const storage = lyricStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LYRIC_OFFSET_STORAGE_KEY);
    if (raw === null || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? clampLyricOffset(value) : null;
  } catch {
    return null;
  }
}

export function writeStoredLyricOffset(offsetMs: number): number {
  const clamped = clampLyricOffset(offsetMs);
  const storage = lyricStorage();
  try {
    storage?.setItem(LYRIC_OFFSET_STORAGE_KEY, String(clamped));
  } catch {
    // The in-memory value still works for this window.
  }
  return clamped;
}

/**
 * The shared user offset wins across track changes. A track's own saved offset
 * is used only before the user has set a shared offset in this browser.
 */
export function resolveInitialLyricOffset(storedOffsetMs: number | null, trackOffsetMs: number): number {
  return storedOffsetMs !== null ? clampLyricOffset(storedOffsetMs) : clampLyricOffset(trackOffsetMs);
}

export type LyricsKind = 'empty' | 'plain' | 'synced';

export interface LyricsKindInfo {
  kind: LyricsKind;
  label: string;
  detail: string;
}

/** Plain lyrics never get a synced label and never get fake timing. */
export function getLyricsKind(data: { hasLyrics?: boolean; plain?: string | null; synced?: LyricLine[] } | null | undefined): LyricsKindInfo {
  const synced = Array.isArray(data?.synced) ? data!.synced! : [];
  const plain = String(data?.plain || '').trim();
  if (!data?.hasLyrics || (synced.length === 0 && !plain)) {
    return { kind: 'empty', label: 'No lyrics found', detail: 'Galaxy never invents lyric lines.' };
  }
  if (synced.length > 0) {
    return {
      kind: 'synced',
      label: 'Synced lyrics (.lrc)',
      detail: 'Timestamps are hidden by default. Show them to check or edit timing. Click a line to seek.',
    };
  }
  return {
    kind: 'plain',
    label: 'Plain lyrics — timing is not available',
    detail: 'Plain lyrics have no timestamps and never get fake timing.',
  };
}

export interface LyricProgress {
  activeIndex: number;
  nextIndex: number;
  startMs: number;
  endMs: number;
  gapMs: number;
  progress: number;
  percent: number;
  isLongGap: boolean;
}

/**
 * Progress between the active timed line and the next one. In a long gap the
 * bar keeps filling from the active line toward the next line; it never jumps
 * backwards and never invents timing for plain lyrics.
 */
export function getLyricProgress(lines: LyricLine[], currentMs: number, offsetMs: number): LyricProgress {
  if (!Array.isArray(lines) || lines.length === 0) {
    return { activeIndex: -1, nextIndex: -1, startMs: 0, endMs: 0, gapMs: 0, progress: 0, percent: 0, isLongGap: false };
  }
  const target = currentMs - offsetMs;
  const activeIndex = findActiveLyricIndex(lines, currentMs, offsetMs);
  let startMs;
  let endMs;
  let nextIndex;
  if (activeIndex < 0) {
    startMs = 0;
    endMs = lines[0].timeMs;
    nextIndex = 0;
  } else {
    startMs = lines[activeIndex].timeMs;
    nextIndex = activeIndex + 1 < lines.length ? activeIndex + 1 : -1;
    endMs = nextIndex >= 0 ? lines[nextIndex].timeMs : startMs + 5000;
  }
  const gapMs = Math.max(0, endMs - startMs);
  const progress = gapMs > 0 ? Math.max(0, Math.min(1, (target - startMs) / gapMs)) : 0;
  return {
    activeIndex,
    nextIndex,
    startMs,
    endMs,
    gapMs,
    progress,
    percent: Math.round(progress * 100),
    isLongGap: activeIndex >= 0 && nextIndex >= 0 && gapMs >= LONG_INSTRUMENTAL_GAP_MS,
  };
}

/** Fixed immersive palette used with both Cosmic Plum and Tidal Teal. */
export const IMMERSIVE_CONTRAST = {
  background: '#070b12',
  active: '#ffffff',
  neighbor: '#cbd5e1',
  accent: '#5eead4',
};

function channelLuminance(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const clean = String(hex).replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}
