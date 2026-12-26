import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Activity,
  AudioLines,
  Clock3,
  ListMusic,
  Music2,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  Sparkles,
  ThumbsDown,
  Users,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatListeningTime, formatPlayedAt, pluralize } from '../lib/format';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import type { TasteFeedbackResponse } from '../lib/types';
import { PageHeader, PageTransition } from '../components/Page';
import { ErrorState, LoadingState, SectionHeading } from '../components/States';

function percentWidth(value: number): string {
  return `${Math.max(0, Math.min(100, Math.round(value)))}%`;
}

function FeedbackBadge({ tone, children }: { tone: 'good' | 'warn' | 'muted'; children: React.ReactNode }) {
  return <span className={`taste-badge taste-badge-${tone}`}>{children}</span>;
}

export function TastePage() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);

  const graphQuery = useQuery({
    queryKey: ['taste-graph'],
    queryFn: api.tasteGraph,
    staleTime: 10_000,
  });
  const djQuery = useQuery({
    queryKey: ['taste-dj', currentTrackId],
    queryFn: () => api.tasteDj(currentTrackId),
    staleTime: 10_000,
  });

  const feedbackMutation = useMutation({
    mutationFn: (vars: { action: 'skip' | 'less_like'; trackId: number }) =>
      api.tasteFeedback({ ...vars, currentTrackId }),
    onSuccess: (result: TasteFeedbackResponse, vars) => {
      queryClient.setQueryData(['taste-graph'], result.graph);
      queryClient.setQueryData(['taste-dj', currentTrackId], result.dj);
      void queryClient.invalidateQueries({ queryKey: ['taste-graph'] });
      void queryClient.invalidateQueries({ queryKey: ['taste-dj'] });
      const pick = result.dj.picks.find((entry) => entry.trackId === vars.trackId);
      const title = pick?.title || 'This pick';
      showToast(
        vars.action === 'skip'
          ? `Skipped ${title}. The next picks changed.`
          : `Less like ${title}. The next picks changed.`,
        'success',
      );
    },
    onError: (error) => {
      showToast(error instanceof ApiError ? error.message : 'The DJ feedback could not be saved. Try again.', 'error');
    },
  });

  const resetMutation = useMutation({
    mutationFn: api.resetTasteFeedback,
    onSuccess: (result: TasteFeedbackResponse) => {
      queryClient.setQueryData(['taste-graph'], result.graph);
      queryClient.setQueryData(['taste-dj', currentTrackId], result.dj);
      void queryClient.invalidateQueries({ queryKey: ['taste-graph'] });
      void queryClient.invalidateQueries({ queryKey: ['taste-dj'] });
      showToast('DJ feedback reset. Picks are back to your play history only.', 'success');
    },
    onError: (error) => {
      showToast(error instanceof ApiError ? error.message : 'DJ feedback could not be reset. Try again.', 'error');
    },
  });

  if (graphQuery.isPending || djQuery.isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading your local taste graph" />
      </PageTransition>
    );
  }
  if (graphQuery.isError || djQuery.isError || !graphQuery.data || !djQuery.data) {
    const error = graphQuery.error || djQuery.error;
    return (
      <PageTransition>
        <ErrorState
          title="Taste and DJ could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your local listening graph could not be read.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => {
            void graphQuery.refetch();
            void djQuery.refetch();
          }}
        />
      </PageTransition>
    );
  }

  const graph = graphQuery.data;
  const dj = djQuery.data;
  const summary = graph.summary;
  const feedbackCounts = dj.feedback.counts;
  const hasFeedback = feedbackCounts.skipped + feedbackCounts.lessLikeTracks + feedbackCounts.lessLikeArtists + feedbackCounts.lessLikeGenres > 0;
  const playDjQueue = () => {
    if (dj.picks.length === 0) return;
    playTrack(dj.picks[0].trackId, dj.picks.map((pick) => pick.trackId), 'DJ queue — local taste graph');
    showToast(`DJ queue started with ${pluralize(dj.picks.length, 'local pick')}. Each pick shows its plain reason.`, 'success');
  };

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Listening, local only"
        title="Taste & DJ"
        subtitle="A taste graph from your real plays on this PC, plus a DJ queue of next picks with one plain reason each. Simple local rules. No network, no model call, no machine learning."
        actions={
          <span className="badge badge-glow" data-testid="taste-local-badge">
            <ShieldCheck size={13} aria-hidden="true" />
            Local only / offline
          </span>
        }
      />

      <div className="flex flex-col gap-8">
        <section aria-labelledby="taste-graph-heading" data-testid="taste-graph-panel">
          <SectionHeading
            title="Taste graph"
            id="taste-graph-heading"
            count={`${summary.countedPlays} counted ${summary.countedPlays === 1 ? 'play' : 'plays'}`}
            action={
              hasFeedback ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => resetMutation.mutate()}
                  disabled={resetMutation.isPending}
                  data-testid="taste-reset-feedback"
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  Reset DJ feedback
                </button>
              ) : undefined
            }
          />

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label="Real listening totals">
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-glow">
                <Activity size={13} aria-hidden="true" />
                Sessions
              </div>
              <div className="mt-1.5 text-[26px] font-semibold leading-none text-ink" data-testid="taste-session-count">
                {summary.sessionCount}
              </div>
              <div className="mt-1 text-[12px] text-soft">Started listens</div>
            </div>
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-glow">
                <Play size={13} aria-hidden="true" />
                Plays
              </div>
              <div className="mt-1.5 text-[26px] font-semibold leading-none text-ink" data-testid="taste-counted-plays">
                {summary.countedPlays}
              </div>
              <div className="mt-1 text-[12px] text-soft">Counted plays</div>
            </div>
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-glow">
                <ListMusic size={13} aria-hidden="true" />
                Finished
              </div>
              <div className="mt-1.5 text-[26px] font-semibold leading-none text-ink" data-testid="taste-completed-count">
                {summary.completedCount}
              </div>
              <div className="mt-1 text-[12px] text-soft">{summary.completionPercent}% of sessions</div>
            </div>
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-glow">
                <SkipForward size={13} aria-hidden="true" />
                Skips
              </div>
              <div className="mt-1.5 text-[26px] font-semibold leading-none text-ink" data-testid="taste-skipped-count">
                {summary.skippedCount}
              </div>
              <div className="mt-1 text-[12px] text-soft">Short skips before the play bar</div>
            </div>
            <div className="panel col-span-2 px-4 py-3 lg:col-span-1">
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.08em] text-glow">
                <Clock3 size={13} aria-hidden="true" />
                Listen time
              </div>
              <div className="mt-1.5 break-words text-[24px] font-semibold leading-none text-ink" data-testid="taste-listening-time">
                {formatListeningTime(summary.listeningMs)}
              </div>
              <div className="mt-1 text-[12px] text-soft">
                {pluralize(summary.uniqueTracks, 'track')} / {pluralize(summary.uniqueArtists, 'artist')} / {pluralize(summary.uniqueGenres, 'genre')}
              </div>
            </div>
          </div>

          {!graph.enoughData ? (
            <div className="mt-4 rounded-[12px] border border-line bg-surface px-4 py-4 sm:px-5" role="status" data-testid="taste-not-enough">
              <div className="flex items-start gap-3">
                <AudioLines size={20} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                <div>
                  <h3 className="text-[16px] font-semibold text-ink">Not enough plays yet</h3>
                  <p className="mt-1 text-[14px] leading-relaxed text-glow">{graph.message}</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-soft">
                    Real counts so far: {pluralize(summary.countedPlays, 'counted play')} from {pluralize(summary.sessionCount, 'session')},{' '}
                    {summary.completedCount} finished and {summary.skippedCount} short skips. Galaxy will not draw a made-up shape from too little data.
                  </p>
                  <Link to="/" className="btn btn-secondary btn-sm mt-3">
                    <Play size={14} aria-hidden="true" />
                    Play from the library
                  </Link>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-4 grid gap-4 lg:grid-cols-2" data-testid="taste-real-shape">
              <div className="panel min-w-0 px-4 py-4 sm:px-5" data-testid="taste-top-artists">
                <div className="flex items-center gap-2">
                  <Users size={16} className="text-glow" aria-hidden="true" />
                  <h3 className="section-title text-[16px]">Top artists</h3>
                </div>
                <ul className="mt-3 flex flex-col gap-3">
                  {graph.topArtists.map((entry) => (
                    <li key={entry.artist} data-testid={`taste-artist-${entry.artist}`}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-[14px] font-medium text-ink">{entry.artist}</span>
                        <span className="font-mono text-[12px] text-glow" data-testid={`taste-artist-rate-${entry.artist}`}>
                          {entry.finishPercent}% finished
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ground" aria-hidden="true">
                        <span className="taste-bar-fill" style={{ width: percentWidth(entry.finishPercent) }} />
                      </div>
                      <div className="mt-1 text-[12px] text-soft">
                        {entry.completed} finished of {pluralize(entry.sessions, 'session')} / {pluralize(entry.countedPlays, 'counted play')} / {pluralize(entry.skipped, 'short skip')}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="panel min-w-0 px-4 py-4 sm:px-5" data-testid="taste-top-genres">
                <div className="flex items-center gap-2">
                  <Music2 size={16} className="text-glow" aria-hidden="true" />
                  <h3 className="section-title text-[16px]">Top genres</h3>
                </div>
                {graph.topGenres.length === 0 ? (
                  <p className="mt-3 text-[13px] text-soft">No genres are set on the tracks you played yet.</p>
                ) : (
                  <ul className="mt-3 flex flex-col gap-3">
                    {graph.topGenres.map((entry) => (
                      <li key={entry.genre} data-testid={`taste-genre-${entry.genre}`}>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-[14px] font-medium text-ink">{entry.genre}</span>
                          <span className="font-mono text-[12px] text-glow">{entry.finishPercent}% finished</span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ground" aria-hidden="true">
                          <span className="taste-bar-fill" style={{ width: percentWidth(entry.finishPercent) }} />
                        </div>
                        <div className="mt-1 text-[12px] text-soft">
                          {entry.completed} finished of {pluralize(entry.sessions, 'session')} / {pluralize(entry.countedPlays, 'counted play')} / {pluralize(entry.skipped, 'short skip')}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="panel min-w-0 px-4 py-4 sm:px-5" data-testid="taste-top-tracks">
                <h3 className="section-title text-[16px]">Top tracks by real plays</h3>
                <ul className="mt-3 flex flex-col gap-2">
                  {graph.topTracks.map((entry) => (
                    <li key={entry.trackId} className="flex items-start justify-between gap-3 rounded-[8px] border border-line bg-ground px-3 py-2" data-testid={`taste-track-${entry.trackId}`}>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-ink">{entry.title}</div>
                        <div className="truncate text-[12px] text-soft">
                          {entry.artist}
                          {entry.genre ? ` / ${entry.genre}` : ''}
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-[11px] text-glow">
                        <div data-testid={`taste-track-plays-${entry.trackId}`}>{pluralize(entry.countedPlays, 'play')}</div>
                        <div className="text-soft">
                          {entry.completed} finished / {entry.skipped} skipped
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="panel min-w-0 px-4 py-4 sm:px-5" data-testid="taste-recent">
                <h3 className="section-title text-[16px]">Recent plays</h3>
                <ul className="mt-3 flex flex-col gap-2">
                  {graph.recent.map((entry) => (
                    <li key={entry.sessionId} className="flex items-start justify-between gap-3 rounded-[8px] border border-line bg-ground px-3 py-2">
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-ink">{entry.title}</div>
                        <div className="truncate text-[12px] text-soft">
                          {entry.artist} / {formatPlayedAt(entry.playedAt)}
                        </div>
                      </div>
                      <div className="shrink-0">
                        {entry.completed ? (
                          <FeedbackBadge tone="good">Finished</FeedbackBadge>
                        ) : entry.skipped ? (
                          <FeedbackBadge tone="warn">Skipped</FeedbackBadge>
                        ) : (
                          <FeedbackBadge tone="muted">Counted play</FeedbackBadge>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>

        <section aria-labelledby="dj-heading" data-testid="dj-panel">
          <SectionHeading
            title="DJ lite queue"
            id="dj-heading"
            count={dj.enoughData ? `${dj.picks.length} ${dj.picks.length === 1 ? 'pick' : 'picks'}` : 'waiting for plays'}
            action={
              <button type="button" className="btn btn-primary btn-sm" onClick={playDjQueue} disabled={dj.picks.length === 0} data-testid="dj-play">
                <Play size={14} aria-hidden="true" />
                Play DJ queue
              </button>
            }
          />

          <div className="panel px-4 py-4 sm:px-5" data-testid="dj-body">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-soft">
              <span className="badge badge-glow">
                <Sparkles size={12} aria-hidden="true" />
                Simple local rules
              </span>
              <span>No network. No model call. No machine learning. Reasons use only real counts from this PC.</span>
            </div>

            {!dj.enoughData ? (
              <div className="mt-4 rounded-[8px] border border-line bg-ground px-4 py-3" role="status" data-testid="dj-not-enough">
                <p className="text-[14px] font-medium text-ink">Not enough plays yet</p>
                <p className="mt-1 text-[13px] leading-relaxed text-glow">{dj.message}</p>
                <p className="mt-1 text-[12px] leading-relaxed text-soft">
                  The DJ queue stays empty until there are {dj.minPlays} counted plays. It will not invent a pick or a reason.
                </p>
              </div>
            ) : dj.picks.length === 0 ? (
              <div className="mt-4 rounded-[8px] border border-line bg-ground px-4 py-3" role="status" data-testid="dj-empty">
                <p className="text-[14px] font-medium text-ink">No picks are left after your feedback</p>
                <p className="mt-1 text-[13px] leading-relaxed text-glow">{dj.message}</p>
                <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={() => resetMutation.mutate()} disabled={resetMutation.isPending} data-testid="dj-reset-empty">
                  <RotateCcw size={14} aria-hidden="true" />
                  Reset DJ feedback
                </button>
              </div>
            ) : (
              <>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-soft">
                  <span data-testid="dj-rule-note">{dj.ruleNote}</span>
                  {hasFeedback ? (
                    <span className="font-mono text-[11px] text-glow" data-testid="dj-feedback-counts">
                      Feedback: {feedbackCounts.skipped} skipped / {feedbackCounts.lessLikeArtists} artists less-liked
                    </span>
                  ) : null}
                </div>
                <ol className="mt-3 flex flex-col gap-2" data-testid="dj-pick-list">
                  {dj.picks.map((pick, index) => (
                    <li
                      key={pick.trackId}
                      className="rounded-[10px] border border-line bg-ground px-3 py-3"
                      data-testid={`dj-pick-${index}`}
                      data-track-id={pick.trackId}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-mono text-[12px] text-glow">{pick.rank}.</span>
                            <span className="text-[14px] font-semibold text-ink">{pick.title}</span>
                            <span className="text-[13px] text-soft">{pick.artist}</span>
                          </div>
                          <div className="mt-0.5 text-[12px] text-soft">
                            {[pick.album, pick.genre].filter(Boolean).join(' / ') || 'From your library'}
                          </div>
                          <p className="mt-2 text-[13px] leading-relaxed text-glow" data-testid={`dj-reason-${index}`}>
                            {pick.reason}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => feedbackMutation.mutate({ action: 'skip', trackId: pick.trackId })}
                            disabled={feedbackMutation.isPending}
                            data-testid={`dj-skip-${index}`}
                            aria-label={`Skip ${pick.title}`}
                          >
                            <SkipForward size={14} aria-hidden="true" />
                            Skip
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => feedbackMutation.mutate({ action: 'less_like', trackId: pick.trackId })}
                            disabled={feedbackMutation.isPending}
                            data-testid={`dj-less-${index}`}
                            aria-label={`Less like ${pick.title}`}
                          >
                            <ThumbsDown size={14} aria-hidden="true" />
                            Less like this
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
        </section>
      </div>
    </PageTransition>
  );
}
