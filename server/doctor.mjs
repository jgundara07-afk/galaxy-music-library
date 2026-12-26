import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, platformDataDir } from './db.mjs';
import { resolveTool, toolReport } from './tools.mjs';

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

export const FPCalcHint =
  'Install Chromaprint: Windows: download fpcalc.exe from acoustid.org/chromaprint and put it in tools\\bin\\fpcalc.exe. macOS: brew install chromaprint. Linux: apt install libchromaprint-tools. Fingerprinting is optional; rules and official sources still run.';

export const ModelHint =
  'Start a local model server: install Ollama from ollama.com, run "ollama pull qwen2.5:7b-instruct", and keep it at http://127.0.0.1:11434. Or run a llama.cpp server with an OpenAI-compatible endpoint and set the URL and model in Settings. Research is optional; deterministic rules and official sources still run.';

export const CloudModelHint =
  'Set the OpenRouter key and model in Settings > Research. Cloud is optional and off by default. Local research needs no key.';

export const AcoustIdHint =
  'Optional. Get a free AcoustID application key at acoustid.org/new-app and set GALAXY_ACOUSTID_KEY before you start Galaxy. Metadata lookup still works without it.';

function fetchJsonWithTimeout(url, timeoutMs, fetchImpl = fetch) {
  return fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } }).then(async (response) => {
    if (!response.ok) return { ok: false, status: response.status };
    try {
      return { ok: true, status: response.status, body: await response.json() };
    } catch {
      return { ok: false, status: response.status };
    }
  });
}

/** Open-model readiness: local Ollama (/api/tags) / llama.cpp (/v1/models), or cloud key/model check. */
export async function researchStatus(store, options = {}) {
  const laneRaw = String(store.getSetting('researchLane', 'local') || 'local').trim().toLowerCase();
  const lane = laneRaw === 'off' ? 'none' : laneRaw;
  const endpoint = String(store.getSetting('researchEndpoint', 'http://127.0.0.1:11434') || '').trim();
  const model = String(store.getSetting('researchModel', '') || '').trim();
  const timeoutMs = options.timeoutMs ?? 1200;
  const fetchImpl = options.fetchImpl || fetch;
  const result = {
    lane,
    endpoint,
    found: false,
    kind: null,
    loopback: false,
    models: [],
    model,
    modelFound: false,
    error: null,
    hint: null,
    degraded: true,
  };
  if (lane === 'none') {
    result.error = 'No model lane is selected. Research is unavailable.';
    result.hint = ModelHint;
    return result;
  }
  if (lane === 'cloud') {
    const cloudKey = String(store.getSetting('researchCloudKey', '') || process.env.OPENROUTER_API_KEY || '').trim();
    const cloudModel = String(store.getSetting('researchCloudModel', 'qwen/qwen3-8b') || '').trim();
    result.kind = 'cloud';
    result.endpoint = 'OpenRouter';
    result.model = cloudModel;
    result.found = Boolean(cloudKey);
    result.modelFound = Boolean(cloudKey && cloudModel);
    result.degraded = !result.found || !result.modelFound;
    if (!cloudKey) result.error = 'Cloud lane is selected but no OpenRouter key is set.';
    else if (!cloudModel) result.error = 'Cloud lane needs a model name.';
    if (result.degraded) result.hint = CloudModelHint;
    return result;
  }
  if (lane !== 'local') {
    result.error = `Unknown research lane: ${lane}.`;
    result.hint = ModelHint;
    return result;
  }
  result.kind = 'local';
  result.loopback = isLoopbackEndpointForDoctor(endpoint);
  if (!/^https?:\/\//i.test(endpoint)) {
    result.error = 'The model endpoint is not a valid http URL.';
    result.hint = ModelHint;
    return result;
  }
  if (!result.loopback) {
    result.error = 'Local lane only allows a loopback endpoint on this PC (localhost, 127.0.0.1 or ::1). Use the cloud lane for remote endpoints.';
    result.hint = ModelHint;
    return result;
  }
  const base = endpoint.replace(/\/+$/, '');
  try {
    const ollama = await fetchJsonWithTimeout(`${base}/api/tags`, timeoutMs, fetchImpl);
    if (ollama.ok) {
      result.found = true;
      result.kind = 'ollama';
      result.models = Array.isArray(ollama.body?.models) ? ollama.body.models.map((entry) => String(entry.name || entry.model || '')).filter(Boolean) : [];
    } else {
      const openai = await fetchJsonWithTimeout(`${base}/v1/models`, timeoutMs, fetchImpl);
      if (openai.ok) {
        result.found = true;
        result.kind = 'openai';
        result.models = Array.isArray(openai.body?.data) ? openai.body.data.map((entry) => String(entry.id || '')).filter(Boolean) : [];
      } else {
        result.error = `The endpoint answered with HTTP ${openai.status}.`;
      }
    }
  } catch (error) {
    const code = error?.cause?.code || error?.code || error?.name || '';
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') result.error = `No answer within ${Math.round(timeoutMs / 100) / 10} s.`;
    else if (code === 'ECONNREFUSED') result.error = 'Connection refused. No local model server is listening on that address.';
    else result.error = `Not reachable (${code || 'network error'}).`;
  }
  result.modelFound = Boolean(result.found && model && result.models.includes(model));
  result.degraded = !result.found || !result.modelFound;
  if (!result.found) result.hint = ModelHint;
  else if (!result.modelFound) result.hint = model ? `The server is up, but model "${model}" is not listed. Run "ollama pull ${model}" or choose a listed model.` : `The server is up (${result.models.length} models). Set a model name in Settings, for example ${result.models[0] || 'qwen2.5:7b-instruct'}.`;
  return result;
}

