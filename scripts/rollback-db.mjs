#!/usr/bin/env node
/**
 * Roll the library database back to a pre-migration backup.
 *
 * Usage:
 *   node scripts/rollback-db.mjs --data-dir <folder> [--backup <file>]
 *   npm run db:rollback -- --data-dir <folder> [--backup <file>]
 *
 * Without --backup, the newest Backups/galaxy-pre-v*.db file is used.
 * Before the restore, the current database is copied to
 * Backups/galaxy-pre-rollback-<stamp>.db so the rollback itself can be undone.
 * Close Galaxy before you run this.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { platformDataDir } from '../server/db.mjs';

const COUNTED_TABLES = ['artists', 'albums', 'tracks', 'playlists', 'playlist_tracks', 'plays', 'imports', 'metadata_reviews', 'metadata_undo', 'mcp_audit'];

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function readSummary(db, filePath) {
  const dbHandle = db || new DatabaseSync(filePath, { readOnly: true });
  const closeAfter = !db;
  try {
    const version = Number(dbHandle.prepare('PRAGMA user_version').get()?.user_version || 0);
    const tables = dbHandle
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'tracks_fts%'")
      .all()
      .map((row) => row.name);
    const counts = {};
    for (const table of COUNTED_TABLES) {
      if (tables.includes(table)) counts[table] = Number(dbHandle.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
    }
    return { schemaVersion: version, tableCount: tables.length, hasMetadataProvenance: tables.includes('metadata_provenance'), counts };
  } finally {
    if (closeAfter) dbHandle.close();
  }
}

export function findLatestBackup(dataDir) {
  const backupsDir = path.join(path.resolve(dataDir), 'Backups');
  if (!fs.existsSync(backupsDir)) return null;
  const files = fs
    .readdirSync(backupsDir)
    .filter((name) => /^galaxy-pre-v\d+.*\.db$/i.test(name))
    .map((name) => ({ name, full: path.join(backupsDir, name), mtime: fs.statSync(path.join(backupsDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  return files[0]?.full || null;
}

export function rollbackDatabase({ dataDir, backupPath }) {
  const dir = path.resolve(dataDir);
  const dbPath = path.join(dir, 'galaxy.db');
  if (!fs.existsSync(dbPath)) throw new Error(`No database at ${dbPath}.`);
  const backup = backupPath ? path.resolve(backupPath) : findLatestBackup(dir);
  if (!backup || !fs.existsSync(backup)) throw new Error('No pre-migration backup was found. Pass --backup <file> or check the Backups folder.');
  // Validate the backup before touching the live database.
  let backupSummary;
  try {
    backupSummary = readSummary(null, backup);
  } catch (error) {
    throw new Error(`The backup could not be opened as a SQLite database: ${error.message}`);
  }
  if (!backupSummary.tableCount) throw new Error('The backup has no tables. Refusing to restore it.');

  // Safety snapshot of the current database (includes WAL content).
  const backupsDir = path.join(dir, 'Backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const safetyPath = path.join(backupsDir, `galaxy-pre-rollback-${stamp()}.db`);
  const before = readSummary(null, dbPath);
  {
    const live = new DatabaseSync(dbPath);
    try {
      live.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      live.exec(`VACUUM INTO '${safetyPath.replace(/'/g, "''")}'`);
    } finally {
      live.close();
    }
  }

  fs.copyFileSync(backup, dbPath);
  for (const suffix of ['-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + suffix);
    } catch {
      // ignore missing sidecar
    }
  }
  const after = readSummary(null, dbPath);
  return { dataDir: dir, dbPath, backupPath: backup, safetyCopyPath: safetyPath, before, after };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : null;
  };
  const dataDir = arg('--data-dir') || process.env.GALAXY_DATA_DIR || platformDataDir();
  const backupPath = arg('--backup') || null;
  try {
    const result = rollbackDatabase({ dataDir, backupPath });
    process.stdout.write(`Rolled back ${result.dbPath}\n`);
    process.stdout.write(`  from backup: ${result.backupPath}\n`);
    process.stdout.write(`  safety copy of the previous database: ${result.safetyCopyPath}\n`);
    process.stdout.write(`  schema version: v${result.before.schemaVersion} -> v${result.after.schemaVersion}\n`);
    process.stdout.write(`  metadata_provenance table present: ${result.after.hasMetadataProvenance}\n`);
    process.stdout.write(`  row counts after: ${JSON.stringify(result.after.counts)}\n`);
    process.stdout.write('Close Galaxy and restart it to reopen the restored library.\n');
    process.exitCode = 0;
  } catch (error) {
    process.stderr.write(`Rollback failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
