import { describe, expect, it } from 'vitest';
import { findActiveLyricIndex, formatLyricOffset, lyricDisplayTime, lyricSeekTarget, splitSnippet } from './lyrics';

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
