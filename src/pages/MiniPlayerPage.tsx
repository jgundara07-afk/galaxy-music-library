import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { GripHorizontal, Heart, Minus, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { formatClock } from '../lib/format';
import { LIBRARY_KEY, useLibrary } from '../lib/queries';
import { isTauriRuntime, MINI_PREVIEW_LABEL, tauriInvoke } from '../lib/miniPlayer';
import type { PlayerNowPlayingData } from '../lib/types';
import { Artwork } from '../components/Artwork';
import { Slider } from '../components/Slider';

/**
 * Small always-on-top mini player route.
 *
 * This route is NOT a second player: it has no audio engine. It polls the live
 * player report from the local backend and sends commands to the main Galaxy
 * window through the same backend command channel (the same channel the MCP
 * playback tools use). If the main player window is not open, it shows
 * "Nothing playing" and does not invent state.
 */
export function MiniPlayerPage() {
  const queryClient = useQueryClient();
  const { data: library } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scrubDraft, setScrubDraft] = useState<number | null>(null);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [inTauri] = useState(() => isTauriRuntime());

  const nowPlayingQuery = useQuery<PlayerNowPlayingData>({
    queryKey: ['mini-now-playing'],
    queryFn: api.playerNowPlaying,
    refetchInterval: 350,
    refetchIntervalInBackground: true,
    retry: false,
  });
  const report = nowPlayingQuery.data?.report ?? null;
  const track = report?.currentTrackId != null ? library?.tracks.find((entry) => entry.id === report.currentTrackId) : undefined;
  const liked = Boolean(track?.liked);
  const hasTrack = report?.currentTrackId != null;
  const isPlaying = Boolean(report?.isPlaying);
  const durationMs = Math.max(1, Number(report?.durationMs) || Number(track?.durationMs) || 0);
  const currentTimeMs = Math.max(0, Number(report?.currentTimeMs) || 0);
  const volume = Number.isFinite(Number(report?.volume)) ? Number(report?.volume) : 0;
  const shownTime = scrubDraft ?? currentTimeMs;

  useEffect(() => {
    setScrubDraft(null);
  }, [report?.currentTrackId]);

  useEffect(() => {
    if (volumeDraft === null) return;
    const timer = window.setTimeout(() => setVolumeDraft(null), 1800);
    return () => window.clearTimeout(timer);
  }, [volumeDraft]);

  const runCommand = async (payload: Record<string, unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await api.sendPlayerCommand({ type: 'control_playback', ...payload });
      await nowPlayingQuery.refetch();
      if (payload.action === 'set_liked') {
        await queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      }
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `${err.message}${err.recovery ? ` ${err.recovery}` : ''}`
          : 'The player command could not run. Keep the main Galaxy window open and try again.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const hideToTray = async () => {
    if (!inTauri) {
      setError('Tray collapse needs the desktop shell. blocked: needs Jatin on Windows.');
      return;
    }
    setError(null);
    await tauriInvoke('hide_mini_player');
  };

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button, input, [role="slider"]')) return;
    if (inTauri) void tauriInvoke('mini_start_dragging');
  };

  const endDrag = () => {
    if (inTauri) void tauriInvoke('mini_snap');
  };

  return (
    <div className="mini-page" data-testid="mini-player-page">
      <div
        className="mini-card panel"
        data-testid="mini-player"
        data-tauri={inTauri ? 'true' : 'false'}
        onPointerDown={startDrag}
        onPointerUp={endDrag}
      >
        <div className="mini-drag-row" data-testid="mini-drag-row" title="Drag to move. Release near an edge to snap.">
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-soft">
            <GripHorizontal size={13} aria-hidden="true" />
            Galaxy mini
          </span>
          <button
            type="button"
            className="mini-hide-btn"
            onClick={() => void hideToTray()}
            aria-label="Hide mini player to tray"
            title="Hide to tray"
            data-testid="mini-hide-to-tray"
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-2.5">
          <Artwork
            src={track?.coverUrl}
            alt={hasTrack ? `${report?.title || track?.title || 'Track'} cover` : 'No track playing'}
            className="h-[50px] w-[50px] shrink-0"
            rounded="control"
            glow={isPlaying && hasTrack}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold leading-tight text-ink" data-testid="mini-title">
              {hasTrack ? report?.title || track?.title || 'Track unavailable' : 'Nothing playing'}
            </div>
            <div className="truncate text-[12px] leading-tight text-glow" data-testid="mini-artist">
              {hasTrack ? report?.artist || track?.artist || 'Unknown artist' : 'Start a track in Galaxy'}
            </div>
          </div>
          <button
            type="button"
            className={clsx('icon-btn mini-like', liked && 'is-active')}
            onClick={() => {
              if (track) void runCommand({ action: 'set_liked', trackId: track.id, liked: !liked });
            }}
            disabled={!track || busy}
            aria-label={liked ? 'Unlike current track' : 'Like current track'}
            aria-pressed={liked}
            title={liked ? 'Unlike' : 'Like'}
            data-testid="mini-like"
          >
            <Heart size={18} fill={liked ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
        </div>

        <div className="mini-controls-row">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              className="icon-btn mini-icon"
              onClick={() => void runCommand({ action: 'previous' })}
              disabled={!hasTrack || busy}
              aria-label="Previous track"
              title="Previous"
              data-testid="mini-prev"
            >
              <SkipBack size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mini-play-btn"
              onClick={() => void runCommand({ action: 'toggle' })}
              disabled={!hasTrack || busy}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              title={isPlaying ? 'Pause' : 'Play'}
              data-testid="mini-play-toggle"
            >
              {isPlaying ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="icon-btn mini-icon"
              onClick={() => void runCommand({ action: 'next' })}
              disabled={!hasTrack || busy}
              aria-label="Next track"
              title="Next"
              data-testid="mini-next"
            >
              <SkipForward size={16} aria-hidden="true" />
            </button>
          </div>

          <span className="w-8 shrink-0 text-right font-mono text-[10px] tabular-nums text-glow" data-testid="mini-current-time">
            {formatClock(shownTime)}
          </span>
          <Slider
            value={Math.min(durationMs, shownTime)}
            max={durationMs}
            step={250}
            onValueChange={(value) => setScrubDraft(value)}
            onValueCommit={(value) => {
              void runCommand({ action: 'seek', seekSeconds: value / 1000 }).then((ok) => {
                if (ok) setScrubDraft(null);
              });
            }}
            ariaLabel="Scrub current track"
            ariaValueText={`${formatClock(shownTime)} of ${formatClock(durationMs)}`}
            disabled={!hasTrack || busy}
            testId="mini-seek"
          />
          <span className="w-8 shrink-0 font-mono text-[10px] tabular-nums text-glow" data-testid="mini-duration">
            {formatClock(durationMs)}
          </span>

          <span className="ml-0.5 shrink-0 text-glow" aria-hidden="true">
            {volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </span>
          <div className="mini-volume">
            <Slider
              value={volumeDraft ?? Math.round(Math.max(0, Math.min(1, volume)) * 100)}
              max={100}
              step={1}
              onValueChange={(value) => setVolumeDraft(value)}
              onValueCommit={(value) => {
                void runCommand({ action: 'volume', volume: value / 100 }).then((ok) => {
                  if (ok) setVolumeDraft(null);
                });
              }}
              ariaLabel="Mini player volume"
              ariaValueText={`${Math.round(volume * 100)} percent`}
              disabled={!hasTrack || busy}
              testId="mini-volume"
            />
          </div>
        </div>

        {error ? (
          <p className="mini-error" role="alert" data-testid="mini-error">
            {error}
          </p>
        ) : null}
        {nowPlayingQuery.isError && !error ? (
          <p className="mini-error" role="alert" data-testid="mini-error">
            The local backend is not reachable. Controls stay off until it returns.
          </p>
        ) : null}
      </div>

      {!inTauri ? (
        <p className="mini-preview-note" data-testid="mini-preview-note">
          {MINI_PREVIEW_LABEL}
        </p>
      ) : null}
    </div>
  );
}
