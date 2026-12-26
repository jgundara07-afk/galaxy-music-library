import { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import { clsx } from 'clsx';
import { formatClock } from '../lib/format';
import { getLyricProgress, lyricSeekTarget, type LyricsKind } from '../lib/lyrics';
import type { LyricLine } from '../lib/types';

interface ImmersiveLyricsProps {
  trackTitle: string;
  trackArtist: string;
  coverUrl: string | null;
  kind: LyricsKind;
  lines: LyricLine[];
  plain: string | null;
  offsetMs: number;
  currentTimeMs: number;
  durationMs: number;
  isPlaying: boolean;
  onSeek: (ms: number) => void;
  onTogglePlay: () => void;
  onClose: () => void;
}

/**
 * Immersive lyrics: darkened cover background, one large active line with dim
 * neighbours, and a gap progress bar that keeps filling across long
 * instrumental breaks. Plain lyrics never get a fake active line or timing.
 */
export function ImmersiveLyrics({
  trackTitle,
  trackArtist,
  coverUrl,
  kind,
  lines,
  plain,
  offsetMs,
  currentTimeMs,
  durationMs,
  isPlaying,
  onSeek,
  onTogglePlay,
  onClose,
}: ImmersiveLyricsProps) {
  const reducedMotion = useMemo(
    () => (typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) : false),
    [],
  );
  const progress = useMemo(() => getLyricProgress(lines, currentTimeMs, offsetMs), [lines, currentTimeMs, offsetMs]);
  const activeIndex = kind === 'synced' ? progress.activeIndex : -1;
  const activeLine = activeIndex >= 0 ? lines[activeIndex] : null;
  const previousLine = activeIndex > 0 ? lines[activeIndex - 1] : null;
  const nextLine = activeIndex >= 0 && activeIndex + 1 < lines.length ? lines[activeIndex + 1] : activeIndex < 0 ? lines[0] || null : null;
  const ended = durationMs > 0 && currentTimeMs >= durationMs;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key;
      let handled = true;
      if (key === 'Escape') {
        if (event.shiftKey) handled = false;
      }
      if (!handled) return;
      if (key === 'Escape') {
        onClose();
      } else if (key === ' ' || key === 'Spacebar') {
        onTogglePlay();
      } else if (key === 'ArrowRight') {
        onSeek(Math.min(durationMs > 0 ? durationMs : currentTimeMs + 5000, currentTimeMs + 5000));
      } else if (key === 'ArrowLeft') {
        onSeek(Math.max(0, currentTimeMs - 5000));
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (lines.length === 0) return;
        const target =
          key === 'ArrowDown'
            ? lines[Math.min(lines.length - 1, Math.max(0, activeIndex + 1))]
            : lines[Math.max(0, activeIndex - 1)];
        if (target) onSeek(lyricSeekTarget(target, offsetMs));
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeIndex, currentTimeMs, durationMs, lines, offsetMs, onClose, onSeek, onTogglePlay]);

  const plainLines = kind === 'plain' ? String(plain || '').split('\n').filter((line) => line.trim().length > 0) : [];

  return createPortal(
    <div
      className={clsx('immersive-overlay', reducedMotion && 'immersive-reduced-motion')}
      role="dialog"
      aria-modal="true"
      aria-label={`Immersive lyrics for ${trackTitle}`}
      data-testid="immersive-lyrics"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
    >
      {coverUrl ? <img className="immersive-cover" src={coverUrl} alt="" aria-hidden="true" draggable={false} /> : <div className="immersive-cover immersive-cover-fallback" aria-hidden="true" />}
      <div className="immersive-scrim" aria-hidden="true" />

      <div className="immersive-content">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#cbd5e1]">Immersive lyrics</div>
            <div className="mt-1 truncate text-[15px] font-semibold text-white">{trackTitle}</div>
            <div className="truncate text-[13px] text-[#cbd5e1]">{trackArtist}</div>
          </div>
          <button
            type="button"
            className="immersive-icon-btn"
            onClick={onClose}
            aria-label="Exit immersive mode"
            data-testid="immersive-close"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        <div className="immersive-stage">
          {kind === 'synced' ? (
            <>
              <div className="immersive-neighbors" aria-hidden={previousLine ? undefined : true}>
                {previousLine ? (
                  <button
                    type="button"
                    className="immersive-neighbor"
                    onClick={() => onSeek(lyricSeekTarget(previousLine, offsetMs))}
                    data-testid="immersive-prev-line"
                  >
                    {previousLine.text}
                  </button>
                ) : (
                  <span className="immersive-neighbor immersive-placeholder" aria-hidden="true">
                    &nbsp;
                  </span>
                )}
              </div>

              {activeLine ? (
                <button
                  type="button"
                  className="immersive-active-line"
                  onClick={() => onSeek(lyricSeekTarget(activeLine, offsetMs))}
                  data-testid="immersive-active-line"
                  data-time-ms={activeLine.timeMs}
                >
                  {activeLine.text}
                </button>
              ) : (
                <div className="immersive-active-line immersive-instrumental" data-testid="immersive-instrumental">
                  ♪
                </div>
              )}

              <div className="immersive-neighbors">
                {nextLine ? (
                  <button
                    type="button"
                    className="immersive-neighbor"
                    onClick={() => onSeek(lyricSeekTarget(nextLine, offsetMs))}
                    data-testid="immersive-next-line"
                  >
                    {nextLine.text}
                  </button>
                ) : (
                  <span className="immersive-neighbor immersive-placeholder" aria-hidden="true">
                    {ended ? 'End of track' : '\u00a0'}
                  </span>
                )}
              </div>
            </>
          ) : (
            <div className="immersive-plain-wrap" data-testid="immersive-plain">
              <div className="mb-4 rounded-full border border-[#5eead4]/50 bg-[#070b12]/70 px-3 py-1.5 text-center font-mono text-[11px] tracking-[0.02em] text-[#99f6e4]">
                Plain lyrics — timing is not available
              </div>
              <div className="immersive-plain-lines">
                {plainLines.map((line, index) => (
                  <p key={`${index}-${line}`}>{line}</p>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="immersive-footer">
          {kind === 'synced' ? (
            <div className="w-full max-w-2xl">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#cbd5e1]">
                <span data-testid="immersive-gap-label">
                  {progress.isLongGap
                    ? `Instrumental gap · ${(progress.gapMs / 1000).toFixed(1)} s — ${progress.percent}% filled`
                    : `Line progress — ${progress.percent}%`}
                </span>
                <span className="font-mono tabular-nums">
                  {formatClock(currentTimeMs)} / {formatClock(durationMs)}
                </span>
              </div>
              <div
                className="immersive-gap-track"
                role="progressbar"
                aria-label={progress.isLongGap ? 'Progress across the instrumental gap' : 'Progress to the next lyric line'}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                data-testid="immersive-gap-progress"
                data-long-gap={progress.isLongGap ? 'true' : 'false'}
                data-progress={progress.percent}
              >
                <span className="immersive-gap-fill" style={{ width: `${progress.percent}%` }} />
              </div>
            </div>
          ) : (
            <div className="w-full max-w-2xl">
              <div className="mb-2 flex items-center justify-between font-mono text-[12px] tabular-nums text-[#cbd5e1]">
                <span>Plain lyrics are not timed. No fake active line.</span>
                <span>
                  {formatClock(currentTimeMs)} / {formatClock(durationMs)}
                </span>
              </div>
              <div className="immersive-plain-track" aria-hidden="true" />
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button type="button" className="immersive-control" onClick={() => onSeek(Math.max(0, currentTimeMs - 5000))} aria-label="Seek back 5 seconds">
              <ChevronLeft size={18} aria-hidden="true" />
              5 s
            </button>
            <button
              type="button"
              className="immersive-control immersive-play"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              data-testid="immersive-play-toggle"
            >
              {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              className="immersive-control"
              onClick={() => onSeek(Math.min(durationMs > 0 ? durationMs : currentTimeMs + 5000, currentTimeMs + 5000))}
              aria-label="Seek forward 5 seconds"
            >
              5 s
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
          <p className="mt-3 text-center text-[12px] text-[#cbd5e1]" data-testid="immersive-keyboard-hints">
            Space play/pause · ←/→ seek 5 s · ↑/↓ previous or next line · Esc close
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
