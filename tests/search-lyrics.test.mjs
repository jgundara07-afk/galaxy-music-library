import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { collectLyrics, classifyLyrics, parseLrc, LRCLIB_USER_AGENT } from '../server/lyrics.mjs';
import { apiClient, fixturePath, importFixtureSet, startTestServer, tempDir } from './helpers.mjs';

function generateSineMp3(dest, { title = 'Sine', artist = 'Tester', lyrics = null } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:a', 'libmp3lame', '-q:a', '6'];
  if (title) args.push('-metadata', `title=${title}`);
  if (artist) args.push('-metadata', `artist=${artist}`);
  if (lyrics) args.push('-metadata', `lyrics=${lyrics}`);
  args.push(dest);
  const made = spawnSync('ffmpeg', args, { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stderr);
  return dest;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function seedPerfTracks(store, count, withLyricsEvery = 10) {
  const now = new Date().toISOString();
  store.transaction(() => {
    for (let i = 0; i < count; i += 1) {
      const albumNumber = Math.floor(i / 10);
      const artist = `Artist ${String(Math.floor(albumNumber / 3)).padStart(2, '0')}`;
      const album = `Record ${String(albumNumber).padStart(4, '0')}`;
      const artistId = store.getOrCreateArtist(artist);
      const albumId = store.getOrCreateAlbum(album, artistId, 2000 + (i % 25));
      const id = store.insertTrack({
        title: `Track ${String(i + 1).padStart(4, '0')} ${i % 7 === 0 ? 'Aurora' : 'Drift'}`,
        artistId,
        albumId,
        albumArtist: artist,
        trackNumber: (i % 10) + 1,
        year: 2000 + (i % 25),
        genre: i % 2 ? 'Ambient' : 'Electronic',
        durationMs: 150000 + (i % 90) * 1000,
        filePath: path.join(store.libraryDir, `Library`, `${i}.mp3`),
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
      if (i % withLyricsEvery === 0) {
        store.setTrackLyrics(id, {
          plain: `Midnight city lights keep calling me home\nVerse number ${i} with silver echoes in the rain`,
          syncedJson: null,
          source: 'manual',
        });
      }
    }
  });
}

test('FTS5 search ranks title, artist, album, and lyrics and ignores accents and punctuation', async () => {
  const dataDir = tempDir('galaxy-fts-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    assert.equal(app.store.schemaVersion(), SCHEMA_VERSION);
    assert.ok(SCHEMA_VERSION >= 3, 'schema version includes the FTS migration');
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const byTitle = (title) => library.tracks.find((track) => track.title === title);

    // Album matches keep a stable alphabetical order (no lyrics on these tracks yet).
    let res = await api.get('/api/search?q=tidal');
    assert.deepEqual(res.body.tracks.map((track) => track.title), ['Afterglow', 'Night Ferry', 'Salt Air']);
    assert.equal(res.body.albums.length, 1);
    assert.equal(res.body.albums[0].title, 'Tidal Bloom');
    assert.equal(res.body.total, 4, '3 tracks + 1 album');

    // Lyrics are stored in the DB and indexed.
    const nightFerry = byTitle('Night Ferry');
    app.store.setTrackLyrics(nightFerry.id, {
      plain: 'Across the silver lantern water\nWe drifted home',
      syncedJson: JSON.stringify([
        { timeMs: 1000, text: 'Across the silver lantern water' },
        { timeMs: 4000, text: 'We drifted home' },
      ]),
      source: 'manual',
    });

    // Title beats lyrics for the same word.
    res = await api.get('/api/search?q=silver');
    assert.equal(res.status, 200);
    const silverTitles = res.body.tracks.map((track) => track.title);
    assert.ok(silverTitles.includes('Silver Thread') && silverTitles.includes('Night Ferry'));
    assert.equal(silverTitles[0], 'Silver Thread', 'title match ranks above a lyrics match');
    const ferrySnippet = res.body.snippets[nightFerry.id];
    assert.ok(ferrySnippet.fields.includes('lyrics'));
    assert.match(ferrySnippet.lyricsSnippet, /\[silver\]/i);
    assert.ok(typeof res.body.tookMs === 'number' && res.body.tookMs >= 0);

    // Exact lyrics phrase in quotes.
    res = await api.get(`/api/search?q=${encodeURIComponent('"silver lantern"')}`);
    assert.deepEqual(res.body.tracks.map((track) => track.title), ['Night Ferry']);
    assert.equal(res.body.match, '"silver lantern"');

    // Artist and genre and year matches.
    res = await api.get(`/api/search?q=${encodeURIComponent('mira sol')}`);
    assert.equal(res.body.artists[0].name, 'Mira Sol');
    assert.equal(res.body.tracks.length, 3);
    res = await api.get(`/api/search?q=${encodeURIComponent('dream pop')}`);
    assert.equal(res.body.tracks.length, 3);
    res = await api.get('/api/search?q=2022');
    assert.deepEqual(res.body.tracks.map((track) => track.title).sort(), ['Paper Satellites', 'Violet Static']);

    // Accents and punctuation are ignored.
    app.store.updateTrackMetadata(byTitle('First Light').id, { title: 'Café Noir (Live!)' });
    for (const q of ['cafe', 'café', 'CAFE NOIR', 'cafe-noir', 'noir live!']) {
      const found = await api.get(`/api/search?q=${encodeURIComponent(q)}`);
      assert.ok(found.body.tracks.some((track) => track.title === 'Café Noir (Live!)'), `“${q}” finds Café Noir (Live!)`);
    }

    // Playlists match by name and description.
    const playlist = await api.post('/api/playlists', { name: 'Late night orbit', description: 'Quiet songs for reading' });
    assert.equal(playlist.status, 201);
    res = await api.get('/api/search?q=quiet');
    assert.equal(res.body.playlists.length, 1);
    assert.equal(res.body.playlists[0].name, 'Late night orbit');

    // No match.
    res = await api.get('/api/search?q=zzzzqqq');
    assert.equal(res.body.total, 0);
    assert.equal(res.body.tracks.length, 0);

    // Editing metadata and deleting a track keep the index in sync.
    app.store.updateTrackMetadata(nightFerry.id, { title: 'Harbour Lights' });
    res = await api.get('/api/search?q=harbour');
    assert.deepEqual(res.body.tracks.map((track) => track.title), ['Harbour Lights']);
    res = await api.get('/api/search?q=ferry');
    assert.equal(res.body.tracks.length, 0, 'old title is gone from the index');
    // Lyrics remain indexed after the title edit.
    res = await api.get(`/api/search?q=${encodeURIComponent('"silver lantern"')}`);
    assert.deepEqual(res.body.tracks.map((track) => track.title), ['Harbour Lights']);

    // Rebuild command restores the same results.
    const rebuilt = app.store.rebuildFts();
    assert.equal(rebuilt, 10);
    res = await api.get(`/api/search?q=${encodeURIComponent('"silver lantern"')}`);
    assert.deepEqual(res.body.tracks.map((track) => track.title), ['Harbour Lights']);

    // Delete one track: it leaves the index.
    await api.delete(`/api/tracks/${byTitle('Low Gravity').id}`);
    res = await api.get('/api/search?q=gravity');
    assert.equal(res.body.tracks.length, 0);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('liked tracks, smart views, stats library counts, history API, and restart persistence', async () => {
  const dataDir = tempDir('galaxy-views-');
  let { app, baseUrl } = await startTestServer({ dataDir });
  let api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const byTitle = (title) => library.tracks.find((track) => track.title === title);
    const first = byTitle('First Light');
    const salt = byTitle('Salt Air');
    const ferry = byTitle('Night Ferry');

    // Like toggle through the API.
    let liked = await api.patch(`/api/tracks/${first.id}/like`, { liked: true });
    assert.equal(liked.status, 200);
    assert.equal(liked.body.track.liked, true);
    await api.patch(`/api/tracks/${salt.id}/like`, { liked: true });
    let views = (await api.get('/api/smart-views')).body.views;
    assert.deepEqual(views.map((view) => view.key), ['liked', 'most-played', 'recently-added', 'lossless', 'unplayed', 'needs-review']);
    assert.equal(views.find((view) => view.key === 'liked').count, 2);
    assert.deepEqual(views.find((view) => view.key === 'liked').trackIds.sort((a, b) => a - b), [first.id, salt.id].sort((a, b) => a - b));
    assert.equal(views.find((view) => view.key === 'needs-review').count, 2, 'two fixture tracks need review');
    assert.equal(views.find((view) => view.key === 'unplayed').count, 10);
    assert.equal(views.find((view) => view.key === 'most-played').count, 0);

    // Add a lossless file record to prove the Lossless Only view and stat.
    const flacId = app.store.transaction(() => {
      const artistId = app.store.getOrCreateArtist('Nova Vale');
      return app.store.insertTrack({
        title: 'Flac Demo',
        artistId,
        albumId: null,
        albumArtist: 'Nova Vale',
        format: 'flac',
        durationMs: 240000,
        filePath: path.join(app.store.libraryDir, 'Library', 'flac-demo.flac'),
        fileHash: 'flac-demo-hash',
        sourceHash: 'flac-demo-source',
        sizeBytes: 5000,
        metadataConfidence: 100,
        sourceType: 'local',
      });
    });

    // Counted plays: First Light twice, Night Ferry once.
    for (const [sessionId, track] of [
      ['sess-first-a', first],
      ['sess-ferry-a', ferry],
      ['sess-first-b', first],
    ]) {
      const play = await api.post('/api/plays', { sessionId, trackId: track.id, msPlayedDelta: 60000, completed: true });
      assert.equal(play.body.counted, true);
    }
    // Push one old play outside the 7-day window to prove the days filter.
    app.store.db.prepare("UPDATE plays SET started_at = '2025-01-01T00:00:00.000Z' WHERE session_id = 'sess-ferry-a'").run();

    views = (await api.get('/api/smart-views')).body.views;
    const mostPlayed = views.find((view) => view.key === 'most-played');
    assert.equal(mostPlayed.count, 2);
    assert.equal(mostPlayed.trackIds[0], first.id, 'most played track first');
    assert.equal(views.find((view) => view.key === 'lossless').trackIds.includes(flacId), true);
    assert.equal(views.find((view) => view.key === 'lossless').count, 1);
    assert.equal(views.find((view) => view.key === 'unplayed').count, 9, '2 of 11 tracks have a counted play');
    assert.equal(views.find((view) => view.key === 'recently-added').count, 11);

    // Stats summary has all-time library counts and both chart ranges.
    const stats = (await api.get('/api/stats')).body;
    assert.equal(stats.summary.totalPlays, 3);
    assert.equal(stats.summary.likedTracks, 2);
    assert.equal(stats.summary.losslessTracks, 1);
    assert.equal(stats.summary.unplayedTracks, 9);
    assert.equal(stats.summary.libraryTracks, 11);
    assert.ok(stats.summary.libraryMs > 0);
    assert.equal(stats.daily.length, 14);
    assert.equal(stats.daily30.length, 30);

    // History API: newest first, limit works, days filter works.
    const history = (await api.get('/api/history?days=30&limit=5')).body;
    assert.equal(history.days, 30);
    assert.equal(history.plays.length, 2, 'the old play from 2025 is outside 30 days');
    assert.equal(history.plays[0].title, 'First Light');
    assert.equal(history.plays[0].counted, true);
    const narrow = (await api.get('/api/history?days=3650&limit=1')).body;
    assert.equal(narrow.plays.length, 1);
    const all = (await api.get('/api/history?days=3650&limit=10')).body;
    assert.equal(all.plays.length, 3);
    assert.equal(all.plays[2].sessionId, 'sess-ferry-a');
    const badDays = (await api.get('/api/history?days=abc&limit=99999')).body;
    assert.equal(badDays.days, 30, 'invalid days falls back to 30');
    assert.equal(badDays.limit, 1000, 'limit is clamped');

    // Lyrics + like + history survive a restart, and the FTS index still works.
    app.store.setTrackLyrics(ferry.id, { plain: 'restart keeps these lyrics searchable', syncedJson: null, source: 'manual' });
    app.store.setLyricsOffset(ferry.id, 250);
    await app.close();
    ({ app, baseUrl } = await startTestServer({ dataDir }));
    api = apiClient(baseUrl);
    assert.equal(app.store.schemaVersion(), SCHEMA_VERSION);
    const after = (await api.get('/api/library')).body;
    const firstAfter = after.tracks.find((track) => track.id === first.id);
    assert.equal(firstAfter.liked, true, 'liked survives restart');
    const viewsAfter = (await api.get('/api/smart-views')).body.views;
    assert.equal(viewsAfter.find((view) => view.key === 'liked').count, 2);
    const searchAfter = (await api.get('/api/search?q=searchable')).body;
    assert.equal(searchAfter.tracks[0].id, ferry.id, 'lyrics FTS survives restart');
    const lyricsAfter = (await api.get(`/api/tracks/${ferry.id}/lyrics`)).body;
    assert.equal(lyricsAfter.offsetMs, 250, 'lyrics offset survives restart');
    assert.equal((await api.get('/api/history?days=30&limit=10')).body.plays.length, 2, 'history survives restart');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('lyrics: embedded tag, .lrc sidecar, offset, LRCLIB cache, and offline guard', async () => {
  // Pure parser checks.
  const parsed = parseLrc('[ar:Test]\n[00:01.00][00:03.00]Repeat line\n[01:02.50]Later line\nplain footer line');
  assert.deepEqual(parsed.synced, [
    { timeMs: 1000, text: 'Repeat line' },
    { timeMs: 3000, text: 'Repeat line' },
    { timeMs: 62500, text: 'Later line' },
  ]);
  assert.match(parsed.plain, /plain footer line/);
  const colonFrac = classifyLyrics('[00:02:50]Colon fraction');
  assert.equal(colonFrac.synced[0].timeMs, 2500);
  const plainOnly = classifyLyrics('Just words\nNo timestamps');
  assert.equal(plainOnly.hasSynced, false);
  assert.equal(plainOnly.plain, 'Just words\nNo timestamps');
  assert.equal(classifyLyrics('   '), null);

  const dataDir = tempDir('galaxy-lyrics-');
  const srcDir = tempDir('galaxy-lyrics-src-');
  let fetchCalls = [];
  const fakeFetch = async (url, init) => {
    fetchCalls.push({ url: String(url), headers: init?.headers || {} });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        syncedLyrics: '[00:02.00]Fetched from the cloud\n[00:04.50]Second fetched line',
        plainLyrics: 'Fetched from the cloud\nSecond fetched line',
      }),
    };
  };
  const { app, baseUrl } = await startTestServer({ dataDir, offline: true, lyricsOverrides: { fetch: fakeFetch } });
  const api = apiClient(baseUrl);
  try {
    // 1. Embedded lyrics tag (USLT) imported with the file.
    const embedFile = generateSineMp3(path.join(srcDir, 'Lyric Tag Song.mp3'), {
      title: 'Lyric Tag Song',
      artist: 'Tag Singer',
      lyrics: '[00:01.00]Embedded first line\n[00:02.50]Embedded second line',
    });
    const imp = await api.post('/api/imports', { sourceType: 'local', total: 1 });
    const uploaded = await api.upload(`/api/imports/${imp.body.id}/files?name=${encodeURIComponent('Tag Singer - Lyric Tag Song.mp3')}`, fs.readFileSync(embedFile));
    assert.equal(uploaded.body.status, 'imported', JSON.stringify(uploaded.body));
    await api.post(`/api/imports/${imp.body.id}/finish`, {});
    const tagTrack = uploaded.body.track;
    let lyrics = await api.get(`/api/tracks/${tagTrack.id}/lyrics`);
    assert.equal(lyrics.status, 200);
    assert.equal(lyrics.body.source, 'embedded');
    assert.equal(lyrics.body.hasLyrics, true);
    assert.deepEqual(lyrics.body.synced, [
      { timeMs: 1000, text: 'Embedded first line' },
      { timeMs: 2500, text: 'Embedded second line' },
    ]);
    assert.match(lyrics.body.plain, /Embedded first line/);
    assert.equal(lyrics.body.offsetMs, 0);
    // Embedded lyrics are searchable as a phrase.
    let search = await api.get(`/api/search?q=${encodeURIComponent('"embedded second line"')}`);
    assert.deepEqual(search.body.tracks.map((track) => track.id), [tagTrack.id]);
    assert.ok(search.body.snippets[tagTrack.id].fields.includes('lyrics'));

    // Offline mode blocks online lookup with a clear message and makes no network call.
    fetchCalls = [];
    const blocked = await api.post(`/api/tracks/${tagTrack.id}/lyrics/resolve`, { online: true });
    assert.equal(blocked.status, 200);
    assert.equal(fetchCalls.length, 0, 'offline mode never calls LRCLIB');

    // 2. .lrc sidecar beside the managed file.
    const fixtures = await importFixtureSet(app, api);
    assert.equal(fixtures.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    const lowGravity = library.tracks.find((track) => track.title === 'Low Gravity');
    const managedFile = app.store.getTrackFile(firstLight.id).file_path;
    const sidecarFile = managedFile.replace(/\.mp3$/i, '.lrc');
    fs.writeFileSync(sidecarFile, '[ar:Nova Vale]\n[00:03.00]Sidecar line one\n[00:06.50]Sidecar line two\n');
    lyrics = (await api.get(`/api/tracks/${firstLight.id}/lyrics`)).body;
    assert.equal(lyrics.source, 'sidecar');
    assert.deepEqual(lyrics.synced, [
      { timeMs: 3000, text: 'Sidecar line one' },
      { timeMs: 6500, text: 'Sidecar line two' },
    ]);
    assert.match(lyrics.plain, /Sidecar line one/);
    search = await api.get(`/api/search?q=${encodeURIComponent('sidecar line')}`);
    assert.deepEqual(search.body.tracks.map((track) => track.id), [firstLight.id]);

    // Offset adjust: delta steps and clamping, persisted across restart.
    let offset = (await api.post(`/api/tracks/${firstLight.id}/lyrics/offset`, { deltaMs: 500 })).body;
    assert.equal(offset.offsetMs, 500);
    offset = (await api.post(`/api/tracks/${firstLight.id}/lyrics/offset`, { deltaMs: -700 })).body;
    assert.equal(offset.offsetMs, -200);
    offset = (await api.post(`/api/tracks/${firstLight.id}/lyrics/offset`, { offsetMs: 99999 })).body;
    assert.equal(offset.offsetMs, 60000, 'offset clamps to one minute');
    offset = (await api.post(`/api/tracks/${firstLight.id}/lyrics/offset`, { offsetMs: -99999 })).body;
    assert.equal(offset.offsetMs, -60000);
    offset = (await api.post(`/api/tracks/${firstLight.id}/lyrics/offset`, { offsetMs: 300 })).body;
    assert.equal(offset.offsetMs, 300);

    // 3. LRCLIB lookup with a mock fetch and local cache.
    const offlineBlocked = await api.post(`/api/tracks/${lowGravity.id}/lyrics/resolve`, { online: true });
    assert.equal(offlineBlocked.body.onlineBlocked, true);
    assert.match(offlineBlocked.body.message, /Offline mode is on/);
    assert.equal(fetchCalls.length, 0);

    // Direct collect with online lookup enabled and a mocked fetch.
    fetchCalls = [];
    let collected = await collectLyrics(app.store, lowGravity.id, { offline: false, online: true, deps: { fetch: fakeFetch } });
    assert.equal(collected.source, 'lrclib');
    assert.equal(collected.synced.length, 2);
    assert.equal(collected.synced[0].text, 'Fetched from the cloud');
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].url, /^https:\/\/lrclib\.net\/api\/get\?/);
    assert.match(fetchCalls[0].url, /track_name=Low\+Gravity/);
    assert.equal(fetchCalls[0].headers['User-Agent'], LRCLIB_USER_AGENT);
    // Second lookup uses the cache and makes no request.
    app.store.setTrackLyrics(lowGravity.id, { plain: null, syncedJson: null, source: null, });
    collected = await collectLyrics(app.store, lowGravity.id, { offline: false, online: true, deps: { fetch: async () => { throw new Error('should not fetch'); } } });
    assert.equal(collected.source, 'lrclib');
    assert.equal(fetchCalls.length, 1, 'cache prevented a second request');
    // LRCLIB 404 gives a clear message.
    const noLyricsTrack = library.tracks.find((track) => track.title === 'Hourglass');
    const noMatch = await collectLyrics(app.store, noLyricsTrack.id, {
      offline: false,
      online: true,
      deps: { fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) },
    });
    assert.match(noMatch.message || '', /no lyrics|LRCLIB/i);

    // Restart: sidecar lyrics and offset persist.
    await app.close();
    const reopened = new GalaxyStore(dataDir);
    try {
      assert.equal(reopened.schemaVersion(), SCHEMA_VERSION);
      const stored = reopened.getTrackLyrics(firstLight.id);
      assert.equal(stored.source, 'sidecar');
      assert.equal(stored.offsetMs, 300);
      assert.equal(reopened.searchTracks('"sidecar line one"').tracks[0].id, firstLight.id);
    } finally {
      reopened.close();
    }
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test('m3u8 export uses relative managed paths and import reports missing files', async () => {
  const dataDir = tempDir('galaxy-m3u-');
  const { app, baseUrl } = await startTestServer({ dataDir });
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const first = library.tracks.find((track) => track.title === 'First Light');
    const ferry = library.tracks.find((track) => track.title === 'Night Ferry');
    const created = await api.post('/api/playlists', { name: 'Road Trip ✓', description: 'For the drive' });
    await api.post(`/api/playlists/${created.body.id}/tracks`, { trackId: first.id });
    await api.post(`/api/playlists/${created.body.id}/tracks`, { trackId: ferry.id });

    // Export.
    const exported = await api.get(`/api/playlists/${created.body.id}/export.m3u8`);
    assert.equal(exported.status, 200);
    assert.match(String(exported.headers.get('content-type')), /audio\/x-mpegurl/);
    assert.match(String(exported.headers.get('content-disposition')), /attachment; filename="Road Trip\.m3u8"/);
    const relFirst = path.relative(app.store.libraryDir, app.store.getTrackFile(first.id).file_path).split(path.sep).join('/');
    const relFerry = path.relative(app.store.libraryDir, app.store.getTrackFile(ferry.id).file_path).split(path.sep).join('/');
    const text = Buffer.from(exported.body).toString('utf8');
    assert.ok(text.startsWith('#EXTM3U\n#PLAYLIST:Road Trip ✓\n'));
    assert.match(text, /#EXTINF:\d+,Nova Vale - First Light\n/);
    assert.match(text, /#EXTINF:\d+,Mira Sol - Night Ferry\n/);
    assert.match(text, /#GALAXY:track_id=\d+;album=Orbit Sketches;album_artist=Nova Vale;year=2024;genre=Ambient/);
    assert.ok(text.includes(`${relFirst}\n`), `export includes relative path ${relFirst}`);
    assert.ok(text.includes(`${relFerry}\n`), `export includes relative path ${relFerry}`);
    assert.ok(!text.includes(app.store.libraryDir), 'export does not contain absolute library paths');

    // Import: exported playlist + a missing file + an absolute path + a traversal path.
    const mixed = `${text}#EXTINF:5,Nobody - Missing Song\nNobody/Nowhere/Missing Song.mp3\n#EXTINF:3,Absolute - Path\n/etc/passwd\n#EXTINF:3,Escape - Path\n../outside.mp3\n`;
    const imported = await api.post('/api/playlists/import-m3u8', { content: mixed, name: 'Imported Road' });
    assert.equal(imported.status, 201);
    assert.equal(imported.body.imported, 2);
    assert.equal(imported.body.total, 5);
    assert.equal(imported.body.playlist.name, 'Imported Road');
    assert.deepEqual(imported.body.playlist.trackIds, [first.id, ferry.id]);
    const reasons = Object.fromEntries(imported.body.missing.map((item) => [item.path, item.reason]));
    assert.equal(reasons['Nobody/Nowhere/Missing Song.mp3'], 'missing');
    assert.equal(reasons['/etc/passwd'], 'absolute_path');
    assert.equal(reasons['../outside.mp3'], 'invalid_path');
    assert.equal(imported.body.missing.length, 3);
    assert.equal((await api.get('/api/library')).body.playlists.length, 2);

    // Name falls back to the #PLAYLIST comment when no name is given.
    const byComment = await api.post('/api/playlists/import-m3u8', { content: text });
    assert.equal(byComment.status, 201);
    assert.equal(byComment.body.playlist.name, 'Road Trip ✓');

    // Errors.
    const empty = await api.post('/api/playlists/import-m3u8', { content: '#EXTM3U\n' });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'empty_m3u8');
    const noMatch = await api.post('/api/playlists/import-m3u8', { content: '#EXTM3U\n#EXTINF:1,No - Body\nNobody/Here.mp3\n' });
    assert.equal(noMatch.status, 400);
    assert.equal(noMatch.body.error.code, 'no_tracks_matched');
    assert.match(noMatch.body.error.recovery, /Nobody\/Here\.mp3/);
    const missingPlaylist = await api.get('/api/playlists/9999/export.m3u8');
    assert.equal(missingPlaylist.status, 404);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('measured search speed on 1000 tracks (required) and 5000 tracks (stretch)', async () => {
  const queries = ['aurora', 'drift', 'track 0042', 'artist 03', '"midnight city"', 'record 0015'];
  const measure = async (count) => {
    const dataDir = tempDir(`galaxy-perf-${count}-`);
    const { app, baseUrl } = await startTestServer({ dataDir });
    const api = apiClient(baseUrl);
    try {
      const seedStarted = performance.now();
      seedPerfTracks(app.store, count);
      const seedMs = performance.now() - seedStarted;
      // Warm up once.
      app.store.searchTracks('aurora');
      const storeTimes = [];
      let auroraCount = 0;
      let lyricsCount = 0;
      for (let round = 0; round < 8; round += 1) {
        for (const q of queries) {
          const started = performance.now();
          const result = app.store.searchTracks(q);
          storeTimes.push(performance.now() - started);
          if (q === 'aurora') auroraCount = result.total;
          if (q === '"midnight city"') lyricsCount = result.total;
        }
      }
      // HTTP round trip, including JSON serialisation of the ranked tracks.
      await api.get('/api/search?q=aurora');
      const httpTimes = [];
      for (let round = 0; round < 8; round += 1) {
        const started = performance.now();
        const response = await api.get('/api/search?q=aurora');
        httpTimes.push(performance.now() - started);
        assert.equal(response.status, 200);
        assert.equal(response.body.total, auroraCount);
      }
      // Confirm the index is really working on this data set.
      assert.ok(auroraCount > 0, 'aurora returns matches');
      assert.ok(lyricsCount > 0, 'lyrics phrase returns matches');
      assert.equal(lyricsCount, Math.ceil(count / 10), 'every tenth track has the midnight city lyric');
      const summary = {
        tracks: count,
        seedMs: Math.round(seedMs),
        queries: storeTimes.length,
        storeMedianMs: Number(median(storeTimes).toFixed(2)),
        storeP95Ms: Number(percentile(storeTimes, 95).toFixed(2)),
        storeMaxMs: Number(percentile(storeTimes, 100).toFixed(2)),
        httpMedianMs: Number(median(httpTimes).toFixed(2)),
        httpMaxMs: Number(percentile(httpTimes, 100).toFixed(2)),
        auroraResults: auroraCount,
        lyricsPhraseResults: lyricsCount,
      };
      return summary;
    } finally {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };

  const perf1000 = await measure(1000);
  console.log(`[perf-1000] ${JSON.stringify(perf1000)}`);
  assert.ok(perf1000.storeMedianMs < 50, `1000-track store search median ${perf1000.storeMedianMs} ms should be under 50 ms`);
  assert.ok(perf1000.storeP95Ms < 50, `1000-track store search p95 ${perf1000.storeP95Ms} ms should be under 50 ms`);
  assert.ok(perf1000.httpMedianMs < 250, `1000-track HTTP search median ${perf1000.httpMedianMs} ms should stay interactive`);

  const perf5000 = await measure(5000);
  console.log(`[perf-5000] ${JSON.stringify(perf5000)}`);
  assert.ok(perf5000.storeMedianMs < 200, `5000-track stretch median ${perf5000.storeMedianMs} ms should be under 200 ms`);
});
