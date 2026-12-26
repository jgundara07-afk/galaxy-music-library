import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GalaxyStore } from '../server/db.mjs';
import { enrichTrack, runEnrichmentBatch, completenessForTrack } from '../server/enrichment.mjs';
import { explainTrack, revertField, recordUserEditFields, applyFieldWithProvenance, currentProvenance } from '../server/provenance.mjs';
import { MetadataService } from '../server/metadata.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-enrich-'));
}

let hashCounter = 0;
function addTrack(store, record = {}) {
  const artistName = record.artist || 'Nova Vale';
  const artistId = store.getOrCreateArtist(artistName);
  const albumId = record.album ? store.getOrCreateAlbum(record.album, artistId, record.year ?? null) : null;
  hashCounter += 1;
  const id = store.insertTrack({
    title: record.title || `Track ${hashCounter}`,
    artistId,
    albumId,
    trackNumber: record.trackNumber ?? null,
    year: record.year ?? null,
    genre: record.genre ?? null,
    durationMs: record.durationMs ?? 200000,
    filePath: record.filePath || `/tmp/galaxy-fake/${hashCounter}.mp3`,
    fileHash: record.fileHash || `hash-${hashCounter}`,
    sourceHash: record.sourceHash || `src-${hashCounter}`,
    format: 'mp3',
    originalName: record.originalName || 'track.mp3',
    sourceType: record.sourceType || 'local',
    albumArtist: record.albumArtist ?? artistName,
  });
  if (record.lyrics) store.setTrackLyrics(id, { plain: record.lyrics, syncedJson: null, source: 'embedded' });
  return id;
}

function fixtureSource(dataByTitle) {
  return {
    offline: false,
    async musicbrainz(track) {
      const entry = dataByTitle[track.title] || dataByTitle['*'] || null;
      if (!entry) return { ok: true, recordings: [] };
      return entry;
    },
    async fetchCover() {
      return null;
    },
    async fetchLyrics(track) {
      const entry = dataByTitle[track.title] || dataByTitle['*'] || null;
      if (entry?.lyrics) return { ok: true, status: 'ok', syncedLyrics: entry.lyrics.synced || null, plainLyrics: entry.lyrics.plain || null };
      return { ok: true, status: 'not_found' };
    },
  };
}

function provenanceCoverage(store, trackId, appliedFields) {
  const missing = [];
  for (const field of appliedFields) {
    if (field === 'credits') continue;
    const row = currentProvenance(store, trackId, field);
    if (!row) missing.push(field);
  }
  return missing;
}

