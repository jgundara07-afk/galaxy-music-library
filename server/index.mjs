import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { GalaxyStore, foldSearchText, platformDataDir } from './db.mjs';
import { collectLyrics } from './lyrics.mjs';
import { createYouTubePlaylistService } from './youtubePlaylist.mjs';
import { buildM3u8, importM3u8 } from './m3u.mjs';
import { AppError, toErrorPayload } from './errors.mjs';
import { Importer } from './importer.mjs';
import { MetadataService, saveTrackMetadata } from './metadata.mjs';
import { InboxWatcher, scanInbox } from './inbox.mjs';
import { searchRecordings, fetchCoverBytes } from './musicbrainz.mjs';
import { randomId, toolReport } from './tools.mjs';
import { safeUnlink } from './fsUtil.mjs';
import { buildDoctorReport } from './doctor.mjs';
import { enrichTrack, runEnrichmentBatch, enrichmentStatus, completenessForTrack } from './enrichment.mjs';
import { explainTrack, revertField, recordUserListEdit } from './provenance.mjs';
import { CREDIT_ROLES } from './db.mjs';
import { analyzeTrackQuality, analyzeTracks, LABEL_TEXT, SOURCE_CEILING_TEXT } from './quality.mjs';
import { checkUpgradeMatch, computeStorageBudget, computeUpgradeQueue, listReplacements, replaceTrackAsset, undoReplacement, wishlistCsv } from './upgrade.mjs';
import { researchInfo, runResearch, runResearchBatch } from './research.mjs';
import { addSearchWishlist, listSearchWishlist, searchRightsSafe } from './searchAdd.mjs';
import { buildDjQueue, computeTasteGraph, recordTasteFeedback, resetTasteFeedback } from './tasteGraph.mjs';
import crypto from 'node:crypto';
import { VaultWatcher, applyVaultMarkdown, generateVault, readVaultNote, syncVault, vaultStatus } from './vault.mjs';
import {
  buildMcpSnippets,
  createCommandBus,
  createLocalBackend,
  createMcpHandler,
  createMcpHttpServer,
  defaultClientConfigPath,
  mergeMcpConfig,
  mcpScriptPath,
  readRuntimeInfo,
  removeRuntimeInfo,
  writeRuntimeInfo,
} from './mcp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = '0.2.0';
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

/** Read-only summary of the last bounded live-source pass (counts and field names only, no lyrics). */
function livePassInfo() {
  try {
    const file = path.resolve(__dirname, '..', 'docs', 'EVAL-MOAT-SPRINT-LIVE.json');
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(data.entries) && data.entries.length > 0 ? data.entries : [data];
    const latest = entries[entries.length - 1];
    return {
      kind: latest.kind || 'fixture_tracks',
      date: latest.date || null,
      trackCount: latest.trackCount == null ? null : Number(latest.trackCount),
      endpoints: Array.isArray(latest.endpoints) ? latest.endpoints : [],
      outcome: latest.outcome || null,
      errors: Array.isArray(latest.errors) ? latest.errors.slice(0, 5) : [],
      liveMatches: Array.isArray(latest.matches) ? latest.matches.filter((match) => match.liveSourceProvenanceWritten).length : 0,
      reportPath: 'docs/EVAL-MOAT-SPRINT-LIVE.json',
    };
  } catch {
    return null;
  }
}

function liveEnrichmentStatus(store) {
  return { ...enrichmentStatus(store), livePass: livePassInfo() };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw new AppError('request_too_large', 'That request was too large.', { status: 413, recovery: 'Try again with a smaller request.' });
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new AppError('invalid_json', 'That request could not be read.', { recovery: 'Try again.' });
  }
}

function intParam(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError('invalid_id', `That ${name} could not be found.`, { status: 404, recovery: 'Go back and try again.' });
  }
  return n;
}

function sendEmpty(res, status = 204) {
  res.writeHead(status, { 'Cache-Control': 'no-store' });
  res.end();
}

