import fs from 'node:fs';
import path from 'node:path';
import { cleanFilename, safeSegment } from './text.mjs';
import { moveFileSync, safeUnlink } from './fsUtil.mjs';
import { artistFolder } from './db.mjs';
import {
  AUDIO_EXTENSIONS,
  embeddedConfidence,
  extractCover,
  generateThumbnails,
  probeMedia,
  randomId,
  readTags,
  retagAudio,
  sha256File,
} from './tools.mjs';
import { coverExtensionFor, fetchCoverBytes, searchRecordings } from './musicbrainz.mjs';
import { collectLyrics } from './lyrics.mjs';
import { enrichReplayGain } from './replaygain.mjs';

export const INBOX_IGNORED_DIRS = new Set(['temporary', 'covers', 'vault', 'backups']);
export const PARTIAL_EXTENSIONS = new Set(['.part', '.crdownload', '.tmp', '.download', '.partial', '.opdownload', '.filepart', '.ytdl']);

const autoThreshold = (store) => Number(store.getSetting('autoFixThreshold', '90')) || 90;

export function isInboxAudioFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return AUDIO_EXTENSIONS.has(ext) && !PARTIAL_EXTENSIONS.has(ext);
}

/** Walks the inbox recursively. Ignores app folders, hidden files, and partial downloads. */
export function walkInbox(rootDir) {
  const found = [];
  const stack = [path.resolve(rootDir)];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (INBOX_IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        if (entry.name.startsWith('.')) continue;
        if (PARTIAL_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        if (isInboxAudioFile(full)) found.push(full);
      }
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * Merges embedded tags, filename parsing, and an optional MusicBrainz match into
 * one suggestion with a confidence score.
 *   embedded complete tags = up to 100
 *   filename parse only     = 70 ("review suggested")
 *   MusicBrainz > threshold = auto-apply only when the match is strong
 *   below 70                = needs review
 */
export function buildInboxSuggestion({ tags, parsed, hasCover, candidates = [], threshold = 90 }) {
  const embedded = tags.embedded || {};
  const embeddedBase = embeddedConfidence(tags, hasCover);
  const fromFilename = !embedded.title || !embedded.artist;
  const suggested = {
    title: embedded.title ? tags.title : parsed.title || 'Untitled track',
    artist: tags.artist || parsed.artist || '',
    album: tags.album || '',
    albumArtist: tags.albumArtist || tags.artist || parsed.artist || '',
    trackNumber: tags.trackNumber ?? parsed.trackNumber ?? null,
    discNumber: tags.discNumber ?? null,
    year: tags.year ?? parsed.year ?? null,
    genre: tags.genre ?? null,
  };
  let confidence = embeddedBase;
  const reasons = [];
  if (embeddedBase >= 90) {
    reasons.push('Complete embedded tags');
  } else {
    reasons.push('Embedded tags are incomplete');
  }
  if (fromFilename) {
    // Filename parsing is a medium-confidence source, never auto-applied.
    // A clean artist + title pair from the filename is a medium-confidence source (70).
    const parsedScore = (suggested.title ? 40 : 0) + (suggested.artist ? 20 : 0) + (parsed.trackNumber || parsed.year ? 5 : 0) + (parsed.artist && parsed.title ? 10 : 0);
    confidence = Math.max(confidence, parsedScore);
    reasons.push(parsed.clean ? `Filename reads “${parsed.clean}”` : 'Filename could not be parsed cleanly');
  } else {
    if (suggested.trackNumber || suggested.year) confidence = Math.min(100, confidence + 0);
  }
  let autoApplied = false;
  let match = null;
  if (candidates.length > 0) {
    const top = candidates[0];
    match = top;
    const strong = top.score > threshold;
    const artistAgrees = !suggested.artist || !top.artist || top.artist.toLowerCase().includes(suggested.artist.toLowerCase()) || suggested.artist.toLowerCase().includes(top.artist.toLowerCase());
    if (strong && artistAgrees) {
      suggested.title = top.title || suggested.title;
      suggested.artist = top.artist || suggested.artist;
      suggested.album = top.album || suggested.album;
      suggested.albumArtist = top.artist || suggested.albumArtist || suggested.artist;
      suggested.year = top.year ?? suggested.year;
      confidence = Math.max(confidence, Math.min(100, top.score));
      autoApplied = true;
      reasons.push(`MusicBrainz match ${top.score} applied`);
    } else {
      reasons.push(top.score <= threshold ? `MusicBrainz best match ${top.score} is below the auto-apply bar` : 'MusicBrainz best match names a different artist');
    }
  }
  if (suggested.albumArtist === '') suggested.albumArtist = suggested.artist;
  const needsReview = confidence < 90;
  return {
    confidence,
    needsReview,
    autoApplied: autoApplied && !needsReview,
    suggested,
    match,
    reasons,
    source: autoApplied ? 'musicbrainz' : fromFilename ? 'filename' : 'embedded',
  };
}

function emptyReport(folder, dryRun) {
  return {
    folder,
    dryRun,
    scannedAt: new Date().toISOString(),
    total: 0,
    copied: 0,
    duplicates: 0,
    needsReview: 0,
    failed: 0,
    skipped: 0,
    items: [],
  };
}

/**
 * Scans the inbox and copies new audio into the managed library. Source files
 * are never moved, renamed, or deleted. Corrupt or zero-byte files are logged
 * and skipped without stopping the scan.
 */
export async function scanInbox(store, options = {}) {
  const folder = path.resolve(options.folder || store.inboxDir);
  const dryRun = Boolean(options.dryRun);
  const report = emptyReport(folder, dryRun);
  if (!fs.existsSync(folder)) {
    fs.mkdirSync(folder, { recursive: true });
    return report;
  }
  const offline = options.offline ?? process.env.GALAXY_OFFLINE === '1';
  const deps = {
    probeMedia,
    readTags,
    extractCover,
    generateThumbnails,
    retagAudio,
    sha256File,
    searchRecordings,
    fetchCoverBytes,
    ...(options.deps || {}),
  };
  const stableWait = options.stableWaitMs ?? 150;
  const threshold = autoThreshold(store);
  const files = walkInbox(folder);
  report.total = files.length;

  for (const filePath of files) {
    const originalName = path.basename(filePath);
    const baseItem = { file: path.relative(folder, filePath) || originalName, originalPath: filePath };
    try {
      const stat = fs.statSync(filePath);
      if (stat.size === 0) {
        report.skipped += 1;
        report.items.push({ ...baseItem, status: 'skipped', reason: 'zero_byte', message: 'Zero-byte file skipped.' });
        continue;
      }
      // Stable-file check: a file that is still being written waits for the next scan.
      if (stableWait > 0) {
        await new Promise((resolve) => setTimeout(resolve, stableWait));
        const again = fs.statSync(filePath);
        if (again.size !== stat.size) {
          report.skipped += 1;
          report.items.push({ ...baseItem, status: 'skipped', reason: 'still_writing', message: 'File is still being copied; it will be checked again.' });
          continue;
        }
      }

      const sourceHash = await deps.sha256File(filePath);
      const existing = store.findTrackByHash(sourceHash);
      if (existing) {
        report.duplicates += 1;
        report.items.push({ ...baseItem, status: 'duplicate', trackId: existing.id, message: 'Already in your library.' });
        continue;
      }

      let probe;
      try {
        probe = await deps.probeMedia(filePath);
      } catch (error) {
        report.failed += 1;
        report.items.push({ ...baseItem, status: 'failed', reason: 'corrupt', message: error.message || 'This file could not be read as audio.', recovery: 'The original file is untouched. Re-download or convert it, then drop it in the inbox again.' });
        continue;
      }

      const parsed = cleanFilename(originalName);
      const tags = deps.readTags(probe, originalName);
      let candidates = [];
      const preliminary = buildInboxSuggestion({ tags, parsed, hasCover: probe.hasCover, candidates: [], threshold });
      if (!offline && preliminary.confidence < 90 && preliminary.suggested.title) {
        try {
          candidates = await deps.searchRecordings({ title: preliminary.suggested.title, artist: preliminary.suggested.artist, album: preliminary.suggested.album });
        } catch {
          candidates = [];
        }
      }
      const suggestion = buildInboxSuggestion({ tags, parsed, hasCover: probe.hasCover, candidates, threshold });
      let fields = suggestion.suggested;
      if (!fields.artist) fields = { ...fields, artist: 'Unknown artist', albumArtist: 'Unknown artist' };
      if (!fields.albumArtist) fields.albumArtist = fields.artist;

      // Cover: embedded first, then the MusicBrainz front cover when auto-applied.
      let coverBody = null;
      const artifacts = [];
      try {
        if (probe.hasCover) {
          const extractedPath = path.join(store.tmpDir, `inbox-cover-${randomId()}.jpg`);
          artifacts.push(extractedPath);
          const ok = await deps.extractCover(filePath, extractedPath);
          if (ok) coverBody = { path: extractedPath, ext: 'jpg' };
        }
        if (!coverBody && suggestion.autoApplied && suggestion.match?.coverUrl) {
          const fetched = await deps.fetchCoverBytes(suggestion.match.coverUrl);
          if (fetched?.buffer?.length) {
            const coverExt = coverExtensionFor(fetched.contentType || 'image/jpeg');
            const coverTemp = path.join(store.tmpDir, `inbox-match-cover-${randomId()}.${coverExt}`);
            fs.writeFileSync(coverTemp, fetched.buffer);
            artifacts.push(coverTemp);
            coverBody = { path: coverTemp, ext: coverExt };
          }
        }
        if (!coverBody && suggestion.autoApplied) {
          suggestion.confidence = Math.max(0, suggestion.confidence - 5);
          suggestion.needsReview = suggestion.confidence < 90;
          suggestion.autoApplied = !suggestion.needsReview;
        }

        const item = {
          ...baseItem,
          status: 'imported',
          title: fields.title,
          artist: fields.artist,
          album: fields.album || null,
          albumArtist: fields.albumArtist,
          confidence: suggestion.confidence,
          needsReview: suggestion.needsReview,
          autoApplied: suggestion.autoApplied,
          reasons: suggestion.reasons,
        };

        if (dryRun) {
          report.copied += suggestion.needsReview ? 0 : 1;
          if (suggestion.needsReview) report.needsReview += 1;
          item.status = suggestion.needsReview ? 'would_import_review' : 'would_import';
          report.items.push(item);
          continue;
        }

        // Managed copy is built in staging first, then moved into the library.
        const convert = store.getSetting('convertToMp3', '0') === '1' && path.extname(filePath).toLowerCase() !== '.mp3';
        const sourceExt = path.extname(filePath).toLowerCase();
        const outExt = convert ? '.mp3' : sourceExt;
        const staged = path.join(store.tmpDir, `inbox-${randomId()}${outExt}`);
        artifacts.push(staged);

        const coverFile = coverBody ? `cover-inbox-${randomId(6)}.${coverBody.ext === 'jpeg' ? 'jpg' : coverBody.ext}` : null;
        let coverFinal = null;
        let thumbFile = null;
        if (coverBody) {
          coverFinal = path.join(store.coversDir, coverFile);
          fs.copyFileSync(coverBody.path, coverFinal);
          artifacts.push(coverFinal);
          const thumbs = await deps.generateThumbnails(coverFinal, store.thumbsDir, path.basename(coverFile, path.extname(coverFile)));
          thumbFile = thumbs.files.medium || null;
        }

        const tagsChanged =
          fields.title !== tags.title ||
          fields.artist !== (tags.artist || '') ||
          (fields.album || '') !== (tags.album || '') ||
          (fields.albumArtist || '') !== (tags.albumArtist || '') ||
          (fields.trackNumber ?? null) !== (tags.trackNumber ?? null) ||
          (fields.discNumber ?? null) !== (tags.discNumber ?? null) ||
          (fields.year ?? null) !== (tags.year ?? null) ||
          (fields.genre ?? null) !== (tags.genre ?? null);

        if (convert) {
          const { convertToMp3 } = await import('./tools.mjs');
          await convertToMp3(filePath, staged, fields, coverBody?.path || null);
        } else {
          fs.copyFileSync(filePath, staged);
          if (tagsChanged || (coverBody && outExt === '.mp3')) {
            const retagged = path.join(store.tmpDir, `inbox-retag-${randomId()}${outExt}`);
            artifacts.push(retagged);
            await deps.retagAudio(staged, retagged, fields, outExt === '.mp3' ? coverBody?.path || null : null, outExt);
            fs.renameSync(retagged, staged);
          }
        }
        let stagedProbe;
        try {
          stagedProbe = await deps.probeMedia(staged);
        } catch (error) {
          throw Object.assign(new Error('The staged copy did not pass verification.'), { code: 'stage_verify_failed' });
        }
        if (stagedProbe.durationMs <= 0) throw Object.assign(new Error('The staged copy did not pass verification.'), { code: 'stage_verify_failed' });

        const destinationDir = path.join(store.libraryDir, artistFolder(fields.albumArtist || fields.artist, fields.album));
        const numberPrefix = fields.trackNumber ? `${String(fields.trackNumber).padStart(2, '0')} - ` : '';
        const baseName = `${numberPrefix}${safeSegment(fields.title, 'Untitled track', 78)}`;
        let destination = path.join(destinationDir, `${baseName}${outExt}`);
        if (fs.existsSync(destination)) destination = path.join(destinationDir, `${baseName} - ${sourceHash.slice(0, 5)}${outExt}`);
        let counter = 2;
        while (fs.existsSync(destination)) {
          destination = path.join(destinationDir, `${baseName} - ${sourceHash.slice(0, 5)}-${counter}${outExt}`);
          counter += 1;
        }
        const managedHash = await deps.sha256File(staged);
        const managedDuplicate = store.findTrackByHash(managedHash);
        if (managedDuplicate) {
          report.duplicates += 1;
          report.items.push({ ...baseItem, status: 'duplicate', trackId: managedDuplicate.id, message: 'Already in your library.' });
          continue;
        }

        moveFileSync(staged, destination);
        const finalSize = fs.statSync(destination).size;

        const possibleDuplicate = store.findPossibleDuplicate({ title: fields.title, artist: fields.artist, durationMs: probe.durationMs, excludeFileHash: managedHash });

        let trackId;
        try {
          trackId = store.transaction(() => {
            const artistId = store.getOrCreateArtist(fields.artist);
            const albumArtistId = store.getOrCreateArtist(fields.albumArtist || fields.artist);
            const albumId = fields.album ? store.getOrCreateAlbum(fields.album, albumArtistId, fields.year, fields.discNumber && fields.discNumber > 1 ? null : null) : null;
            const newId = store.insertTrack({
              title: fields.title,
              artistId,
              albumId,
              albumArtist: fields.albumArtist || fields.artist,
              trackNumber: fields.trackNumber,
              discNumber: fields.discNumber,
              year: fields.year,
              genre: fields.genre,
              durationMs: probe.durationMs,
              filePath: destination,
              fileHash: managedHash,
              sourceHash,
              format: outExt.replace(/^\./, ''),
              bitrate: convert ? 190000 : stagedProbe.bitrate || probe.bitrate,
              sampleRate: stagedProbe.sampleRate || probe.sampleRate,
              sizeBytes: finalSize,
              coverFile,
              thumbFile,
              metadataConfidence: suggestion.confidence,
              needsReview: suggestion.needsReview,
              sourceType: 'local',
              originalName,
              originalPath: filePath,
              inboxSource: filePath,
            });
            if (possibleDuplicate) {
              store.createReview({
                trackId: newId,
                kind: 'duplicate',
                confidence: 50,
                current: { title: fields.title, artist: fields.artist },
                candidate: {},
                candidates: [{ note: `Possible duplicate of “${possibleDuplicate.title}” by ${possibleDuplicate.artist}` }],
              });
            } else if (suggestion.needsReview) {
              store.createReview({
                trackId: newId,
                kind: 'import',
                confidence: suggestion.confidence,
                current: {
                  title: tags.embedded.title ? tags.title : '',
                  artist: tags.embedded.artist ? tags.artist : '',
                  album: tags.album || '',
                  albumArtist: tags.albumArtist || '',
                  trackNumber: tags.trackNumber ?? null,
                  discNumber: tags.discNumber ?? null,
                  year: tags.year ?? null,
                  genre: tags.genre ?? null,
                },
                candidate: {
                  title: fields.title,
                  artist: fields.artist,
                  album: fields.album || null,
                  albumArtist: fields.albumArtist || fields.artist,
                  trackNumber: fields.trackNumber ?? null,
                  discNumber: fields.discNumber ?? null,
                  year: fields.year ?? null,
                  genre: fields.genre ?? null,
                },
                candidates: suggestion.match ? candidates.slice(0, 5) : [],
              });
            } else if (suggestion.autoApplied) {
              const applied = store.createReview({
                trackId: newId,
                kind: 'import',
                confidence: suggestion.confidence,
                current: {},
                candidate: {
                  title: fields.title,
                  artist: fields.artist,
                  album: fields.album || null,
                  albumArtist: fields.albumArtist || fields.artist,
                  year: fields.year ?? null,
                },
                candidates: candidates.slice(0, 5),
              });
              store.resolveReview(applied.id, 'accepted', fields);
            }
            return newId;
          });
        } catch (error) {
          safeUnlink(destination);
          safeUnlink(coverFinal);
          throw error;
        }
        // Staged file was moved; keep artifacts list accurate.
        const stagedIndex = artifacts.indexOf(staged);
        if (stagedIndex >= 0) artifacts.splice(stagedIndex, 1);
        const coverIndex = artifacts.indexOf(coverFinal);
        if (coverIndex >= 0) artifacts.splice(coverIndex, 1);

        // Embedded lyric tags and .lrc sidecars are stored right away. No network call here.
        try {
          await collectLyrics(store, trackId, { offline: true });
        } catch {
          // Lyrics are optional; an inbox copy never fails because of them.
        }
        await enrichReplayGain(store, trackId, destination, stagedProbe || probe, {});

        report.copied += 1;
        if (suggestion.needsReview) report.needsReview += 1;
        item.trackId = trackId;
        item.possibleDuplicate = Boolean(possibleDuplicate);
        report.items.push(item);
      } finally {
        // Only staging artifacts are removed. The inbox source file is never touched.
        for (const artifact of artifacts) safeUnlink(artifact);
      }
    } catch (error) {
      report.failed += 1;
      report.items.push({
        ...baseItem,
        status: 'failed',
        reason: error.code || 'import_failed',
        message: error.message || 'This file could not be imported.',
        recovery: 'The original file in the inbox is untouched. Fix or replace it, then scan again.',
      });
    }
  }
  store.touchWatchedFolder(folder);
  return report;
}

/**
 * Watches the inbox folder with a debounce and stable-file checks. Off unless
 * the user turns it on in Settings.
 */
export class InboxWatcher {
  constructor(store, options = {}) {
    this.store = store;
    this.options = options;
    this.watcher = null;
    this.timer = null;
    this.running = false;
    this.again = false;
    this.lastReport = null;
    this.lastError = null;
    this.dir = null;
  }

  get active() {
    return Boolean(this.watcher);
  }

  status() {
    return {
      enabled: this.store.getSetting('inboxWatcher', '0') === '1',
      active: this.active,
      folder: this.store.inboxDir,
      lastScanAt: this.lastReport?.scannedAt || null,
      lastError: this.lastError,
      lastSummary: this.lastReport
        ? {
            total: this.lastReport.total,
            copied: this.lastReport.copied,
            duplicates: this.lastReport.duplicates,
            needsReview: this.lastReport.needsReview,
            failed: this.lastReport.failed,
            skipped: this.lastReport.skipped,
          }
        : null,
    };
  }

  /** Lets the HTTP scan route record its report for /api/inbox/status. */
  rememberReport(report) {
    this.lastReport = report;
    this.lastError = null;
  }

  start() {
    this.stop();
    if (this.store.getSetting('inboxWatcher', '0') !== '1') return;
    const dir = this.store.inboxDir;
    try {
      fs.mkdirSync(dir, { recursive: true });
      this.dir = dir;
      this.store.upsertWatchedFolder(dir, 'inbox', true);
      this.watcher = fs.watch(dir, { recursive: true }, () => this.schedule(600));
      this.watcher.on('error', (error) => {
        this.lastError = error.message;
      });
      this.schedule(150);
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

  schedule(delay = 500) {
    if (!this.watcher) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runScan().catch((error) => {
        this.lastError = error.message;
      });
    }, delay);
  }

  async runScan() {
    if (this.running) {
      this.again = true;
      return this.lastReport;
    }
    this.running = true;
    try {
      const report = await scanInbox(this.store, { folder: this.dir || this.store.inboxDir, offline: this.options.offline });
      this.lastReport = report;
      this.lastError = null;
      if (this.options.onScan) this.options.onScan(report);
      return report;
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(500);
      }
    }
  }
}
