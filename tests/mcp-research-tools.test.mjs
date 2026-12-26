import test from 'node:test';
import assert from 'node:assert/strict';
import { LABEL_TEXT } from '../server/quality.mjs';
import { recordUserEditFields } from '../server/provenance.mjs';
import { apiClient, importFixtureSet, startTestServer } from './helpers.mjs';

const NEW_TOOLS = ['enrich_track', 'research_track', 'explain_metadata', 'quality_report', 'upgrade_candidates'];

async function mcpHttpPost(url, body, token) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

function toolData(response) {
  const result = response?.result;
  assert.ok(result, `expected a tool result, got ${JSON.stringify(response)}`);
  const text = result.content?.[0]?.text ?? '';
  return { isError: Boolean(result.isError), text, json: result.isError ? null : JSON.parse(text) };
}

function mockResponse(status, body, contentType = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

async function researchMockFetch(url) {
  const target = String(url);
  if (target.endsWith('/api/tags')) return mockResponse(200, { models: [{ name: 'qwen2.5:7b-instruct' }] });
  if (target.endsWith('/api/chat')) {
    return mockResponse(200, {
      message: {
        content: JSON.stringify({
          fields: {
            year: {
              value: 2022,
              citation: { url: 'https://en.wikipedia.org/wiki/Paper_Satellites', quote: 'Leaked on March 14, 2022.' },
              confidence: 60,
            },
          },
        }),
      },
    });
  }
  if (target.includes('en.wikipedia.org/wiki/Paper_Satellites')) {
    return mockResponse(
      200,
      '<html><head><title>Paper Satellites - Wikipedia</title></head><body>Paper Satellites is an unreleased demo. Leaked on March 14, 2022.</body></html>',
      'text/html',
    );
  }
  if (target.includes('robots.txt')) return mockResponse(404, '', 'text/plain');
  return mockResponse(404, 'mock endpoint: not found', 'text/plain');
}

test('MCP slice 4 turn 3 tools: strict schemas, dry-run safety, research provenance, quality wording, upgrade queue, and plain rejections', async () => {
  const server = await startTestServer({ researchOptions: { fetchImpl: researchMockFetch } });
  const { app } = server;
  const api = apiClient(server.baseUrl);
  try {
    const imported = await importFixtureSet(app, api, 4);
    assert.equal(imported.finished.imported, 4);
    const library = (await api.get('/api/library')).body;
    const researchTrack = library.tracks.find((entry) => entry.title === 'First Light') || library.tracks[0];
    app.store.db.prepare('UPDATE tracks SET year = NULL WHERE id = ?').run(researchTrack.id);
    const enrichTrackId = library.tracks.find((entry) => entry.id !== researchTrack.id).id;

    // Add one analysable deterministic track for the enrich case and make one field user-edited.
    const artistId = app.store.getOrCreateArtist('Nova Vale');
    const deterministicId = app.store.insertTrack({
      title: 'Night Drive (Live)',
      artistId,
      albumId: null,
      albumArtist: 'Nova Vale',
      trackNumber: null,
      year: null,
      genre: null,
      durationMs: 12000,
      filePath: '/tmp/galaxy-mcp-test/night-drive-live.mp3',
      fileHash: 'mcp-enrich-hash',
      sourceHash: 'mcp-enrich-src',
      format: 'mp3',
      originalName: 'Nova Vale - Night Drive (Live).mp3',
      sourceType: 'local',
    });
    app.store.updateTrackMetadata(deterministicId, { genre: 'My Own Genre' });
    recordUserEditFields(app.store, deterministicId, { genre: 'My Own Genre' }, { source: 'edit', sourceName: 'Manual edit in Galaxy' });

    // Deterministic quality rows for quality_report.
    const insertQuality = app.store.db.prepare(
      'INSERT OR REPLACE INTO track_quality (track_id, quality_label, source_ceiling, spectral_confidence, quality_notes, analyzed_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertQuality.run(researchTrack.id, 'verified_lossless', 'lossless_source', 'consistent', 'Lossless FLAC container. The spectrum is consistent with a lossless source.', '2026-12-26T10:00:00.000Z');
    insertQuality.run(enrichTrackId, 'lossless_container_unverified', 'unknown', 'inconclusive', 'The spectrum near 16.0 kHz is borderline, so the result stays inconclusive.', '2026-12-26T10:00:00.000Z');
    const albumId = app.store.db.prepare('SELECT album_id FROM tracks WHERE id = ?').get(researchTrack.id)?.album_id;
    assert.ok(albumId, 'fixture track has an album for album scope');

    const tracksSnapshot = () => JSON.stringify(app.store.db.prepare('SELECT * FROM tracks ORDER BY id').all());
    const provenanceSnapshot = () => JSON.stringify(app.store.db.prepare('SELECT * FROM metadata_provenance ORDER BY id').all());
    const jobsSnapshot = () => JSON.stringify(app.store.db.prepare('SELECT * FROM enrichment_jobs ORDER BY id').all());
    const reviewsSnapshot = () => JSON.stringify(app.store.db.prepare('SELECT * FROM metadata_reviews ORDER BY id').all());
    const status = (await api.get('/api/mcp/status')).body;
    const mcpUrl = status.http.url;
    assert.match(mcpUrl, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const token = status.token;
    const callTool = async (name, args, callToken = app.store.getMcpToken()) => {
      const response = await mcpHttpPost(
        mcpUrl,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        callToken,
      );
      assert.equal(response.status, 200);
      assert.ok(!response.body.error, `unexpected JSON-RPC error: ${JSON.stringify(response.body.error)}`);
      return toolData(response.body);
    };
    assert.equal(status.writeEnabled, false, 'write tools are off by default');
    const listed = await mcpHttpPost(mcpUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, token);
    assert.equal(listed.status, 200);
    const tools = listed.body.result.tools;
    assert.equal(tools.length, 16, '16 tools listed');
    for (const name of NEW_TOOLS) {
      const def = tools.find((entry) => entry.name === name);
      assert.ok(def, `${name} is listed`);
      assert.equal(def.inputSchema.type, 'object');
      assert.equal(def.inputSchema.additionalProperties, false, `${name} has a strict input schema`);
      assert.ok(def.description.length > 20, `${name} has a description`);
    }
    assert.deepEqual(tools.find((entry) => entry.name === 'enrich_track').inputSchema.required, ['track_id']);
    assert.deepEqual(tools.find((entry) => entry.name === 'research_track').inputSchema.required, ['track_id']);
    assert.deepEqual(tools.find((entry) => entry.name === 'explain_metadata').inputSchema.required, ['track_id']);
    assert.deepEqual(tools.find((entry) => entry.name === 'quality_report').inputSchema.required, ['scope']);
    assert.deepEqual(tools.find((entry) => entry.name === 'quality_report').inputSchema.properties.scope.enum, ['library', 'album']);

    // Dry run works with write tools off and writes nothing: no track, provenance, job or review rows.
    const beforeDry = { tracks: tracksSnapshot(), provenance: provenanceSnapshot(), jobs: jobsSnapshot(), reviews: reviewsSnapshot() };
    const researchDry = await callTool('research_track', { track_id: researchTrack.id, dry_run: true });
    assert.equal(researchDry.isError, false);
    assert.equal(researchDry.json.dry_run, true);
    assert.equal(researchDry.json.lane, 'local');
    assert.equal(researchDry.json.job_id, null);
    assert.equal(researchDry.json.candidate_count, 0);
    assert.equal(researchDry.json.cost_cents, 0);
    assert.equal(researchDry.json.fixture, false);
    assert.deepEqual(researchDry.json.queued_review_ids, []);
    assert.equal(tracksSnapshot(), beforeDry.tracks);
    assert.equal(provenanceSnapshot(), beforeDry.provenance);
    assert.equal(jobsSnapshot(), beforeDry.jobs);
    assert.equal(reviewsSnapshot(), beforeDry.reviews);

    const enrichDry = await callTool('enrich_track', { track_id: deterministicId, dry_run: true });
    assert.equal(enrichDry.isError, false);
    assert.equal(enrichDry.json.dry_run, true);
    assert.deepEqual(enrichDry.json.applied, []);
    assert.deepEqual(enrichDry.json.provenance, []);
    assert.ok(enrichDry.json.user_locked_fields.includes('genre'));
    assert.equal(tracksSnapshot(), beforeDry.tracks);
    assert.equal(provenanceSnapshot(), beforeDry.provenance);
    assert.equal(jobsSnapshot(), beforeDry.jobs);

    // Enable write tools for the real research_track and enrich_track calls.
    const writeOn = await api.patch('/api/settings', { mcpWriteEnabled: true });
    assert.equal(writeOn.body.mcpWriteEnabled, true);
    await api.patch('/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' });

    // research_track: runs the configured lane, queues candidates only, never writes the track row.
    const beforeResearch = { tracks: tracksSnapshot(), provenance: provenanceSnapshot() };
    const research = await callTool('research_track', { track_id: researchTrack.id });
    assert.equal(research.isError, false);
    assert.equal(research.json.lane, 'local');
    assert.equal(research.json.model, 'qwen2.5:7b-instruct');
    assert.ok(research.json.job_id > 0, 'job id returned');
    assert.equal(research.json.candidate_count, 1, 'one candidate queued');
    assert.equal(research.json.cost_cents, 0, 'local lane cost in cents');
    assert.equal(research.json.fixture, false);
    assert.deepEqual(research.json.written_track_fields, []);
    assert.ok(research.json.queued_review_id, 'review id returned');
    assert.equal(research.json.candidates[0].field, 'year');
    assert.equal(research.json.candidates[0].value, 2022);
    assert.equal(research.json.candidates[0].source_url, 'https://en.wikipedia.org/wiki/Paper_Satellites');
    assert.equal(research.json.candidates[0].model, 'qwen2.5:7b-instruct');
    assert.equal(tracksSnapshot(), beforeResearch.tracks, 'research_track never writes the track row');
    assert.equal(provenanceSnapshot(), beforeResearch.provenance, 'research_track never writes provenance');

    // Read-only tools before human accept: explain, quality and upgrade write nothing.
    const explainEmpty = await callTool('explain_metadata', { track_id: researchTrack.id });
    assert.equal(explainEmpty.isError, false);
    assert.equal(explainEmpty.json.field_filter, null);
    assert.ok(Array.isArray(explainEmpty.json.fields));
    const qualityLibrary = await callTool('quality_report', { scope: 'library' });
    assert.equal(qualityLibrary.isError, false);
    assert.equal(qualityLibrary.json.scope, 'library');
    assert.equal(qualityLibrary.json.album_id, null);
    assert.equal(qualityLibrary.json.dry_run, false);
    assert.equal(qualityLibrary.json.track_count, 5);
    const verifiedOut = qualityLibrary.json.tracks.find((entry) => entry.track_id === researchTrack.id);
    assert.equal(verifiedOut.quality_label, 'verified_lossless');
    assert.equal(verifiedOut.label_text, LABEL_TEXT.verified_lossless);
    assert.equal(verifiedOut.confidence_class, 'consistent');
    assert.equal(verifiedOut.confidence_text, 'Consistent spectrum');
    assert.equal(verifiedOut.inconclusive, false);
    const inconclusiveOut = qualityLibrary.json.tracks.find((entry) => entry.track_id === enrichTrackId);
    assert.equal(inconclusiveOut.quality_label, 'lossless_container_unverified');
    assert.equal(inconclusiveOut.label_text, LABEL_TEXT.lossless_container_unverified);
    assert.equal(inconclusiveOut.confidence_class, 'inconclusive');
    assert.equal(inconclusiveOut.confidence_text, 'Inconclusive');
    assert.equal(inconclusiveOut.evidence_summary, 'The spectrum near 16.0 kHz is borderline, so the result stays inconclusive.');
    assert.equal(inconclusiveOut.inconclusive, true);
    assert.ok(qualityLibrary.json.inconclusive_tracks.some((entry) => entry.track_id === enrichTrackId));
    assert.equal(qualityLibrary.json.weakest_label, 'unknown');
    assert.equal(qualityLibrary.json.summary_text, 'Labels differ. Weakest: Unknown (analysis pending)');
    assert.equal(qualityLibrary.json.pending, true);
    assert.equal(qualityLibrary.json.mixed, true);
    assert.equal(qualityLibrary.json.counts.verified_lossless, 1);
    assert.equal(qualityLibrary.json.counts.lossless_container_unverified, 1);
    assert.equal(qualityLibrary.json.counts.unknown, 3);
    assert.equal(qualityLibrary.json.note, 'Labels describe evidence, not a verdict.');

    const qualityAlbum = await callTool('quality_report', { scope: 'album', album_id: albumId });
    assert.equal(qualityAlbum.isError, false);
    assert.equal(qualityAlbum.json.scope, 'album');
    assert.equal(qualityAlbum.json.album_id, albumId);
    assert.ok(qualityAlbum.json.album_title, 'album title returned');
    assert.ok(qualityAlbum.json.track_count >= 1);
    assert.ok(qualityAlbum.json.tracks.every((entry) => entry.album !== null));
    assert.ok(Array.isArray(qualityAlbum.json.inconclusive_tracks));

    const upgrade = await callTool('upgrade_candidates', {});
    assert.equal(upgrade.isError, false);
    assert.equal(upgrade.json.dry_run, false);
    assert.equal(upgrade.json.library_total, 5);
    assert.ok(upgrade.json.candidate_count >= 1, 'upgrade candidates returned');
    assert.ok(Array.isArray(upgrade.json.candidates));
    assert.ok(upgrade.json.candidates[0].reasons.length > 0, 'reason per track returned');
    assert.ok(upgrade.json.candidates[0].reason_text.length > 0);
    const upgradeDry = await callTool('upgrade_candidates', { dry_run: true });
    assert.equal(upgradeDry.json.dry_run, true);
    assert.equal(tracksSnapshot(), beforeResearch.tracks, 'upgrade_candidates is read-only');
    assert.equal(provenanceSnapshot(), beforeResearch.provenance, 'read-only tools left provenance unchanged');

    // Human accept in the review queue creates research provenance; explain_metadata marks it not official.
    const accepted = await api.post(`/api/reviews/${research.json.queued_review_id}/accept`, {});
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.changed, true);
    const afterAcceptTracks = tracksSnapshot();
    const afterAcceptProvenance = provenanceSnapshot();

    const explainField = await callTool('explain_metadata', { track_id: researchTrack.id, field: 'year' });
    assert.equal(explainField.isError, false);
    assert.equal(explainField.json.track_id, researchTrack.id);
    assert.equal(explainField.json.field_filter, 'year');
    assert.equal(explainField.json.field_found, true);
    assert.equal(explainField.json.field_count, 1);
    const yearProvenance = explainField.json.fields[0];
    assert.equal(yearProvenance.field, 'year');
    assert.equal(yearProvenance.value, 2022);
    assert.equal(yearProvenance.tier, 'model_inference');
    assert.equal(yearProvenance.source_type, 'open_model_research');
    assert.equal(yearProvenance.source_title, 'Paper Satellites - Wikipedia');
    assert.equal(yearProvenance.source_url, 'https://en.wikipedia.org/wiki/Paper_Satellites');
    assert.ok(yearProvenance.retrieved_at, 'retrieved date returned');
    assert.equal(yearProvenance.model, 'qwen2.5:7b-instruct');
    assert.equal(yearProvenance.fixture, false);
    assert.equal(yearProvenance.research_value, true);
    assert.equal(yearProvenance.official, false);
    assert.equal(yearProvenance.not_official, true, 'research value is marked as not official');
    assert.equal(yearProvenance.confidence, 60);
    assert.match(explainField.json.note, /not official/i);

    const explainAll = await callTool('explain_metadata', { track_id: researchTrack.id });
    assert.equal(explainAll.isError, false);
    assert.equal(explainAll.json.field_found, true);
    assert.ok(explainAll.json.field_count >= 1);
    const missingField = await callTool('explain_metadata', { track_id: researchTrack.id, field: 'no_such_field' });
    assert.equal(missingField.isError, false);
    assert.equal(missingField.json.field_found, false);
    assert.deepEqual(missingField.json.fields, []);
    assert.equal(tracksSnapshot(), afterAcceptTracks, 'explain_metadata never changes track rows');
    assert.equal(provenanceSnapshot(), afterAcceptProvenance, 'explain_metadata never changes provenance rows');

    // enrich_track: allowed write on the deterministic track, provenance returned, user-edited genre kept.
    const beforeEnrich = {
      tracks: app.store.db.prepare('SELECT * FROM tracks WHERE id != ? ORDER BY id').all(deterministicId),
      provenance: app.store.db.prepare('SELECT * FROM metadata_provenance WHERE track_id != ? ORDER BY id').all(deterministicId),
    };
    const enrich = await callTool('enrich_track', { track_id: deterministicId });
    assert.equal(enrich.isError, false);
    assert.equal(enrich.json.dry_run, false);
    assert.ok(enrich.json.job_id > 0);
    assert.ok(enrich.json.applied.includes('version_type'), 'deterministic rule applied version_type');
    assert.ok(enrich.json.provenance.some((entry) => entry.field === 'version_type' && entry.source_title), 'applied field has provenance');
    assert.equal(enrich.json.track.genre, 'My Own Genre', 'user-edited genre was not touched');
    assert.ok(enrich.json.user_locked_fields.includes('genre'));
    assert.equal(JSON.stringify(app.store.db.prepare('SELECT * FROM tracks WHERE id != ? ORDER BY id').all(deterministicId)), JSON.stringify(beforeEnrich.tracks), 'other track rows unchanged');
    assert.equal(JSON.stringify(app.store.db.prepare('SELECT * FROM metadata_provenance WHERE track_id != ? ORDER BY id').all(deterministicId)), JSON.stringify(beforeEnrich.provenance), 'other provenance rows unchanged');

    // Rejections: unknown track id, missing scope, malformed input, revoked token. Plain errors, no stack, no secret.
    const unknownTrack = await callTool('enrich_track', { track_id: 999999 });
    assert.equal(unknownTrack.isError, true);
    assert.match(unknownTrack.text, /Unknown track id: 999999/);
    assert.ok(!/\bat .*:\d+:\d+/.test(unknownTrack.text), 'no stack trace');
    assert.ok(!unknownTrack.text.includes(token), 'no token in error');

    const missingScope = await callTool('quality_report', {});
    assert.equal(missingScope.isError, true);
    assert.match(missingScope.text, /Missing required argument: scope/);
    assert.ok(!missingScope.text.includes(token));

    const malformedType = await callTool('research_track', { track_id: 'abc' });
    assert.equal(malformedType.isError, true);
    assert.match(malformedType.text, /Argument track_id must be a number/);
    assert.ok(!/\bat .*:\d+:\d+/.test(malformedType.text));
    const malformedExtra = await callTool('quality_report', { scope: 'library', surprise: true });
    assert.equal(malformedExtra.isError, true);
    assert.match(malformedExtra.text, /Unknown argument: surprise/);
    const malformedArgs = await mcpHttpPost(
      mcpUrl,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'explain_metadata', arguments: ['bad'] } },
      token,
    );
    assert.equal(toolData(malformedArgs.body).isError, true);
    assert.match(toolData(malformedArgs.body).text, /Tool arguments must be a JSON object/);

    // Revoked token: rotate, then the old token gets a plain 401 and the new one works.
    const rotated = await api.post('/api/mcp/token/regenerate', {});
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.body.token, token);
    const revoked = await mcpHttpPost(mcpUrl, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, token);
    assert.equal(revoked.status, 401);
    assert.match(revoked.body.error.message, /A valid bearer token is required/);
    assert.ok(!JSON.stringify(revoked.body).includes(token), 'revoked token not echoed');
    assert.ok(!/\bat .*:\d+:\d+/.test(JSON.stringify(revoked.body)), 'no stack in revoked response');
    const fresh = await mcpHttpPost(mcpUrl, { jsonrpc: '2.0', id: 4, method: 'ping' }, rotated.body.token);
    assert.equal(fresh.status, 200);
  } finally {
    await app.close();
  }
});