function isLoopbackEndpointForDoctor(endpoint) {
  try {
    const url = new URL(String(endpoint || ''));
    if (!/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0:0:0:0:0:0:0:1';
  } catch {
    return false;
  }
}

/**
 * Read-only health report for the local install. Used by GET /api/doctor,
 * the Settings health panel, and `npm run doctor`. Optional tools and model
 * lanes report found or missing with an install hint; nothing here is required
 * for the core library and rules to run.
 */
export async function buildDoctorReport(store, options = {}) {
  const tools = toolReport();
  const toolEntries = {
    ffmpeg: { path: tools.ffmpeg, found: fs.existsSync(tools.ffmpeg), version: toolVersion(tools.ffmpeg, ['-version']) },
    ffprobe: { path: tools.ffprobe, found: fs.existsSync(tools.ffprobe), version: toolVersion(tools.ffprobe, ['-version']) },
    ytDlp: { path: tools.ytdlp, found: fs.existsSync(tools.ytdlp), version: toolVersion(tools.ytdlp, ['--version']) },
  };
  const fpcalcPath = resolveTool('fpcalc');
  const fpcalcFound = fs.existsSync(fpcalcPath);
  const fpcalc = {
    path: fpcalcPath,
    found: fpcalcFound,
    version: fpcalcFound ? toolVersion(fpcalcPath, ['-version']) : null,
    hint: fpcalcFound ? null : FPCalcHint,
  };
  const research = await researchStatus(store, { timeoutMs: options.modelTimeoutMs });
  const acoustidKey = String(process.env.GALAXY_ACOUSTID_KEY || store.getSetting('acoustidKey', '') || '').trim();
  const acoustid = {
    configured: Boolean(acoustidKey),
    source: process.env.GALAXY_ACOUSTID_KEY ? 'env' : acoustidKey ? 'settings' : null,
    hint: acoustidKey ? null : AcoustIdHint,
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
  const researchLaneLabel = research.lane === 'cloud' ? 'cloud' : research.lane === 'none' ? 'no model lane' : 'local';
  const researchModelLabel = research.model || 'no model chosen';
  const researchEndpointLabel = research.endpoint || 'no endpoint';
  const modes = [
    research.found && research.modelFound
      ? `Research: ${researchLaneLabel} model ready (${researchModelLabel} at ${researchEndpointLabel}).`
      : `Research: ${researchLaneLabel} lane unavailable (model ${researchModelLabel} at ${researchEndpointLabel}): ${research.error || 'no model chosen'}. Degraded: deterministic rules and official sources still run.`,
    fpcalcFound ? `Fingerprinting: fpcalc ready (${fpcalc.version || fpcalc.path}).` : 'Fingerprinting: off. Degraded: fpcalc is missing, so no Chromaprint fingerprint or AcoustID lookup.',
    acoustid.configured ? 'AcoustID lookup: key configured.' : 'AcoustID lookup: off. Optional; fingerprints still store without a key.',
  ];
  return {
    ok: Boolean(toolEntries.ffmpeg.found && toolEntries.ffprobe.found),
    app: 'Galaxy Music Library',
    version: options.version || '0.2.0',
    generatedAt: new Date().toISOString(),
    node: process.version,
    offline: Boolean(options.offline),
    schemaVersion: store.schemaVersion ? store.schemaVersion() : null,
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
    fpcalc,
    research,
    acoustid,
    miniPlayer: {
      routePreview: 'available at /mini-player (browser route against the local backend)',
      nativeShell: 'unproven: the Tauri shell is not compiled on Linux; needs Jatin on Windows',
      fallbackLabel: 'Linux preview · always-on-top, tray and global shortcuts blocked: needs Jatin on Windows',
    },
    modes,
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
  line('Schema', `v${report.schemaVersion}`);
  line('Node', report.node);
  line('Offline', report.offline ? 'yes (lookups disabled)' : 'no');
  line('Database', `${report.database.path} (${report.database.journalMode || 'unknown'} journal, busy_timeout ${report.database.busyTimeout ?? '?'} ms)`);
  line('Data folder', `${report.folders.data.path} ${report.folders.data.exists ? '[ok]' : '[missing]'}`);
  line('Library folder', `${report.folders.library.path} ${report.folders.library.exists ? '[ok]' : '[missing]'}`);
  for (const key of ['ffmpeg', 'ffprobe', 'ytDlp']) {
    const tool = report.tools[key];
    line(key, tool.found ? `${tool.path} (${tool.version || 'version unknown'})` : `not found (${tool.path})`);
  }
  line('fpcalc', report.fpcalc.found ? `${report.fpcalc.path} (${report.fpcalc.version || 'version unknown'})` : `not found. ${report.fpcalc.hint}`);
  if (report.research.found) {
    line('Model', `lane ${report.research.lane === 'cloud' ? 'cloud' : 'local'} / ${report.research.model || '(none chosen)'} ${report.research.modelFound ? 'ready' : 'not listed'} at ${report.research.endpoint} (${report.research.models.length} models: ${report.research.models.slice(0, 4).join(', ') || 'none'})`);
  } else {
    line('Model', `lane ${report.research.lane === 'none' ? 'no model lane' : report.research.lane} unavailable / model ${report.research.model || '(none chosen)'} at ${report.research.endpoint || '(no endpoint)'}. ${report.research.error || ''} ${report.research.hint || ''}`.trim());
  }
  if (report.miniPlayer) {
    line('Mini-player', `route preview ${report.miniPlayer.routePreview}; native shell ${report.miniPlayer.nativeShell}`);
  }
  line('AcoustID', report.acoustid.configured ? `key configured (${report.acoustid.source})` : `key not set. ${report.acoustid.hint}`);
  for (const mode of report.modes) process.stdout.write(`Mode           ${mode}\n`);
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
    const report = await buildDoctorReport(store, { offline: process.env.GALAXY_OFFLINE === '1' });
    if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else printReport(report);
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    store.close();
  }
}
