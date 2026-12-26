import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.mjs';
import { findProjectToolsDir } from './db.mjs';
import { normalizeTagKey, parsePositiveInt, parseYear, titleFromFilename } from './text.mjs';

export const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.flac',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.wma',
  '.aiff',
  '.aif',
]);

const WIN = process.platform === 'win32';

function exeName(base) {
  return WIN ? `${base}.exe` : base;
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function onPath(command) {
  const pathValue = process.env.PATH || '';
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const names = WIN ? [exeName(command), command] : [command];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveTool(name) {
  const key = `GALAXY_${name.replace(/[^a-z0-9]/gi, '').toUpperCase()}`;
  const envValue = process.env[key];
  if (envValue) {
    const resolved = fs.existsSync(envValue) ? envValue : onPath(envValue);
    if (resolved) return resolved;
    return envValue;
  }
  const toolsDir = findProjectToolsDir();
  const localCandidates = [
    toolsDir && path.join(toolsDir, exeName(name)),
    path.resolve(process.cwd(), 'tools', 'bin', exeName(name)),
  ].filter(Boolean);
  for (const candidate of localCandidates) {
    if (isExecutable(candidate)) return candidate;
  }
  return onPath(name) || exeName(name);
}

export function toolReport() {
  return {
    ffmpeg: resolveTool('ffmpeg'),
    ffprobe: resolveTool('ffprobe'),
    ytdlp: resolveTool('yt-dlp'),
  };
}

export function runProcess(command, args, { timeoutMs = 120000, env = process.env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      const useShell = WIN && /\.(cmd|bat)$/i.test(command);
      child = spawn(command, args, { windowsHide: true, env, cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: useShell });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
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
      reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 4_000_000) stdout = stdout.slice(-4_000_000);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4_000_000) stderr = stderr.slice(-4_000_000);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function randomId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

export async function probeMedia(filePath) {
  const ffprobe = resolveTool('ffprobe');
  let result;
  try {
    result = await runProcess(
      ffprobe,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeoutMs: 60000 },
    );
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ffprobe', 'ffprobe is not available on this PC.', {
        status: 500,
        recovery: 'Install FFmpeg or put ffprobe.exe in the app tools folder, then restart Galaxy Music Library.',
      });
    }
    throw new AppError('probe_failed', 'This file could not be read.', {
      recovery: 'It may be damaged or in an unsupported format. Try converting it to MP3 and import it again.',
      detail: error.message,
    });
  }
  if (result.code !== 0) {
    throw new AppError('probe_failed', 'This file could not be read as audio.', {
      recovery: 'It may be damaged or in an unsupported format. Try converting it to MP3 and import it again.',
      detail: result.stderr.trim().slice(0, 500),
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new AppError('probe_failed', 'This file could not be read as audio.', {
      recovery: 'It may be damaged or in an unsupported format. Try converting it to MP3 and import it again.',
    });
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!audio) {
    throw new AppError('no_audio_stream', 'This file does not contain an audio track.', {
      recovery: 'Choose a music file such as MP3, M4A, FLAC, WAV, or OGG.',
    });
  }
  const format = parsed.format || {};
  const durationSeconds = Number(format.duration) || Number(audio.duration) || 0;
  const durationMs = Math.max(0, Math.round(durationSeconds * 1000));
  const bitrate = Number(format.bit_rate) || Number(audio.bit_rate) || null;
  const sampleRate = Number(audio.sample_rate) || null;
  const covers = streams.filter(
    (s) =>
      s.codec_type === 'video' &&
      (s.disposition?.attached_pic === 1 || ['mjpeg', 'png', 'webp', 'bmp'].includes(String(s.codec_name || '').toLowerCase())),
  );
  return { audio, format, streams, durationMs, bitrate, sampleRate, hasCover: covers.length > 0 };
}

export function readTags(probe, originalName) {
  const tags = {};
  const merge = (source) => {
    if (!source) return;
    for (const [key, value] of Object.entries(source)) {
      const k = normalizeTagKey(key);
      if (value != null && tags[k] === undefined) tags[k] = String(value);
    }
  };
  merge(probe.format?.tags);
  merge(probe.audio?.tags);
  const embeddedTitle = Boolean((tags.title || '').trim());
  const embeddedArtist = Boolean((tags.artist || tags.album_artist || '').trim());
  const embeddedAlbum = Boolean((tags.album || '').trim());
  const title = embeddedTitle ? tags.title.trim() : titleFromFilename(originalName);
  const artist = (tags.artist || tags.album_artist || '').trim();
  const album = (tags.album || '').trim();
  const albumArtist = (tags.album_artist || artist || '').trim();
  return {
    title,
    artist,
    album,
    albumArtist,
    trackNumber: parsePositiveInt(tags.track),
    discNumber: parsePositiveInt(tags.disc),
    year: parseYear(tags.date || tags.year || tags.originaldate),
    genre: (tags.genre || '').trim() || null,
    embedded: {
      title: embeddedTitle,
      artist: embeddedArtist,
      album: embeddedAlbum,
      trackNumber: Boolean(tags.track),
      year: Boolean(tags.date || tags.year || tags.originaldate),
      genre: Boolean((tags.genre || '').trim()),
      cover: Boolean(probe.hasCover),
    },
  };
}

/**
 * Completeness confidence before any online match. A complete set of tags and
 * embedded artwork clears the 90% auto-accept bar. Anything missing is flagged
 * for review unless a MusicBrainz result above 90 is applied.
 */
export function embeddedConfidence(tags, hasCover) {
  let score = 0;
  if (tags.title && tags.title !== 'Untitled track') score += 40;
  if (tags.artist) score += 20;
  if (tags.album) score += 20;
  if (hasCover) score += 15;
  if (tags.trackNumber || tags.year) score += 5;
  return Math.min(100, score);
}

export async function extractCover(inputPath, outputJpg) {
  const ffmpeg = resolveTool('ffmpeg');
  fs.mkdirSync(path.dirname(outputJpg), { recursive: true });
  let result;
  try {
    result = await runProcess(
      ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-map', '0:v:0', '-an', '-frames:v', '1', '-q:v', '2', '-f', 'image2', outputJpg],
      { timeoutMs: 60000 },
    );
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ffmpeg', 'ffmpeg is not available on this PC.', {
        status: 500,
        recovery: 'Install FFmpeg or put ffmpeg.exe in the app tools folder, then restart Galaxy Music Library.',
      });
    }
    return false;
  }
  return result.code === 0 && fs.existsSync(outputJpg) && fs.statSync(outputJpg).size > 0;
}

