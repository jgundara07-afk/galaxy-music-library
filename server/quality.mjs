/**
 * Lossless quality truth labels and detector rules (Slice 3, spec 6.2 to 6.4).
 *
 * Galaxy never lies about quality, including by omission. Labels are evidence
 * wording, never a verdict. Inconclusive is a first-class result for dark,
 * lo-fi, vintage, vinyl, quiet classical and intentionally filtered audio.
 * No rule here deletes, replaces or converts a file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeFile, toolAvailability } from './audioAnalysis.mjs';
import { recordProvenance } from './provenance.mjs';

const nowIso = () => new Date().toISOString();

export const QUALITY_LABELS = ['verified_lossless', 'lossless_container_unverified', 'suspect_transcode', 'lossy_high', 'lossy_source_ceiling', 'unknown'];

export const LABEL_TEXT = {
  verified_lossless: 'Verified Lossless',
  lossless_container_unverified: 'Lossless Container Unverified',
  suspect_transcode: 'Suspect Transcode',
  lossy_high: 'Lossy High',
  lossy_source_ceiling: 'Lossy Source Ceiling',
  unknown: 'Unknown',
};

export const SOURCE_CEILING_TEXT = {
  lossless_source: 'Lossless source',
  lossy_source: 'Lossy source (permanent)',
  unknown: 'Unknown',
};

/** Detector thresholds. Documented in docs/EVAL-QUALITY.md and the README proof notes. */
export const THRESHOLDS = {
  spectrum: {
    analysisSampleRateHz: 48000,
    frameSize: 4096,
    maxFrames: 320,
    passbandReferenceHz: [300, 3000],
    cutoffThresholdDb: -45,
    fullBandMarginHz: 350,
    shelfFullBandMaxDbPerKhz: 25,
    shelfSuspectMinDbPerKhz: 30,
    cutoffFullBandMinRatio: 0.96,
    hfFloorSuspectMaxDb: -45,
    quietSignalInconclusiveBelowRmsDb: -38,
  },
  lossyHighBitrateKbps: {
    mp3: 256,
    aac: 224,
    opus: 144,
    vorbis: 192,
    wma: 192,
    default: 192,
  },
  labels: QUALITY_LABELS,
  sourceCeilings: ['lossless_source', 'lossy_source', 'unknown'],
};

const LOSSLESS_CODECS = new Set(['flac', 'alac', 'ape', 'wavpack', 'wv', 'tta', 'tak', 'dsd_lsbf', 'dsd_msbf', 'dsd_lsbf_planar', 'dsd_msbf_planar']);
const LOSSLESS_CONTAINERS = new Set(['flac', 'wav', 'aiff', 'aif', 'm4a', 'ape', 'wv', 'dsf', 'dff', 'caf']);
const LOSSY_CODECS = new Set(['mp3', 'mp2', 'aac', 'opus', 'vorbis', 'wmav1', 'wmav2', 'wmapro', 'ac3', 'eac3', 'mp3float', 'aac_latm']);
const CREDIBLE_LOSSLESS_ORIGINS = new Set(['cd_rip', 'purchased', 'bandcamp', 'artist_official', 'official', 'qobuz', 'store']);
const LOSSY_ORIGINS = new Set(['youtube', 'soundcloud', 'lossy_download', 'stream_rip']);

export function isLosslessCodec(codec) {
  const c = String(codec || '').toLowerCase();
  if (!c) return false;
  if (LOSSLESS_CODECS.has(c)) return true;
  if (c.startsWith('pcm_')) return true;
  return false;
}

export function isLosslessContainerAsset(facts) {
  const codec = String(facts?.codec || '').toLowerCase();
  const container = String(facts?.container || '').toLowerCase();
  if (codec && LOSSY_CODECS.has(codec)) return false;
  if (isLosslessCodec(codec)) return true;
  return !codec && LOSSLESS_CONTAINERS.has(container);
}

