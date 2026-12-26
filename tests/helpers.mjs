import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGalaxyServer } from '../server/index.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'manifest.json'), 'utf8'));
export const FIXTURES = MANIFEST.fixtures;
export const FIXTURE_DIR = path.join(ROOT, 'fixtures', 'music');
export const fixturePath = (index) => path.join(ROOT, FIXTURES[index].path);

export function tempDir(prefix = 'galaxy-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function startTestServer(options = {}) {
  const dataDir = options.dataDir || tempDir();
  const app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0, ...options, dataDir });
  await app.start(0);
  return { app, dataDir, baseUrl: app.url };
}

export function apiClient(baseUrl) {
  const request = async (method, pathname, { body, raw, headers = {} } = {}) => {
    const init = { method, headers: { ...headers } };
    if (raw !== undefined) {
      init.body = raw;
      if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/octet-stream';
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(`${baseUrl}${pathname}`, init);
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, headers: response.headers, body: payload };
  };
  return {
    get: (p) => request('GET', p),
    post: (p, body) => request('POST', p, { body }),
    patch: (p, body) => request('PATCH', p, { body }),
    delete: (p) => request('DELETE', p),
    upload: (p, buffer) => request('POST', p, { raw: buffer }),
    raw: request,
  };
}

export const FAKE_YTDLP_SCRIPT = `
import fs from 'node:fs';
if (process.env.FAKE_YTDLP_FAIL === '1') {
  console.error('ERROR: [youtube] test: Video unavailable');
  process.exit(1);
}
const args = process.argv.slice(2);
if (!args.some((a) => a.startsWith('https://www.youtube.com/watch?v='))) {
  console.error('ERROR: unexpected arguments');
  process.exit(2);
}
const index = args.indexOf('-o');
const template = args[index + 1];
const base = template.replace(/\\.%\\(ext\\)s$/, '');
fs.copyFileSync(process.env.FAKE_YTDLP_SOURCE, base + '.mp3');
if (process.env.FAKE_YTDLP_RECORD) fs.writeFileSync(process.env.FAKE_YTDLP_RECORD, JSON.stringify(args));
`;

export function createFakeYtDlp(dir) {
  const scriptPath = path.join(dir, 'fake-yt-dlp.mjs');
  fs.writeFileSync(scriptPath, FAKE_YTDLP_SCRIPT);
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, 'fake-yt-dlp.cmd');
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    return cmdPath;
  }
  const shPath = path.join(dir, 'fake-yt-dlp');
  fs.writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
  return shPath;
}

export async function importFixtureSet(server, client, count = FIXTURES.length) {
  const created = await client.post('/api/imports', { sourceType: 'local', total: count });
  const id = created.body.id;
  const results = [];
  for (let i = 0; i < count; i += 1) {
    const name = FIXTURES[i].file;
    const result = await client.upload(`/api/imports/${id}/files?name=${encodeURIComponent(name)}`, fs.readFileSync(fixturePath(i)));
    results.push(result.body);
  }
  const finished = await client.post(`/api/imports/${id}/finish`, {});
  return { id, results, finished: finished.body };
}

export function findFixtureIndex(predicate) {
  return FIXTURES.findIndex(predicate);
}