function id3Args(tags, { withCover = false } = {}) {
  const args = ['-map_metadata', '-1', '-id3v2_version', '3'];
  const add = (key, value) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      args.push('-metadata', `${key}=${String(value)}`);
    }
  };
  add('title', tags.title);
  add('artist', tags.artist);
  add('album_artist', tags.albumArtist || tags.artist);
  add('album', tags.album);
  add('track', tags.trackNumber);
  add('disc', tags.discNumber);
  add('date', tags.year);
  add('genre', tags.genre);
  if (withCover) {
    args.push('-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
  }
  return args;
}

export async function convertToMp3(inputPath, outputPath, tags, coverPath = null) {
  const ffmpeg = resolveTool('ffmpeg');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath];
  if (coverPath) args.push('-i', coverPath);
  args.push('-map', '0:a:0');
  if (coverPath) args.push('-map', '1:v:0', '-disposition:v:0', 'attached_pic', '-c:v', 'mjpeg');
  args.push('-c:a', 'libmp3lame', '-q:a', '2', ...id3Args(tags, { withCover: Boolean(coverPath) }), outputPath);
  let result;
  try {
    result = await runProcess(ffmpeg, args, { timeoutMs: 180000 });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ffmpeg', 'ffmpeg is not available on this PC.', {
        status: 500,
        recovery: 'Install FFmpeg or put ffmpeg.exe in the app tools folder, then restart Galaxy Music Library.',
      });
    }
    throw new AppError('conversion_failed', 'This file could not be converted to MP3.', {
      recovery: 'Try converting it to MP3 with another app, then import it again. Nothing was added for this file.',
      detail: error.message,
    });
  }
  if (result.code !== 0 || !fs.existsSync(outputPath)) {
    throw new AppError('conversion_failed', 'This file could not be converted to MP3.', {
      recovery: 'Try converting it to MP3 with another app, then import it again. Nothing was added for this file.',
      detail: result.stderr.trim().slice(0, 500),
    });
  }
}

