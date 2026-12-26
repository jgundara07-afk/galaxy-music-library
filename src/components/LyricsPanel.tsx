import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Expand, LoaderCircle, Minus, Plus, RefreshCw } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { formatClock } from '../lib/format';
import {
  findActiveLyricIndex,
  formatLyricOffset,
  getLyricsKind,
  lyricDisplayTime,
  lyricSeekTarget,
  readStoredLyricOffset,
  resolveInitialLyricOffset,
  writeStoredLyricOffset,
} from '../lib/lyrics';
import type { LyricsData } from '../lib/types';
import { useUiStore } from '../lib/uiStore';
import { SectionHeading } from './States';
import { ImmersiveLyrics } from './ImmersiveLyrics';

const SOURCE_LABELS: Record<string, string> = {
  embedded: 'Embedded tag',
  sidecar: '.lrc file',
  lrclib: 'LRCLIB (cached)',
  manual: 'Stored lyrics',
};

interface LyricsPanelProps {
  trackId: number;
  trackTitle: string;
  trackArtist: string;
  coverUrl: string | null;
  durationMs: number;
  currentTimeMs: number;
  isPlaying: boolean;
  onSeek: (ms: number) => void;
  onTogglePlay: () => void;
}

export function LyricsPanel({
  trackId,
  trackTitle,
  trackArtist,
  coverUrl,
  durationMs,
  currentTimeMs,
  isPlaying,
  onSeek,
  onTogglePlay,
}: LyricsPanelProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const queryKey = useMemo(() => ['lyrics', trackId] as const, [trackId]);
  const lyricsQuery = useQuery<LyricsData>({
    queryKey,
    queryFn: () => api.trackLyrics(trackId),
    staleTime: 60_000,
    enabled: trackId > 0,
  });
  const data = lyricsQuery.data;
  const lines = data?.synced ?? [];
  const hasLyrics = Boolean(data?.hasLyrics);
  const kindInfo = getLyricsKind(data);
  const [offsetMs, setOffsetMs] = useState(() => readStoredLyricOffset() ?? 0);
  const [showTimestamps, setShowTimestamps] = useState(false);
  const [immersiveOpen, setImmersiveOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  // A user-set shared offset wins across track changes. Before the user sets
  // one, the track's own saved offset is used.
  useEffect(() => {
    if (!data) return;
    const stored = readStoredLyricOffset();
    setOffsetMs(resolveInitialLyricOffset(stored, data.offsetMs || 0));
  }, [data?.trackId, data?.offsetMs]);

  useEffect(() => {
    setNotice(null);
    setShowTimestamps(false);
    setImmersiveOpen(false);
  }, [trackId]);

  const offsetMutation = useMutation({
    mutationFn: (next: number) => api.setLyricsOffset(trackId, next),
    onMutate: (next) => {
      const previous = offsetMs;
      const clamped = writeStoredLyricOffset(next);
      setOffsetMs(clamped);
      return { previous };
    },
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      const stored = readStoredLyricOffset();
      setOffsetMs(stored !== null ? stored : result.offsetMs);
      setNotice(null);
    },
    onError: (error, _next, context) => {
      if (context) {
        writeStoredLyricOffset(context.previous);
        setOffsetMs(context.previous);
      }
      showToast(error instanceof ApiError ? error.message : 'The lyrics offset could not be saved.', 'error');
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (online: boolean) => api.resolveLyrics(trackId, online),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      const stored = readStoredLyricOffset();
      if (stored === null) setOffsetMs(result.offsetMs || 0);
      setNotice(result.message || (result.onlineBlocked ? 'Offline mode is on. Galaxy did not search online for lyrics.' : null));
    },
    onError: (error) => {
      setNotice(error instanceof ApiError ? `${error.message} ${error.recovery}`.trim() : 'Lyrics lookup failed. Try again.');
    },
  });

  const activeIndex = useMemo(() => findActiveLyricIndex(lines, currentTimeMs, offsetMs), [lines, currentTimeMs, offsetMs]);
  const reducedMotion = useMemo(
    () => (typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) : false),
    [],
  );

  useEffect(() => {
    if (activeIndex < 0 || !isPlaying) return;
    const node = activeLineRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }, [activeIndex, isPlaying, reducedMotion]);

  const changeOffset = (deltaMs: number) => {
    const next = Math.max(-60000, Math.min(60000, offsetMs + deltaMs));
    if (next === offsetMs) return;
    offsetMutation.mutate(next);
  };

  const setOffset = (next: number) => {
    if (next === offsetMs) return;
    offsetMutation.mutate(next);
  };

  const sourceLabel = data?.source ? SOURCE_LABELS[data.source] || 'Stored lyrics' : null;

  return (
    <section className="mt-10 border-t border-line pt-7" aria-labelledby="lyrics-heading" data-testid="lyrics-panel">
      <SectionHeading
        title="Lyrics"
        id="lyrics-heading"
        count={hasLyrics && sourceLabel ? sourceLabel : undefined}
        action={
          <div className="flex flex-wrap items-center justify-end gap-1">
            {hasLyrics ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setImmersiveOpen(true)}
                data-testid="lyrics-immersive-open"
              >
                <Expand size={14} aria-hidden="true" />
                Immersive mode
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => resolveMutation.mutate(hasLyrics ? false : true)}
              disabled={resolveMutation.isPending || lyricsQuery.isPending}
              data-testid={hasLyrics ? 'lyrics-refresh' : 'lyrics-search-online'}
              title={hasLyrics ? 'Look again for an embedded tag, a .lrc file, or LRCLIB' : 'Search LRCLIB for lyrics (needs a connection)'}
            >
              {resolveMutation.isPending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : hasLyrics ? <RefreshCw size={14} aria-hidden="true" /> : null}
              {hasLyrics ? 'Re-check sources' : 'Search online'}
            </button>
          </div>
        }
      />

      <div className="panel px-4 py-4 sm:px-5" data-testid="lyrics-body">
        {notice ? (
          <p className="mb-3 rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed text-glow" role="status" data-testid="lyrics-notice">
            {notice}
          </p>
        ) : null}
        {lyricsQuery.isPending ? (
          <div className="flex items-center gap-2 text-[14px] text-glow" role="status">
            <LoaderCircle size={16} className="spin" aria-hidden="true" />
            Loading lyrics for “{trackTitle}”…
          </div>
        ) : lyricsQuery.isError ? (
          <p className="text-[14px] text-rose" role="alert">
            {lyricsQuery.error instanceof ApiError ? lyricsQuery.error.message : 'Lyrics could not be loaded for this track.'}
          </p>
        ) : !hasLyrics ? (
          <div data-testid="lyrics-empty">
            <p className="text-[14px] font-medium text-ink">No lyrics found.</p>
            <p className="mt-1 text-[14px] leading-relaxed text-glow">Add a .lrc file beside the track or search online.</p>
            <p className="mt-1 text-[12px] leading-relaxed text-soft">Galaxy never invents lyric lines. This track stays empty until a real source or file has lyrics.</p>
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="lyrics-kind" data-testid="lyrics-kind-label">
                  {kindInfo.label}
                </span>
                {lines.length > 0 ? (
                  <span className="font-mono text-[11px] text-soft" data-testid="lyrics-line-count">
                    {lines.length} timed {lines.length === 1 ? 'line' : 'lines'}
                  </span>
                ) : null}
              </div>
              <p className="text-[12px] leading-relaxed text-soft">{kindInfo.detail}</p>
            </div>

            <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2 text-[12px] text-glow">
              <span>Offset</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm h-8 px-2.5"
                onClick={() => changeOffset(-500)}
                disabled={offsetMutation.isPending}
                aria-label="Show lyrics 500 milliseconds earlier"
                data-testid="lyrics-offset-minus"
              >
                <Minus size={13} aria-hidden="true" />
                500 ms
              </button>
              <span className="min-w-[72px] text-center font-mono text-[12px] text-ink" data-testid="lyrics-offset-value">
                {formatLyricOffset(offsetMs)}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm h-8 px-2.5"
                onClick={() => changeOffset(500)}
                disabled={offsetMutation.isPending}
                aria-label="Show lyrics 500 milliseconds later"
                data-testid="lyrics-offset-plus"
              >
                <Plus size={13} aria-hidden="true" />
                500 ms
              </button>
              {offsetMs !== 0 ? (
                <button type="button" className="btn btn-ghost btn-sm h-8" onClick={() => setOffset(0)} disabled={offsetMutation.isPending} data-testid="lyrics-offset-reset">
                  Reset
                </button>
              ) : null}
              {lines.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm h-8"
                  onClick={() => setShowTimestamps((value) => !value)}
                  aria-pressed={showTimestamps}
                  data-testid="lyrics-toggle-timestamps"
                  title="Timestamps are hidden by default. Show them to check or edit timing."
                >
                  {showTimestamps ? 'Hide timestamps' : 'Show timestamps'}
                </button>
              ) : null}
              <span className="ml-auto hidden text-glow sm:inline">Click a line to seek there. Offset is kept when the track changes.</span>
            </div>

            {lines.length > 0 ? (
              <div ref={listRef} className={clsx('lyrics-scroll', showTimestamps && 'show-timestamps')} data-testid="lyrics-synced" data-timestamps-visible={showTimestamps ? 'true' : 'false'}>
                <ol className="flex flex-col gap-0.5">
                  {lines.map((line, index) => {
                    const isActive = index === activeIndex;
                    return (
                      <li key={`${line.timeMs}-${index}`}>
                        <button
                          ref={isActive ? activeLineRef : undefined}
                          type="button"
                          className={clsx('lyrics-line', isActive && 'is-active')}
                          onClick={() => onSeek(lyricSeekTarget(line, offsetMs))}
                          aria-current={isActive ? 'true' : undefined}
                          data-testid={`lyric-line-${index}`}
                          data-time-ms={line.timeMs}
                        >
                          {showTimestamps ? <span className="lyrics-time font-mono">{formatClock(lyricDisplayTime(line, offsetMs))}</span> : null}
                          <span className="lyrics-text">{line.text}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : (
              <div className="lyrics-plain" data-testid="lyrics-plain">
                {data?.plain}
              </div>
            )}
          </>
        )}
      </div>

      {immersiveOpen && hasLyrics && data ? (
        <ImmersiveLyrics
          trackTitle={trackTitle}
          trackArtist={trackArtist}
          coverUrl={coverUrl}
          kind={kindInfo.kind === 'plain' ? 'plain' : 'synced'}
          lines={lines}
          plain={data.plain}
          offsetMs={offsetMs}
          currentTimeMs={currentTimeMs}
          durationMs={durationMs}
          isPlaying={isPlaying}
          onSeek={onSeek}
          onTogglePlay={onTogglePlay}
          onClose={() => setImmersiveOpen(false)}
        />
      ) : null}
    </section>
  );
}
