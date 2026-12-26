import { describe, expect, it } from 'vitest';
import {
  MINI_BOUNDS_KEY,
  MINI_WINDOW_SIZE,
  applyStoredMiniPosition,
  clampMiniPosition,
  readStoredMiniPosition,
  snapMiniPosition,
  writeStoredMiniPosition,
} from './miniPlayer';

const WORK = { x: 0, y: 0, width: 1920, height: 1040 };

describe('mini player position and snap helpers', () => {
  it('snaps to nearby monitor edges and keeps the widget fully on screen', () => {
    expect(snapMiniPosition({ x: 12, y: 500 }, MINI_WINDOW_SIZE, WORK)).toEqual({ x: 0, y: 500 });
    expect(snapMiniPosition({ x: 1502, y: 10 }, MINI_WINDOW_SIZE, WORK)).toEqual({ x: 1512, y: 0 });
    expect(snapMiniPosition({ x: 500, y: 856 }, MINI_WINDOW_SIZE, WORK)).toEqual({ x: 500, y: 862 });
    // Far from every edge stays put.
    expect(snapMiniPosition({ x: 700, y: 400 }, MINI_WINDOW_SIZE, WORK)).toEqual({ x: 700, y: 400 });
    // Outside the work area is clamped inside.
    expect(clampMiniPosition({ x: -200, y: 2000 }, MINI_WINDOW_SIZE, WORK)).toEqual({ x: 0, y: 862 });
  });

  it('remembers the widget position between launches', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };
    expect(readStoredMiniPosition(storage)).toBeNull();
    expect(writeStoredMiniPosition({ x: 1210.4, y: 44.6 }, storage)).toEqual({ x: 1210, y: 45 });
    expect(map.has(MINI_BOUNDS_KEY)).toBe(true);
    expect(readStoredMiniPosition(storage)).toEqual({ x: 1210, y: 45 });
    // A relaunch restores the saved spot (and clamps it if the monitor got smaller).
    expect(applyStoredMiniPosition({ x: 50, y: 50 }, MINI_WINDOW_SIZE, { x: 0, y: 0, width: 1000, height: 700 }, storage)).toEqual({ x: 592, y: 45 });
    // Bad stored data is ignored safely.
    map.set(MINI_BOUNDS_KEY, '{bad json');
    expect(readStoredMiniPosition(storage)).toBeNull();
    map.set(MINI_BOUNDS_KEY, JSON.stringify({ x: 'no', y: 2 }));
    expect(readStoredMiniPosition(storage)).toBeNull();
  });
});
