import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeSegment } from './text.mjs';
import { AppError } from './errors.mjs';
import { moveFileSync } from './fsUtil.mjs';

/**
 * Markdown vault: one note per track under Vault/Artists/<artist>/<album>/<title>.md.
 * The database generates the notes. A guarded two-way sync accepts only AI Notes
 * and ai_tags edits from the files, rejects changes to track_id and file_path,
 * and stores a SHA-256 of each canonical note so a sync never loops.
 */

const READ_ONLY_FIELDS = new Set(['track_id', 'file_path']);

export function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function yamlValue(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => JSON.stringify(String(entry))).join(', ')}]`;
  if (typeof value === 'object') return JSON.stringify(value);
  return JSON.stringify(String(value));
}

function parseYamlValue(raw) {
  const text = String(raw ?? '').trim();
  if (text === '' || text === 'null' || text === '~') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function parseFrontmatter(text) {
  const lines = text.split(/\r?\n/);
  const fields = {};
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (match) fields[match[1]] = parseYamlValue(match[2]);
  }
  return fields;
}

function relativeFile(row) {
  // file_path in the note is relative to the library folder when possible.
  const libraryDir = row.__libraryDir;
  if (!libraryDir) return row.file_path;
  const rel = path.relative(libraryDir, row.file_path);
  return rel.startsWith('..') || path.isAbsolute(rel) ? row.file_path : rel.split(path.sep).join('/');
}

export function parseVaultNote(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(markdown ?? ''));
  if (!match) {
    throw new AppError('vault_parse', 'This vault note has no YAML frontmatter.', {
      status: 400,
      recovery: 'Keep the frontmatter block between the --- lines, then run the vault sync again.',
    });
  }
  const frontmatter = parseFrontmatter(match[1]);
  const body = match[2] || '';
  const sections = {};
  let current = null;
  for (const line of body.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1].trim();
      sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
  }
  const joined = Object.fromEntries(Object.entries(sections).map(([key, value]) => [key, value.join('\n').replace(/\s+$/, '')]));
  return { frontmatter, headings: Object.keys(sections), sections: joined };
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min >= 60) {
    const h = Math.floor(min / 60);
    return `${h}h ${min % 60}m`;
  }
  return `${min}m ${String(sec).padStart(2, '0')}s`;
}

function parseAiTags(row) {
  if (!row.ai_tags) return [];
  try {
    const parsed = JSON.parse(row.ai_tags);
    return Array.isArray(parsed) ? parsed.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20) : [];
  } catch {
    return [];
  }
}

function normalizeAiTags(value) {
  if (Array.isArray(value)) return value.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20);
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 20);
    } catch {
      // fall through to comma split
    }
    return text
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((tag) => tag.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

export function noteMarkdown(store, row) {
  const relPath = relativeFile({ ...row, __libraryDir: store.libraryDir });
  const synced = [];
  if (row.lyrics_synced) {
    try {
      const parsed = JSON.parse(row.lyrics_synced);
      if (Array.isArray(parsed)) {
        for (const line of parsed) {
          if (!line || !Number.isFinite(Number(line.timeMs))) continue;
          const ms = Math.max(0, Number(line.timeMs));
          const min = Math.floor(ms / 60000);
          const sec = Math.floor((ms % 60000) / 1000);
          const centis = Math.floor((ms % 1000) / 10);
          synced.push(`[${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(centis).padStart(2, '0')}] ${String(line.text ?? '').trim()}`);
        }
      }
    } catch {
      synced.length = 0;
    }
  }
  const playCount = Number(row.vault_play_count || 0);
  const lastPlayed = row.vault_last_played || null;
  const listenedMs = Number(row.vault_listened_ms || 0);
  const frontmatter = [
    ['track_id', Number(row.id)],
    ['file_path', relPath],
    ['title', row.title],
    ['artist', row.artist_name],
    ['album_artist', row.album_artist || row.artist_name],
    ['album', row.album_title || ''],
    ['year', row.year == null ? null : Number(row.year)],
    ['track_number', row.track_number == null ? null : Number(row.track_number)],
    ['disc_number', row.disc_number == null ? null : Number(row.disc_number)],
    ['genre', row.genre || ''],
    ['duration_sec', Math.round((Number(row.duration_ms || 0) / 1000) * 10) / 10],
    ['format', row.format || ''],
    ['bitrate', row.bitrate == null ? null : Number(row.bitrate)],
    ['sample_rate', row.sample_rate == null ? null : Number(row.sample_rate)],
    ['play_count', playCount],
    ['last_played', lastPlayed],
    ['liked', Boolean(row.liked)],
    ['ai_tags', parseAiTags(row)],
    ['metadata_confidence', Number(row.metadata_confidence || 0)],
    ['needs_review', Boolean(row.needs_review)],
  ];
  const lines = ['---'];
  for (const [key, value] of frontmatter) lines.push(`${key}: ${yamlValue(value)}`);
  lines.push('---', '', `# ${row.title}`, '');
  if (synced.length > 0) {
    lines.push('## Synced Lyrics', '', ...synced, '');
  } else if (row.lyrics_plain) {
    lines.push('## Plain Lyrics', '', String(row.lyrics_plain).trim(), '');
  }
  lines.push('## AI Notes', '');
  const notes = String(row.ai_notes ?? '').trim();
  if (notes) lines.push(notes, '');
  lines.push('## Listening Stats', '', `- Play count: ${playCount}`, `- Last played: ${lastPlayed || 'Never'}`, `- Total listening: ${formatDuration(listenedMs)}`, '');
  return lines.join('\n');
}

