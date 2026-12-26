import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanFilename } from '../server/text.mjs';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { scanInbox } from '../server/inbox.mjs';
import { apiClient, fixturePath, importFixtureSet, startTestServer, tempDir, ROOT } from './helpers.mjs';

import crypto from 'node:crypto';
const fileHash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function stripTags(sourceFile, destFile) {
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  const made = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceFile, '-map', '0:a:0', '-map_metadata', '-1', '-c', 'copy', destFile],
    { windowsHide: true },
  );
  assert.equal(made.status, 0, made.stderr?.toString());
}

test('filename cleaner removes junk and keeps artist, title, track number, year', () => {
  const cases = [
    ['Nova Vale - Low Gravity (Official Video) [HD].mp3', { artist: 'Nova Vale', title: 'Low Gravity', trackNumber: null, year: null }],
    ['02 - The Lantern Set - Paper Satellites (Lyrics).mp3', { artist: 'The Lantern Set', title: 'Paper Satellites', trackNumber: 2, year: null }],
    ['Mira Sol - Afterglow (Official Audio) [4K].mp3', { artist: 'Mira Sol', title: 'Afterglow', trackNumber: null, year: null }],
    ['07 - Mira Sol - Salt Air (Visualizer) 2025.mp3', { artist: 'Mira Sol', title: 'Salt Air', trackNumber: 7, year: 2025 }],
    ['The Lantern Set - Silver Thread | Indie Channel - Topic.mp3', { artist: 'The Lantern Set', title: 'Silver Thread', trackNumber: null, year: null }],
    ['03_hourglass__official_lyric_video_hq.mp3', { title: 'hourglass', trackNumber: 3, year: null }],
    ['First Light (Lyric Video) - Nova Vale (Topic).mp3', { artist: 'First Light', title: 'Nova Vale', trackNumber: null, year: null }],
    ['Track 09.mp3', { title: 'Track 09', trackNumber: null, year: null }],
  ];
  for (const [name, expected] of cases) {
    const parsed = cleanFilename(name);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(parsed[key], value, `${name} -> ${key}: got ${JSON.stringify(parsed)}`);
    }
    assert.ok(!/official|lyrics?|visuali[sz]er|\bhd\b|\b4k\b|topic|\[\s*\]/i.test(parsed.clean), `${name} left junk in “${parsed.clean}”`);
  }
  // Duplicate spaces are collapsed.
  assert.equal(cleanFilename('Nova   Vale  -   Low    Gravity.mp3').title, 'Low Gravity');
});

