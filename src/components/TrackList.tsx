import { useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertCircle, Link2, Play } from 'lucide-react';
import { clsx } from 'clsx';
import type { Track } from '../lib/types';
import { formatClock } from '../lib/format';
import { usePlayerStore } from '../lib/playerStore';
import { Artwork } from './Artwork';
import { TrackActionsMenu } from './TrackActionsMenu';

interface TrackListProps {
  tracks: Track[];
  contextIds: number[];
  contextLabel: string;
  showAlbum?: boolean;
  showArtwork?: boolean;
  numberedBy?: 'index' | 'trackNumber';
  playlistId?: number;
  onMove?: (trackId: number, direction: 'up' | 'down') => void;
  onRemoveFromPlaylist?: (trackId: number) => void;
  emptyState?: ReactNode;
  testId?: string;
  ariaLabel?: string;
  virtualizeThreshold?: number;
}

function TrackHead({ showAlbum, showArtwork }: { showAlbum: boolean; showArtwork: boolean }) {
  return (
    <div className="track-head" role="row">
      <div role="columnheader" aria-label="Play" />
      <div role="columnheader" className="track-col-title">
        Title
      </div>
      {showAlbum ? (
        <div role="columnheader" className="track-col-album">
          Album
        </div>
      ) : null}
      <div role="columnheader" className="track-col-duration text-right">
        Time
      </div>
      <div role="columnheader" aria-label="Actions" />
    </div>
  );
}

interface TrackRowProps {
  track: Track;
  rowIndex: number;
  displayIndex: string;
  contextIds: number[];
  contextLabel: string;
  showAlbum: boolean;
  showArtwork: boolean;
  playlistId?: number;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: (trackId: number, direction: 'up' | 'down') => void;
  onRemoveFromPlaylist?: (trackId: number) => void;
}

