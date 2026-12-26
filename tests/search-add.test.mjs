import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRights, RIGHTS } from '../server/searchAdd.mjs';
import { apiClient, importFixtureSet, startTestServer } from './helpers.mjs';

function mockResponse(payload, ok = true) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => payload,
    headers: { get: () => 'application/json' },
  };
}

function musicbrainzPayload() {
  return {
    recordings: [
      {
        id: 'rec-free',
        title: 'Open Skies',
        'artist-credit': [{ name: 'Public Domain Players' }],
        releases: [{ title: 'Free Recordings', date: '1999', status: 'Official' }],
        score: 98,
        rights: 'public_domain',
      },
      {
        id: 'rec-unknown',
        title: 'Maybe Later',
        'artist-credit': [{ name: 'The Unclear' }],
        releases: [{ title: 'No Rights Metadata', date: '2004', status: 'Official' }],
        score: 91,
      },
      {
        id: 'rec-blocked',
        title: 'Paid Only',
        'artist-credit': [{ name: 'Commercial Label' }],
        releases: [{ title: 'All Rights Reserved', date: '2008', status: 'Official' }],
        score: 88,
        rights: 'blocked_for_commercial_download',
      },
      {
        id: 'rec-duplicate',
        title: 'First Light',
        'artist-credit': [{ name: 'Aurora Skies' }],
        releases: [{ title: 'Fixture Album', date: '2020', status: 'Official' }],
        score: 85,
        rights: 'public_domain',
      },
    ],
  };
}

test('rights classifier: only explicit free/public domain is confirmed; blocked blocks; everything else is unknown', () => {
  assert.equal(classifyRights({ rights: 'public_domain' }).state, 'confirmed_free');
  assert.equal(classifyRights({ rights: 'cc0' }).state, 'confirmed_free');
  assert.equal(classifyRights({ rights: 'blocked_for_commercial_download' }).state, 'blocked');
  assert.equal(classifyRights({ rights: 'All rights reserved' }).state, 'blocked');
  assert.equal(classifyRights({ rights: 'unknown' }).state, 'unknown');
  assert.equal(classifyRights({ rights: '' }).state, 'unknown');
  assert.equal(classifyRights({}).state, 'unknown');
  assert.equal(classifyRights({ rights: 'some custom license' }).state, 'unknown');
  assert.equal(RIGHTS.unknown.label, 'Unknown rights');
});