/** Identify the acquisition origin from track source fields and optional hints. */
export function deriveAcquisitionOrigin(track = {}, options = {}) {
  if (options.acquisitionOrigin) return String(options.acquisitionOrigin).toLowerCase();
  const explicit = String(options.acquisitionSource || track.acquisitionSource || track.acquisition_source || '').toLowerCase().trim();
  if (explicit) {
    if (/youtube|youtu\.be|yt-dlp|ytdlp/.test(explicit)) return 'youtube';
    if (/bandcamp/.test(explicit)) return 'bandcamp';
    if (/soundcloud/.test(explicit)) return 'soundcloud';
    if (/cd[\s_-]?rip|ripped from cd|eac|exact audio copy|cdda/.test(explicit)) return 'cd_rip';
    if (/purchas|qobuz|7digital|amazon|itunes store|store/.test(explicit)) return 'purchased';
    if (/artist|official|label/.test(explicit)) return 'artist_official';
    if (/lossy/.test(explicit)) return 'lossy_download';
    return explicit.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'unknown';
  }
  const sourceType = String(track.sourceType || track.source_type || '').toLowerCase();
  const sourceUrl = String(track.sourceUrl || track.source_url || '').toLowerCase();
  const originalName = String(track.originalName || track.original_name || '').toLowerCase();
  if (sourceType === 'youtube' || /youtube\.com|youtu\.be/.test(sourceUrl) || /youtube|yt-dlp|ytdlp/.test(originalName)) return 'youtube';
  if (/bandcamp\.com/.test(sourceUrl)) return 'bandcamp';
  if (/soundcloud\.com/.test(sourceUrl)) return 'soundcloud';
  if (/cd[\s_-]?rip/.test(sourceType)) return 'cd_rip';
  if (/purchased|store/.test(sourceType)) return 'purchased';
  return 'unknown';
}

/** A lossy legacy file stays a lossy source ceiling forever. Known lossy origins stay lossy even in a lossless container. */
export function deriveSourceCeiling(facts, origin = 'unknown', options = {}) {
  if (options.sourceCeiling && THRESHOLDS.sourceCeilings.includes(options.sourceCeiling)) return options.sourceCeiling;
  if (LOSSY_ORIGINS.has(origin)) return 'lossy_source';
  if (facts && !isLosslessContainerAsset(facts)) return 'lossy_source';
  if (CREDIBLE_LOSSLESS_ORIGINS.has(origin)) return 'lossless_source';
  return 'unknown';
}

/** Spectral detector. Returns { confidence, reasonCode, reason }. */
export function classifySpectral(spectrum, facts = {}) {
  const T = THRESHOLDS.spectrum;
  if (!spectrum || spectrum.cutoffHz == null || spectrum.shelfDbPerKhz == null) {
    return { confidence: 'inconclusive', reasonCode: 'no_spectrum', reason: 'No usable spectrum was measured.' };
  }
  const sourceRate = Number(facts.sampleRate) || spectrum.nyquistHz * 2 || 48000;
  const nyquist = sourceRate / 2;
  const cutoff = Number(spectrum.cutoffHz);
  const ratio = nyquist > 0 ? cutoff / nyquist : 0;
  const rmsDb = spectrum.rmsDb;
  if (rmsDb == null || rmsDb < T.quietSignalInconclusiveBelowRmsDb) {
    return {
      confidence: 'inconclusive',
      reasonCode: 'quiet_signal',
      reason: `The signal is very quiet (${rmsDb == null ? 'unknown level' : `${rmsDb} dBFS RMS`}), so a filtered master cannot be told from a lossy encode.`,
    };
  }
  const shelf = Number(spectrum.shelfDbPerKhz);
  const hfFloor = spectrum.hfFloorDb == null ? -999 : Number(spectrum.hfFloorDb);
  if (ratio >= T.cutoffFullBandMinRatio && shelf < T.shelfFullBandMaxDbPerKhz) {
    return {
      confidence: 'consistent',
      reasonCode: 'full_band',
      reason: `The spectrum reaches ${(cutoff / 1000).toFixed(1)} kHz of the ${(nyquist / 1000).toFixed(1)} kHz Nyquist limit with no steep shelf.`,
    };
  }
  if (shelf >= T.shelfSuspectMinDbPerKhz && hfFloor <= T.hfFloorSuspectMaxDb) {
    return {
      confidence: 'likely_transcode',
      reasonCode: 'steep_cutoff_shelf',
      reason: `The spectrum falls steeply at ${(cutoff / 1000).toFixed(1)} kHz (shelf ${shelf.toFixed(0)} dB per kHz, high band ${Math.abs(hfFloor).toFixed(0)} dB below the passband).`,
    };
  }
  if (ratio < T.cutoffFullBandMinRatio) {
    return {
      confidence: 'inconclusive',
      reasonCode: 'gentle_rolloff',
      reason: `The spectrum rolls off near ${(cutoff / 1000).toFixed(1)} kHz, but the shelf (${shelf.toFixed(0)} dB per kHz) is not steep enough to call it a transcode. This fits a dark, filtered, vinyl or vintage master.`,
    };
  }
  return {
    confidence: 'inconclusive',
    reasonCode: 'borderline',
    reason: `The spectrum near ${(cutoff / 1000).toFixed(1)} kHz is borderline, so the result stays inconclusive.`,
  };
}

