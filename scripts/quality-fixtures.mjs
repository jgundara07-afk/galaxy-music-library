/**
 * Synthetic quality calibration fixture generator (spec 6.4).
 *
 * Builds one deterministic lossless source (pink noise plus two tones, stereo,
 * 12 s, 44.1 kHz, 16-bit PCM) and derives all calibration classes from it with
 * ffmpeg. Nothing is downloaded and no copyrighted audio is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveTool } from '../server/tools.mjs';

function run(ffmpeg, args, label) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', timeout: 120000 });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed for ${label}: ${String(result.stderr || result.error?.message || '').trim().slice(0, 300)}`);
  }
}

export const QUALITY_CLASSES = [
  { id: 'flac_original', expectedLabel: 'verified_lossless', expectedGroup: 'clean', origin: 'cd_rip', description: 'Original lossless FLAC from a credible lossless origin (CD rip).' },
  { id: 'mp3_128_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'MP3 128 kbps decoded into a FLAC container.' },
  { id: 'mp3_192_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'MP3 192 kbps decoded into a FLAC container.' },
  { id: 'mp3_256_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'MP3 256 kbps decoded into a FLAC container.' },
  { id: 'mp3_320_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', hard: true, description: 'MP3 320 kbps decoded into a FLAC container. Known hard case.' },
  { id: 'aac_128_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'AAC 128 kbps decoded into a FLAC container.' },
  { id: 'aac_256_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'AAC 256 kbps decoded into a FLAC container.' },
  { id: 'opus_96_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'Opus 96 kbps decoded into a FLAC container.' },
  { id: 'opus_160_to_flac', expectedLabel: 'suspect_transcode', expectedGroup: 'transcode', origin: 'unknown', description: 'Opus 160 kbps decoded into a FLAC container.' },
  { id: 'flac_dark_filtered_control', expectedLabel: 'not_suspect_inconclusive', expectedGroup: 'control', origin: 'cd_rip', description: 'Lossless FLAC with a gentle dark low-pass filter (5.5 kHz, 12 dB per octave). Must not be called a transcode; inconclusive is the honest result.' },
  { id: 'flac_quiet_control', expectedLabel: 'not_suspect_inconclusive', expectedGroup: 'control', origin: 'cd_rip', description: 'Lossless FLAC with the level lowered by 26 dB. Quiet classical-like signal; must not be called a transcode.' },
];

/** Generates all files in outDir and returns { sourceWav, files: [{ id, file, ...classInfo }] }. */
export function generateQualityFixtureSet(outDir) {
  const ffmpeg = resolveTool('ffmpeg');
  if (!fs.existsSync(ffmpeg)) {
    throw Object.assign(new Error('ffmpeg is not available on this PC.'), { code: 'missing_ffmpeg' });
  }
  fs.mkdirSync(outDir, { recursive: true });
  const sourceWav = path.join(outDir, 'source.wav');
  run(
    ffmpeg,
    [
      '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.32:duration=12:sample_rate=44100',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12:sample_rate=44100',
      '-f', 'lavfi', '-i', 'sine=frequency=1760:duration=12:sample_rate=44100',
      '-filter_complex', '[0:a][1:a][2:a]amix=inputs=3:normalize=0,volume=0.8,afade=t=in:d=0.25,afade=t=out:st=11.5:d=0.5',
      '-ac', '2', '-c:a', 'pcm_s16le', sourceWav,
    ],
    'source wav',
  );
  const originalFlac = path.join(outDir, 'flac_original.flac');
  run(ffmpeg, ['-i', sourceWav, '-c:a', 'flac', originalFlac], 'flac original');

  const lossyToFlac = (id, codec, bitrate, tempExt, extra = []) => {
    const temp = path.join(outDir, `temp_${id}.${tempExt}`);
    run(ffmpeg, ['-i', sourceWav, '-c:a', codec, '-b:a', bitrate, ...extra, temp], id);
    const out = path.join(outDir, `${id}.flac`);
    run(ffmpeg, ['-i', temp, '-c:a', 'flac', out], `${id} to flac`);
    return out;
  };

  const files = [];
  const add = (id, file) => {
    const meta = QUALITY_CLASSES.find((entry) => entry.id === id);
    files.push({ ...meta, file });
  };
  add('flac_original', originalFlac);
  add('mp3_128_to_flac', lossyToFlac('mp3_128_to_flac', 'libmp3lame', '128k', 'mp3'));
  add('mp3_192_to_flac', lossyToFlac('mp3_192_to_flac', 'libmp3lame', '192k', 'mp3'));
  add('mp3_256_to_flac', lossyToFlac('mp3_256_to_flac', 'libmp3lame', '256k', 'mp3'));
  add('mp3_320_to_flac', lossyToFlac('mp3_320_to_flac', 'libmp3lame', '320k', 'mp3'));
  add('aac_128_to_flac', lossyToFlac('aac_128_to_flac', 'aac', '128k', 'm4a'));
  add('aac_256_to_flac', lossyToFlac('aac_256_to_flac', 'aac', '256k', 'm4a'));
  add('opus_96_to_flac', lossyToFlac('opus_96_to_flac', 'libopus', '96k', 'opus'));
  add('opus_160_to_flac', lossyToFlac('opus_160_to_flac', 'libopus', '160k', 'opus'));
  const dark = path.join(outDir, 'flac_dark_filtered_control.flac');
  run(ffmpeg, ['-i', sourceWav, '-af', 'lowpass=f=5500:poles=2', '-c:a', 'flac', dark], 'dark control');
  add('flac_dark_filtered_control', dark);
  const quiet = path.join(outDir, 'flac_quiet_control.flac');
  run(ffmpeg, ['-i', sourceWav, '-af', 'volume=-26dB', '-c:a', 'flac', quiet], 'quiet control');
  add('flac_quiet_control', quiet);
  return { sourceWav, files };
}
