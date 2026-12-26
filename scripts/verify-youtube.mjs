/**
 * Real-network check of the permitted YouTube link import.
 *
 * Runs the full product path (local server + real tools/bin/yt-dlp.exe +
 * ffmpeg/ffprobe + managed library) against one Creative Commons video the
 * user is permitted to save. A fresh data directory is used and removed
 * afterwards, so the check never touches the person's real library.
 *
 * Usage: node scripts/verify-youtube.mjs [youtube-url]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGalaxyServer } from '../server/index.mjs';
import { ROOT, apiClient, tempDir } from '../tests/helpers.mjs';

const url = process.argv[2] || 'https://www.youtube.com/watch?v=MrksAIpVSog';

// Make sure the real bundled yt-dlp is used rather than a stub from the shell.
delete process.env.GALAXY_YTDLP;
delete process.env.FAKE_YTDLP_SOURCE;
process.env.GALAXY_OFFLINE = '0';

const dataDir = tempDir('galaxy-youtube-real-');
const app = createGalaxyServer({ dataDir, port: 0, offline: false });
await app.start(0);
const api = apiClient(app.url);
let exitCode = 0;

try {
  console.log(`Testing real YouTube import on ${url}`);
  console.log(`Data directory: ${dataDir}`);
  const created = await api.post('/api/imports', { sourceType: 'youtube', total: 1 });
  assert.equal(created.status, 201);
  const importId = created.body.id;

  const started = Date.now();
  const result = await api.post(`/api/imports/${importId}/link`, { url, confirmed: true });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`POST /api/imports/${importId}/link -> HTTP ${result.status} after ${elapsed}s`);
  console.log(JSON.stringify(result.body, null, 2));

  const finished = await api.post(`/api/imports/${importId}/finish`, {});
  console.log(`finish -> status=${finished.body.status} imported=${finished.body.imported} failed=${finished.body.failed}`);

  if (result.status !== 200 || result.body.status !== 'imported') {
    console.error('\nRESULT: the real download did not complete (see details above).');
    exitCode = 2;
  } else {
    const track = result.body.track;
    assert.equal(track.sourceType, 'youtube');
    assert.ok(track.sourceUrl.startsWith('https://www.youtube.com/watch?v='));
    // Stream the imported audio back through the product API.
    const head = await fetch(`${app.url}/api/tracks/${track.id}/audio`, { headers: { Range: 'bytes=0-255' } });
    assert.equal(head.status, 206);
    const bytes = await head.arrayBuffer();
    assert.ok(bytes.byteLength > 0);
    await head.arrayBuffer();
    console.log('\nRESULT: real YouTube import succeeded.');
    console.log(`Track: ${track.title} / ${track.artist} / ${track.album || 'no album'}`);
    console.log(`Duration: ${Math.round(track.durationMs / 1000)}s, format ${track.format}, ${Math.round(track.sizeBytes / 1024)} KB, needsReview=${track.needsReview}`);
    console.log(`Stream check: HTTP 206, ${bytes.byteLength} bytes received`);
    const files = fs.existsSync(path.join(dataDir, 'Library'))
      ? fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).filter((name) => String(name).endsWith('.mp3'))
      : [];
    console.log(`Managed library files: ${files.length} (${files.map((name) => path.basename(String(name))).join(', ')})`);
  }
} catch (error) {
  console.error('\nYouTube check error:', error?.stack || error);
  exitCode = 1;
} finally {
  await app.close().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log(`\nProject tools dir: ${path.join(ROOT, 'tools', 'bin')}`);
  process.exit(exitCode);
}
