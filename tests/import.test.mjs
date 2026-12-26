import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GalaxyStore } from '../server/db.mjs';
import { Importer } from '../server/importer.mjs';
import { AppError } from '../server/errors.mjs';
import {
  FIXTURES,
  FIXTURE_DIR,
  apiClient,
  createFakeYtDlp,
  fixturePath,
  importFixtureSet,
  startTestServer,
  tempDir,
} from './helpers.mjs';

test('imports ten local files, reports review flags, supports streaming, and dedupes by hash', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    const created = await api.post('/api/imports', { sourceType: 'local', total: FIXTURES.length });
    assert.equal(created.status, 201);
    const importId = created.body.id;

    // First file goes through the raw upload route (the browser's path).
    const first = await api.upload(
      `/api/imports/${importId}/files?name=${encodeURIComponent(FIXTURES[0].file)}`,
      fs.readFileSync(fixturePath(0)),
    );
    assert.equal(first.status, 200);
    assert.equal(first.body.status, 'imported');
    assert.equal(first.body.track.title, 'First Light');
    assert.equal(first.body.track.needsReview, false);
    assert.ok(first.body.track.metadataConfidence > 90);

    // The rest go through the local-path route.
    const paths = FIXTURES.slice(1).map((_, index) => fixturePath(index + 1));
    const rest = await api.post(`/api/imports/${importId}/paths`, { paths });
    assert.equal(rest.status, 200);
    assert.equal(rest.body.results.length, 9);
    assert.ok(rest.body.results.every((r) => r.status === 'imported'));

    const finished = await api.post(`/api/imports/${importId}/finish`, {});
    assert.equal(finished.body.status, 'completed');
    assert.equal(finished.body.imported, 10);
    assert.equal(finished.body.duplicates, 0);
    assert.equal(finished.body.failed, 0);
    assert.equal(finished.body.needsReview, 2);
    assert.equal(finished.body.processed, 10);

    const library = (await api.get('/api/library')).body;
    assert.equal(library.tracks.length, 10);
    assert.equal(library.albums.length, 3);
    assert.equal(library.artists.length, 4);
    const byTitle = Object.fromEntries(library.tracks.map((t) => [t.title, t]));
    assert.equal(byTitle['Track 09'].needsReview, true);
    assert.ok(byTitle['Track 09'].metadataConfidence < 90);
    assert.equal(byTitle['Silver Thread'].needsReview, true);
    assert.equal(byTitle['Track 09'].album, null);
    assert.equal(byTitle['Track 09'].artist, 'Unknown artist');
    assert.ok(byTitle['First Light'].coverUrl.startsWith('/media/covers/'));
    const orbit = library.albums.find((a) => a.title === 'Orbit Sketches');
    assert.equal(orbit.trackCount, 3);
    assert.equal(orbit.artist, 'Nova Vale');
    assert.equal(orbit.year, 2024);
    assert.ok(orbit.coverUrl);

    // Managed files exist inside the library folder, and temp staging is empty.
    const managed = fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).filter((f) => String(f).endsWith('.mp3'));
    assert.equal(managed.length, 10);
    assert.equal(fs.readdirSync(path.join(dataDir, 'Temporary')).length, 0);
    assert.ok(fs.existsSync(path.join(dataDir, 'Covers')));

    // Streaming supports byte ranges for seeking.
    const streamPath = `/api/tracks/${byTitle['First Light'].id}/audio`;
    const range = await api.raw('GET', streamPath, { headers: { Range: 'bytes=0-99' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), `bytes 0-99/${fs.statSync(fixturePath(0)).size}`);
    assert.equal(range.body.byteLength, 100);
    assert.equal(range.headers.get('accept-ranges'), 'bytes');
    const outside = await api.raw('GET', streamPath, { headers: { Range: 'bytes=999999999-' } });
    assert.equal(outside.status, 416);
    const cover = await api.raw('GET', byTitle['First Light'].coverUrl);
    assert.equal(cover.status, 200);
    assert.equal(cover.headers.get('content-type'), 'image/jpeg');
    assert.ok(cover.body.byteLength > 1000);

    // Re-importing the same bytes is a duplicate and adds nothing.
    const dupImport = await api.post('/api/imports', { sourceType: 'local', total: 2 });
    const dup = await api.post(`/api/imports/${dupImport.body.id}/paths`, { paths: [fixturePath(0), fixturePath(1)] });
    assert.equal(dup.body.results[0].status, 'duplicate');
    assert.equal(dup.body.results[0].existingTrack.title, 'First Light');
    assert.equal(dup.body.results[1].status, 'duplicate');
    const dupFinished = await api.post(`/api/imports/${dupImport.body.id}/finish`, {});
    assert.equal(dupFinished.body.duplicates, 2);
    assert.equal(dupFinished.body.imported, 0);
    assert.equal((await api.get('/api/library')).body.tracks.length, 10);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('failed files roll back cleanly and report specific recovery copy', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    const created = await api.post('/api/imports', { sourceType: 'local', total: 2 });
    const id = created.body.id;
    const garbage = await api.upload(`/api/imports/${id}/files?name=${encodeURIComponent('broken.mp3')}`, Buffer.from('this is not audio'));
    assert.equal(garbage.status, 200);
    assert.equal(garbage.body.status, 'failed');
    assert.equal(garbage.body.error.code, 'probe_failed');
    assert.match(garbage.body.error.recovery, /convert/i);

    const unsupported = await api.upload(`/api/imports/${id}/files?name=${encodeURIComponent('notes.txt')}`, Buffer.from('hello'));
    assert.equal(unsupported.body.status, 'failed');
    assert.equal(unsupported.body.error.code, 'unsupported_format');

    const missing = await api.post(`/api/imports/${id}/paths`, { paths: [path.join(dataDir, 'nope.mp3')] });
    assert.equal(missing.body.results[0].status, 'failed');
    assert.equal(missing.body.results[0].error.code, 'file_not_found');
    assert.match(missing.body.results[0].error.recovery, /moved|drive|Choose/i);

    const finished = await api.post(`/api/imports/${id}/finish`, {});
    assert.equal(finished.body.status, 'failed');
    assert.equal(finished.body.failed, 3);
    assert.equal((await api.get('/api/library')).body.tracks.length, 0);
    assert.equal(fs.readdirSync(path.join(dataDir, 'Temporary')).length, 0);
    const libraryFiles = fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).filter((f) => String(f).includes('.mp3'));
    assert.equal(libraryFiles.length, 0);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a conversion failure leaves no partial track, file, or cover behind', async () => {
  const tmp = tempDir('galaxy-rollback-');
  const wavPath = path.join(tmp, 'tone.wav');
  const made = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3', '-ac', '2', wavPath], { windowsHide: true });
  assert.equal(made.status, 0, made.stderr?.toString());
  const dataDir = path.join(tmp, 'data');
  const { app, baseUrl } = await startTestServer({
    dataDir,
    importerOverrides: {
      convertToMp3: async () => {
        throw new AppError('conversion_failed', 'This file could not be converted to MP3.', {
          recovery: 'Try converting it to MP3 with another app, then import it again. Nothing was added for this file.',
        });
      },
    },
  });
  const api = apiClient(baseUrl);
  try {
    // Converting to MP3 is an explicit setting choice, so turn it on for this test.
    app.store.setSetting('convertToMp3', '1');
    const created = await api.post('/api/imports', { sourceType: 'local', total: 1 });
    const result = await api.post(`/api/imports/${created.body.id}/paths`, { paths: [wavPath] });
    assert.equal(result.body.results[0].status, 'failed');
    assert.equal(result.body.results[0].error.code, 'conversion_failed');
    assert.match(result.body.results[0].error.recovery, /Nothing was added/i);
    assert.equal((await api.get('/api/library')).body.tracks.length, 0);
    const libraryFiles = fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).filter((f) => String(f).includes('.mp3'));
    assert.equal(libraryFiles.length, 0);
    assert.equal(fs.readdirSync(path.join(dataDir, 'Temporary')).length, 0);
    assert.equal(fs.readdirSync(path.join(dataDir, 'Covers')).filter((f) => f.endsWith('.jpg') && f.startsWith('cover-')).length, 0);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('lossless files are preserved by default and never silently converted to MP3', async () => {
  const tmp = tempDir('galaxy-preserve-');
  const wavPath = path.join(tmp, 'tone.wav');
  const made = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-ac', '2', '-metadata', 'title=Lossless Tone', '-metadata', 'artist=Format Guard', wavPath], { windowsHide: true });
  assert.equal(made.status, 0, made.stderr?.toString());
  const dataDir = path.join(tmp, 'data');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    assert.equal((await api.get('/api/settings')).body.convertToMp3, false);
    const created = await api.post('/api/imports', { sourceType: 'local', total: 1 });
    const result = await api.post(`/api/imports/${created.body.id}/paths`, { paths: [wavPath] });
    assert.equal(result.body.results[0].status, 'imported');
    assert.equal(result.body.results[0].track.format, 'wav');
    const libraryFiles = fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).map(String);
    assert.ok(libraryFiles.some((f) => f.endsWith('.wav')), 'managed copy keeps the original WAV format');
    assert.ok(!libraryFiles.some((f) => f.endsWith('.mp3')), 'no MP3 copy is made while conversion is off');
    assert.ok(fs.existsSync(wavPath), 'source file is untouched');
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('allowed link import enforces permission, downloads one video, dedupes, and reports failures', async () => {
  const tmp = tempDir('galaxy-ytdlp-');
  const dataDir = path.join(tmp, 'data');
  const fake = createFakeYtDlp(tmp);
  const source = fixturePath(9);
  const record = path.join(tmp, 'args.json');
  const previous = { ...process.env };
  process.env.GALAXY_YTDLP = fake;
  process.env.FAKE_YTDLP_SOURCE = source;
  process.env.FAKE_YTDLP_RECORD = record;
  delete process.env.FAKE_YTDLP_FAIL;
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    const created = await api.post('/api/imports', { sourceType: 'mixed', total: 5 });
    const id = created.body.id;

    const notYoutube = await api.post(`/api/imports/${id}/link`, { url: 'https://example.com/song', confirmed: true });
    assert.equal(notYoutube.status, 400);
    assert.equal(notYoutube.body.error.code, 'link_not_allowed');
    const unconfirmed = await api.post(`/api/imports/${id}/link`, { url: 'https://youtu.be/dQw4w9WgXcQ', confirmed: false });
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.body.error.code, 'permission_required');
    const playlist = await api.post(`/api/imports/${id}/link`, { url: 'https://www.youtube.com/playlist?list=PL123', confirmed: true });
    assert.equal(playlist.status, 400);
    assert.equal(playlist.body.error.code, 'link_not_video');
    assert.equal((await api.get(`/api/imports/${id}`)).body.processed, 0);

    const ok = await api.post(`/api/imports/${id}/link`, {
      url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=PLshoulddrop',
      confirmed: true,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, 'imported');
    assert.equal(ok.body.track.sourceType, 'youtube');
    assert.equal(ok.body.track.sourceUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(ok.body.track.title, 'Silver Thread');
    assert.equal(ok.body.track.needsReview, true);
    const recorded = JSON.parse(fs.readFileSync(record, 'utf8'));
    assert.ok(recorded.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
    assert.ok(!recorded.some((arg) => arg.includes('PLshoulddrop')));
    assert.ok(recorded.includes('--no-playlist'));

    const dup = await api.post(`/api/imports/${id}/link`, { url: 'https://youtu.be/dQw4w9WgXcQ', confirmed: true });
    assert.equal(dup.body.status, 'duplicate');
    assert.equal(dup.body.existingTrack.title, 'Silver Thread');

    process.env.FAKE_YTDLP_FAIL = '1';
    const failed = await api.post(`/api/imports/${id}/link`, { url: 'https://youtu.be/aaaaaaaaaaa', confirmed: true });
    assert.equal(failed.body.status, 'failed');
    assert.equal(failed.body.error.code, 'link_failed');

    process.env.GALAXY_YTDLP = path.join(tmp, 'missing-yt-dlp.exe');
    const missing = await api.post(`/api/imports/${id}/link`, { url: 'https://youtu.be/bbbbbbbbbbb', confirmed: true });
    assert.equal(missing.body.status, 'failed');
    assert.equal(missing.body.error.code, 'missing_ytdlp');
    assert.match(missing.body.error.recovery, /yt-dlp\.exe/);

    const finished = await api.post(`/api/imports/${id}/finish`, {});
    assert.equal(finished.body.status, 'partial');
    assert.equal(finished.body.imported, 1);
    assert.equal(finished.body.duplicates, 1);
    assert.equal(finished.body.failed, 2);
    assert.equal((await api.get('/api/library')).body.tracks.length, 1);
  } finally {
    await app.close();
    process.env = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('import record survives restart and an unfinished run is marked interrupted', async () => {
  const dataDir = tempDir('galaxy-restart-');
  const store = new GalaxyStore(dataDir);
  const imp = new Importer(store, { searchRecordings: async () => [], fetchCoverBytes: async () => null });
  const row = store.createImport('mixed', 3);
  await imp.importLocal(row.id, fixturePath(0), { originalName: FIXTURES[0].file });
  store.close();

  const reopened = new GalaxyStore(dataDir);
  const record = reopened.getImport(row.id);
  assert.equal(record.status, 'interrupted');
  assert.equal(record.imported, 1);
  assert.equal(record.processed, 1);
  assert.equal(reopened.listLibrary().tracks.length, 1);
  assert.match(record.error, /closed before/i);
  reopened.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
