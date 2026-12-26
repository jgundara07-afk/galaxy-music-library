import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Minus, Plus, RefreshCw } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { formatClock } from '../lib/format';
import { findActiveLyricIndex, formatLyricOffset, lyricDisplayTime, lyricSeekTarget } from '../lib/lyrics';
import type { LyricsData } from '../lib/types';
import { useUiStore } from '../lib/uiStore';
import { SectionHeading } from './States';

const SOURCE_LABELS: Record<string, string> = {
  embedded: 'Embedded tag',
  sidecar: '.lrc file',
  lrclib: 'LRCLIB (cached)',
  manual: 'Stored lyrics',
};

interface LyricsPanelProps {
  trackId: number;
  trackTitle: string;
  currentTimeMs: number;
  isPlaying: boolean;
  onSeek: (ms: number) => void;
}

export function LyricsPanel({ trackId, trackTitle, currentTimeMs, isPlaying, onSeek }: LyricsPanelProps) {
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
  const [offsetMs, setOffsetMs] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (data) setOffsetMs(data.offsetMs || 0);
  }, [data?.trackId, data?.offsetMs]);

  useEffect(() => {
    setNotice(null);
  }, [trackId]);

  const offsetMutation = useMutation({
    mutationFn: (next: number) => api.setLyricsOffset(trackId, next),
    onMutate: (next) => {
      const previous = offsetMs;
      setOffsetMs(next);
      return { previous };
    },
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      setOffsetMs(result.offsetMs);
      setNotice(null);
    },
    onError: (error, _next, context) => {
      if (context) setOffsetMs(context.previous);
      showToast(error instanceof ApiError ? error.message : 'The lyrics offset could not be saved.', 'error');
    },
  });

  const resolveMutation = useMutation({
    mutationFn: (online: boolean) => api.resolveLyrics(trackId, online),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      setOffsetMs(result.offsetMs || 0);
      setNotice(result.message || (result.onlineBlocked ? 'Offline mode is on. Galaxy did not search online for lyrics.' : null));
    },
    onError: (error) => {
      setNotice(error instanceof ApiError ? `${error.message} ${error.recovery}`.trim() : 'Lyrics lookup failed. Try again.');
    },
  });

  const activeIndex = useMemo(() => findActiveLyricIndex(lines, currentTimeMs, offsetMs), [lines, currentTimeMs, offsetMs]);

  useEffect(() => {
    if (activeIndex < 0 || !isPlaying) return;
    const node = activeLineRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeIndex, isPlaying]);

  const changeOffset = (deltaMs: number) => {
    const next = Math.max(-60000, Math.min(60000, offsetMs + deltaMs));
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
          </div>
        ) : (
          <>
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
                <button type="button" className="btn btn-ghost btn-sm h-8" onClick={() => offsetMutation.mutate(0)} disabled={offsetMutation.isPending} data-testid="lyrics-offset-reset">
                  Reset
                </button>
              ) : null}
              <span className="ml-auto hidden text-glow sm:inline">Click a line to seek there.</span>
            </div>

            {lines.length > 0 ? (
              <div ref={listRef} className="lyrics-scroll" data-testid="lyrics-synced">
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
                          <span className="lyrics-time font-mono">{formatClock(lyricDisplayTime(line, offsetMs))}</span>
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
    </section>
  );
}