test('date acceptance: recorded 2021, leaked 2022, uploaded 2024, unreleased/leaked status, display 2022, all three with provenance', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const id = addTrack(store, { title: 'Lost Signal', artist: 'Nova Vale', year: 2024, originalName: 'lost_signal_2024.mp3' });
    const other = addTrack(store, { title: 'First Light', artist: 'Nova Vale', album: 'First Light', year: 2021, originalName: 'first-light.mp3' });
    const source = fixtureSource({
      'Lost Signal': {
        ok: true,
        recordings: [{ recordingId: 'mb-lost', title: 'Lost Signal', artist: 'Nova Vale', album: 'Vault Tapes', year: null, score: 96, source: 'MusicBrainz' }],
        dates: {
          recorded: { value: '2021', citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/recording/mb-lost', quote: 'Recording date 2021' } },
          leaked: { value: '2022', citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/recording/mb-lost', quote: 'First circulated 2022' } },
          uploaded: { value: '2024', citation: { source: 'YouTube upload metadata', url: 'https://www.youtube.com/watch?v=lost', quote: 'Uploaded 2024' } },
        },
        releaseStatus: 'leaked',
        citations: [{ source: 'MusicBrainz', url: 'https://musicbrainz.org/recording/mb-lost', quote: 'Unreleased vault recording' }],
      },
      'First Light': { ok: true, recordings: [{ recordingId: 'mb-first', title: 'First Light', artist: 'Nova Vale', album: 'First Light', year: 2021, score: 97, source: 'MusicBrainz' }] },
    });
    const summary = await enrichTrack(store, id, { sources: source, offline: false });
    assert.equal(summary.status, 'done');
    const extra = store.getMetadataExtra(id);
    assert.equal(extra.dates.recorded, '2021');
    assert.equal(extra.dates.leaked, '2022');
    assert.equal(extra.dates.uploaded, '2024');
    assert.equal(extra.identity.releaseStatus, 'leaked');
    assert.equal(extra.displayYear, 2022, 'display year is the leaked year, not the embedded 2024');
    assert.equal(store.getTrack(id).year, 2022);
    assert.equal(extra.identity.versionType, 'studio', 'plain title classified studio with deterministic provenance');

    // All three dates plus status and display year carry provenance with a source.
    for (const field of ['recorded_date', 'leaked_date', 'uploaded_date', 'release_status', 'year']) {
      const row = currentProvenance(store, id, field);
      assert.ok(row, `provenance row exists for ${field}`);
      assert.ok(row.sourceName, `source name present for ${field}`);
      assert.ok(['structured', 'official'].includes(row.evidenceTier), `tier is source tier for ${field}`);
    }
    assert.equal(currentProvenance(store, id, 'recorded_date').value, '2021');
    assert.match(currentProvenance(store, id, 'year').sourceName, /Display year rule \(leaked\)/);
    const explain = explainTrack(store, id);
    const dateFields = Object.fromEntries(explain.fields.map((field) => [field.field, field]));
    assert.equal(dateFields.recorded_date.sourceType, 'musicbrainz');
    assert.equal(dateFields.recorded_date.quote, 'Recording date 2021');
    assert.ok(dateFields.recorded_date.retrievedAt);
    assert.equal(dateFields.leaked_date.value, '2022');
    assert.equal(dateFields.uploaded_date.sourceType, 'musicbrainz', 'citation source type wins from provider payload');
    assert.equal(dateFields.locked_missing, undefined);

    // Provenance coverage is 100% of autofilled fields.
    assert.deepEqual(provenanceCoverage(store, id, summary.applied), []);
    assert.ok(summary.applied.includes('recorded_date') && summary.applied.includes('leaked_date') && summary.applied.includes('year'));

    // Sort by display year: the leaked track (2022) sorts after the 2021 release, not after 2024.
    await enrichTrack(store, other, { sources: source, offline: false });
    const library = store.listLibrary();
    const years = library.tracks.sort((a, b) => (a.year ?? 0) - (b.year ?? 0)).map((track) => `${track.title}:${track.year}`);
    assert.deepEqual(years, ['First Light:2021', 'Lost Signal:2022']);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('provenance: rejected alternatives, user edit lock, revert field, non-fabrication', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const id = addTrack(store, { title: 'Paper Planes', artist: 'Ada Line', year: 2019, originalName: 'paper planes.mp3' });
    const source = fixtureSource({
      'Paper Planes': {
        ok: true,
        recordings: [
          { recordingId: 'mb-paper', title: 'Paper Planes', artist: 'Ada Line', album: 'Night Atlas', year: 2020, score: 94, source: 'MusicBrainz', firstReleaseDate: '2020' },
          { recordingId: 'mb-wrong', title: 'Paper Planes', artist: 'Ada Line', album: 'Wrong Album', year: 1999, score: 71, source: 'MusicBrainz' },
        ],
        dates: {
          released: {
            value: { value: '2020', citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/release/r1', quote: 'Released 2020' } },
          },
        },
        releaseStatus: 'released',
      },
    });
    // Use a plain structured date with a lower-priority alternative to check rejection storage.
    source.musicbrainz = async () => ({
      ok: true,
      recordings: [{ recordingId: 'mb-paper', title: 'Paper Planes', artist: 'Ada Line', album: 'Night Atlas', year: 2020, score: 94, source: 'MusicBrainz', firstReleaseDate: '2020' }],
      dates: {
        released: {
          value: '2020',
          citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/release/r1', quote: 'Released 2020' },
          alternatives: [{ value: '2021', citation: { source: 'Discogs', url: 'https://discogs.com/r2', quote: 'Released 2021' } }],
        },
      },
      releaseStatus: 'released',
    });
    const summary = await enrichTrack(store, id, { sources: source, offline: false });
    assert.ok(summary.applied.includes('album') || summary.applied.length > 0);
    const rejected = store.db.prepare('SELECT * FROM metadata_provenance WHERE track_id = ? AND applied = 0').all(id);
    assert.ok(rejected.length >= 1, 'rejected alternative stored with applied=0');
    assert.ok(rejected.some((row) => row.field === 'released_date' && row.value_json === '"2021"' && /lower_priority_date_source/.test(row.note || '')), 'rejected date alternative has reason');
    assert.equal(currentProvenance(store, id, 'released_date').value, '2020');
    // No month or day was fabricated from a year-only date.
    assert.equal(currentProvenance(store, id, 'released_date').value, '2020');

    // User edit outranks enrichment forever.
    store.updateTrackMetadata(id, { title: 'My Own Title' });
    recordUserEditFields(store, id, { title: 'My Own Title' }, { source: 'edit' });
    const second = fixtureSource({
      'My Own Title': { ok: true, recordings: [{ recordingId: 'mb-other', title: 'Different Title', artist: 'Ada Line', album: 'Night Atlas', year: 2020, score: 99, source: 'MusicBrainz' }] },
    });
    const again = await enrichTrack(store, id, { sources: second, offline: false });
    assert.equal(store.getTrack(id).title, 'My Own Title', 'user title kept');
    assert.ok(!again.applied.includes('title'));
    const userLock = store.db.prepare("SELECT * FROM metadata_provenance WHERE track_id = ? AND field = 'title' AND applied = 0 AND note LIKE '%user_edit_outranks%'").get(id);
    assert.ok(userLock, 'outranked candidate stored as rejected alternative');
    assert.equal(currentProvenance(store, id, 'title').sourceType, 'user_edit');
    assert.equal(currentProvenance(store, id, 'title').evidenceTier, 'user');

    // Revert field restores the previous applied value and records a user row.
    assert.equal(currentProvenance(store, id, 'album').value, 'Night Atlas');
    const reverted = revertField(store, id, 'album');
    assert.equal(reverted.previous, null, 'no earlier applied value existed');
    assert.equal(reverted.value, null);
    assert.equal(store.getTrack(id).album, null, 'album reverted to empty because there was no earlier applied value');
    assert.equal(currentProvenance(store, id, 'album').sourceType, 'user_edit');
    assert.match(explainTrack(store, id).fields.find((f) => f.field === 'album').sourceName, /Reverted/);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('date conflict over one year goes to review with both citations and no silent pick', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const id = addTrack(store, { title: 'Vault Song', artist: 'Nova Vale', year: 2021 });
    const source = fixtureSource({
      'Vault Song': {
        ok: true,
        recordings: [],
        dates: {
          leaked: {
            value: '2022',
            citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/r/1', quote: 'Leaked 2022 per MB' },
            alternatives: [{ value: '2025', citation: { source: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Vault_Song', quote: 'Leaked 2025 per article' } }],
          },
        },
        releaseStatus: 'leaked',
      },
    });
    const summary = await enrichTrack(store, id, { sources: source, offline: false });
    assert.ok(summary.queued.includes('leaked_date'));
    const extra = store.getMetadataExtra(id);
    assert.equal(extra.dates.leaked, null, 'conflicting date is not applied');
    assert.equal(store.getTrack(id).year, 2021, 'display year unchanged: no silent pick');
    const review = store.db.prepare("SELECT * FROM metadata_reviews WHERE track_id = ? AND kind = 'enrichment-date-conflict' AND status = 'pending'").get(id);
    assert.ok(review, 'date conflict queued for review');
    const citations = JSON.parse(review.candidates_json);
    assert.equal(citations.length, 2, 'both citations stored');
    assert.ok(citations.some((c) => c.source === 'MusicBrainz') && citations.some((c) => c.source === 'Wikipedia'));
    const rejected = store.db.prepare("SELECT * FROM metadata_provenance WHERE track_id = ? AND field = 'leaked_date' AND applied = 0").get(id);
    assert.ok(rejected);
    assert.match(rejected.note, /date_conflict_over_one_year/);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('low confidence candidate queues for review; accepting review applies field with provenance', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  const metadata = new MetadataService(store, { retagAudio: async () => {}, probeMedia: async () => ({ durationMs: 200000 }), sha256File: async () => 'x', generateThumbnails: async () => ({ files: {} }) });
  try {
    const id = addTrack(store, { title: 'Slow Motion', artist: 'Nova Vale', album: null, year: null });
    const source = fixtureSource({
      'Slow Motion': { ok: true, recordings: [{ recordingId: 'mb-slow', title: 'Slow Motion', artist: 'Nova Vale', album: 'Orbit Sketches', year: null, score: 62, source: 'MusicBrainz' }] },
    });
    const summary = await enrichTrack(store, id, { sources: source, offline: false });
    assert.ok(summary.queued.length > 0);
    assert.equal(store.getTrack(id).album, null, 'low-confidence candidate was not auto-applied');
    const review = store.db.prepare("SELECT * FROM metadata_reviews WHERE track_id = ? AND kind = 'enrichment' AND status = 'pending'").get(id);
    assert.ok(review, 'review row created');
    const candidate = JSON.parse(review.candidate_json);
    assert.equal(candidate.album, 'Orbit Sketches');
    const citations = JSON.parse(review.candidates_json);
    assert.ok(citations[0].url.includes('musicbrainz.org'));
    assert.ok(citations[0].quote);
    // Reviewer edits the album before accepting.
    await metadata.acceptReview(Number(review.id), { album: 'Orbit Sketches (Edited)' });
    assert.equal(store.getTrack(id).album, 'Orbit Sketches (Edited)');
    const prov = currentProvenance(store, id, 'album');
    assert.ok(prov);
    assert.equal(prov.evidenceTier, 'user');
    assert.equal(store.getReview(Number(review.id)).status, 'accepted');
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('deterministic rules apply without network and offline degrades cleanly with a label', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const id = addTrack(store, { title: 'Midnight Run (Live) [Prod. by Kai] feat. Ada Line', artist: 'Nova Vale', year: 2024, originalName: 'midnight_run_live.mp3' });
    const summary = await enrichTrack(store, id, { offline: true });
    assert.equal(summary.status, 'partial');
    assert.equal(summary.offline, true);
    assert.equal(summary.degraded, true);
    const track = store.getTrack(id);
    assert.equal(track.title, 'Midnight Run (Live)', 'producer tag and featured artist stripped from title');
    assert.equal(track.artist, 'Nova Vale');
    assert.equal(store.getMetadataExtra(id).identity.versionType, 'live');
    const credits = store.db.prepare('SELECT person_name, role FROM track_credits WHERE track_id = ? ORDER BY role, person_name').all(id);
    assert.deepEqual(credits.map((c) => `${c.role}:${c.person_name}`), ['featured_artist:Ada Line', 'producer:Kai']);
    assert.equal(currentProvenance(store, id, 'title').sourceType, 'embedded_tag');
    assert.equal(currentProvenance(store, id, 'version_type').sourceType, 'deterministic_rule');
    assert.deepEqual(provenanceCoverage(store, id, summary.applied), []);
    const job = store.db.prepare('SELECT * FROM enrichment_jobs WHERE id = ?').get(summary.jobId);
    assert.equal(job.status, 'partial');
    assert.ok(job.finished_at);
    // A second enrichment run does not duplicate credits.
    await enrichTrack(store, id, { offline: true });
    const creditCount = Number(store.db.prepare('SELECT COUNT(*) AS n FROM track_credits WHERE track_id = ?').get(id).n);
    assert.equal(creditCount, 2);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('completeness score follows the weighted sections and lists missing fields', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const id = addTrack(store, { title: 'First Light', artist: 'Nova Vale', album: 'First Light', year: 2021, genre: 'Ambient', lyrics: 'la la' });
    const before = completenessForTrack(store, id);
    assert.equal(before.sections.cover.score, 0);
    assert.equal(before.sections.credits.score, 0);
    assert.equal(before.sections.lyrics.score, 10);
    assert.ok(before.missing.includes('cover'));
    assert.ok(before.missing.includes('producer_credit'));
    assert.equal(before.score, before.sections.identity.score + before.sections.dates.score + before.sections.lyrics.score + before.sections.taxonomy.score);
    const source = fixtureSource({
      'First Light': { ok: true, recordings: [{ recordingId: 'mb-first', title: 'First Light', artist: 'Nova Vale', album: 'First Light', year: 2021, score: 97, source: 'MusicBrainz' }] },
    });
    await enrichTrack(store, id, { sources: source, offline: false });
    const after = completenessForTrack(store, id);
    assert.ok(after.score > before.score);
    assert.ok(!after.missing.includes('recording_id'));
    assert.equal(store.getMetadataExtra(id).enrichment.score, after.score);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('batch enrichment over 1000 tracks is resumable and skips done tracks on rerun', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    const artistId = store.getOrCreateArtist('Batch Artist');
    store.transaction(() => {
      for (let i = 0; i < 1000; i += 1) {
        store.insertTrack({
          title: `Batch Track ${i + 1}`,
          artistId,
          albumId: null,
          durationMs: 180000,
          filePath: `/tmp/galaxy-batch/${i}.mp3`,
          fileHash: `batch-hash-${i}`,
          sourceHash: `batch-src-${i}`,
          format: 'mp3',
          originalName: `batch_track_${i}.mp3`,
          sourceType: 'local',
          albumArtist: 'Batch Artist',
        });
      }
    });
    const started = Date.now();
    const first = await runEnrichmentBatch(store, { offline: true, limit: 1000 });
    const elapsed = Date.now() - started;
    assert.equal(first.total, 1000);
    assert.equal(first.processed, 1000);
    assert.equal(first.failed, 0);
    assert.equal(first.statusCounts.partial, 1000, 'offline run labels all tracks partial');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM enrichment_jobs').get().n), 1000);
    // Rerun without force: all tracks are done/partial? partial is not done, so offline partial tracks are retried by design.
    // Force a done status check with a small fixture batch below.
    assert.ok(elapsed < 60000, `1000-track batch finished in ${elapsed} ms`);

    // Resumable skip: mark all done, rerun must process zero.
    store.db.prepare("UPDATE tracks SET enrichment_status = 'done'").run();
    const second = await runEnrichmentBatch(store, { offline: true, limit: 1000 });
    assert.equal(second.total, 0);
    assert.equal(second.processed, 0);
    // Limit works for chunked resumes.
    const one = await runEnrichmentBatch(store, { offline: true, limit: 1, force: true });
    assert.equal(one.total, 1);
    assert.equal(one.processed, 1);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
