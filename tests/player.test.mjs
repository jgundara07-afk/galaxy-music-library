import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GalaxyStore, SCHEMA_VERSION, BUILTIN_EQ_PRESETS } from '../server/db.mjs';
import { createGalaxyServer } from '../server/index.mjs';
import { clampReplayGainDb, gainFromMeanVolume, parseMeanVolume, parseReplayGainTag, enrichReplayGain } from '../server/replaygain.mjs';
import { apiClient, importFixtureSet, startTestServer, tempDir } from './helpers.mjs';

const ZERO_BANDS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

test('migration v4 seeds the EQ preset table and the player API starts flat', async () => {
  const { app, baseUrl } = await startTestServer();
  try {
    assert.ok(SCHEMA_VERSION >= 4, 'schema version includes the player migration');
    assert.equal(app.store.schemaVersion(), SCHEMA_VERSION);
    const api = apiClient(baseUrl);
    const player = await api.get('/api/player');
    assert.equal(player.status, 200);
    assert.equal(player.body.eq.presetName, 'Flat');
    assert.equal(player.body.eq.preampDb, 0);
    assert.deepEqual(player.body.eq.bands, ZERO_BANDS);
    assert.equal(player.body.eq.limiter, true);
    assert.equal(player.body.crossfadeSec, 0);
    assert.equal(player.body.replayGainMode, 'off');
    assert.deepEqual(
      player.body.eq.presets.filter((preset) => preset.isBuiltin).map((preset) => preset.name),
      ['Flat', 'Bass', 'Treble', 'Vocal', 'Galaxy'],
    );
    for (const preset of BUILTIN_EQ_PRESETS) {
      assert.equal(preset.bands.length, 10);
      assert.ok(preset.bands.every((gain) => gain >= -12 && gain <= 12));
    }
  } finally {
    await app.close();
  }
});

