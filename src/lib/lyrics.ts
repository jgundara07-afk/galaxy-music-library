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