function streamFileWithRange(req, res, filePath, contentType) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new AppError('file_missing', 'The audio file for this track could not be found.', {
      status: 404,
      recovery: 'The file may have been moved or deleted outside Galaxy Music Library. Remove the track or add the file again.',
    });
  }
  const size = stat.size;
  const range = req.headers.range;
  const baseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match || (match[1] === '' && match[2] === '')) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    let start;
    let end;
    if (match[1] === '') {
      const suffixLength = Number(match[2]);
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }
  res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function serveStatic(req, res, distDir, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendEmpty(res, 405);
    return;
  }
  if (!fs.existsSync(distDir)) {
    sendJson(res, 503, {
      error: {
        code: 'not_built',
        message: 'The app interface has not been built yet.',
        recovery: 'Run npm run build before starting the local server.',
      },
    });
    return;
  }
  let relative;
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    relative = '';
  }
  let filePath = path.resolve(distDir, relative || 'index.html');
  const distRoot = path.resolve(distDir);
  if (!filePath.startsWith(distRoot + path.sep) && filePath !== distRoot) {
    sendEmpty(res, 403);
    return;
  }
  let isSpaFallback = false;
  if (!relative || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    // Missing static assets return 404; app routes fall back to the shell.
    if (path.extname(relative) && relative !== 'index.html') {
      sendEmpty(res, 404);
      return;
    }
    filePath = path.join(distRoot, 'index.html');
    isSpaFallback = true;
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isSpaFallback || ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
  if (ext === '.html') headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
  const size = fs.statSync(filePath).size;
  headers['Content-Length'] = size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function defaultDistDir() {
  return path.resolve(__dirname, '..', 'dist');
}

export function createGalaxyServer(options = {}) {
  const dataDir = path.resolve(options.dataDir || platformDataDir());
  const apiOnly = Boolean(options.apiOnly);
  const distDir = path.resolve(options.distDir || defaultDistDir());
  const store = new GalaxyStore(dataDir);
  const importerOverrides = { ...(options.importerOverrides || {}) };
  if (options.offline) {
    importerOverrides.searchRecordings = async () => [];
    importerOverrides.fetchCoverBytes = async () => null;
  }
  const importer = new Importer(store, importerOverrides);
  const ytPlaylistOptions = { ...(options.youtubePlaylistOptions || {}) };
  const ytPlaylistFixture = Boolean(
    ytPlaylistOptions.fixture ?? (options.offline === true || process.env.GALAXY_OFFLINE === '1'),
  );
  const youtubePlaylist = createYouTubePlaylistService(store, importer, { fixture: ytPlaylistFixture, ...ytPlaylistOptions });
  const metadataService = new MetadataService(store, options.metadataOverrides || {});
  const inboxWatcher = new InboxWatcher(store, { offline: options.offline });
  const vaultWatcher = new VaultWatcher(store);
  const commandBus = createCommandBus();
  const mcpHandler = createMcpHandler({
    store,
    metadata: metadataService,
    backend: createLocalBackend(commandBus),
    offline: Boolean(options.offline),
    researchOptions: options.researchOptions || {},
  });
  const mcpHttpPort = options.mcpHttpPort !== undefined ? Number(options.mcpHttpPort) : Number(store.getSetting('mcpHttpPort', '4789')) || 4789;
  const mcpHttp = createMcpHttpServer({ mcp: mcpHandler, store, port: mcpHttpPort });
  let server = null;
  let boundPort = null;

  function requireMcpToken(req) {
    const expected = store.getMcpToken();
    const header = String(req.headers.authorization || '');
    const bearer = /^Bearer\s+(.+)$/i.exec(header);
    const given = bearer ? Buffer.from(bearer[1].trim(), 'utf8') : Buffer.alloc(0);
    const want = Buffer.from(expected, 'utf8');
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      throw new AppError('unauthorized', 'A valid Galaxy MCP token is required.', { status: 401, recovery: 'Use the token shown in Galaxy Settings → AI and MCP.' });
    }
  }

  const route = async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // Local-only guard: reject unexpected Host headers.
    const hostHeader = String(req.headers.host || '');
    const hostName = hostHeader.replace(/^\[|\](:\d+)?$/g, '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (hostHeader && !['127.0.0.1', 'localhost', '::1'].includes(hostName)) {
      sendJson(res, 403, { error: { code: 'forbidden_host', message: 'Requests are only accepted from this PC.', recovery: '' } });
      return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const origin = req.headers.origin;
      if (origin) {
        let originUrl;
        try {
          originUrl = new URL(origin);
        } catch {
          originUrl = null;
        }
        if (!originUrl || originUrl.host !== hostHeader) {
          sendJson(res, 403, { error: { code: 'forbidden_origin', message: 'That request came from another page.', recovery: '' } });
          return;
        }
      }
    }

    // ---------- media: covers ----------
    if (pathname.startsWith('/media/covers/') && (method === 'GET' || method === 'HEAD')) {
      const file = decodeURIComponent(pathname.slice('/media/covers/'.length));
      if (!file || file !== path.basename(file) || file.includes('..')) {
        sendEmpty(res, 404);
        return;
      }
      const filePath = path.join(store.coversDir, file);
      if (!fs.existsSync(filePath)) {
        sendEmpty(res, 404);
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'image/jpeg',
        'Content-Length': fs.statSync(filePath).size,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    // ---------- media: cover thumbnails ----------
    if (pathname.startsWith('/media/thumbs/') && (method === 'GET' || method === 'HEAD')) {
      const file = decodeURIComponent(pathname.slice('/media/thumbs/'.length));
      if (!file || file !== path.basename(file) || file.includes('..')) {
        sendEmpty(res, 404);
        return;
      }
      const filePath = path.join(store.thumbsDir, file);
      if (!fs.existsSync(filePath)) {
        sendEmpty(res, 404);
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'image/jpeg',
        'Content-Length': fs.statSync(filePath).size,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    // ---------- API ----------
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        app: 'Galaxy Music Library',
        version: APP_VERSION,
        dataDir: store.dataDir,
        offline: Boolean(options.offline),
        tools: Object.fromEntries(Object.entries(toolReport()).map(([key, value]) => [key, fs.existsSync(value)])),
      });
      return;
    }

    if (pathname === '/api/library' && method === 'GET') {
      sendJson(res, 200, store.listLibrary());
      return;
    }

    if (pathname === '/api/tools' && method === 'GET') {
      sendJson(res, 200, toolReport());
      return;
    }

    let match = null;

    // ---------- search (FTS5 including lyrics), smart views, history ----------
    if (pathname === '/api/search' && method === 'GET') {
      const q = (url.searchParams.get('q') || '').slice(0, 200);
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 200));
      const found = store.searchTracks(q, { limit });
      const tokens = foldSearchText(q).split(' ').filter(Boolean);
      const matchesAll = (haystack) => {
        if (tokens.length === 0) return false;
        const folded = ` ${foldSearchText(haystack)} `;
        return tokens.every((token) => folded.includes(token));
      };
      const library = store.listLibrary();
      const albums = library.albums.filter((album) => matchesAll(`${album.title} ${album.artist}`));
      const artists = library.artists.filter((artist) => matchesAll(artist.name));
      const playlists = library.playlists.filter((playlist) => matchesAll(`${playlist.name} ${playlist.description || ''}`));
      sendJson(res, 200, {
        query: q,
        match: found.match,
        tookMs: found.tookMs,
        total: found.total + albums.length + artists.length + playlists.length,
        tracks: found.tracks,
        trackTotal: found.total,
        snippets: found.snippets,
        albums,
        artists,
        playlists,
      });
      return;
    }
    if (pathname === '/api/smart-views' && method === 'GET') {
      sendJson(res, 200, store.getSmartViews());
      return;
    }
    if (pathname === '/api/history' && method === 'GET') {
      const days = Number(url.searchParams.get('days')) || 30;
      const limit = Number(url.searchParams.get('limit')) || 100;
      sendJson(res, 200, store.getHistory({ days, limit }));
      return;
    }

    // ---------- lyrics ----------
    match = /^\/api\/tracks\/(\d+)\/lyrics$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'track');
      const current = store.getTrackLyrics(id);
      if (!current) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
      if (!current.hasLyrics) {
        const collected = await collectLyrics(store, id, { offline: Boolean(options.offline), deps: options.lyricsOverrides || {} });
        sendJson(res, 200, { ...(collected || current), onlineBlocked: false });
        return;
      }
      sendJson(res, 200, { ...current, onlineBlocked: false });
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/lyrics\/resolve$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const result = await collectLyrics(store, id, {
        offline: Boolean(options.offline),
        online: Boolean(body.online),
        deps: options.lyricsOverrides || {},
      });
      if (!result) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
      sendJson(res, 200, result);
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/lyrics\/offset$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const current = store.getTrackLyrics(id);
      if (!current) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
      const target = body.offsetMs !== undefined ? Number(body.offsetMs) : current.offsetMs + Number(body.deltaMs || 0);
      store.setLyricsOffset(id, target);
      sendJson(res, 200, { ...store.getTrackLyrics(id), onlineBlocked: false });
      return;
    }

    // ---------- player: EQ presets, crossfade, ReplayGain ----------
    if (pathname === '/api/player' && method === 'GET') {
      sendJson(res, 200, store.getPlayerState());
      return;
    }
    if (pathname === '/api/player/session' && method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, store.savePlayerSession(body || {}));
      return;
    }
    if (pathname === '/api/player/command' && method === 'GET') {
      sendJson(res, 200, { command: commandBus.peek() });
      return;
    }
    if (pathname === '/api/player/command' && method === 'POST') {
      const body = await readJsonBody(req);
      const payload = { ...(body || {}), type: body?.type || 'control_playback' };
      const result = await commandBus.send(payload);
      sendJson(res, 200, { ok: true, result });
      return;
    }
    if (pathname === '/api/player/now-playing' && method === 'GET') {
      const report = commandBus.nowPlaying();
      const session = store.getPlayerSession();
      sendJson(res, 200, {
        report,
        session,
        source: report ? 'live' : 'saved-session',
        fresh: Boolean(report?.fresh),
      });
      return;
    }
    if (pathname === '/api/player/command/ack' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { ok: commandBus.ack(body || {}) });
      return;
    }
    if (pathname === '/api/player/report' && method === 'POST') {
      const body = await readJsonBody(req);
      commandBus.setReport(body || {});
      sendJson(res, 200, { ok: true });
      return;
    }

    // ---------- markdown vault ----------
    if (pathname === '/api/vault/status' && method === 'GET') {
      sendJson(res, 200, { ...vaultStatus(store), ...vaultWatcher.status(), settings: store.getSettings() });
      return;
    }
    if (pathname === '/api/vault/generate' && method === 'POST') {
      const report = generateVault(store);
      vaultWatcher.rememberReport({ syncedAt: report.generatedAt, scanned: report.tracks, applied: 0, unchanged: report.unchanged, rejected: 0, orphanCount: report.orphanCount });
      sendJson(res, 200, report);
      return;
    }
    if (pathname === '/api/vault/sync' && method === 'POST') {
      const report = syncVault(store, { transport: 'api' });
      vaultWatcher.rememberReport(report);
      sendJson(res, 200, report);
      return;
    }
    match = /^\/api\/vault\/notes\/(\d+)$/.exec(pathname);
    if (match && method === 'GET') {
      sendJson(res, 200, readVaultNote(store, intParam(match[1], 'track')));
      return;
    }
    if (match && method === 'PUT') {
      const body = await readJsonBody(req);
      const result = applyVaultMarkdown(store, intParam(match[1], 'track'), String(body.markdown_content ?? body.markdown ?? ''));
      store.addMcpAudit({ transport: 'api', tool: 'vault_note_write', permission: 'write', argsSummary: `track ${match[1]}`, result: result.changed ? 'applied' : 'unchanged', status: 'ok' });
      sendJson(res, 200, result);
      return;
    }

    // ---------- MCP settings, audit log, config merge, internal playback channel ----------
    if (pathname === '/api/mcp/status' && method === 'GET') {
      const httpStatus = mcpHttp.status();
      const settings = store.getSettings();
      sendJson(res, 200, {
        vaultDir: store.vaultDir,
        binaryPath: mcpScriptPath(),
        nodePath: process.execPath,
        http: httpStatus,
        token: store.getMcpToken(),
        writeEnabled: settings.mcpWriteEnabled,
        playbackEnabled: settings.mcpPlaybackEnabled,
        vaultWatcher: settings.vaultWatcher,
        vault: vaultStatus(store),
        snippets: buildMcpSnippets(store, httpStatus),
        audit: store.listMcpAudit(20),
      });
      return;
    }
    if (pathname === '/api/mcp/token/regenerate' && method === 'POST') {
      const token = store.regenerateMcpToken();
      sendJson(res, 200, { token });
      return;
    }
    if (pathname === '/api/mcp/audit' && method === 'GET') {
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
      sendJson(res, 200, { entries: store.listMcpAudit(limit) });
      return;
    }
    if (pathname === '/api/mcp/merge-config' && method === 'POST') {
      const body = await readJsonBody(req);
      const client = String(body.client || '');
      const targetPath = body.path ? String(body.path) : defaultClientConfigPath(client);
      const snippetEntry = buildMcpSnippets(store, mcpHttp.status()).stdio;
      sendJson(res, 200, mergeMcpConfig(targetPath, snippetEntry));
      return;
    }
    if (pathname === '/api/mcp/internal/command' && method === 'POST') {
      requireMcpToken(req);
      const body = await readJsonBody(req);
      const result = await commandBus.send(body || {});
      sendJson(res, 200, { ok: true, result });
      return;
    }
    if (pathname === '/api/mcp/internal/now-playing' && method === 'GET') {
      requireMcpToken(req);
      sendJson(res, 200, { report: commandBus.nowPlaying() });
      return;
    }
    if (pathname === '/api/player/settings' && method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, store.setPlayerSettings(body || {}));
      return;
    }
    if (pathname === '/api/player/eq' && method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, store.setEqState(body || {}));
      return;
    }
    if (pathname === '/api/player/eq/presets' && method === 'POST') {
      const body = await readJsonBody(req);
      const preset = store.saveEqPreset(body || {});
      const state = store.setEqState({ presetName: preset.name, preampDb: preset.preampDb, bands: preset.bands });
      sendJson(res, 201, { preset, state, presets: store.listEqPresets() });
      return;
    }
    match = /^\/api\/player\/eq\/presets\/(\d+)$/.exec(pathname);
    if (match && method === 'DELETE') {
      store.deleteEqPreset(intParam(match[1], 'preset'));
      sendJson(res, 200, store.getPlayerState());
      return;
    }

    if (pathname === '/api/doctor' && method === 'GET') {
              sendJson(res, 200, await buildDoctorReport(store, { version: APP_VERSION, offline: Boolean(options.offline), mcpHttp: mcpHttp.status() }));
      return;
    }

    // ---------- YouTube playlist import (fixture stub in proof mode) ----------
    if (pathname === '/api/youtube/playlists/expand' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await youtubePlaylist.expandPlaylist(body?.url));
      return;
    }
    if (pathname === '/api/youtube/playlists/imports' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { job: await youtubePlaylist.startJob(body || {}) });
      return;
    }
    if (pathname === '/api/youtube/playlists/imports/latest' && method === 'GET') {
      sendJson(res, 200, { job: youtubePlaylist.getJob() });
      return;
    }
    match = /^\/api\/youtube\/playlists\/imports\/([^/]+)$/.exec(pathname);
    if (match && method === 'GET') {
      const job = youtubePlaylist.getJob(decodeURIComponent(match[1]));
      if (!job) throw new AppError('playlist_job_not_found', 'That playlist import was not found.', { status: 404, recovery: 'Start a new playlist import.' });
      sendJson(res, 200, { job });
      return;
    }
    match = /^\/api\/youtube\/playlists\/imports\/([^/]+)\/(pause|resume|cancel)$/.exec(pathname);
    if (match && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const job = match[2] === 'pause' ? youtubePlaylist.pauseJob(id) : match[2] === 'resume' ? youtubePlaylist.resumeJob(id) : youtubePlaylist.cancelJob(id);
      sendJson(res, 200, { job });
      return;
    }

    // ---------- imports ----------
    if (pathname === '/api/imports' && method === 'POST') {
      const body = await readJsonBody(req);
      const total = Math.max(0, Math.min(5000, Number(body.total) || 0));
      const sourceType = ['local', 'youtube', 'mixed'].includes(body.sourceType) ? body.sourceType : 'mixed';
      sendJson(res, 201, store.createImport(sourceType, total));
      return;
    }

    match = /^\/api\/imports\/([^/]+)$/.exec(pathname);
    if (match && method === 'GET') {
      const row = store.getImport(decodeURIComponent(match[1]));
      if (!row) throw new AppError('import_not_found', 'That import could not be found.', { status: 404, recovery: 'Start a new import from Add music.' });
      sendJson(res, 200, row);
      return;
    }

    match = /^\/api\/imports\/([^/]+)\/files$/.exec(pathname);
    if (match && method === 'POST') {
      const importId = decodeURIComponent(match[1]);
      const importRow = store.getImport(importId);
      if (!importRow) throw new AppError('import_not_found', 'That import could not be found.', { status: 404, recovery: 'Start a new import from Add music.' });
      if (importRow.status !== 'running') {
        throw new AppError('import_closed', 'This import has already finished.', { status: 409, recovery: 'Start a new import from Add music.' });
      }
      const originalName = (url.searchParams.get('name') || 'upload.mp3').replace(/[\u0000-\u001f]/g, '').slice(0, 260);
      const ext = path.extname(originalName).toLowerCase();
      const safeExt = /^\.[a-z0-9]{1,6}$/.test(ext) ? ext : '.bin';
      const contentLength = Number(req.headers['content-length'] || 0);
      if (contentLength > MAX_UPLOAD_BYTES) {
        throw new AppError('file_too_large', 'This file is larger than 1 GB.', { status: 413, recovery: 'Choose a smaller audio file. Nothing was added for this file.' });
      }
      const tempPath = path.join(store.tmpDir, `upload-${randomId(8)}${safeExt}`);
      let received = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        received += chunk.length;
        if (received > MAX_UPLOAD_BYTES) {
          aborted = true;
          req.destroy();
        }
      });
      try {
        await pipeline(req, fs.createWriteStream(tempPath));
      } catch (error) {
        safeUnlink(tempPath);
        if (aborted) {
          throw new AppError('file_too_large', 'This file is larger than 1 GB.', { status: 413, recovery: 'Choose a smaller audio file. Nothing was added for this file.' });
        }
        throw error;
      }
      const result = await importer.importLocal(importId, tempPath, { originalName, temporary: true });
      sendJson(res, 200, result);
      return;
    }

    match = /^\/api\/imports\/([^/]+)\/paths$/.exec(pathname);
    if (match && method === 'POST') {
      const importId = decodeURIComponent(match[1]);
      const importRow = store.getImport(importId);
      if (!importRow) throw new AppError('import_not_found', 'That import could not be found.', { status: 404, recovery: 'Start a new import from Add music.' });
      if (importRow.status !== 'running') {
        throw new AppError('import_closed', 'This import has already finished.', { status: 409, recovery: 'Start a new import from Add music.' });
      }
      const body = await readJsonBody(req);
      const paths = Array.isArray(body.paths) ? body.paths.slice(0, 5000) : [];
      if (paths.length === 0) {
        throw new AppError('no_files', 'No files were included in that import.', { recovery: 'Choose at least one audio file and try again.' });
      }
      const results = [];
      for (const p of paths) {
        if (typeof p !== 'string' || !p.trim()) {
          results.push({ status: 'failed', originalName: String(p), error: { code: 'invalid_path', message: 'That file path could not be read.', recovery: 'Choose the file again.' } });
          store.recordImportOutcome(importId, { status: 'failed', needsReview: false });
          continue;
        }
        const full = path.resolve(p);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
          const result = {
            status: 'failed',
            originalName: path.basename(full),
            error: { code: 'file_not_found', message: 'This file could not be found.', recovery: 'It may have been moved, renamed, or on a drive that is not connected. Choose it again.' },
          };
          store.recordImportOutcome(importId, { status: 'failed', needsReview: false });
          results.push(result);
          continue;
        }
        results.push(await importer.importLocal(importId, full, { originalName: path.basename(full), temporary: false }));
      }
      sendJson(res, 200, { results });
      return;
    }

    match = /^\/api\/imports\/([^/]+)\/link$/.exec(pathname);
    if (match && method === 'POST') {
      const importId = decodeURIComponent(match[1]);
      const importRow = store.getImport(importId);
      if (!importRow) throw new AppError('import_not_found', 'That import could not be found.', { status: 404, recovery: 'Start a new import from Add music.' });
      if (importRow.status !== 'running') {
        throw new AppError('import_closed', 'This import has already finished.', { status: 409, recovery: 'Start a new import from Add music.' });
      }
      const body = await readJsonBody(req);
      const result = await importer.importLink(importId, body.url, body.confirmed === true);
      sendJson(res, 200, result);
      return;
    }

    match = /^\/api\/imports\/([^/]+)\/finish$/.exec(pathname);
    if (match && method === 'POST') {
      const importId = decodeURIComponent(match[1]);
      const row = store.getImport(importId);
      if (!row) throw new AppError('import_not_found', 'That import could not be found.', { status: 404, recovery: 'Start a new import from Add music.' });
      const body = await readJsonBody(req);
      let status;
      let error = null;
      if (body.cancelled === true) {
        status = 'cancelled';
        error = 'Stopped before every item was imported.';
      } else if (row.failed > 0 && row.imported === 0 && row.duplicates === 0) {
        status = 'failed';
        error = 'No items were imported.';
      } else if (row.failed > 0 || row.processed < row.total) {
        status = 'partial';
      } else {
        status = 'completed';
      }
      sendJson(res, 200, store.finishImport(importId, status, error));
      return;
    }

    // ---------- tracks & metadata ----------
    match = /^\/api\/tracks\/(\d+)\/metadata-extra$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'track');
      const extra = store.getMetadataExtra(id);
      if (!extra) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, { ...extra, completeness: completenessForTrack(store, id) });
      return;
    }

    // Lossless quality truth: local ffprobe + ffmpeg analysis. Never deletes, replaces or converts a file.
    match = /^\/api\/tracks\/(\d+)\/quality\/analyze$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      if (!store.getTrack(id)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      const quality = await analyzeTrackQuality(store, id, { dataDir: store.dataDir });
      sendJson(res, 200, { quality, extra: store.getMetadataExtra(id), track: store.getTrack(id), explain: explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }

    match = /^\/api\/quality\/labels$/.exec(pathname);
    if (match && method === 'GET') {
      sendJson(res, 200, { labels: LABEL_TEXT, sourceCeilings: SOURCE_CEILING_TEXT });
      return;
    }

    // Upgrade queue, wishlist export, careful replace flow and archive undo (Slice 3, spec 6.5).
    if (pathname === '/api/upgrade/queue' && method === 'GET') {
      sendJson(res, 200, computeUpgradeQueue(store));
      return;
    }
    // Rights-safe search and add (Slice 6 item 1). Add writes a wishlist entry only.
    if (pathname === '/api/search/add' && method === 'GET') {
      const title = url.searchParams.get('title') || '';
      const artist = url.searchParams.get('artist') || '';
      const result = await searchRightsSafe(store, { title, artist }, {
        ...(options.searchOptions || {}),
        offline: options.searchOptions?.offline ?? Boolean(options.offline),
      });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/search/wishlist' && method === 'GET') {
      const entries = listSearchWishlist(store);
      sendJson(res, 200, { entries, count: entries.length, downloadClaim: false, wishlistOnly: true });
      return;
    }
    if (pathname === '/api/search/wishlist' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = addSearchWishlist(store, body);
      sendJson(res, result.alreadyAdded ? 200 : 201, { ...result, downloadClaim: false, wishlistOnly: true });
      return;
    }
    if (pathname === '/api/upgrade/wishlist.csv' && method === 'GET') {
      const queue = computeUpgradeQueue(store);
      const csv = wishlistCsv(queue);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="galaxy-upgrade-wishlist.csv"',
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return;
    }
    if (pathname === '/api/storage/budget' && method === 'GET') {
      sendJson(res, 200, computeStorageBudget(store));
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/quality\/replace\/check$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const sourceTrackId = Number(body.sourceTrackId);
      if (!Number.isFinite(sourceTrackId) || sourceTrackId <= 0) {
        throw new AppError('source_required', 'Choose the imported file that should replace this track.', { recovery: 'Import the better file with Add music first, then choose it here.' });
      }
      const result = await checkUpgradeMatch(store, id, {
        sourceTrackId,
        acquisitionOrigin: body.acquisitionOrigin,
        acquisitionSource: body.acquisitionSource,
        actor: body.actor || 'local_user',
      });
      sendJson(res, 200, { ...result, extra: store.getMetadataExtra(id) });
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/quality\/replace$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const sourceTrackId = Number(body.sourceTrackId);
      if (!Number.isFinite(sourceTrackId) || sourceTrackId <= 0) {
        throw new AppError('source_required', 'Choose the imported file that should replace this track.', { recovery: 'Import the better file with Add music first, then choose it here.' });
      }
      const result = await replaceTrackAsset(store, id, {
        sourceTrackId,
        acquisitionOrigin: body.acquisitionOrigin,
        acquisitionSource: body.acquisitionSource,
        actor: body.actor || 'local_user',
        note: body.note || null,
      });
      sendJson(res, 200, {
        ...result,
        extra: store.getMetadataExtra(id),
        explain: store.getTrack(id) ? explainTrack(store, id) : null,
        completeness: store.getTrack(id) ? completenessForTrack(store, id) : null,
      });
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/quality\/replace\/undo$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const result = await undoReplacement(store, id, { actor: body.actor || 'local_user' });
      sendJson(res, 200, { ...result, extra: store.getMetadataExtra(id), explain: explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/quality\/replacements$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'track');
      if (!store.getTrack(id)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, listReplacements(store, id));
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/spectrogram$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'track');
      const extra = store.getMetadataExtra(id);
      if (!extra) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      const name = extra.quality?.spectrogramFile ? path.basename(String(extra.quality.spectrogramFile)) : null;
      const file = name ? path.join(store.dataDir, 'Spectrograms', name) : null;
      if (!file || !fs.existsSync(file)) throw new AppError('spectrogram_missing', 'No spectrogram thumbnail has been made for this track yet.', { status: 404, recovery: 'Run Analyze on this track first.' });
      const png = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'no-store' });
      res.end(png);
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/explain$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'track');
      if (!store.getTrack(id)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, { ...explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/provenance\/revert$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      if (!store.getTrack(id)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      const body = await readJsonBody(req);
      const result = revertField(store, id, String(body.field || ''));
      store.addMcpAudit({ transport: 'api', tool: 'revert_field', permission: 'write', argsSummary: `track ${id} field ${body.field}`, result: 'reverted', status: 'ok' });
      sendJson(res, 200, { ...result, track: store.getTrack(id), explain: explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/enrich$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      if (!store.getTrack(id)) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      const summary = await enrichTrack(store, id, { ...(options.enrichmentOptions || {}), offline: options.enrichmentOptions?.offline ?? Boolean(options.offline) });
      sendJson(res, 200, { ...summary, track: store.getTrack(id), extra: store.getMetadataExtra(id), explain: explainTrack(store, id) });
      return;
    }

    // Credits and samples: display and edit only, every user edit carries user-tier provenance.
    match = /^\/api\/tracks\/(\d+)\/(credits|samples)$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const field = match[2];
      const extra = store.getMetadataExtra(id);
      if (!extra) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404 });
      const body = await readJsonBody(req);
      let next;
      let note;
      if (field === 'credits') {
        const list = extra.credits.map((item) => ({ personName: item.personName, role: item.role, personMbid: item.personMbid }));
        const personName = String(body.personName || '').trim().slice(0, 200);
        const role = String(body.role || '').trim();
        if (!personName) throw new AppError('invalid_credit', 'Add a name for this credit.', { status: 400, recovery: 'Type the person or group name, then save.' });
        if (!CREDIT_ROLES.includes(role)) throw new AppError('invalid_role', 'Choose a valid credit role.', { status: 400, recovery: 'Pick one role from the list.' });
        const creditId = body.creditId == null ? null : Number(body.creditId);
        if (creditId != null) {
          const index = extra.credits.findIndex((item) => item.id === creditId);
          if (index < 0) throw new AppError('credit_not_found', 'That credit row is no longer there.', { status: 404 });
          list[index] = { personName, role, personMbid: extra.credits[index].personMbid };
          note = 'credit edited by user';
        } else {
          list.push({ personName, role, personMbid: null });
          note = 'credit added by user';
        }
        next = list;
      } else {
        const list = extra.samples.map((item) => ({ sampledTitle: item.sampledTitle, sampledArtist: item.sampledArtist, sampledYear: item.sampledYear }));
        const sampledTitle = String(body.sampledTitle || '').trim().slice(0, 240) || null;
        const sampledArtist = String(body.sampledArtist || '').trim().slice(0, 240) || null;
        if (!sampledTitle && !sampledArtist) throw new AppError('invalid_sample', 'Add a title or an artist for this sample.', { status: 400, recovery: 'Fill in the sampled title or the sampled artist, then save.' });
        let sampledYear = null;
        if (body.sampledYear !== null && body.sampledYear !== undefined && String(body.sampledYear).trim() !== '') {
          const year = Number(body.sampledYear);
          if (!Number.isInteger(year) || year < 1900 || year > 2100) throw new AppError('invalid_sample_year', 'Sample year must be a four-digit year between 1900 and 2100, or left blank.', { status: 400 });
          sampledYear = year;
        }
        const sampleId = body.sampleId == null ? null : Number(body.sampleId);
        if (sampleId != null) {
          const index = extra.samples.findIndex((item) => item.id === sampleId);
          if (index < 0) throw new AppError('sample_not_found', 'That sample row is no longer there.', { status: 404 });
          list[index] = { sampledTitle, sampledArtist, sampledYear };
          note = 'sample edited by user';
        } else {
          list.push({ sampledTitle, sampledArtist, sampledYear });
          note = 'sample added by user';
        }
        next = list;
      }
      const result = recordUserListEdit(store, id, field, next, { note, sourceName: 'Manual edit in Galaxy' });
      store.addMcpAudit({ transport: 'api', tool: `edit_${field}`, permission: 'write', argsSummary: `track ${id} ${field}`, result: 'applied', status: 'ok' });
      sendJson(res, 200, { ...result, track: store.getTrack(id), extra: store.getMetadataExtra(id), explain: explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/(credits|samples)\/(\d+)$/.exec(pathname);
    if (match && method === 'DELETE') {
      const id = intParam(match[1], 'track');
      const field = match[2];
      const rowId = intParam(match[3], 'row');
      const extra = store.getMetadataExtra(id);
      if (!extra) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404 });
      let next;
      if (field === 'credits') {
        if (!extra.credits.some((item) => item.id === rowId)) throw new AppError('credit_not_found', 'That credit row is no longer there.', { status: 404 });
        next = extra.credits.filter((item) => item.id !== rowId).map((item) => ({ personName: item.personName, role: item.role, personMbid: item.personMbid }));
      } else {
        if (!extra.samples.some((item) => item.id === rowId)) throw new AppError('sample_not_found', 'That sample row is no longer there.', { status: 404 });
        next = extra.samples.filter((item) => item.id !== rowId).map((item) => ({ sampledTitle: item.sampledTitle, sampledArtist: item.sampledArtist, sampledYear: item.sampledYear }));
      }
      const result = recordUserListEdit(store, id, field, next, { note: `${field === 'credits' ? 'credit' : 'sample'} removed by user`, sourceName: 'Manual edit in Galaxy' });
      store.addMcpAudit({ transport: 'api', tool: `remove_${field}`, permission: 'write', argsSummary: `track ${id} ${field} row ${rowId}`, result: 'applied', status: 'ok' });
      sendJson(res, 200, { ...result, track: store.getTrack(id), extra: store.getMetadataExtra(id), explain: explainTrack(store, id), completeness: completenessForTrack(store, id) });
      return;
    }

    if (pathname === '/api/enrichment/run' && method === 'POST') {
      const body = await readJsonBody(req);
      const summary = await runEnrichmentBatch(store, {
        ...(options.enrichmentOptions || {}),
        offline: options.enrichmentOptions?.offline ?? Boolean(options.offline),
        trackIds: Array.isArray(body.trackIds) ? body.trackIds : undefined,
        limit: body.limit,
        force: body.force === true,
      });
      sendJson(res, 200, { ...summary, status: liveEnrichmentStatus(store) });
      return;
    }

    if (pathname === '/api/enrichment/status' && method === 'GET') {
      sendJson(res, 200, liveEnrichmentStatus(store));
      return;
    }

    // ---------- open-model research (Slice 4) ----------
    if (pathname === '/api/research/status' && method === 'GET') {
      const info = await researchInfo(store, {
        timeoutMs: options.researchOptions?.timeoutMs,
        fetchImpl: options.researchOptions?.fetchImpl,
      });
      sendJson(res, 200, info);
      return;
    }
    if (pathname === '/api/research/batch' && method === 'POST') {
      const body = await readJsonBody(req);
      const report = await runResearchBatch(store, body.trackIds || [], {
        ...(options.researchOptions || {}),
        ...(body.fixture ? { fixture: true } : {}),
      });
      sendJson(res, 200, report);
      return;
    }
    match = /^\/api\/tracks\/(\d+)\/research$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const summary = await runResearch(store, id, {
        ...(options.researchOptions || {}),
        ...(body.fixture === true ? { fixtureTranscript: true } : {}),
      });
      if (!summary) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, summary);
      return;
    }

    match = /^\/api\/tracks\/(\d+)$/.exec(pathname);
    if (match && method === 'GET') {
      const track = store.getTrack(intParam(match[1], 'track'));
      if (!track) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, track);
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/audio$/.exec(pathname);
    if (match && (method === 'GET' || method === 'HEAD')) {
      const id = intParam(match[1], 'track');
      const file = store.getTrackFile(id);
      if (!file) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      if (parseInt(match[1], 10) !== Number(match[1])) {
        sendEmpty(res, 404);
        return;
      }
      const ext = path.extname(file.file_path).toLowerCase();
      streamFileWithRange(req, res, file.file_path, AUDIO_MIME[ext] || 'application/octet-stream');
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/metadata$/.exec(pathname);
    if (match && method === 'PATCH') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const track = await saveTrackMetadata(store, id, body, { ...(options.metadataOverrides || {}), service: metadataService });
      sendJson(res, 200, { track });
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/like$/.exec(pathname);
    if (match && method === 'PATCH') {
      const id = intParam(match[1], 'track');
      const body = await readJsonBody(req);
      const track = store.setLiked(id, body.liked === undefined ? true : Boolean(body.liked));
      sendJson(res, 200, { track });
      return;
    }

    // ---------- batch metadata edits, rollback, review queue ----------
    if (pathname === '/api/metadata/batch/preview' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, metadataService.previewBatch(body.trackIds, body.changes));
      return;
    }
    if (pathname === '/api/metadata/batch/apply' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await metadataService.applyBatch(body.trackIds, body.changes, { source: 'batch' });
      sendJson(res, 200, result);
      return;
    }
    if (pathname === '/api/metadata/batches' && method === 'GET') {
      sendJson(res, 200, { batches: store.listUndoBatches(12) });
      return;
    }
    match = /^\/api\/metadata\/batches\/([A-Za-z0-9_-]+)\/rollback$/.exec(pathname);
    if (match && method === 'POST') {
      const body = await readJsonBody(req);
      const trackId = body.trackId === undefined ? null : Number(body.trackId);
      sendJson(res, 200, metadataService.rollbackBatch(decodeURIComponent(match[1]), trackId));
      return;
    }
    if (pathname === '/api/reviews' && method === 'GET') {
      const status = ['pending', 'accepted', 'rejected', 'all'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'pending';
      sendJson(res, 200, { reviews: store.listReviews(status) });
      return;
    }
    if (pathname === '/api/reviews/accept-above' && method === 'POST') {
      const body = await readJsonBody(req);
      const threshold = Number.isFinite(Number(body.threshold)) ? Number(body.threshold) : 90;
      const pending = store.listReviews('pending').filter((review) => review.kind === 'import' && review.confidence > threshold);
      const results = [];
      for (const review of pending) {
        try {
          const result = await metadataService.acceptReview(review.id, null);
          results.push({ reviewId: review.id, trackId: review.trackId, ok: true, changed: result.changed });
        } catch (error) {
          results.push({ reviewId: review.id, trackId: review.trackId, ok: false, error: error.message || 'Could not apply this suggestion.' });
        }
      }
      sendJson(res, 200, { threshold, accepted: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), results });
      return;
    }
    match = /^\/api\/reviews\/(\d+)\/(accept|reject)$/.exec(pathname);
    if (match && method === 'POST') {
      const reviewId = intParam(match[1], 'review');
      if (match[2] === 'accept') {
        const body = await readJsonBody(req);
        const review = store.getReview(reviewId);
        if (!review) throw new AppError('review_not_found', 'That review item no longer exists.', { status: 404, recovery: 'Go back to the review queue.' });
        if (review.kind === 'duplicate' && Object.keys(body.fields || {}).length === 0) {
          // "Keep both" for a possible duplicate: no fields change, just resolve the flag.
          store.resolveReview(reviewId, 'accepted', {});
          sendJson(res, 200, { review: store.getReview(reviewId), changed: false });
          return;
        }
        const result = await metadataService.acceptReview(reviewId, body.fields || null);
        sendJson(res, 200, { review: store.getReview(reviewId), changed: result.changed, track: result.track });
      } else {
        sendJson(res, 200, { review: metadataService.rejectReview(reviewId) });
      }
      return;
    }

    // ---------- inbox ----------
    if (pathname === '/api/inbox/status' && method === 'GET') {
      sendJson(res, 200, {
        ...inboxWatcher.status(),
        watchedFolders: store.listWatchedFolders(),
        ignoredFolders: ['Temporary', 'Covers', 'Vault', 'Backups'],
      });
      return;
    }
    if (pathname === '/api/inbox/scan' && method === 'POST') {
      const body = await readJsonBody(req);
      const report = await scanInbox(store, {
        dryRun: Boolean(body.dryRun),
        offline: Boolean(options.offline),
        deps: options.inboxOverrides || {},
      });
      if (!body.dryRun) inboxWatcher.rememberReport(report);
      sendJson(res, 200, report);
      return;
    }

    match = /^\/api\/tracks\/(\d+)\/metadata\/suggestions$/.exec(pathname);
    if (match && method === 'GET') {
      const title = (url.searchParams.get('title') || '').trim();
      const artist = (url.searchParams.get('artist') || '').trim();
      const album = (url.searchParams.get('album') || '').trim();
      if (!title) {
        sendJson(res, 200, { candidates: [] });
        return;
      }
      const candidates = await importer.deps.searchRecordings({ title, artist, album });
      sendJson(res, 200, { candidates });
      return;
    }

    match = /^\/api\/tracks\/(\d+)$/.exec(pathname);
    if (match && method === 'DELETE') {
      const id = intParam(match[1], 'track');
      const file = store.getTrackFile(id);
      if (!file) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      try {
        if (fs.existsSync(file.file_path)) fs.unlinkSync(file.file_path);
      } catch (error) {
        if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
          throw new AppError('file_in_use', 'The audio file is open in another app.', {
            status: 409,
            recovery: 'Stop playback, close any app using the file, then try removing it again.',
          });
        }
        throw error;
      }
      const removed = store.deleteTrack(id);
      if (removed?.cover_file && !store.isCoverReferenced(removed.cover_file)) {
        safeUnlink(path.join(store.coversDir, removed.cover_file));
      }
      // Remove now-empty folders inside the library, but never the library root.
      try {
        let dir = path.dirname(file.file_path);
        while (dir.startsWith(store.libraryDir + path.sep) && fs.readdirSync(dir).length === 0) {
          fs.rmdirSync(dir);
          dir = path.dirname(dir);
        }
      } catch {
        // non-critical cleanup
      }
      sendJson(res, 200, { removed: true, id });
      return;
    }

    if (pathname === '/api/metadata/cover' && method === 'POST') {
      const body = await readJsonBody(req);
      let coverUrl;
      try {
        coverUrl = new URL(String(body.url || ''));
      } catch {
        coverUrl = null;
      }
      if (!coverUrl || coverUrl.protocol !== 'https:' || coverUrl.hostname !== 'coverartarchive.org' || !coverUrl.pathname.startsWith('/release-group/')) {
        throw new AppError('cover_url_not_allowed', 'That cover link is not from Cover Art Archive.', { recovery: 'Pick another match or choose a cover image from this PC.' });
      }
      const fetched = await importer.deps.fetchCoverBytes(coverUrl.toString());
      if (!fetched?.buffer?.length) {
        throw new AppError('cover_not_found', 'No cover was found for that match.', { status: 404, recovery: 'Choose a cover image from this PC, or pick another match.' });
      }
      sendJson(res, 200, { dataBase64: fetched.buffer.toString('base64'), mime: fetched.contentType || 'image/jpeg' });
      return;
    }

    // ---------- playlists ----------
    if (pathname === '/api/playlists' && method === 'GET') {
      sendJson(res, 200, store.listPlaylists());
      return;
    }
    if (pathname === '/api/playlists/import-m3u8' && method === 'POST') {
      const body = await readJsonBody(req);
      if (typeof body.content !== 'string' || body.content.length === 0) {
        throw new AppError('empty_m3u8', 'This file has no track entries.', { status: 400, recovery: 'Choose an .m3u8 file that lists track paths.' });
      }
      if (Buffer.byteLength(body.content, 'utf8') > 1024 * 1024) {
        throw new AppError('m3u8_too_large', 'That playlist file is too large.', { status: 413, recovery: 'Use an .m3u8 file smaller than 1 MB.' });
      }
      const result = importM3u8(store, body.content, typeof body.name === 'string' ? body.name : '');
      sendJson(res, 201, result);
      return;
    }
    match = /^\/api\/playlists\/(\d+)\/export\.m3u8$/.exec(pathname);
    if (match && method === 'GET') {
      const id = intParam(match[1], 'playlist');
      const bundle = store.getPlaylistEntries(id);
      if (!bundle) throw new AppError('playlist_not_found', 'That playlist no longer exists.', { status: 404, recovery: 'Go back to your playlists.' });
      const text = buildM3u8(bundle.playlist, bundle.entries, store.libraryDir);
      const asciiName = (bundle.playlist.name.replace(/[^a-zA-Z0-9._ -]+/g, '').trim().slice(0, 60) || 'playlist') + '.m3u8';
      res.writeHead(200, {
        'Content-Type': 'audio/x-mpegurl; charset=utf-8',
        'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(`${bundle.playlist.name}.m3u8`)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(text);
      return;
    }
    if (pathname === '/api/playlists' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, store.createPlaylist(body.name, body.description || ''));
      return;
    }
    match = /^\/api\/playlists\/(\d+)$/.exec(pathname);
    if (match) {
      const id = intParam(match[1], 'playlist');
      if (method === 'GET') {
        const playlist = store.getPlaylist(id);
        if (!playlist) throw new AppError('playlist_not_found', 'That playlist no longer exists.', { status: 404, recovery: 'Go back to your playlists.' });
        sendJson(res, 200, playlist);
        return;
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const playlist = store.updatePlaylist(id, { name: body.name, description: body.description });
        if (!playlist) throw new AppError('playlist_not_found', 'That playlist no longer exists.', { status: 404, recovery: 'Go back to your playlists.' });
        sendJson(res, 200, playlist);
        return;
      }
      if (method === 'DELETE') {
        const deleted = store.deletePlaylist(id);
        if (!deleted) throw new AppError('playlist_not_found', 'That playlist no longer exists.', { status: 404, recovery: 'Go back to your playlists.' });
        sendJson(res, 200, { deleted: true, id });
        return;
      }
    }
    match = /^\/api\/playlists\/(\d+)\/tracks$/.exec(pathname);
    if (match && method === 'POST') {
      const id = intParam(match[1], 'playlist');
      const body = await readJsonBody(req);
      const trackId = Number(body.trackId);
      if (!Number.isInteger(trackId) || trackId <= 0) throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      sendJson(res, 200, store.addTrackToPlaylist(id, trackId));
      return;
    }
    match = /^\/api\/playlists\/(\d+)\/tracks\/(\d+)$/.exec(pathname);
    if (match && method === 'DELETE') {
      const id = intParam(match[1], 'playlist');
      const trackId = intParam(match[2], 'track');
      sendJson(res, 200, store.removeTrackFromPlaylist(id, trackId));
      return;
    }
    match = /^\/api\/playlists\/(\d+)\/tracks\/(\d+)\/move$/.exec(pathname);
    if (match && method === 'PATCH') {
      const id = intParam(match[1], 'playlist');
      const trackId = intParam(match[2], 'track');
      const body = await readJsonBody(req);
      if (!['up', 'down'].includes(body.direction)) {
        throw new AppError('invalid_direction', 'That move could not be understood.', { recovery: 'Try moving the track again.' });
      }
      sendJson(res, 200, store.moveTrackInPlaylist(id, trackId, body.direction));
      return;
    }

    // ---------- taste graph and local DJ lite (Slice 6 item 5) ----------
    if (pathname === '/api/taste/graph' && method === 'GET') {
      sendJson(res, 200, computeTasteGraph(store));
      return;
    }
    if (pathname === '/api/taste/dj' && method === 'GET') {
      const currentTrackId = url.searchParams.get('currentTrackId');
      sendJson(res, 200, buildDjQueue(store, { currentTrackId: currentTrackId ? Number(currentTrackId) : null }));
      return;
    }
    if (pathname === '/api/taste/feedback' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = recordTasteFeedback(store, body);
      sendJson(res, 200, { ...result, graph: computeTasteGraph(store), dj: buildDjQueue(store, { currentTrackId: body.currentTrackId || null }) });
      return;
    }
    if (pathname === '/api/taste/feedback/reset' && method === 'POST') {
      const result = resetTasteFeedback(store);
      sendJson(res, 200, { ...result, graph: computeTasteGraph(store), dj: buildDjQueue(store) });
      return;
    }

    // ---------- plays & stats ----------
    if (pathname === '/api/plays' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 200, store.recordPlay(body));
      return;
    }
    if (pathname === '/api/stats' && method === 'GET') {
      sendJson(res, 200, store.getStats());
      return;
    }
    if (pathname === '/api/stats' && method === 'DELETE') {
      sendJson(res, 200, { cleared: store.clearPlays() });
      return;
    }

    // ---------- settings & backup ----------
    if (pathname === '/api/settings' && method === 'GET') {
      sendJson(res, 200, { ...store.getSettings(), version: APP_VERSION });
      return;
    }
    if (pathname === '/api/settings' && method === 'PATCH') {
      const body = await readJsonBody(req);
      if (body.convertToMp3 !== undefined) store.setSetting('convertToMp3', body.convertToMp3 ? '1' : '0');
      if (body.autoFixThreshold !== undefined) {
        const threshold = Number(body.autoFixThreshold);
        if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100) {
          throw new AppError('invalid_threshold', 'Auto-apply threshold must be between 50 and 100.', { recovery: 'Choose a number between 50 and 100.' });
        }
        store.setSetting('autoFixThreshold', String(Math.round(threshold)));
      }
      if (body.inboxDir !== undefined) {
        const nextInbox = String(body.inboxDir || '').trim();
        if (!nextInbox || !path.isAbsolute(nextInbox)) {
          throw new AppError('invalid_folder', 'Enter a full folder path for the inbox.', { recovery: 'Enter a full folder path such as C:\\Music\\Inbox.' });
        }
        store.setSetting('inboxDir', path.resolve(nextInbox));
        fs.mkdirSync(store.inboxDir, { recursive: true });
        store.upsertWatchedFolder(store.inboxDir, 'inbox', store.getSetting('inboxWatcher', '0') === '1');
      }
      if (body.inboxWatcher !== undefined) {
        store.setSetting('inboxWatcher', body.inboxWatcher ? '1' : '0');
        store.upsertWatchedFolder(store.inboxDir, 'inbox', Boolean(body.inboxWatcher));
      }
      if (body.inboxDir !== undefined || body.inboxWatcher !== undefined) inboxWatcher.start();
      if (body.vaultDir !== undefined) {
        const nextVault = String(body.vaultDir || '').trim();
        if (!nextVault || !path.isAbsolute(nextVault)) {
          throw new AppError('invalid_folder', 'Enter a full folder path for the vault.', { recovery: 'Enter a full folder path such as C:\\Music\\Galaxy Vault.' });
        }
        store.setSetting('vaultDir', path.resolve(nextVault));
        fs.mkdirSync(store.vaultDir, { recursive: true });
      }
      if (body.vaultWatcher !== undefined) store.setSetting('vaultWatcher', body.vaultWatcher ? '1' : '0');
      if (body.vaultDir !== undefined || body.vaultWatcher !== undefined) vaultWatcher.start();
      if (body.storageBudgetGb !== undefined) {
        const budget = Number(body.storageBudgetGb);
        if (!Number.isFinite(budget) || budget < 0 || budget > 100000) {
          throw new AppError('invalid_budget', 'Enter a warning budget of 0 or more GB.', { recovery: 'Type a number of GB, for example 250. Use 0 to turn the warning off.' });
        }
        store.setSetting('storageBudgetGb', String(Math.round(budget * 1000) / 1000));
      }
      if (body.mcpWriteEnabled !== undefined) store.setSetting('mcpWriteEnabled', body.mcpWriteEnabled ? '1' : '0');
      if (body.mcpPlaybackEnabled !== undefined) store.setSetting('mcpPlaybackEnabled', body.mcpPlaybackEnabled ? '1' : '0');
      if (body.researchLane !== undefined) {
        const lane = String(body.researchLane || '').trim().toLowerCase();
        const normalized = lane === 'off' ? 'none' : lane;
        if (!['local', 'cloud', 'none'].includes(normalized)) {
          throw new AppError('invalid_research_lane', 'Research lane must be local, cloud or none.', { recovery: 'Choose local model, OpenRouter cloud or no model.' });
        }
        store.setSetting('researchLane', normalized);
      }
      if (body.researchEndpoint !== undefined) {
        const endpoint = String(body.researchEndpoint || '').trim();
        if (!/^https?:\/\/[^\s]+$/i.test(endpoint)) {
          throw new AppError('invalid_research_endpoint', 'Enter a full http or https endpoint URL for the local model.', { recovery: 'For example http://127.0.0.1:11434.' });
        }
        store.setSetting('researchEndpoint', endpoint);
      }
      if (body.researchModel !== undefined) {
        const model = String(body.researchModel || '').trim();
        if (model.length > 200) throw new AppError('invalid_research_model', 'The model name is too long.', { recovery: 'Use a model name from the server, for example qwen2.5:7b-instruct.' });
        store.setSetting('researchModel', model);
      }
      if (body.researchCloudModel !== undefined) {
        const model = String(body.researchCloudModel || '').trim();
        if (!model || model.length > 200) throw new AppError('invalid_research_model', 'Enter a cloud model name.', { recovery: 'For example qwen/qwen3-8b.' });
        store.setSetting('researchCloudModel', model);
      }
      if (body.researchCloudKey !== undefined) {
        const key = String(body.researchCloudKey || '').trim();
        if (key) {
          if (key.length > 400) throw new AppError('invalid_research_key', 'The OpenRouter key is too long.', { recovery: 'Paste the key from OpenRouter again.' });
          store.setSetting('researchCloudKey', key);
        } else if (body.researchCloudKeyClear === true) {
          store.setSetting('researchCloudKey', '');
        }
      }
      if (body.researchCloudEndpoint !== undefined) {
        const endpoint = String(body.researchCloudEndpoint || '').trim();
        if (!/^https?:\/\/[^\s]+$/i.test(endpoint)) throw new AppError('invalid_research_endpoint', 'Enter a full http or https cloud endpoint URL.', { recovery: 'Use https://openrouter.ai/api/v1.' });
        store.setSetting('researchCloudEndpoint', endpoint);
      }
      for (const [key, label] of [['researchTrackCapCents', 'per-track'], ['researchBatchCapCents', 'batch']]) {
        if (body[key] !== undefined) {
          const value = Number(body[key]);
          if (!Number.isFinite(value) || value < 0 || value > 10000) {
            throw new AppError('invalid_cost_cap', `Enter a ${label} cost cap of 0 or more cents.`, { recovery: 'Use a number of cents, for example 10. Use 0 to block cloud requests.' });
          }
          store.setSetting(key, String(Math.round(value * 1000) / 1000));
        }
      }
      sendJson(res, 200, { ...store.getSettings(), version: APP_VERSION });
      return;
    }
    if (pathname === '/api/settings/library-folder' && method === 'POST') {
      const body = await readJsonBody(req);
      const nextPath = String(body.path || '').trim();
      try {
        const result = store.relocateLibrary(nextPath);
        sendJson(res, 200, { ...store.getSettings(), ...result, version: APP_VERSION });
      } catch (error) {
        if (error.code === 'invalid_folder') {
          throw new AppError('invalid_folder', error.message, { recovery: 'Enter a full folder path such as C:\\Music\\Galaxy Library.' });
        }
        if (error.code === 'folder_in_use') {
          throw new AppError('folder_in_use', error.message, { status: 409, recovery: 'Choose an empty folder, or move the existing files out first.' });
        }
        if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
          throw new AppError('folder_busy', 'One of the music files is open in another app, so the library could not be moved.', {
            status: 409,
            recovery: 'Close apps using your music files, then try again. Nothing was moved.',
          });
        }
        throw error;
      }
      return;
    }
    if (pathname === '/api/system/open-folder' && method === 'POST') {
      const body = await readJsonBody(req);
      const target = body.target === 'data' ? store.dataDir : store.libraryDir;
      fs.mkdirSync(target, { recursive: true });
      try {
        const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
        const child = spawn(command, [target], { detached: true, stdio: 'ignore', windowsHide: false });
        child.unref();
      } catch {
        throw new AppError('open_failed', 'The folder could not be opened.', { status: 500, recovery: `Open this folder yourself: ${target}` });
      }
      sendJson(res, 200, { opened: true, path: target });
      return;
    }
    if (pathname === '/api/backup' && method === 'GET') {
      const backup = store.exportBackup();
      const stamp = new Date().toISOString().slice(0, 10);
      const body = JSON.stringify(backup, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Content-Disposition': `attachment; filename="galaxy-music-backup-${stamp}.json"`,
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (pathname.startsWith('/api/')) {
      throw new AppError('not_found', 'That request is not available.', { status: 404, recovery: '' });
    }

    if (apiOnly) {
      sendEmpty(res, 404);
      return;
    }
    serveStatic(req, res, distDir, pathname);
  };

  return {
    store,
    importer,
    get port() {
      return boundPort;
    },
    get url() {
      return boundPort ? `http://127.0.0.1:${boundPort}` : null;
    },
    metadata: metadataService,
    inboxWatcher,
    vaultWatcher,
    commandBus,
    mcpHttp,
    async start(port = options.port ?? 4317) {
      server = http.createServer((req, res) => {
        route(req, res).catch((error) => {
          const payload = toErrorPayload(error);
          if (res.headersSent) {
            try {
              res.destroy();
            } catch {
              // ignore
            }
            return;
          }
          // Drain unread request bodies so keep-alive connections stay healthy.
          req.resume();
          sendJson(res, payload.status, payload.body);
        });
      });
      server.keepAliveTimeout = 5000;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      boundPort = server.address().port;
      store.getMcpToken();
      if (!options.disableInboxWatcher) inboxWatcher.start();
      vaultWatcher.start();
      if (options.mcpHttp !== false) await mcpHttp.start();
      writeRuntimeInfo(store.dataDir, { port: boundPort });
      return boundPort;
    },
    async close() {
      inboxWatcher.stop();
      vaultWatcher.stop();
      commandBus.close();
      await mcpHttp.close();
      removeRuntimeInfo(store.dataDir, boundPort);
      if (server) {
        const closing = server;
        server = null;
        boundPort = null;
        await new Promise((resolve) => {
          closing.close(() => resolve());
          // Audio streams can stay open in a paused browser tab. End them so
          // shutdown (and the restart-persistence test) never waits forever.
          if (typeof closing.closeAllConnections === 'function') closing.closeAllConnections();
        });
      }
      store.close();
    },
  };
}

function parsePortArg(argv) {
  const idx = argv.indexOf('--port');
  if (idx >= 0 && argv[idx + 1] !== undefined) return Number(argv[idx + 1]);
  if (process.env.GALAXY_PORT !== undefined) return Number(process.env.GALAXY_PORT);
  return 4317;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  const apiOnly = argv.includes('--api-only');
  const port = parsePortArg(argv);
  const app = createGalaxyServer({ apiOnly, port: Number.isFinite(port) ? port : 4317 });
  app
    .start(Number.isFinite(port) ? port : 4317)
    .then((bound) => {
      process.stdout.write(`GALAXY_READY ${bound}\n`);
      if (apiOnly) process.stdout.write(`Galaxy API listening on http://127.0.0.1:${bound}\n`);
      else process.stdout.write(`Galaxy Music Library running at http://127.0.0.1:${bound}\n`);
    })
    .catch((error) => {
      process.stderr.write(`Galaxy failed to start: ${error.stack || error.message}\n`);
      process.exit(1);
    });
  const shutdown = async () => {
    try {
      await app.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);
}
