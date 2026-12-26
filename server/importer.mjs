import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.mjs';
import { artistFolder } from './db.mjs';
import { moveFileSync, safeUnlink } from './fsUtil.mjs';
import { assertImportPermission, validateYouTubeLink } from './links.mjs';
import { coverExtensionFor, fetchCoverBytes, searchRecordings } from './musicbrainz.mjs';
import { safeSegment } from './text.mjs';
import { collectLyrics } from './lyrics.mjs';
import { enrichReplayGain } from './replaygain.mjs';
import {
  AUDIO_EXTENSIONS,
  convertToMp3,
  downloadWithYtDlp,
  embeddedConfidence,
  extractCover,
  generateThumbnails,
  probeMedia,
  randomId,
  readTags,
  retagAudio,
  retagMp3,
  sha256File,
} from './tools.mjs';

function failedResult(error, extra = {}) {
  if (error instanceof AppError) {
    return {
      status: 'failed',
      error: { code: error.code, message: error.message, recovery: error.recovery || 'Try again.', ...(error.detail ? { detail: String(error.detail).slice(0, 500) } : {}) },
      ...extra,
    };
  }
  return {
    status: 'failed',
    error: {
      code: 'import_failed',
      message: 'This item could not be imported.',
      recovery: 'Try again. Nothing was added for this item.',
      ...(error?.message ? { detail: String(error.message).slice(0, 500) } : {}),
    },
    ...extra,
  };
}

export class Importer {
  constructor(store, overrides = {}) {
    this.store = store;
    this.deps = {
      probeMedia,
      readTags,
      embeddedConfidence,
      extractCover,
      convertToMp3,
      retagMp3,
      retagAudio,
      generateThumbnails,
      downloadWithYtDlp,
      searchRecordings,
      fetchCoverBytes,
      sha256File,
      ...overrides,
    };
  }

  async #ingest(importId, sourcePath, { originalName, sourceType = 'local', sourceUrl = null }) {
    const displayName = originalName || path.basename(sourcePath);
    const ext = (path.extname(displayName) || path.extname(sourcePath)).toLowerCase();
    const tempArtifacts = [];
    let finalTarget = null;
    let coverFinal = null;
    let committed = false;

