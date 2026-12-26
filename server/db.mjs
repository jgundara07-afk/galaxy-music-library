import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { slugify } from './text.mjs';
import { moveFileSync, safeUnlink } from './fsUtil.mjs';
import { AppError } from './errors.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function platformDataDir() {
  if (process.env.GALAXY_DATA_DIR) return path.resolve(process.env.GALAXY_DATA_DIR);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.cwd(), 'AppData', 'Local');
    return path.join(base, 'GalaxyMusic');
  }
  if (process.platform === 'darwin') {
    return path.join(process.env.HOME || process.cwd(), 'Library', 'Application Support', 'GalaxyMusic');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME || process.cwd(), '.local', 'share'), 'galaxy-music');
}

export function findProjectToolsDir() {
  const candidates = [
    process.env.GALAXY_TOOLS_DIR,
    path.resolve(__dirname, '..', 'tools', 'bin'),
    path.resolve(__dirname, '..', 'tools'),
    path.resolve(__dirname, '..', '..', 'tools', 'bin'),
    path.resolve(process.cwd(), 'tools', 'bin'),
    path.resolve(process.cwd(), 'tools'),
  ].filter(Boolean);
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'yt-dlp.exe')) || fs.existsSync(path.join(dir, 'yt-dlp'))) || candidates[0];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL,
  artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  year INTEGER,
  cover_file TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(title_key, artist_id)
);

CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist_id INTEGER NOT NULL REFERENCES artists(id),
  album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,
  track_number INTEGER,
  disc_number INTEGER,
  year INTEGER,
  genre TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  file_path TEXT NOT NULL UNIQUE,
  file_hash TEXT NOT NULL UNIQUE,
  source_hash TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'mp3',
  bitrate INTEGER,
  sample_rate INTEGER,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  cover_file TEXT,
  metadata_confidence INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  source_type TEXT NOT NULL DEFAULT 'local',
  source_url TEXT,
  original_name TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
CREATE INDEX IF NOT EXISTS idx_tracks_source_hash ON tracks(source_hash);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_order ON playlist_tracks(playlist_id, position);

CREATE TABLE IF NOT EXISTS plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL UNIQUE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ms_played INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  counted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_plays_track ON plays(track_id);
CREATE INDEX IF NOT EXISTS idx_plays_counted ON plays(counted, started_at);

CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  status TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  imported INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT
);
`;

const nowIso = () => new Date().toISOString();

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
}

/**
 * Versioned schema migrations. Each migration is idempotent and runs inside a
 * transaction. Before any migration the database is copied to Backups/.
 */
const MIGRATIONS = [
  {
    version: 2,
    name: 'v2-metadata-inbox',
    up(db) {
      const addColumn = (table, column, definition) => {
        if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      };
      addColumn('tracks', 'album_artist', 'TEXT');
      addColumn('tracks', 'liked', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('tracks', 'lyrics_plain', 'TEXT');
      addColumn('tracks', 'lyrics_synced', 'TEXT');
      addColumn('tracks', 'lyrics_source', 'TEXT');
      addColumn('tracks', 'ai_tags', 'TEXT');
      addColumn('tracks', 'replaygain_track_gain', 'REAL');
      addColumn('tracks', 'replaygain_album_gain', 'REAL');
      addColumn('tracks', 'original_path', 'TEXT');
      addColumn('tracks', 'inbox_source', 'TEXT');
      addColumn('tracks', 'thumb_file', 'TEXT');
      addColumn('albums', 'album_artist_key', 'TEXT');
      addColumn('albums', 'disc_total', 'INTEGER');

      // Backfill album artist so existing libraries keep their grouping.
      db.exec(`
        UPDATE albums SET album_artist_key = (
          SELECT lower(trim(name)) FROM artists WHERE artists.id = albums.artist_id
        ) WHERE album_artist_key IS NULL;
      `);
      db.exec(`
        UPDATE tracks SET album_artist = COALESCE(
          (SELECT ar.name FROM albums al JOIN artists ar ON ar.id = al.artist_id WHERE al.id = tracks.album_id),
          (SELECT name FROM artists WHERE id = tracks.artist_id)
        ) WHERE album_artist IS NULL;
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS metadata_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          import_id TEXT,
          kind TEXT NOT NULL DEFAULT 'import',
          confidence INTEGER NOT NULL DEFAULT 0,
          current_json TEXT NOT NULL DEFAULT '{}',
          candidate_json TEXT NOT NULL DEFAULT '{}',
          candidates_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL,
          resolved_at TEXT,
          applied_json TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_metadata_reviews_status ON metadata_reviews(status, track_id);

        CREATE TABLE IF NOT EXISTS metadata_undo (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT NOT NULL,
          track_id INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          backup_path TEXT,
          prior_json TEXT NOT NULL,
          after_json TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'edit',
          status TEXT NOT NULL DEFAULT 'applied',
          reverted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_metadata_undo_batch ON metadata_undo(batch_id);

        CREATE TABLE IF NOT EXISTS watched_folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          path TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL DEFAULT 'inbox',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          last_scan_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_tracks_liked ON tracks(liked);
        CREATE INDEX IF NOT EXISTS idx_plays_started_at ON plays(started_at);
      `);
    },
  },
];

MIGRATIONS.push({
  version: 3,
  name: 'v3-fts-search-lyrics',
  up(db) {
    if (!hasColumn(db, 'tracks', 'lyrics_offset_ms')) db.exec('ALTER TABLE tracks ADD COLUMN lyrics_offset_ms INTEGER NOT NULL DEFAULT 0');
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
        title, artist, album_artist, album, genre, year, lyrics_plain,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS lyrics_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL
      );
    `);
    // Backfill the full-text index from the existing library.
    db.exec(`
      INSERT INTO tracks_fts(rowid, title, artist, album_artist, album, genre, year, lyrics_plain)
      SELECT t.id, t.title, COALESCE(ar.name, ''),
             COALESCE(t.album_artist, ar.name, ''),
             COALESCE(al.title, ''), COALESCE(t.genre, ''),
             COALESCE(CAST(t.year AS TEXT), ''), COALESCE(t.lyrics_plain, '')
      FROM tracks t
      JOIN artists ar ON ar.id = t.artist_id
      LEFT JOIN albums al ON al.id = t.album_id
      WHERE NOT EXISTS (SELECT 1 FROM tracks_fts WHERE tracks_fts.rowid = t.id);
    `);
  },
});

export const EQ_BAND_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const BUILTIN_EQ_PRESETS = [
  { name: 'Flat', preampDb: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: 'Bass', preampDb: -2, bands: [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0] },
  { name: 'Treble', preampDb: -1, bands: [0, 0, 0, 0, 0, 0, 1, 2.5, 4, 4.5] },
  { name: 'Vocal', preampDb: -1.5, bands: [-2, -1.5, 0, 1.5, 3, 3, 2, 1, 0, -1] },
  { name: 'Galaxy', preampDb: -2, bands: [3, 2, 0.5, -1, -1.5, 0, 1.5, 2.5, 3, 2] },
];

MIGRATIONS.push({
  version: 4,
  name: 'v4-player-eq-replaygain',
  up(db) {
    if (!hasColumn(db, 'tracks', 'replaygain_source')) db.exec('ALTER TABLE tracks ADD COLUMN replaygain_source TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS eq_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        preamp_db REAL NOT NULL DEFAULT 0,
        bands_json TEXT NOT NULL,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const ts = new Date().toISOString();
    const insert = db.prepare(
      'INSERT OR IGNORE INTO eq_presets (name, preamp_db, bands_json, is_builtin, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
    );
    for (const preset of BUILTIN_EQ_PRESETS) insert.run(preset.name, preset.preampDb, JSON.stringify(preset.bands), ts, ts);
  },
});

MIGRATIONS.push({
  version: 5,
  name: 'v5-vault-mcp-session',
  up(db) {
    if (!hasColumn(db, 'tracks', 'ai_notes')) db.exec('ALTER TABLE tracks ADD COLUMN ai_notes TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS player_session (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        queue_json TEXT NOT NULL DEFAULT '[]',
        queue_index INTEGER NOT NULL DEFAULT 0,
        current_track_id INTEGER,
        position_ms INTEGER NOT NULL DEFAULT 0,
        shuffle INTEGER NOT NULL DEFAULT 0,
        repeat_mode TEXT NOT NULL DEFAULT 'off',
        volume REAL NOT NULL DEFAULT 0.8,
        muted INTEGER NOT NULL DEFAULT 0,
        context_label TEXT NOT NULL DEFAULT 'Your library',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vault_sync_hashes (
        track_id INTEGER PRIMARY KEY,
        content_hash TEXT NOT NULL,
        synced_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        transport TEXT NOT NULL,
        tool TEXT NOT NULL,
        permission TEXT NOT NULL DEFAULT 'read',
        args_summary TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ok',
        duration_ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_audit_at ON mcp_audit(id DESC);
    `);
  },
});

MIGRATIONS.push({
  version: 6,
  name: 'v6-moat-foundation',
  up(db) {
    const addColumn = (table, column, definition) => {
      if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    // Track identity and version (spec 3.1). All new columns are nullable or defaulted so V2 rows stay valid.
    addColumn('tracks', 'recording_id', 'TEXT');
    addColumn('tracks', 'musicbrainz_recording_id', 'TEXT');
    addColumn('tracks', 'musicbrainz_release_id', 'TEXT');
    addColumn('tracks', 'isrc', 'TEXT');
    addColumn('tracks', 'acoustid', 'TEXT');
    addColumn('tracks', 'chromaprint_fingerprint', 'TEXT');
    addColumn('tracks', 'version_type', "TEXT NOT NULL DEFAULT 'unknown'");
    addColumn('tracks', 'release_status', "TEXT NOT NULL DEFAULT 'unknown'");
    addColumn('tracks', 'era', 'TEXT');
    addColumn('tracks', 'explicit', 'INTEGER');
    addColumn('tracks', 'language', 'TEXT');
    addColumn('tracks', 'subgenre', 'TEXT');
    addColumn('tracks', 'mood_tags_json', 'TEXT');
    addColumn('tracks', 'bpm', 'REAL');
    addColumn('tracks', 'musical_key', 'TEXT');
    addColumn('tracks', 'energy', 'REAL');
    addColumn('tracks', 'danceability', 'REAL');
    addColumn('tracks', 'valence', 'REAL');
    addColumn('tracks', 'loudness_lufs', 'REAL');
    addColumn('tracks', 'enrichment_status', "TEXT NOT NULL DEFAULT 'pending'");
    addColumn('tracks', 'enrichment_score', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('tracks', 'last_enriched_at', 'TEXT');
    addColumn('tracks', 'enrichment_error', 'TEXT');
    // Dates distinct forever (spec 3.2). Text, nullable. Precision is encoded by length:
    // YYYY = year only, YYYY-MM = year and month, YYYY-MM-DD = full date. Never fabricate parts.
    addColumn('tracks', 'recorded_date', 'TEXT');
    addColumn('tracks', 'leaked_date', 'TEXT');
    addColumn('tracks', 'released_date', 'TEXT');
    addColumn('tracks', 'uploaded_date', 'TEXT');
    // Artists and albums (spec 3.1).
    addColumn('artists', 'musicbrainz_artist_id', 'TEXT');
    addColumn('artists', 'aliases_json', 'TEXT');
    addColumn('artists', 'formed_year', 'INTEGER');
    addColumn('artists', 'country', 'TEXT');
    addColumn('artists', 'disambiguation', 'TEXT');
    addColumn('albums', 'musicbrainz_release_group_id', 'TEXT');
    addColumn('albums', 'release_type', 'TEXT');
    addColumn('albums', 'label', 'TEXT');
    addColumn('albums', 'catalog_number', 'TEXT');
    addColumn('albums', 'barcode', 'TEXT');

    db.exec(`
      CREATE TABLE IF NOT EXISTS metadata_provenance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        field TEXT NOT NULL,
        value_json TEXT,
        source_type TEXT NOT NULL,
        source_name TEXT,
        source_url TEXT,
        evidence_tier TEXT NOT NULL DEFAULT 'structured',
        confidence REAL,
        quote TEXT,
        retrieved_at TEXT,
        applied INTEGER NOT NULL DEFAULT 0,
        superseded_by INTEGER REFERENCES metadata_provenance(id) ON DELETE SET NULL,
        job_id INTEGER,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_provenance_track_field ON metadata_provenance(track_id, field);
      CREATE INDEX IF NOT EXISTS idx_provenance_job ON metadata_provenance(job_id);
    `);

    // Test-only hook: simulate a hard process kill in the middle of the migration.
    // The migration runs inside one transaction, so the next open must see no partial schema.
    if (process.env.GALAXY_TEST_KILL_IN_MIGRATION === '6' && !globalThis.__galaxyTestKilled) {
      globalThis.__galaxyTestKilled = true;
      process.kill(process.pid, 'SIGKILL');
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS track_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        related_track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        relation TEXT NOT NULL,
        confidence REAL,
        source TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_track_versions_track ON track_versions(track_id);
      CREATE INDEX IF NOT EXISTS idx_track_versions_related ON track_versions(related_track_id);

      CREATE TABLE IF NOT EXISTS track_credits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        person_name TEXT,
        person_key TEXT,
        person_mbid TEXT,
        role TEXT NOT NULL,
        source TEXT,
        confidence REAL,
        provenance_id INTEGER REFERENCES metadata_provenance(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_track_credits_track ON track_credits(track_id);

      CREATE TABLE IF NOT EXISTS track_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        sampled_title TEXT,
        sampled_artist TEXT,
        sampled_year INTEGER,
        source TEXT,
        confidence REAL,
        provenance_id INTEGER REFERENCES metadata_provenance(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_track_samples_track ON track_samples(track_id);

      CREATE TABLE IF NOT EXISTS track_quality (
        track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        codec TEXT,
        container TEXT,
        bit_depth INTEGER,
        sample_rate INTEGER,
        bitrate INTEGER,
        encoder TEXT,
        source_ceiling TEXT NOT NULL DEFAULT 'unknown',
        acquisition_source TEXT,
        transformations_json TEXT NOT NULL DEFAULT '[]',
        quality_label TEXT NOT NULL DEFAULT 'unknown',
        spectral_cutoff_hz INTEGER,
        spectral_shelf_db_per_khz REAL,
        spectral_confidence TEXT,
        spectrogram_file TEXT,
        analyzed_at TEXT,
        quality_notes TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS enrichment_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER REFERENCES tracks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        cost_cents REAL NOT NULL DEFAULT 0,
        model TEXT,
        lane TEXT,
        started_at TEXT,
        finished_at TEXT,
        error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_enrichment_jobs_track ON enrichment_jobs(track_id);
      CREATE INDEX IF NOT EXISTS idx_enrichment_jobs_status ON enrichment_jobs(status);
      CREATE INDEX IF NOT EXISTS idx_tracks_recording_id ON tracks(recording_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_mb_recording ON tracks(musicbrainz_recording_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_enrichment_status ON tracks(enrichment_status);
    `);
  },
});

MIGRATIONS.push({
  version: 7,
  name: 'v7-upgrade-replace-audit',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS asset_replacements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'completed',
        actor TEXT NOT NULL DEFAULT 'local_user',
        source_track_id INTEGER,
        source_title TEXT,
        reason TEXT,
        old_file_path TEXT NOT NULL,
        old_file_hash TEXT NOT NULL,
        old_source_hash TEXT,
        old_format TEXT,
        old_bitrate INTEGER,
        old_sample_rate INTEGER,
        old_size_bytes INTEGER,
        old_quality_json TEXT,
        archive_path TEXT NOT NULL,
        new_file_path TEXT NOT NULL,
        new_file_hash TEXT NOT NULL,
        new_source_hash TEXT,
        new_format TEXT,
        new_bitrate INTEGER,
        new_sample_rate INTEGER,
        new_size_bytes INTEGER,
        new_quality_json TEXT,
        new_archive_path TEXT,
        new_source_archive_path TEXT,
        created_at TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_asset_replacements_track ON asset_replacements(track_id, state);
      CREATE TABLE IF NOT EXISTS quality_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        track_id INTEGER,
        replacement_id INTEGER,
        action TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'local_user',
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_quality_audit_track ON quality_audit(track_id, id);
    `);
  },
});

MIGRATIONS.push({
  version: 8,
  name: 'v8-open-model-research',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS research_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        title TEXT,
        retrieved_at TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        source_rank TEXT,
        fixture INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_research_sources_retrieved ON research_sources(retrieved_at);
    `);
  },
});