function walkMarkdown(dir, root = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdown(full, root, out);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) out.push({ absPath: full, relPath: path.relative(root, full).split(path.sep).join('/') });
  }
  return out;
}

/** Deterministic vault plan: one note path per track, collision-safe. */
export function buildVaultPlan(store) {
  const rows = store.listVaultRows();
  const used = new Set();
  const plan = [];
  for (const row of rows) {
    const artist = safeSegment(row.artist_name || 'Unknown artist', 'Unknown artist', 64);
    const album = safeSegment(row.album_title || 'Unknown Album', 'Unknown Album', 64);
    let base = safeSegment(row.title || `Track ${row.id}`, `Track ${row.id}`, 80);
    let relPath = path.posix.join('Artists', artist, album, `${base}.md`);
    if (used.has(relPath.toLowerCase())) {
      relPath = path.posix.join('Artists', artist, album, `${base} (${row.id}).md`);
    }
    used.add(relPath.toLowerCase());
    plan.push({
      trackId: Number(row.id),
      row,
      relPath,
      absPath: path.join(store.vaultDir, ...relPath.split('/')),
      content: noteMarkdown(store, row),
    });
  }
  return plan;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function backupVaultFile(store, absPath, relPath) {
  if (!fs.existsSync(absPath)) return null;
  const dir = path.join(store.backupsDir, 'vault', stamp());
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(absPath, target);
  return target;
}

function writeNoteAtomic(absPath, content) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const temp = `${absPath}.galaxy-tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(temp, content, 'utf8');
  moveFileSync(temp, absPath);
}

/** One-way DB -> markdown generation. Never deletes notes; reports orphans. */
export function generateVault(store) {
  fs.mkdirSync(store.vaultDir, { recursive: true });
  const plan = buildVaultPlan(store);
  const planPaths = new Set(plan.map((entry) => entry.absPath));
  const storedHashes = store.listVaultHashes();
  let written = 0;
  let unchanged = 0;
  let backedUp = 0;
  for (const entry of plan) {
    const hash = sha256Text(entry.content);
    const exists = fs.existsSync(entry.absPath);
    if (exists) {
      const current = fs.readFileSync(entry.absPath, 'utf8');
      if (current === entry.content) {
        unchanged += 1;
        if (storedHashes[entry.trackId] !== hash) store.setVaultHash(entry.trackId, hash);
        continue;
      }
      const currentHash = sha256Text(current);
      // An unsynced external edit is backed up before the database regenerates the note.
      if (!storedHashes[entry.trackId] || storedHashes[entry.trackId] !== currentHash) {
        if (backupVaultFile(store, entry.absPath, entry.relPath)) backedUp += 1;
      }
    }
    writeNoteAtomic(entry.absPath, entry.content);
    store.setVaultHash(entry.trackId, hash);
    written += 1;
  }
  const orphans = walkMarkdown(store.vaultDir)
    .filter((file) => !planPaths.has(file.absPath))
    .map((file) => file.relPath);
  const liveIds = new Set(plan.map((entry) => entry.trackId));
  for (const trackId of Object.keys(storedHashes)) {
    if (!liveIds.has(Number(trackId))) store.deleteVaultHash(Number(trackId));
  }
  return {
    generatedAt: new Date().toISOString(),
    vaultDir: store.vaultDir,
    tracks: plan.length,
    written,
    unchanged,
    backedUp,
    orphans,
    orphanCount: orphans.length,
  };
}

/**
 * Guarded two-way sync. Accepts AI Notes and ai_tags edits from the files.
 * Rejects track_id and file_path changes. Hash check stops loops.
 */
export function syncVault(store, options = {}) {
  fs.mkdirSync(store.vaultDir, { recursive: true });
  const plan = buildVaultPlan(store);
  const byPath = new Map(plan.map((entry) => [entry.absPath, entry]));
  const byTrack = new Map(plan.map((entry) => [entry.trackId, entry]));
  const files = walkMarkdown(store.vaultDir);
  const items = [];
  const orphans = [];
  let applied = 0;
  let unchanged = 0;
  let rejected = 0;
  const transport = options.transport || 'api';
  const audit = (tool, status, resultText) => {
    if (options.audit === false) return;
    store.addMcpAudit({ transport, tool, permission: 'write', argsSummary: 'vault sync', result: resultText, status });
  };
  for (const file of files) {
    const entryByPath = byPath.get(file.absPath);
    let text;
    try {
      text = fs.readFileSync(file.absPath, 'utf8');
    } catch {
      continue;
    }
    const hash = sha256Text(text);
    const storedHash = entryByPath ? store.getVaultHash(entryByPath.trackId) : null;
    // Unchanged since the last sync (canonical note): nothing to do. This is the loop guard.
    if (entryByPath && storedHash === hash) {
      unchanged += 1;
      continue;
    }
    let parsed;
    try {
      parsed = parseVaultNote(text);
    } catch {
      rejected += 1;
      items.push({ path: file.relPath, reason: 'parse_error' });
      audit('vault_sync', 'rejected', `parse error: ${file.relPath}`);
      continue;
    }
    const fm = parsed.frontmatter;
    const trackId = Number(fm.track_id);
    const entry = Number.isInteger(trackId) && trackId > 0 ? byTrack.get(trackId) : null;
    if (!entry) {
      if (entryByPath) {
        rejected += 1;
        items.push({ path: file.relPath, trackId: entryByPath.trackId, reason: 'tamper', detail: 'track_id is read-only' });
        audit('vault_sync', 'rejected', `tamper rejected: track_id is read-only (note for track ${entryByPath.trackId})`);
        continue;
      }
      orphans.push(file.relPath);
      continue;
    }
    // Read-only checks: the note must stay at its own path and keep its recorded file_path.
    const expectedRel = relativeFile({ ...entry.row, __libraryDir: store.libraryDir });
    const tampered =
      file.absPath !== entry.absPath ||
      READ_ONLY_FIELDS.has('track_id') && Number(fm.track_id) !== entry.trackId ||
      String(fm.file_path ?? '') !== expectedRel;
    if (tampered) {
      rejected += 1;
      const reason = String(fm.file_path ?? '') !== expectedRel ? 'file_path is read-only' : 'track_id or note path is read-only';
      items.push({ path: file.relPath, trackId: entry.trackId, reason: 'tamper', detail: reason });
      audit('vault_sync', 'rejected', `tamper rejected: ${reason} (track ${entry.trackId})`);
      continue;
    }
    const nextTags = normalizeAiTags(fm.ai_tags);
    const nextNotes = String(parsed.sections['AI Notes'] ?? '').trim();
    const currentTags = parseAiTags(entry.row);
    const currentNotes = String(entry.row.ai_notes ?? '').trim();
    const tagsChanged = JSON.stringify(nextTags) !== JSON.stringify(currentTags);
    const notesChanged = nextNotes !== currentNotes;
    if (tagsChanged || notesChanged) {
      backupVaultFile(store, entry.absPath, entry.relPath);
      store.transaction(() => {
        store.setTrackAiMeta(entry.trackId, {
          aiTags: tagsChanged ? nextTags : undefined,
          aiNotes: notesChanged ? nextNotes : undefined,
        });
      });
      applied += 1;
      items.push({
        path: file.relPath,
        trackId: entry.trackId,
        applied: [...(tagsChanged ? ['ai_tags'] : []), ...(notesChanged ? ['ai_notes'] : [])],
      });
      audit('vault_sync', 'ok', `applied ${tagsChanged ? 'ai_tags ' : ''}${notesChanged ? 'ai_notes' : ''} to track ${entry.trackId}`);
    } else {
      unchanged += 1;
    }
    // Write the canonical note back and store its hash so the next sync is a no-op.
    const freshRow = store.getVaultRow(entry.trackId);
    const canonical = noteMarkdown(store, freshRow);
    writeNoteAtomic(entry.absPath, canonical);
    store.setVaultHash(entry.trackId, sha256Text(canonical));
  }
  return {
    syncedAt: new Date().toISOString(),
    scanned: files.length,
    applied,
    unchanged,
    rejected,
    orphans,
    orphanCount: orphans.length,
    items,
  };
}

/** Guarded write from MCP update_track_markdown: same rules as the file sync. */
export function applyVaultMarkdown(store, trackId, markdown) {
  const entry = buildVaultPlan(store).find((item) => item.trackId === Number(trackId));
  if (!entry) {
    throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
  }
  let parsed;
  try {
    parsed = parseVaultNote(markdown);
  } catch (error) {
    throw error instanceof AppError
      ? error
      : new AppError('vault_parse', 'That markdown has no YAML frontmatter.', { status: 400 });
  }
  const fm = parsed.frontmatter;
  const expectedRel = relativeFile({ ...entry.row, __libraryDir: store.libraryDir });
  if (Number(fm.track_id) !== entry.trackId) {
    throw new AppError('vault_tamper', 'track_id is read-only in vault notes.', {
      status: 400,
      recovery: 'Keep track_id unchanged, then save the note again.',
    });
  }
  if (String(fm.file_path ?? '') !== expectedRel) {
    throw new AppError('vault_tamper', 'file_path is read-only in vault notes.', {
      status: 400,
      recovery: 'Keep file_path unchanged, then save the note again.',
    });
  }
  const nextTags = normalizeAiTags(fm.ai_tags);
  const nextNotes = String(parsed.sections['AI Notes'] ?? '').trim();
  const currentTags = parseAiTags(entry.row);
  const currentNotes = String(entry.row.ai_notes ?? '').trim();
  const tagsChanged = JSON.stringify(nextTags) !== JSON.stringify(currentTags);
  const notesChanged = nextNotes !== currentNotes;
  let backupPath = null;
  if (tagsChanged || notesChanged) {
    backupPath = backupVaultFile(store, entry.absPath, entry.relPath);
    store.transaction(() => {
      store.setTrackAiMeta(entry.trackId, {
        aiTags: tagsChanged ? nextTags : undefined,
        aiNotes: notesChanged ? nextNotes : undefined,
      });
    });
  }
  const freshRow = store.getVaultRow(entry.trackId);
  const canonical = noteMarkdown(store, freshRow);
  writeNoteAtomic(entry.absPath, canonical);
  store.setVaultHash(entry.trackId, sha256Text(canonical));
  return {
    trackId: entry.trackId,
    path: entry.absPath,
    relPath: entry.relPath,
    changed: tagsChanged || notesChanged,
    aiTags: nextTags,
    aiNotes: nextNotes,
    backupPath,
  };
}

export function readVaultNote(store, trackId) {
  const entry = buildVaultPlan(store).find((item) => item.trackId === Number(trackId));
  if (!entry) {
    throw new AppError('track_not_found', 'That track is no longer in your library.', { status: 404, recovery: 'Pick another track from the library.' });
  }
  if (!fs.existsSync(entry.absPath)) {
    return { trackId: entry.trackId, path: entry.absPath, relPath: entry.relPath, generated: false, markdown: entry.content };
  }
  return { trackId: entry.trackId, path: entry.absPath, relPath: entry.relPath, generated: true, markdown: fs.readFileSync(entry.absPath, 'utf8') };
}

export function vaultStatus(store) {
  const plan = buildVaultPlan(store);
  const planPaths = new Set(plan.map((entry) => entry.absPath));
  const files = walkMarkdown(store.vaultDir);
  const orphans = files.filter((file) => !planPaths.has(file.absPath)).map((file) => file.relPath);
  return {
    vaultDir: store.vaultDir,
    tracks: plan.length,
    notes: files.length,
    orphans: orphans.length,
  };
}

/** Debounced watcher for external vault edits. Off unless enabled in Settings. */
export class VaultWatcher {
  constructor(store) {
    this.store = store;
    this.watcher = null;
    this.timer = null;
    this.running = false;
    this.again = false;
    this.lastReport = null;
    this.lastError = null;
  }

  get active() {
    return Boolean(this.watcher);
  }

  status() {
    return {
      enabled: this.store.getSetting('vaultWatcher', '0') === '1',
      active: this.active,
      vaultDir: this.store.vaultDir,
      lastSyncAt: this.lastReport?.syncedAt || null,
      lastError: this.lastError,
      lastReport: this.lastReport
        ? { scanned: this.lastReport.scanned, applied: this.lastReport.applied, unchanged: this.lastReport.unchanged, rejected: this.lastReport.rejected, orphans: this.lastReport.orphanCount }
        : null,
    };
  }

  rememberReport(report) {
    this.lastReport = report;
    this.lastError = null;
  }

  start() {
    this.stop();
    if (this.store.getSetting('vaultWatcher', '0') !== '1') return;
    const dir = this.store.vaultDir;
    try {
      fs.mkdirSync(dir, { recursive: true });
      this.watcher = fs.watch(dir, { recursive: true }, () => this.schedule(700));
      this.watcher.on('error', (error) => {
        this.lastError = error.message;
      });
    } catch (error) {
      this.lastError = error.message;
      this.watcher = null;
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
    }
    this.watcher = null;
  }

  schedule(delay = 700) {
    if (!this.watcher) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, delay);
  }

  run() {
    if (this.running) {
      this.again = true;
      return this.lastReport;
    }
    this.running = true;
    try {
      const report = syncVault(this.store, { transport: 'watcher' });
      this.lastReport = report;
      this.lastError = null;
      return report;
    } catch (error) {
      this.lastError = error.message;
      return this.lastReport;
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(700);
      }
    }
  }
}
