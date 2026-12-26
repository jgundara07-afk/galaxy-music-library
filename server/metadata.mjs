import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.mjs';
import { moveFileSync, safeUnlink } from './fsUtil.mjs';
import { parsePositiveInt, parseYear } from './text.mjs';
import { randomId, retagMp3, sha256File } from './tools.mjs';

const MAX_COVER_BYTES = 8 * 1024 * 1024;

function detectImage(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export function decodeCoverInput(cover) {
  if (!cover || typeof cover !== 'object') {
    throw new AppError('invalid_cover', 'That cover image could not be read.', {
      recovery: 'Choose a JPG, PNG, or WebP image under 8 MB.',
    });
  }
  let base64 = String(cover.dataBase64 || '');
  const dataUrl = base64.match(/^data:([^;]+);base64,(.*)$/s);
  if (dataUrl) base64 = dataUrl[2];
  base64 = base64.replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new AppError('invalid_cover', 'That cover image could not be read.', {
      recovery: 'Choose a JPG, PNG, or WebP image under 8 MB.',
    });
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length > MAX_COVER_BYTES) {
    throw new AppError('cover_too_large', 'That cover image is larger than 8 MB.', {
      recovery: 'Choose a smaller JPG, PNG, or WebP image, then try again.',
    });
  }
  const ext = detectImage(buffer);
  if (!ext) {
    throw new AppError('invalid_cover', 'That file is not a JPG, PNG, or WebP image.', {
      recovery: 'Choose a JPG, PNG, or WebP image, then try again.',
    });
  }
  return { buffer, ext };
}

export function validateMetadataInput(payload) {
  const title = String(payload.title ?? '').trim();
  const artist = String(payload.artist ?? '').trim();
  const album = String(payload.album ?? '').trim();
  if (!title) {
    throw new AppError('invalid_title', 'Add a title before saving.', { recovery: 'Type the track title, then save again.' });
  }
  if (title.length > 200) {
    throw new AppError('invalid_title', 'That title is too long.', { recovery: 'Keep the title under 200 characters.' });
  }
  if (!artist) {
    throw new AppError('invalid_artist', 'Add an artist before saving.', { recovery: 'Type the artist name, then save again.' });
  }
  if (artist.length > 160) {
    throw new AppError('invalid_artist', 'That artist name is too long.', { recovery: 'Keep the artist name under 160 characters.' });
  }
  if (album.length > 200) {
    throw new AppError('invalid_album', 'That album name is too long.', { recovery: 'Keep the album name under 200 characters.' });
  }
  let trackNumber = payload.trackNumber;
  if (typeof trackNumber === 'string') trackNumber = parsePositiveInt(trackNumber);
  if (trackNumber !== null && trackNumber !== undefined) {
    trackNumber = Number(trackNumber);
    if (!Number.isInteger(trackNumber) || trackNumber < 1 || trackNumber > 999) {
      throw new AppError('invalid_track_number', 'Track number must be a whole number between 1 and 999.', {
        recovery: 'Enter a track number like 1 or leave it blank.',
      });
    }
  } else {
    trackNumber = null;
  }
  let year = payload.year;
  if (typeof year === 'string') year = parseYear(year);
  if (year === '' || year === undefined) year = null;
  if (year !== null) {
    year = Number(year);
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      throw new AppError('invalid_year', 'Year must be between 1900 and 2100.', {
        recovery: 'Enter a four-digit year like 2024 or leave it blank.',
      });
    }
  }
  const genre = payload.genre ? String(payload.genre).trim().slice(0, 80) : null;
  return {
    title,
    artist,
    album: album || null,
    trackNumber,
    discNumber: null, // filled from existing below
    year,
    genre,
  };
}