MIGRATIONS.push({
  version: 9,
  name: 'v9-research-provenance',
  up(db) {
    if (!hasColumn(db, 'metadata_provenance', 'model')) db.exec('ALTER TABLE metadata_provenance ADD COLUMN model TEXT');
    if (!hasColumn(db, 'metadata_provenance', 'fixture')) db.exec('ALTER TABLE metadata_provenance ADD COLUMN fixture INTEGER NOT NULL DEFAULT 0');
  },
});

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export const PROVENANCE_SOURCE_TYPES = [
  'embedded_tag',
  'filename',
  'musicbrainz',
  'cover_art_archive',
  'discogs',
  'wikidata',
  'wikipedia',
  'genius',
  'lrclib',
  'youtube_metadata',
  'acoustid',
  'audio_analysis',
  'open_model_research',
  'deterministic_rule',
  'user_edit',
];

export const EVIDENCE_TIERS = ['official', 'structured', 'reference', 'fan', 'model_inference', 'user'];

export const VERSION_TYPES = [
  'studio',
  'live',
  'remix',
  'acoustic',
  'demo',
  'unreleased',
  'leak',
  'snippet',
  'instrumental',
  'sped_up',
  'slowed',
  'remaster',
  'radio_edit',
  'explicit',
  'clean',
  'unknown',
];

export const RELEASE_STATUSES = ['released', 'unreleased', 'leaked', 'vault', 'unknown'];

export const VERSION_RELATIONS = ['version_of', 'same_recording', 'remaster_of', 'live_of', 'demo_of', 'leak_of', 'remix_of', 'duplicate_candidate'];

export const CREDIT_ROLES = [
  'primary_artist',
  'featured_artist',
  'producer',
  'co_producer',
  'writer',
  'composer',
  'arranger',
  'mixer',
  'mastering',
  'engineer',
  'sample_source_artist',
  'performer',
];

export const QUALITY_LABELS = ['verified_lossless', 'lossless_container_unverified', 'suspect_transcode', 'lossy_high', 'lossy_source_ceiling', 'unknown'];

export const SOURCE_CEILINGS = ['lossless_source', 'lossy_source', 'unknown'];

export const SPECTRAL_CONFIDENCE = ['consistent', 'inconclusive', 'likely_transcode'];

export const LOSSLESS_FORMATS = new Set(['flac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'dsf', 'dff', 'alac']);

export function isLosslessFormat(format) {
  return LOSSLESS_FORMATS.has(String(format || '').toLowerCase());
}

/** Accent and punctuation folding shared by search helpers. Keeps Unicode letters. */
export function foldSearchText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2019']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function ftsTokens(query) {
  return foldSearchText(String(query ?? '').replace(/"/g, ' '))
    .split(' ')
    .filter((token) => token.length > 0);
}

/**
 * Builds an FTS5 MATCH expression. Quoted input becomes an exact phrase;
 * otherwise every word is ANDed and prefix-matched.
 */
export function buildFtsQuery(query) {
  const raw = String(query ?? '').trim();
  if (!raw) return '';
  const phraseMatch = /"([^"]+)"/.exec(raw);
  if (phraseMatch) {
    const tokens = ftsTokens(phraseMatch[1]);
    if (tokens.length > 0) return `"${tokens.join(' ')}"`;
  }
  const tokens = ftsTokens(raw);
  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token}"*`).join(' ');
}

export class GalaxyStore {
  constructor(dataDir = platformDataDir(), options = {}) {
    this.txDepth = 0;
    this.targetSchemaVersion = options.targetSchemaVersion ? Number(options.targetSchemaVersion) : null;
    this.dataDir = path.resolve(dataDir);
    this.libraryDir = this.dataDir; // replaced after settings load
    this.coversDir = path.join(this.dataDir, 'Covers');
    this.thumbsDir = path.join(this.coversDir, 'thumbs');
    this.tmpDir = path.join(this.dataDir, 'Temporary');
    this.backupsDir = path.join(this.dataDir, 'Backups');
    this.tagsBackupDir = path.join(this.backupsDir, 'tags');
    this.dbPath = path.join(this.dataDir, 'galaxy.db');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.coversDir, { recursive: true });
    fs.mkdirSync(this.thumbsDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    fs.mkdirSync(this.tagsBackupDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(SCHEMA);
    this.lastMigrationBackup = null;
    this.#migrate();
    this.#initSettings();
    this.markStaleImports();
  }

  #migrate() {
    const current = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
    const target = this.targetSchemaVersion ? Math.min(this.targetSchemaVersion, SCHEMA_VERSION) : SCHEMA_VERSION;
    if (current >= target) return;
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(this.backupsDir, `galaxy-pre-v${target}-${stamp}.db`);
    // VACUUM INTO gives a consistent snapshot that includes WAL content.
    this.db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
    this.lastMigrationBackup = backupPath;
    try {
      for (const migration of MIGRATIONS) {
        if (migration.version <= current || migration.version > target) continue;
        this.db.exec('BEGIN IMMEDIATE');
        try {
          migration.up(this.db);
          this.db.exec(`PRAGMA user_version = ${Number(migration.version)}`);
          this.db.exec('COMMIT');
        } catch (error) {
          try {
            this.db.exec('ROLLBACK');
          } catch {
            // ignore rollback failure
          }
          throw error;
        }
      }
    } catch (error) {
      // Restore the pre-migration snapshot so a failed migration never leaves a half-schema.
      try {
        this.db.close();
      } catch {
        // ignore
      }
      try {
        fs.copyFileSync(backupPath, this.dbPath);
        for (const suffix of ['-wal', '-shm']) {
          try {
            fs.unlinkSync(this.dbPath + suffix);
          } catch {
            // ignore missing sidecar
          }
        }
      } finally {
        this.db = new DatabaseSync(this.dbPath);
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec('PRAGMA foreign_keys = ON');
        this.db.exec('PRAGMA busy_timeout = 5000');
      }
      throw new AppError('migration_failed', 'The library database could not be upgraded.', {
        status: 500,
        recovery: `Galaxy restored the database from ${backupPath}. Close the app and try again.`,
      });
    }
  }

  schemaVersion() {
    return Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
  }

