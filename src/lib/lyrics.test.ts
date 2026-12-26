import { describe, expect, it } from 'vitest';
import {
  clampLyricOffset,
  contrastRatio,
  findActiveLyricIndex,
  formatLyricOffset,
  getLyricProgress,
  getLyricsKind,
  IMMERSIVE_CONTRAST,
  lyricDisplayTime,
  lyricSeekTarget,
  readStoredLyricOffset,
  resolveInitialLyricOffset,
  splitSnippet,
  writeStoredLyricOffset,
} from './lyrics';

const lines = [
  { timeMs: 1000, text: 'one' },
  { timeMs: 3000, text: 'two' },
  { timeMs: 6500, text: 'three' },
];

describe('lyrics timing helpers', () => {
  it('finds the active line for the current playback time', () => {
    expect(findActiveLyricIndex(lines, 0, 0)).toBe(-1);
    expect(findActiveLyricIndex(lines, 999, 0)).toBe(-1);
    expect(findActiveLyricIndex(lines, 1000, 0)).toBe(0);
    expect(findActiveLyricIndex(lines, 2999, 0)).toBe(0);
    expect(findActiveLyricIndex(lines, 3000, 0)).toBe(1);
    expect(findActiveLyricIndex(lines, 60000, 0)).toBe(2);
  });

  it('applies a positive offset by showing lines later', () => {
    // +500 ms: line one (1000 ms) is active from 1500 ms.
    expect(findActiveLyricIndex(lines, 1200, 500)).toBe(-1);
    expect(findActiveLyricIndex(lines, 1500, 500)).toBe(0);
    expect(findActiveLyricIndex(lines, 3500, 500)).toBe(1);
  });

  it('applies a negative offset by showing lines earlier', () => {
    // -500 ms: line two (3000 ms) is active from 2500 ms.
    expect(findActiveLyricIndex(lines, 2500, -500)).toBe(1);
    expect(findActiveLyricIndex(lines, 2400, -500)).toBe(0);
  });

  it('returns -1 for empty or missing lines', () => {
    expect(findActiveLyricIndex([], 5000, 0)).toBe(-1);
  });

  it('computes the seek target and display time with the offset', () => {
    expect(lyricSeekTarget({ timeMs: 3000, text: 'two' }, 0)).toBe(3000);
    expect(lyricSeekTarget({ timeMs: 3000, text: 'two' }, 500)).toBe(3500);
    expect(lyricSeekTarget({ timeMs: 3000, text: 'two' }, -400)).toBe(2600);
    expect(lyricSeekTarget({ timeMs: 200, text: 'start' }, -500)).toBe(0);
    expect(lyricDisplayTime({ timeMs: 1000, text: 'one' }, 250)).toBe(1250);
    expect(lyricDisplayTime({ timeMs: 1000, text: 'one' }, -2000)).toBe(0);
  });

  it('formats offsets with a sign', () => {
    expect(formatLyricOffset(0)).toBe('0 ms');
    expect(formatLyricOffset(500)).toBe('+500 ms');
    expect(formatLyricOffset(-300)).toBe('−300 ms');
  });
});

describe('search snippet highlighting', () => {
  it('splits bracketed matches into highlighted parts', () => {
    expect(splitSnippet('Across the [silver] lantern water')).toEqual([
      { text: 'Across the ', highlight: false },
      { text: 'silver', highlight: true },
      { text: ' lantern water', highlight: false },
    ]);
    expect(splitSnippet('no marks here')).toEqual([{ text: 'no marks here', highlight: false }]);
    expect(splitSnippet('[one] and [two]')).toEqual([
      { text: 'one', highlight: true },
      { text: ' and ', highlight: false },
      { text: 'two', highlight: true },
    ]);
  });
});

