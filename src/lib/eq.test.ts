import { describe, expect, it } from 'vitest';
import { biquadCoefficients, biquadMagnitudeDb, clampDb, dbToLinear, eqCurvePath, eqResponseAt, eqResponseCurve, formatDb, linearToDb } from './eq';

describe('EQ math', () => {
  it('converts between dB and linear gain', () => {
    expect(dbToLinear(0)).toBe(1);
    expect(dbToLinear(6)).toBeCloseTo(1.9953, 3);
    expect(dbToLinear(-6)).toBeCloseTo(0.5012, 3);
    expect(linearToDb(dbToLinear(-4.5))).toBeCloseTo(-4.5, 6);
  });

  it('clamps gains and preamp to ±12 dB in 0.1 steps', () => {
    expect(clampDb(20)).toBe(12);
    expect(clampDb(-20)).toBe(-12);
    expect(clampDb(3.26)).toBe(3.3);
    expect(clampDb(Number.NaN)).toBe(0);
  });

  it('peaking filter has the requested gain at its centre frequency and 0 dB far away', () => {
    const coeffs = biquadCoefficients('peaking', 1000, 6, 1.1, 48000);
    expect(biquadMagnitudeDb(coeffs, 1000, 48000)).toBeCloseTo(6, 1);
    expect(biquadMagnitudeDb(coeffs, 30, 48000)).toBeLessThan(0.2);
    expect(biquadMagnitudeDb(coeffs, 18000, 48000)).toBeLessThan(0.2);
    expect(biquadMagnitudeDb(biquadCoefficients('peaking', 1000, 0, 1.1, 48000), 1000, 48000)).toBeCloseTo(0, 6);
  });

  it('low shelf boosts lows and high shelf boosts highs', () => {
    const low = biquadCoefficients('lowshelf', 32, 6, 1.1, 48000);
    expect(biquadMagnitudeDb(low, 20, 48000)).toBeGreaterThan(4.5);
    expect(biquadMagnitudeDb(low, 20, 48000)).toBeLessThanOrEqual(6.001);
    expect(biquadMagnitudeDb(low, 4000, 48000)).toBeLessThan(0.2);
    const high = biquadCoefficients('highshelf', 16000, 6, 1.1, 48000);
    expect(biquadMagnitudeDb(high, 19000, 48000)).toBeGreaterThan(4);
    expect(biquadMagnitudeDb(high, 200, 48000)).toBeLessThan(0.2);
  });

  it('flat curve equals the preamp only', () => {
    const flat = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(eqResponseAt(flat, 0, 1000)).toBeCloseTo(0, 5);
    expect(eqResponseAt(flat, -3, 1000)).toBeCloseTo(-3, 5);
    expect(eqResponseCurve(flat, -2, 16).every((point) => Math.abs(point.db + 2) < 1e-6)).toBe(true);
  });

  it('bass preset raises low end more than high end', () => {
    const bass = [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0];
    expect(eqResponseAt(bass, -2, 32)).toBeGreaterThan(eqResponseAt(bass, -2, 8000));
    expect(eqResponseAt(bass, -2, 32)).toBeGreaterThan(1);
    const treble = [0, 0, 0, 0, 0, 0, 1, 2.5, 4, 4.5];
    expect(eqResponseAt(treble, -1, 16000)).toBeGreaterThan(eqResponseAt(treble, -1, 32));
  });

  it('SVG path has one point per sample and stays inside the box', () => {
    const bands = [5, 4, 3, 1, 0, 0, 0, 1, 3, 5];
    const path = eqCurvePath(bands, -2, 320, 96, 40);
    const segments = path.split(/[ML]/).filter(Boolean);
    expect(segments.length).toBe(40);
    for (const segment of segments) {
      const [x, y] = segment.trim().split(' ').map(Number);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(320);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(96);
    }
    // Extreme boosts stay inside the visible ±18 dB window.
    const extreme = eqCurvePath([12, 12, 12, 12, 12, 12, 12, 12, 12, 12], 12, 320, 96, 8);
    for (const segment of extreme.split(/[ML]/).filter(Boolean)) {
      const y = Number(segment.trim().split(' ')[1]);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(96);
    }
  });

  it('formats dB values with a proper minus sign', () => {
    expect(formatDb(2.5)).toBe('+2.5 dB');
    expect(formatDb(-1.5)).toBe('−1.5 dB');
    expect(formatDb(0)).toBe('0.0 dB');
    expect(formatDb(null)).toBe('0.0 dB');
  });
});
