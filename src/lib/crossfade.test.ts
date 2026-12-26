import { describe, expect, it } from 'vitest';
import { clampCrossfadeSec, crossfadeProgress, equalPowerGains, pickReplayGainDb, preloadLeadMs, replayGainLinear, shouldStartCrossfade } from './crossfade';

describe('equal-power crossfade', () => {
  it('starts fully on the outgoing track and ends fully on the incoming track', () => {
    expect(equalPowerGains(0)).toEqual({ out: 1, in: 0 });
    expect(equalPowerGains(1).out).toBeCloseTo(0, 10);
    expect(equalPowerGains(1).in).toBeCloseTo(1, 10);
  });

  it('keeps out² + in² equal to 1 at every step (equal power)', () => {
    for (let i = 0; i <= 100; i += 1) {
      const gains = equalPowerGains(i / 100);
      expect(gains.out * gains.out + gains.in * gains.in).toBeCloseTo(1, 10);
    }
  });

  it('uses cos and sin curves so the midpoint is -3 dB on both tracks', () => {
    const mid = equalPowerGains(0.5);
    const halfPower = Math.SQRT1_2;
    expect(mid.out).toBeCloseTo(halfPower, 10);
    expect(mid.in).toBeCloseTo(halfPower, 10);
    expect(mid.out).toBeGreaterThan(equalPowerGains(0.75).out);
    expect(mid.in).toBeLessThan(equalPowerGains(0.75).in);
  });

  it('clamps progress outside 0..1 and handles bad input', () => {
    expect(equalPowerGains(-2)).toEqual({ out: 1, in: 0 });
    expect(equalPowerGains(4).in).toBeCloseTo(1, 10);
    expect(equalPowerGains(Number.NaN)).toEqual({ out: 1, in: 0 });
  });

  it('computes progress from elapsed ms and duration seconds', () => {
    expect(crossfadeProgress(0, 4)).toBe(0);
    expect(crossfadeProgress(2000, 4)).toBe(0.5);
    expect(crossfadeProgress(9000, 4)).toBe(1);
    expect(crossfadeProgress(1000, 0)).toBe(1);
  });

  it('uses a 5 second lead for preload or the fade time plus 1.5 seconds', () => {
    expect(preloadLeadMs(0)).toBe(5000);
    expect(preloadLeadMs(2)).toBe(5000);
    expect(preloadLeadMs(4)).toBe(5500);
    expect(preloadLeadMs(12)).toBe(13500);
  });

  it('only starts a crossfade when crossfade is above 0 and the boundary is near', () => {
    expect(shouldStartCrossfade(3000, 0)).toBe(false);
    expect(shouldStartCrossfade(3000, 4)).toBe(true);
    expect(shouldStartCrossfade(4500, 4)).toBe(false);
    expect(shouldStartCrossfade(Number.NaN, 4)).toBe(false);
  });

  it('clamps crossfade seconds to 0..12 in 0.1 steps', () => {
    expect(clampCrossfadeSec(-3)).toBe(0);
    expect(clampCrossfadeSec(30)).toBe(12);
    expect(clampCrossfadeSec(2.26)).toBe(2.3);
    expect(clampCrossfadeSec(Number.NaN)).toBe(0);
  });
});

describe('ReplayGain gain helper', () => {
  it('returns 1 for off or missing values', () => {
    expect(replayGainLinear(null)).toBe(1);
    expect(replayGainLinear(undefined)).toBe(1);
    expect(replayGainLinear(0)).toBe(1);
    expect(replayGainLinear(Number.NaN)).toBe(1);
  });

  it('applies a safe clamp at ±12 dB', () => {
    expect(replayGainLinear(6)).toBeCloseTo(1.9953, 3);
    expect(replayGainLinear(-6)).toBeCloseTo(0.5012, 3);
    expect(replayGainLinear(40)).toBeCloseTo(10 ** (12 / 20), 6);
    expect(replayGainLinear(-40)).toBeCloseTo(10 ** (-12 / 20), 6);
  });

  it('picks track or album gain by mode and falls back when album gain is missing', () => {
    const track = { replayGainTrackDb: -4, replayGainAlbumDb: -2.5 };
    expect(pickReplayGainDb('off', track)).toBeNull();
    expect(pickReplayGainDb('track', track)).toBe(-4);
    expect(pickReplayGainDb('album', track)).toBe(-2.5);
    expect(pickReplayGainDb('album', { replayGainTrackDb: -4, replayGainAlbumDb: null })).toBe(-4);
    expect(pickReplayGainDb('track', { replayGainTrackDb: null, replayGainAlbumDb: -2 })).toBeNull();
    expect(pickReplayGainDb('track', undefined)).toBeNull();
  });
});