function TrackRow({
  track,
  rowIndex,
  displayIndex,
  contextIds,
  contextLabel,
  showAlbum,
  showArtwork,
  playlistId,
  canMoveUp,
  canMoveDown,
  onMove,
  onRemoveFromPlaylist,
}: TrackRowProps) {
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const playTrack = usePlayerStore((state) => state.playTrack);
  const togglePlay = usePlayerStore((state) => state.togglePlay);
  const isCurrent = currentTrackId === track.id;

  const handlePlayButton = () => {
    if (isCurrent) togglePlay();
    else playTrack(track.id, contextIds, contextLabel);
  };

  return (
    <div
      className={clsx('track-row', isCurrent && 'is-current')}
      role="row"
      aria-rowindex={rowIndex + 2}
      aria-current={isCurrent ? 'true' : undefined}
      data-testid={`track-row-${track.id}`}
      data-track-id={track.id}
    >
      <div role="cell" className="flex items-center justify-center">
        <button
          type="button"
          className="track-index-btn"
          onClick={handlePlayButton}
          aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
          data-testid={`track-play-${track.id}`}
        >
          {isCurrent && isPlaying ? (
            <span className="bars" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          ) : isCurrent ? (
            <Play size={14} className="play-glyph always" aria-hidden="true" />
          ) : (
            <>
              <span className="index-glyph font-mono">{displayIndex}</span>
              <Play size={14} className="play-glyph" aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      <div role="cell" className="flex min-w-0 items-center gap-3">
        {showArtwork ? <Artwork src={track.coverUrl} alt={`${track.album || track.title} cover`} className="h-10 w-10" rounded="control" /> : null}
        <div className="min-w-0 flex-1">
          <button
            type="button"
            className="track-title-btn"
            onClick={() => playTrack(track.id, contextIds, contextLabel)}
            title={track.title}
          >
            {track.title}
          </button>
          <div className="mt-0.5 flex min-w-0 items-center gap-2">
            <span className="truncate text-[12px] text-soft">{track.artist}</span>
            {track.needsReview ? (
              <span className="badge badge-glow" title={`Metadata confidence ${track.metadataConfidence} out of 100`}>
                <AlertCircle size={11} aria-hidden="true" />
                Review
              </span>
            ) : null}
            {track.sourceType === 'youtube' ? (
              <span className="badge" title="Imported from a permitted YouTube link">
                <Link2 size={11} aria-hidden="true" />
                Link
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {showAlbum ? (
        <div role="cell" className="track-col-album min-w-0 truncate text-[14px] text-soft" title={track.album || undefined}>
          {track.album || '—'}
        </div>
      ) : null}

      <div role="cell" className="track-col-duration track-duration text-right" aria-label={`${Math.round(track.durationMs / 1000)} seconds`}>
        {formatClock(track.durationMs)}
      </div>

      <div role="cell" className="flex items-center justify-end">
        <TrackActionsMenu
          track={track}
          playlistId={playlistId}
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onMove={(direction) => onMove?.(track.id, direction)}
          onRemoveFromPlaylist={() => onRemoveFromPlaylist?.(track.id)}
        />
      </div>
    </div>
  );
}

export function TrackList({
  tracks,
  contextIds,
  contextLabel,
  showAlbum = true,
  showArtwork = true,
  numberedBy = 'index',
  playlistId,
  onMove,
  onRemoveFromPlaylist,
  emptyState,
  testId,
  ariaLabel,
  virtualizeThreshold = 40,
}: TrackListProps) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const shouldVirtualize = tracks.length > virtualizeThreshold;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? tracks.length : 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });

  if (tracks.length === 0) {
    return <>{emptyState ?? null}</>;
  }

  const displayIndexFor = (track: Track, index: number) => {
    if (numberedBy === 'trackNumber' && track.trackNumber != null) return String(track.trackNumber);
    return String(index + 1);
  };

  const listClass = clsx('track-list', !showAlbum && 'no-album');

  if (!shouldVirtualize) {
    return (
      <div className={listClass} role="table" aria-label={ariaLabel || `${contextLabel} tracks`} aria-rowcount={tracks.length + 1} data-testid={testId}>
        <TrackHead showAlbum={showAlbum} showArtwork={showArtwork} />
        <div role="rowgroup">
          {tracks.map((track, index) => (
            <TrackRow
              key={track.id}
              track={track}
              rowIndex={index}
              displayIndex={displayIndexFor(track, index)}
              contextIds={contextIds}
              contextLabel={contextLabel}
              showAlbum={showAlbum}
              showArtwork={showArtwork}
              playlistId={playlistId}
              canMoveUp={index > 0}
              canMoveDown={index < tracks.length - 1}
              onMove={onMove}
              onRemoveFromPlaylist={onRemoveFromPlaylist}
            />
          ))}
        </div>
      </div>
    );
  }

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div className={listClass} role="table" aria-label={ariaLabel || `${contextLabel} tracks`} aria-rowcount={tracks.length + 1} data-testid={testId}>
      <div ref={parentRef} className="track-scroll" data-testid={testId ? `${testId}-scroll` : undefined}>
        <TrackHead showAlbum={showAlbum} showArtwork={showArtwork} />
        <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
          {virtualItems.map((virtualRow) => {
            const track = tracks[virtualRow.index];
            if (!track) return null;
            return (
              <div
                key={track.id}
                role="presentation"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: virtualRow.size,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                <TrackRow
                  track={track}
                  rowIndex={virtualRow.index}
                  displayIndex={displayIndexFor(track, virtualRow.index)}
                  contextIds={contextIds}
                  contextLabel={contextLabel}
                  showAlbum={showAlbum}
                  showArtwork={showArtwork}
                  playlistId={playlistId}
                  canMoveUp={virtualRow.index > 0}
                  canMoveDown={virtualRow.index < tracks.length - 1}
                  onMove={onMove}
                  onRemoveFromPlaylist={onRemoveFromPlaylist}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
