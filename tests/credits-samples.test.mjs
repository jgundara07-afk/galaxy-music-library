import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGalaxyServer } from '../server/index.mjs';
import { apiClient, importFixtureSet, tempDir } from './helpers.mjs';
import { enrichTrack } from '../server/enrichment.mjs';
import { applyAutoCredits, applySourceList, currentProvenance, explainTrack, recordUserListEdit, revertField } from '../server/provenance.mjs';

async function boot() {
  const dataDir = tempDir('galaxy-credits-');
  const app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
  await app.start(0);
  const api = apiClient(app.url);
  await importFixtureSet(app, api);
  const library = (await api.get('/api/library')).body;
  return { app, api, dataDir, library };
}

test('auto credits from embedded text carry a provenance row and explain payload', async () => {
  const { app, api, dataDir } = await boot();
  try {
    const artistId = app.store.getOrCreateArtist('Nova Vale');
    const id = app.store.insertTrack({
      title: 'Low Gravity (Prod. by Nova Sound)',
      artistId,
      albumId: null,
      year: null,
      durationMs: 200000,
      filePath: `${dataDir}/Library/low-gravity.mp3`,
      fileHash: 'credit-hash-1',
      sourceHash: 'credit-src-1',
      format: 'mp3',
      originalName: 'low gravity.mp3',
      sourceType: 'local',
      albumArtist: 'Nova Vale',
    });
    const summary = await enrichTrack(app.store, id, { offline: true });
    assert.ok(summary.applied.includes('credits'), 'credits applied by deterministic rule');
    const extra = (await api.get(`/api/tracks/${id}/metadata-extra`)).body;
    assert.equal(extra.credits.length, 1);
    assert.equal(extra.credits[0].personName, 'Nova Sound');
    assert.equal(extra.credits[0].role, 'producer');
    assert.ok(extra.credits[0].provenanceId, 'credit row links to its provenance row');
    const prov = currentProvenance(app.store, id, 'credits');
    assert.ok(prov, 'applied provenance row exists for credits');
    assert.equal(prov.applied, true);
    assert.equal(prov.evidenceTier, 'structured');
    assert.match(prov.quote, /Low Gravity/);
    const explain = explainTrack(app.store, id).fields.find((field) => field.field === 'credits');
    assert.ok(explain, 'explain lists credits');
    assert.equal(explain.value[0].personName, 'Nova Sound');
    assert.equal(explain.tier, 'structured');
    assert.equal(explain.rejected.length, 0, 'no invented alternatives');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('credit edit and delete via API write user-tier provenance and revert restores the previous credits', async () => {
  const { app, api, dataDir, library } = await boot();
  try {
    const track = library.tracks.find((entry) => entry.title === 'First Light');
    let response = await api.post(`/api/tracks/${track.id}/credits`, { personName: 'Nova Sound', role: 'producer' });
    assert.equal(response.status, 200);
    assert.equal(response.body.extra.credits.length, 1);
    const creditId = response.body.extra.credits[0].id;
    let prov = currentProvenance(app.store, track.id, 'credits');
    assert.equal(prov.sourceType, 'user_edit');
    assert.equal(prov.evidenceTier, 'user');
    assert.equal(prov.applied, true);
    assert.deepEqual(prov.value, [{ personName: 'Nova Sound', role: 'producer', personMbid: null }]);
    assert.equal(response.body.explain.fields.find((field) => field.field === 'credits').tier, 'user');
    assert.ok(response.body.completeness.score > 0);

    // Edit the role and name.
    response = await api.post(`/api/tracks/${track.id}/credits`, { creditId, personName: 'Nova Vale', role: 'writer' });
    assert.equal(response.status, 200);
    assert.equal(response.body.extra.credits[0].personName, 'Nova Vale');
    assert.equal(response.body.extra.credits[0].role, 'writer');
    assert.equal(response.body.extra.credits[0].source, 'user_edit');
    prov = currentProvenance(app.store, track.id, 'credits');
    assert.equal(prov.note, 'credit edited by user');
    const rows = app.store.db.prepare("SELECT * FROM metadata_provenance WHERE track_id = ? AND field = 'credits' ORDER BY id").all(track.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].superseded_by, rows[1].id, 'earlier row is superseded, not overwritten');

    // Add a featured credit, then remove it.
    response = await api.post(`/api/tracks/${track.id}/credits`, { personName: 'Ada Line', role: 'featured_artist' });
    assert.equal(response.body.extra.credits.length, 2);
    const featuredId = response.body.extra.credits.find((entry) => entry.personName === 'Ada Line').id;
    response = await api.delete(`/api/tracks/${track.id}/credits/${featuredId}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.extra.credits.length, 1);
    assert.equal(response.body.extra.credits[0].personName, 'Nova Vale');

    // Validation keeps bad input out and writes nothing.
    const badRole = await api.post(`/api/tracks/${track.id}/credits`, { personName: 'X', role: 'boss' });
    assert.equal(badRole.status, 400);
    const blank = await api.post(`/api/tracks/${track.id}/credits`, { personName: '  ', role: 'producer' });
    assert.equal(blank.status, 400);

    // Revert field restores the previous applied credits list with a user row.
    const reverted = await api.post(`/api/tracks/${track.id}/provenance/revert`, { field: 'credits' });
    assert.equal(reverted.status, 200);
    const after = (await api.get(`/api/tracks/${track.id}/metadata-extra`)).body;
    assert.equal(after.credits[0].personName, 'Nova Vale');
    assert.equal(after.credits[0].role, 'writer');
    const current = currentProvenance(app.store, track.id, 'credits');
    assert.equal(current.sourceType, 'user_edit');
    assert.match(current.sourceName, /Reverted/);

    // Enrichment never overwrites user-edited credits.
    await api.post(`/api/tracks/${track.id}/enrich`, {});
    const again = (await api.get(`/api/tracks/${track.id}/metadata-extra`)).body;
    assert.equal(again.credits[0].personName, 'Nova Vale');

    // Reverting to empty clears the list and leaves an honest empty state.
    await api.post(`/api/tracks/${track.id}/credits`, { creditId: again.credits[0].id, personName: 'Nova Vale', role: 'writer' });
    const empty = app.store.transaction(() => recordUserListEdit(app.store, track.id, 'credits', [], { note: 'credit removed by user' }));
    assert.equal(empty.value.length, 0);
    assert.equal((await api.get(`/api/tracks/${track.id}/metadata-extra`)).body.credits.length, 0);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('samples edit, delete, revert and provenance; unknown year stays null', async () => {
  const { app, api, dataDir, library } = await boot();
  try {
    const track = library.tracks.find((entry) => entry.title === 'Afterglow');
    let response = await api.post(`/api/tracks/${track.id}/samples`, { sampledTitle: 'Glass Hours', sampledArtist: 'Nova Vale', sampledYear: '' });
    assert.equal(response.status, 200);
    assert.equal(response.body.extra.samples.length, 1);
    assert.equal(response.body.extra.samples[0].sampledTitle, 'Glass Hours');
    assert.equal(response.body.extra.samples[0].sampledYear, null, 'blank year is stored as null, never invented');
    assert.equal(response.body.extra.samples[0].source, 'user_edit');
    const sampleId = response.body.extra.samples[0].id;
    assert.ok(response.body.extra.samples[0].provenanceId);
    let prov = currentProvenance(app.store, track.id, 'samples');
    assert.equal(prov.sourceType, 'user_edit');
    assert.equal(prov.evidenceTier, 'user');
    assert.equal(prov.note, 'sample added by user');
    assert.deepEqual(prov.value, [{ sampledTitle: 'Glass Hours', sampledArtist: 'Nova Vale', sampledYear: null }]);
    const explain = response.body.explain.fields.find((field) => field.field === 'samples');
    assert.equal(explain.tier, 'user');
    assert.equal(explain.rejected.length, 0);

    // Edit adds a year.
    response = await api.post(`/api/tracks/${track.id}/samples`, { sampleId, sampledTitle: 'Glass Hours', sampledArtist: 'Nova Vale', sampledYear: 2021 });
    assert.equal(response.body.extra.samples[0].sampledYear, 2021);
    assert.equal(currentProvenance(app.store, track.id, 'samples').note, 'sample edited by user');

    // Bad year is rejected with nothing written.
    const bad = await api.post(`/api/tracks/${track.id}/samples`, { sampleId, sampledTitle: 'Glass Hours', sampledArtist: 'Nova Vale', sampledYear: 1800 });
    assert.equal(bad.status, 400);
    assert.equal((await api.get(`/api/tracks/${track.id}/metadata-extra`)).body.samples[0].sampledYear, 2021);

    // Revert restores the previous value without a year.
    const reverted = await api.post(`/api/tracks/${track.id}/provenance/revert`, { field: 'samples' });
    assert.equal(reverted.status, 200);
    const after = (await api.get(`/api/tracks/${track.id}/metadata-extra`)).body;
    assert.equal(after.samples.length, 1);
    assert.equal(after.samples[0].sampledYear, null);
    assert.match(currentProvenance(app.store, track.id, 'samples').sourceName, /Reverted/);

    // Delete clears samples and keeps provenance.
    response = await api.delete(`/api/tracks/${track.id}/samples/${after.samples[0].id}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.extra.samples.length, 0);
    assert.equal(currentProvenance(app.store, track.id, 'samples').note, 'sample removed by user');
    const finalText = (await api.get(`/api/tracks/${track.id}/explain`)).body;
    const samplesField = finalText.fields.find((field) => field.field === 'samples');
    assert.deepEqual(samplesField.value, []);
    assert.equal(samplesField.tier, 'user');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('auto credits are skipped after a user edit, and rejected auto credits are never invented', async () => {
  const { app, dataDir } = await boot();
  try {
    const artistId = app.store.getOrCreateArtist('Lune');
    const id = app.store.insertTrack({
      title: 'Silent Echo prod. by Metro',
      artistId,
      albumId: null,
      year: null,
      durationMs: 200000,
      filePath: `${dataDir}/Library/silent-echo.mp3`,
      fileHash: 'credit-hash-2',
      sourceHash: 'credit-src-2',
      format: 'mp3',
      originalName: 'silent echo.mp3',
      sourceType: 'local',
      albumArtist: 'Lune',
    });
    recordUserListEdit(app.store, id, 'credits', [{ personName: 'My Producer', role: 'producer' }], { note: 'credit added by user' });
    const result = applyAutoCredits(app.store, id, [{ personName: 'Metro', role: 'producer' }], { sourceType: 'embedded_tag', sourceName: 'Embedded tags', evidenceTier: 'structured', confidence: 85, quote: 'Producer tag in title' });
    assert.equal(result.applied, false);
    assert.equal(result.skipped, 'user_edit_locked');
    const extra = app.store.getMetadataExtra(id);
    assert.equal(extra.credits.length, 1);
    assert.equal(extra.credits[0].personName, 'My Producer');
    // No provenance row claims the skipped credit was applied.
    const appliedCredits = app.store.db.prepare("SELECT * FROM metadata_provenance WHERE track_id = ? AND field = 'credits' AND applied = 1 AND superseded_by IS NULL").all(id);
    assert.equal(appliedCredits.length, 1);
    assert.equal(appliedCredits[0].source_type, 'user_edit');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('structured source credits write one source-tier provenance row and stay locked after a user edit', async () => {
  const { app, api, dataDir } = await boot();
  try {
    const artistId = app.store.getOrCreateArtist('Traditional');
    const id = app.store.insertTrack({
      title: 'Greensleeves',
      artistId,
      albumId: null,
      year: null,
      durationMs: 200000,
      filePath: `${dataDir}/Library/greensleeves.mp3`,
      fileHash: 'credit-src-hash-1',
      sourceHash: 'credit-src-src-1',
      format: 'mp3',
      originalName: 'greensleeves.mp3',
      sourceType: 'local',
      albumArtist: 'Traditional',
    });
    const candidate = {
      sourceType: 'musicbrainz',
      sourceName: 'MusicBrainz',
      sourceUrl: 'https://musicbrainz.org/release/live-test',
      evidenceTier: 'structured',
      confidence: 88,
      quote: 'MusicBrainz release "Greensleeves" artist relations: Test Producer (producer)',
      retrievedAt: '2026-12-26T11:00:00.000Z',
    };
    const result = applySourceList(app.store, id, 'credits', [{ personName: 'Test Producer', role: 'producer' }], candidate, { note: 'credits from MusicBrainz release relations' });
    assert.equal(result.applied, true);
    const extra = app.store.getMetadataExtra(id);
    assert.equal(extra.credits.length, 1);
    assert.equal(extra.credits[0].personName, 'Test Producer');
    assert.equal(extra.credits[0].source, 'musicbrainz');
    assert.equal(extra.credits[0].provenanceId, result.provenanceId);
    const prov = currentProvenance(app.store, id, 'credits');
    assert.equal(prov.sourceType, 'musicbrainz');
    assert.equal(prov.evidenceTier, 'structured');
    assert.equal(prov.applied, true);
    assert.equal(prov.sourceUrl, candidate.sourceUrl);
    assert.equal(app.store.db.prepare("SELECT COUNT(*) AS n FROM metadata_provenance WHERE track_id = ? AND field = 'credits' AND applied = 1").get(id).n, 1, 'one applied provenance row for the list');

    // A user edit locks the list: a later structured source pass is skipped and writes no row.
    const posted = await api.post(`/api/tracks/${id}/credits`, { personName: 'User Person', role: 'writer' });
    assert.equal(posted.status, 200);
    const skipped = applySourceList(app.store, id, 'credits', [{ personName: 'Other Source', role: 'producer' }], candidate, { note: 'should be skipped' });
    assert.equal(skipped.applied, false);
    assert.equal(skipped.skipped, 'user_edit_locked');
    const after = app.store.getMetadataExtra(id);
    // The user edit appends to the list; the skipped source pass added nothing.
    assert.equal(after.credits.length, 2);
    assert.ok(after.credits.some((entry) => entry.personName === 'Test Producer'));
    const userCredit = after.credits.find((entry) => entry.personName === 'User Person');
    assert.equal(userCredit.source, 'user_edit');
    assert.ok(!after.credits.some((entry) => entry.personName === 'Other Source'));
    assert.equal(currentProvenance(app.store, id, 'credits').sourceType, 'user_edit');
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
