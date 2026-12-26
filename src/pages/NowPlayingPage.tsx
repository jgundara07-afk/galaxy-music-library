import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Disc3,
  ExternalLink,
  ListMusic,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { formatClock, formatFileKind } from '../lib/format';
import { useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import { Artwork } from '../components/Artwork';
import { Slider } from '../components/Slider';
import { LyricsPanel } from '../components/LyricsPanel';
import { EqPanel } from '../components/EqPanel';
import { PageTransition } from '../components/Page';
import { EmptyState, LoadingState, SectionHeading } from '../components/States';

export function NowPlayingPage() {
  const { data: library, isPending } = useLibrary();
  const openEditor = useUiStore((state) => state.openEditor);

  const queue = usePlayerStore((state) => state.queue);
  const queueIndex = usePlayerStore((state) => state.queueIndex);
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);
  const currentTimeMs = usePlayerStore((state) => state.currentTimeMs);
  const durationMs = usePlayerStore((state) => state.durationMs);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const volume = usePlayerStore((state) => state.volume);
  const muted = usePlayerStore((state) => state.muted);
  const shuffle = usePlayerStore((state) => state.shuffle);
  const repeatMode = usePlayerStore((state) => state.repeatMode);
  const contextLabel = usePlayerStore((state) => state.contextLabel);
  const togglePlay = usePlayerStore((state) => state.togglePlay);
  const next = usePlayerStore((state) => state.next);
  const previous = usePlayerStore((state) => state.previous);
  const seek = usePlayerStore((state) => state.seek);
  const setVolume = usePlayerStore((state) => state.setVolume);
  const toggleMute = usePlayerStore((state) => state.toggleMute);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const cycleRepeat = usePlayerStore((state) => state.cycleRepeat);
  const jumpToQueueIndex = usePlayerStore((state) => state.jumpToQueueIndex);
  const removeFromQueue = usePlayerStore((state) => state.removeFromQueue);
  const clearQueue = usePlayerStore((state) => state.clearQueue);

  const [seekDraft, setSeekDraft] = useState<number | null>(null);

  useEffect(() => {
    setSeekDraft(null);
  }, [currentTrackId]);

  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);
  const currentTrack = currentTrackId !== null ? trackMap.get(currentTrackId) : undefined;

  const queueEntries = useMemo(
    () =>
      queue
        .map((id, index) => ({ id, index, track: trackMap.get(id) }))
        .filter((entry): entry is { id: number; index: number; track: NonNullable<typeof entry.track> } => Boolean(entry.track)),
    [queue, trackMap],
  );

  if (isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading now playing" />
      </PageTransition>
    );
  }

  if (currentTrackId === null || !currentTrack) {
    return (
      <PageTransition>
        <header className="mb-7">
          <div className="eyebrow mb-2">Now playing</div>
          <h1 className="page-title" data-testid="page-title">
            Now playing
          </h1>
        </header>
        <EmptyState
          icon={Disc3}
          title="Nothing playing yet"
          description="Choose a track from your library to start listening. Once something is playing, this page shows large artwork, full controls, and your queue."
          testId="now-playing-empty-state"
        >
          <Link to="/" className="btn btn-primary">
            <Play size={16} aria-hidden="true" />
            Browse library
          </Link>
          <Link to="/add" className="btn btn-secondary">
            Add music
          </Link>
        </EmptyState>
      </PageTransition>
    );
  }

  const totalMs = Math.max(1, durationMs || currentTrack.durationMs);
  const shownTime = seekDraft ?? currentTimeMs;
  const hasNext = queue.length > 0 && (queueIndex < queue.length - 1 || repeatMode === 'all');
  const canPrevious = queueIndex > 0 || repeatMode === 'all' || currentTimeMs > 3000;
  const volumeIcon = muted || volume === 0 ? <VolumeX size={19} aria-hidden="true" /> : volume < 0.5 ? <Volume1 size={19} aria-hidden="true" /> : <Volume2 size={19} aria-hidden="true" />;
  const repeatLabel = repeatMode === 'off' ? 'Repeat off' : repeatMode === 'all' ? 'Repeat queue' : 'Repeat one track';

  return (
    <PageTransition>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="eyebrow">Now playing</span>
          <span className="text-soft" aria-hidden="true">
            /
          </span>
          <span className="font-mono text-[12px] text-soft" data-testid="now-playing-context">
            {contextLabel}
          </span>
        </div>
        <Link to="/" className="btn btn-ghost btn-sm -mr-2 text-soft hover:text-ink">
          Back to library
        </Link>
      </div>

      <section className="grid gap-8 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)] lg:gap-10" aria-label="Current track">
        <div className="mx-auto w-full max-w-[360px] lg:mx-0">
          <Artwork
            src={currentTrack.coverUrl}
            alt={`${currentTrack.album || currentTrack.title} cover`}
            className="aspect-square w-full"
            glow={isPlaying}
            testId="now-playing-artwork"
          />
        </div>

        <div className="min-w-0">
          <h1 className="page-title" data-testid="now-playing-title">
            {currentTrack.title}
          </h1>
          <div className="mt-2 text-[20px] font-medium leading-snug text-ink" data-testid="now-playing-artist">
            {currentTrack.artist}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[14px] text-soft">
            {currentTrack.album && currentTrack.albumId != null ? (
              <Link to={`/albums/${currentTrack.albumId}`} className="inline-flex items-center gap-1.5 text-soft underline-offset-4 hover:text-ink hover:underline">
                <Disc3 size={15} aria-hidden="true" />
                {currentTrack.album}
              </Link>
            ) : (
              <span>No album tagged</span>
            )}
            <span aria-hidden="true">/</span>
            <span className="font-mono text-[12px]">{formatFileKind(currentTrack)}</span>
            {currentTrack.year ? (
              <>
                <span aria-hidden="true">/</span>
                <span className="font-mono text-[12px]">{currentTrack.year}</span>
              </>
            ) : null}
          </div>

          {currentTrack.needsReview ? (
            <div className="review-callout mt-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3" role="status">
              <div className="flex items-start gap-2.5">
                <AlertCircle size={17} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                <p className="text-[14px] leading-relaxed text-glow">
                  Metadata needs a quick check ({currentTrack.metadataConfidence} of 100).
                </p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => openEditor(currentTrack.id)}>
                <Pencil size={14} aria-hidden="true" />
                Fix metadata
              </button>
            </div>
          ) : null}

          <div className="mt-7 flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              className={clsx('icon-btn np-control', shuffle && 'is-active')}
              onClick={toggleShuffle}
              aria-label={shuffle ? 'Shuffle is on' : 'Shuffle is off'}
              aria-pressed={shuffle}
              title={shuffle ? 'Shuffle on' : 'Shuffle off'}
            >
              <Shuffle size={19} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn np-control" onClick={previous} disabled={!canPrevious} aria-label="Previous track" title="Previous">
              <SkipBack size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="player-play np-play"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              data-testid="now-playing-toggle"
            >
              {isPlaying ? <Pause size={26} aria-hidden="true" /> : <Play size={26} className="translate-x-[2px]" aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn np-control" onClick={next} disabled={!hasNext} aria-label="Next track" title="Next">
              <SkipForward size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={clsx('icon-btn np-control', repeatMode !== 'off' && 'is-active')}
              onClick={cycleRepeat}
              aria-label={`${repeatLabel}. Change repeat mode`}
              title={repeatLabel}
              data-testid="now-playing-repeat"
            >
              {repeatMode === 'one' ? <Repeat1 size={19} aria-hidden="true" /> : <Repeat size={19} aria-hidden="true" />}
            </button>
            <span className="ml-1 hidden font-mono text-[12px] text-soft sm:inline">{repeatLabel}</span>
          </div>

          <div className="mt-6">
            <Slider
              value={shownTime}
              max={totalMs}
              step={250}
              onValueChange={(value) => setSeekDraft(value)}
              onValueCommit={(value) => {
                seek(value);
                setSeekDraft(null);
              }}
              ariaLabel="Seek in current track"
              ariaValueText={`${formatClock(shownTime)} of ${formatClock(totalMs)}`}
              testId="now-playing-seek"
            />
            <div className="mt-2 flex items-center justify-between font-mono text-[12px] tabular-nums text-glow">
              <span data-testid="now-playing-current-time">{formatClock(shownTime)}</span>
              <span data-testid="now-playing-duration">{formatClock(totalMs)}</span>
            </div>
          </div>

          <div className="mt-5 flex items-center gap-2">
            <button type="button" className="icon-btn" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} title={muted ? 'Unmute' : 'Mute'}>
              {volumeIcon}
            </button>
            <div className="flex w-36 max-w-full items-center">
              <Slider
                value={muted ? 0 : Math.round(volume * 100)}
                max={100}
                step={1}
                onValueChange={(value) => setVolume(value / 100)}
                ariaLabel="Volume"
                ariaValueText={`${Math.round((muted ? 0 : volume) * 100)} percent`}
              />
            </div>
            <span className="ml-1 font-mono text-[12px] text-glow">{Math.round((muted ? 0 : volume) * 100)}%</span>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-soft">
            {currentTrack.sourceType === 'youtube' ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <ExternalLink size={13} aria-hidden="true" />
                  Imported from a YouTube link
                </span>
                {currentTrack.sourceUrl ? (
                  <a
                    href={currentTrack.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-glow underline underline-offset-4 hover:text-ink"
                  >
                    Open source video
                  </a>
                ) : null}
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck size={13} aria-hidden="true" />
                Local file in your Galaxy library
              </span>
            )}
          </div>
        </div>
      </section>

      <EqPanel />

      <LyricsPanel
        trackId={currentTrack.id}
        trackTitle={currentTrack.title}
        trackArtist={currentTrack.artist}
        coverUrl={currentTrack.coverUrl}
        durationMs={totalMs}
        currentTimeMs={currentTimeMs}
        isPlaying={isPlaying}
        onSeek={seek}
        onTogglePlay={togglePlay}
      />

      <section className="mt-10 border-t border-line pt-7" aria-labelledby="queue-heading">
        <SectionHeading
          title="Queue"
          id="queue-heading"
          count={`${queueEntries.length} ${queueEntries.length === 1 ? 'track' : 'tracks'}`}
          action={
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearQueue} disabled={queue.length === 0} data-testid="clear-queue">
              <X size={14} aria-hidden="true" />
              Clear queue
            </button>
          }
        />

        {queueEntries.length === 0 ? (
          <div className="panel flex items-center gap-3 px-4 py-4 text-[14px] text-glow">
            <ListMusic size={18} className="shrink-0" aria-hidden="true" />
            The queue is empty. Play a track or album to fill it.
          </div>
        ) : (
          <ul className="flex flex-col gap-1" data-testid="queue-list">
            {queueEntries.map((entry) => {
              const isCurrent = entry.id === currentTrackId;
              return (
                <li
                  key={`${entry.id}-${entry.index}`}
                  className={clsx(
                    'flex items-center gap-3 rounded-[8px] px-2 py-2 transition-colors duration-150',
                    isCurrent ? 'bg-surface shadow-[inset_2px_0_0_var(--color-bright)]' : 'hover:bg-surface/60',
                  )}
                  aria-current={isCurrent ? 'true' : undefined}
                  data-testid={`queue-item-${entry.index}`}
                >
                  <button
                    type="button"
                    className="track-index-btn"
                    onClick={() => jumpToQueueIndex(entry.index)}
                    aria-label={isCurrent && isPlaying ? `Pause ${entry.track.title}` : `Play ${entry.track.title} from queue`}
                  >
                    {isCurrent && isPlaying ? (
                      <span className="bars" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                    ) : (
                      <Play size={14} aria-hidden="true" />
                    )}
                  </button>
                  <Artwork src={entry.track.coverUrl} alt={`${entry.track.album || entry.track.title} cover`} className="h-10 w-10" rounded="control" />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      className="block w-full truncate text-left text-[14px] font-medium text-ink hover:underline"
                      onClick={() => jumpToQueueIndex(entry.index)}
                      title={entry.track.title}
                    >
                      {entry.track.title}
                    </button>
                    <div className="truncate text-[12px] text-soft">
                      {entry.track.artist}
                      {isCurrent ? ' / Now playing' : ''}
                    </div>
                  </div>
                  <span className="track-duration hidden sm:inline">{formatClock(entry.track.durationMs)}</span>
                  <button
                    type="button"
                    className="icon-btn is-danger h-8 w-8"
                    onClick={() => removeFromQueue(entry.index)}
                    aria-label={`Remove ${entry.track.title} from queue`}
                    title="Remove from queue"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </PageTransition>
  );
}
