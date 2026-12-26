import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Disc3, ListPlus, Play } from 'lucide-react';
import { ApiError } from '../lib/api';
import { formatTotalDuration, pluralize } from '../lib/format';
import { albumQualitySummaryForTracks } from '../lib/quality';
import { useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import { Artwork } from '../components/Artwork';
import { PageTransition } from '../components/Page';
import { TrackList } from '../components/TrackList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';

export function AlbumDetailPage() {
  const { albumId } = useParams();
  const numericId = Number(albumId);
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const playTrack = usePlayerStore((state) => state.playTrack);
  const addToQueue = usePlayerStore((state) => state.addToQueue);
  const showToast = useUiStore((state) => state.showToast);

  const album = library?.albums.find((item) => item.id === numericId);

  const tracks = useMemo(() => {
    if (!library) return [];
    return library.tracks
      .filter((track) => track.albumId === numericId)
      .sort(
        (a, b) =>
          (a.discNumber ?? 1) - (b.discNumber ?? 1) ||
          (a.trackNumber ?? 9999) - (b.trackNumber ?? 9999) ||
          a.title.localeCompare(b.title),
      );
  }, [library, numericId]);

  const contextIds = useMemo(() => tracks.map((track) => track.id), [tracks]);
  const qualitySummary = useMemo(() => albumQualitySummaryForTracks(tracks), [tracks]);

  if (isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading album" />
      </PageTransition>
    );
  }

  if (isError) {
    return (
      <PageTransition>
        <ErrorState
          title="This album could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your library could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      </PageTransition>
    );
  }

  if (!album) {
    return (
      <PageTransition>
        <EmptyState
          icon={Disc3}
          title="Album not found"
          description="This album is not in your library anymore. It may have been removed or re-tagged."
        >
          <Link to="/albums" className="btn btn-primary">
            Back to albums
          </Link>
        </EmptyState>
      </PageTransition>
    );
  }

  const playAll = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0].id, contextIds, album.title);
  };

  const queueAll = () => {
    if (tracks.length === 0) return;
    tracks.forEach((track) => addToQueue(track.id));
    showToast(`Added ${pluralize(tracks.length, 'track')} from “${album.title}” to the queue.`, 'success');
  };

  return (
    <PageTransition>
      <div className="mb-6">
        <Link to="/albums" className="btn btn-ghost btn-sm -ml-2 text-soft hover:text-ink">
          <ArrowLeft size={16} aria-hidden="true" />
          All albums
        </Link>
      </div>

      <header className="mb-8 flex flex-col gap-6 sm:flex-row sm:items-end">
        <Artwork src={album.coverUrl} alt={`${album.title} cover`} className="h-[180px] w-[180px] sm:h-[200px] sm:w-[200px]" glow />
        <div className="min-w-0 flex-1">
          <div className="eyebrow mb-2">Album</div>
          <h1 className="page-title" data-testid="page-title">
            {album.title}
          </h1>
          <div className="mt-2 text-[20px] font-medium leading-snug text-ink">{album.artist}</div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-soft">
            {album.year ? (
              <>
                <span className="font-mono text-[12px]">{album.year}</span>
                <span aria-hidden="true">/</span>
              </>
            ) : null}
            <span>{pluralize(album.trackCount, 'track')}</span>
            <span aria-hidden="true">/</span>
            <span>{formatTotalDuration(album.totalDurationMs)}</span>
          </div>
          <p
            className="mt-2 text-[12px] leading-relaxed text-glow"
            data-testid="album-quality-summary"
            data-weakest={qualitySummary.weakestLabel || 'unknown'}
          >
            Quality: {qualitySummary.text}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" onClick={playAll} disabled={tracks.length === 0} data-testid="play-album">
              <Play size={16} aria-hidden="true" />
              Play album
            </button>
            <button type="button" className="btn btn-secondary" onClick={queueAll} disabled={tracks.length === 0}>
              <ListPlus size={16} aria-hidden="true" />
              Add to queue
            </button>
          </div>
        </div>
      </header>

      <TrackList
        tracks={tracks}
        contextIds={contextIds}
        contextLabel={album.title}
        numberedBy="trackNumber"
        showAlbum={false}
        showArtwork={false}
        testId="album-tracklist"
        ariaLabel={`Tracks on ${album.title}`}
      />
    </PageTransition>
  );
}