    try {
      if (!AUDIO_EXTENSIONS.has(ext)) {
        throw new AppError('unsupported_format', 'This file type is not supported.', {
          recovery: 'Choose an MP3, M4A, FLAC, WAV, OGG, OPUS, WMA, or AIFF file. Nothing was added for this file.',
        });
      }
      const originalHash = await this.deps.sha256File(sourcePath);
      const existingDuplicate = this.store.findTrackByHash(originalHash);
      if (existingDuplicate) {
        return { status: 'duplicate', existingTrack: existingDuplicate, originalName: displayName };
      }

      const probe = await this.deps.probeMedia(sourcePath);
      const localTags = this.deps.readTags(probe, displayName);

      let coverBody = null;
      if (probe.hasCover) {
        const extractedPath = path.join(this.store.tmpDir, `cover-${randomId()}.jpg`);
        tempArtifacts.push(extractedPath);
        const extracted = await this.deps.extractCover(sourcePath, extractedPath);
        if (extracted) coverBody = { path: extractedPath, ext: 'jpg' };
      }

      const localConfidence = this.deps.embeddedConfidence(localTags, Boolean(coverBody));
      let fields = { ...localTags };
      let confidence = localConfidence;
      let autoFixed = false;
      let needsReview = localConfidence < 90;
      const threshold = Number(this.store.getSetting('autoFixThreshold', '90')) || 90;

      if (localConfidence < 90 && localTags.title) {
        const candidates = await this.deps.searchRecordings({
          title: localTags.title,
          artist: localTags.artist,
          album: localTags.album,
        });
        const top = Array.isArray(candidates) ? candidates[0] : null;
        if (top && top.score > threshold) {
          autoFixed = true;
          confidence = top.score;
          needsReview = confidence < 90;
          fields = {
            title: top.title || localTags.title,
            artist: top.artist || localTags.artist || 'Unknown artist',
            album: top.album || localTags.album || null,
            albumArtist: top.artist || localTags.albumArtist || localTags.artist || 'Unknown artist',
            trackNumber: localTags.trackNumber,
            discNumber: localTags.discNumber,
            year: top.year || localTags.year,
            genre: localTags.genre,
          };
          if (top.coverUrl) {
            const downloaded = await this.deps.fetchCoverBytes(top.coverUrl);
            if (downloaded?.buffer?.length) {
              const coverExt = coverExtensionFor(downloaded.contentType || 'image/jpeg');
              const coverTemp = path.join(this.store.tmpDir, `matched-cover-${randomId()}.${coverExt}`);
              fs.writeFileSync(coverTemp, downloaded.buffer);
              tempArtifacts.push(coverTemp);
              coverBody = { path: coverTemp, ext: coverExt };
            }
          }
        } else if (top) {
          // A weak match is never applied automatically; the editor can still show it.
          needsReview = true;
        }
      }

      const finalTags = {
        title: fields.title || 'Untitled track',
        artist: String(fields.artist || '').trim() || 'Unknown artist',
        album: String(fields.album || '').trim() || null,
        albumArtist: String(fields.albumArtist || fields.artist || '').trim() || 'Unknown artist',
        trackNumber: fields.trackNumber ?? null,
        discNumber: fields.discNumber ?? null,
        year: fields.year ?? null,
        genre: fields.genre ?? null,
      };

      // Original formats are preserved by default. Converting a lossless file to MP3
      // is an explicit setting choice and never happens silently.
      const convertEnabled = this.store.getSetting('convertToMp3', '0') === '1';
      const convert = convertEnabled && ext !== '.mp3';
      const outExt = convert ? '.mp3' : ext;
      const destinationDir = path.join(this.store.libraryDir, artistFolder(finalTags.artist, finalTags.album));
      const numberPrefix = finalTags.trackNumber ? `${String(finalTags.trackNumber).padStart(2, '0')} - ` : '';
      const baseName = `${numberPrefix}${safeSegment(finalTags.title, 'Untitled track', 78)}`;
      let destination = path.join(destinationDir, `${baseName}${outExt}`);
      if (fs.existsSync(destination)) {
        destination = path.join(destinationDir, `${baseName} - ${originalHash.slice(0, 5)}${outExt}`);
      }
      let counter = 2;
      while (fs.existsSync(destination)) {
        destination = path.join(destinationDir, `${baseName} - ${originalHash.slice(0, 5)}-${counter}${outExt}`);
        counter += 1;
      }

      let workingPath = path.join(this.store.tmpDir, `stage-${randomId()}${outExt}`);
      tempArtifacts.push(workingPath);
      const coverForTags = coverBody?.path || null;

      if (convert) {
        await this.deps.convertToMp3(sourcePath, workingPath, finalTags, coverForTags);
      } else {
        fs.copyFileSync(sourcePath, workingPath);
        if (autoFixed) {
          // Tags from a strong match are written to the staged managed copy only.
          const retagged = path.join(this.store.tmpDir, `retag-${randomId()}${outExt}`);
          tempArtifacts.push(retagged);
          try {
            await this.deps.retagAudio(workingPath, retagged, finalTags, outExt === '.mp3' ? coverForTags : null, outExt);
            workingPath = retagged;
          } catch {
            // Keep the original embedded tags if this format cannot be rewritten.
            safeUnlink(retagged);
          }
        }
      }

      const managedHash = await this.deps.sha256File(workingPath);
      const managedDuplicate = this.store.findTrackByHash(managedHash);
      if (managedDuplicate) {
        return { status: 'duplicate', existingTrack: managedDuplicate, originalName: displayName };
      }

      let coverFile = null;
      let thumbFile = null;
      if (coverBody) {
        const coverExt = coverBody.ext === 'jpeg' ? 'jpg' : coverBody.ext;
        coverFile = `cover-${originalHash.slice(0, 12)}-${randomId(4)}.${coverExt}`;
        coverFinal = path.join(this.store.coversDir, coverFile);
        fs.copyFileSync(coverBody.path, coverFinal);
        try {
          const thumbs = await this.deps.generateThumbnails(coverFinal, this.store.thumbsDir, path.basename(coverFile, path.extname(coverFile)));
          thumbFile = thumbs.files.medium || null;
        } catch {
          thumbFile = null;
        }
      }

      moveFileSync(workingPath, destination);
      finalTarget = destination;

      const finalSize = fs.statSync(destination).size;
      let insertedId;
      try {
        insertedId = this.store.transaction(() => {
          const artistId = this.store.getOrCreateArtist(finalTags.artist);
          // Albums group by album artist, so compilations and featured artists stay one album.
          const albumArtistName = finalTags.albumArtist || finalTags.artist;
          const albumArtistId = this.store.getOrCreateArtist(albumArtistName);
          const albumId = this.store.getOrCreateAlbum(finalTags.album, albumArtistId, finalTags.year);
          return this.store.insertTrack({
            title: finalTags.title,
            artistId,
            albumId,
            albumArtist: albumArtistName,
            trackNumber: finalTags.trackNumber,
            discNumber: finalTags.discNumber,
            year: finalTags.year,
            genre: finalTags.genre,
            durationMs: probe.durationMs,
            filePath: destination,
            fileHash: managedHash,
            sourceHash: originalHash,
            format: outExt.replace(/^\./, ''),
            bitrate: convert ? 190000 : probe.bitrate,
            sampleRate: probe.sampleRate,
            sizeBytes: finalSize,
            coverFile,
            thumbFile,
            metadataConfidence: confidence,
            needsReview,
            sourceType,
            sourceUrl,
            originalName: displayName,
            originalPath: sourceType === 'local' ? sourcePath : null,
          });
        });
      } catch (error) {
        safeUnlink(destination);
        finalTarget = null;
        safeUnlink(coverFinal);
        coverFinal = null;
        throw error;
      }

      committed = true;
      // Embedded lyric tags and .lrc sidecars are stored right away. No network call here.
      try {
        await collectLyrics(this.store, insertedId, { offline: true });
      } catch {
        // Lyrics are optional; an import never fails because of them.
      }
      // ReplayGain tag or a volumedetect estimate, cached on the track row.
      await enrichReplayGain(this.store, insertedId, destination, probe, this.deps);
      return {
        status: 'imported',
        track: this.store.getTrack(insertedId),
        autoFixed,
        confidence,
      };
    } finally {
      for (const artifact of tempArtifacts) safeUnlink(artifact);
      if (!committed) {
        safeUnlink(finalTarget);
        safeUnlink(coverFinal);
      }
    }
  }

  #recordOutcome(importId, result) {
    if (!importId || !this.store.getImport(importId)) return;
    this.store.recordImportOutcome(importId, {
      status: result.status,
      needsReview: Boolean(result.track?.needsReview),
    });
  }

  async importLocal(importId, sourcePath, { originalName = null, temporary = false } = {}) {
    let result;
    try {
      const displayName = originalName || path.basename(sourcePath);
      result = await this.#ingest(importId, sourcePath, { originalName: displayName, sourceType: 'local' });
    } catch (error) {
      result = failedResult(error, { originalName: originalName || path.basename(sourcePath) });
    } finally {
      if (temporary) safeUnlink(sourcePath);
    }
    this.#recordOutcome(importId, result);
    return result;
  }

  /** Imports an audio file produced by the playlist import job (sourceType youtube). */
  async importPlaylistEntry(importId, sourcePath, { sourceUrl, originalName = 'YouTube audio.mp3', temporary = false } = {}) {
    let result;
    try {
      result = await this.#ingest(importId, sourcePath, {
        originalName,
        sourceType: 'youtube',
        sourceUrl,
      });
    } catch (error) {
      result = failedResult(error, { sourceUrl });
    } finally {
      if (temporary) safeUnlink(sourcePath);
    }
    this.#recordOutcome(importId, result);
    return { ...result, sourceUrl };
  }

  async importLink(importId, rawUrl, confirmed) {
    // These checks happen before anything is downloaded or counted.
    assertImportPermission(confirmed);
    const { canonicalUrl } = validateYouTubeLink(rawUrl);
    const outputBase = path.join(this.store.tmpDir, `yt-${randomId()}`);
    let downloaded = null;
    let result;
    try {
      downloaded = await this.deps.downloadWithYtDlp(canonicalUrl, outputBase);
      result = await this.#ingest(importId, downloaded, {
        originalName: 'YouTube audio.mp3',
        sourceType: 'youtube',
        sourceUrl: canonicalUrl,
      });
    } catch (error) {
      result = failedResult(error, { sourceUrl: canonicalUrl });
    } finally {
      if (downloaded) safeUnlink(downloaded);
    }
    this.#recordOutcome(importId, result);
    return { ...result, sourceUrl: canonicalUrl };
  }
}
