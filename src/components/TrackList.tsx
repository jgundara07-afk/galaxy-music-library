import { useRef, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertCircle, Heart, Link2, Music2, Play } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY } from '../lib/queries';
import type { LibraryData, SearchSnippet, Track } from '../lib/types';
import { formatClock } from '../lib/format';
import { normaliseQualityLabel, qualityLabelText } from '../lib/quality';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import { Artwork } from './Artwork';
import { TrackActionsMenu } from './TrackActionsMenu';

function LikeButton({ track }: { track: Track }) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const mutation = useMutation({
    mutationFn: (liked: boolean) => api.setLiked(track.id, liked),
    onMutate: async (liked) => {
      await queryClient.cancelQueries({ queryKey: LIBRARY_KEY });
      const previous = queryClient.getQueryData<LibraryData>(LIBRARY_KEY);
      queryClient.setQueryData<LibraryData>(LIBRARY_KEY, (current) =>
        current ? { ...current, tracks: current.tracks.map((item) => (item.id === track.id ? { ...item, liked } : item)) } : current,
      );
      return { previous };
    },
    onError: (error, _liked, context) => {
      if (context?.previous) queryClient.setQueryData(LIBRARY_KEY, context.previous);
      showToast(error instanceof ApiError ? error.message : 'That like could not be saved. Try again.', 'error');
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['smart-views'] });
    },
  });
  return (
    <button
      type="button"
      className={clsx('icon-btn like-btn h-8 w-8', track.liked && 'is-liked')}
      aria-label={track.liked ? `Unlike ${track.title}` : `Like ${track.title}`}
      aria-pressed={track.liked}
      title={track.liked ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
      data-testid={`track-like-${track.id}`}
      disabled={mutation.isPending}
      onClick={(event) => {
        event.stopPropagation();
        mutation.mutate(!track.liked);
      }}
    >
      <Heart size={16} fill={track.liked ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  );
}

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
  snippets?: Record<number, SearchSnippet>;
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
  snippets?: Record<number, SearchSnippet>;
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
  snippets,
}: TrackRowProps) {
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);
  const snippet = snippets?.[track.id];
  const lyricsMatch = Boolean(snippet?.fields?.includes('lyrics'));
  const lyricsHitText = snippet?.lyricsSnippet ? snippet.lyricsSnippet.replace(/\[([^\]]+)\]/g, '$1') : undefined;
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
            <span
              className={clsx('badge shrink-0', normaliseQualityLabel(track.qualityLabel) === 'unknown' ? 'badge-muted' : 'max-sm:!px-1.5 max-sm:!text-[10px]')}
              title={`Quality label: ${qualityLabelText(track.qualityLabel)}. Evidence only, not a verdict.`}
              data-testid={`track-quality-badge-${track.id}`}
              data-label={track.qualityLabel || 'unknown'}
            >
              {qualityLabelText(track.qualityLabel)}
            </span>
            {lyricsMatch ? (
              <span className="badge badge-glow" title={lyricsHitText ? `Lyrics match: ${lyricsHitText}` : 'Matched in lyrics'} data-testid={`track-lyrics-badge-${track.id}`}>
                <Music2 size={11} aria-hidden="true" />
                Lyrics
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

      <div role="cell" className="flex items-center justify-end gap-0.5">
        <LikeButton track={track} />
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
  snippets,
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
              snippets={snippets}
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
                  snippets={snippets}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
