import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { GalaxyStore, SCHEMA_VERSION, PROVENANCE_SOURCE_TYPES, EVIDENCE_TIERS, VERSION_TYPES, RELEASE_STATUSES, VERSION_RELATIONS, CREDIT_ROLES, QUALITY_LABELS, SOURCE_CEILINGS, SPECTRAL_CONFIDENCE } from '../server/db.mjs';
import { rollbackDatabase } from '../scripts/rollback-db.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-migration-'));
}

const OLD_TABLES = ['settings', 'artists', 'albums', 'tracks', 'playlists', 'playlist_tracks', 'plays', 'imports', 'metadata_reviews', 'metadata_undo', 'watched_folders', 'lyrics_cache', 'eq_presets', 'player_session', 'vault_sync_hashes', 'mcp_audit'];
const NEW_TABLES = ['metadata_provenance', 'track_versions', 'track_credits', 'track_samples', 'track_quality', 'enrichment_jobs'];

function tableCounts(db, tables) {
  const counts = {};
  for (const table of tables) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (exists) counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }
  return counts;
}

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

/** Builds a V2-shaped database at schema v5 with realistic rows in every core table. */
function buildV5Database(dataDir) {
  const store = new GalaxyStore(dataDir, { targetSchemaVersion: 5 });
  assert.equal(store.schemaVersion(), 5, 'fixture database starts at schema v5');
  const now = '2026-12-20T10:00:00.000Z';
  const db = store.db;
  db.prepare("INSERT INTO artists (name, name_key, created_at) VALUES ('Nova Vale', 'nova vale', ?)").run(now);
  db.prepare("INSERT INTO artists (name, name_key, created_at) VALUES ('Ada Line', 'ada line', ?)").run(now);
  db.prepare("INSERT INTO albums (title, title_key, artist_id, year, created_at, updated_at) VALUES ('First Light', 'first light', 1, 2021, ?, ?)").run(now, now);
  const insertTrack = db.prepare(
    `INSERT INTO tracks (title, artist_id, album_id, track_number, disc_number, year, genre, duration_ms, file_path, file_hash, source_hash, format, bitrate, sample_rate, size_bytes, metadata_confidence, needs_review, source_type, source_url, original_name, added_at, updated_at, album_artist, liked, lyrics_plain, lyrics_source, replaygain_track_gain, replaygain_album_gain, replaygain_source, original_path, inbox_source, thumb_file, lyrics_offset_ms, ai_notes, ai_tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertTrack.run('First Light', 1, 1, 1, 1, 2021, 'Ambient', 14000, '/lib/first-light.mp3', 'hash-a', 'src-a', 'mp3', 320, 44100, 1024, 100, 0, 'local', null, 'first-light.mp3', now, now, 'Nova Vale', 1, 'line one', 'sidecar', -5.5, -6.1, 'track', '/orig/first-light.mp3', 'inbox', 'thumb-a.jpg', 0, 'note a', '["calm"]');
  insertTrack.run('Second Light', 1, 1, 2, 1, 2021, 'Ambient', 20000, '/lib/second-light.mp3', 'hash-b', 'src-b', 'mp3', 320, 44100, 1024, 60, 1, 'local', null, 'second-light.mp3', now, now, 'Nova Vale', 0, null, null, null, null, null, null, null, null, 0, null, null);
  insertTrack.run('Other Song', 2, null, null, 1, 2022, 'Pop', 18000, '/lib/other-song.mp3', 'hash-c', 'src-c', 'mp3', 320, 44100, 1024, 100, 0, 'local', null, 'other-song.mp3', now, now, 'Ada Line', 0, null, null, null, null, null, null, null, null, 0, null, null);
  db.prepare("INSERT INTO playlists (name, description, created_at, updated_at) VALUES ('Night', '', ?, ?)").run(now, now);
  db.prepare("INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (1, 1, 0, ?), (1, 2, 1, ?)").run(now, now);
  db.prepare("INSERT INTO plays (session_id, track_id, started_at, updated_at, ms_played, completed, counted) VALUES ('s1', 1, ?, ?, 14000, 1, 1), ('s2', 2, ?, ?, 8000, 0, 0)").run(now, now, now, now);
  db.prepare("INSERT INTO imports (id, source_type, status, total, processed, imported, started_at, finished_at) VALUES ('imp-1', 'local', 'completed', 3, 3, 3, ?, ?)").run(now, now);
  db.prepare("INSERT INTO metadata_reviews (track_id, import_id, kind, confidence, current_json, candidate_json, candidates_json, status, created_at) VALUES (2, 'imp-1', 'import', 60, '{}', '{}', '[]', 'pending', ?)").run(now);
  db.prepare("INSERT INTO metadata_undo (batch_id, track_id, created_at, prior_json, after_json, source, status) VALUES ('b1', 1, ?, '{}', '{}', 'edit', 'applied')").run(now);
  db.prepare("INSERT INTO watched_folders (path, kind, enabled, created_at) VALUES ('/inbox', 'inbox', 1, ?)").run(now);
  db.prepare("INSERT INTO lyrics_cache (cache_key, payload_json, fetched_at) VALUES ('k1', '{\"lines\":[]}', ?)").run(now);
  db.prepare("INSERT INTO player_session (id, queue_json, queue_index, current_track_id, position_ms, updated_at) VALUES (1, '[1,2]', 1, 2, 4321, ?)").run(now);
  db.prepare("INSERT INTO vault_sync_hashes (track_id, content_hash, synced_at) VALUES (1, 'abc', ?)").run(now);
  db.prepare("INSERT INTO mcp_audit (at, transport, tool, permission, args_summary, result, status) VALUES (?, 'http', 'search_library', 'read', '{}', 'ok', 'ok')").run(now);
  db.prepare("INSERT INTO settings (key, value) VALUES ('customKeepMe', 'kept') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const oldCounts = tableCounts(db, OLD_TABLES);
  store.close();
  return oldCounts;
}

test('schema v6 migration: backup, data preserved, new tables and columns, idempotent second open', () => {
  const dataDir = tempDir();
  try {
    const beforeCounts = buildV5Database(dataDir);
    assert.equal(beforeCounts.tracks, 3);
    assert.equal(beforeCounts.plays, 2);

    // Sanity: v5 has no metadata_provenance table yet.
    const rawBefore = new DatabaseSync(path.join(dataDir, 'galaxy.db'), { readOnly: true });
    assert.equal(rawBefore.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metadata_provenance'").get(), undefined);
    rawBefore.close();

    const store = new GalaxyStore(dataDir);
    assert.equal(SCHEMA_VERSION, 8);
    assert.equal(store.schemaVersion(), 8, 'database upgraded to schema v8');
    assert.ok(store.lastMigrationBackup && fs.existsSync(store.lastMigrationBackup), 'pre-migration backup exists');
    assert.match(path.basename(store.lastMigrationBackup), /^galaxy-pre-v8-.*\.db$/);
    const backupCheck = new DatabaseSync(store.lastMigrationBackup, { readOnly: true });
    assert.equal(Number(backupCheck.prepare('PRAGMA user_version').get().user_version), 5, 'backup is the v5 snapshot');
    assert.equal(Number(backupCheck.prepare('SELECT COUNT(*) AS n FROM tracks').get().n), 3, 'backup holds all v5 tracks');
    backupCheck.close();

    // Existing rows preserved.
    const afterCounts = tableCounts(store.db, OLD_TABLES);
    for (const table of OLD_TABLES) {
      if (beforeCounts[table] !== undefined) assert.equal(afterCounts[table], beforeCounts[table], `row count kept for ${table}`);
    }
    assert.equal(store.getSetting('customKeepMe'), 'kept', 'custom settings kept');
    assert.equal(store.getTrack(1).title, 'First Light', 'track row unchanged');
    assert.equal(store.getTrack(2).needsReview, true, 'review flag kept');

    // New tables exist and are empty.
    for (const table of NEW_TABLES) {
      assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `table ${table} exists`);
      assert.equal(Number(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), 0, `table ${table} starts empty`);
    }
    // New columns and defaults.
    const trackCols = columns(store.db, 'tracks');
    for (const col of ['recording_id', 'musicbrainz_recording_id', 'musicbrainz_release_id', 'isrc', 'acoustid', 'chromaprint_fingerprint', 'version_type', 'release_status', 'era', 'explicit', 'language', 'subgenre', 'mood_tags_json', 'bpm', 'musical_key', 'energy', 'danceability', 'valence', 'loudness_lufs', 'enrichment_status', 'enrichment_score', 'last_enriched_at', 'enrichment_error', 'recorded_date', 'leaked_date', 'released_date', 'uploaded_date']) {
      assert.ok(trackCols.includes(col), `tracks.${col} exists`);
    }
    for (const col of ['musicbrainz_artist_id', 'aliases_json', 'formed_year', 'country', 'disambiguation']) assert.ok(columns(store.db, 'artists').includes(col), `artists.${col} exists`);
    for (const col of ['musicbrainz_release_group_id', 'release_type', 'label', 'catalog_number', 'barcode']) assert.ok(columns(store.db, 'albums').includes(col), `albums.${col} exists`);
    const oldRow = store.db.prepare('SELECT version_type, release_status, enrichment_status, enrichment_score, explicit, recorded_date, released_date FROM tracks WHERE id = 1').get();
    assert.equal(oldRow.version_type, 'unknown');
    assert.equal(oldRow.release_status, 'unknown');
    assert.equal(oldRow.enrichment_status, 'pending');
    assert.equal(Number(oldRow.enrichment_score), 0);
    assert.equal(oldRow.explicit, null);
    assert.equal(oldRow.recorded_date, null);
    assert.equal(oldRow.released_date, null);

    // metadata_provenance columns from spec 3.5.
    for (const col of ['id', 'track_id', 'field', 'value_json', 'source_type', 'source_name', 'source_url', 'evidence_tier', 'confidence', 'quote', 'retrieved_at', 'applied', 'superseded_by', 'job_id', 'note']) {
      assert.ok(columns(store.db, 'metadata_provenance').includes(col), `metadata_provenance.${col} exists`);
    }
    // Enums cover every value the spec lists.
    for (const value of ['embedded_tag', 'filename', 'musicbrainz', 'cover_art_archive', 'discogs', 'wikidata', 'wikipedia', 'genius', 'lrclib', 'youtube_metadata', 'acoustid', 'audio_analysis', 'open_model_research', 'deterministic_rule', 'user_edit']) assert.ok(PROVENANCE_SOURCE_TYPES.includes(value), `source type ${value}`);
    assert.deepEqual(EVIDENCE_TIERS, ['official', 'structured', 'reference', 'fan', 'model_inference', 'user']);
    assert.ok(VERSION_TYPES.includes('sped_up') && VERSION_TYPES.includes('unknown'));
    assert.ok(RELEASE_STATUSES.includes('leaked') && RELEASE_STATUSES.includes('vault'));
    assert.ok(VERSION_RELATIONS.includes('remaster_of') && VERSION_RELATIONS.includes('duplicate_candidate'));
    assert.ok(CREDIT_ROLES.includes('producer') && CREDIT_ROLES.includes('sample_source_artist'));
    assert.ok(QUALITY_LABELS.includes('verified_lossless') && QUALITY_LABELS.includes('suspect_transcode'));
    assert.deepEqual(SOURCE_CEILINGS, ['lossless_source', 'lossy_source', 'unknown']);
    assert.deepEqual(SPECTRAL_CONFIDENCE, ['consistent', 'inconclusive', 'likely_transcode']);

    // New write path works and the track detail read returns it.
    const now = new Date().toISOString();
    store.db.prepare("INSERT INTO metadata_provenance (track_id, field, value_json, source_type, source_name, evidence_tier, confidence, applied, created_at) VALUES (1, 'title', '\"First Light\"', 'embedded_tag', 'ID3 tag', 'structured', 95, 1, ?)").run(now);
    store.db.prepare("INSERT INTO track_credits (track_id, person_name, person_key, role, source, confidence) VALUES (1, 'Nova Vale', 'nova vale', 'primary_artist', 'embedded_tag', 100)").run();
    store.db.prepare("INSERT INTO track_samples (track_id, sampled_title, sampled_artist, sampled_year, source, confidence) VALUES (1, 'Old Tape', 'Someone', 1975, 'research', 70)").run();
    store.db.prepare("INSERT INTO track_quality (track_id, codec, container, bit_depth, sample_rate, bitrate, source_ceiling, quality_label, transformations_json) VALUES (1, 'mp3', 'mp3', 16, 44100, 320, 'lossy_source', 'lossy_high', '[]')").run();
    store.db.prepare("INSERT INTO enrichment_jobs (track_id, kind, status, attempts, lane, model) VALUES (1, 'enrich', 'queued', 0, 'local', 'qwen2.5:7b-instruct')").run();
    const extra = store.getMetadataExtra(1);
    assert.equal(extra.provenance.length, 1);
    assert.equal(extra.provenance[0].sourceType, 'embedded_tag');
    assert.equal(extra.credits[0].role, 'primary_artist');
    assert.equal(extra.samples[0].sampledTitle, 'Old Tape');
    assert.equal(extra.quality.qualityLabel, 'lossy_high');
    assert.equal(extra.identity.versionType, 'unknown');
    assert.equal(extra.enrichment.status, 'pending');
    assert.deepEqual(extra.dates, { recorded: null, leaked: null, released: null, uploaded: null });
    assert.deepEqual(extra.versions, []);
    assert.equal(extra.jobs.length, 1);
    assert.equal(store.getMetadataExtra(999), null);
    store.close();

    // Idempotent second run: no new backup, data and schema unchanged.
    const backupsBefore = fs.readdirSync(path.join(dataDir, 'Backups')).filter((name) => /^galaxy-pre-v\d+/.test(name));
    const second = new GalaxyStore(dataDir);
    assert.equal(second.schemaVersion(), 8);
    assert.equal(second.lastMigrationBackup, null, 'second open does not migrate or back up again');
    const backupsAfter = fs.readdirSync(path.join(dataDir, 'Backups')).filter((name) => /^galaxy-pre-v\d+/.test(name));
    assert.deepEqual(backupsAfter, backupsBefore, 'no extra backup on the second open');
    assert.equal(Number(second.db.prepare('SELECT COUNT(*) AS n FROM tracks').get().n), 3);
    assert.equal(Number(second.db.prepare('SELECT COUNT(*) AS n FROM metadata_provenance').get().n), 1, 'v6 data survives reopen');
    second.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('rollback script restores the pre-migration backup on a copy and keeps a safety copy', () => {
  const dataDir = tempDir();
  try {
    const beforeCounts = buildV5Database(dataDir);
    const store = new GalaxyStore(dataDir);
    assert.equal(store.schemaVersion(), 8);
    const backupPath = store.lastMigrationBackup;
    // Add a v6-only row after migration so we can see rollback remove the new table data.
    store.db.prepare("INSERT INTO metadata_provenance (track_id, field, value_json, source_type, evidence_tier, applied) VALUES (1, 'year', '2021', 'embedded_tag', 'structured', 1)").run();
    store.close();

    const result = rollbackDatabase({ dataDir, backupPath });
    assert.equal(result.after.schemaVersion, 5, 'rollback restores schema v5');
    assert.equal(result.after.hasMetadataProvenance, false, 'v6 table removed by rollback');
    assert.ok(fs.existsSync(result.safetyCopyPath), 'safety copy of the pre-rollback database exists');
    const safety = new DatabaseSync(result.safetyCopyPath, { readOnly: true });
    assert.equal(Number(safety.prepare('PRAGMA user_version').get().user_version), 8, 'safety copy keeps the v8 database');
    safety.close();
    for (const table of ['artists', 'albums', 'tracks', 'playlists', 'playlist_tracks', 'plays', 'imports', 'metadata_reviews', 'metadata_undo', 'mcp_audit']) {
      assert.equal(result.after.counts[table], beforeCounts[table], `rollback keeps row count for ${table}`);
    }

    // Reopen after rollback upgrades cleanly again with all rows intact.
    const reopened = new GalaxyStore(dataDir);
    assert.equal(reopened.schemaVersion(), 8);
    assert.equal(reopened.getTrack(1).title, 'First Light');
    assert.equal(Number(reopened.db.prepare('SELECT COUNT(*) AS n FROM plays').get().n), 2);
    assert.equal(Number(reopened.db.prepare('SELECT COUNT(*) AS n FROM metadata_provenance').get().n), 0, 'rolled-back v6 row is gone');
    reopened.close();

    // CLI path: newest backup found automatically, exit 0, v6 rolled back to v5.
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'rollback-db.mjs'), '--data-dir', dataDir], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /schema version: v8 -> v5/);
    assert.match(cli.stdout, /metadata_provenance table present: false/);
    const cliCheck = new DatabaseSync(path.join(dataDir, 'galaxy.db'), { readOnly: true });
    assert.equal(Number(cliCheck.prepare('PRAGMA user_version').get().user_version), 5, 'CLI rollback restores v5');
    cliCheck.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('kill in the middle of the v6 migration leaves no partial schema and keeps v5 rows', () => {
  const dataDir = tempDir();
  try {
    const beforeCounts = buildV5Database(dataDir);
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `import { GalaxyStore } from ${JSON.stringify(path.join(ROOT, 'server', 'db.mjs'))}; new GalaxyStore(${JSON.stringify(dataDir)});`],
      { encoding: 'utf8', env: { ...process.env, GALAXY_TEST_KILL_IN_MIGRATION: '6' } },
    );
    assert.equal(child.signal, 'SIGKILL', 'child process was killed mid-migration');

    // Inspect the database as-is: the uncommitted DDL must be gone.
    const raw = new DatabaseSync(path.join(dataDir, 'galaxy.db'), { readOnly: true });
    assert.equal(Number(raw.prepare('PRAGMA user_version').get().user_version), 5, 'schema version stays at v5 after the kill');
    assert.equal(raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metadata_provenance'").get(), undefined, 'no partially created v6 table');
    assert.equal(raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'track_quality'").get(), undefined, 'no later v6 table');
    assert.ok(!columns(raw, 'tracks').includes('recorded_date'), 'no v6 track columns left behind');
    const rawCounts = tableCounts(raw, ['artists', 'albums', 'tracks', 'plays', 'playlists']);
    assert.equal(Number(rawCounts.tracks), beforeCounts.tracks);
    assert.equal(Number(rawCounts.plays), beforeCounts.plays);
    raw.close();

    // The next normal open migrates cleanly.
    const store = new GalaxyStore(dataDir);
    assert.equal(store.schemaVersion(), 8);
    assert.ok(store.lastMigrationBackup && fs.existsSync(store.lastMigrationBackup));
    assert.equal(store.getTrack(1).title, 'First Light');
    assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS n FROM tracks').get().n), 3);
    store.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('failed migration restores the pre-migration snapshot in process', () => {
  const dataDir = tempDir();
  try {
    // Corrupt the target by creating a conflicting view named metadata_provenance so the v6 DDL fails.
    buildV5Database(dataDir);
    const raw = new DatabaseSync(path.join(dataDir, 'galaxy.db'));
    raw.exec('CREATE VIEW metadata_provenance AS SELECT 1 AS id');
    raw.close();
    assert.throws(() => new GalaxyStore(dataDir), (error) => error.code === 'migration_failed');
    const check = new DatabaseSync(path.join(dataDir, 'galaxy.db'), { readOnly: true });
    assert.equal(Number(check.prepare('PRAGMA user_version').get().user_version), 5, 'failed migration leaves v5 intact');
    assert.equal(Number(check.prepare('SELECT COUNT(*) AS n FROM tracks').get().n), 3);
    check.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