  /**
   * Schema v6 read for the track detail screen. Slice 1 fills nothing yet, so
   * this returns empty collections and pending states; later slices write here.
   */
  getMetadataExtra(trackId) {
    const id = Number(trackId);
    const track = this.db
      .prepare(
        `SELECT id, year, enrichment_status, enrichment_score, last_enriched_at, enrichment_error,
                recording_id, musicbrainz_recording_id, musicbrainz_release_id, isrc, acoustid, chromaprint_fingerprint,
                version_type, release_status, era, explicit, language, subgenre, mood_tags_json,
                bpm, musical_key, energy, danceability, valence, loudness_lufs,
                recorded_date, leaked_date, released_date, uploaded_date
         FROM tracks WHERE id = ?`,
      )
      .get(id);
    if (!track) return null;
    const parseJson = (value, fallback) => {
      if (!value) return fallback;
      try {
        return JSON.parse(value);
      } catch {
        return fallback;
      }
    };
    const credits = this.db
      .prepare('SELECT * FROM track_credits WHERE track_id = ? ORDER BY id')
      .all(id)
      .map((row) => ({
        id: Number(row.id),
        personName: row.person_name,
        personKey: row.person_key,
        personMbid: row.person_mbid,
        role: row.role,
        source: row.source,
        confidence: row.confidence == null ? null : Number(row.confidence),
        provenanceId: row.provenance_id == null ? null : Number(row.provenance_id),
      }));
    const samples = this.db
      .prepare('SELECT * FROM track_samples WHERE track_id = ? ORDER BY id')
      .all(id)
      .map((row) => ({
        id: Number(row.id),
        sampledTitle: row.sampled_title,
        sampledArtist: row.sampled_artist,
        sampledYear: row.sampled_year == null ? null : Number(row.sampled_year),
        source: row.source,
        confidence: row.confidence == null ? null : Number(row.confidence),
        provenanceId: row.provenance_id == null ? null : Number(row.provenance_id),
      }));
    const versions = this.db
      .prepare(
        `SELECT tv.*, t.title AS related_title, ar.name AS related_artist
         FROM track_versions tv
         JOIN tracks t ON t.id = tv.related_track_id
         JOIN artists ar ON ar.id = t.artist_id
         WHERE tv.track_id = ? ORDER BY tv.id`,
      )
      .all(id)
      .map((row) => ({
        id: Number(row.id),
        relatedTrackId: Number(row.related_track_id),
        relatedTitle: row.related_title,
        relatedArtist: row.related_artist,
        relation: row.relation,
        confidence: row.confidence == null ? null : Number(row.confidence),
        source: row.source,
      }));
    const qualityRow = this.db.prepare('SELECT * FROM track_quality WHERE track_id = ?').get(id);
    const quality = qualityRow
      ? {
          codec: qualityRow.codec,
          container: qualityRow.container,
          bitDepth: qualityRow.bit_depth == null ? null : Number(qualityRow.bit_depth),
          sampleRate: qualityRow.sample_rate == null ? null : Number(qualityRow.sample_rate),
          bitrate: qualityRow.bitrate == null ? null : Number(qualityRow.bitrate),
          encoder: qualityRow.encoder,
          sourceCeiling: qualityRow.source_ceiling,
          acquisitionSource: qualityRow.acquisition_source,
          transformations: parseJson(qualityRow.transformations_json, []),
          qualityLabel: qualityRow.quality_label,
          spectralCutoffHz: qualityRow.spectral_cutoff_hz == null ? null : Number(qualityRow.spectral_cutoff_hz),
          spectralShelfDbPerKhz: qualityRow.spectral_shelf_db_per_khz == null ? null : Number(qualityRow.spectral_shelf_db_per_khz),
          spectralConfidence: qualityRow.spectral_confidence,
          spectrogramFile: qualityRow.spectrogram_file,
          analyzedAt: qualityRow.analyzed_at,
          qualityNotes: qualityRow.quality_notes,
        }
      : null;
    const provenance = this.db
      .prepare('SELECT * FROM metadata_provenance WHERE track_id = ? ORDER BY id DESC LIMIT 100')
      .all(id)
      .map((row) => ({
        id: Number(row.id),
        field: row.field,
        valueJson: row.value_json,
        sourceType: row.source_type,
        sourceName: row.source_name,
        sourceUrl: row.source_url,
        evidenceTier: row.evidence_tier,
        confidence: row.confidence == null ? null : Number(row.confidence),
        quote: row.quote,
        retrievedAt: row.retrieved_at,
        applied: Boolean(row.applied),
        supersededBy: row.superseded_by == null ? null : Number(row.superseded_by),
        jobId: row.job_id == null ? null : Number(row.job_id),
        note: row.note,
      }));
    const jobs = this.db
      .prepare('SELECT * FROM enrichment_jobs WHERE track_id = ? ORDER BY id DESC LIMIT 20')
      .all(id)
      .map((row) => ({
        id: Number(row.id),
        kind: row.kind,
        status: row.status,
        attempts: Number(row.attempts),
        costCents: Number(row.cost_cents),
        model: row.model,
        lane: row.lane,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        error: row.error,
      }));
    return {
      trackId: id,
      identity: {
        recordingId: track.recording_id,
        musicbrainzRecordingId: track.musicbrainz_recording_id,
        musicbrainzReleaseId: track.musicbrainz_release_id,
        isrc: track.isrc,
        acoustid: track.acoustid,
        chromaprintFingerprint: track.chromaprint_fingerprint,
        versionType: track.version_type || 'unknown',
        releaseStatus: track.release_status || 'unknown',
        era: track.era,
        explicit: track.explicit == null ? null : Boolean(track.explicit),
        language: track.language,
        subgenre: track.subgenre,
        moodTags: parseJson(track.mood_tags_json, []),
      },
      enrichment: {
        status: track.enrichment_status || 'pending',
        score: Number(track.enrichment_score || 0),
        lastEnrichedAt: track.last_enriched_at,
        error: track.enrichment_error,
      },
      displayYear: track.year == null ? null : Number(track.year),
      dates: {
        recorded: track.recorded_date,
        leaked: track.leaked_date,
        released: track.released_date,
        uploaded: track.uploaded_date,
      },
      musical: {
        bpm: track.bpm == null ? null : Number(track.bpm),
        key: track.musical_key,
        energy: track.energy == null ? null : Number(track.energy),
        danceability: track.danceability == null ? null : Number(track.danceability),
        valence: track.valence == null ? null : Number(track.valence),
        loudnessLufs: track.loudness_lufs == null ? null : Number(track.loudness_lufs),
      },
      credits,
      samples,
      versions,
      quality,
      provenance,
      jobs,
    };
  }

