import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.mjs';
import { validateYouTubePlaylistLink } from './links.mjs';
import { addSearchWishlist, classifyRights } from './searchAdd.mjs';
import { safeUnlink } from './fsUtil.mjs';
import { downloadWithYtDlp, readYouTubePlaylistWithYtDlp } from './tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB_PATH = path.join(ROOT, 'fixtures', 'youtube-playlist-stub.json');
const JOB_KEY = 'youtubePlaylistJob';
const FIXTURE_LABEL = 'Fixture playlist stub (not live YouTube data)';

export const PLAYLIST_SOURCE_CEILING = {
  state: 'lossy_source_ceiling',
  label: 'Lossy Source Ceiling',
  permanent: true,
  flacUpgradeClaimed: false,
  text: 'YouTube audio is lossy. The lossy source ceiling is permanent, and no FLAC upgrade is claimed for a YouTube source.',
};

const THUMB_COLORS = [
  ['#2a1a4a', '#7b2d8e', '#f4f0ff'],
  ['#0b2b33', '#14b8a6', '#f1fbfb'],
  ['#3a1f2b', '#db2777', '#fdf2f8'],
  ['#24321c', '#65a30d', '#f7fee7'],
  ['#2b2414', '#d97706', '#fffbeb'],
  ['#1b1f3a', '#6366f1', '#eef2ff'],
  ['#3a1a1a', '#ef4444', '#fef2f2'],
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

function fixtureThumbnail(entry, index) {
  const [bg, accent, ink] = THUMB_COLORS[index % THUMB_COLORS.length];
  const label = String(entry.channel || 'Fixture').slice(0, 22).replace(/[<>&"]/g, '');
  const title = String(entry.title || 'Fixture').slice(0, 28).replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${accent}"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><circle cx="258" cy="38" r="52" fill="${ink}" opacity="0.16"/><circle cx="60" cy="156" r="70" fill="${ink}" opacity="0.10"/><rect x="0" y="112" width="320" height="68" fill="rgba(7,11,18,0.45)"/><text x="16" y="137" fill="${ink}" font-family="Inter,Arial,sans-serif" font-size="16" font-weight="700">${title}</text><text x="16" y="160" fill="${ink}" font-family="monospace" font-size="11" opacity="0.86">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function readStub() {
  return JSON.parse(fs.readFileSync(STUB_PATH, 'utf8'));
}

function trackVideoId(track) {
  const url = String(track?.sourceUrl || track?.source_url || '');
  const watch = /[?&]v=([A-Za-z0-9_-]{11})/.exec(url);
  if (watch) return watch[1];
  const short = /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(url);
  return short ? short[1] : null;
}

function findTrackByVideoId(store, videoId) {
  return store.listTracks().find((track) => trackVideoId(track) === videoId) || null;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function uniquePlaylistName(store, preferred) {
  const base = String(preferred || 'YouTube playlist').trim().slice(0, 64) || 'YouTube playlist';
  const names = new Set(store.listPlaylists().map((playlist) => playlist.name));
  if (!names.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base} (${i})`.slice(0, 80);
    if (!names.has(candidate)) return candidate;
  }
  return `${base} ${Date.now()}`.slice(0, 80);
}

/**
 * Creates the local YouTube playlist import service (Slice 6 item 7).
 *
 * The proof path uses the generated fixture stub only. Fixture entries point at
 * generated tone fixtures; no real YouTube audio, thumbnails or lyric text is
 * fetched or stored. In fixture mode the service never calls yt-dlp.
 */
export function createYouTubePlaylistService(store, importer, options = {}) {
  const fixtureMode = options.fixture !== undefined ? Boolean(options.fixture) : process.env.GALAXY_OFFLINE === '1';
  const delayMs = Math.max(0, Number(options.downloadDelayMs ?? (fixtureMode ? 120 : 0)) || 0);
  const deps = {
    expand: options.expandPlaylist || (async (canonicalUrl, playlistId) => {
      if (fixtureMode) {
        const stub = readStub();
        return {
          title: stub.title,
          channel: stub.channel,
          sourceUrl: canonicalUrl,
          fixture: true,
          fixtureLabel: FIXTURE_LABEL,
          entries: stub.entries.map((entry) => ({ ...entry })),
        };
      }
      const expanded = await readYouTubePlaylistWithYtDlp(canonicalUrl);
      return { ...expanded, sourceUrl: canonicalUrl, fixture: false, fixtureLabel: null };
    }),
    download: options.downloadEntry || (async (entry, context) => {
      if (!fixtureMode) {
        const outputBase = path.join(store.tmpDir, `ytpl-${entry.videoId}-${crypto.randomBytes(4).toString('hex')}`);
        return downloadWithYtDlp(`https://www.youtube.com/watch?v=${entry.videoId}`, outputBase);
      }
      const stub = readStub().entries.find((candidate) => candidate.videoId === entry.videoId);
      const steps = Math.max(1, Math.ceil(delayMs / 20));
      for (let step = 0; step < steps; step += 1) {
        while (context.isPaused() && !context.isCancelled()) await sleep(20);
        if (context.isCancelled()) {
          throw new AppError('playlist_cancelled', 'The playlist import was cancelled.', { status: 409 });
        }
        if (delayMs > 0) await sleep(20);
      }
      if (context.isCancelled()) {
        throw new AppError('playlist_cancelled', 'The playlist import was cancelled.', { status: 409 });
      }
      if (stub?.fail) {
        throw new AppError('download_failed', 'Fixture entry failed to download.', {
          recovery: 'Nothing was added for this entry. Try it again later or pick another entry.',
          detail: 'Fixture stub failure (not a live YouTube error).',
        });
      }
      if (!stub?.audioFile) {
        throw new AppError('download_failed', 'This entry has no fixture audio.', { recovery: 'Nothing was added for this entry.' });
      }
      const source = path.join(ROOT, stub.audioFile);
      if (!fs.existsSync(source)) {
        throw new AppError('download_failed', 'The fixture audio file is missing.', { recovery: 'Nothing was added for this entry.' });
      }
      const dest = path.join(store.tmpDir, `ytpl-${entry.videoId}-${crypto.randomBytes(4).toString('hex')}.mp3`);
      fs.copyFileSync(source, dest);
      return dest;
    }),
    saveJob: (job) => store.setSetting(JOB_KEY, JSON.stringify(job)),
    loadJob: () => {
      try {
        const parsed = JSON.parse(store.getSetting(JOB_KEY, 'null'));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    },
  };

  let activeJob = null;

  function recount(job) {
    const selected = job.entries.filter((entry) => entry.selected);
    job.total = selected.length;
    job.imported = selected.filter((entry) => entry.status === 'imported').length;
    job.duplicateFingerprint = selected.filter((entry) => entry.status === 'duplicate_fingerprint').length;
    job.duplicateVideoId = selected.filter((entry) => entry.status === 'duplicate_video').length;
    job.failed = selected.filter((entry) => entry.status === 'failed').length;
    job.wishlisted = selected.filter((entry) => entry.status === 'wishlist').length;
    job.blocked = selected.filter((entry) => entry.status === 'blocked').length;
    job.cancelled = selected.filter((entry) => entry.status === 'cancelled').length;
    const resolved = new Set(['imported', 'duplicate_fingerprint', 'duplicate_video', 'failed', 'wishlist', 'blocked', 'cancelled']);
    job.processed = selected.filter((entry) => resolved.has(entry.status)).length;
    job.progressPercent = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;
    job.duplicates = job.duplicateFingerprint + job.duplicateVideoId;
    job.updatedAt = new Date().toISOString();
    return job;
  }

  function persist(job) {
    recount(job);
    deps.saveJob(job);
    return job;
  }

  async function expandPlaylist(rawUrl) {
    const { canonicalUrl, playlistId } = validateYouTubePlaylistLink(rawUrl);
    const expanded = await deps.expand(canonicalUrl, playlistId);
    const entries = (expanded.entries || []).map((raw, index) => {
      const videoId = String(raw.videoId || '').trim();
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        throw new AppError('playlist_bad_entry', 'One playlist entry has no usable video ID.', {
          recovery: 'Try expanding the playlist again. Nothing was downloaded.',
        });
      }
      const rights = classifyRights({ rightsEvidence: raw.rightsEvidence });
      const existing = findTrackByVideoId(store, videoId);
      const blocked = rights.state === 'blocked';
      const duplicate = Boolean(existing);
      const canDownload = rights.state === 'confirmed_free' && !duplicate;
      return {
        order: index + 1,
        videoId,
        title: String(raw.title || 'Untitled entry').slice(0, 200),
        channel: String(raw.channel || expanded.channel || 'YouTube').slice(0, 200),
        durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
        durationLabel: formatDuration(raw.durationMs),
        thumbnailUrl: raw.thumbnailUrl || fixtureThumbnail({ ...raw, channel: raw.channel || expanded.channel }, index),
        videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
        rightsState: rights.state,
        rightsLabel: rights.label,
        rightsNote: rights.note,
        rightsEvidence: rights.evidence,
        duplicateByVideoId: duplicate,
        duplicateTrackId: existing ? existing.id : null,
        duplicateLabel: existing ? `Already in your library as ${existing.title}` : null,
        canDownload,
        wishlistOnly: rights.state === 'unknown',
        blocked,
        selectable: !blocked && !duplicate,
        sourceCeiling: PLAYLIST_SOURCE_CEILING,
      };
    });
    const counts = {
      total: entries.length,
      confirmedFree: entries.filter((entry) => entry.rightsState === 'confirmed_free').length,
      unknown: entries.filter((entry) => entry.rightsState === 'unknown').length,
      blocked: entries.filter((entry) => entry.rightsState === 'blocked').length,
      alreadyInLibrary: entries.filter((entry) => entry.duplicateByVideoId).length,
    };
    return {
      canonicalUrl,
      playlistId,
      title: String(expanded.title || 'YouTube playlist').slice(0, 200),
      channel: String(expanded.channel || 'YouTube').slice(0, 200),
      count: entries.length,
      entries,
      counts,
      fixture: Boolean(expanded.fixture),
      fixtureLabel: expanded.fixtureLabel || null,
      sourceCeiling: PLAYLIST_SOURCE_CEILING,
      network: !expanded.fixture,
      message: expanded.fixture ? `${FIXTURE_LABEL}. No audio was downloaded in this preview.` : null,
    };
  }

  function currentJobSnapshot() {
    if (activeJob) return clone(activeJob);
    return deps.loadJob();
  }

  function getJob(id) {
    const job = currentJobSnapshot();
    if (!job) return null;
    if (id && job.id !== String(id)) return null;
    return job;
  }

  async function startJob(input = {}) {
    const request = input || {};
    const { canonicalUrl } = validateYouTubePlaylistLink(request.url);
    if (activeJob && ['running', 'paused'].includes(activeJob.status)) {
      throw new AppError('playlist_job_active', 'Another playlist import is still running.', {
        status: 409,
        recovery: 'Wait for it to finish, or cancel it, then start again.',
      });
    }
    const expanded = await deps.expand(canonicalUrl, '');
    const requested = new Set((Array.isArray(request.selectedVideoIds) ? request.selectedVideoIds : []).map(String));
    const entries = (expanded.entries || []).map((raw, index) => {
      const videoId = String(raw.videoId || '').trim();
      const rights = classifyRights({ rightsEvidence: raw.rightsEvidence });
      const existing = findTrackByVideoId(store, videoId);
      const selected = requested.has(videoId);
      const base = {
        order: index + 1,
        videoId,
        title: String(raw.title || 'Untitled entry').slice(0, 200),
        channel: String(raw.channel || expanded.channel || 'YouTube').slice(0, 200),
        durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
        durationLabel: formatDuration(raw.durationMs),
        thumbnailUrl: raw.thumbnailUrl || fixtureThumbnail({ ...raw, channel: raw.channel || expanded.channel }, index),
        videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
        rightsState: rights.state,
        rightsLabel: rights.label,
        rightsNote: rights.note,
        rightsEvidence: rights.evidence,
        selected,
        status: 'not_selected',
        message: selected ? null : 'Not selected. Skipped.',
        sourceCeiling: PLAYLIST_SOURCE_CEILING,
      };
      if (!selected) return base;
      if (rights.state === 'blocked') {
        return { ...base, status: 'blocked', message: 'Blocked for commercial download. Never downloaded.' };
      }
      if (rights.state === 'unknown') {
        let wishlistExisting = false;
        try {
          const added = addSearchWishlist(store, {
            title: base.title,
            artist: base.channel,
            album: 'YouTube playlist',
            source: expanded.fixture ? 'YouTube playlist (fixture)' : 'YouTube playlist',
            sourceUrl: base.videoUrl,
            rightsState: 'unknown',
            rightsEvidence: rights.evidence,
          });
          wishlistExisting = Boolean(added.alreadyAdded);
        } catch {
          // A wishlist failure must never start a download for unknown rights.
        }
        return {
          ...base,
          status: 'wishlist',
          wishlistOnly: true,
          wishlistExisting,
          message: 'Unknown rights: added to the wishlist only. No download started.',
        };
      }
      if (existing) {
        return {
          ...base,
          status: 'duplicate_video',
          trackId: existing.id,
          duplicateTrackId: existing.id,
          message: `Duplicate video ID: already in your library as ${existing.title}. Nothing was added twice.`,
        };
      }
      return { ...base, status: 'queued', message: 'Confirmed free. Waiting in the local queue.' };
    });

    if (!entries.some((entry) => entry.selected)) {
      throw new AppError('playlist_nothing_selected', 'Select at least one playlist entry first.', {
        status: 400,
        recovery: 'Tick one or more entries, or use Select all, then start the import.',
      });
    }

    const now = new Date().toISOString();
    const job = {
      id: `ytpl-${crypto.randomBytes(6).toString('hex')}`,
      playlistTitle: String(expanded.title || 'YouTube playlist').slice(0, 200),
      channel: String(expanded.channel || 'YouTube').slice(0, 200),
      sourceUrl: canonicalUrl,
      fixture: Boolean(expanded.fixture),
      fixtureLabel: expanded.fixtureLabel || null,
      status: 'running',
      paused: false,
      cancelRequested: false,
      total: 0,
      selectedCount: entries.filter((entry) => entry.selected).length,
      processed: 0,
      imported: 0,
      duplicates: 0,
      duplicateFingerprint: 0,
      duplicateVideoId: 0,
      failed: 0,
      wishlisted: 0,
      blocked: 0,
      cancelled: 0,
      progressPercent: 0,
      queueTotal: entries.filter((entry) => entry.status === 'queued').length,
      currentVideoId: null,
      playlistId: null,
      playlistName: null,
      playlistTrackIds: [],
      sourceCeiling: PLAYLIST_SOURCE_CEILING,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      entries,
    };
    recount(job);
    activeJob = job;
    persist(job);
    void runJob(job);
    return clone(job);
  }

  function finalize(job, status) {
    job.currentVideoId = null;
    job.status = status;
    job.paused = false;
    job.finishedAt = new Date().toISOString();
    if (job.imported > 0 && !job.playlistId) {
      try {
        const playlistName = uniquePlaylistName(
          store,
          `${job.playlistTitle} (${job.fixture ? 'Fixture YouTube' : 'YouTube'})`,
        );
        const partial = status === 'cancelled' ? ' Partial import: the job was cancelled, so only imported entries are included.' : '';
        const description = `From YouTube playlist ${job.sourceUrl}. ${job.fixture ? FIXTURE_LABEL + '. ' : ''}Source ceiling: lossy and permanent. No FLAC upgrade is claimed.${partial}`;
        const playlist = store.createPlaylist(playlistName, description);
        for (const entry of job.entries) {
          if (entry.selected && entry.trackId && ['imported', 'duplicate_fingerprint'].includes(entry.status)) {
            store.addTrackToPlaylist(playlist.id, entry.trackId);
          }
        }
        job.playlistId = playlist.id;
        job.playlistName = playlist.name;
        job.playlistTrackIds = store.getPlaylist(playlist.id)?.trackIds || [];
      } catch (error) {
        job.playlistError = error instanceof Error ? error.message : 'The playlist could not be created.';
      }
    }
    persist(job);
  }

  async function runJob(job) {
    for (const entry of job.entries) {
      if (entry.status !== 'queued') continue;
      while (job.paused && !job.cancelRequested) await sleep(20);
      if (job.cancelRequested) {
        entry.status = 'cancelled';
        entry.message = 'Cancelled before this entry started. Nothing was downloaded.';
        persist(job);
        continue;
      }
      job.currentVideoId = entry.videoId;
      entry.status = 'downloading';
      entry.message = 'Downloading and importing locally…';
      persist(job);
      let downloaded = null;
      try {
        downloaded = await deps.download(entry, {
          isPaused: () => job.paused,
          isCancelled: () => job.cancelRequested,
        });
        if (job.cancelRequested) {
          if (downloaded) safeUnlink(downloaded);
          entry.status = 'cancelled';
          entry.message = 'Cancelled during this entry. Nothing was added.';
          persist(job);
          continue;
        }
        entry.status = 'importing';
        entry.message = 'Reading tags and adding to your library…';
        persist(job);
        const result = await importer.importPlaylistEntry(null, downloaded, {
          sourceUrl: entry.videoUrl,
          originalName: 'YouTube audio.mp3',
          temporary: true,
        });
        downloaded = null;
        if (result.status === 'imported') {
          entry.status = 'imported';
          entry.trackId = result.track.id;
          entry.trackTitle = result.track.title;
          entry.trackArtist = result.track.artist;
          entry.sourceCeiling = PLAYLIST_SOURCE_CEILING;
          entry.message = `Imported as ${result.track.title}. Source ceiling: lossy and permanent. No FLAC upgrade is claimed.`;
        } else if (result.status === 'duplicate') {
          entry.status = 'duplicate_fingerprint';
          entry.trackId = result.existingTrack.id;
          entry.duplicateTrackId = result.existingTrack.id;
          entry.message = `Duplicate audio fingerprint of ${result.existingTrack.title}. Nothing was added twice.`;
        } else {
          entry.status = 'failed';
          entry.error = result.error || {
            code: 'import_failed',
            message: 'This entry could not be imported.',
            recovery: 'Nothing was added for this entry. Try again later.',
          };
          entry.message = `${entry.error.message} ${entry.error.recovery || ''}`.trim();
        }
      } catch (error) {
        if (downloaded) safeUnlink(downloaded);
        if (error?.code === 'playlist_cancelled' || job.cancelRequested) {
          entry.status = 'cancelled';
          entry.message = 'Cancelled during this entry. Nothing was added.';
        } else {
          entry.status = 'failed';
          entry.error = {
            code: error?.code || 'download_failed',
            message: error?.message || 'This entry could not be downloaded.',
            recovery: error?.recovery || 'Nothing was added for this entry. Try again later.',
          };
          entry.message = `${entry.error.message} ${entry.error.recovery || ''}`.trim();
        }
      }
      job.currentVideoId = null;
      persist(job);
    }
    // Any queued entries left after cancel are marked cancelled.
    for (const entry of job.entries) {
      if (entry.selected && entry.status === 'queued') {
        entry.status = job.cancelRequested ? 'cancelled' : 'failed';
        entry.message = job.cancelRequested ? 'Cancelled. Nothing was downloaded.' : 'The import stopped before this entry.';
      }
    }
    if (job.cancelRequested) finalize(job, 'cancelled');
    else if (job.failed > 0) finalize(job, 'completed_with_errors');
    else finalize(job, 'completed');
  }

  function pauseJob(id) {
    const job = activeJob;
    if (!job || (id && job.id !== String(id))) {
      throw new AppError('playlist_job_not_found', 'That playlist import was not found.', { status: 404, recovery: 'Start a new playlist import.' });
    }
    if (!['running', 'paused'].includes(job.status)) {
      throw new AppError('playlist_job_done', 'That playlist import has already finished.', { status: 409, recovery: 'Start a new playlist import.' });
    }
    job.paused = true;
    job.status = 'paused';
    persist(job);
    return clone(job);
  }

  function resumeJob(id) {
    const job = activeJob;
    if (!job || (id && job.id !== String(id))) {
      throw new AppError('playlist_job_not_found', 'That playlist import was not found.', { status: 404, recovery: 'Start a new playlist import.' });
    }
    if (job.status !== 'paused') {
      throw new AppError('playlist_job_not_paused', 'That playlist import is not paused.', { status: 409, recovery: 'Wait for it to finish, or cancel it.' });
    }
    job.paused = false;
    job.status = 'running';
    persist(job);
    return clone(job);
  }

  function cancelJob(id) {
    const job = activeJob;
    if (!job || (id && job.id !== String(id))) {
      throw new AppError('playlist_job_not_found', 'That playlist import was not found.', { status: 404, recovery: 'Start a new playlist import.' });
    }
    if (!['running', 'paused'].includes(job.status)) {
      throw new AppError('playlist_job_done', 'That playlist import has already finished.', { status: 409, recovery: 'Start a new playlist import.' });
    }
    job.cancelRequested = true;
    job.paused = false;
    if (job.status === 'paused') job.status = 'running';
    job.message = 'Cancelling after the current step. Nothing else will be downloaded.';
    persist(job);
    return clone(job);
  }

  return {
    fixtureMode,
    expandPlaylist,
    startJob,
    getJob,
    pauseJob,
    resumeJob,
    cancelJob,
  };
}
