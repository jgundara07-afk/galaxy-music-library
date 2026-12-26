import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { GalaxyStore } from '../server/db.mjs';
import { apiClient, fixturePath, importFixtureSet, startTestServer, tempDir, FIXTURES } from './helpers.mjs';

test('playlist CRUD, ordering, and cascade on track removal', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const [a, b, c] = [...library.tracks].sort((x, y) => x.title.localeCompare(y.title));

    const blank = await api.post('/api/playlists', { name: '   ' });
    assert.equal(blank.status, 400);
    assert.equal(blank.body.error.code, 'invalid_name');

    const created = await api.post('/api/playlists', { name: 'Night Drive', description: 'Late night favorites' });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.equal(created.body.name, 'Night Drive');

    const addA = await api.post(`/api/playlists/${id}/tracks`, { trackId: a.id });
    assert.equal(addA.body.added, true);
    const addB = await api.post(`/api/playlists/${id}/tracks`, { trackId: b.id });
    assert.equal(addB.body.added, true);
    const addC = await api.post(`/api/playlists/${id}/tracks`, { trackId: c.id });
    assert.equal(addC.body.added, true);
    assert.deepEqual(addC.body.playlist.trackIds, [a.id, b.id, c.id]);
    const again = await api.post(`/api/playlists/${id}/tracks`, { trackId: a.id });
    assert.equal(again.body.added, false);

    const movedUp = await api.patch(`/api/playlists/${id}/tracks/${c.id}/move`, { direction: 'up' });
    assert.deepEqual(movedUp.body.playlist.trackIds, [a.id, c.id, b.id]);
    assert.equal(movedUp.body.moved, true);
    const movedDown = await api.patch(`/api/playlists/${id}/tracks/${a.id}/move`, { direction: 'down' });
    assert.deepEqual(movedDown.body.playlist.trackIds, [c.id, a.id, b.id]);
    const atEdge = await api.patch(`/api/playlists/${id}/tracks/${c.id}/move`, { direction: 'up' });
    assert.equal(atEdge.body.moved, false);

    const removed = await api.delete(`/api/playlists/${id}/tracks/${a.id}`);
    assert.equal(removed.body.removed, true);
    assert.deepEqual(removed.body.playlist.trackIds, [c.id, b.id]);

    const renamed = await api.patch(`/api/playlists/${id}`, { name: 'Late Orbit', description: 'Slower songs' });
    assert.equal(renamed.body.name, 'Late Orbit');
    assert.equal(renamed.body.description, 'Slower songs');

    const list = (await api.get('/api/library')).body.playlists;
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].trackIds, [c.id, b.id]);

    // Removing a track from the library also removes it from playlists.
    const del = await api.delete(`/api/tracks/${c.id}`);
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(app.store.getTrackFile(c.id)?.file_path || 'missing'), false);
    const afterDelete = (await api.get('/api/playlists')).body;
    assert.deepEqual(afterDelete[0].trackIds, [b.id]);
    assert.equal((await api.get('/api/library')).body.tracks.length, 9);

    const deleted = await api.delete(`/api/playlists/${id}`);
    assert.equal(deleted.body.deleted, true);
    assert.equal((await api.get('/api/playlists')).body.length, 0);
    assert.equal((await api.delete(`/api/playlists/${id}`)).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('library folder move, settings, backup export, and restart persistence', async () => {
  const root = tempDir('galaxy-settings-');
  const dataDir = path.join(root, 'data');
  const nextLibrary = path.join(root, 'Music', 'Galaxy Library');
  let { app, baseUrl } = await startTestServer({ dataDir });
  let api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const before = (await api.get('/api/settings')).body;
    assert.equal(before.convertToMp3, false);
    assert.equal(before.libraryDir, path.join(dataDir, 'Library'));
    assert.equal(before.autoFixThreshold, 90);
    const oldFile = app.store.getTrackFile(1).file_path;
    assert.ok(oldFile.startsWith(path.join(dataDir, 'Library')));

    const relative = await api.post('/api/settings/library-folder', { path: 'relative-folder' });
    assert.equal(relative.status, 400);
    assert.equal(relative.body.error.code, 'invalid_folder');

    const moved = await api.post('/api/settings/library-folder', { path: nextLibrary });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.libraryDir, nextLibrary);
    assert.equal(moved.body.moved, 10);
    const afterMove = (await api.get('/api/library')).body;
    assert.equal(afterMove.tracks.length, 10);
    for (const track of afterMove.tracks) {
      const file = app.store.getTrackFile(track.id);
      assert.ok(file.file_path.startsWith(nextLibrary + path.sep), file.file_path);
      assert.ok(fs.existsSync(file.file_path));
    }
    const stream = await api.raw('GET', `/api/tracks/${afterMove.tracks[0].id}/audio`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(stream.status, 206);

    const on = await api.patch('/api/settings', { convertToMp3: true });
    assert.equal(on.body.convertToMp3, true);
    const off = await api.patch('/api/settings', { convertToMp3: false });
    assert.equal(off.body.convertToMp3, false);
    const again = await api.get('/api/settings');
    assert.equal(again.body.convertToMp3, false);

    // Backup export contains the catalog, playlists, and stats, but not audio bytes.
    const pl = await api.post('/api/playlists', { name: 'Backup List' });
    await api.post(`/api/playlists/${pl.body.id}/tracks`, { trackId: afterMove.tracks[0].id });
    await api.post('/api/plays', { sessionId: 'backup-session-0001', trackId: afterMove.tracks[0].id, msPlayedDelta: 60000, completed: true });
    const backupRes = await api.raw('GET', '/api/backup');
    assert.equal(backupRes.status, 200);
    assert.match(backupRes.headers.get('content-disposition'), /galaxy-music-backup-\d{4}-\d{2}-\d{2}\.json/);
    const backup = typeof backupRes.body === 'string' ? JSON.parse(backupRes.body) : backupRes.body;
    assert.equal(backup.format, 'galaxy-music-library-backup');
    assert.equal(backup.version, 1);
    assert.equal(backup.tracks.length, 10);
    assert.equal(backup.albums.length, 3);
    assert.equal(backup.playlists.length, 1);
    assert.equal(backup.playlistTracks.length, 1);
    assert.equal(backup.plays.length, 1);
    assert.equal(backup.plays[0].counted, 1);
    assert.equal(backup.tracks[0].filePath, undefined);
    assert.ok(backup.tracks.every((t) => typeof t.relativePath === 'string' && !path.isAbsolute(t.relativePath)));
    assert.equal(backup.settings.convertToMp3, false);
    assert.match(backup.note, /Audio files are not included/i);

    // Restart against the same data directory: SQLite state and settings persist.
    await app.close();
    ({ app, baseUrl } = await startTestServer({ dataDir }));
    api = apiClient(baseUrl);
    const settings = (await api.get('/api/settings')).body;
    assert.equal(settings.libraryDir, nextLibrary);
    assert.equal(settings.convertToMp3, false);
    const relib = (await api.get('/api/library')).body;
    assert.equal(relib.tracks.length, 10);
    assert.equal(relib.playlists[0].name, 'Backup List');
    assert.equal((await api.get('/api/stats')).body.summary.totalPlays, 1);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a 1000-track library lists quickly and remains consistent across albums and artists', async () => {
  const dataDir = tempDir('galaxy-1000-');
  const store = new GalaxyStore(dataDir);
  const now = new Date().toISOString();
  store.transaction(() => {
    for (let i = 0; i < 1000; i += 1) {
      const albumNumber = Math.floor(i / 10);
      const artist = `Artist ${String(Math.floor(albumNumber / 3)).padStart(2, '0')}`;
      const album = `Record ${String(albumNumber).padStart(3, '0')}`;
      const artistId = store.getOrCreateArtist(artist);
      const albumId = store.getOrCreateAlbum(album, artistId, 2000 + (i % 25));
      store.insertTrack({
        title: `Track ${String(i + 1).padStart(4, '0')} ${i % 7 === 0 ? 'Aurora' : 'Drift'}`,
        artistId,
        albumId,
        trackNumber: (i % 10) + 1,
        year: 2000 + (i % 25),
        genre: i % 2 ? 'Ambient' : 'Electronic',
        durationMs: 150000 + (i % 90) * 1000,
        filePath: path.join(dataDir, 'Library', `${i}.mp3`),
        fileHash: `file-hash-${i}`,
        sourceHash: `source-hash-${i}`,
        format: 'mp3',
        sizeBytes: 1000,
        metadataConfidence: 100,
        needsReview: false,
        sourceType: 'local',
        addedAt: now,
        updatedAt: now,
      });
    }
  });
  store.close();
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    const started = performance.now();
    const response = await api.get('/api/library');
    const elapsed = performance.now() - started;
    assert.equal(response.status, 200);
    assert.equal(response.body.tracks.length, 1000);
    assert.equal(response.body.artists.length, 34);
    assert.equal(response.body.albums.length, 100);
    assert.equal(response.body.albums.reduce((sum, album) => sum + album.trackCount, 0), 1000);
    assert.ok(elapsed < 2500, `list took ${elapsed.toFixed(1)} ms`);
    assert.ok(Buffer.byteLength(JSON.stringify(response.body)) < 2_000_000);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('removing a missing track reports a specific 404 and library requests reject foreign hosts', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    const missing = await api.delete('/api/tracks/9999');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'track_not_found');
    const foreign = await new Promise((resolve, reject) => {
      const request = http.request(
        { host: '127.0.0.1', port: app.port, path: '/api/library', method: 'GET', headers: { Host: 'evil.example' } },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        },
      );
      request.on('error', reject);
      request.end();
    });
    assert.equal(foreign, 403);
    const csrf = await api.raw('POST', '/api/playlists', {
      body: { name: 'From another page' },
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(csrf.status, 403);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