export async function retagMp3(inputPath, outputPath, tags, coverPath = null) {
  const ffmpeg = resolveTool('ffmpeg');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath];
  if (coverPath) args.push('-i', coverPath);
  args.push('-map', '0:a:0');
  if (coverPath) args.push('-map', '1:v:0', '-disposition:v:0', 'attached_pic', '-c:v', 'mjpeg');
  args.push('-c:a', 'copy', ...id3Args(tags, { withCover: Boolean(coverPath) }), outputPath);
  let result;
  try {
    result = await runProcess(ffmpeg, args, { timeoutMs: 120000 });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ffmpeg', 'ffmpeg is not available on this PC.', {
        status: 500,
        recovery: 'Install FFmpeg or put ffmpeg.exe in the app tools folder, then restart Galaxy Music Library.',
      });
    }
    throw new AppError('retag_failed', 'The audio file could not be updated.', {
      recovery: 'Check that the file is not open in another app, then try saving again.',
      detail: error.message,
    });
  }
  if (result.code !== 0 || !fs.existsSync(outputPath)) {
    throw new AppError('retag_failed', 'The audio file could not be updated.', {
      recovery: 'Check that the file is not open in another app, then try saving again.',
      detail: result.stderr.trim().slice(0, 500),
    });
  }
}

/**
 * Writes tags to a managed copy. MP3 uses ID3 tags and embedded cover art.
 * Other formats (FLAC, M4A, OGG, WAV, AIFF) are re-muxed with stream copy so the
 * audio is never re-encoded; cover art stays in the library Covers folder.
 */
export async function retagAudio(inputPath, outputPath, tags, coverPath, ext) {
  const extension = String(ext || path.extname(inputPath)).toLowerCase();
  if (extension === '.mp3') return retagMp3(inputPath, outputPath, tags, coverPath);
  const ffmpeg = resolveTool('ffmpeg');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-map', '0:a:0', '-map_metadata', '-1', '-c:a', 'copy'];
  const add = (key, value) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      args.push('-metadata', `${key}=${String(value)}`);
    }
  };
  add('title', tags.title);
  add('artist', tags.artist);
  add('album_artist', tags.albumArtist || tags.artist);
  add('album', tags.album);
  add('track', tags.trackNumber);
  add('disc', tags.discNumber);
  add('date', tags.year);
  add('genre', tags.genre);
  args.push(outputPath);
  let result;
  try {
    result = await runProcess(ffmpeg, args, { timeoutMs: 120000 });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ffmpeg', 'ffmpeg is not available on this PC.', {
        status: 500,
        recovery: 'Install FFmpeg or put ffmpeg.exe in the app tools folder, then restart Galaxy Music Library.',
      });
    }
    throw new AppError('retag_failed', 'The audio file could not be updated.', {
      recovery: 'Check that the file is not open in another app, then try saving again.',
      detail: error.message,
    });
  }
  if (result.code !== 0 || !fs.existsSync(outputPath)) {
    throw new AppError('retag_failed', 'The audio file could not be updated.', {
      recovery: 'Check that the file is not open in another app, then try saving again.',
      detail: result.stderr.trim().slice(0, 500),
    });
  }
}

/**
 * Makes square 300x300 and 64x64 cover thumbnails. Uses WebP when the bundled
 * ffmpeg supports libwebp, otherwise falls back to JPEG and reports why.
 */
