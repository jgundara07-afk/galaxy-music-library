import test from 'node:test';
import assert from 'node:assert/strict';
import { TASTE_MIN_PLAYS } from '../server/tasteGraph.mjs';
import { apiClient, importFixtureSet, startTestServer } from './helpers.mjs';

async function seedPlay(api, sessionId, trackId, msPlayedDelta = 8000, completed = false) {
  const res = await api.post('/api/plays', { sessionId, trackId, msPlayedDelta, completed });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

test('taste graph: not enough plays yet is honest, real counts only, no network or model flags', async () => {
  const { app, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const track = library.tracks.find((t) => t.title === 'First Light');
    await seedPlay(api, 'taste-few-0001', track.id, 8000, true);
    const graph = (await api.get('/api/taste/graph')).body;
    assert.equal(graph.enoughData, false);
    assert.equal(graph.minPlays, TASTE_MIN_PLAYS);
    assert.match(graph.message, /Not enough plays yet/);
    assert.equal(graph.summary.countedPlays, 1);
    assert.equal(graph.summary.completedCount, 1);
    assert.equal(graph.summary.sessionCount, 1);
    assert.equal(graph.localOnly, true);
    assert.equal(graph.network, false);
    assert.equal(graph.model, false);
    assert.equal(graph.machineLearning, false);

    const dj = (await api.get('/api/taste/dj')).body;
    assert.equal(dj.enoughData, false);
    assert.deepEqual(dj.picks, [], 'no DJ picks are invented when there are not enough plays');
    assert.match(dj.message, /Not enough plays yet/);

    const empty = await startTestServer();
    try {
      const emptyApi = apiClient(empty.baseUrl);
      await importFixtureSet(empty.app, emptyApi);
      const emptyGraph = (await emptyApi.get('/api/taste/graph')).body;
      assert.equal(emptyGraph.summary.sessionCount, 0);
      assert.equal(emptyGraph.summary.countedPlays, 0);
      assert.equal(emptyGraph.enoughData, false);
      assert.match(emptyGraph.message, /Not enough plays yet/);
    } finally {
      await empty.app.close();
    }
  } finally {
    await app.close();
  }
});

test('taste graph and DJ queue: real plays, plain reasons, skip and less-like visibly change next picks', async () => {
  const { app, baseUrl } = await startTestServer({ offline: true });
  const api = apiClient(baseUrl);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const byTitle = (title) => library.tracks.find((t) => t.title === title);
    const firstLight = byTitle('First Light'); // Nova Vale, Orbit Sketches (genre follows fixture)
    const afterglow = byTitle('Afterglow'); // Mira Sol
    const violet = byTitle('Violet Static'); // The Lantern Set
    const thirdNova = byTitle('Hourglass');

    // Nova Vale: 4 finished + 1 short skip -> 80% finish rate over 5 sessions.
    for (let i = 1; i <= 4; i += 1) {
      await seedPlay(api, `taste-nova-done-${i}`, i === 1 ? firstLight.id : thirdNova.id, 9000, true);
    }
    await seedPlay(api, 'taste-nova-skip-1', firstLight.id, 1200, false);
    // More counted plays for other artists so the graph has enough data.
    await seedPlay(api, 'taste-mira-done-1', afterglow.id, 9000, true);
    await seedPlay(api, 'taste-mira-skip-1', afterglow.id, 1000, false);
    await seedPlay(api, 'taste-lantern-done-1', violet.id, 9000, false);

    const graph = (await api.get('/api/taste/graph')).body;
    assert.equal(graph.enoughData, true, `counted plays ${graph.summary.countedPlays}`);
    assert.equal(graph.summary.countedPlays, 6);
    assert.equal(graph.summary.completedCount, 5);
    assert.equal(graph.summary.skippedCount, 2);
    assert.equal(graph.summary.sessionCount, 8);
    assert.equal(graph.summary.completionPercent, 63);
    const nova = graph.topArtists.find((entry) => entry.artist === 'Nova Vale');
    assert.ok(nova, 'Nova Vale is in top artists');
    assert.equal(nova.sessions, 5);
    assert.equal(nova.completed, 4);
    assert.equal(nova.skipped, 1);
    assert.equal(nova.finishPercent, 80);
    assert.ok(graph.topGenres.length > 0, 'top genres come from real track genres');
    assert.ok(graph.topGenres.every((entry) => entry.countedPlays >= 0 && entry.sessions > 0));
    assert.ok(graph.topTracks.length > 0);
    assert.ok(graph.recent.length > 0);
    assert.equal(graph.recent.some((entry) => entry.skipped === true), true, 'recent plays show real skips');
    assert.equal(graph.localOnly, true);
    assert.equal(graph.network, false);
    assert.equal(graph.model, false);
    assert.equal(graph.machineLearning, false);

    const djBefore = (await api.get('/api/taste/dj')).body;
    assert.equal(djBefore.enoughData, true);
    assert.equal(djBefore.picks.length, 10, 'DJ queue picks the next 10 tracks');
    assert.equal(djBefore.localOnly, true);
    assert.equal(djBefore.network, false);
    assert.equal(djBefore.model, false);
    assert.equal(djBefore.machineLearning, false);
    for (const pick of djBefore.picks) {
      assert.ok(pick.reason && pick.reason.length > 8, `pick ${pick.title} has a plain reason`);
      assert.doesNotMatch(pick.reason, /machine learning|neural|model says/i, 'no fake model claim');
      assert.ok(['trackId', 'title', 'artist'].every((key) => pick[key] !== undefined));
    }
    const novaPick = djBefore.picks.find((pick) => pick.artist === 'Nova Vale');
    assert.ok(novaPick, 'a Nova Vale pick exists');
    assert.match(novaPick.reason, /You finish this artist 80% of the time \(4 of 5 sessions\)\./);
    const idsBefore = djBefore.picks.map((pick) => pick.trackId);
    assert.equal(new Set(idsBefore).size, idsBefore.length, 'no duplicate tracks in the DJ queue');

    // Skip the first pick: the first pick changes and the skipped track disappears.
    const skippedPick = djBefore.picks[0];
    const skipResult = await api.post('/api/taste/feedback', { action: 'skip', trackId: skippedPick.trackId });
    assert.equal(skipResult.status, 200);
    assert.equal(skipResult.body.feedback.counts.skipped, 1);
    const djAfterSkip = (await api.get('/api/taste/dj')).body;
    const idsAfterSkip = djAfterSkip.picks.map((pick) => pick.trackId);
    assert.notDeepEqual(idsAfterSkip, idsBefore, 'skip changes the next picks');
    assert.equal(idsAfterSkip.includes(skippedPick.trackId), false, 'skipped track is not picked again');
    assert.equal(idsAfterSkip[0], idsBefore.find((id) => id !== skippedPick.trackId), 'the next pick moves up');

    // Less like this on the new first pick: its artist and genre are excluded and picks change again.
    const lessPick = djAfterSkip.picks[0];
    const lessResult = await api.post('/api/taste/feedback', { action: 'less_like', trackId: lessPick.trackId });
    assert.equal(lessResult.status, 200);
    assert.ok(lessResult.body.feedback.counts.lessLikeArtists >= 1);
    const djAfterLess = (await api.get('/api/taste/dj')).body;
    const idsAfterLess = djAfterLess.picks.map((pick) => pick.trackId);
    assert.notDeepEqual(idsAfterSkip, idsAfterLess, 'less like this changes the next picks');
    assert.equal(djAfterLess.picks.some((pick) => pick.artist.toLowerCase() === lessPick.artist.toLowerCase()), false, 'less-liked artist is excluded');
    if (lessPick.genre) {
      assert.equal(djAfterLess.picks.some((pick) => pick.genre && pick.genre.toLowerCase() === lessPick.genre.toLowerCase()), false, 'less-liked genre is excluded');
    }
    assert.equal(idsAfterLess.includes(skippedPick.trackId), false, 'skipped track stays excluded');

    const reset = await api.post('/api/taste/feedback/reset', {});
    assert.equal(reset.status, 200);
    const djReset = (await api.get('/api/taste/dj')).body;
    assert.deepEqual(djReset.picks.map((pick) => pick.trackId), idsBefore, 'resetting local feedback restores the picks');
  } finally {
    await app.close();
  }
});