test('EQ state, user presets, validation, built-in protection, crossfade, and ReplayGain mode persist across a restart', async () => {
  const dataDir = tempDir('galaxy-player-');
  let app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
  await app.start(0);
  let baseUrl = app.url;
  let api = apiClient(baseUrl);
  try {
    const presets = (await api.get('/api/player')).body.eq.presets;
    const bass = presets.find((preset) => preset.name === 'Bass');
    assert.ok(bass, 'Bass preset seeded');

    // Apply the built-in Bass preset.
    const applied = await api.raw('PUT', '/api/player/eq', {
      body: { presetName: 'Bass', preampDb: bass.preampDb, bands: bass.bands },
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.presetName, 'Bass');
    assert.deepEqual(applied.body.bands, bass.bands);
    assert.equal(applied.body.preampDb, -2);

    // Validation clamps out-of-range values instead of accepting them.
    const clamped = await api.raw('PUT', '/api/player/eq', {
      body: { presetName: 'Loud', preampDb: 99, bands: [40, -40, 3, 0, 0, 0, 0, 0, 0, 0] },
    });
    assert.equal(clamped.status, 200);
    assert.equal(clamped.body.preampDb, 12);
    assert.equal(clamped.body.bands[0], 12);
    assert.equal(clamped.body.bands[1], -12);
    assert.equal(clamped.body.bands.length, 10);

    // Save a user preset.
    const customBands = [2, 1.5, 1, 0, -1, -0.5, 0, 1, 2, 2.5];
    const saved = await api.post('/api/player/eq/presets', { name: 'Night drive', preampDb: -1.5, bands: customBands });
    assert.equal(saved.status, 201);
    assert.equal(saved.body.preset.isBuiltin, false);
    assert.equal(saved.body.preset.name, 'Night drive');
    assert.deepEqual(saved.body.preset.bands, customBands);
    assert.equal(saved.body.state.presetName, 'Night drive');
    assert.equal(saved.body.state.preampDb, -1.5);

    // Built-in names cannot be overwritten or deleted; empty names are rejected.
    const overwrite = await api.post('/api/player/eq/presets', { name: 'Flat', preampDb: 0, bands: customBands });
    assert.equal(overwrite.status, 400);
    assert.equal(overwrite.body.error.code, 'preset_builtin');
    const emptyName = await api.post('/api/player/eq/presets', { name: '   ', preampDb: 0, bands: customBands });
    assert.equal(emptyName.status, 400);
    assert.equal(emptyName.body.error.code, 'preset_name_required');
    const deleteBuiltin = await api.delete(`/api/player/eq/presets/${bass.id}`);
    assert.equal(deleteBuiltin.status, 400);
    assert.equal(deleteBuiltin.body.error.code, 'preset_builtin');

    // Re-saving the same user preset name updates it in place.
    const updated = await api.post('/api/player/eq/presets', { name: 'night drive', preampDb: -1, bands: customBands.map((gain) => gain + 0.5) });
    assert.equal(updated.status, 201);
    assert.equal(updated.body.preset.id, saved.body.preset.id);
    const userPresets = updated.body.presets.filter((preset) => !preset.isBuiltin);
    assert.equal(userPresets.length, 1, 'same name updates instead of duplicating');

    // Player settings: crossfade range and ReplayGain modes.
    const settings = await api.raw('PUT', '/api/player/settings', { body: { crossfadeSec: 4.5, replayGainMode: 'track' } });
    assert.equal(settings.status, 200);
    assert.equal(settings.body.crossfadeSec, 4.5);
    assert.equal(settings.body.replayGainMode, 'track');
    const tooLong = await api.raw('PUT', '/api/player/settings', { body: { crossfadeSec: 30 } });
    assert.equal(tooLong.body.crossfadeSec, 12);
    const goodFade = await api.raw('PUT', '/api/player/settings', { body: { crossfadeSec: 3 } });
    assert.equal(goodFade.body.crossfadeSec, 3);
    const badMode = await api.raw('PUT', '/api/player/settings', { body: { replayGainMode: 'loud' } });
    assert.equal(badMode.status, 400);
    assert.equal(badMode.body.error.code, 'invalid_replaygain_mode');
    const albumMode = await api.raw('PUT', '/api/player/settings', { body: { replayGainMode: 'album' } });
    assert.equal(albumMode.body.replayGainMode, 'album');
    assert.equal(albumMode.body.crossfadeSec, 3, 'partial update keeps crossfade');

    // The queue and position live in SQLite, so a new origin still restores them.
    const savedSession = {
      queue: [7, 3, 5, 1],
      queueIndex: 2,
      currentTrackId: 5,
      positionMs: 61234,
      shuffle: true,
      repeatMode: 'all',
      volume: 0.65,
      muted: false,
      contextLabel: 'Late night orbit',
    };
    const sessionSaved = await api.raw('PUT', '/api/player/session', { body: savedSession });
    assert.equal(sessionSaved.status, 200);
    assert.deepEqual(sessionSaved.body.queue, savedSession.queue);
    assert.equal(sessionSaved.body.positionMs, 61234);
    const sessionInvalid = await api.raw('PUT', '/api/player/session', {
      body: { queue: ['x', -1, 2.5], queueIndex: 99, currentTrackId: 'nope', positionMs: -50, volume: 9, repeatMode: 'loop' },
    });
    assert.equal(sessionInvalid.status, 200);
    assert.deepEqual(sessionInvalid.body.queue, []);
    assert.equal(sessionInvalid.body.queueIndex, 0);
    assert.equal(sessionInvalid.body.currentTrackId, null);
    assert.equal(sessionInvalid.body.positionMs, 0);
    assert.equal(sessionInvalid.body.volume, 1);
    assert.equal(sessionInvalid.body.repeatMode, 'off');
    await api.raw('PUT', '/api/player/session', { body: savedSession });

    // Backup export carries the EQ presets, player state, and SQLite session.
    const backup = (await api.get('/api/backup')).body;
    assert.ok(Array.isArray(backup.eqPresets) && backup.eqPresets.length >= 6, 'backup has EQ presets');
    assert.equal(backup.player.crossfadeSec, 3);
    assert.equal(backup.player.replayGainMode, 'album');
    assert.equal(backup.player.eq.presetName, 'Night drive');
    assert.deepEqual(backup.player.session.queue, savedSession.queue);
    assert.equal(backup.player.session.positionMs, 61234);
    assert.equal(backup.playerSession.currentTrackId, 5);

    // Restart on a new port (a new origin for the browser): everything comes back from SQLite.
    await app.close();
    app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
    await app.start(0);
    baseUrl = app.url;
    api = apiClient(baseUrl);
    const restored = (await api.get('/api/player')).body;
    assert.equal(restored.eq.presetName, 'Night drive');
    assert.equal(restored.eq.preampDb, -1);
    assert.deepEqual(restored.eq.bands, customBands.map((gain) => gain + 0.5));
    assert.equal(restored.crossfadeSec, 3);
    assert.equal(restored.replayGainMode, 'album');
    assert.ok(restored.session, 'session is stored in SQLite');
    assert.deepEqual(restored.session.queue, savedSession.queue);
    assert.equal(restored.session.queueIndex, 2);
    assert.equal(restored.session.currentTrackId, 5);
    assert.equal(restored.session.positionMs, 61234);
    assert.equal(restored.session.shuffle, true);
    assert.equal(restored.session.repeatMode, 'all');
    assert.equal(restored.session.volume, 0.65);
    assert.equal(restored.session.contextLabel, 'Late night orbit');
    const restoredUser = restored.eq.presets.find((preset) => preset.name.toLowerCase() === 'night drive');
    assert.ok(restoredUser && !restoredUser.isBuiltin, 'user preset persisted');

    // Deleting the active user preset resets the active EQ to Flat.
    const removed = await api.delete(`/api/player/eq/presets/${restoredUser.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.eq.presetName, 'Flat');
    assert.equal(removed.body.eq.presets.some((preset) => preset.name.toLowerCase() === 'night drive'), false);
    const missing = await api.delete(`/api/player/eq/presets/${restoredUser.id}`);
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('ReplayGain: tag parsing, volumedetect estimate, clamped gain, and values stored at import', async () => {
  // Pure parsing helpers.
  assert.equal(parseReplayGainTag('-3.50 dB'), -3.5);
  assert.equal(parseReplayGainTag('+2.1 dB'), 2.1);
  assert.equal(parseReplayGainTag('not a gain'), null);
  assert.equal(parseReplayGainTag(null), null);
  assert.equal(clampReplayGainDb(25), 12);
  assert.equal(clampReplayGainDb(-25), -12);
  assert.equal(clampReplayGainDb('x'), 0);
  assert.equal(gainFromMeanVolume(-18), 0);
  assert.equal(gainFromMeanVolume(-8), -10);
  assert.equal(gainFromMeanVolume(-40), 12, 'very quiet files are clamped to +12 dB');
  assert.equal(gainFromMeanVolume(5), -12, 'loud files are clamped to -12 dB');
  assert.equal(parseMeanVolume('[Parsed_volumedetect_0] mean_volume: -22.4 dB'), -22.4);
  assert.equal(parseMeanVolume('no measurement here'), null);

  // Tag path wins over measurement.
  const calls = [];
  const fakeStore = {
    rows: new Map(),
    setTrackReplayGain(trackId, value) {
      this.rows.set(trackId, value);
      return { id: trackId };
    },
  };
  const tagged = await enrichReplayGain(
    fakeStore,
    1,
    '/tmp/tagged.mp3',
    { format: { tags: { REPLAYGAIN_TRACK_GAIN: '-4.20 dB', replaygain_album_gain: '+1 dB' } } },
    { runProcess: async (...args) => calls.push(args) },
  );
  assert.equal(tagged.source, 'tag');
  assert.equal(tagged.trackGainDb, -4.2);
  assert.equal(tagged.albumGainDb, 1);
  assert.equal(calls.length, 0, 'no ffmpeg call when the tag exists');

  // Estimate path uses ffmpeg volumedetect when no tag exists.
  const estimated = await enrichReplayGain(
    fakeStore,
    2,
    '/tmp/quiet.mp3',
    { format: { tags: {} } },
    { runProcess: async () => ({ code: 0, stderr: '[Parsed_volumedetect_0] mean_volume: -26.0 dB\nmax_volume: -6.0 dB' }) },
  );
  assert.equal(estimated.source, 'estimate');
  assert.equal(estimated.trackGainDb, 8, '-18 dBFS target minus -26 dBFS measured = +8 dB');
  assert.equal(estimated.albumGainDb, null);
  assert.equal(fakeStore.rows.get(2).source, 'estimate');

  // Tag values above the safe clamp are stored clamped.
  const loud = await enrichReplayGain(fakeStore, 3, '/tmp/loud.mp3', { format: { tags: { replaygain_track_gain: '+18 dB' } } }, {});
  assert.equal(loud.trackGainDb, 12);

  // Real import stores a finite ReplayGain estimate on every imported fixture.
  const { app, baseUrl } = await startTestServer();
  try {
    const api = apiClient(baseUrl);
    const imported = await importFixtureSet(app, api, 2);
    assert.equal(imported.finished.imported, 2);
    const library = (await api.get('/api/library')).body;
    for (const track of library.tracks) {
      assert.ok(typeof track.replayGainTrackDb === 'number' && Number.isFinite(track.replayGainTrackDb), `${track.title} has a ReplayGain value`);
      assert.ok(track.replayGainTrackDb >= -12 && track.replayGainTrackDb <= 12, `${track.title} gain is clamped`);
      assert.equal(track.replayGainSource, 'estimate');
      assert.equal(track.replayGainAlbumDb, null);
    }
  } finally {
    await app.close();
  }
});

test('upgrading a version 3 database adds the player schema with a backup', () => {
  const dataDir = tempDir('galaxy-player-upgrade-');
  // Build a database at schema v3 by removing the v4 migration objects after a fresh create.
  const store = new GalaxyStore(dataDir);
  store.close();
  const db = new DatabaseSync(path.join(dataDir, 'galaxy.db'));
  db.exec('DROP TABLE IF EXISTS eq_presets');
  db.exec('PRAGMA user_version = 3');
  db.close();
  const reopened = new GalaxyStore(dataDir);
  try {
    assert.equal(reopened.schemaVersion(), SCHEMA_VERSION);
    const names = reopened.listEqPresets().map((preset) => preset.name);
    assert.deepEqual(names.slice(0, 5), ['Flat', 'Bass', 'Treble', 'Vocal', 'Galaxy']);
    const backups = fs.readdirSync(path.join(dataDir, 'Backups')).filter((file) => file.startsWith(`galaxy-pre-v${SCHEMA_VERSION}-`) && file.endsWith('.db'));
    assert.ok(backups.length >= 1, 'pre-migration backup written');
  } finally {
    reopened.close();
  }
});
