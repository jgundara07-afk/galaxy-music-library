import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  ListVideo,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  ThumbsDown,
} from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { useInvalidateLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { YouTubePlaylistJob, YouTubePlaylistJobEntry, YouTubePlaylistPreview } from '../lib/types';

const FIXTURE_URL = 'https://www.youtube.com/playlist?list=PLfixture0001';

function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

const JOB_STATUS_LABEL: Record<YouTubePlaylistJob['status'], string> = {
  running: 'Importing',
  paused: 'Paused',
  completed: 'Import complete',
  completed_with_errors: 'Import finished with errors',
  cancelled: 'Import cancelled',
};

function jobEntryLabel(entry: YouTubePlaylistJobEntry): string {
  switch (entry.status) {
    case 'not_selected':
      return 'Not selected';
    case 'queued':
      return 'Queued';
    case 'downloading':
      return 'Downloading';
    case 'importing':
      return 'Importing';
    case 'imported':
      return 'Imported';
    case 'duplicate_fingerprint':
      return 'Duplicate fingerprint';
    case 'duplicate_video':
      return 'Duplicate video ID';
    case 'failed':
      return 'Failed';
    case 'wishlist':
      return 'Wishlist only';
    case 'blocked':
      return 'Blocked';
    case 'cancelled':
      return 'Cancelled';
    default:
      return entry.status;
  }
}

function jobEntryTone(entry: YouTubePlaylistJobEntry): 'good' | 'warn' | 'bad' | 'muted' {
  if (entry.status === 'imported') return 'good';
  if (entry.status === 'failed' || entry.status === 'blocked') return 'bad';
  if (entry.status === 'wishlist' || entry.status === 'duplicate_fingerprint' || entry.status === 'duplicate_video' || entry.status === 'cancelled') return 'warn';
  return 'muted';
}

export function YouTubePlaylistPanel() {
  const invalidateLibrary = useInvalidateLibrary();
  const showToast = useUiStore((state) => state.showToast);
  const [url, setUrl] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [expanding, setExpanding] = useState(false);
  const [preview, setPreview] = useState<YouTubePlaylistPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rangeFrom, setRangeFrom] = useState('1');
  const [rangeTo, setRangeTo] = useState('3');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState<YouTubePlaylistJob | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const jobIdRef = useRef<string | null>(null);

  const active = job ? ['running', 'paused'].includes(job.status) : false;
  const selectedCount = selected.size;
  const selectedEntries = useMemo(
    () => (preview ? preview.entries.filter((entry) => selected.has(entry.videoId)) : []),
    [preview, selected],
  );

  const loadLatest = async () => {
    try {
      const latest = await api.latestYouTubePlaylistJob();
      if (latest.job) {
        setJob(latest.job);
        jobIdRef.current = latest.job.id;
      }
    } catch {
      // Latest job is optional on first load.
    }
  };

  useEffect(() => {
    void loadLatest();
  }, []);

  useEffect(() => {
    if (!job || !['running', 'paused'].includes(job.status)) return;
    const id = job.id;
    const timer = window.setInterval(() => {
      void api
        .youtubePlaylistJob(id)
        .then((payload) => {
          if (jobIdRef.current !== id) return;
          setJob(payload.job);
          if (!['running', 'paused'].includes(payload.job.status)) {
            invalidateLibrary();
            if (payload.job.imported > 0) {
              showToast(`Playlist import finished: ${payload.job.imported} imported. Source ceiling: lossy and permanent.`, 'success');
            }
          }
        })
        .catch(() => {});
    }, 250);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.status, invalidateLibrary, showToast]);

  const expand = async (targetUrl = url) => {
    if (expanding) return;
    if (!targetUrl.trim()) {
      setError('Paste a YouTube playlist link first, or drop a playlist link here.');
      return;
    }
    setExpanding(true);
    setError(null);
    try {
      const data = await api.expandYouTubePlaylist(targetUrl.trim());
      setPreview(data);
      setUrl(targetUrl.trim());
      setSelected(new Set(data.entries.filter((entry) => entry.selectable).map((entry) => entry.videoId)));
      setRangeFrom('1');
      setRangeTo(String(Math.min(3, data.count)));
    } catch (err) {
      setPreview(null);
      setError(errorText(err, 'The playlist could not be expanded. Check the link and try again.'));
    } finally {
      setExpanding(false);
    }
  };

  const submitUrl = (event: FormEvent) => {
    event.preventDefault();
    void expand();
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const raw = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
    const link = raw.split(/\r?\n/).find((line) => /youtube\.com|youtu\.be/.test(line)) || raw.trim();
    if (link) {
      setUrl(link);
      void expand(link);
    }
  };

  const selectAll = () => {
    if (!preview) return;
    setSelected(new Set(preview.entries.filter((entry) => entry.selectable).map((entry) => entry.videoId)));
  };
  const selectNone = () => setSelected(new Set());
  const selectRange = () => {
    if (!preview) return;
    const from = Math.max(1, Math.min(preview.count, Number(rangeFrom) || 1));
    const to = Math.max(from, Math.min(preview.count, Number(rangeTo) || from));
    setSelected(new Set(preview.entries.filter((entry) => entry.order >= from && entry.order <= to && entry.selectable).map((entry) => entry.videoId)));
  };
  const toggleEntry = (entry: { videoId: string; selectable: boolean }) => {
    if (!entry.selectable) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(entry.videoId)) next.delete(entry.videoId);
      else next.add(entry.videoId);
      return next;
    });
  };

  const startImport = async () => {
    if (!preview || starting || selectedCount === 0) return;
    setStarting(true);
    setError(null);
    try {
      const payload = await api.startYouTubePlaylistImport({ url: preview.canonicalUrl, selectedVideoIds: [...selected] });
      setJob(payload.job);
      jobIdRef.current = payload.job.id;
      showToast('Playlist import started. Unknown or blocked rights never download.', 'info');
    } catch (err) {
      setError(errorText(err, 'The playlist import could not start.'));
    } finally {
      setStarting(false);
    }
  };

  const jobAction = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!job || jobBusy) return;
    setJobBusy(true);
    setError(null);
    try {
      const call = action === 'pause' ? api.pauseYouTubePlaylistJob : action === 'resume' ? api.resumeYouTubePlaylistJob : api.cancelYouTubePlaylistJob;
      const payload = await call(job.id);
      setJob(payload.job);
    } catch (err) {
      setError(errorText(err, `The playlist import could not ${action}.`));
    } finally {
      setJobBusy(false);
    }
  };

  return (
    <section
      className={clsx('panel ytpl-panel mt-6 flex flex-col gap-4 p-5 sm:p-6', dragOver && 'ring-2 ring-bright')}
      aria-labelledby="ytpl-heading"
      data-testid="ytpl-panel"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('text/uri-list') || event.dataTransfer.types.includes('text/plain')) {
          event.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-glow">
            <ListVideo size={18} aria-hidden="true" />
            <span className="eyebrow text-glow">YouTube playlist</span>
          </div>
          <h2 className="section-title mt-2" id="ytpl-heading">
            Import a YouTube playlist
          </h2>
          <p className="mt-1.5 max-w-3xl text-[14px] leading-relaxed text-glow">
            Paste or drop a playlist URL. Galaxy expands the entries first, shows rights for every entry, and never downloads unknown or blocked
            rights. In this build, proof uses a labeled fixture playlist stub only.
          </p>
        </div>
        <span className="taste-badge taste-badge-warn" data-testid="ytpl-ceiling-badge">
          Source ceiling: lossy, permanent
        </span>
      </div>

      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submitUrl}>
        <label className="sr-only" htmlFor="ytpl-url">
          YouTube playlist URL
        </label>
        <input
          id="ytpl-url"
          className="input min-w-0 flex-1"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            if (error) setError(null);
          }}
          placeholder="https://www.youtube.com/playlist?list=..."
          disabled={expanding || active}
          data-testid="ytpl-url"
          spellCheck={false}
        />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setUrl(FIXTURE_URL)} disabled={expanding || active} data-testid="ytpl-use-fixture">
            Use fixture stub URL
          </button>
          <button type="submit" className="btn btn-primary" disabled={expanding || active} data-testid="ytpl-expand">
            {expanding ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <ListVideo size={16} aria-hidden="true" />}
            {expanding ? 'Expanding…' : 'Expand playlist'}
          </button>
        </div>
      </form>
      <p className="text-[12px] leading-relaxed text-soft">
        Drop a playlist link on this panel to expand it. No audio downloads during expansion. Unknown rights go to the wishlist only; blocked or
        duplicate entries cannot be downloaded.
      </p>

      {error ? (
        <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[13px] text-rose" role="alert" data-testid="ytpl-error">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {preview ? (
        <div className="flex flex-col gap-3" data-testid="ytpl-preview">
          <div className="rounded-[10px] border border-line bg-ground px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[16px] font-semibold text-ink">{preview.title}</h3>
              {preview.fixture ? (
                <span className="taste-badge taste-badge-warn" data-testid="ytpl-fixture-label">
                  {preview.fixtureLabel}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-[13px] text-glow">
              {preview.channel} / <span data-testid="ytpl-count">{preview.count} entries</span> / {preview.counts.confirmedFree} confirmed free /{' '}
              {preview.counts.unknown} unknown (wishlist only) / {preview.counts.blocked} blocked / {preview.counts.alreadyInLibrary} already in library
            </p>
            <p className="mt-1.5 text-[12px] leading-relaxed text-soft" data-testid="ytpl-source-ceiling">
              {preview.sourceCeiling.text}
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2 rounded-[10px] border border-line bg-ground px-3 py-3">
            <span className="font-mono text-[12px] text-glow" data-testid="ytpl-selected-count">
              {selectedCount} selected
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={selectAll} disabled={active} data-testid="ytpl-select-all">
              Select all
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={selectNone} disabled={active} data-testid="ytpl-select-none">
              Select none
            </button>
            <span className="mx-1 hidden h-6 w-px bg-line sm:block" aria-hidden="true" />
            <label className="label mb-0 text-[12px]" htmlFor="ytpl-range-from">
              Range from
            </label>
            <input
              id="ytpl-range-from"
              className="input h-8 w-16 px-2 py-1 text-[13px]"
              type="number"
              min={1}
              max={preview.count}
              value={rangeFrom}
              onChange={(event) => setRangeFrom(event.target.value)}
              disabled={active}
              data-testid="ytpl-range-from"
            />
            <label className="label mb-0 text-[12px]" htmlFor="ytpl-range-to">
              to
            </label>
            <input
              id="ytpl-range-to"
              className="input h-8 w-16 px-2 py-1 text-[13px]"
              type="number"
              min={1}
              max={preview.count}
              value={rangeTo}
              onChange={(event) => setRangeTo(event.target.value)}
              disabled={active}
              data-testid="ytpl-range-to"
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={selectRange} disabled={active} data-testid="ytpl-select-range">
              Select range
            </button>
            <button type="button" className="btn btn-primary btn-sm ml-auto" onClick={() => void startImport()} disabled={selectedCount === 0 || starting || active} data-testid="ytpl-start">
              {starting ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              Import selected ({selectedCount})
            </button>
          </div>
          {selectedEntries.some((entry) => entry.wishlistOnly) ? (
            <p className="text-[12px] leading-relaxed text-soft" data-testid="ytpl-unknown-note">
              Some selected entries have unknown rights. They go to the wishlist only and never start a download.
            </p>
          ) : null}

          <ol className="flex flex-col gap-2" data-testid="ytpl-entries">
            {preview.entries.map((entry, index) => (
              <li key={entry.videoId} className="ytpl-entry" data-testid={`ytpl-entry-${index}`} data-video-id={entry.videoId}>
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--color-bright)]"
                  checked={selected.has(entry.videoId)}
                  onChange={() => toggleEntry(entry)}
                  disabled={!entry.selectable || active}
                  aria-label={`Select ${entry.title}`}
                  data-testid={`ytpl-check-${index}`}
                />
                <img className="ytpl-thumb" src={entry.thumbnailUrl} alt={`Thumbnail for ${entry.title} (fixture)`} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="font-mono text-[12px] text-glow">{entry.order}.</span>
                    <span className="text-[14px] font-medium text-ink">{entry.title}</span>
                    <span className="font-mono text-[11px] text-soft">{entry.durationLabel}</span>
                  </div>
                  <div className="truncate text-[12px] text-soft">{entry.channel}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {entry.rightsState === 'confirmed_free' ? (
                      <span className="taste-badge taste-badge-good" data-testid={`ytpl-rights-${index}`}>
                        <CheckCircle2 size={12} aria-hidden="true" /> Confirmed free / public domain
                      </span>
                    ) : entry.rightsState === 'unknown' ? (
                      <span className="taste-badge taste-badge-warn" data-testid={`ytpl-rights-${index}`}>
                        <ShieldAlert size={12} aria-hidden="true" /> Unknown rights — wishlist only
                      </span>
                    ) : (
                      <span className="taste-badge taste-badge-bad" data-testid={`ytpl-rights-${index}`}>
                        <CircleSlash size={12} aria-hidden="true" /> Blocked for commercial download
                      </span>
                    )}
                    {entry.duplicateByVideoId ? (
                      <span className="taste-badge taste-badge-muted" data-testid={`ytpl-duplicate-${index}`}>
                        {entry.duplicateLabel || 'Already in library'}
                      </span>
                    ) : null}
                    {entry.wishlistOnly ? <span className="text-[11px] text-soft">Never downloaded</span> : null}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-soft">{entry.rightsNote}</p>
                </div>
                <div className="ytpl-entry-actions flex flex-col items-end gap-1 text-right">
                  {entry.blocked ? (
                    <span className="taste-badge taste-badge-bad">Cannot select</span>
                  ) : entry.duplicateByVideoId ? (
                    <span className="taste-badge taste-badge-muted">Dedupe: video ID</span>
                  ) : entry.wishlistOnly ? (
                    <span className="taste-badge taste-badge-warn">
                      <ThumbsDown size={12} aria-hidden="true" /> Wishlist
                    </span>
                  ) : (
                    <span className="taste-badge taste-badge-good">Eligible</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {job ? (
        <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-ground px-4 py-4" data-testid="ytpl-job" data-status={job.status}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink" data-testid="ytpl-job-status">
                {JOB_STATUS_LABEL[job.status]}: {job.playlistTitle}
              </h3>
              <p className="mt-0.5 text-[12px] text-soft">
                {job.fixture ? 'Fixture playlist stub (not live YouTube data)' : 'Live YouTube playlist'} / {job.processed} of {job.total} done /{' '}
                {job.imported} imported / {job.duplicateFingerprint + job.duplicateVideoId} duplicates / {job.failed} failed / {job.wishlisted} wishlist /{' '}
                {job.blocked} blocked / {job.cancelled} cancelled
              </p>
            </div>
            {active ? (
              <div className="flex flex-wrap items-center gap-2">
                {job.status === 'running' ? (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void jobAction('pause')} disabled={jobBusy} data-testid="ytpl-pause">
                    <Pause size={14} aria-hidden="true" /> Pause
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void jobAction('resume')} disabled={jobBusy} data-testid="ytpl-resume">
                    <Play size={14} aria-hidden="true" /> Resume
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void jobAction('cancel')} disabled={jobBusy} data-testid="ytpl-cancel">
                  <Square size={13} aria-hidden="true" /> Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setJob(null);
                  jobIdRef.current = null;
                }}
                data-testid="ytpl-dismiss-job"
              >
                <RotateCcw size={13} aria-hidden="true" /> Clear result
              </button>
            )}
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progressPercent} data-testid="ytpl-progress" data-progress={job.progressPercent}>
            <span className="taste-bar-fill" style={{ width: `${job.progressPercent}%` }} />
          </div>
          <p className="text-[12px] leading-relaxed text-soft" data-testid="ytpl-job-message">
            {job.status === 'paused'
              ? 'Paused. Resume continues the local queue. Cancel stops after the current step.'
              : job.status === 'running'
                ? `Working on ${job.currentVideoId || 'the local queue'}…`
                : job.message || (job.status === 'cancelled'
                  ? 'Cancelled. Remaining entries were not downloaded.'
                  : job.playlistId
                    ? `Playlist created: ${job.playlistName} (${job.playlistTrackIds.length} tracks, source order).`
                    : 'Finished. No playlist was created because no entry was imported.')}
          </p>
          {job.status === 'running' || job.status === 'paused' || job.imported > 0 || job.failed > 0 ? (
            <ul className="flex flex-col gap-1.5" data-testid="ytpl-job-entries">
              {job.entries.filter((entry) => entry.selected).map((entry, index) => (
                <li
                  key={`${entry.videoId}-${index}`}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-[8px] border border-line bg-surface px-3 py-2"
                  data-testid={`ytpl-job-entry-${entry.order - 1}`}
                  data-status={entry.status}
                >
                  <div className="min-w-0">
                    <span className="font-mono text-[11px] text-soft">{entry.order}.</span> <span className="text-[13px] font-medium text-ink">{entry.title}</span>
                    <div className="text-[12px] leading-relaxed text-glow">{entry.message}</div>
                  </div>
                  <span
                    className={clsx(
                      'taste-badge',
                      jobEntryTone(entry) === 'good' && 'taste-badge-good',
                      jobEntryTone(entry) === 'warn' && 'taste-badge-warn',
                      jobEntryTone(entry) === 'bad' && 'taste-badge-bad',
                      jobEntryTone(entry) === 'muted' && 'taste-badge-muted',
                    )}
                  >
                    {jobEntryLabel(entry)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {job.playlistId ? (
            <Link to={`/playlists/${job.playlistId}`} className="btn btn-secondary btn-sm self-start" data-testid="ytpl-playlist-link">
              <ListVideo size={14} aria-hidden="true" /> Open playlist “{job.playlistName}”
            </Link>
          ) : null}
          <p className="text-[11px] leading-relaxed text-soft" data-testid="ytpl-job-ceiling">
            {job.sourceCeiling.text} Source ceiling is permanent and applies to every imported entry.
          </p>
        </div>
      ) : null}
    </section>
  );
}