export async function generateThumbnails(sourceCover, thumbsDir, baseName) {
  const files = { small: null, medium: null };
  if (!sourceCover || !fs.existsSync(sourceCover)) return { files, error: 'cover file missing' };
  fs.mkdirSync(thumbsDir, { recursive: true });
  const ffmpeg = resolveTool('ffmpeg');
  let fallbackReason = null;
  for (const [key, size] of [
    ['medium', 300],
    ['small', 64],
  ]) {
    const scale = `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
    const webpOut = path.join(thumbsDir, `${baseName}-${size}.webp`);
    const webpArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceCover, '-vf', scale, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '80', webpOut];
    let result = await runProcess(ffmpeg, webpArgs, { timeoutMs: 30000 }).catch((error) => ({ code: 1, stderr: error.message }));
    if (result.code === 0 && fs.existsSync(webpOut) && fs.statSync(webpOut).size > 0) {
      files[key] = path.basename(webpOut);
      continue;
    }
    safeUnlink(webpOut);
    fallbackReason = fallbackReason || `WebP encode unavailable: ${String(result.stderr || '').trim().slice(0, 120) || 'unknown error'}`;
    const jpgOut = path.join(thumbsDir, `${baseName}-${size}.jpg`);
    const jpgArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceCover, '-vf', scale.replace('0x00000000', '0x120e1e'), '-frames:v', '1', '-q:v', '3', jpgOut];
    result = await runProcess(ffmpeg, jpgArgs, { timeoutMs: 30000 }).catch((error) => ({ code: 1, stderr: error.message }));
    if (result.code === 0 && fs.existsSync(jpgOut) && fs.statSync(jpgOut).size > 0) files[key] = path.basename(jpgOut);
  }
  return { files, error: fallbackReason };
}

export async function downloadWithYtDlp(canonicalUrl, outputBase, { timeoutMs = 300000 } = {}) {
  const ytdlp = resolveTool('yt-dlp');
  if (!fs.existsSync(ytdlp)) {
    throw new AppError('missing_ytdlp', 'YouTube import needs yt-dlp, and it is not installed.', {
      status: 503,
      recovery: 'Put yt-dlp.exe in the app tools folder or on PATH, then restart Galaxy Music Library and try again.',
    });
  }
  const ffmpeg = resolveTool('ffmpeg');
  const args = [
    '--no-playlist',
    '--no-progress',
    '--no-warnings',
    '--no-part',
    '--restrict-filenames',
    '--retries',
    '2',
    '--socket-timeout',
    '20',
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '0',
    '--embed-metadata',
    '--embed-thumbnail',
    '--ffmpeg-location',
    path.dirname(ffmpeg),
    '-o',
    `${outputBase}.%(ext)s`,
    canonicalUrl,
  ];
  let result;
  try {
    result = await runProcess(ytdlp, args, { timeoutMs });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AppError('missing_ytdlp', 'YouTube import needs yt-dlp, and it is not installed.', {
        status: 503,
        recovery: 'Put yt-dlp.exe in the app tools folder or on PATH, then restart Galaxy Music Library and try again.',
      });
    }
    if (/Timed out/i.test(error.message || '')) {
      throw new AppError('link_timeout', 'The video took too long to download.', {
        recovery: 'Check your internet connection, then try the link again. Nothing was added for this link.',
      });
    }
    throw new AppError('link_failed', 'This video could not be downloaded.', {
      recovery: 'Check that the link opens in your browser and that you have permission to save it, then try again.',
      detail: error.message,
    });
  }
  const output = `${outputBase}.mp3`;
  if (result.code !== 0 || !fs.existsSync(output)) {
    const detail = result.stderr.trim().slice(-600);
    const needsAuth = /sign in|login|bot|cookies/i.test(detail);
    throw new AppError(
      'link_failed',
      needsAuth ? 'YouTube asked for a signed-in browser before it would share this video.' : 'This video could not be downloaded.',
      {
        recovery: needsAuth
          ? 'Try a video that plays without signing in, or save a copy you already own and add it as a file.'
          : 'Check that the link opens in your browser and that you have permission to save it, then try again. Nothing was added for this link.',
        detail,
      },
    );
  }
  return output;
}

/** Test hook: verifies external tools without throwing. */
export function toolAvailable(binary) {
  try {
    const result = spawnSync(binary, ['-version'], { windowsHide: true, timeout: 10000, encoding: 'utf8' });
    return result.status === 0;
  } catch {
    return false;
  }
}

/** Reads public playlist metadata with yt-dlp (no audio download). Used only outside fixture mode. */
/**
 * Plain reasons for common yt-dlp playlist failures. Nothing is downloaded when
 * a playlist preview fails, so the message says what happened and what to do.
 */
export function classifyYouTubePlaylistError(detail = '') {
  const text = String(detail || '').toLowerCase();
  if (/private video|video is private/.test(text)) {
    return { code: 'playlist_private', message: 'This playlist is private.', recovery: 'Make the playlist public or unlisted, or use a link you can open in a browser. Nothing was downloaded.' };
  }
  if (/age[- ]restrict|confirm your age|sign in to confirm your age/.test(text)) {
    return { code: 'playlist_age_restricted', message: 'This playlist is age restricted.', recovery: 'YouTube needs a signed-in account to show this playlist. Galaxy cannot read it. Nothing was downloaded.' };
  }
  if (/available in your country|not available in your region|blocked it in your country|geo[- ]restrict|region[- ]lock/.test(text)) {
    return { code: 'playlist_region_locked', message: 'This playlist is region locked.', recovery: 'It is not available from this PC\'s region. Try a playlist that opens in your browser. Nothing was downloaded.' };
  }
  if (/private|members[- ]only|join this channel/.test(text)) {
    return { code: 'playlist_private', message: 'This playlist is private or members only.', recovery: 'Only a public or unlisted playlist can be read. Ask the owner for a public link. Nothing was downloaded.' };
  }
  if (/has been removed|video unavailable|does not exist|deleted|playlist does not exist|404/.test(text)) {
    return { code: 'playlist_deleted', message: 'This playlist was deleted or does not exist.', recovery: 'Check the link. A removed playlist cannot be read. Nothing was downloaded.' };
  }
  return { code: 'playlist_failed', message: 'The playlist could not be read.', recovery: 'Check that the playlist link opens in your browser, then try again. Nothing was downloaded.' };
}

export async function readYouTubePlaylistWithYtDlp(playlistUrl, { timeoutMs = 120000 } = {}) {
  const ytdlp = resolveTool('yt-dlp');
  if (!fs.existsSync(ytdlp)) {
    throw new AppError('missing_ytdlp', 'Playlist preview needs yt-dlp, and it is not installed.', {
      status: 503,
      recovery: 'Put yt-dlp.exe in the app tools folder or on PATH, then restart Galaxy Music Library and try again.',
    });
  }
  let result;
  try {
    result = await runProcess(
      ytdlp,
      ['--flat-playlist', '--dump-single-json', '--no-warnings', '--no-progress', '--skip-download', playlistUrl],
      { timeoutMs },
    );
  } catch (error) {
    const classified = classifyYouTubePlaylistError(error?.message || '');
    throw new AppError(classified.code, classified.message, {
      recovery: classified.recovery,
      detail: error?.message,
    });
  }
  if (result.code !== 0) {
    const stderr = result.stderr.trim();
    const classified = classifyYouTubePlaylistError(stderr);
    throw new AppError(classified.code, classified.message, {
      recovery: classified.recovery,
      detail: stderr.slice(-500),
    });
  }
  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    throw new AppError('playlist_failed', 'The playlist preview could not be read.', {
      recovery: 'Try the link again. Nothing was downloaded.',
    });
  }
  return {
    title: String(data?.title || 'YouTube playlist').slice(0, 200),
    channel: String(data?.channel || data?.uploader || 'YouTube').slice(0, 200),
    entries: (Array.isArray(data?.entries) ? data.entries : []).map((entry) => ({
      videoId: String(entry?.id || '').trim(),
      title: String(entry?.title || 'Untitled entry').slice(0, 200),
      channel: String(entry?.channel || entry?.uploader || data?.channel || 'YouTube').slice(0, 200),
      durationMs: Math.max(0, Math.round(Number(entry?.duration) || 0) * 1000),
      rightsEvidence: /creative commons/i.test(String(entry?.license || '')) ? 'cc-by' : null,
      thumbnailUrl: typeof entry?.thumbnail === 'string' && /^https?:\/\//.test(entry.thumbnail) ? entry.thumbnail : null,
    })),
  };
}