export function isLossyHigh(codec, bitrate) {
  const c = String(codec || '').toLowerCase();
  const kbps = Number(bitrate) > 10000 ? Number(bitrate) / 1000 : Number(bitrate);
  if (!kbps || !Number.isFinite(kbps)) return false;
  const threshold = THRESHOLDS.lossyHighBitrateKbps[c] ?? THRESHOLDS.lossyHighBitrateKbps.default;
  return kbps >= threshold;
}

/**
 * Pure label rule from facts, spectrum and origin. Returns the full quality
 * record without touching the database or the file.
 */
export function deriveQuality({ facts, spectrum, track = {}, origin = 'unknown', analysisError = null, missingTool = null, options = {} }) {
  const acquisitionOrigin = origin;
  const acquisitionSource = options.acquisitionSource || track.acquisitionSource || track.acquisition_source || acquisitionOrigin;
  let sourceCeiling = deriveSourceCeiling(facts, acquisitionOrigin, options);
  const losslessContainer = facts ? isLosslessContainerAsset(facts) : false;
  const transformations = [];
  if (LOSSY_ORIGINS.has(acquisitionOrigin)) transformations.push(`${acquisitionOrigin}_lossy_source`);
  if (Array.isArray(options.transformations)) {
    for (const item of options.transformations) if (!transformations.includes(item)) transformations.push(item);
  }
  const notes = [];
  const base = {
    codec: facts?.codec || null,
    container: facts?.container || null,
    bitDepth: facts?.bitDepth || null,
    sampleRate: facts?.sampleRate || null,
    bitrate: facts?.bitrate || null,
    encoder: facts?.encoder || null,
    sourceCeiling,
    acquisitionSource,
    transformations,
    spectralCutoffHz: spectrum?.cutoffHz ?? null,
    spectralShelfDbPerKhz: spectrum?.shelfDbPerKhz ?? null,
    hfFloorDb: spectrum?.hfFloorDb ?? null,
    noiseFloorDb: spectrum?.noiseFloorDb ?? null,
    hfHoleCount: spectrum?.hfHoleCount ?? null,
    hfHoleRatio: spectrum?.hfHoleRatio ?? null,
    rmsDb: spectrum?.rmsDb ?? null,
    peakDb: spectrum?.peakDb ?? null,
    spectralConfidence: null,
    spectrogramFile: options.spectrogramFile || null,
    analyzedAt: null,
    qualityNotes: null,
    evidence: null,
  };
  const finish = (label) => {
    const noteText = notes.length > 0 ? notes.join(' ') : base.qualityNotes || null;
    const text = buildEvidenceText(label, { ...base, qualityLabel: label, qualityNotes: noteText, acquisitionOrigin, facts, spectrum });
    return { ...base, qualityLabel: label, evidence: text, qualityNotes: text };
  };

  if (!facts && (missingTool || analysisError)) {
    const why = missingTool === 'ffprobe'
      ? 'ffprobe is missing. Install FFmpeg or put ffprobe in the app tools folder to read codec facts.'
      : missingTool === 'ffmpeg'
        ? 'ffmpeg is missing. Install FFmpeg or put ffmpeg in the app tools folder to measure the spectrum.'
        : `Audio analysis could not run: ${analysisError || 'unknown error'}`;
    notes.push(why);
    base.qualityNotes = why;
    base.spectralConfidence = 'inconclusive';
    return { ...base, qualityLabel: 'unknown', evidence: why };
  }
  if (!facts) {
    notes.push('Audio analysis is pending. No codec facts or spectrum yet.');
    base.qualityNotes = notes.join(' ');
    base.spectralConfidence = 'inconclusive';
    return { ...base, qualityLabel: 'unknown', evidence: base.qualityNotes };
  }

  // Lossy native container: the ceiling is always lossy.
  if (!losslessContainer) {
    if (!base.sourceCeiling || base.sourceCeiling === 'lossless_source') base.sourceCeiling = 'lossy_source';
    sourceCeiling = base.sourceCeiling;
    base.spectralConfidence = spectrum ? classifySpectral(spectrum, facts).confidence : 'inconclusive';
    if (!spectrum && missingTool) {
      const why = missingTool === 'ffmpeg'
        ? 'ffmpeg is missing, so no spectrum was measured. Codec facts are read from the file; the label stays Unknown.'
        : `Audio analysis could not run: ${analysisError || 'unknown error'}`;
      notes.push(why);
      base.qualityNotes = why;
      return { ...base, qualityLabel: 'unknown', evidence: why };
    }
    if (LOSSY_ORIGINS.has(acquisitionOrigin)) return finish('lossy_source_ceiling');
    if (isLossyHigh(facts.codec, facts.bitrate)) return finish('lossy_high');
    return finish('lossy_source_ceiling');
  }

  // Lossless container. Known lossy origin is a permanent ceiling before any spectrum.
  if (sourceCeiling === 'lossy_source') return finish('lossy_source_ceiling');

  if (missingTool) {
    const why = missingTool === 'ffmpeg'
      ? 'ffmpeg is missing, so the spectrum was not measured. The label stays Unknown rather than guessing.'
      : `Audio analysis could not run: ${analysisError || 'unknown error'}`;
    notes.push(why);
    base.qualityNotes = why;
    base.spectralConfidence = 'inconclusive';
    return { ...base, qualityLabel: 'unknown', evidence: why };
  }
  if (!spectrum) {
    const why = analysisError || 'No usable spectrum was measured for this file.';
    notes.push(why);
    base.qualityNotes = why;
    base.spectralConfidence = 'inconclusive';
    return finish('lossless_container_unverified');
  }
  const spectral = classifySpectral(spectrum, facts);
  base.spectralConfidence = spectral.confidence;
  base.qualityNotes = null;
  if (spectral.confidence === 'likely_transcode' && !transformations.includes('likely_lossy_ancestor')) transformations.push('likely_lossy_ancestor');
  if (spectral.confidence === 'likely_transcode') {
    notes.push(spectral.reason);
    return finish('suspect_transcode');
  }
  if (spectral.confidence === 'consistent' && base.sourceCeiling === 'lossless_source') {
    return finish('verified_lossless');
  }
  if (spectral.confidence === 'inconclusive') {
    notes.push(spectral.reason);
    return finish('lossless_container_unverified');
  }
  if (base.sourceCeiling !== 'lossless_source') {
    notes.push('The spectrum is consistent, but the origin is not a verified lossless source.');
    return finish('lossless_container_unverified');
  }
  return finish('lossless_container_unverified');
}