test('search/add API: rights states, cache, duplicate, offline, wishlist add and blocked rejection', async () => {
  const fetchCalls = [];
  let currentPayload = musicbrainzPayload();
  const fixtureFetch = async (url) => {
    fetchCalls.push(String(url));
    return mockResponse(currentPayload);
  };
  const { app, dataDir, baseUrl } = await startTestServer({
    searchOptions: { fetchImpl: fixtureFetch, offline: false, fixtureLabel: true },
  });
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const existing = library.tracks[0];
    currentPayload = musicbrainzPayload();
    currentPayload.recordings[3].title = existing.title;
    currentPayload.recordings[3]['artist-credit'] = [{ name: existing.artist }];

    const search = await api.get('/api/search/add?title=Open%20Skies&artist=Public%20Domain');
    assert.equal(search.status, 200);
    assert.equal(search.body.state, 'ok');
    assert.equal(search.body.fixture, true, 'fixture/mock source data is labeled');
    assert.equal(search.body.results.length, 4);
    const free = search.body.results.find((row) => row.recordingId === 'rec-free');
    const unknown = search.body.results.find((row) => row.recordingId === 'rec-unknown');
    const blocked = search.body.results.find((row) => row.recordingId === 'rec-blocked');
    const duplicate = search.body.results.find((row) => row.recordingId === 'rec-duplicate');
    assert.equal(free.rightsState, 'confirmed_free');
    assert.equal(free.canAdd, true);
    assert.equal(unknown.rightsState, 'unknown');
    assert.equal(unknown.canAdd, true, 'unknown can go to the wishlist, but is not a green light');
    assert.equal(blocked.rightsState, 'blocked');
    assert.equal(blocked.canAdd, false);
    assert.equal(blocked.blockedForAdd, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.canAdd, false);
    assert.equal(duplicate.duplicateTrackId, existing.id);
    assert.match(duplicate.duplicateLabel, /Already in your library/);
    assert.match(free.sourceUrl, /^https:\/\/musicbrainz\.org\/recording\//);

    const cached = await api.get('/api/search/add?title=Open%20Skies&artist=Public%20Domain');
    assert.equal(cached.status, 200);
    assert.equal(cached.body.cached, true);
    assert.equal(cached.body.network, false);
    assert.equal(fetchCalls.length, 1, 'second search uses the cache, not the network');

    const empty = await api.get('/api/search/add?title=Nothing%20Matches&artist=Nobody');
    assert.equal(empty.status, 200);
    assert.equal(empty.body.state, 'ok', 'same mocked source still returns results');

    const addFree = await api.post('/api/search/wishlist', {
      title: free.title,
      artist: free.artist,
      album: free.album,
      year: free.year,
      source: free.source,
      sourceUrl: free.sourceUrl,
      rightsState: free.rightsState,
      rightsEvidence: free.rightsEvidence,
    });
    assert.equal(addFree.status, 201);
    assert.equal(addFree.body.entry.rightsState, 'confirmed_free');
    assert.equal(addFree.body.entry.sourceUrl, free.sourceUrl);
    assert.equal(addFree.body.entry.downloadClaim, false);
    assert.equal(addFree.body.entry.wishlistOnly, true);

    const addUnknown = await api.post('/api/search/wishlist', {
      title: unknown.title,
      artist: unknown.artist,
      source: unknown.source,
      sourceUrl: unknown.sourceUrl,
      rightsState: unknown.rightsState,
      rightsEvidence: unknown.rightsEvidence,
    });
    assert.equal(addUnknown.status, 201);
    assert.equal(addUnknown.body.entry.rightsState, 'unknown', 'unknown stays unknown and never turns into a green light');

    const spoofed = await api.post('/api/search/wishlist', {
      title: 'Claimed Free Without Evidence',
      artist: 'Spoof Test',
      source: 'MusicBrainz',
      sourceUrl: 'https://musicbrainz.org/recording/rec-spoof',
      rightsState: 'confirmed_free',
    });
    assert.equal(spoofed.status, 201);
    assert.equal(spoofed.body.entry.rightsState, 'unknown', 'confirmed_free needs explicit source evidence');

    const addBlocked = await api.post('/api/search/wishlist', {
      title: blocked.title,
      artist: blocked.artist,
      source: blocked.source,
      sourceUrl: blocked.sourceUrl,
      rightsState: blocked.rightsState,
      rightsEvidence: blocked.rightsEvidence,
    });
    assert.equal(addBlocked.status, 400);
    assert.equal(addBlocked.body.error.code, 'rights_blocked');

    const duplicateAdd = await api.post('/api/search/wishlist', {
      title: free.title,
      artist: free.artist,
      source: free.source,
      sourceUrl: free.sourceUrl,
      rightsState: free.rightsState,
      rightsEvidence: free.rightsEvidence,
    });
    assert.equal(duplicateAdd.status, 200);
    assert.equal(duplicateAdd.body.alreadyAdded, true);

    const list = await api.get('/api/search/wishlist');
    assert.equal(list.status, 200);
    assert.equal(list.body.count, 3);
    assert.equal(list.body.downloadClaim, false);
    assert.equal(list.body.wishlistOnly, true);
    assert.ok(list.body.entries.every((entry) => entry.sourceUrl && entry.rightsState && entry.downloadClaim === false));
  } finally {
    await app.close();
  }

  const offline = await startTestServer({ dataDir, offline: true });
  try {
    const offlineApi = apiClient(offline.baseUrl);
    const search = await offlineApi.get('/api/search/add?title=Fresh%20Title&artist=Nobody');
    assert.equal(search.status, 200);
    assert.equal(search.body.state, 'no_network');
    assert.equal(search.body.offline, true);
    assert.equal(search.body.results.length, 0);
  } finally {
    await offline.app.close();
  }
});

test('search/add API: empty state, network failure, missing query, and local lossy file keeps its lossy ceiling', async () => {
  const emptyServer = await startTestServer({
    searchOptions: { fetchImpl: async () => mockResponse({ recordings: [] }), offline: false },
  });
  const emptyApi = apiClient(emptyServer.baseUrl);
  try {
    const empty = await emptyApi.get('/api/search/add?title=No%20Such%20Track&artist=Nobody');
    assert.equal(empty.status, 200);
    assert.equal(empty.body.state, 'empty');
    assert.equal(empty.body.results.length, 0);

    const missing = await emptyApi.get('/api/search/add?title=&artist=');
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'search_query_missing');
  } finally {
    await emptyServer.app.close();
  }

  const failedServer = await startTestServer({
    searchOptions: {
      fetchImpl: async () => {
        throw new Error('network down');
      },
      offline: false,
    },
  });
  const failedApi = apiClient(failedServer.baseUrl);
  try {
    const failed = await failedApi.get('/api/search/add?title=Any%20Title&artist=Any%20Artist');
    assert.equal(failed.status, 200);
    assert.equal(failed.body.state, 'no_network');
    assert.equal(failed.body.results.length, 0);
  } finally {
    await failedServer.app.close();
  }

  const localServer = await startTestServer();
  const localApi = apiClient(localServer.baseUrl);
  try {
    const imported = await importFixtureSet(localServer.app, localApi);
    assert.equal(imported.finished.imported, 10);
    const library = (await localApi.get('/api/library')).body;
    const mp3 = library.tracks.find((track) => track.sourceType === 'local');
    assert.ok(mp3, 'fixture import produced a local track');
    const analyzed = await localApi.post(`/api/tracks/${mp3.id}/quality/analyze`, {});
    assert.equal(analyzed.status, 200);
    assert.equal(analyzed.body.quality.qualityLabel, 'lossy_source_ceiling', 'a lossy local file stays a lossy source');
    assert.equal(analyzed.body.quality.sourceCeiling, 'lossy_source');
  } finally {
    await localServer.app.close();
  }
});
