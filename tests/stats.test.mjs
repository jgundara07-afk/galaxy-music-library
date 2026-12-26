import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { apiClient, importFixtureSet, startTestServer, tempDir } from './helpers.mjs';

test('listening stats count real plays only and persist across restart', async () => {
  const dataDir = tempDir('galaxy-stats-');
  let { app, baseUrl } = await startTestServer({ dataDir });
  let api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const first = library.tracks.find((t) => t.title === 'First Light'); // 14s -> counted at 7s
    const second = library.tracks.find((t) => t.title === 'Afterglow'); // 17s -> counted at 8.5s

    const empty = (await api.get('/api/stats')).body;
    assert.equal(empty.summary.totalPlays, 0);
    assert.equal(empty.summary.listeningMs, 0);
    assert.equal(empty.summary.uniqueTracks, 0);
    assert.equal(empty.summary.topArtist, null);
    assert.equal(empty.daily.length, 14);
    assert.ok(empty.daily.every((d) => d.plays === 0));
    assert.equal(empty.topTracks.length, 0);

    // A short skip is recorded for the session but does not count as a play.
    const skip = await api.post('/api/plays', { sessionId: 'session-skip-0001', trackId: first.id, msPlayedDelta: 1500 });
    assert.equal(skip.body.counted, false);
    assert.equal((await api.get('/api/stats')).body.summary.totalPlays, 0);

    // Crossing the half-way threshold counts the same session.
    const counted = await api.post('/api/plays', { sessionId: 'session-skip-0001', trackId: first.id, msPlayedDelta: 6000 });
    assert.equal(counted.body.counted, true);
    assert.equal(counted.body.msPlayed, 7500);
    // The threshold is half the probed duration (min 1 s, max 30 s); ffprobe rounds MP3
    // duration slightly differently per build, so derive it from the stored duration.
    const expectedThreshold = Math.min(30000, Math.max(1000, Math.floor(first.durationMs * 0.5)));
    assert.ok(expectedThreshold >= 7000 && expectedThreshold <= 7100, `threshold ${expectedThreshold} ms`);
    assert.equal(counted.body.thresholdMs, expectedThreshold);
    let stats = (await api.get('/api/stats')).body;
    assert.equal(stats.summary.totalPlays, 1);
    assert.equal(stats.summary.listeningMs, 7500);
    assert.equal(stats.summary.uniqueTracks, 1);
    assert.equal(stats.summary.topArtist, 'Nova Vale');
    assert.equal(stats.topTracks[0].title, 'First Light');
    assert.equal(stats.topTracks[0].plays, 1);
    assert.equal(stats.topArtists[0].artist, 'Nova Vale');
    assert.equal(stats.topAlbums[0].album, 'Orbit Sketches');
    assert.equal(stats.recent.length, 1);
    assert.equal(stats.daily.at(-1).plays, 1);
    assert.equal(stats.daily.reduce((sum, d) => sum + d.plays, 0), 1);

    // Repeated top-up is idempotent, and completion always counts.
    await api.post('/api/plays', { sessionId: 'session-skip-0001', trackId: first.id, msPlayedDelta: 1000 });
    const completeOnly = await api.post('/api/plays', { sessionId: 'session-done-0002', trackId: second.id, msPlayedDelta: 1200, completed: true });
    assert.equal(completeOnly.body.counted, true);
    const weak = await api.post('/api/plays', { sessionId: 'session-weak-0003', trackId: second.id, msPlayedDelta: 2000 });
    assert.equal(weak.body.counted, false);

    stats = (await api.get('/api/stats')).body;
    assert.equal(stats.summary.totalPlays, 2);
    assert.equal(stats.summary.listeningMs, 7500 + 1000 + 1200);
    assert.equal(stats.summary.uniqueTracks, 2);
    assert.equal(stats.topArtists[0].artist, 'Nova Vale');
    assert.equal(stats.topArtists[0].plays, 1);

    // A third real play moves Mira Sol to the top artist.
    await api.post('/api/plays', { sessionId: 'session-mira-0004', trackId: second.id, msPlayedDelta: 9000 });
    stats = (await api.get('/api/stats')).body;
    assert.equal(stats.summary.totalPlays, 3);
    assert.equal(stats.summary.topArtist, 'Mira Sol');
    assert.equal(stats.topTracks.find((t) => t.title === 'Afterglow').plays, 2);
    assert.equal(stats.topArtists.find((a) => a.artist === 'Mira Sol').plays, 2);

    // Restart: all-time stats remain.
    await app.close();
    ({ app, baseUrl } = await startTestServer({ dataDir }));
    api = apiClient(baseUrl);
    const afterRestart = (await api.get('/api/stats')).body;
    assert.equal(afterRestart.summary.totalPlays, 3);
    assert.equal(afterRestart.summary.listeningMs, 18700);

    const cleared = await api.delete('/api/stats');
    assert.equal(cleared.body.cleared, 4); // every stored session, including the uncounted ones
    assert.equal((await api.get('/api/stats')).body.summary.totalPlays, 0);
    assert.equal((await api.get('/api/stats')).body.topTracks.length, 0);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('invalid play updates are rejected clearly', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const track = (await api.get('/api/library')).body.tracks[0];
    const shortSession = await api.post('/api/plays', { sessionId: 'abc', trackId: track.id, msPlayedDelta: 1000 });
    assert.equal(shortSession.status, 400);
    assert.equal(shortSession.body.error.code, 'invalid_play');
    const missingTrack = await api.post('/api/plays', { sessionId: 'valid-session-1234', trackId: 99999, msPlayedDelta: 1000 });
    assert.equal(missingTrack.status, 400);
    assert.equal(missingTrack.body.error.code, 'track_not_found');
    // Negative and oversized deltas are clamped, not trusted.
    const clamped = await api.post('/api/plays', { sessionId: 'clamp-session-1234', trackId: track.id, msPlayedDelta: 99999999 });
    assert.ok(clamped.body.msPlayed <= 600000);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
