/**
 * Local audio analysis for lossless quality truth (Slice 3, spec 6.3).
 *
 * ffprobe reads codec, container, bit depth, sample rate, bitrate, encoder and
 * duration facts. ffmpeg decodes a PCM sample for a Welch spectrum, effective
 * cutoff, shelf steepness, HF holes, high band floor and noise floor, and
 * renders a spectrogram thumbnail. Chromaprint fpcalc stays optional and is
 * detected elsewhere; nothing here needs a model or the network.
 *
 * If ffprobe or ffmpeg is missing, this module returns a clear missing code and
 * never guesses a codec or a label.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveTool, runProcess } from './tools.mjs';

export const ANALYSIS_SAMPLE_RATE = 48000;
export const FRAME_SIZE = 4096;
export const MAX_FRAMES = 320;
export const MAX_ANALYSIS_SECONDS = 180;

export function toolAvailability() {
  const ffprobe = resolveTool('ffprobe');
  const ffmpeg = resolveTool('ffmpeg');
  return {
    ffprobe: { path: ffprobe, found: fs.existsSync(ffprobe) },
    ffmpeg: { path: ffmpeg, found: fs.existsSync(ffmpeg) },
  };
}

/** ffprobe facts. Returns { ok: false, missing } when ffprobe is not installed. */
export async function probeAudioFacts(filePath) {
  const ffprobe = resolveTool('ffprobe');
  if (!fs.existsSync(ffprobe)) {
    return { ok: false, missing: 'ffprobe', reason: 'ffprobe is not available on this PC, so codec and container facts cannot be read.' };
  }
  let result;
  try {
    result = await runProcess(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath], { timeoutMs: 60000 });
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, missing: 'ffprobe', reason: 'ffprobe is not available on this PC, so codec and container facts cannot be read.' };
    return { ok: false, error: `ffprobe failed: ${error.message}` };
  }
  if (result.code !== 0) {
    return { ok: false, error: `ffprobe could not read this file: ${String(result.stderr || '').trim().slice(0, 240) || 'unknown error'}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, error: 'ffprobe returned output that could not be parsed.' };
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!audio) return { ok: false, error: 'ffprobe found no audio stream in this file.' };
  const format = parsed.format || {};
  const formatName = String(format.format_name || '').split(',')[0] || '';
  const codec = String(audio.codec_name || '').toLowerCase() || null;
  const bitDepthRaw = Number(audio.bits_per_raw_sample) || Number(audio.bits_per_sample) || null;
  const bitDepth = bitDepthRaw && bitDepthRaw > 0 ? bitDepthRaw : null;
  const sampleRate = Number(audio.sample_rate) || null;
  const bitrate = Number(format.bit_rate) || Number(audio.bit_rate) || null;
  const durationSec = Number(format.duration) || Number(audio.duration) || 0;
  const tags = { ...(format.tags || {}), ...(audio.tags || {}) };
  const encoder = tags.encoder || tags.ENCODER || tags['encoded_by'] || null;
  return {
    ok: true,
    facts: {
      codec,
      container: normalizeContainer(formatName, codec),
      formatName: formatName || null,
      bitDepth,
      sampleRate,
      bitrate,
      encoder: encoder ? String(encoder).slice(0, 120) : null,
      durationMs: Math.max(0, Math.round(durationSec * 1000)),
      channels: Number(audio.channels) || null,
    },
  };
}

function normalizeContainer(formatName, codec) {
  const name = String(formatName || '').toLowerCase();
  if (!name) return codec === 'flac' ? 'flac' : null;
  if (name === 'mov,mp4,m4a,3gp,3g2,mj2' || name === 'mov' || name === 'mp4' || name === 'm4a') {
    return ['alac', 'aac'].includes(String(codec)) ? (codec === 'alac' ? 'm4a' : 'm4a') : 'mp4';
  }
  if (name.includes('matroska')) return 'mka';
  if (name.includes('mp3')) return 'mp3';
  if (name.includes('ogg')) return String(codec) === 'opus' ? 'opus' : 'ogg';
  if (name.includes('wav')) return 'wav';
  if (name.includes('aiff')) return 'aiff';
  if (name.includes('flac')) return 'flac';
  return name.split(',')[0];
}

/** Decode mono 16-bit PCM at 48 kHz with ffmpeg. Returns { ok, samples, error, missing }. */
export function decodePcm(filePath, { sampleRate = ANALYSIS_SAMPLE_RATE, maxSeconds = MAX_ANALYSIS_SECONDS } = {}) {
  const ffmpeg = resolveTool('ffmpeg');
  if (!fs.existsSync(ffmpeg)) {
    return Promise.resolve({ ok: false, missing: 'ffmpeg', reason: 'ffmpeg is not available on this PC, so the audio spectrum cannot be measured.' });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(
        ffmpeg,
        ['-hide_banner', '-loglevel', 'error', '-i', filePath, '-map', '0:a:0', '-ac', '1', '-ar', String(sampleRate), '-t', String(maxSeconds), '-f', 's16le', 'pipe:1'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (error) {
      resolve({ ok: false, error: `ffmpeg failed to start: ${error.message}` });
      return;
    }
    const chunks = [];
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve({ ok: false, error: 'ffmpeg decode timed out after 90 seconds.' });
    }, 90000);
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error?.code === 'ENOENT') resolve({ ok: false, missing: 'ffmpeg', reason: 'ffmpeg is not available on this PC, so the audio spectrum cannot be measured.' });
      else resolve({ ok: false, error: `ffmpeg failed: ${error.message}` });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ ok: false, error: `ffmpeg could not decode this file: ${stderr.trim().slice(0, 240) || `exit code ${code}`}` });
        return;
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.length < 4) {
        resolve({ ok: false, error: 'ffmpeg decoded no audio samples.' });
        return;
      }
      const count = Math.floor(buffer.length / 2);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i += 1) samples[i] = buffer.readInt16LE(i * 2) / 32768;
      resolve({ ok: true, samples, sampleRate });
    });
  });
}

/** In-place radix-2 FFT. */
export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + len / 2] * curRe - im[i + j + len / 2] * curIm;
        const vIm = re[i + j + len / 2] * curIm + im[i + j + len / 2] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe;
        im[i + j + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[index];
}

function movingAverage(values, radius) {
  const out = new Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j += 1) {
      sum += values[j];
      count += 1;
    }
    out[i] = sum / count;
  }
  return out;
}

/** Welch averaged power spectral density in dB, with Hann window. Returns per-bin PSD. */
export function welchPsd(samples, sampleRate = ANALYSIS_SAMPLE_RATE, { frameSize = FRAME_SIZE, hop = FRAME_SIZE / 2, maxFrames = MAX_FRAMES } = {}) {
  if (!samples || samples.length < frameSize) return null;
  const totalFrames = Math.floor((samples.length - frameSize) / hop) + 1;
  const step = totalFrames > maxFrames ? Math.ceil(totalFrames / maxFrames) : 1;
  const window = new Float32Array(frameSize);
  let windowEnergy = 0;
  for (let i = 0; i < frameSize; i += 1) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
    windowEnergy += window[i] * window[i];
  }
  const bins = frameSize / 2 + 1;
  const power = new Float64Array(bins);
  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);
  let used = 0;
  for (let start = 0, f = 0; f < totalFrames && used < maxFrames; f += 1, start += hop) {
    if (f % step !== 0) continue;
    for (let i = 0; i < frameSize; i += 1) {
      re[i] = samples[start + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < bins; b += 1) {
      const mag2 = re[b] * re[b] + im[b] * im[b];
      power[b] += mag2 / (windowEnergy * frameSize);
    }
    used += 1;
  }
  if (used === 0) return null;
  const psdDb = new Array(bins);
  for (let b = 0; b < bins; b += 1) {
    const p = power[b] / used;
    psdDb[b] = 10 * Math.log10(p + 1e-20);
  }
  return { psdDb, binHz: sampleRate / frameSize, sampleRate, bins };
}

/**
 * Turn Welch PSD into spectral evidence: effective cutoff, shelf steepness in
 * dB per kHz, HF holes, high band floor and noise floor. Relative levels are
 * measured against the median of the 300 Hz to 3 kHz passband.
 */
export function measureSpectrum(psd, sampleRate = ANALYSIS_SAMPLE_RATE, options = {}) {
  if (!psd) return null;
  const { psdDb, binHz } = psd;
  const freq = (bin) => bin * binHz;
  const binAt = (hz) => Math.max(0, Math.min(psdDb.length - 1, Math.round(hz / binHz)));
  const smoothDb = movingAverage(psdDb, 2);
  const refStart = binAt(300);
  const refEnd = binAt(3000);
  const ref = median(smoothDb.slice(refStart, refEnd + 1));
  const rel = smoothDb.map((v) => v - ref);
  const nyquist = sampleRate / 2;
  const sourceNyquist = (Number(options.sourceSampleRate) || sampleRate) / 2;
  const maxSearchHz = Math.min(nyquist, sourceNyquist - 150);
  const maxSearchBin = Math.max(1, Math.min(rel.length - 1, binAt(maxSearchHz)));
  const CUTOFF_THRESHOLD_DB = -45;
  let cutoffBin = 0;
  for (let b = maxSearchBin; b >= 0; b -= 1) {
    if (rel[b] >= CUTOFF_THRESHOLD_DB) {
      cutoffBin = b;
      break;
    }
  }
  const cutoffHz = Math.round(freq(cutoffBin));
  const fullBand = cutoffHz >= sourceNyquist - 400;
  // Shelf steepness: level difference across the cutoff zone divided by its width in kHz.
  let shelfDbPerKhz = null;
  if (fullBand) {
    shelfDbPerKhz = 0;
  } else {
    const lowA = Math.max(200, cutoffHz - 500);
    const lowB = Math.max(lowA + 80, cutoffHz - 120);
    const highA = Math.min(nyquist, cutoffHz + 120);
    const highB = Math.min(nyquist, cutoffHz + 500);
    const lowMean = mean(rel.slice(binAt(lowA), binAt(lowB) + 1));
    const highMean = mean(rel.slice(binAt(highA), binAt(highB) + 1));
    const gapKhz = Math.max(0.1, ((highA + highB) / 2 - (lowA + lowB) / 2) / 1000);
    shelfDbPerKhz = Math.max(0, Math.round(((lowMean - highMean) / gapKhz) * 10) / 10);
  }
  // High band floor: average level above the cutoff, or the top band when full band.
  const floorStart = fullBand ? Math.max(binAt(18000), binAt(sourceNyquist - 2500)) : binAt(Math.min(sourceNyquist, cutoffHz + 250));
  const floorEnd = Math.max(floorStart, binAt(sourceNyquist - 100));
  const hfFloorDb = floorEnd >= floorStart ? Math.round(mean(rel.slice(floorStart, floorEnd + 1)) * 10) / 10 : null;
  // HF holes: narrow deep notches inside 3 kHz to cutoff, compared with a local median.
  const localRadius = 12;
  let holeCount = 0;
  let holeBins = 0;
  const holeStart = binAt(3000);
  const holeEnd = Math.max(holeStart, binAt(Math.max(3000, cutoffHz - 300)));
  for (let b = holeStart; b <= holeEnd; b += 1) {
    const local = median(rel.slice(Math.max(holeStart, b - localRadius), Math.min(holeEnd, b + localRadius) + 1));
    if (rel[b] < local - 22) holeCount += 1;
    holeBins += 1;
  }
  const noiseFloorDb = Math.round((percentile(rel, 0.1) ?? 0) * 10) / 10;
  const passbandDb = Math.round(mean(rel.slice(binAt(200), binAt(3000) + 1)) * 10) / 10;
  return {
    cutoffHz,
    nyquistHz: Math.round(sourceNyquist),
    sourceNyquistHz: Math.round(sourceNyquist),
    fullBand,
    shelfDbPerKhz,
    hfFloorDb,
    noiseFloorDb,
    passbandDb,
    hfHoleCount: holeCount,
    hfHoleRatio: holeBins > 0 ? Math.round((holeCount / holeBins) * 1000) / 1000 : 0,
    cutoffThresholdDb: CUTOFF_THRESHOLD_DB,
    method: `Welch PSD, Hann window ${FRAME_SIZE}, up to ${MAX_FRAMES} frames, mono ${sampleRate} Hz PCM`,
  };
}

function mean(values) {
  if (!values || values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function signalLevels(samples) {
  if (!samples || samples.length === 0) return { rmsDb: null, peakDb: null };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sumSq += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return {
    rmsDb: Math.round((20 * Math.log10(Math.max(rms, 1e-9))) * 10) / 10,
    peakDb: Math.round((20 * Math.log10(Math.max(peak, 1e-9))) * 10) / 10,
  };
}

/** Render a spectrogram thumbnail PNG with ffmpeg. Returns { ok, file } or { ok:false, error }. */
export async function renderSpectrogram(filePath, outputPng) {
  const ffmpeg = resolveTool('ffmpeg');
  if (!fs.existsSync(ffmpeg)) return { ok: false, missing: 'ffmpeg', error: 'ffmpeg is not available on this PC, so no spectrogram thumbnail was made.' };
  fs.mkdirSync(path.dirname(outputPng), { recursive: true });
  try {
    const result = await runProcess(
      ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', filePath, '-lavfi', 'showspectrumpic=s=640x220:legend=0:color=intensity:scale=log', '-frames:v', '1', outputPng],
      { timeoutMs: 60000 },
    );
    if (result.code !== 0 || !fs.existsSync(outputPng) || fs.statSync(outputPng).size === 0) {
      return { ok: false, error: `ffmpeg could not render the spectrogram thumbnail: ${String(result.stderr || '').trim().slice(0, 200) || `exit code ${result.code}`}` };
    }
    return { ok: true, file: outputPng };
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, missing: 'ffmpeg', error: 'ffmpeg is not available on this PC, so no spectrogram thumbnail was made.' };
    return { ok: false, error: `ffmpeg could not render the spectrogram thumbnail: ${error.message}` };
  }
}

/**
 * Full file analysis: probe facts, decode PCM, measure spectrum and render a
 * spectrogram thumbnail. Never throws for missing tools or bad audio; returns
 * { ok:false, missing|error } so the caller can keep the label Unknown and say why.
 */
export async function analyzeFile(filePath, options = {}) {
  const probe = await probeAudioFacts(filePath);
  if (!probe.ok) return { ok: false, missing: probe.missing || null, error: probe.error || probe.reason, stage: 'ffprobe' };
  const decoded = await decodePcm(filePath, options);
  if (!decoded.ok) return { ok: false, missing: decoded.missing || null, error: decoded.error || decoded.reason, stage: 'ffmpeg', facts: probe.facts };
  const levels = signalLevels(decoded.samples);
  const psd = welchPsd(decoded.samples, decoded.sampleRate);
  if (!psd) return { ok: false, error: 'The decoded audio was too short to measure a spectrum.', stage: 'spectrum', facts: probe.facts, levels };
  const spectrum = { ...measureSpectrum(psd, decoded.sampleRate, { sourceSampleRate: probe.facts.sampleRate }), ...levels };
  let spectrogramFile = null;
  if (options.spectrogramDir) {
    const name = `spectrogram-${options.spectrogramName || 'track'}.png`;
    const rendered = await renderSpectrogram(filePath, path.join(options.spectrogramDir, name));
    if (rendered.ok) spectrogramFile = name;
  }
  return { ok: true, facts: probe.facts, spectrum, spectrogramFile };
}
