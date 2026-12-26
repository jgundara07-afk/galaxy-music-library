import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, platformDataDir } from './db.mjs';
import { toolReport } from './tools.mjs';

function toolVersion(command, args) {
  if (!command || !fs.existsSync(command)) return null;
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const line = String(result.stdout || result.stderr || '').split('\n')[0].trim();
    return line ? line.slice(0, 120) : null;
  } catch {
    return null;
  }
}

function dirStatus(dir) {
  return { path: dir, exists: fs.existsSync(dir) };
}

/**
 * Read-only health report for the local install. Used by GET /api/doctor,
 * the Settings health panel, and `npm run doctor`.
 */
export function buildDoctorReport(store, options = {}) {
  const tools = toolReport();
  const toolEntries = {
    ffmpeg: { path: tools.ffmpeg, found: fs.existsSync(tools.ffmpeg), version: toolVersion(tools.ffmpeg, ['-version']) },
    ffprobe: { path: tools.ffprobe, found: fs.existsSync(tools.ffprobe), version: toolVersion(tools.ffprobe, ['-version']) },
    ytDlp: { path: tools.ytdlp, found: fs.existsSync(tools.ytdlp), version: toolVersion(tools.ytdlp, ['--version']) },
  };
  let journalMode = null;
  try {
    journalMode = String(store.db.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
  } catch {
    journalMode = null;
  }
  let busyTimeout = null;
  try {
    busyTimeout = Number(store.db.prepare('PRAGMA busy_timeout').get()?.timeout ?? 0);
  } catch {
    busyTimeout = null;
  }
  return {
    ok: Boolean(toolEntries.ffmpeg.found && toolEntries.ffprobe.found),
    app: 'Galaxy Music Library',
    version: options.version || '0.1.0',
    generatedAt: new Date().toISOString(),
    node: process.version,
    offline: Boolean(options.offline),
    convertToMp3: store.getSetting('convertToMp3', '0') === '1',
    database: {
      path: store.dbPath,
      exists: fs.existsSync(store.dbPath),
      journalMode,
      busyTimeout,
    },
    folders: {
      data: dirStatus(store.dataDir),
      library: dirStatus(store.libraryDir),
      covers: dirStatus(store.coversDir),
      inbox: dirStatus(path.join(store.dataDir, 'Inbox')),
      vault: dirStatus(store.vaultDir),
      backups: dirStatus(path.join(store.dataDir, 'Backups')),
    },
    tools: toolEntries,
    mcp: {
      stdio: path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-stdio.mjs'),
      http: options.mcpHttp?.running ? `${options.mcpHttp.url} (127.0.0.1 only, bearer token required)` : options.mcpHttp?.error || 'off',
      writeEnabled: store.getSetting('mcpWriteEnabled', '0') === '1',
      playbackEnabled: store.getSetting('mcpPlaybackEnabled', '0') === '1',
    },
  };
}

function printReport(report) {
  const line = (label, value) => process.stdout.write(`${label.padEnd(14)} ${value}\n`);
  line('Galaxy', `${report.app} ${report.version}`);
  line('Node', report.node);
  line('Offline', report.offline ? 'yes (lookups disabled)' : 'no');
  line('Database', `${report.database.path} (${report.database.journalMode || 'unknown'} journal, busy_timeout ${report.database.busyTimeout ?? '?'} ms)`);
  line('Data folder', `${report.folders.data.path} ${report.folders.data.exists ? '[ok]' : '[missing]'}`);
  line('Library folder', `${report.folders.library.path} ${report.folders.library.exists ? '[ok]' : '[missing]'}`);
  for (const key of ['ffmpeg', 'ffprobe', 'ytDlp']) {
    const tool = report.tools[key];
    line(key, tool.found ? `${tool.path} (${tool.version || 'version unknown'})` : `not found (${tool.path})`);
  }
  line('Conversion', report.convertToMp3 ? 'convert non-MP3 to MP3 (lossless is downgraded)' : 'preserve original formats');
  line('MCP', `stdio: ${report.mcp.stdio}; HTTP: ${report.mcp.http}`);
  process.stdout.write(report.ok ? 'Doctor: required tools found.\n' : 'Doctor: ffmpeg and ffprobe are required for import and playback analysis.\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const argv = process.argv.slice(2);
  const dataDir = process.env.GALAXY_DATA_DIR || platformDataDir();
  const store = new GalaxyStore(dataDir);
  try {
    const report = buildDoctorReport(store, { offline: process.env.GALAXY_OFFLINE === '1' });
    if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else printReport(report);
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    store.close();
  }
}
