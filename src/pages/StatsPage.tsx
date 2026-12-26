import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BarChart3, Clock3, Disc3, ListMusic, Play, Trash2, Users } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { formatClock, formatListeningTime, formatPlayedAt, pluralize } from '../lib/format';
import { STATS_KEY, useLibrary, useStats } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import { AppDialog } from '../components/Dialog';
import { Artwork } from '../components/Artwork';
import { PageHeader, PageTransition } from '../components/Page';
import { EmptyState, ErrorState, LoadingState, SectionHeading } from '../components/States';

function formatDateKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function weekdayLetter(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return date.toLocaleDateString(undefined, { weekday: 'narrow' });
}

export function StatsPage() {
  const { data: stats, isPending, isError, error, refetch } = useStats();
  const { data: library } = useLibrary();
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const [confirmClear, setConfirmClear] = useState(false);
  const [chartRange, setChartRange] = useState<14 | 30>(14);
  const chartDays = useMemo(() => (chartRange === 30 ? stats?.daily30 ?? [] : stats?.daily ?? []), [chartRange, stats]);
  const chartMax = useMemo(() => Math.max(1, ...chartDays.map((day) => day.plays)), [chartDays]);

  const clearMutation = useMutation({
    mutationFn: () => api.clearStats(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
      setConfirmClear(false);
      showToast('Listening history cleared. Your library is untouched.', 'success');
    },
    onError: (err: unknown) => {
      showToast(err instanceof ApiError ? `${err.message} ${err.recovery}` : 'Listening history could not be cleared. Try again.', 'error');
    },
  });

  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);
  const topTrackIds = useMemo(() => (stats?.topTracks ?? []).map((item) => item.trackId).filter((id) => trackMap.has(id)), [stats, trackMap]);

  const errorMessage = error instanceof ApiError ? error.message : 'Your listening stats could not be loaded.';
  const errorRecovery = error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.';

  const summary = stats?.summary;
  const hasHistory = Boolean(summary && summary.totalPlays > 0);
  const dailyTotal = chartDays.reduce((sum, day) => sum + day.plays, 0);

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Listening"
        title="Stats"
        subtitle="All-time listening history from this PC. Nothing is shared anywhere."
        actions={
          hasHistory ? (
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmClear(true)} data-testid="open-clear-stats">
              <Trash2 size={16} aria-hidden="true" />
              Clear history
            </button>
          ) : null
        }
      />

      {isPending ? (
        <LoadingState label="Loading listening stats" />
      ) : isError ? (
        <ErrorState title="Stats could not be loaded" message={errorMessage} recovery={errorRecovery} onRetry={() => void refetch()} />
      ) : !hasHistory || !stats || !summary ? (
        <EmptyState
          icon={BarChart3}
          title="No listening history yet"
          description="A play is counted when you finish a track or listen to about half of it (up to 30 seconds). Play something from your library and your real listening stats will appear here."
          testId="stats-empty-state"
        >
          <Link to="/" className="btn btn-primary">
            <Play size={16} aria-hidden="true" />
            Open library
          </Link>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-8" data-testid="stats-content">
          <section aria-label="Listening summary" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <div className="panel px-5 py-4">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.08em] text-glow">
                <Play size={13} aria-hidden="true" />
                Total plays
              </div>
              <div className="mt-2 text-[32px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-total-plays">
                {summary.totalPlays}
              </div>
              <div className="mt-2 text-[12px] text-glow">Full or half-way listens</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.08em] text-glow">
                <Clock3 size={13} aria-hidden="true" />
                Listening time
              </div>
              <div className="mt-2 break-words text-[32px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-listening-time">
                {formatListeningTime(summary.listeningMs)}
              </div>
              <div className="mt-2 text-[12px] text-glow">Time actually spent playing</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.08em] text-glow">
                <Disc3 size={13} aria-hidden="true" />
                Unique tracks
              </div>
              <div className="mt-2 text-[32px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-unique-tracks">
                {summary.uniqueTracks}
              </div>
              <div className="mt-2 text-[12px] text-glow">of {pluralize(library?.tracks.length ?? 0, 'track')} in your library</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.08em] text-glow">
                <Users size={13} aria-hidden="true" />
                Top artist
              </div>
              <div className="mt-2 break-words text-[20px] font-semibold leading-tight tracking-[-0.01em] text-ink" data-testid="stat-top-artist">
                {summary.topArtist || 'None yet'}
              </div>
              <div className="mt-2 text-[12px] text-glow">By counted plays</div>
            </div>
          </section>

          <section aria-label="Library at a glance" className="grid grid-cols-2 gap-4 xl:grid-cols-4" data-testid="library-glance">
            <div className="panel px-5 py-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.08em] text-glow">Library time</div>
              <div className="mt-2 break-words text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-library-time">
                {formatListeningTime(summary.libraryMs)}
              </div>
              <div className="mt-2 text-[12px] text-glow">across {pluralize(summary.libraryTracks, 'track')}</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.08em] text-glow">Unplayed</div>
              <div className="mt-2 text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-unplayed">
                {summary.unplayedTracks}
              </div>
              <div className="mt-2 text-[12px] text-glow">tracks with no counted play</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.08em] text-glow">Lossless files</div>
              <div className="mt-2 text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-lossless">
                {summary.losslessTracks}
              </div>
              <div className="mt-2 text-[12px] text-glow">FLAC, WAV, AIFF, and similar formats</div>
            </div>
            <div className="panel px-5 py-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.08em] text-glow">Liked songs</div>
              <div className="mt-2 text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink" data-testid="stat-liked">
                {summary.likedTracks}
              </div>
              <div className="mt-2 text-[12px] text-glow">marked with the heart</div>
            </div>
          </section>

          <section aria-labelledby="daily-heading">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <SectionHeading
                title={`Last ${chartRange} days`}
                count={dailyTotal > 0 ? `${pluralize(dailyTotal, 'play')}` : 'No plays yet'}
                id="daily-heading"
              />
              <div className="flex items-center gap-1.5" role="group" aria-label="Chart range">
                <button type="button" className="chip" aria-pressed={chartRange === 14} onClick={() => setChartRange(14)} data-testid="chart-range-14">
                  14 days
                </button>
                <button type="button" className="chip" aria-pressed={chartRange === 30} onClick={() => setChartRange(30)} data-testid="chart-range-30">
                  30 days
                </button>
              </div>
            </div>
            <div className="panel px-5 py-5">
              <div
                className="flex h-44 items-end gap-1.5 sm:gap-2"
                role="img"
                aria-label={`Plays per day for the last ${chartRange} days: ${chartDays.map((day) => `${formatDateKey(day.date)} ${pluralize(day.plays, 'play')}`).join(', ')}`}
                data-testid="daily-chart"
              >
                {chartDays.map((day) => {
                  const heightPct = day.plays === 0 ? 0 : Math.max(6, Math.round((day.plays / chartMax) * 100));
                  return (
                    <div key={day.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5" title={`${formatDateKey(day.date)}: ${pluralize(day.plays, 'play')}`}>
                      {day.plays > 0 && chartRange === 14 ? <span className="font-mono text-[12px] leading-none text-glow">{day.plays}</span> : null}
                      <div className="flex w-full flex-1 items-end justify-center">
                        <div
                          className={clsx(
                            'w-full rounded-t-[4px] transition-[height] duration-250 ease-[cubic-bezier(.2,.8,.2,1)]',
                            chartRange === 14 ? 'max-w-[26px]' : 'max-w-[12px]',
                            day.plays > 0 ? 'bg-glow' : 'bg-line',
                          )}
                          style={{ height: day.plays === 0 ? '2px' : `${heightPct}%` }}
                        />
                      </div>
                      {chartRange === 14 ? <span className="font-mono text-[12px] leading-none text-soft">{weekdayLetter(day.date)}</span> : null}
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 flex items-center justify-between font-mono text-[12px] text-soft">
                <span>{chartDays[0] ? formatDateKey(chartDays[0].date) : ''}</span>
                <span>{chartDays.length > 0 ? formatDateKey(chartDays[chartDays.length - 1].date) : ''}</span>
              </div>
            </div>
          </section>

          <div className="grid gap-8 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-8">
              <section aria-labelledby="top-tracks-heading">
                <SectionHeading title="Most played tracks" count={pluralize(stats.topTracks.length, 'track')} id="top-tracks-heading" />
                <ol className="flex flex-col gap-1" data-testid="top-tracks">
                  {stats.topTracks.map((item, index) => {
                    const track = trackMap.get(item.trackId);
                    const content = (
                      <>
                        <span className="w-6 shrink-0 text-center font-mono text-[12px] text-soft">{index + 1}</span>
                        <Artwork src={item.coverUrl || track?.coverUrl} alt={`${item.album || item.title} cover`} className="h-10 w-10" rounded="control" />
                        <div className="min-w-0 flex-1 text-left">
                          <div className="truncate text-[14px] font-medium text-ink">{item.title}</div>
                          <div className="truncate text-[12px] text-soft">
                            {item.artist}
                            {item.album ? ` / ${item.album}` : ''}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-[12px] text-glow">{pluralize(item.plays, 'play')}</div>
                          <div className="font-mono text-[12px] text-soft">{formatListeningTime(item.msPlayed)}</div>
                        </div>
                      </>
                    );
                    const rowClass = 'flex w-full items-center gap-3 rounded-[8px] px-2 py-2 text-left transition-colors duration-150';
                    return (
                      <li key={item.trackId}>
                        {track ? (
                          <button
                            type="button"
                            className={clsx(rowClass, 'hover:bg-surface')}
                            onClick={() => playTrack(track.id, topTrackIds, 'Most played')}
                            aria-label={`Play ${item.title} by ${item.artist}`}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className={rowClass}>{content}</div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>

              <section aria-labelledby="recent-heading">
                <SectionHeading title="Recent plays" count={pluralize(stats.recent.length, 'play')} id="recent-heading" />
                <ul className="flex flex-col divide-y divide-line panel px-4 py-1" data-testid="recent-plays">
                  {stats.recent.map((item, index) => (
                    <li key={`${item.playedAt}-${item.trackId}-${index}`} className="flex items-center justify-between gap-4 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-medium text-ink">{item.title}</div>
                        <div className="truncate text-[12px] text-glow">{item.artist}</div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-mono text-[12px] text-glow">{formatPlayedAt(item.playedAt)}</div>
                        <div className="font-mono text-[12px] text-glow">{formatClock(item.msPlayed)} played</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            </div>

            <div className="flex flex-col gap-8">
              <section aria-labelledby="top-artists-heading">
                <SectionHeading title="Top artists" count={pluralize(stats.topArtists.length, 'artist')} id="top-artists-heading" />
                <ol className="panel flex flex-col gap-1 px-3 py-3" data-testid="top-artists">
                  {stats.topArtists.map((item, index) => (
                    <li key={item.artist} className="flex items-center gap-3 px-2 py-2">
                      <span className="w-5 shrink-0 text-center font-mono text-[12px] text-soft">{index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium text-ink">{item.artist}</div>
                        <div className="font-mono text-[12px] text-glow">{formatListeningTime(item.msPlayed)}</div>
                      </div>
                      <span className="shrink-0 font-mono text-[12px] text-glow">{pluralize(item.plays, 'play')}</span>
                    </li>
                  ))}
                </ol>
              </section>

              <section aria-labelledby="top-albums-heading">
                <SectionHeading title="Top albums" count={pluralize(stats.topAlbums.length, 'album')} id="top-albums-heading" />
                <ol className="panel flex flex-col gap-1 px-3 py-3" data-testid="top-albums">
                  {stats.topAlbums.map((item, index) => {
                    const album = library?.albums.find((entry) => entry.title === item.album && entry.artist === item.artist);
                    const cover = album?.coverUrl ?? null;
                    return (
                      <li key={`${item.album}-${item.artist}`} className="flex items-center gap-3 px-2 py-2">
                        <span className="w-5 shrink-0 text-center font-mono text-[12px] text-soft">{index + 1}</span>
                        <Artwork src={cover} alt={`${item.album} cover`} className="h-10 w-10" rounded="control" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-medium text-ink">{item.album}</div>
                          <div className="truncate text-[12px] text-glow">{item.artist}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-mono text-[12px] text-glow">{pluralize(item.plays, 'play')}</div>
                          <div className="font-mono text-[12px] text-glow">{formatListeningTime(item.msPlayed)}</div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </section>

              {stats.topAlbums.length === 0 && stats.topArtists.length === 0 ? (
                <div className="panel flex items-start gap-3 px-4 py-4 text-[14px] text-glow">
                  <ListMusic size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
                  Play tracks with album and artist tags to see artist and album rankings here.
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      <AppDialog
        open={confirmClear}
        onOpenChange={(open) => {
          if (!clearMutation.isPending) setConfirmClear(open);
        }}
        title="Clear listening history?"
        description={`This deletes ${summary ? pluralize(summary.totalPlays, 'counted play') : 'your plays'} and ${summary ? formatListeningTime(summary.listeningMs) : '0 sec'} of listening time from Stats. Your tracks and playlists are not affected. This cannot be undone.`}
        testId="clear-stats-dialog"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmClear(false)} disabled={clearMutation.isPending}>
              Keep history
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => clearMutation.mutate()}
              disabled={clearMutation.isPending}
              data-testid="confirm-clear-stats"
            >
              <Trash2 size={16} aria-hidden="true" />
              {clearMutation.isPending ? 'Clearing…' : 'Clear history'}
            </button>
          </>
        }
      >
        <p className="text-[14px] leading-relaxed text-glow">Future plays will start counting again from zero.</p>
      </AppDialog>
    </PageTransition>
  );
}