test('migration backs up the database, upgrades the current schema, and is idempotent', () => {
  const root = tempDir('galaxy-migrate-');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  // Build a database with the pre-V2 schema (v1) and one legacy album/track.
  const legacy = new DatabaseSync(path.join(dataDir, 'galaxy.db'));
  legacy.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE artists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    CREATE TABLE albums (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, title_key TEXT NOT NULL, artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE, year INTEGER, cover_file TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(title_key, artist_id));
    CREATE TABLE tracks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, artist_id INTEGER NOT NULL REFERENCES artists(id), album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL, track_number INTEGER, disc_number INTEGER, year INTEGER, genre TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, file_path TEXT NOT NULL UNIQUE, file_hash TEXT NOT NULL UNIQUE, source_hash TEXT NOT NULL, format TEXT NOT NULL DEFAULT 'mp3', bitrate INTEGER, sample_rate INTEGER, size_bytes INTEGER NOT NULL DEFAULT 0, cover_file TEXT, metadata_confidence INTEGER NOT NULL DEFAULT 0, needs_review INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL DEFAULT 'local', source_url TEXT, original_name TEXT, added_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE playlist_tracks (playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE, position INTEGER NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (playlist_id, track_id));
    CREATE TABLE plays (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE, track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE, started_at TEXT NOT NULL, updated_at TEXT NOT NULL, ms_played INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE imports (id TEXT PRIMARY KEY, source_type TEXT NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0, imported INTEGER NOT NULL DEFAULT 0, duplicates INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, needs_review INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, error TEXT);
    INSERT INTO settings (key, value) VALUES ('convertToMp3', '1');
    INSERT INTO artists (id, name, name_key, created_at) VALUES (1, 'Legacy Artist', 'legacy artist', '2026-01-01T00:00:00.000Z');
    INSERT INTO albums (id, title, title_key, artist_id, year, created_at, updated_at) VALUES (1, 'Legacy Album', 'legacy album', 1, 2020, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    INSERT INTO tracks (id, title, artist_id, album_id, track_number, file_path, file_hash, source_hash, format, size_bytes, added_at, updated_at) VALUES (1, 'Old Song', 1, 1, 1, '/tmp/old.mp3', 'h1', 's1', 'mp3', 100, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  `);
  legacy.close();

  const store = new GalaxyStore(dataDir);
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    const backups = fs.readdirSync(path.join(dataDir, 'Backups')).filter((f) => f.startsWith(`galaxy-pre-v${SCHEMA_VERSION}-`) && f.endsWith('.db'));
    assert.equal(backups.length, 1, 'pre-migration database backup exists');
    const backup = new DatabaseSync(path.join(dataDir, 'Backups', backups[0]));
    assert.equal(backup.prepare('PRAGMA table_info(tracks)').all().some((c) => c.name === 'album_artist'), false, 'backup is the old schema');
    backup.close();

    const cols = store.db.prepare('PRAGMA table_info(tracks)').all().map((c) => c.name);
    for (const col of ['album_artist', 'liked', 'lyrics_plain', 'lyrics_synced', 'lyrics_source', 'ai_tags', 'replaygain_track_gain', 'replaygain_album_gain', 'original_path', 'inbox_source', 'thumb_file']) {
      assert.ok(cols.includes(col), `tracks.${col} exists`);
    }
    const albumCols = store.db.prepare('PRAGMA table_info(albums)').all().map((c) => c.name);
    assert.ok(albumCols.includes('album_artist_key') && albumCols.includes('disc_total'));
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);
    for (const table of ['metadata_reviews', 'metadata_undo', 'watched_folders']) assert.ok(tables.includes(table), `${table} exists`);
    const track = store.getTrack(1);
    assert.equal(track.albumArtist, 'Legacy Artist', 'album_artist backfilled from album artist');
    assert.equal(track.liked, false);
    const albumRow = store.db.prepare('SELECT album_artist_key FROM albums WHERE id = 1').get();
    assert.equal(albumRow.album_artist_key, 'legacy artist');
    // The saved toggle is kept for old installs.
    assert.equal(store.getSetting('convertToMp3'), '1');
  } finally {
    store.close();
  }

  // Opening again must not migrate or back up again.
  const again = new GalaxyStore(dataDir);
  try {
    assert.equal(again.schemaVersion(), SCHEMA_VERSION);
    const backups = fs.readdirSync(path.join(dataDir, 'Backups')).filter((f) => f.startsWith(`galaxy-pre-v${SCHEMA_VERSION}-`));
    assert.equal(backups.length, 1, 'migration is idempotent');
  } finally {
    again.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('batch metadata edit previews the diff, backs up, applies, and rolls back files and rows', async () => {
  const dataDir = tempDir('galaxy-batch-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const first = library.tracks.find((t) => t.title === 'First Light');
    const second = library.tracks.find((t) => t.title === 'Low Gravity');
    const beforeFiles = [first, second].map((t) => {
      const file = app.store.getTrackFile(t.id);
      return { id: t.id, path: file.file_path, hash: fileHash(file.file_path) };
    });

    const changes = { album: 'Orbit Sketches (Deluxe)', year: 2025, genre: 'Space Ambient' };
    const preview = await api.post('/api/metadata/batch/preview', { trackIds: [first.id, second.id], changes });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.affected, 2);
    assert.equal(preview.body.tracks[0].diff.length, 3);
    assert.ok(preview.body.tracks[0].diff.some((d) => d.field === 'album' && d.from === 'Orbit Sketches' && d.to === 'Orbit Sketches (Deluxe)'));
    // Preview changes nothing.
    assert.equal((await api.get('/api/library')).body.tracks.find((t) => t.id === first.id).album, 'Orbit Sketches');

    const applied = await api.post('/api/metadata/batch/apply', { trackIds: [first.id, second.id], changes });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.applied, 2);
    assert.equal(applied.body.failed.length, 0);
    assert.match(applied.body.batchId, /^mb-/);

    const afterLibrary = (await api.get('/api/library')).body;
    for (const id of [first.id, second.id]) {
      const track = afterLibrary.tracks.find((t) => t.id === id);
      assert.equal(track.album, 'Orbit Sketches (Deluxe)');
      assert.equal(track.year, 2025);
      assert.equal(track.genre, 'Space Ambient');
    }
    assert.ok(afterLibrary.albums.some((a) => a.title === 'Orbit Sketches (Deluxe)'));
    // Backup snapshots exist for each changed managed file before the write.
    const backups = fs.readdirSync(path.join(dataDir, 'Backups', 'tags'));
    assert.ok(backups.length >= 2, `expected tag backups, saw ${backups.length}`);
    // Tags were rewritten into the managed copy (ffprobe sees the new album).
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=album', '-of', 'default=nw=1:nk=1', beforeFiles[0].path], { encoding: 'utf8' });
    assert.equal(probe.stdout.trim(), 'Orbit Sketches (Deluxe)');

    const batches = (await api.get('/api/metadata/batches')).body.batches;
    assert.ok(batches.some((b) => b.batchId === applied.body.batchId && b.applied === 2));

    const rolledBack = await api.post(`/api/metadata/batches/${applied.body.batchId}/rollback`, {});
    assert.equal(rolledBack.status, 200);
    assert.equal(rolledBack.body.rolledBack, 2);
    const restored = (await api.get('/api/library')).body;
    for (const id of [first.id, second.id]) {
      const track = restored.tracks.find((t) => t.id === id);
      assert.equal(track.album, 'Orbit Sketches');
      assert.equal(track.year, 2024);
      assert.equal(track.genre, 'Ambient');
    }
    for (const before of beforeFiles) {
      assert.equal(fileHash(before.path), before.hash, 'managed audio file restored byte-for-byte');
    }
    // Rolling back twice reports that there is nothing left to roll back.
    const again = await api.post(`/api/metadata/batches/${applied.body.batchId}/rollback`, {});
    assert.equal(again.status, 404);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('album grouping keeps compilations and featured artists together and sorts multi-disc albums by disc', async () => {
  const dataDir = tempDir('galaxy-grouping-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const nova = library.tracks.find((t) => t.title === 'First Light');
    const lantern = library.tracks.find((t) => t.title === 'Violet Static');
    const mira = library.tracks.find((t) => t.title === 'Afterglow');
    const salt = library.tracks.find((t) => t.title === 'Salt Air');

    // Compilation: two different track artists, one album artist -> one album.
    const comp = await api.post('/api/metadata/batch/apply', {
      trackIds: [nova.id, lantern.id],
      changes: { album: 'Night Compilation', albumArtist: 'Various Artists' },
    });
    assert.equal(comp.body.applied, 2);
    let albums = (await api.get('/api/library')).body.albums;
    const compilation = albums.filter((a) => a.title === 'Night Compilation');
    assert.equal(compilation.length, 1, 'compilation stays one album');
    assert.equal(compilation[0].artist, 'Various Artists');
    assert.equal(compilation[0].trackCount, 2);

    // Featured artist in the track artist does not split the album when album artist is the same.
    const feat = await api.post('/api/metadata/batch/apply', {
      trackIds: [mira.id],
      changes: { artist: 'Mira Sol feat. Nova Vale', albumArtist: 'Mira Sol', album: 'Tidal Bloom' },
    });
    assert.equal(feat.body.applied, 1);
    albums = (await api.get('/api/library')).body.albums;
    const tidal = albums.filter((a) => a.title === 'Tidal Bloom');
    assert.equal(tidal.length, 1, 'featured artist does not create a second album');
    assert.equal(tidal[0].trackCount, 3);
    assert.equal(tidal[0].artist, 'Mira Sol');

    // Multi-disc: disc then track then title order.
    await api.post('/api/metadata/batch/apply', { trackIds: [nova.id], changes: { discNumber: 2, trackNumber: 1, album: 'Night Compilation', albumArtist: 'Various Artists' } });
    await api.post('/api/metadata/batch/apply', { trackIds: [lantern.id], changes: { discNumber: 1, trackNumber: 2, album: 'Night Compilation', albumArtist: 'Various Artists' } });
    albums = (await api.get('/api/library')).body.albums;
    const nightId = albums.find((a) => a.title === 'Night Compilation').id;
    const ordered = app.store.listAlbumTracks(nightId).map((t) => `${t.discNumber}-${t.trackNumber}`);
    assert.deepEqual(ordered, ['1-2', '2-1']);
    void salt;
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('inbox scan copies messy files, skips corrupt and partial files, flags review, keeps originals, and dedupes', async () => {
  const dataDir = tempDir('galaxy-inbox-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  const inbox = path.join(dataDir, 'Inbox');
  fs.mkdirSync(path.join(inbox, 'slsk-downloads'), { recursive: true });
  fs.mkdirSync(path.join(inbox, 'Temporary'), { recursive: true });
  fs.mkdirSync(path.join(inbox, 'Covers'), { recursive: true });
  try {
    // Messy file names with no embedded tags (audio copied from fixtures).
    stripTags(fixturePath(1), path.join(inbox, 'Nova Vale - Low Gravity (Official Video) [HD].mp3'));
    stripTags(fixturePath(4), path.join(inbox, 'slsk-downloads', '02 - The Lantern Set - Paper Satellites (Lyrics).mp3'));
    stripTags(fixturePath(5), path.join(inbox, 'Mira Sol - Afterglow (Official Audio) [4K].mp3'));
    // One untagged file that still carries embedded cover art (stream copied, tags stripped).
    const withCover = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', fixturePath(2), '-map', '0', '-map_metadata', '-1', '-c', 'copy', path.join(inbox, 'Nova Vale - Hourglass (Official Video).mp3')],
      { windowsHide: true },
    );
    assert.equal(withCover.status, 0, withCover.stderr?.toString());
    // Corrupt, zero-byte, partial, and ignored-folder files.
    fs.writeFileSync(path.join(inbox, 'broken corrupt file.mp3'), Buffer.from('this is not audio at all'));
    fs.writeFileSync(path.join(inbox, 'empty.mp3'), Buffer.alloc(0));
    fs.writeFileSync(path.join(inbox, 'still-downloading.mp3.crdownload'), Buffer.from('partial'));
    stripTags(fixturePath(0), path.join(inbox, 'Temporary', 'First Light.mp3'));
    stripTags(fixturePath(2), path.join(inbox, 'Covers', 'Hourglass.mp3'));
    const sources = fs
      .readdirSync(inbox, { recursive: true })
      .filter((f) => String(f).endsWith('.mp3'))
      .map((f) => path.join(inbox, String(f)));
    const beforeHashes = new Map(sources.map((f) => [f, fileHash(f)]));

    const scan = await api.post('/api/inbox/scan', {});
    assert.equal(scan.status, 200);
    const report = scan.body;
    assert.equal(report.total, 6, `expected 6 audio files (partial, ignored folders excluded), saw ${report.total}`);
    assert.equal(report.copied, 4);
    assert.equal(report.needsReview, 4);
    assert.equal(report.failed, 1, 'corrupt file is logged and skipped');
    assert.equal(report.skipped, 1, 'zero-byte file is skipped');
    const byName = Object.fromEntries(report.items.map((item) => [item.file, item]));
    assert.equal(byName['Nova Vale - Low Gravity (Official Video) [HD].mp3'].status, 'imported');
    assert.equal(byName['Nova Vale - Low Gravity (Official Video) [HD].mp3'].title, 'Low Gravity');
    assert.equal(byName['Nova Vale - Low Gravity (Official Video) [HD].mp3'].artist, 'Nova Vale');
    assert.equal(byName['Nova Vale - Low Gravity (Official Video) [HD].mp3'].confidence, 70);
    assert.equal(byName['slsk-downloads/02 - The Lantern Set - Paper Satellites (Lyrics).mp3'].trackNumber, undefined);
    assert.equal(byName['slsk-downloads/02 - The Lantern Set - Paper Satellites (Lyrics).mp3'].title, 'Paper Satellites');
    assert.equal(byName['slsk-downloads/02 - The Lantern Set - Paper Satellites (Lyrics).mp3'].artist, 'The Lantern Set');
    assert.equal(byName['broken corrupt file.mp3'].status, 'failed');
    assert.equal(byName['broken corrupt file.mp3'].reason, 'corrupt');
    assert.equal(byName['empty.mp3'].reason, 'zero_byte');

    // Originals are untouched: same files, same hashes.
    for (const [file, hash] of beforeHashes) {
      assert.ok(fs.existsSync(file), `original still exists: ${file}`);
      assert.equal(fileHash(file), hash, `original unchanged: ${file}`);
    }
    // Library got clean managed copies and review rows with candidates.
    const library = (await api.get('/api/library')).body;
    assert.equal(library.tracks.length, 4);
    const lowGravity = library.tracks.find((t) => t.title === 'Low Gravity');
    assert.equal(lowGravity.artist, 'Nova Vale');
    assert.equal(lowGravity.needsReview, true);
    assert.equal(lowGravity.metadataConfidence, 70);
    const managed = fs.readdirSync(path.join(dataDir, 'Library'), { recursive: true }).filter((f) => String(f).endsWith('.mp3'));
    assert.equal(managed.length, 4);
    assert.ok(managed.some((f) => String(f).toLowerCase().includes('nova-vale') && String(f).includes('Low Gravity')));
    const fileRow = app.store.getTrackFile(lowGravity.id);
    assert.ok(fileRow.file_path.startsWith(path.join(dataDir, 'Library')));
    assert.equal(fileRow.original_path, path.join(inbox, 'Nova Vale - Low Gravity (Official Video) [HD].mp3'));
    // Clean tags were written to the managed copy only.
    const managedTags = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=title,artist', '-of', 'json', fileRow.file_path], { encoding: 'utf8' });
    const parsedTags = JSON.parse(managedTags.stdout).format.tags;
    assert.equal(parsedTags.title, 'Low Gravity');
    assert.equal(parsedTags.artist, 'Nova Vale');
    // Cover extracted and thumbnails generated (300 and 64).
    const thumbFiles = fs.readdirSync(path.join(dataDir, 'Covers', 'thumbs'));
    assert.ok(thumbFiles.some((f) => f.includes('-300.')), `300px thumbnail exists: ${thumbFiles}`);
    assert.ok(thumbFiles.some((f) => f.includes('-64.')), `64px thumbnail exists: ${thumbFiles}`);

    const reviews = (await api.get('/api/reviews')).body.reviews;
    assert.equal(reviews.length, 4);
    for (const review of reviews) {
      assert.equal(review.status, 'pending');
      assert.equal(review.kind, 'import');
      assert.ok(review.confidence >= 70 && review.confidence < 90, `filename-based confidence ${review.confidence} is in the review band`);
      assert.ok(review.candidate.title);
      assert.ok(review.current);
    }
    // Accept one suggestion: applies fields, clears the flag, resolves the row.
    const paperReview = reviews.find((r) => r.candidate.title === 'Paper Satellites');
    const accepted = await api.post(`/api/reviews/${paperReview.id}/accept`, {});
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.review.status, 'accepted');
    assert.equal(accepted.body.track.needsReview, false);
    assert.equal(accepted.body.track.trackNumber, 2);
    // Reject another.
    const afterglowReview = reviews.find((r) => r.candidate.title === 'Afterglow');
    const rejected = await api.post(`/api/reviews/${afterglowReview.id}/reject`, {});
    assert.equal(rejected.body.review.status, 'rejected');
    assert.equal((await api.get('/api/reviews')).body.reviews.length, 2);

    // Second scan: everything already imported is a duplicate; nothing new is copied.
    const second = await api.post('/api/inbox/scan', {});
    assert.equal(second.body.copied, 0);
    assert.equal(second.body.duplicates, 4);
    assert.equal((await api.get('/api/library')).body.tracks.length, 4);

    // Dry run reports without copying.
    stripTags(fixturePath(6), path.join(inbox, 'Mira Sol - Night Ferry (Official Video).mp3'));
    const dry = await api.post('/api/inbox/scan', { dryRun: true });
    assert.equal(dry.body.items.find((i) => i.file.includes('Night Ferry')).status, 'would_import_review');
    assert.equal((await api.get('/api/library')).body.tracks.length, 4);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('inbox watcher copies a dropped file after the debounce and leaves the original in place', async () => {
  const dataDir = tempDir('galaxy-watch-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    const settings = await api.patch('/api/settings', { inboxWatcher: true });
    assert.equal(settings.status, 200);
    assert.equal(settings.body.inboxWatcher, true);
    const inbox = path.join(dataDir, 'Inbox');
    const dropped = path.join(inbox, 'Mira Sol - Salt Air (Official Video).mp3');
    stripTags(fixturePath(6), dropped);
    const hashBefore = fileHash(dropped);
    const deadline = Date.now() + 12000;
    let track = null;
    while (Date.now() < deadline) {
      const library = (await api.get('/api/library')).body;
      track = library.tracks.find((t) => t.title === 'Salt Air');
      if (track) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(track, 'watcher imported the dropped file');
    assert.equal(track.needsReview, true);
    assert.ok(fs.existsSync(dropped), 'original file stays in the inbox');
    assert.equal(fileHash(dropped), hashBefore, 'original file is unchanged');
    const status = (await api.get('/api/inbox/status')).body;
    assert.equal(status.enabled, true);
    assert.equal(status.active, true);
    assert.ok(status.watchedFolders.some((f) => f.kind === 'inbox'));
    // Turn the watcher off again.
    await api.patch('/api/settings', { inboxWatcher: false });
    assert.equal((await api.get('/api/inbox/status')).body.active, false);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('inbox confidence gate: strong MusicBrainz match auto-applies above 90, weak stays in review, offline skips lookup', async () => {
  const dataDir = tempDir('galaxy-confidence-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  const inbox = path.join(dataDir, 'Inbox');
  fs.mkdirSync(inbox, { recursive: true });
  try {
    stripTags(fixturePath(7), path.join(inbox, 'Mira Sol - Night Ferry (Official Video).mp3'));
    // Weak candidate (score 80 <= 90): must not auto-apply.
    let report = await scanInbox(app.store, {
      offline: false,
      deps: {
        searchRecordings: async () => [{ title: 'Night Ferry', artist: 'Mira Sol', album: 'Tidal Bloom', year: 2025, score: 80, coverUrl: null, source: 'MusicBrainz' }],
        fetchCoverBytes: async () => null,
      },
    });
    assert.equal(report.copied, 1);
    assert.equal(report.items[0].needsReview, true);
    assert.equal(report.items[0].confidence, 70, 'a weak match does not raise confidence above the filename score');
    assert.equal(report.items[0].autoApplied, false);
    assert.equal(report.items[0].album, null, 'weak match album was not applied');
    assert.equal((await api.get('/api/library')).body.tracks[0].needsReview, true);

    // Strong candidate (score 96 > 90): auto-applied.
    stripTags(fixturePath(8), path.join(inbox, '10 - The Lantern Set - Silver Thread (Lyrics).mp3'));
    report = await scanInbox(app.store, {
      offline: false,
      deps: {
        searchRecordings: async () => [{ title: 'Silver Thread', artist: 'The Lantern Set', album: 'Night Atlas', year: 2023, score: 96, coverUrl: null, source: 'MusicBrainz' }],
        fetchCoverBytes: async () => null,
      },
    });
    const item = report.items.find((i) => i.title === 'Silver Thread');
    assert.equal(item.needsReview, false, 'no cover costs 5 points: 96-5=91 still auto');
    assert.equal(item.autoApplied, true);
    assert.equal(item.album, 'Night Atlas');
    assert.equal(item.confidence, 91);
    const track = (await api.get('/api/library')).body.tracks.find((t) => t.title === 'Silver Thread');
    assert.equal(track.album, 'Night Atlas');
    assert.equal(track.needsReview, false);
    const accepted = app.store.listReviews('accepted').filter((r) => r.trackId === track.id);
    assert.equal(accepted.length, 1, 'auto-applied match is recorded in the audit queue');

    // Offline: no lookup is attempted; the file is flagged for review.
    stripTags(fixturePath(9), path.join(inbox, 'Nova Vale - Hourglass (Visualizer).mp3'));
    let called = false;
    report = await scanInbox(app.store, {
      offline: true,
      deps: {
        searchRecordings: async () => {
          called = true;
          return [];
        },
      },
    });
    assert.equal(called, false, 'offline mode does not call MusicBrainz');
    const offlineItem = report.items.find((i) => i.title === 'Hourglass');
    assert.equal(offlineItem.needsReview, true);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

