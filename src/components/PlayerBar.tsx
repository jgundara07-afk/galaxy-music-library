import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ListMusic, Pause, PictureInPicture2, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react';
import { clsx } from 'clsx';
import { formatClock } from '../lib/format';
import { openMiniPlayer } from '../lib/miniPlayer';
import { usePlayerStore } from '../lib/playerStore';
import { useLibrary } from '../lib/queries';
import { Artwork } from './Artwork';
import { Slider } from './Slider';

export function PlayerBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: library } = useLibrary();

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
  const togglePlay = usePlayerStore((state) => state.togglePlay);
  const next = usePlayerStore((state) => state.next);
  const previous = usePlayerStore((state) => state.previous);
  const seek = usePlayerStore((state) => state.seek);
  const setVolume = usePlayerStore((state) => state.setVolume);
  const toggleMute = usePlayerStore((state) => state.toggleMute);
  const toggleShuffle = usePlayerStore((state) => state.toggleShuffle);
  const cycleRepeat = usePlayerStore((state) => state.cycleRepeat);

  const [seekDraft, setSeekDraft] = useState<number | null>(null);

  useEffect(() => {
    setSeekDraft(null);
  }, [currentTrackId]);

  const currentTrack = currentTrackId !== null ? library?.tracks.find((track) => track.id === currentTrackId) : undefined;
  const totalMs = Math.max(1, durationMs || currentTrack?.durationMs || 0);
  const shownTime = seekDraft ?? currentTimeMs;
  const hasTrack = currentTrackId !== null;
  const hasQueue = queue.length > 0;
  const hasNext = hasQueue && (queueIndex < queue.length - 1 || repeatMode === 'all');
  const canPrevious = hasTrack && (queueIndex > 0 || repeatMode === 'all' || currentTimeMs > 3000);
  const onNowPlaying = location.pathname === '/now-playing';

  const volumeIcon = muted || volume === 0 ? <VolumeX size={18} aria-hidden="true" /> : volume < 0.5 ? <Volume1 size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />;
  const repeatLabel = repeatMode === 'off' ? 'Repeat is off' : repeatMode === 'all' ? 'Repeat all is on' : 'Repeat one is on';

  return (
    <div className="player-wrap">
      <div className="player-pill" role="region" aria-label="Playback player" data-testid="player-bar">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            className="player-art-btn"
            onClick={() => navigate(hasTrack ? '/now-playing' : '/')}
            aria-label={hasTrack ? 'Open now playing' : 'Open library'}
            title={hasTrack ? 'Open now playing' : 'Open library'}
          >
            <Artwork
              src={currentTrack?.coverUrl}
              alt={currentTrack ? `${currentTrack.album || currentTrack.title} cover` : 'No track playing'}
              className="h-12 w-12"
              rounded="control"
              glow={isPlaying && hasTrack}
            />
          </button>
          <div className="min-w-0 flex-1">
            {hasTrack && currentTrack ? (
              <>
                <Link
                  to="/now-playing"
                  className="block truncate text-[14px] font-semibold text-ink hover:underline"
                  title={currentTrack.title}
                >
                  {currentTrack.title}
                </Link>
                <div className="truncate text-[12px] text-glow" title={currentTrack.artist}>
                  {currentTrack.artist}
                </div>
              </>
            ) : hasTrack ? (
              <>
                <div className="truncate text-[14px] font-semibold text-ink">Track unavailable</div>
                <div className="truncate text-[12px] text-glow">It was removed from your library</div>
              </>
            ) : (
              <>
                <div className="truncate text-[14px] font-semibold text-ink">Nothing playing</div>
                <div className="truncate text-[12px] text-glow">Pick a track from your library</div>
              </>
            )}
          </div>

          <div className="player-mobile-controls items-center gap-1">
            <button
              type="button"
              className="icon-btn"
              onClick={togglePlay}
              disabled={!hasTrack && !hasQueue}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn" onClick={next} disabled={!hasTrack && !hasQueue} aria-label="Next track">
              <SkipForward size={20} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="player-center flex min-w-0 flex-col items-center justify-center gap-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={clsx('icon-btn', shuffle && 'is-active')}
              onClick={toggleShuffle}
              aria-label={shuffle ? 'Shuffle is on' : 'Shuffle is off'}
              aria-pressed={shuffle}
              title={shuffle ? 'Shuffle on' : 'Shuffle off'}
            >
              <Shuffle size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={previous}
              disabled={!canPrevious}
              aria-label="Previous track"
              title="Previous"
            >
              <SkipBack size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="player-play"
              onClick={togglePlay}
              disabled={!hasTrack && !hasQueue}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              data-testid="player-toggle"
            >
              {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" className="translate-x-[1px]" />}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={next}
              disabled={!hasTrack || !hasNext}
              aria-label="Next track"
              title="Next"
            >
              <SkipForward size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={clsx('icon-btn', repeatMode !== 'off' && 'is-active')}
              onClick={cycleRepeat}
              aria-label={`${repeatLabel}. Change repeat mode`}
              title={repeatLabel}
            >
              {repeatMode === 'one' ? <Repeat1 size={16} aria-hidden="true" /> : <Repeat size={16} aria-hidden="true" />}
            </button>
          </div>

          <div className="flex w-full items-center gap-2">
            <span className="w-9 text-right font-mono text-[12px] tabular-nums text-glow" data-testid="player-current-time">
              {formatClock(shownTime)}
            </span>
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
              disabled={!hasTrack}
              testId="player-seek"
            />
            <span className="w-9 font-mono text-[12px] tabular-nums text-glow" data-testid="player-duration">
              {formatClock(totalMs)}
            </span>
          </div>
        </div>

        <div className="player-right flex items-center justify-end gap-1">
          <button
            type="button"
            className="icon-btn"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute' : 'Mute'}
            title={muted ? 'Unmute' : 'Mute'}
          >
            {volumeIcon}
          </button>
          <div className="player-volume flex w-24 items-center">
            <Slider
              value={muted ? 0 : Math.round(volume * 100)}
              max={100}
              step={1}
              onValueChange={(value) => setVolume(value / 100)}
              ariaLabel="Volume"
              ariaValueText={`${Math.round((muted ? 0 : volume) * 100)} percent`}
            />
          </div>
          <button
            type="button"
            className="icon-btn ml-1"
            onClick={() => void openMiniPlayer()}
            aria-label="Open mini player"
            title="Open mini player window"
            data-testid="open-mini-player"
          >
            <PictureInPicture2 size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={clsx('icon-btn ml-1', onNowPlaying && 'is-active')}
            onClick={() => navigate('/now-playing')}
            aria-label={`Open now playing and queue, ${queue.length} ${queue.length === 1 ? 'item' : 'items'}`}
            title="Now playing and queue"
            data-testid="open-queue"
          >
            <ListMusic size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
