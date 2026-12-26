import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GalaxyStore } from '../server/db.mjs';
import { Importer } from '../server/importer.mjs';
import { apiClient, fixturePath, importFixtureSet, startTestServer, tempDir, FIXTURES, ROOT } from './helpers.mjs';

function probe(filePath) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('metadata editor updates database and MP3 tags, applies cover, and resolves review state', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const before = (await api.get('/api/library')).body;
    const track = before.tracks.find((t) => t.title === 'Track 09');
    assert.equal(track.needsReview, true);
    const coverBytes = fs.readFileSync(path.join(ROOT, 'fixtures', 'music', 'covers', 'soft-signals.png'));

    const badTitle = await api.patch(`/api/tracks/${track.id}/metadata`, { title: '  ', artist: 'Nova Vale', album: '' });
    assert.equal(badTitle.status, 400);
    assert.equal(badTitle.body.error.code, 'invalid_title');
    const badCover = await api.patch(`/api/tracks/${track.id}/metadata`, {
      title: 'Midnight Sketch',
      artist: 'Nova Vale',
      album: 'Orbit Sketches',
      cover: { dataBase64: Buffer.from('not an image').toString('base64'), mime: 'image/png' },
    });
    assert.equal(badCover.status, 400);
    assert.equal(badCover.body.error.code, 'invalid_cover');

    const saved = await api.patch(`/api/tracks/${track.id}/metadata`, {
      title: 'Midnight Sketch',
      artist: 'Nova Vale',
      album: 'Orbit Sketches',
      trackNumber: 4,
      year: 2024,
      genre: 'Ambient',
      cover: { dataBase64: coverBytes.toString('base64'), mime: 'image/png' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.track.title, 'Midnight Sketch');
    assert.equal(saved.body.track.artist, 'Nova Vale');
    assert.equal(saved.body.track.album, 'Orbit Sketches');
    assert.equal(saved.body.track.trackNumber, 4);
    assert.equal(saved.body.track.needsReview, false);
    assert.equal(saved.body.track.metadataConfidence, 100);
    assert.match(saved.body.track.coverUrl, /^\/media\/covers\/cover-edit-/);
    assert.match(saved.body.track.streamUrl, new RegExp(`^/api/tracks/${track.id}/audio`));

    const library = (await api.get('/api/library')).body;
    const orbit = library.albums.find((a) => a.title === 'Orbit Sketches');
    assert.equal(orbit.trackCount, 4);
    assert.equal(library.tracks.filter((t) => t.needsReview).length, 1);
    assert.equal(library.albums.find((a) => a.title === 'Tidal Bloom').trackCount, 3);

    const file = app.store.getTrackFile(track.id);
    assert.ok(fs.existsSync(file.file_path));
    assert.match(file.file_path, /Track 09\.mp3$/);
    const info = probe(file.file_path);
    assert.equal(info.format.tags.title, 'Midnight Sketch');
    assert.equal(info.format.tags.artist, 'Nova Vale');
    assert.equal(info.format.tags.album, 'Orbit Sketches');
    assert.equal(info.format.tags.track, '4');
    assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1));
    const coverResponse = await api.raw('GET', saved.body.track.coverUrl);
    assert.equal(coverResponse.status, 200);
    assert.equal(coverResponse.headers.get('content-type'), 'image/png');

    // The stream keeps working after the MP3 rewrite and range requests hit the new file.
    const stream = await api.raw('GET', saved.body.track.streamUrl, { headers: { Range: 'bytes=0-15' } });
    assert.equal(stream.status, 206);
    assert.equal(stream.body.byteLength, 16);

    // Removing the cover strips the embedded picture and clears the track's cover file.
    const removed = await api.patch(`/api/tracks/${track.id}/metadata`, {
      title: 'Midnight Sketch',
      artist: 'Nova Vale',
      album: 'Orbit Sketches',
      trackNumber: 4,
      year: 2024,
      genre: 'Ambient',
      removeCover: true,
    });
    assert.equal(removed.status, 200);
    const stripped = probe(app.store.getTrackFile(track.id).file_path);
    assert.ok(!stripped.streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1));
    assert.equal(app.store.getTrackFile(track.id).cover_file, null);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('MusicBrainz confidence gate auto-applies above 90 and leaves weaker matches for review', async () => {
  const dataDir = tempDir('galaxy-mb-');
  const store = new GalaxyStore(dataDir);
  const coverBytes = fs.readFileSync(path.join(ROOT, 'fixtures', 'music', 'covers', 'tidal-bloom.png'));
  let calls = 0;
  let candidates = [
    {
      title: 'Silver Thread',
      artist: 'The Lantern Set',
      album: 'Lantern Signals',
      year: 2023,
      score: 96,
      releaseGroupId: 'rg-1',
      coverUrl: 'https://coverartarchive.org/release-group/rg-1/front-500',
    },
  ];
  const storeRef = { searchRecordings: async () => { calls += 1; return candidates; }, fetchCoverBytes: async () => ({ buffer: coverBytes, contentType: 'image/png' }) };
  const imp = new Importer(store, storeRef);
  try {
    const row = store.createImport('local', 2);
    // Complete embedded tags skip the online lookup entirely.
    const complete = await imp.importLocal(row.id, fixturePath(0), { originalName: FIXTURES[0].file });
    assert.equal(complete.status, 'imported');
    assert.equal(calls, 0);
    assert.equal(complete.autoFixed, false);

    const strong = await imp.importLocal(row.id, fixturePath(9), { originalName: FIXTURES[9].file });
    assert.equal(strong.status, 'imported');
    assert.equal(calls, 1);
    assert.equal(strong.autoFixed, true);
    assert.equal(strong.track.title, 'Silver Thread');
    assert.equal(strong.track.album, 'Lantern Signals');
    assert.equal(strong.track.year, 2023);
    assert.equal(strong.track.metadataConfidence, 96);
    assert.equal(strong.track.needsReview, false);
    assert.match(strong.track.coverUrl, /^\/media\/covers\/cover-/);
    const info = probe(store.getTrackFile(strong.track.id).file_path);
    assert.equal(info.format.tags.album, 'Lantern Signals');
    assert.ok(info.streams.some((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1));

    // A weak match is never applied; the untagged fixture stays flagged.
    candidates = [{ ...candidates[0], score: 88, album: 'Wrong Album Guess' }];
    const weak = await imp.importLocal(row.id, fixturePath(8), { originalName: FIXTURES[8].file });
    assert.equal(weak.status, 'imported');
    assert.equal(weak.autoFixed, false);
    assert.equal(weak.track.title, 'Track 09');
    assert.equal(weak.track.album, null);
    assert.equal(weak.track.needsReview, true);
    assert.equal(weak.track.metadataConfidence, 40);
    assert.equal(store.listLibrary().tracks.filter((t) => t.needsReview).length, 1);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