export async function saveTrackMetadata(store, trackId, payload, deps = {}) {
  const retag = deps.retagMp3 || retagMp3;
  const hashFile = deps.sha256File || sha256File;
  const existing = store.getTrackFile(trackId);
  if (!existing) {
    throw new AppError('track_not_found', 'That track is no longer in your library.', {
      status: 404,
      recovery: 'Go back to the library and choose another track.',
    });
  }
  const fields = validateMetadataInput(payload);
  fields.discNumber = existing.disc_number ?? null;

  let newCoverBuffer = null;
  let newCoverFile = null;
  let newCoverPath = null;
  let coverFileField = undefined;
  if (payload.removeCover === true && !payload.cover) {
    coverFileField = null;
  } else if (payload.cover) {
    const decoded = decodeCoverInput(payload.cover);
    newCoverBuffer = decoded.buffer;
    newCoverFile = `cover-edit-${randomId(8)}.${decoded.ext}`;
    newCoverPath = path.join(store.coversDir, newCoverFile);
  }

  const removeCover = payload.removeCover === true && !payload.cover;
  let coverForTags;
  if (newCoverPath) coverForTags = newCoverPath;
  else if (!removeCover && existing.cover_file) {
    const previous = path.join(store.coversDir, existing.cover_file);
    coverForTags = fs.existsSync(previous) ? previous : null;
  } else {
    coverForTags = null;
  }

  const isMp3 = path.extname(existing.file_path).toLowerCase() === '.mp3';
  let tempOutput = null;
  let backupPath = null;
  let newManagedHash = null;
  let newSize = null;
  let movedToOriginal = false;

  try {
    if (newCoverBuffer) fs.writeFileSync(newCoverPath, newCoverBuffer);

    if (isMp3) {
      tempOutput = path.join(store.tmpDir, `metadata-${randomId()}.mp3`);
      const tags = {
        title: fields.title,
        artist: fields.artist,
        album: fields.album,
        albumArtist: fields.artist,
        trackNumber: fields.trackNumber,
        discNumber: fields.discNumber,
        year: fields.year,
        genre: fields.genre,
      };
      await retag(existing.file_path, tempOutput, tags, coverForTags);
      newManagedHash = await hashFile(tempOutput);
      newSize = fs.statSync(tempOutput).size;
      backupPath = `${existing.file_path}.galaxy-backup-${randomId(4)}`;
      moveFileSync(existing.file_path, backupPath);
      try {
        moveFileSync(tempOutput, existing.file_path);
        movedToOriginal = true;
      } catch (error) {
        moveFileSync(backupPath, existing.file_path);
        backupPath = null;
        throw error;
      }
    }

    const update = {
      title: fields.title,
      artist: fields.artist,
      album: fields.album || '',
      trackNumber: fields.trackNumber,
      year: fields.year,
      genre: fields.genre,
      confidence: 100,
      needsReview: false,
    };
    if (coverFileField !== undefined) update.coverFile = coverFileField;
    else if (newCoverFile) update.coverFile = newCoverFile;

    try {
      store.updateTrackMetadata(trackId, update);
      if (isMp3 && newManagedHash) {
        store.updateTrackAfterRetag(trackId, { fileHash: newManagedHash, sizeBytes: newSize, bitrate: null });
      }
    } catch (error) {
      if (movedToOriginal && backupPath && fs.existsSync(backupPath)) {
        safeUnlink(existing.file_path);
        moveFileSync(backupPath, existing.file_path);
        backupPath = null;
      }
      throw error;
    }
  } catch (error) {
    if (tempOutput) safeUnlink(tempOutput);
    if (newCoverPath) safeUnlink(newCoverPath);
    throw error;
  } finally {
    if (backupPath) safeUnlink(backupPath);
  }

  if ((newCoverFile || coverFileField === null) && existing.cover_file && existing.cover_file !== newCoverFile) {
    if (!store.isCoverReferenced(existing.cover_file)) {
      safeUnlink(path.join(store.coversDir, existing.cover_file));
    }
  }

  return store.getTrack(trackId);
}