  #initSettings() {
    const defaults = {
      libraryDir: path.join(this.dataDir, 'Library'),
      convertToMp3: '0',
      autoFixThreshold: '90',
      inboxDir: path.join(this.dataDir, 'Inbox'),
      inboxWatcher: '0',
      vaultDir: path.join(this.dataDir, 'Vault'),
      vaultWatcher: '0',
      mcpWriteEnabled: '0',
      mcpPlaybackEnabled: '0',
      mcpHttpPort: '4789',
      researchLane: 'local',
      researchEndpoint: 'http://127.0.0.1:11434',
      researchModel: '',
      researchCloudModel: 'qwen/qwen3-8b',
      researchCloudKey: '',
      researchTrackCapCents: '10',
      researchBatchCapCents: '100',
      researchCloudEndpoint: 'https://openrouter.ai/api/v1',
      storageBudgetGb: '0',
    };
    for (const [key, value] of Object.entries(defaults)) {
      this.db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, value);
    }
    this.libraryDir = path.resolve(this.getSetting('libraryDir'));
    fs.mkdirSync(this.libraryDir, { recursive: true });
  }

  get inboxDir() {
    return path.resolve(this.getSetting('inboxDir', path.join(this.dataDir, 'Inbox')));
  }

  get vaultDir() {
    return path.resolve(this.getSetting('vaultDir', path.join(this.dataDir, 'Vault')));
  }

  close() {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }

  transaction(fn) {
    // Nested calls join the outer transaction so helpers can be composed safely.
    if (this.txDepth > 0) {
      this.txDepth += 1;
      try {
        return fn();
      } finally {
        this.txDepth -= 1;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw error;
    } finally {
      this.txDepth = 0;
    }
  }

  // ---------- settings ----------

  getSetting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
    if (key === 'libraryDir') {
      this.libraryDir = path.resolve(String(value));
      fs.mkdirSync(this.libraryDir, { recursive: true });
    }
  }

  getSettings() {
    return {
      libraryDir: this.libraryDir,
      dataDir: this.dataDir,
      databasePath: this.dbPath,
      coversDir: this.coversDir,
      convertToMp3: this.getSetting('convertToMp3', '0') === '1',
      autoFixThreshold: Number(this.getSetting('autoFixThreshold', '90')),
      inboxDir: this.inboxDir,
      inboxWatcher: this.getSetting('inboxWatcher', '0') === '1',
      vaultDir: this.vaultDir,
      vaultWatcher: this.getSetting('vaultWatcher', '0') === '1',
      mcpWriteEnabled: this.getSetting('mcpWriteEnabled', '0') === '1',
      mcpPlaybackEnabled: this.getSetting('mcpPlaybackEnabled', '0') === '1',
      researchLane: this.getSetting('researchLane', 'local') || 'local',
      researchEndpoint: this.getSetting('researchEndpoint', 'http://127.0.0.1:11434') || 'http://127.0.0.1:11434',
      researchModel: this.getSetting('researchModel', '') || '',
      researchCloudModel: this.getSetting('researchCloudModel', 'qwen/qwen3-8b') || 'qwen/qwen3-8b',
      researchCloudKeySet: Boolean(String(this.getSetting('researchCloudKey', '') || '').trim()),
      researchTrackCapCents: Number(this.getSetting('researchTrackCapCents', '10')) || 0,
      researchBatchCapCents: Number(this.getSetting('researchBatchCapCents', '100')) || 0,
      storageBudgetGb: Number(this.getSetting('storageBudgetGb', '0')) || 0,
      schemaVersion: this.schemaVersion(),
    };
  }

  relocateLibrary(nextDir) {
    const target = path.resolve(nextDir);
    const current = this.libraryDir;
    if (!path.isAbsolute(nextDir)) {
      throw new AppError('invalid_folder', 'Enter a full folder path, such as C:\\Music\\Galaxy Library.', {
        recovery: 'Enter a full folder path such as C:\\Music\\Galaxy Library.',
      });
    }
    if (target.toLowerCase() === current.toLowerCase()) {
      return { libraryDir: current, moved: 0 };
    }
    if (target.startsWith(current + path.sep)) {
      throw new AppError('invalid_folder', 'Choose a folder outside the current library folder.', {
        recovery: 'Pick a folder that is not inside the current library folder.',
      });
    }
    const tracks = this.db.prepare('SELECT id, file_path, updated_at FROM tracks').all();
    const moves = [];
    for (const track of tracks) {
      const rel = path.relative(current, track.file_path);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const destination = path.join(target, rel);
      if (fs.existsSync(destination)) {
        throw new AppError('folder_in_use', 'That folder already has a file with the same name. Choose an empty folder for the new library.', {
          status: 409,
          recovery: 'Choose an empty folder, or move the existing files out first.',
        });
      }
      moves.push({ id: track.id, from: track.file_path, to: destination });
    }
    fs.mkdirSync(target, { recursive: true });
    const moved = [];
    try {
      for (const move of moves) {
        if (!fs.existsSync(move.from)) continue;
        moveFileSync(move.from, move.to);
        moved.push(move);
      }
      this.transaction(() => {
        const stmt = this.db.prepare('UPDATE tracks SET file_path = ?, updated_at = ? WHERE id = ?');
        for (const move of moved) stmt.run(move.to, nowIso(), move.id);
        this.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(target, 'libraryDir');
      });
    } catch (error) {
      for (const move of moved.reverse()) {
        try {
          if (fs.existsSync(move.to) && !fs.existsSync(move.from)) {
            moveFileSync(move.to, move.from);
          }
        } catch {
          // best-effort rollback
        }
      }
      throw error;
    }
    this.libraryDir = target;
    return { libraryDir: target, moved: moved.length };
  }

  // ---------- mapping ----------

  #coverUrl(coverFile, version = '') {
    if (!coverFile) return null;
    const base = `/media/covers/${encodeURIComponent(coverFile)}`;
    return version ? `${base}?v=${encodeURIComponent(version)}` : base;
  }

  #mapTrack(row) {
    const coverFile = row.cover_file || row.album_cover_file || null;
    return {
      id: Number(row.id),
      title: row.title,
      artistId: Number(row.artist_id),
      artist: row.artist_name,
      albumId: row.album_id == null ? null : Number(row.album_id),
      album: row.album_title || null,
      albumArtist: row.album_artist || row.album_artist_name || row.artist_name,
      liked: Boolean(row.liked),
      thumbUrl: row.thumb_file ? `/media/thumbs/${encodeURIComponent(row.thumb_file)}` : null,
      trackNumber: row.track_number == null ? null : Number(row.track_number),
      discNumber: row.disc_number == null ? null : Number(row.disc_number),
      year: row.year == null ? null : Number(row.year),
      genre: row.genre || null,
      durationMs: Number(row.duration_ms),
      format: row.format,
      bitrate: row.bitrate == null ? null : Number(row.bitrate),
      sampleRate: row.sample_rate == null ? null : Number(row.sample_rate),
      sizeBytes: Number(row.size_bytes),
      coverUrl: this.#coverUrl(coverFile, row.cover_file ? row.updated_at : row.album_cover_updated_at || ''),
      replayGainTrackDb: row.replaygain_track_gain == null ? null : Number(row.replaygain_track_gain),
      replayGainAlbumDb: row.replaygain_album_gain == null ? null : Number(row.replaygain_album_gain),
      replayGainSource: row.replaygain_source || null,
      qualityLabel: row.quality_label || 'unknown',
      metadataConfidence: Number(row.metadata_confidence),
      needsReview: Boolean(row.needs_review),
      sourceType: row.source_type,
      sourceUrl: row.source_url || null,
      originalName: row.original_name || null,
      addedAt: row.added_at,
      updatedAt: row.updated_at,
      streamUrl: `/api/tracks/${Number(row.id)}/audio?v=${encodeURIComponent(row.updated_at)}`,
    };
  }

  #trackSelect(where = '') {
    return `
      SELECT t.*, ar.name AS artist_name,
             al.title AS album_title, al.cover_file AS album_cover_file,
             al.updated_at AS album_cover_updated_at,
             (SELECT ar2.name FROM artists ar2 WHERE ar2.id = al.artist_id) AS album_artist_name,
             tq.quality_label AS quality_label
      FROM tracks t
      JOIN artists ar ON ar.id = t.artist_id
      LEFT JOIN albums al ON al.id = t.album_id
      LEFT JOIN track_quality tq ON tq.track_id = t.id
      ${where}
    `;
  }

  /** Album tracks in disc order: disc number, then track number, then title. */
  listAlbumTracks(albumId) {
    const rows = this.db
      .prepare(`${this.#trackSelect('WHERE t.album_id = ?')} ORDER BY COALESCE(t.disc_number, 1), COALESCE(t.track_number, 999), t.title COLLATE NOCASE`)
      .all(Number(albumId));
    return rows.map((row) => this.#mapTrack(row));
  }

  // ---------- full-text search (FTS5) ----------

  /** Keeps one row of tracks_fts in sync with the tracks table. */
  #syncFts(trackId) {
    const id = Number(trackId);
    this.db.prepare('DELETE FROM tracks_fts WHERE rowid = ?').run(id);
    const row = this.db
      .prepare(
        `SELECT t.id, t.title, COALESCE(ar.name, '') AS artist,
                COALESCE(t.album_artist, ar.name, '') AS album_artist,
                COALESCE(al.title, '') AS album, COALESCE(t.genre, '') AS genre,
                COALESCE(CAST(t.year AS TEXT), '') AS year, COALESCE(t.lyrics_plain, '') AS lyrics_plain
         FROM tracks t
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE t.id = ?`,
      )
      .get(id);
    if (!row) return;
    this.db
      .prepare('INSERT INTO tracks_fts(rowid, title, artist, album_artist, album, genre, year, lyrics_plain) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, row.title || '', row.artist || '', row.album_artist || '', row.album || '', row.genre || '', row.year || '', row.lyrics_plain || '');
  }

  /** Rebuilds the full-text index from the tracks table. */
  rebuildFts() {
    return this.transaction(() => {
      this.db.exec('DELETE FROM tracks_fts');
      const rows = this.db.prepare('SELECT id FROM tracks ORDER BY id').all();
      for (const row of rows) this.#syncFts(row.id);
      return rows.length;
    });
  }

  /**
   * Ranked full-text search over title, artist, album artist, album, genre,
   * year, and lyrics. Titles rank above artists, albums, and lyrics.
   */
  searchTracks(query, options = {}) {
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 200));
    const started = performance.now();
    const match = buildFtsQuery(query);
    if (!match) return { tracks: [], snippets: {}, total: 0, tookMs: 0, match: '' };
    const rows = this.db
      .prepare(
        `SELECT t.*, ar.name AS artist_name, al.title AS album_title, al.cover_file AS album_cover_file,
                al.updated_at AS album_cover_updated_at,
                (SELECT ar2.name FROM artists ar2 WHERE ar2.id = al.artist_id) AS album_artist_name,
                tq.quality_label AS quality_label,
                bm25(tracks_fts, 10.0, 6.0, 4.0, 4.0, 2.0, 1.0, 1.0) AS fts_rank,
                snippet(tracks_fts, 6, '[', ']', '…', 14) AS lyrics_snippet
         FROM tracks_fts
         JOIN tracks t ON t.id = tracks_fts.rowid
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         LEFT JOIN track_quality tq ON tq.track_id = t.id
         WHERE tracks_fts MATCH ?
         ORDER BY fts_rank, t.title COLLATE NOCASE, t.id
         LIMIT ?`,
      )
      .all(match, limit);
    const total = Number(this.db.prepare('SELECT COUNT(*) AS c FROM tracks_fts WHERE tracks_fts MATCH ?').get(match)?.c || rows.length);
    const tokens = ftsTokens(query);
    const tracks = [];
    const snippets = {};
    const hasToken = (haystack) => {
      const folded = ` ${foldSearchText(haystack)} `;
      return tokens.some((token) => folded.includes(token));
    };
    for (const row of rows) {
      const track = this.#mapTrack(row);
      tracks.push(track);
      const fields = [];
      if (hasToken(track.title)) fields.push('title');
      if (hasToken(track.artist)) fields.push('artist');
      if (track.album && hasToken(track.album)) fields.push('album');
      if (track.albumArtist && hasToken(track.albumArtist)) fields.push('album_artist');
      if (track.genre && hasToken(track.genre)) fields.push('genre');
      if (track.year && tokens.some((token) => String(track.year).includes(token))) fields.push('year');
      const lyricsMatched = Boolean(row.lyrics_plain) && hasToken(row.lyrics_plain);
      if (lyricsMatched) fields.push('lyrics');
      snippets[track.id] = {
        fields,
        lyricsSnippet: lyricsMatched && row.lyrics_snippet ? String(row.lyrics_snippet) : null,
      };
    }
    return { tracks, snippets, total, tookMs: Math.round((performance.now() - started) * 100) / 100, match };
  }

  // ---------- lyrics ----------

  getTrackLyrics(trackId) {
    const row = this.db.prepare('SELECT id, lyrics_plain, lyrics_synced, lyrics_source, lyrics_offset_ms FROM tracks WHERE id = ?').get(Number(trackId));
    if (!row) return null;
    let synced = [];
    if (row.lyrics_synced) {
      try {
        const parsed = JSON.parse(row.lyrics_synced);
        if (Array.isArray(parsed)) synced = parsed.filter((line) => line && Number.isFinite(Number(line.timeMs))).map((line) => ({ timeMs: Number(line.timeMs), text: String(line.text ?? '') }));
      } catch {
        synced = [];
      }
    }
    return {
      trackId: Number(row.id),
      plain: row.lyrics_plain || null,
      synced,
      source: row.lyrics_source || null,
      offsetMs: Number(row.lyrics_offset_ms || 0),
      hasLyrics: Boolean(row.lyrics_plain) || synced.length > 0,
    };
  }

  setTrackLyrics(trackId, { plain = null, syncedJson = null, source = null } = {}) {
    const id = Number(trackId);
    return this.transaction(() => {
      const info = this.db
        .prepare('UPDATE tracks SET lyrics_plain = ?, lyrics_synced = ?, lyrics_source = ?, updated_at = ? WHERE id = ?')
        .run(plain || null, syncedJson || null, source || null, nowIso(), id);
      if (!info.changes) {
        throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
      }
      this.#syncFts(id);
      return this.getTrackLyrics(id);
    });
  }

  setLyricsOffset(trackId, offsetMs) {
    const clamped = Math.max(-60000, Math.min(60000, Math.round(Number(offsetMs) || 0)));
    const info = this.db.prepare('UPDATE tracks SET lyrics_offset_ms = ? WHERE id = ?').run(clamped, Number(trackId));
    if (!info.changes) {
      throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
    }
    return clamped;
  }

  getLyricsCache(cacheKey) {
    const row = this.db.prepare('SELECT payload_json FROM lyrics_cache WHERE cache_key = ?').get(String(cacheKey));
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json);
    } catch {
      return null;
    }
  }

  setLyricsCache(cacheKey, payload) {
    this.db
      .prepare('INSERT INTO lyrics_cache (cache_key, payload_json, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at')
      .run(String(cacheKey), JSON.stringify(payload), nowIso());
  }

  listTracks() {
    const rows = this.db.prepare(`${this.#trackSelect()} ORDER BY t.added_at DESC, t.id DESC`).all();
    return rows.map((row) => this.#mapTrack(row));
  }

  getTrack(id) {
    const row = this.db.prepare(`${this.#trackSelect('WHERE t.id = ?')}`).get(Number(id));
    return row ? this.#mapTrack(row) : null;
  }

  getTrackFile(id) {
    const row = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(id));
    if (!row) return null;
    return { ...row, id: Number(row.id), file_path: row.file_path };
  }

  listArtists() {
    const rows = this.db
      .prepare(
        `SELECT ar.id, ar.name, COUNT(t.id) AS track_count
         FROM artists ar LEFT JOIN tracks t ON t.artist_id = ar.id
         GROUP BY ar.id HAVING track_count > 0 ORDER BY ar.name COLLATE NOCASE`,
      )
      .all();
    return rows.map((r) => ({ id: Number(r.id), name: r.name, trackCount: Number(r.track_count) }));
  }

  listAlbums() {
    const rows = this.db
      .prepare(
        `SELECT al.id, al.title, al.artist_id, al.year, al.created_at,
                ar.name AS artist_name,
                COALESCE(al.cover_file,
                  (SELECT t.cover_file FROM tracks t WHERE t.album_id = al.id AND t.cover_file IS NOT NULL
                   ORDER BY COALESCE(t.disc_number, 1), COALESCE(t.track_number, 999), t.id LIMIT 1)
                ) AS cover_file,
                (SELECT t.updated_at FROM tracks t WHERE t.album_id = al.id AND t.cover_file IS NOT NULL
                  ORDER BY t.updated_at DESC LIMIT 1) AS cover_updated_at,
                COUNT(t.id) AS track_count,
                COALESCE(SUM(t.duration_ms), 0) AS total_duration_ms
         FROM albums al
         JOIN artists ar ON ar.id = al.artist_id
         JOIN tracks t ON t.album_id = al.id
         GROUP BY al.id
         ORDER BY al.title COLLATE NOCASE`,
      )
      .all();
    return rows.map((row) => ({
      id: Number(row.id),
      title: row.title,
      artistId: Number(row.artist_id),
      artist: row.artist_name,
      year: row.year == null ? null : Number(row.year),
      coverUrl: this.#coverUrl(row.cover_file, row.cover_updated_at || row.created_at),
      trackCount: Number(row.track_count),
      totalDurationMs: Number(row.total_duration_ms),
      addedAt: row.created_at,
    }));
  }

  listPlaylists() {
    const playlists = this.db.prepare('SELECT * FROM playlists ORDER BY updated_at DESC, id DESC').all();
    const stmt = this.db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position, added_at');
    return playlists.map((p) => ({
      id: Number(p.id),
      name: p.name,
      description: p.description || '',
      trackIds: stmt.all(p.id).map((r) => Number(r.track_id)),
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    }));
  }

  listLibrary() {
    return {
      tracks: this.listTracks(),
      albums: this.listAlbums(),
      artists: this.listArtists(),
      playlists: this.listPlaylists(),
    };
  }

  // ---------- library mutation helpers ----------

  getOrCreateArtist(name) {
    const clean = (name || '').trim() || 'Unknown artist';
    const key = clean.toLocaleLowerCase();
    const existing = this.db.prepare('SELECT id FROM artists WHERE name_key = ?').get(key);
    if (existing) return Number(existing.id);
    const info = this.db.prepare('INSERT INTO artists (name, name_key, created_at) VALUES (?, ?, ?)').run(clean, key, nowIso());
    return Number(info.lastInsertRowid);
  }

  getOrCreateAlbum(title, artistId, year = null, discTotal = null) {
    const clean = (title || '').trim();
    if (!clean) return null;
    const key = clean.toLocaleLowerCase();
    const artist = this.db.prepare('SELECT name FROM artists WHERE id = ?').get(Number(artistId));
    const artistKey = artist ? artist.name.trim().toLocaleLowerCase() : '';
    const existing = this.db.prepare('SELECT id FROM albums WHERE title_key = ? AND artist_id = ?').get(key, artistId);
    if (existing) {
      if (year) {
        this.db.prepare('UPDATE albums SET year = COALESCE(year, ?) WHERE id = ?').run(year, existing.id);
      }
      if (discTotal) {
        this.db.prepare('UPDATE albums SET disc_total = COALESCE(disc_total, ?) WHERE id = ?').run(discTotal, existing.id);
      }
      this.db.prepare('UPDATE albums SET album_artist_key = COALESCE(album_artist_key, ?) WHERE id = ?').run(artistKey || null, existing.id);
      return Number(existing.id);
    }
    const ts = nowIso();
    const info = this.db
      .prepare('INSERT INTO albums (title, title_key, artist_id, year, cover_file, created_at, updated_at, album_artist_key, disc_total) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)')
      .run(clean, key, artistId, year || null, ts, ts, artistKey || null, discTotal || null);
    return Number(info.lastInsertRowid);
  }

  findTrackByHash(hash) {
    const row = this.db
      .prepare(`${this.#trackSelect('WHERE t.file_hash = ? OR t.source_hash = ? LIMIT 1')}`)
      .get(hash, hash);
    return row ? this.#mapTrack(row) : null;
  }

  /** Same title and artist with a similar duration but a different file hash. */
  findPossibleDuplicate({ title, artist, durationMs, excludeFileHash = null }) {
    if (!title || !artist) return null;
    const rows = this.db
      .prepare(`${this.#trackSelect('WHERE lower(t.title) = lower(?) AND lower(ar.name) = lower(?)')}`)
      .all(String(title), String(artist));
    for (const row of rows) {
      if (excludeFileHash && row.file_hash === excludeFileHash) continue;
      const diff = Math.abs(Number(row.duration_ms) - Number(durationMs || 0));
      if (diff <= 2000) return this.#mapTrack(row);
    }
    return null;
  }

  insertTrack(record) {
    const info = this.db
      .prepare(
        `INSERT INTO tracks (
          title, artist_id, album_id, track_number, disc_number, year, genre,
          duration_ms, file_path, file_hash, source_hash, format, bitrate, sample_rate,
          size_bytes, cover_file, metadata_confidence, needs_review, source_type,
          source_url, original_name, added_at, updated_at,
          album_artist, original_path, inbox_source, thumb_file
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.title,
        record.artistId,
        record.albumId,
        record.trackNumber ?? null,
        record.discNumber ?? null,
        record.year ?? null,
        record.genre ?? null,
        record.durationMs ?? 0,
        record.filePath,
        record.fileHash,
        record.sourceHash,
        record.format || 'mp3',
        record.bitrate ?? null,
        record.sampleRate ?? null,
        record.sizeBytes ?? 0,
        record.coverFile ?? null,
        record.metadataConfidence ?? 0,
        record.needsReview ? 1 : 0,
        record.sourceType || 'local',
        record.sourceUrl ?? null,
        record.originalName ?? null,
        record.addedAt || nowIso(),
        record.updatedAt || nowIso(),
        record.albumArtist ?? null,
        record.originalPath ?? null,
        record.inboxSource ?? null,
        record.thumbFile ?? null,
      );
    const id = Number(info.lastInsertRowid);
    if (record.coverFile && record.albumId) {
      this.db.prepare('UPDATE albums SET cover_file = COALESCE(cover_file, ?) WHERE id = ?').run(record.coverFile, record.albumId);
    }
    this.#syncFts(id);
    return id;
  }

  cleanupOrphans() {
    this.db.exec('DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)');
    this.db.exec(
      'DELETE FROM artists WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks) AND id NOT IN (SELECT DISTINCT artist_id FROM albums)',
    );
  }

  updateTrackMetadata(trackId, fields) {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
      if (!existing) {
        const err = new Error('That track is no longer in your library.');
        err.code = 'track_not_found';
        throw err;
      }
      const artistId = fields.artist !== undefined ? this.getOrCreateArtist(fields.artist) : existing.artist_id;
      const artistName = this.db.prepare('SELECT name FROM artists WHERE id = ?').get(Number(artistId))?.name || existing.album_artist || 'Unknown artist';
      // Album artist defaults to the track artist, but stays independent so compilations
      // and featured artists do not split an album.
      const albumArtistName = fields.albumArtist !== undefined ? String(fields.albumArtist || '').trim() || artistName : existing.album_artist || artistName;
      const albumArtistId = this.getOrCreateArtist(albumArtistName);
      let albumId = existing.album_id;
      if (fields.album !== undefined || fields.albumArtist !== undefined) {
        let albumTitle = '';
        if (fields.album !== undefined) albumTitle = (fields.album || '').trim();
        else if (existing.album_id) {
          albumTitle = this.db.prepare('SELECT title FROM albums WHERE id = ?').get(existing.album_id)?.title || '';
        }
        albumId = albumTitle ? this.getOrCreateAlbum(albumTitle, albumArtistId, fields.year ?? existing.year ?? null) : null;
      } else if (fields.albumId !== undefined) {
        albumId = fields.albumId;
      }
      const coverFile = fields.coverFile === undefined ? existing.cover_file : fields.coverFile;
      const thumbFile = fields.thumbFile === undefined ? existing.thumb_file : fields.thumbFile;
      const title = fields.title !== undefined ? String(fields.title).trim() || existing.title : existing.title;
      const year = fields.year === undefined ? existing.year : fields.year;
      const genre = fields.genre === undefined ? existing.genre : fields.genre;
      const trackNumber = fields.trackNumber === undefined ? existing.track_number : fields.trackNumber;
      const discNumber = fields.discNumber === undefined ? existing.disc_number : fields.discNumber;
      const confidence = fields.confidence === undefined ? 100 : fields.confidence;
      const needsReview = fields.needsReview === undefined ? confidence < 90 : fields.needsReview;
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE tracks SET title = ?, artist_id = ?, album_id = ?, track_number = ?, disc_number = ?, year = ?, genre = ?,
             cover_file = ?, thumb_file = ?, metadata_confidence = ?, needs_review = ?, updated_at = ?,
             album_artist = ? WHERE id = ?`,
        )
        .run(
          title,
          artistId,
          albumId,
          trackNumber ?? null,
          discNumber ?? null,
          year ?? null,
          genre ?? null,
          coverFile ?? null,
          thumbFile ?? null,
          confidence,
          needsReview ? 1 : 0,
          ts,
          albumArtistName,
          Number(trackId),
        );
      if (albumId) {
        if (fields.coverFile) {
          this.db.prepare('UPDATE albums SET cover_file = ?, updated_at = ? WHERE id = ?').run(fields.coverFile, ts, albumId);
        } else if (fields.coverFile === null && existing.cover_file) {
          this.db.prepare('UPDATE albums SET cover_file = NULL WHERE id = ? AND cover_file = ?').run(albumId, existing.cover_file);
        }
        if (year) this.db.prepare('UPDATE albums SET year = COALESCE(year, ?) WHERE id = ?').run(year, albumId);
      }
      this.cleanupOrphans();
      this.#syncFts(trackId);
      return Number(trackId);
    });
  }

  updateTrackAfterRetag(trackId, { fileHash, sizeBytes, bitrate }) {
    this.db
      .prepare('UPDATE tracks SET file_hash = ?, size_bytes = ?, bitrate = COALESCE(?, bitrate), updated_at = ? WHERE id = ?')
      .run(fileHash, sizeBytes, bitrate ?? null, nowIso(), Number(trackId));
  }

  isCoverReferenced(coverFile) {
    if (!coverFile) return false;
    const track = this.db.prepare('SELECT 1 AS found FROM tracks WHERE cover_file = ? LIMIT 1').get(coverFile);
    const album = this.db.prepare('SELECT 1 AS found FROM albums WHERE cover_file = ? LIMIT 1').get(coverFile);
    return Boolean(track || album);
  }

  /** Idempotently link a related version track for a blocked upgrade. */
  linkTrackVersion(trackId, relatedTrackId, relation, source = 'quality_upgrade_blocked', confidence = 1) {
    const a = Number(trackId);
    const b = Number(relatedTrackId);
    if (!a || !b || a === b) return null;
    const existing = this.db
      .prepare('SELECT id FROM track_versions WHERE track_id = ? AND related_track_id = ? AND relation = ?')
      .get(a, b, relation);
    if (existing) return Number(existing.id);
    const info = this.db
      .prepare('INSERT INTO track_versions (track_id, related_track_id, relation, confidence, source) VALUES (?, ?, ?, ?, ?)')
      .run(a, b, relation, confidence, source);
    return Number(info.lastInsertRowid);
  }

  /** Counts used to keep a replacement source safe from accidental removal. */
  getTrackUsage(trackId) {
    const id = Number(trackId);
    const plays = Number(this.db.prepare('SELECT COUNT(*) AS n FROM plays WHERE track_id = ? AND counted = 1').get(id)?.n || 0);
    const playlists = Number(this.db.prepare('SELECT COUNT(*) AS n FROM playlist_tracks WHERE track_id = ?').get(id)?.n || 0);
    const track = this.db.prepare('SELECT liked, ai_notes, lyrics_plain FROM tracks WHERE id = ?').get(id);
    return { plays, playlists, liked: Boolean(track?.liked), hasNotes: Boolean(track?.ai_notes || track?.lyrics_plain) };
  }

  deleteTrack(trackId) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
      if (!row) return null;
      this.db.prepare('DELETE FROM tracks WHERE id = ?').run(Number(trackId));
      this.db.prepare('DELETE FROM tracks_fts WHERE rowid = ?').run(Number(trackId));
      this.cleanupOrphans();
      return { ...row, id: Number(row.id) };
    });
  }

  // ---------- playlists ----------

  getPlaylist(id) {
    const p = this.db.prepare('SELECT * FROM playlists WHERE id = ?').get(Number(id));
    if (!p) return null;
    const trackIds = this.db
      .prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position, added_at')
      .all(p.id)
      .map((r) => Number(r.track_id));
    return { id: Number(p.id), name: p.name, description: p.description || '', trackIds, createdAt: p.created_at, updatedAt: p.updated_at };
  }

  createPlaylist(name, description = '') {
    const clean = String(name || '').trim();
    if (!clean) {
      throw new AppError('invalid_name', 'Give the playlist a name.', { recovery: 'Type a name for the playlist, then save again.' });
    }
    if (clean.length > 80) {
      throw new AppError('invalid_name', 'Keep the playlist name under 80 characters.', { recovery: 'Shorten the playlist name, then save again.' });
    }
    const ts = nowIso();
    const info = this.db
      .prepare('INSERT INTO playlists (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(clean, String(description || '').trim().slice(0, 300), ts, ts);
    return this.getPlaylist(Number(info.lastInsertRowid));
  }

  updatePlaylist(id, { name, description }) {
    const existing = this.db.prepare('SELECT * FROM playlists WHERE id = ?').get(Number(id));
    if (!existing) return null;
    let cleanName = existing.name;
    if (name !== undefined) {
      cleanName = String(name).trim();
      if (!cleanName) {
        throw new AppError('invalid_name', 'Give the playlist a name.', { recovery: 'Type a name for the playlist, then save again.' });
      }
      if (cleanName.length > 80) {
        throw new AppError('invalid_name', 'Keep the playlist name under 80 characters.', { recovery: 'Shorten the playlist name, then save again.' });
      }
    }
    const cleanDescription = description === undefined ? existing.description : String(description).trim().slice(0, 300);
    this.db.prepare('UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(cleanName, cleanDescription, nowIso(), Number(id));
    return this.getPlaylist(id);
  }

  deletePlaylist(id) {
    const info = this.db.prepare('DELETE FROM playlists WHERE id = ?').run(Number(id));
    return info.changes > 0;
  }

  addTrackToPlaylist(playlistId, trackId) {
    return this.transaction(() => {
      const playlist = this.db.prepare('SELECT id FROM playlists WHERE id = ?').get(Number(playlistId));
      if (!playlist) {
        throw new AppError('playlist_not_found', 'That playlist no longer exists.', { status: 404, recovery: 'Go back to your playlists and try again.' });
      }
      const track = this.db.prepare('SELECT id FROM tracks WHERE id = ?').get(Number(trackId));
      if (!track) {
        throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
      }
      const existing = this.db.prepare('SELECT 1 AS found FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').get(Number(playlistId), Number(trackId));
      if (existing) return { added: false, playlist: this.getPlaylist(playlistId) };
      const next = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM playlist_tracks WHERE playlist_id = ?').get(Number(playlistId));
      this.db
        .prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)')
        .run(Number(playlistId), Number(trackId), Number(next.pos), nowIso());
      this.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(nowIso(), Number(playlistId));
      return { added: true, playlist: this.getPlaylist(playlistId) };
    });
  }

  removeTrackFromPlaylist(playlistId, trackId) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT position FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').get(Number(playlistId), Number(trackId));
      if (!row) return { removed: false, playlist: this.getPlaylist(playlistId) };
      this.db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(Number(playlistId), Number(trackId));
      this.db.prepare('UPDATE playlist_tracks SET position = position - 1 WHERE playlist_id = ? AND position > ?').run(Number(playlistId), Number(row.position));
      this.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(nowIso(), Number(playlistId));
      return { removed: true, playlist: this.getPlaylist(playlistId) };
    });
  }

  moveTrackInPlaylist(playlistId, trackId, direction) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT position FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').get(Number(playlistId), Number(trackId));
      if (!row) return { moved: false, playlist: this.getPlaylist(playlistId) };
      const pos = Number(row.position);
      const target = direction === 'up' ? pos - 1 : pos + 1;
      const other = this.db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ? AND position = ?').get(Number(playlistId), target);
      if (!other) return { moved: false, playlist: this.getPlaylist(playlistId) };
      this.db.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?').run(target, Number(playlistId), Number(trackId));
      this.db.prepare('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?').run(pos, Number(playlistId), Number(other.track_id));
      this.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(nowIso(), Number(playlistId));
      return { moved: true, playlist: this.getPlaylist(playlistId) };
    });
  }

  // ---------- plays & stats ----------

  recordPlay({ sessionId, trackId, msPlayedDelta = 0, completed = false }) {
    const sid = String(sessionId || '').trim();
    if (sid.length < 8 || sid.length > 80) {
      throw new AppError('invalid_play', 'That listening update could not be read.', { recovery: 'Playback will try again on the next update.' });
    }
    const delta = Math.max(0, Math.min(600000, Math.round(Number(msPlayedDelta) || 0)));
    const track = this.db.prepare('SELECT id, duration_ms FROM tracks WHERE id = ?').get(Number(trackId));
    if (!track) {
      throw new AppError('track_not_found', 'That track is no longer in your library.', { recovery: 'Pick another track from the library.' });
    }
    const existing = this.db.prepare('SELECT * FROM plays WHERE session_id = ?').get(sid);
    const ts = nowIso();
    const previousMs = existing ? Number(existing.ms_played) : 0;
    const totalMs = previousMs + delta;
    const wasCompleted = existing ? Boolean(existing.completed) : false;
    const isCompleted = wasCompleted || Boolean(completed);
    const duration = Number(track.duration_ms) || 0;
    const threshold = duration > 0 ? Math.min(30000, Math.max(1000, Math.floor(duration * 0.5))) : 30000;
    const counted = isCompleted || totalMs >= threshold ? 1 : 0;
    if (existing) {
      this.db
        .prepare('UPDATE plays SET ms_played = ?, completed = ?, counted = ?, updated_at = ? WHERE session_id = ?')
        .run(totalMs, isCompleted ? 1 : 0, counted, ts, sid);
    } else {
      this.db
        .prepare(
          'INSERT INTO plays (session_id, track_id, started_at, updated_at, ms_played, completed, counted) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(sid, Number(trackId), ts, ts, totalMs, isCompleted ? 1 : 0, counted);
    }
    return { sessionId: sid, counted: Boolean(counted), msPlayed: totalMs, completed: isCompleted, thresholdMs: threshold };
  }

  getStats(now = new Date()) {
    const allCounted = this.db
      .prepare(
        `SELECT p.session_id, p.track_id, p.started_at, p.ms_played, p.completed,
                t.title, t.duration_ms, ar.name AS artist_name, t.cover_file, al.title AS album_title,
                al.cover_file AS album_cover_file, t.updated_at
         FROM plays p
         JOIN tracks t ON t.id = p.track_id
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE p.counted = 1
         ORDER BY p.started_at DESC`,
      )
      .all();
    const totalPlays = allCounted.length;
    const totalMs = allCounted.reduce((sum, row) => sum + Number(row.ms_played), 0);
    const uniqueTracks = new Set(allCounted.map((row) => Number(row.track_id))).size;

    const topTracksMap = new Map();
    const topArtistsMap = new Map();
    const topAlbumsMap = new Map();
    for (const row of allCounted) {
      const tid = Number(row.track_id);
      const trackEntry = topTracksMap.get(tid) || {
        trackId: tid,
        title: row.title,
        artist: row.artist_name,
        album: row.album_title || null,
        coverUrl: this.#coverUrl(row.cover_file || row.album_cover_file, row.updated_at),
        plays: 0,
        msPlayed: 0,
      };
      trackEntry.plays += 1;
      trackEntry.msPlayed += Number(row.ms_played);
      topTracksMap.set(tid, trackEntry);

      const artistEntry = topArtistsMap.get(row.artist_name) || { artist: row.artist_name, plays: 0, msPlayed: 0 };
      artistEntry.plays += 1;
      artistEntry.msPlayed += Number(row.ms_played);
      topArtistsMap.set(row.artist_name, artistEntry);

      if (row.album_title) {
        const key = `${row.artist_name}\u0000${row.album_title}`;
        const albumEntry = topAlbumsMap.get(key) || { album: row.album_title, artist: row.artist_name, plays: 0, msPlayed: 0 };
        albumEntry.plays += 1;
        albumEntry.msPlayed += Number(row.ms_played);
        topAlbumsMap.set(key, albumEntry);
      }
    }
    const byPlays = (a, b) => b.plays - a.plays || b.msPlayed - a.msPlayed;
    const topTracks = [...topTracksMap.values()].sort(byPlays).slice(0, 5);
    const topArtists = [...topArtistsMap.values()].sort(byPlays).slice(0, 5);
    const topAlbums = [...topAlbumsMap.values()].sort(byPlays).slice(0, 5);

    const dayKey = (date) => {
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const d = String(date.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    };
    const dailyMap = new Map();
    for (let i = 13; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      dailyMap.set(dayKey(d), 0);
    }
    for (const row of allCounted) {
      const started = new Date(row.started_at);
      const key = dayKey(started);
      if (dailyMap.has(key)) dailyMap.set(key, dailyMap.get(key) + 1);
    }
    const daily30Map = new Map();
    for (let i = 29; i >= 0; i -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      daily30Map.set(dayKey(d), 0);
    }
    for (const row of allCounted) {
      const key = dayKey(new Date(row.started_at));
      if (daily30Map.has(key)) daily30Map.set(key, daily30Map.get(key) + 1);
    }

    const libraryCounts = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(duration_ms), 0) AS total_ms,
                COALESCE(SUM(CASE WHEN liked = 1 THEN 1 ELSE 0 END), 0) AS liked,
                COALESCE(SUM(CASE WHEN lower(format) IN ('flac','wav','aiff','aif','ape','wv','dsf','dff','alac') THEN 1 ELSE 0 END), 0) AS lossless,
                COALESCE(SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM plays p WHERE p.track_id = tracks.id AND p.counted = 1) THEN 1 ELSE 0 END), 0) AS unplayed,
                COALESCE(SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END), 0) AS needs_review
         FROM tracks`,
      )
      .get();

    const recent = allCounted.slice(0, 8).map((row) => ({
      trackId: Number(row.track_id),
      title: row.title,
      artist: row.artist_name,
      playedAt: row.started_at,
      msPlayed: Number(row.ms_played),
    }));

    return {
      summary: {
        totalPlays,
        listeningMs: totalMs,
        uniqueTracks,
        topArtist: topArtists[0]?.artist || null,
        libraryTracks: Number(libraryCounts.total || 0),
        libraryMs: Number(libraryCounts.total_ms || 0),
        likedTracks: Number(libraryCounts.liked || 0),
        losslessTracks: Number(libraryCounts.lossless || 0),
        unplayedTracks: Number(libraryCounts.unplayed || 0),
        needsReviewTracks: Number(libraryCounts.needs_review || 0),
      },
      topTracks,
      topArtists,
      topAlbums,
      daily: [...dailyMap.entries()].map(([date, plays]) => ({ date, plays })),
      daily30: [...daily30Map.entries()].map(([date, plays]) => ({ date, plays })),
      recent,
    };
  }

  clearPlays() {
    const info = this.db.prepare('DELETE FROM plays').run();
    return Number(info.changes);
  }

  /** Listening history for the history API and MCP. */
  getHistory(options = {}) {
    const days = Math.max(1, Math.min(3650, Number(options.days) || 30));
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 100));
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT p.session_id, p.track_id, p.started_at, p.ms_played, p.completed, p.counted,
                t.title, ar.name AS artist, al.title AS album
         FROM plays p
         JOIN tracks t ON t.id = p.track_id
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE p.started_at >= ?
         ORDER BY p.started_at DESC
         LIMIT ?`,
      )
      .all(since, limit);
    return {
      days,
      limit,
      plays: rows.map((row) => ({
        sessionId: row.session_id,
        trackId: Number(row.track_id),
        title: row.title,
        artist: row.artist,
        album: row.album || null,
        startedAt: row.started_at,
        msPlayed: Number(row.ms_played),
        completed: Boolean(row.completed),
        counted: Boolean(row.counted),
      })),
    };
  }

  /** Built-in smart views. Read-only lists; only the liked heart changes them. */
  getSmartViews() {
    const tracks = this.listTracks();
    const playRows = this.db
      .prepare('SELECT track_id, COUNT(*) AS plays, MAX(started_at) AS last_played FROM plays WHERE counted = 1 GROUP BY track_id')
      .all();
    const playMap = new Map(playRows.map((row) => [Number(row.track_id), { plays: Number(row.plays), lastPlayedAt: row.last_played || '' }]));
    const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) || a.id - b.id;
    const byRecent = (a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')) || b.id - a.id;
    const views = [
      {
        key: 'liked',
        label: 'Liked Songs',
        description: 'Tracks you marked with the heart button.',
        list: tracks.filter((track) => track.liked).sort(byRecent),
      },
      {
        key: 'most-played',
        label: 'Most Played',
        description: 'Ranked by counted plays from your listening history.',
        list: tracks
          .map((track) => ({ track, plays: playMap.get(track.id) || { plays: 0, lastPlayedAt: '' } }))
          .filter((entry) => entry.plays.plays > 0)
          .sort((a, b) => b.plays.plays - a.plays.plays || String(b.plays.lastPlayedAt).localeCompare(String(a.plays.lastPlayedAt)) || byTitle(a.track, b.track))
          .map((entry) => entry.track),
      },
      {
        key: 'recently-added',
        label: 'Recently Added',
        description: 'Newest imports first.',
        list: [...tracks].sort(byRecent),
      },
      {
        key: 'lossless',
        label: 'Lossless Only',
        description: 'FLAC, WAV, AIFF, APE, WV, and DSD files. Lossy MP3 and AAC tracks are left out.',
        list: tracks.filter((track) => isLosslessFormat(track.format)).sort(byTitle),
      },
      {
        key: 'unplayed',
        label: 'Unplayed',
        description: 'Tracks with no counted play yet.',
        list: tracks.filter((track) => !((playMap.get(track.id)?.plays || 0) > 0)).sort(byRecent),
      },
      {
        key: 'needs-review',
        label: 'Needs Review',
        description: 'Tracks with missing or uncertain tags.',
        list: tracks.filter((track) => track.needsReview).sort((a, b) => a.metadataConfidence - b.metadataConfidence || byTitle(a, b)),
      },
    ];
    return {
      views: views.map((view) => ({
        key: view.key,
        label: view.label,
        description: view.description,
        count: view.list.length,
        trackIds: view.list.map((track) => track.id),
      })),
    };
  }

  /** Playlist tracks in order, with managed file paths, for M3U8 export. */
  getPlaylistEntries(playlistId) {
    const playlist = this.getPlaylist(playlistId);
    if (!playlist) return null;
    const entries = [];
    for (const trackId of playlist.trackIds) {
      const track = this.getTrack(trackId);
      const file = this.getTrackFile(trackId);
      if (track && file) entries.push({ track, filePath: file.file_path });
    }
    return { playlist, entries };
  }

  // ---------- imports ----------

  createImport(sourceType, total = 0) {
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO imports (id, source_type, status, total, started_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, sourceType, 'running', total, nowIso());
    return this.getImport(id);
  }

  getImport(id) {
    const row = this.db.prepare('SELECT * FROM imports WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      sourceType: row.source_type,
      status: row.status,
      total: Number(row.total),
      processed: Number(row.processed),
      imported: Number(row.imported),
      duplicates: Number(row.duplicates),
      failed: Number(row.failed),
      needsReview: Number(row.needs_review),
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      error: row.error || null,
    };
  }

  recordImportOutcome(importId, outcome) {
    this.db
      .prepare(
        `UPDATE imports SET
           processed = processed + 1,
           imported = imported + ?,
           duplicates = duplicates + ?,
           failed = failed + ?,
           needs_review = needs_review + ?
         WHERE id = ?`,
      )
      .run(
        outcome.status === 'imported' ? 1 : 0,
        outcome.status === 'duplicate' ? 1 : 0,
        outcome.status === 'failed' ? 1 : 0,
        outcome.status === 'imported' && outcome.needsReview ? 1 : 0,
        importId,
      );
    return this.getImport(importId);
  }

  finishImport(importId, status, error = null) {
    this.db.prepare('UPDATE imports SET status = ?, finished_at = ?, error = ? WHERE id = ?').run(status, nowIso(), error, importId);
    return this.getImport(importId);
  }

  markStaleImports() {
    this.db.prepare("UPDATE imports SET status = 'interrupted', finished_at = ?, error = 'The app closed before this import finished.' WHERE status = 'running'").run(nowIso());
  }

  // ---------- likes, metadata reviews, undo journal, inbox folders ----------

  setLiked(trackId, liked) {
    const ts = nowIso();
    const info = this.db.prepare('UPDATE tracks SET liked = ?, updated_at = ? WHERE id = ?').run(liked ? 1 : 0, ts, Number(trackId));
    if (!info.changes) {
      throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Go back to the library and choose another track.' });
    }
    return this.getTrack(trackId);
  }

  #mapReview(row) {
    return {
      id: Number(row.id),
      trackId: Number(row.track_id),
      importId: row.import_id || null,
      kind: row.kind,
      confidence: Number(row.confidence),
      current: JSON.parse(row.current_json || '{}'),
      candidate: JSON.parse(row.candidate_json || '{}'),
      candidates: JSON.parse(row.candidates_json || '[]'),
      status: row.status,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at || null,
      applied: row.applied_json ? JSON.parse(row.applied_json) : null,
    };
  }

  createReview(entry) {
    const ts = nowIso();
    const info = this.db
      .prepare(
        `INSERT INTO metadata_reviews (track_id, import_id, kind, confidence, current_json, candidate_json, candidates_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        Number(entry.trackId),
        entry.importId ?? null,
        entry.kind || 'import',
        Number(entry.confidence ?? 0),
        JSON.stringify(entry.current || {}),
        JSON.stringify(entry.candidate || {}),
        JSON.stringify(entry.candidates || []),
        ts,
      );
    return this.getReview(Number(info.lastInsertRowid));
  }

  getReview(id) {
    const row = this.db.prepare('SELECT * FROM metadata_reviews WHERE id = ?').get(Number(id));
    return row ? this.#mapReview(row) : null;
  }

  listReviews(status = 'pending') {
    const rows =
      status === 'all'
        ? this.db.prepare('SELECT * FROM metadata_reviews ORDER BY id DESC').all()
        : this.db.prepare('SELECT * FROM metadata_reviews WHERE status = ? ORDER BY confidence DESC, id DESC').all(status);
    return rows.map((row) => this.#mapReview(row));
  }

  resolveReview(id, status, applied = null) {
    this.db
      .prepare('UPDATE metadata_reviews SET status = ?, resolved_at = ?, applied_json = ? WHERE id = ?')
      .run(status, nowIso(), applied ? JSON.stringify(applied) : null, Number(id));
    return this.getReview(id);
  }

  resolvePendingReviewsForTrack(trackId, status = 'accepted', applied = null) {
    this.db
      .prepare("UPDATE metadata_reviews SET status = ?, resolved_at = ?, applied_json = ? WHERE track_id = ? AND status = 'pending'")
      .run(status, nowIso(), applied ? JSON.stringify(applied) : null, Number(trackId));
  }

  addUndoEntry(entry) {
    const info = this.db
      .prepare(
        `INSERT INTO metadata_undo (batch_id, track_id, created_at, backup_path, prior_json, after_json, source, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'applied')`,
      )
      .run(entry.batchId, Number(entry.trackId), nowIso(), entry.backupPath || null, JSON.stringify(entry.prior), JSON.stringify(entry.after), entry.source || 'edit');
    return Number(info.lastInsertRowid);
  }

  listUndoBatch(batchId) {
    return this.db
      .prepare('SELECT * FROM metadata_undo WHERE batch_id = ? ORDER BY id')
      .all(batchId)
      .map((row) => ({
        id: Number(row.id),
        batchId: row.batch_id,
        trackId: Number(row.track_id),
        createdAt: row.created_at,
        backupPath: row.backup_path || null,
        prior: JSON.parse(row.prior_json || '{}'),
        after: JSON.parse(row.after_json || '{}'),
        source: row.source,
        status: row.status,
        revertedAt: row.reverted_at || null,
      }));
  }

  markUndoReverted(entryId) {
    this.db.prepare("UPDATE metadata_undo SET status = 'reverted', reverted_at = ? WHERE id = ?").run(nowIso(), Number(entryId));
  }

  listUndoBatches(limit = 10, batchId = null) {
    const rows = batchId
      ? this.db.prepare('SELECT * FROM metadata_undo WHERE batch_id = ? ORDER BY id DESC').all(batchId)
      : this.db.prepare('SELECT * FROM metadata_undo ORDER BY id DESC LIMIT 300').all();
    const batches = new Map();
    for (const row of rows) {
      let batch = batches.get(row.batch_id);
      if (!batch) {
        batch = { batchId: row.batch_id, createdAt: row.created_at, source: row.source, total: 0, applied: 0, reverted: 0, trackIds: [] };
        batches.set(row.batch_id, batch);
      }
      batch.total += 1;
      if (row.status === 'applied') batch.applied += 1;
      else batch.reverted += 1;
      batch.trackIds.push(Number(row.track_id));
      if (row.created_at > batch.createdAt) batch.createdAt = row.created_at;
    }
    return [...batches.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
  }

  listWatchedFolders() {
    return this.db
      .prepare('SELECT * FROM watched_folders ORDER BY id')
      .all()
      .map((row) => ({ id: Number(row.id), path: row.path, kind: row.kind, enabled: Boolean(row.enabled), createdAt: row.created_at, lastScanAt: row.last_scan_at || null }));
  }

  upsertWatchedFolder(dirPath, kind = 'inbox', enabled = true) {
    const clean = path.resolve(dirPath);
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO watched_folders (path, kind, enabled, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, enabled = excluded.enabled`,
      )
      .run(clean, kind, enabled ? 1 : 0, ts);
    return this.listWatchedFolders();
  }

  removeWatchedFolder(id) {
    const info = this.db.prepare('DELETE FROM watched_folders WHERE id = ?').run(Number(id));
    return info.changes > 0;
  }

  touchWatchedFolder(dirPath) {
    this.db.prepare('UPDATE watched_folders SET last_scan_at = ? WHERE path = ?').run(nowIso(), path.resolve(dirPath));
  }

  // ---------- player: EQ presets, crossfade, ReplayGain ----------

  #sanitizeEq({ preampDb, bands } = {}) {
    const clamp10 = (value) => Math.round(Math.min(12, Math.max(-12, Number.isFinite(Number(value)) ? Number(value) : 0)) * 10) / 10;
    const list = Array.isArray(bands) ? bands : [];
    return {
      preampDb: clamp10(preampDb),
      bands: EQ_BAND_FREQUENCIES.map((_, index) => clamp10(list[index])),
    };
  }

  #mapEqPreset(row) {
    let bands = [];
    try {
      bands = JSON.parse(row.bands_json);
    } catch {
      bands = [];
    }
    return {
      id: Number(row.id),
      name: row.name,
      preampDb: Number(row.preamp_db),
      bands: this.#sanitizeEq({ preampDb: row.preamp_db, bands }).bands,
      isBuiltin: Boolean(row.is_builtin),
      updatedAt: row.updated_at,
    };
  }

  listEqPresets() {
    return this.db.prepare('SELECT * FROM eq_presets ORDER BY is_builtin DESC, id ASC').all().map((row) => this.#mapEqPreset(row));
  }

  getEqState() {
    let stored = null;
    try {
      stored = JSON.parse(this.getSetting('eq_state', 'null'));
    } catch {
      stored = null;
    }
    const flat = BUILTIN_EQ_PRESETS[0];
    const clean = this.#sanitizeEq(stored || {});
    return {
      presetName: typeof stored?.presetName === 'string' && stored.presetName.trim() ? stored.presetName.trim().slice(0, 40) : flat.name,
      preampDb: clean.preampDb,
      bands: clean.bands,
      limiter: true,
    };
  }

  setEqState({ presetName = 'Custom', preampDb = 0, bands = [] } = {}) {
    const clean = this.#sanitizeEq({ preampDb, bands });
    const name = (typeof presetName === 'string' && presetName.trim() ? presetName.trim() : 'Custom').slice(0, 40);
    this.setSetting('eq_state', JSON.stringify({ presetName: name, ...clean }));
    return this.getEqState();
  }

  saveEqPreset({ name, preampDb = 0, bands = [] } = {}) {
    const cleanName = String(name ?? '').trim().slice(0, 40);
    if (!cleanName) {
      throw new AppError('preset_name_required', 'Give the preset a name before saving.', {
        status: 400,
        recovery: 'Type a short name such as “Evening” and save again.',
      });
    }
    const clean = this.#sanitizeEq({ preampDb, bands });
    const existing = this.db.prepare('SELECT * FROM eq_presets WHERE name = ? COLLATE NOCASE').get(cleanName);
    if (existing && existing.is_builtin) {
      throw new AppError('preset_builtin', 'Built-in presets cannot be overwritten.', {
        status: 400,
        recovery: 'Choose a different name for your own preset.',
      });
    }
    if (!existing) {
      const userCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM eq_presets WHERE is_builtin = 0').get().count || 0);
      if (userCount >= 30) {
        throw new AppError('preset_limit', 'You already saved 30 presets.', {
          status: 400,
          recovery: 'Delete a preset you no longer need, then save a new one.',
        });
      }
    }
    const ts = nowIso();
    if (existing) {
      this.db.prepare('UPDATE eq_presets SET preamp_db = ?, bands_json = ?, updated_at = ? WHERE id = ?').run(clean.preampDb, JSON.stringify(clean.bands), ts, existing.id);
      return this.#mapEqPreset(this.db.prepare('SELECT * FROM eq_presets WHERE id = ?').get(existing.id));
    }
    const info = this.db
      .prepare('INSERT INTO eq_presets (name, preamp_db, bands_json, is_builtin, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(cleanName, clean.preampDb, JSON.stringify(clean.bands), ts, ts);
    return this.#mapEqPreset(this.db.prepare('SELECT * FROM eq_presets WHERE id = ?').get(info.lastInsertRowid));
  }

  deleteEqPreset(id) {
    const row = this.db.prepare('SELECT * FROM eq_presets WHERE id = ?').get(Number(id));
    if (!row) {
      throw new AppError('preset_not_found', 'That preset no longer exists.', { status: 404, recovery: 'Pick another preset.' });
    }
    if (row.is_builtin) {
      throw new AppError('preset_builtin', 'Built-in presets cannot be deleted.', {
        status: 400,
        recovery: 'You can only delete presets you saved yourself.',
      });
    }
    this.db.prepare('DELETE FROM eq_presets WHERE id = ?').run(Number(id));
    const state = this.getEqState();
    if (state.presetName.toLowerCase() === String(row.name).toLowerCase()) {
      const flat = BUILTIN_EQ_PRESETS[0];
      this.setEqState({ presetName: flat.name, preampDb: flat.preampDb, bands: flat.bands });
    }
    return this.listEqPresets();
  }

  getPlayerSettings() {
    let stored = null;
    try {
      stored = JSON.parse(this.getSetting('player_settings', 'null'));
    } catch {
      stored = null;
    }
    const crossfade = Number(stored?.crossfadeSec);
    return {
      crossfadeSec: Number.isFinite(crossfade) ? Math.round(Math.min(12, Math.max(0, crossfade)) * 10) / 10 : 0,
      replayGainMode: ['off', 'track', 'album'].includes(stored?.replayGainMode) ? stored.replayGainMode : 'off',
    };
  }

  setPlayerSettings({ crossfadeSec, replayGainMode } = {}) {
    const current = this.getPlayerSettings();
    const next = { ...current };
    if (crossfadeSec !== undefined) {
      const value = Number(crossfadeSec);
      if (!Number.isFinite(value)) {
        throw new AppError('invalid_crossfade', 'Crossfade must be a number of seconds between 0 and 12.', {
          status: 400,
          recovery: 'Move the crossfade slider between 0 and 12 seconds.',
        });
      }
      next.crossfadeSec = Math.round(Math.min(12, Math.max(0, value)) * 10) / 10;
    }
    if (replayGainMode !== undefined) {
      if (!['off', 'track', 'album'].includes(replayGainMode)) {
        throw new AppError('invalid_replaygain_mode', 'ReplayGain mode must be off, track, or album.', {
          status: 400,
          recovery: 'Choose Off, Track, or Album.',
        });
      }
      next.replayGainMode = replayGainMode;
    }
    this.setSetting('player_settings', JSON.stringify(next));
    return next;
  }

  getPlayerState() {
    return {
      eq: { ...this.getEqState(), presets: this.listEqPresets() },
      ...this.getPlayerSettings(),
      session: this.getPlayerSession(),
    };
  }

  // ---------- durable player session (SQLite is the source of truth) ----------

  getPlayerSession() {
    const row = this.db.prepare('SELECT * FROM player_session WHERE id = 1').get();
    if (!row) return null;
    let queue = [];
    try {
      const parsed = JSON.parse(row.queue_json || '[]');
      if (Array.isArray(parsed)) queue = parsed.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 2000);
    } catch {
      queue = [];
    }
    const repeatMode = ['off', 'all', 'one'].includes(row.repeat_mode) ? row.repeat_mode : 'off';
    return {
      queue,
      queueIndex: Math.max(0, Number(row.queue_index) || 0),
      currentTrackId: row.current_track_id == null ? null : Number(row.current_track_id),
      positionMs: Math.max(0, Math.round(Number(row.position_ms) || 0)),
      shuffle: Boolean(row.shuffle),
      repeatMode,
      volume: Math.min(1, Math.max(0, Number(row.volume ?? 0.8))),
      muted: Boolean(row.muted),
      contextLabel: String(row.context_label || 'Your library').slice(0, 120),
      updatedAt: row.updated_at,
    };
  }

  savePlayerSession(payload = {}) {
    const cleanQueue = Array.isArray(payload.queue) ? payload.queue.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 2000) : [];
    let queueIndex = Math.max(0, Math.round(Number(payload.queueIndex) || 0));
    if (cleanQueue.length > 0) queueIndex = Math.min(cleanQueue.length - 1, queueIndex);
    else queueIndex = 0;
    let currentTrackId = payload.currentTrackId == null ? null : Number(payload.currentTrackId);
    if (!Number.isInteger(currentTrackId) || currentTrackId <= 0) currentTrackId = null;
    const positionMs = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(Number(payload.positionMs) || 0)));
    const volumeRaw = Number(payload.volume);
    const volume = Number.isFinite(volumeRaw) ? Math.round(Math.min(1, Math.max(0, volumeRaw)) * 100) / 100 : 0.8;
    const repeatMode = ['off', 'all', 'one'].includes(payload.repeatMode) ? payload.repeatMode : 'off';
    const contextLabel = String(payload.contextLabel ?? 'Your library').trim().slice(0, 120) || 'Your library';
    this.db
      .prepare(
        `INSERT INTO player_session (id, queue_json, queue_index, current_track_id, position_ms, shuffle, repeat_mode, volume, muted, context_label, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           queue_json = excluded.queue_json, queue_index = excluded.queue_index, current_track_id = excluded.current_track_id,
           position_ms = excluded.position_ms, shuffle = excluded.shuffle, repeat_mode = excluded.repeat_mode,
           volume = excluded.volume, muted = excluded.muted, context_label = excluded.context_label, updated_at = excluded.updated_at`,
      )
      .run(
        JSON.stringify(cleanQueue),
        queueIndex,
        currentTrackId,
        positionMs,
        payload.shuffle ? 1 : 0,
        repeatMode,
        volume,
        payload.muted ? 1 : 0,
        contextLabel,
        nowIso(),
      );
    return this.getPlayerSession();
  }

  // ---------- markdown vault sync hashes, AI notes, library summary ----------

  listVaultHashes() {
    return Object.fromEntries(this.db.prepare('SELECT track_id, content_hash FROM vault_sync_hashes').all().map((row) => [Number(row.track_id), row.content_hash]));
  }

  getVaultHash(trackId) {
    const row = this.db.prepare('SELECT content_hash FROM vault_sync_hashes WHERE track_id = ?').get(Number(trackId));
    return row ? row.content_hash : null;
  }

  setVaultHash(trackId, hash) {
    this.db
      .prepare('INSERT INTO vault_sync_hashes (track_id, content_hash, synced_at) VALUES (?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET content_hash = excluded.content_hash, synced_at = excluded.synced_at')
      .run(Number(trackId), String(hash), nowIso());
  }

  deleteVaultHash(trackId) {
    this.db.prepare('DELETE FROM vault_sync_hashes WHERE track_id = ?').run(Number(trackId));
  }

  listVaultRows() {
    return this.db
      .prepare(
        `SELECT t.*, ar.name AS artist_name, al.title AS album_title,
                (SELECT COUNT(*) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_play_count,
                (SELECT MAX(p.started_at) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_last_played,
                (SELECT COALESCE(SUM(p.ms_played), 0) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_listened_ms
         FROM tracks t
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         ORDER BY t.id`,
      )
      .all();
  }

  getVaultRow(trackId) {
    return this.db
      .prepare(
        `SELECT t.*, ar.name AS artist_name, al.title AS album_title,
                (SELECT COUNT(*) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_play_count,
                (SELECT MAX(p.started_at) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_last_played,
                (SELECT COALESCE(SUM(p.ms_played), 0) FROM plays p WHERE p.track_id = t.id AND p.counted = 1) AS vault_listened_ms
         FROM tracks t
         JOIN artists ar ON ar.id = t.artist_id
         LEFT JOIN albums al ON al.id = t.album_id
         WHERE t.id = ?`,
      )
      .get(Number(trackId));
  }

  setTrackAiMeta(trackId, { aiTags, aiNotes } = {}) {
    const row = this.db.prepare('SELECT id FROM tracks WHERE id = ?').get(Number(trackId));
    if (!row) {
      throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
    }
    const ts = nowIso();
    if (aiTags !== undefined) {
      const list = Array.isArray(aiTags) ? aiTags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20) : [];
      this.db.prepare('UPDATE tracks SET ai_tags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(list), ts, Number(trackId));
    }
    if (aiNotes !== undefined) {
      this.db.prepare('UPDATE tracks SET ai_notes = ?, updated_at = ? WHERE id = ?').run(String(aiNotes ?? '').slice(0, 20000), ts, Number(trackId));
    }
    return this.getVaultRow(trackId);
  }

  getLibrarySummary() {
    const tracks = this.listTracks();
    const stats = this.getStats();
    return {
      app: 'Galaxy Music Library',
      generatedAt: nowIso(),
      tracks: tracks.length,
      albums: this.listAlbums().length,
      artists: this.listArtists().length,
      playlists: this.listPlaylists().length,
      liked: tracks.filter((track) => track.liked).length,
      needsReview: tracks.filter((track) => track.needsReview).length,
      lossless: tracks.filter((track) => isLosslessFormat(track.format)).length,
      totalDurationMs: tracks.reduce((sum, track) => sum + track.durationMs, 0),
      totalPlays: stats.summary.totalPlays,
      listeningMs: stats.summary.listeningMs,
      topArtist: stats.summary.topArtist,
    };
  }

  // ---------- MCP settings, token, and audit log ----------

  getMcpToken() {
    let token = this.getSetting('mcpHttpToken', '');
    if (!token) {
      token = randomBytes(24).toString('hex');
      this.setSetting('mcpHttpToken', token);
    }
    return token;
  }

  regenerateMcpToken() {
    const token = randomBytes(24).toString('hex');
    this.setSetting('mcpHttpToken', token);
    // Audit line carries no secret: only the event, never the old or new token.
    this.addMcpAudit({
      transport: 'settings',
      tool: 'mcp_token_rotate',
      permission: 'settings',
      argsSummary: 'token rotated in Settings',
      result: 'old token revoked; new token issued',
      status: 'ok',
    });
    return token;
  }

  addMcpAudit(entry = {}) {
    const info = this.db
      .prepare('INSERT INTO mcp_audit (at, transport, tool, permission, args_summary, result, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        nowIso(),
        String(entry.transport || 'unknown').slice(0, 20),
        String(entry.tool || 'unknown').slice(0, 60),
        String(entry.permission || 'read').slice(0, 20),
        String(entry.argsSummary || '').replace(/token|secret|bearer/gi, '[redacted]').slice(0, 300),
        String(entry.result || '').slice(0, 300),
        String(entry.status || 'ok').slice(0, 20),
        Math.max(0, Math.round(Number(entry.durationMs) || 0)),
      );
    return Number(info.lastInsertRowid);
  }

  listMcpAudit(limit = 20) {
    const cap = Math.max(1, Math.min(500, Number(limit) || 20));
    return this.db
      .prepare('SELECT * FROM mcp_audit ORDER BY id DESC LIMIT ?')
      .all(cap)
      .map((row) => ({
        id: Number(row.id),
        at: row.at,
        transport: row.transport,
        tool: row.tool,
        permission: row.permission,
        argsSummary: row.args_summary,
        result: row.result,
        status: row.status,
        durationMs: Number(row.duration_ms),
      }));
  }

  setTrackReplayGain(trackId, { trackGainDb = null, albumGainDb = null, source = null } = {}) {
    const clean = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Math.round(Math.min(12, Math.max(-12, Number(value))) * 100) / 100);
    this.db
      .prepare('UPDATE tracks SET replaygain_track_gain = ?, replaygain_album_gain = ?, replaygain_source = ? WHERE id = ?')
      .run(clean(trackGainDb), clean(albumGainDb), source || null, Number(trackId));
    return this.getTrack(trackId);
  }

  // ---------- backup ----------

  exportBackup() {
    const pluck = (sql) => this.db.prepare(sql).all();
    const tracks = this.db.prepare('SELECT * FROM tracks ORDER BY id').all().map((row) => {
      const rel = path.relative(this.libraryDir, row.file_path);
      return {
        id: Number(row.id),
        title: row.title,
        artistId: Number(row.artist_id),
        albumArtist: row.album_artist || null,
        albumId: row.album_id == null ? null : Number(row.album_id),
        liked: Boolean(row.liked),
        trackNumber: row.track_number,
        discNumber: row.disc_number,
        year: row.year,
        genre: row.genre,
        durationMs: Number(row.duration_ms),
        format: row.format,
        bitrate: row.bitrate,
        sampleRate: row.sample_rate,
        sizeBytes: Number(row.size_bytes),
        lyricsPlain: row.lyrics_plain || null,
        lyricsSynced: row.lyrics_synced || null,
        lyricsSource: row.lyrics_source || null,
        lyricsOffsetMs: Number(row.lyrics_offset_ms || 0),
        fileHash: row.file_hash,
        sourceHash: row.source_hash,
        relativePath: rel.startsWith('..') ? null : rel.split(path.sep).join('/'),
        coverFile: row.cover_file,
        metadataConfidence: Number(row.metadata_confidence),
        needsReview: Boolean(row.needs_review),
        sourceType: row.source_type,
        sourceUrl: row.source_url,
        originalName: row.original_name,
        addedAt: row.added_at,
        updatedAt: row.updated_at,
      };
    });
    const playlists = pluck('SELECT * FROM playlists ORDER BY id').map((p) => ({
      id: Number(p.id),
      name: p.name,
      description: p.description,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    }));
    return {
      format: 'galaxy-music-library-backup',
      version: 1,
      exportedAt: nowIso(),
      note: 'Catalog, playlists, and listening history. Audio files are not included.',
      artists: pluck('SELECT * FROM artists ORDER BY id'),
      albums: pluck('SELECT * FROM albums ORDER BY id'),
      tracks,
      playlists,
      playlistTracks: pluck('SELECT * FROM playlist_tracks ORDER BY playlist_id, position'),
      plays: pluck('SELECT * FROM plays ORDER BY id'),
      settings: {
        convertToMp3: this.getSetting('convertToMp3', '0') === '1',
        autoFixThreshold: Number(this.getSetting('autoFixThreshold', '90')),
      },
      eqPresets: pluck('SELECT * FROM eq_presets ORDER BY id'),
      player: this.getPlayerState(),
      playerSession: this.getPlayerSession(),
      vault: { hashes: pluck('SELECT * FROM vault_sync_hashes ORDER BY track_id') },
    };
  }
}

export function artistFolder(artist, album) {
  const a = slugify(artist || 'Unknown artist') || 'Unknown artist';
  const b = slugify(album || 'Singles') || 'Singles';
  return path.join(a, b);
}