describe('Slice 6 lyrics UI helpers', () => {
  it('keeps the user offset across track changes and clamps it to one minute', async () => {
    expect(clampLyricOffset(70000)).toBe(60000);
    expect(clampLyricOffset(-70000)).toBe(-60000);
    expect(resolveInitialLyricOffset(500, 0)).toBe(500);
    expect(resolveInitialLyricOffset(null, 300)).toBe(300);
    expect(resolveInitialLyricOffset(0, 500)).toBe(0);
    const { vi } = await import('vitest');
    const map = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => map.set(key, value),
      },
    });
    expect(readStoredLyricOffset()).toBeNull();
    expect(writeStoredLyricOffset(500)).toBe(500);
    expect(readStoredLyricOffset()).toBe(500);
    expect(resolveInitialLyricOffset(readStoredLyricOffset(), 0)).toBe(500);
    vi.unstubAllGlobals();
  });

  it('seeks to the clicked timed line with the user offset applied', () => {
    expect(lyricSeekTarget(lines[2], 0)).toBe(6500);
    expect(lyricSeekTarget(lines[2], 500)).toBe(7000);
    // Never seeks before zero.
    expect(lyricSeekTarget(lines[0], -1500)).toBe(0);
  });

  it('labels plain, synced and empty lyrics honestly and never invents lines', () => {
    const synced = getLyricsKind({ hasLyrics: true, plain: 'one\ntwo', synced: lines });
    expect(synced.kind).toBe('synced');
    expect(synced.label).toBe('Synced lyrics (.lrc)');
    expect(synced.detail).toMatch(/Timestamps are hidden by default/);

    const plain = getLyricsKind({ hasLyrics: true, plain: 'Just words\nNo timestamps', synced: [] });
    expect(plain.kind).toBe('plain');
    expect(plain.label).toBe('Plain lyrics — timing is not available');
    expect(plain.detail).toMatch(/never get fake timing/);

    const empty = getLyricsKind({ hasLyrics: false, plain: null, synced: [] });
    expect(empty.kind).toBe('empty');
    expect(empty.label).toBe('No lyrics found');
    expect(empty.detail).toMatch(/never invents/);
  });

  it('fills a progress bar across a long instrumental gap and detects long gaps', () => {
    const gapLines = [
      { timeMs: 0, text: 'first generated line' },
      { timeMs: 10000, text: 'second generated line' },
      { timeMs: 12000, text: 'third generated line' },
    ];
    const start = getLyricProgress(gapLines, 0, 0);
    expect(start.activeIndex).toBe(0);
    expect(start.nextIndex).toBe(1);
    expect(start.gapMs).toBe(10000);
    expect(start.isLongGap).toBe(true);
    expect(start.percent).toBe(0);
    const middle = getLyricProgress(gapLines, 5000, 0);
    expect(middle.activeIndex).toBe(0);
    expect(middle.progress).toBe(0.5);
    expect(middle.percent).toBe(50);
    expect(middle.isLongGap).toBe(true);
    const nearEnd = getLyricProgress(gapLines, 9000, 500);
    expect(nearEnd.activeIndex).toBe(0);
    expect(nearEnd.percent).toBe(85);
    const laterShort = getLyricProgress(gapLines, 11000, 0);
    expect(laterShort.activeIndex).toBe(1);
    expect(laterShort.gapMs).toBe(2000);
    expect(laterShort.isLongGap).toBe(false);
    expect(laterShort.percent).toBe(50);
    expect(getLyricProgress([], 1000, 0).percent).toBe(0);
  });

  it('meets AA contrast in the immersive view and both design palettes', () => {
    expect(contrastRatio(IMMERSIVE_CONTRAST.active, IMMERSIVE_CONTRAST.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(IMMERSIVE_CONTRAST.neighbor, IMMERSIVE_CONTRAST.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(IMMERSIVE_CONTRAST.accent, IMMERSIVE_CONTRAST.background)).toBeGreaterThanOrEqual(4.5);
    // Cosmic Plum and Tidal Teal main text on their grounds.
    expect(contrastRatio('#f4f0ff', '#120e1e')).toBeGreaterThanOrEqual(7);
    expect(contrastRatio('#f1fbfb', '#08131a')).toBeGreaterThanOrEqual(7);
    // Soft text used in both palettes.
    expect(contrastRatio('#a99bc7', '#120e1e')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#9bb9bd', '#08131a')).toBeGreaterThanOrEqual(4.5);
  });
});
