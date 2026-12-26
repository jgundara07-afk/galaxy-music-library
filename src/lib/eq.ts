export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export type EqFilterType = 'lowshelf' | 'peaking' | 'highshelf';

export function clampDb(value: number, min = -12, max = 12): number {
  const number = Number.isFinite(value) ? value : 0;
  return Math.round(Math.min(max, Math.max(min, number)) * 10) / 10;
}

export function dbToLinear(db: number): number {
  const safe = Number.isFinite(db) ? db : 0;
  return 10 ** (safe / 20);
}

export function linearToDb(linear: number): number {
  if (!(linear > 0)) return -Infinity;
  return 20 * Math.log10(linear);
}

/** Matches the WebAudio graph: 32 Hz lowshelf, 16 kHz highshelf, peaking in between. */
export function bandFilterType(index: number): EqFilterType {
  if (index === 0) return 'lowshelf';
  if (index === EQ_BANDS.length - 1) return 'highshelf';
  return 'peaking';
}

export const DEFAULT_Q = 1.1;

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

/** RBJ cookbook biquad coefficients, identical to WebAudio's BiquadFilterNode. */
export function biquadCoefficients(type: EqFilterType, frequency: number, gainDb: number, q = DEFAULT_Q, sampleRate = 48000): BiquadCoefficients {
  const A = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(frequency, sampleRate / 2 - 1)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  if (type === 'peaking') {
    const alpha = sin / (2 * Math.max(0.0001, q));
    return {
      b0: 1 + alpha * A,
      b1: -2 * cos,
      b2: 1 - alpha * A,
      a0: 1 + alpha / A,
      a1: -2 * cos,
      a2: 1 - alpha / A,
    };
  }
  const sqrtA = Math.sqrt(A);
  const alpha = (sin / 2) * Math.SQRT2; // shelf slope S = 1
  if (type === 'lowshelf') {
    return {
      b0: A * (A + 1 - (A - 1) * cos + 2 * sqrtA * alpha),
      b1: 2 * A * (A - 1 - (A + 1) * cos),
      b2: A * (A + 1 - (A - 1) * cos - 2 * sqrtA * alpha),
      a0: A + 1 + (A - 1) * cos + 2 * sqrtA * alpha,
      a1: -2 * (A - 1 + (A + 1) * cos),
      a2: A + 1 + (A - 1) * cos - 2 * sqrtA * alpha,
    };
  }
  return {
    b0: A * (A + 1 + (A - 1) * cos + 2 * sqrtA * alpha),
    b1: -2 * A * (A - 1 + (A + 1) * cos),
    b2: A * (A + 1 + (A - 1) * cos - 2 * sqrtA * alpha),
    a0: A + 1 - (A - 1) * cos + 2 * sqrtA * alpha,
    a1: 2 * (A - 1 - (A + 1) * cos),
    a2: A + 1 - (A - 1) * cos - 2 * sqrtA * alpha,
  };
}

/** Magnitude response of one biquad at a frequency, in dB. */
export function biquadMagnitudeDb(coeffs: BiquadCoefficients, frequency: number, sampleRate = 48000): number {
  const w = (2 * Math.PI * frequency) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);
  const numRe = coeffs.b0 + coeffs.b1 * cos1 + coeffs.b2 * cos2;
  const numIm = -(coeffs.b1 * sin1 + coeffs.b2 * sin2);
  const denRe = coeffs.a0 + coeffs.a1 * cos1 + coeffs.a2 * cos2;
  const denIm = -(coeffs.a1 * sin1 + coeffs.a2 * sin2);
  const magnitude = Math.sqrt(numRe * numRe + numIm * numIm) / Math.sqrt(denRe * denRe + denIm * denIm);
  return 20 * Math.log10(Math.max(1e-9, magnitude));
}

/** Combined EQ + preamp response at one frequency, in dB. */
export function eqResponseAt(bands: number[], preampDb: number, frequency: number, sampleRate = 48000): number {
  let total = Number.isFinite(preampDb) ? preampDb : 0;
  EQ_BANDS.forEach((bandFrequency, index) => {
    const gain = Number.isFinite(bands?.[index]) ? bands[index] : 0;
    if (gain === 0) return;
    const coeffs = biquadCoefficients(bandFilterType(index), bandFrequency, gain, DEFAULT_Q, sampleRate);
    total += biquadMagnitudeDb(coeffs, frequency, sampleRate);
  });
  return total;
}

export interface CurvePoint {
  freq: number;
  db: number;
}

/** Log-spaced response points from 20 Hz to 20 kHz for the SVG curve. */
export function eqResponseCurve(bands: number[], preampDb: number, points = 64, sampleRate = 48000): CurvePoint[] {
  const minFreq = 20;
  const maxFreq = 20000;
  const count = Math.max(2, points);
  const curve: CurvePoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const freq = minFreq * (maxFreq / minFreq) ** t;
    curve.push({ freq, db: eqResponseAt(bands, preampDb, freq, sampleRate) });
  }
  return curve;
}

export const CURVE_DB_RANGE = 18;

/** SVG path for the frequency response curve, in a width × height box. */
export function eqCurvePath(bands: number[], preampDb: number, width = 320, height = 96, points = 64): string {
  const curve = eqResponseCurve(bands, preampDb, points);
  return curve
    .map((point, index) => {
      const x = (index / (curve.length - 1)) * width;
      const clamped = Math.max(-CURVE_DB_RANGE, Math.min(CURVE_DB_RANGE, point.db));
      const y = height / 2 - (clamped / CURVE_DB_RANGE) * (height / 2 - 4);
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');
}

export function formatDb(db: number | null | undefined): string {
  if (db == null || !Number.isFinite(db)) return '0.0 dB';
  const rounded = Math.round(db * 10) / 10;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toFixed(1)} dB`;
}