export function buildEvidenceText(label, quality) {
  const codec = (quality.codec || 'audio').toUpperCase();
  const cutoff = quality.spectralCutoffHz != null ? `${(quality.spectralCutoffHz / 1000).toFixed(1)} kHz` : null;
  const shelf = quality.spectralShelfDbPerKhz != null ? `${Number(quality.spectralShelfDbPerKhz).toFixed(0)} dB per kHz` : null;
  switch (label) {
    case 'verified_lossless':
      return `Lossless ${codec} container. The spectrum is consistent with a lossless source up to ${cutoff || 'the passband limit'} with no steep shelf (${shelf || 'flat'}), and the origin is a credible lossless source (${String(quality.acquisitionSource || 'unknown').replace(/_/g, ' ')}).`;
    case 'lossless_container_unverified':
      return `Lossless ${codec} container, but the evidence is not enough for Verified Lossless. ${quality.qualityNotes || 'The origin or spectrum is unverified.'}`;
    case 'suspect_transcode':
      return `Lossless ${codec} container, but the spectrum shows evidence of a likely lossy ancestor: steep falloff at ${cutoff || 'an unknown point'} (shelf ${shelf || 'steep'}, high band below the passband). This is evidence wording, not a verdict. The file is kept as is.`;
    case 'lossy_high':
      return `Lossy ${codec} at ${quality.bitrate ? `${Math.round(Number(quality.bitrate) / 1000)} kbps` : 'a high bitrate'}. Lossless audio cannot be restored from a lossy file.`;
    case 'lossy_source_ceiling':
      if (quality.codec && /flac|alac|wav|pcm|aiff|ape|wv/i.test(quality.codec)) {
        return `Lossless ${codec} container, but the source is ${String(quality.acquisitionSource || 'a lossy source').replace(/_/g, ' ')}. The lossy source ceiling is permanent and no FLAC upgrade is claimed.`;
      }
      return `Lossy ${codec} from ${String(quality.acquisitionSource || 'a lossy source').replace(/_/g, ' ')}${quality.bitrate ? ` at ${Math.round(Number(quality.bitrate) / 1000)} kbps` : ''}. The lossy source ceiling is permanent, and lossless cannot be restored from it.`;
    case 'unknown':
    default:
      return quality.qualityNotes || 'Quality analysis is pending. No label is guessed.';
  }
}

