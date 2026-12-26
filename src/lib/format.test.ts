import { describe, expect, it } from 'vitest';
import {
  clamp,
  formatBytes,
  formatClock,
  formatFileKind,
  formatListeningTime,
  formatPlayedAt,
  formatReleaseMeta,
  formatTotalDuration,
  pluralize,
} from './format';

describe('formatClock', () => {
  it('formats minutes and zero-padded seconds', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(9_400)).toBe('0:09');
    expect(formatClock(65_000)).toBe('1:05');
  });

  it('adds an hours field for long tracks', () => {
    expect(formatClock(3_661_000)).toBe('1:01:01');
  });

  it('treats negative and non-finite values as zero', () => {
    expect(formatClock(-500)).toBe('0:00');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });
});

describe('duration formatters', () => {
  it('formats totals in seconds, minutes, and hours', () => {
    expect(formatTotalDuration(0)).toBe('0 sec');
    expect(formatTotalDuration(59_400)).toBe('59 sec');
    expect(formatTotalDuration(60_000)).toBe('1 min 0 sec');
    expect(formatTotalDuration(3_600_000)).toBe('1 hr 0 min');
    expect(formatListeningTime(7_200_000 + 60_000)).toBe('2 hr 1 min');
    expect(formatListeningTime(124_000)).toBe('2 min 4 sec');
  });

  it('formats bytes with binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(241_800)).toBe('236.1 KB');
  });
});

describe('pluralize', () => {
  it('handles singular, plural, and custom plural forms', () => {
    expect(pluralize(1, 'track')).toBe('1 track');
    expect(pluralize(0, 'track')).toBe('0 tracks');
    expect(pluralize(2, 'track')).toBe('2 tracks');
    expect(pluralize(1, 'counted play', 'counted plays')).toBe('1 counted play');
    expect(pluralize(3, 'counted play', 'counted plays')).toBe('3 counted plays');
  });
});

describe('release metadata', () => {
  it('uses a slash separator, never a middot', () => {
    const meta = formatReleaseMeta(2024, 3, 43_000);
    expect(meta).toBe('2024 / 3 tracks / 43 sec');
    expect(meta).not.toContain('·');
    expect(meta).not.toContain('•');
  });

  it('omits a missing year', () => {
    expect(formatReleaseMeta(null, 1, 15_000)).toBe('1 track / 15 sec');
  });
});

describe('formatFileKind', () => {
  it('describes format and bitrate', () => {
    expect(formatFileKind({ format: 'mp3', bitrate: 320_000 })).toBe('MP3 320 kbps');
    expect(formatFileKind({ format: 'flac', bitrate: null })).toBe('FLAC');
    expect(formatFileKind({ format: '', bitrate: null })).toBe('MP3');
  });
});

describe('formatPlayedAt', () => {
  const now = new Date(2026, 11, 25, 18, 30, 0);

  it('labels today and yesterday', () => {
    expect(formatPlayedAt(new Date(2026, 11, 25, 9, 5, 0).toISOString(), now)).toMatch(/^Today, /);
    expect(formatPlayedAt(new Date(2026, 11, 24, 23, 59, 0).toISOString(), now)).toMatch(/^Yesterday, /);
  });

  it('formats older dates with month and day', () => {
    const older = formatPlayedAt(new Date(2026, 10, 2, 8, 0, 0).toISOString(), now);
    expect(older).toMatch(/Nov/);
    expect(older).toContain('2');
  });

  it('returns an empty string for invalid dates', () => {
    expect(formatPlayedAt('not-a-date', now)).toBe('');
  });
});

describe('clamp', () => {
  it('bounds values to the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
  });
});
