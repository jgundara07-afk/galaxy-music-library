import test from 'node:test';
import assert from 'node:assert/strict';
import { apiClient, startTestServer } from './helpers.mjs';
import { classifyYouTubePlaylistError } from '../server/tools.mjs';

const STUB_URL = 'https://www.youtube.com/playlist?list=PLfixture0001';

async function waitForJob(api, id, predicate, timeoutMs = 15000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const res = await api.get(`/api/youtube/playlists/imports/${id}`);
    last = res.body.job;
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for playlist job. Last state: ${JSON.stringify(last)}`);
}

test('YouTube playlist: expansion has lines, order, duration, channel and thumbnail; unknown and blocked rights never download', async () => {
  let downloads = 0;
  const { app, baseUrl } = await startTestServer({
    youtubePlaylistOptions: {
      fixture: true,
      downloadDelayMs: 5,
      downloadEntry: async () => {
        downloads += 1;
        throw new Error('No download may start for unknown or blocked rights.');
      },
    },
  });
  const api = apiClient(baseUrl);
  try {
    const bad = await api.post('/api/youtube/playlists/expand', { url: 'https://www.youtube.com/watch?v=FIXTURE0001' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'link_not_playlist');

    const expanded = await api.post('/api/youtube/playlists/expand', { url: STUB_URL });
    assert.equal(expanded.status, 200, JSON.stringify(expanded.body));
    const preview = expanded.body;
    assert.equal(preview.fixture, true);
    assert.match(preview.fixtureLabel, /Fixture playlist stub/);
    assert.equal(preview.count, 7);
    assert.deepEqual(preview.entries.map((entry) => entry.order), [1, 2, 3, 4, 5, 6, 7]);
    for (const entry of preview.entries) {
      assert.ok(entry.videoId.length === 11);
      assert.ok(entry.durationMs > 0);
      assert.match(entry.durationLabel, /^\d+:\d{2}$/);
      assert.ok(entry.channel);
      assert.match(entry.thumbnailUrl, /^data:image\/svg\+xml/);
      assert.ok(['confirmed_free', 'unknown', 'blocked'].includes(entry.rightsState));
    }
    const byVideo = Object.fromEntries(preview.entries.map((entry) => [entry.videoId, entry]));
    assert.equal(byVideo.FIXTURE0001.rightsState, 'confirmed_free');
    assert.equal(byVideo.FIXTURE0002.rightsState, 'confirmed_free');
    assert.equal(byVideo.FIXTURE0003.rightsState, 'unknown');
    assert.equal(byVideo.FIXTURE0004.rightsState, 'blocked');
    assert.equal(byVideo.FIXTURE0004.selectable, false);
    assert.equal(byVideo.FIXTURE0003.wishlistOnly, true);
    assert.equal(byVideo.FIXTURE0003.canDownload, false);
    assert.equal(preview.sourceCeiling.permanent, true);
    assert.equal(preview.sourceCeiling.flacUpgradeClaimed, false);

    const started = await api.post('/api/youtube/playlists/imports', {
      url: STUB_URL,
      selectedVideoIds: ['FIXTURE0003', 'FIXTURE0004', 'FIXTURE0006'],
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const job = await waitForJob(api, started.body.job.id, (entry) => entry.status === 'completed');
    assert.equal(downloads, 0, 'no download starts for unknown or blocked rights');
    assert.equal(job.imported, 0);
    assert.equal(job.failed, 0);
    assert.equal(job.wishlisted, 2, 'selected unknown entries go to the wishlist');
    assert.equal(job.blocked, 1);
    assert.equal(job.playlistId, null);
    const statuses = Object.fromEntries(job.entries.filter((entry) => entry.selected).map((entry) => [entry.videoId, entry.status]));
    assert.deepEqual(statuses, { FIXTURE0003: 'wishlist', FIXTURE0004: 'blocked', FIXTURE0006: 'wishlist' });
    assert.equal((await api.get('/api/library')).body.tracks.length, 0, 'no track was added for unknown or blocked entries');
    const wishlist = (await api.get('/api/search/wishlist')).body.entries;
    assert.equal(wishlist.length, 2);
    assert.ok(wishlist.every((entry) => entry.wishlistOnly === true && entry.downloadClaim === false && entry.rightsState === 'unknown'));
  } finally {
    await app.close();
  }
});

test('YouTube playlist: dedupe by video ID then fingerprint, source order playlist, and permanent lossy source ceiling', async () => {
  const { app, baseUrl } = await startTestServer({ youtubePlaylistOptions: { fixture: true, downloadDelayMs: 2 } });
  const api = apiClient(baseUrl);
  try {
    const first = await api.post('/api/youtube/playlists/imports', {
      url: STUB_URL,
      selectedVideoIds: ['FIXTURE0001', 'FIXTURE0002', 'FIXTURE0005'],
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const job = await waitForJob(api, first.body.job.id, (entry) => entry.status === 'completed');
    assert.equal(job.imported, 2);
    assert.equal(job.duplicateFingerprint, 1, 'same audio with a different video ID dedupes by fingerprint');
    const entry = Object.fromEntries(job.entries.filter((item) => item.selected).map((item) => [item.videoId, item]));
    assert.equal(entry.FIXTURE0001.status, 'imported');
    assert.equal(entry.FIXTURE0002.status, 'imported');
    assert.equal(entry.FIXTURE0005.status, 'duplicate_fingerprint');
    assert.equal(entry.FIXTURE0005.trackId, entry.FIXTURE0001.trackId);
    assert.match(entry.FIXTURE0005.message, /Duplicate audio fingerprint/);
    assert.equal(entry.FIXTURE0001.sourceCeiling.state, 'lossy_source_ceiling');
    assert.equal(entry.FIXTURE0001.sourceCeiling.permanent, true);
    assert.equal(entry.FIXTURE0001.sourceCeiling.flacUpgradeClaimed, false);
    assert.match(entry.FIXTURE0001.message, /No FLAC upgrade is claimed/);

    const library = (await api.get('/api/library')).body;
    assert.equal(library.tracks.length, 2, 'fingerprint duplicate is not added twice');
    assert.ok(library.tracks.every((track) => track.sourceType === 'youtube'));
    assert.ok(library.tracks.every((track) => track.sourceUrl.startsWith('https://www.youtube.com/watch?v=')));
    const playlist = library.playlists.find((item) => item.id === job.playlistId);
    assert.ok(playlist, 'Galaxy playlist was created');
    assert.deepEqual(playlist.trackIds, [entry.FIXTURE0001.trackId, entry.FIXTURE0002.trackId], 'playlist keeps source order');
    assert.match(playlist.description, /Source ceiling: lossy and permanent/);
    assert.match(playlist.description, /No FLAC upgrade is claimed/);
    assert.match(playlist.description, /Fixture playlist stub/);

    // Quality analysis keeps the source ceiling lossy and never claims a FLAC upgrade.
    const analyzed = await api.post(`/api/tracks/${entry.FIXTURE0001.trackId}/quality/analyze`, {});
    assert.equal(analyzed.status, 200, JSON.stringify(analyzed.body));
    assert.equal(analyzed.body.quality.sourceCeiling, 'lossy_source');
    assert.equal(analyzed.body.quality.qualityLabel, 'lossy_source_ceiling');
    assert.notEqual(analyzed.body.quality.qualityLabel, 'verified_lossless');

    // Re-expanding marks imported entries by video ID. A second import adds nothing.
    const again = await api.post('/api/youtube/playlists/expand', { url: STUB_URL });
    const reEntry = Object.fromEntries(again.body.entries.map((item) => [item.videoId, item]));
    assert.equal(reEntry.FIXTURE0001.duplicateByVideoId, true);
    assert.equal(reEntry.FIXTURE0001.selectable, false);
    assert.match(reEntry.FIXTURE0001.duplicateLabel, /Already in your library/);

    const second = await api.post('/api/youtube/playlists/imports', {
      url: STUB_URL,
      selectedVideoIds: ['FIXTURE0001', 'FIXTURE0002'],
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const secondJob = await waitForJob(api, second.body.job.id, (item) => item.status === 'completed');
    assert.equal(secondJob.imported, 0);
    assert.equal(secondJob.duplicateVideoId, 2, 'dedupe by video ID happens before any download');
    assert.equal(secondJob.playlistId, null);
    assert.equal((await api.get('/api/library')).body.tracks.length, 2, 'no track was added twice');
  } finally {
    await app.close();
  }
});

test('YouTube playlist: progress pause/resume/cancel, honest per-entry failure, and terminal states', async () => {
  const { app, baseUrl } = await startTestServer({ youtubePlaylistOptions: { fixture: true, downloadDelayMs: 220 } });
  const api = apiClient(baseUrl);
  try {
    const started = await api.post('/api/youtube/playlists/imports', {
      url: STUB_URL,
      selectedVideoIds: ['FIXTURE0001', 'FIXTURE0002', 'FIXTURE0007'],
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const id = started.body.job.id;
    await waitForJob(api, id, (job) => job.entries.some((entry) => entry.status === 'downloading'));
    const paused = await api.post(`/api/youtube/playlists/imports/${id}/pause`, {});
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.equal(paused.body.job.status, 'paused');
    assert.equal(paused.body.job.paused, true);
    const atPause = await waitForJob(api, id, (job) => job.status === 'paused');
    const importedAtPause = atPause.imported;
    await new Promise((resolve) => setTimeout(resolve, 520));
    const stillPaused = (await api.get(`/api/youtube/playlists/imports/${id}`)).body.job;
    assert.equal(stillPaused.status, 'paused', 'pause holds the job');
    assert.equal(stillPaused.imported, importedAtPause, 'no new entry finishes while paused');

    const resumed = await api.post(`/api/youtube/playlists/imports/${id}/resume`, {});
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.job.status, 'running');
    const finished = await waitForJob(api, id, (job) => ['completed', 'completed_with_errors', 'cancelled'].includes(job.status));
    assert.equal(finished.status, 'completed_with_errors');
    assert.equal(finished.imported, 2);
    assert.equal(finished.failed, 1);
    assert.equal(finished.processed, 3);
    const failedEntry = finished.entries.find((entry) => entry.videoId === 'FIXTURE0007');
    assert.equal(failedEntry.status, 'failed');
    assert.equal(failedEntry.error.code, 'download_failed');
    assert.match(failedEntry.message, /Nothing was added for this entry/);
    assert.equal(failedEntry.trackId, undefined);
    assert.ok(finished.playlistId, 'imported entries still form a playlist');
    const playlist = (await api.get(`/api/playlists/${finished.playlistId}`)).body;
    assert.deepEqual(playlist.trackIds, finished.playlistTrackIds);
    assert.equal(playlist.trackIds.length, 2);

    // Cancel in the middle of a second job on a fresh data directory.
    const other = await startTestServer({ youtubePlaylistOptions: { fixture: true, downloadDelayMs: 260 } });
    const api2 = apiClient(other.baseUrl);
    try {
      const job2 = await api2.post('/api/youtube/playlists/imports', {
        url: STUB_URL,
        selectedVideoIds: ['FIXTURE0001', 'FIXTURE0002', 'FIXTURE0005'],
      });
      const id2 = job2.body.job.id;
      await waitForJob(api2, id2, (job) => job.imported >= 1 && job.entries.some((entry) => entry.status === 'downloading'));
      const cancelled = await api2.post(`/api/youtube/playlists/imports/${id2}/cancel`, {});
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
      const final = await waitForJob(api2, id2, (job) => job.status === 'cancelled', 10000);
      assert.ok(final.imported >= 1 && final.imported < 3, `expected a partial import, got ${final.imported}`);
      assert.ok(final.cancelled >= 1, 'remaining queued entries are cancelled');
      assert.equal(final.processed, 3);
      for (const entry of final.entries.filter((item) => item.selected)) {
        assert.ok(['imported', 'duplicate_fingerprint', 'cancelled'].includes(entry.status), `unexpected terminal status ${entry.status}`);
        assert.notEqual(entry.status, 'downloading');
        assert.notEqual(entry.status, 'queued');
      }
      const lib2 = (await api2.get('/api/library')).body;
      assert.equal(lib2.tracks.length, final.imported, 'only entries imported before cancel exist');
      assert.ok(final.playlistId, 'partial playlist exists for imported entries');
      assert.match(final.sourceCeiling.text, /no FLAC upgrade is claimed/i);
    } finally {
      await other.app.close();
    }
  } finally {
    await app.close();
  }
});

test('YouTube playlist live errors read honestly for private, deleted, region locked and age restricted', () => {
  const cases = [
    ['ERROR: Private video. Sign in if you have access to this video', 'playlist_private', /private/i],
    ['ERROR: [youtube:tab] This playlist does not exist or was removed', 'playlist_deleted', /deleted/i],
    ['ERROR: The uploader has not made this video available in your country', 'playlist_region_locked', /region locked/i],
    ['ERROR: Sign in to confirm your age. This video may be inappropriate', 'playlist_age_restricted', /age restricted/i],
  ];
  for (const [stderr, code, message] of cases) {
    const result = classifyYouTubePlaylistError(stderr);
    assert.equal(result.code, code);
    assert.match(result.message, message);
    assert.match(result.recovery, /Nothing was downloaded/i);
    assert.doesNotMatch(result.message, /\n|Error:|Traceback/);
  }
  const other = classifyYouTubePlaylistError('some unexpected yt-dlp failure');
  assert.equal(other.code, 'playlist_failed');
  assert.match(other.recovery, /Nothing was downloaded/i);
});