/** Write or replace the quality row and its provenance row. Never touches the audio file or recording identity. */
export function saveQuality(store, trackId, quality, options = {}) {
  const id = Number(trackId);
  const now = quality.analyzedAt || (quality.qualityLabel === 'unknown' ? null : nowIso());
  store.db
    .prepare(
      `INSERT INTO track_quality (track_id, codec, container, bit_depth, sample_rate, bitrate, encoder, source_ceiling, acquisition_source, transformations_json, quality_label, spectral_cutoff_hz, spectral_shelf_db_per_khz, spectral_confidence, spectrogram_file, analyzed_at, quality_notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(track_id) DO UPDATE SET
         codec = excluded.codec, container = excluded.container, bit_depth = excluded.bit_depth,
         sample_rate = excluded.sample_rate, bitrate = excluded.bitrate, encoder = excluded.encoder,
         source_ceiling = excluded.source_ceiling, acquisition_source = excluded.acquisition_source,
         transformations_json = excluded.transformations_json, quality_label = excluded.quality_label,
         spectral_cutoff_hz = excluded.spectral_cutoff_hz, spectral_shelf_db_per_khz = excluded.spectral_shelf_db_per_khz,
         spectral_confidence = excluded.spectral_confidence, spectrogram_file = excluded.spectrogram_file,
         analyzed_at = excluded.analyzed_at, quality_notes = excluded.quality_notes, updated_at = excluded.updated_at`,
    )
    .run(
      id,
      quality.codec ?? null,
      quality.container ?? null,
      quality.bitDepth ?? null,
      quality.sampleRate ?? null,
      quality.bitrate ?? null,
      quality.encoder ?? null,
      quality.sourceCeiling || 'unknown',
      quality.acquisitionSource ?? null,
      JSON.stringify(quality.transformations || []),
      quality.qualityLabel || 'unknown',
      quality.spectralCutoffHz ?? null,
      quality.spectralShelfDbPerKhz ?? null,
      quality.spectralConfidence ?? null,
      quality.spectrogramFile ?? null,
      quality.analyzedAt ?? now,
      quality.qualityNotes ?? null,
      nowIso(),
    );
  if (quality.qualityLabel && quality.qualityLabel !== 'unknown') {
    const confidence = quality.spectralConfidence === 'likely_transcode' ? 90 : quality.spectralConfidence === 'consistent' ? 90 : 55;
    try {
      recordProvenance(store, {
        trackId: id,
        field: 'quality_label',
        value: { label: quality.qualityLabel, labelText: LABEL_TEXT[quality.qualityLabel], codec: quality.codec, container: quality.container, cutoffHz: quality.spectralCutoffHz, shelfDbPerKhz: quality.spectralShelfDbPerKhz, spectralConfidence: quality.spectralConfidence, sourceCeiling: quality.sourceCeiling },
        sourceType: 'audio_analysis',
        sourceName: 'Local audio analysis',
        sourceUrl: null,
        evidenceTier: 'structured',
        confidence,
        quote: quality.evidence || quality.qualityNotes || LABEL_TEXT[quality.qualityLabel],
        retrievedAt: nowIso(),
        applied: true,
        note: 'Codec facts from ffprobe, spectrum from ffmpeg PCM decode. Local only.',
      });
    } catch {
      // Provenance is best effort here; the quality row is the primary record.
    }
  }
  const saved = store.getMetadataExtra(id).quality;
  return {
    ...saved,
    evidence: quality.evidence || null,
    hfFloorDb: quality.hfFloorDb ?? null,
    noiseFloorDb: quality.noiseFloorDb ?? null,
    hfHoleCount: quality.hfHoleCount ?? null,
    hfHoleRatio: quality.hfHoleRatio ?? null,
    rmsDb: quality.rmsDb ?? null,
    peakDb: quality.peakDb ?? null,
  };
}

