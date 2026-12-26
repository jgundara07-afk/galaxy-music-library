#!/usr/bin/env node
/**
 * Galaxy Music Library - assemble the portable desktop runtime.
 *
 * Produces:
 *   runtime/node/node.exe
 *   runtime/server/*.mjs
 *   runtime/dist/...
 *   runtime/tools/bin/{yt-dlp,ffmpeg,ffprobe}.exe (+ ffmpeg shared DLLs)
 *   runtime/runtime-manifest.json
 *
 * Layout notes:
 *   - server/index.mjs resolves the frontend as <server>/../dist
 *   - server/db.mjs resolves tools as <server>/../tools/bin
 *   So the Tauri shell can spawn:
 *     runtime/node/node.exe runtime/server/index.mjs --port 0
 *   with cwd = runtime/server and still find everything.
 *
 * Usage:
 *   node scripts/prepare-runtime.mjs                 # full build (requires dist/index.html)
 *   node scripts/prepare-runtime.mjs --allow-missing-dist   # compile-only placeholder frontend
 *   node scripts/prepare-runtime.mjs --ffmpeg-dir <dir>     # explicit ffmpeg bin dir
 *
 * FFmpeg lookup order:
 *   1. existing runtime/tools/bin (if ffmpeg.exe + ffprobe.exe already work there)
 *   2. --ffmpeg-dir <dir> or GALAXY_FFMPEG_BUNDLE_DIR
 *   3. <project>/tools/ffmpeg/bin
 *   4. ~/.galaxy-build/ffmpeg/bin (cache populated on a previous run)
 *   5. directory of GALAXY_FFMPEG / GALAXY_FFPROBE, or ffmpeg/ffprobe on PATH
 *   6. download BtbN FFmpeg-Builds win64 GPL shared (n8.1) into the cache
 * The "shared" builds keep ffmpeg.exe/ffprobe.exe tiny and load the
 * avcodec/avformat/... DLLs from the same folder; all *.dll from the chosen
 * directory are copied next to the executables.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'runtime');
const FFMPEG_CACHE = path.join(os.homedir(), '.galaxy-build', 'ffmpeg');
const FFMPEG_ZIP_URL =
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-gpl-shared-8.1.zip';

function parseArgs(argv) {
  const opts = { allowMissingDist: false, ffmpegDir: null, noDownload: false, quiet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-missing-dist') opts.allowMissingDist = true;
    else if (arg === '--no-download') opts.noDownload = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--ffmpeg-dir') {
      const value = argv[i + 1];
      if (!value) fail('--ffmpeg-dir needs a directory argument');
      opts.ffmpegDir = path.resolve(value);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/prepare-runtime.mjs [--allow-missing-dist] [--ffmpeg-dir <dir>] [--no-download] [--quiet]');
      process.exit(0);
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function log(...args) {
  console.log('[prepare-runtime]', ...args);
}

function fail(message) {
  console.error(`[prepare-runtime] ERROR: ${message}`);
  process.exit(1);
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

function copyFileIfNeeded(src, dest, { force = false } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (path.resolve(src).toLowerCase() === path.resolve(dest).toLowerCase()) return false;
  if (!force && fs.existsSync(dest)) {
    const a = fs.statSync(src);
    const b = fs.statSync(dest);
    if (a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2000) return false;
  }
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.copyFileSync(src, tmp);
  fs.renameSync(tmp, dest);
  return true;
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function copyTreeClean(src, dest, { skip = [] } = {}) {
  cleanDir(dest);
  const walk = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (skip.some((pattern) => entry.name === pattern || entry.name.startsWith(pattern))) continue;
      const s = path.join(from, entry.name);
      const d = path.join(to, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (entry.isFile()) {
        fs.copyFileSync(s, d);
      }
    }
  };
  walk(src, dest);
}

function runVersion(exe, args, cwd) {
  const result = spawnSync(exe, args, {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  });
  if (result.error) return null;
  if (result.status !== 0) return null;
  const text = `${result.stdout || ''}${result.stderr || ''}`.trim();
  return text ? text.split(/\r?\n/)[0].trim() : '';
}

function toolsSetWorks(binDir) {
  const ffmpeg = path.join(binDir, 'ffmpeg.exe');
  const ffprobe = path.join(binDir, 'ffprobe.exe');
  const ytdlp = path.join(binDir, 'yt-dlp.exe');
  if (![ffmpeg, ffprobe, ytdlp].every((file) => fs.existsSync(file))) return false;
  return Boolean(runVersion(ffmpeg, ['-version'], binDir)) && Boolean(runVersion(ffprobe, ['-version'], binDir));
}

function whereExe(name) {
  const result = spawnSync('where.exe', [name], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) return null;
  const first = (result.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  return first || null;
}

function ffmpegSourceCandidates(opts) {
  const candidates = [];
  const add = (dir, origin) => {
    if (dir) candidates.push({ dir: path.resolve(dir), origin });
  };
  add(opts.ffmpegDir, '--ffmpeg-dir');
  add(process.env.GALAXY_FFMPEG_BUNDLE_DIR, 'GALAXY_FFMPEG_BUNDLE_DIR');
  add(path.join(ROOT, 'tools', 'ffmpeg', 'bin'), 'tools/ffmpeg/bin');
  add(path.join(FFMPEG_CACHE, 'bin'), 'ffmpeg cache');
  if (process.env.GALAXY_FFMPEG) add(path.dirname(process.env.GALAXY_FFMPEG), 'GALAXY_FFMPEG');
  if (process.env.GALAXY_FFPROBE) add(path.dirname(process.env.GALAXY_FFPROBE), 'GALAXY_FFPROBE');
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) {
    const found = whereExe(name);
    if (found) add(path.dirname(found), `PATH (${name})`);
  }
  const seen = new Set();
  return candidates.filter(({ dir }) => {
    const key = dir.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return fs.existsSync(path.join(dir, 'ffmpeg.exe')) && fs.existsSync(path.join(dir, 'ffprobe.exe'));
  });
}

function downloadFfmpeg() {
  const tmpRoot = path.join(os.tmpdir(), `galaxy-ffmpeg-${process.pid}`);
  const zipPath = path.join(tmpRoot, 'ffmpeg.zip');
  const extractDir = path.join(tmpRoot, 'extract');
  fs.mkdirSync(tmpRoot, { recursive: true });
  log(`downloading FFmpeg (BtbN win64 GPL shared n8.1) -> ${zipPath}`);
  const curl = spawnSync('curl.exe', ['-L', '--fail', '--retry', '3', '-sS', '-o', zipPath, FFMPEG_ZIP_URL], {
    stdio: 'inherit',
  });
  if (curl.status !== 0 || !fs.existsSync(zipPath)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fail('FFmpeg download failed. Install FFmpeg or pass --ffmpeg-dir <dir containing ffmpeg.exe + ffprobe.exe>.');
  }
  fs.mkdirSync(extractDir, { recursive: true });
  const tar = spawnSync('tar.exe', ['-xf', zipPath, '-C', extractDir], { stdio: 'inherit' });
  if (tar.status !== 0) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fail('Could not extract the FFmpeg zip (tar.exe failed). Pass --ffmpeg-dir instead.');
  }
  const binDir = (function find(dir) {
    const direct = path.join(dir, 'bin');
    if (fs.existsSync(path.join(direct, 'ffmpeg.exe'))) return direct;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const found = find(path.join(dir, entry.name));
      if (found) return found;
    }
    return null;
  })(extractDir);
  if (!binDir) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fail('Downloaded FFmpeg zip did not contain bin/ffmpeg.exe');
  }
  fs.mkdirSync(path.join(FFMPEG_CACHE, 'bin'), { recursive: true });
  for (const name of fs.readdirSync(binDir)) {
    if (name === 'ffplay.exe') continue;
    fs.copyFileSync(path.join(binDir, name), path.join(FFMPEG_CACHE, 'bin', name));
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  return path.join(FFMPEG_CACHE, 'bin');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const quiet = opts.quiet;
  const say = quiet ? () => {} : log;
  const started = Date.now();

  if (!fs.existsSync(path.join(ROOT, 'server', 'index.mjs'))) fail(`server/index.mjs not found under ${ROOT}`);
  fs.mkdirSync(RUNTIME, { recursive: true });

  // ---- 1. Node runtime ------------------------------------------------------
  const nodeVersion = process.versions.node;
  const nodeSrc = process.execPath;
  if (!fs.existsSync(nodeSrc)) fail(`node.exe not found at ${nodeSrc}`);
  const nodeDest = path.join(RUNTIME, 'node', 'node.exe');
  const nodeCopied = copyFileIfNeeded(nodeSrc, nodeDest);
  say(`node ${nodeVersion} -> runtime/node/node.exe ${nodeCopied ? '(copied)' : '(up to date)'}`);

  // ---- 2. Server ------------------------------------------------------------
  const serverSrc = path.join(ROOT, 'server');
  const serverDest = path.join(RUNTIME, 'server');
  copyTreeClean(serverSrc, serverDest, { skip: ['node_modules', '.'] });
  if (!fs.existsSync(path.join(serverDest, 'index.mjs'))) fail('runtime/server/index.mjs missing after copy');
  say(`server -> runtime/server (${fs.readdirSync(serverDest).length} files)`);

  // ---- 3. Frontend dist -----------------------------------------------------
  const distSrc = path.join(ROOT, 'dist');
  const distDest = path.join(RUNTIME, 'dist');
  const hasDist = fs.existsSync(path.join(distSrc, 'index.html'));
  if (hasDist) {
    copyTreeClean(distSrc, distDest);
    say(`frontend -> runtime/dist (${mb(dirSize(distDest))})`);
  } else if (opts.allowMissingDist) {
    cleanDir(distDest);
    fs.writeFileSync(
      path.join(distDest, 'index.html'),
      '<!doctype html><html><head><meta charset="utf-8"><title>Galaxy Music Library (placeholder)</title></head>' +
        '<body style="font-family:system-ui;background:#0b1020;color:#e8ecff;padding:3rem">' +
        '<h1>Galaxy Music Library</h1><p>Placeholder frontend: run <code>npm run build</code> and then ' +
        '<code>node scripts/prepare-runtime.mjs</code> to embed the real interface.</p></body></html>\n',
    );
    say('WARNING: dist/index.html missing -> wrote PLACEHOLDER runtime/dist/index.html (compile-only)');
  } else {
    fail(
      'dist/index.html is missing. Build the frontend first (npm run build), then re-run node scripts/prepare-runtime.mjs. ' +
        'For a compile-only placeholder run with --allow-missing-dist.',
    );
  }

  // ---- 4. Tools -------------------------------------------------------------
  const toolsDest = path.join(RUNTIME, 'tools', 'bin');
  fs.mkdirSync(toolsDest, { recursive: true });

  // 4a. yt-dlp
  const ytdlpCandidates = [
    path.join(ROOT, 'tools', 'bin', 'yt-dlp.exe'),
    process.env.GALAXY_YTDLP || '',
    path.join(toolsDest, 'yt-dlp.exe'),
  ].filter(Boolean);
  const ytdlpSrc = ytdlpCandidates.find((file) => fs.existsSync(file));
  if (!ytdlpSrc) fail(`yt-dlp.exe not found. Expected ${path.join(ROOT, 'tools', 'bin', 'yt-dlp.exe')}`);
  copyFileIfNeeded(ytdlpSrc, path.join(toolsDest, 'yt-dlp.exe'));
  say(`yt-dlp -> runtime/tools/bin/yt-dlp.exe (${mb(fs.statSync(path.join(toolsDest, 'yt-dlp.exe')).size)})`);

  // 4b. ffmpeg + ffprobe (+ shared DLLs)
  const existingToolsWork = toolsSetWorks(toolsDest);
  if (existingToolsWork) {
    say('ffmpeg/ffprobe/yt-dlp in runtime/tools/bin already work; keeping them');
  } else {
    let source = null;
    let origin = '';
    if (opts.ffmpegDir) {
      const dir = path.resolve(opts.ffmpegDir);
      if (fs.existsSync(path.join(dir, 'ffmpeg.exe')) && fs.existsSync(path.join(dir, 'ffprobe.exe'))) {
        source = dir;
        origin = '--ffmpeg-dir';
      } else {
        fail(`--ffmpeg-dir ${dir} does not contain ffmpeg.exe and ffprobe.exe`);
      }
    } else {
      const candidates = ffmpegSourceCandidates(opts);
      if (candidates.length > 0) {
        source = candidates[0].dir;
        origin = candidates[0].origin;
      } else if (!opts.noDownload) {
        source = downloadFfmpeg();
        origin = 'downloaded to cache';
      } else {
        fail(
          'FFmpeg not found. Pass --ffmpeg-dir <dir with ffmpeg.exe, ffprobe.exe and any DLLs>, ' +
            'put it in tools/ffmpeg/bin, or omit --no-download to fetch BtbN FFmpeg-Builds.',
        );
      }
    }
    say(`ffmpeg source: ${source} (${origin})`);
    const copyList = ['ffmpeg.exe', 'ffprobe.exe', ...fs.readdirSync(source).filter((name) => name.toLowerCase().endsWith('.dll'))];
    let copiedBytes = 0;
    for (const name of copyList) {
      const src = path.join(source, name);
      const dest = path.join(toolsDest, name);
      if (!fs.existsSync(src)) {
        if (name.endsWith('.dll')) continue;
        fail(`expected ${name} in ${source}`);
      }
      copyFileIfNeeded(src, dest, { force: true });
      copiedBytes += fs.statSync(dest).size;
    }
    say(`ffmpeg + ffprobe + DLLs -> runtime/tools/bin (${mb(copiedBytes)}): ${copyList.join(', ')}`);
  }

  // ---- 5. Verify the assembled tools actually run ---------------------------
  const ffmpegFirst = runVersion(path.join(toolsDest, 'ffmpeg.exe'), ['-version'], toolsDest);
  const ffprobeFirst = runVersion(path.join(toolsDest, 'ffprobe.exe'), ['-version'], toolsDest);
  const ytdlpFirst = runVersion(path.join(toolsDest, 'yt-dlp.exe'), ['--version'], toolsDest);
  if (!ffmpegFirst) fail('runtime/tools/bin/ffmpeg.exe failed to run (-version). Check that all required DLLs were copied.');
  if (!ffprobeFirst) fail('runtime/tools/bin/ffprobe.exe failed to run (-version). Check that all required DLLs were copied.');
  if (ytdlpFirst === null) fail('runtime/tools/bin/yt-dlp.exe failed to run (--version).');
  say(`verified: ${ffmpegFirst}`);
  say(`verified: ${ffprobeFirst}`);
  say(`verified: yt-dlp ${ytdlpFirst}`);

  // ---- 6. Manifest ----------------------------------------------------------
  const manifest = {
    name: 'Galaxy Music Library runtime',
    generatedAt: new Date().toISOString(),
    nodeVersion,
    distPlaceholder: !hasDist,
    tools: {
      ffmpeg: ffmpegFirst,
      ffprobe: ffprobeFirst,
      ytdlp: ytdlpFirst,
    },
    layout: {
      node: 'node/node.exe',
      server: 'server/index.mjs',
      dist: 'dist/index.html',
      tools: 'tools/bin',
    },
    sizes: {
      runtimeBytes: 0,
    },
  };
  manifest.sizes.runtimeBytes = dirSize(RUNTIME);
  fs.writeFileSync(path.join(RUNTIME, 'runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const total = manifest.sizes.runtimeBytes;
  say(`runtime assembled at ${RUNTIME} (${mb(total)}) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (!hasDist) say('NOTE: runtime/dist contains a compile-only placeholder. Re-run after `npm run build` for the real app.');
}

main();