/**
 * Analyze one track and save its quality row. Works offline because everything
 * is local. Missing ffprobe or ffmpeg keeps the label Unknown and records why.
 */
export async function analyzeTrackQuality(store, trackId, options = {}) {
  const apiTrack = store.getTrack(Number(trackId));
  if (!apiTrack) throw new Error(`Track ${trackId} not found.`);
  const rawTrack = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
  if (!rawTrack || !rawTrack.file_path) throw new Error(`Track ${trackId} has no file path.`);
  const track = {
    ...apiTrack,
    filePath: rawTrack.file_path,
    sourceType: rawTrack.source_type,
    sourceUrl: rawTrack.source_url,
    originalName: rawTrack.original_name,
    format: rawTrack.format,
    bitrate: rawTrack.bitrate,
    sampleRate: rawTrack.sample_rate,
  };
  const dataDir = options.dataDir || store.dataDir || path.dirname(store.dbPath || '');
  const spectrogramDir = path.join(dataDir, 'Spectrograms');
  const tools = toolAvailability();
  const origin = deriveAcquisitionOrigin(track, options);
  const baseOptions = {
    acquisitionSource: options.acquisitionSource,
    sourceCeiling: options.sourceCeiling,
    acquisitionOrigin: options.acquisitionOrigin,
    transformations: options.transformations || [],
  };
  // Source-only labels (known lossy origin) do not need the spectral tools.
  const probe = await analyzeFile(track.filePath, {
    spectrogramDir,
    spectrogramName: `track-${track.id}-${Date.now()}`,
    ...options.analysis,
  });
  let quality;
  if (probe.ok) {
    quality = deriveQuality({
      facts: probe.facts,
      spectrum: probe.spectrum,
      track,
      origin,
      options: { ...baseOptions, spectrogramFile: probe.spectrogramFile },
    });
    quality.analyzedAt = nowIso();
  } else {
    const missingTool = probe.missing || (!tools.ffprobe.found ? 'ffprobe' : null) || (!tools.ffmpeg.found ? 'ffmpeg' : null);
    quality = deriveQuality({
      facts: probe.facts || null,
      spectrum: null,
      track,
      origin,
      missingTool: probe.stage === 'ffprobe' ? (probe.missing || 'ffprobe') : probe.stage === 'ffmpeg' ? (probe.missing || 'ffmpeg') : null,
      analysisError: probe.error || null,
      options: baseOptions,
    });
    // A known lossy origin keeps its permanent ceiling label even if the tools are missing.
    if (!probe.missing && LOSSY_ORIGINS.has(origin)) {
      quality = deriveQuality({ facts: { codec: track.format || null, container: track.format || null, bitrate: track.bitrate || null, sampleRate: track.sampleRate || null }, spectrum: null, track, origin, missingTool: null, analysisError: null, options: baseOptions });
      quality.qualityLabel = 'lossy_source_ceiling';
      quality.analyzedAt = nowIso();
    }
  }
  return saveQuality(store, trackId, quality, { jobId: options.jobId });
}

/** Analyze many tracks in order. Stops at cap; returns counts. Never alters files. */
export async function analyzeTracks(store, trackIds, options = {}) {
  const results = [];
  for (const trackId of trackIds) {
    try {
      const quality = await analyzeTrackQuality(store, trackId, options);
      results.push({ trackId: Number(trackId), label: quality?.qualityLabel || 'unknown', ok: true });
    } catch (error) {
      results.push({ trackId: Number(trackId), label: 'unknown', ok: false, error: error?.message || String(error) });
    }
  }
  const counts = {};
  for (const item of results) counts[item.label] = (counts[item.label] || 0) + 1;
  return { results, counts, total: results.length };
}
