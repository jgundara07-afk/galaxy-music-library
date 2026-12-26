import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Play, Shuffle, UserRound } from 'lucide-react';
import { ApiError } from '../lib/api';
import { pluralize } from '../lib/format';
import { useLibrary, useStats } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import type { Track } from '../lib/types';
import { AlbumCard, PageHeader, PageTransition } from '../components/Page';
import { TrackList } from '../components/TrackList';
import { EmptyState, ErrorState, LoadingState, SectionHeading } from '../components/States';

export function ArtistPage() {
  const { artistId = '' } = useParams();
  const numericId = Number(artistId);
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const { data: stats } = useStats();
  const playTrack = usePlayerStore((state) => state.playTrack);

  const artist = useMemo(() => library?.artists.find((entry) => entry.id === numericId), [library, numericId]);
  const tracks = useMemo(() => (library?.tracks ?? []).filter((track) => track.artistId === numericId), [library, numericId]);
  const albums = useMemo(
    () => (library?.albums ?? []).filter((album) => album.artistId === numericId || album.artist === artist?.name),
    [library, numericId, artist],
  );
  const playCounts = useMemo(() => {
    const map = new Map<number, number>();
    stats?.topTracks.forEach((item) => map.set(item.trackId, item.plays));
    return map;
  }, [stats]);

  const topTracks = useMemo(() => {
    const played = [...tracks].filter((track) => (playCounts.get(track.id) ?? 0) > 0).sort((a, b) => (playCounts.get(b.id) ?? 0) - (playCounts.get(a.id) ?? 0));
    const source = played.length > 0 ? played : [...tracks].sort((a, b) => a.title.localeCompare(b.title)).slice(0, 5);
    return source.slice(0, 5);
  }, [tracks, playCounts]);

  const allIds = useMemo(() => tracks.map((track) => track.id), [tracks]);

  const playAll = (shuffle = false) => {
    if (tracks.length === 0 || !artist) return;
    const ids = [...allIds];
    if (shuffle) {
      for (let i = ids.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    }
    playTrack(ids[0], ids, shuffle ? `${artist.name} shuffled` : artist.name);
  };

  if (isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading artist" />
      </PageTransition>
    );
  }

  if (isError) {
    return (
      <PageTransition>
        <ErrorState
          title="This artist could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your library could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      </PageTransition>
    );
  }

  const topIds = topTracks.map((track) => track.id);

  if (!artist) {
    return (
      <PageTransition>
        <EmptyState icon={UserRound} title="Artist not found" description="This artist is not in your library anymore." testId="artist-missing">
          <Link to="/" className="btn btn-primary">
            <ArrowLeft size={16} aria-hidden="true" />
            Back to library
          </Link>
        </EmptyState>
      </PageTransition>
    );
  }

  return (
    <PageTransition>
      <div className="mb-4">
        <Link to="/" className="btn btn-ghost btn-sm -ml-2 text-soft hover:text-ink">
          <ArrowLeft size={14} aria-hidden="true" />
          Back to library
        </Link>
      </div>
      <PageHeader
        eyebrow="Artist"
        title={artist.name}
        subtitle={
          <span>
            {pluralize(tracks.length, 'track')} <span className="px-1.5 text-soft">/</span> {pluralize(albums.length, 'album')}
          </span>
        }
        actions={
          tracks.length > 0 ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => playAll(true)}>
                <Shuffle size={16} aria-hidden="true" />
                Shuffle
              </button>
              <button type="button" className="btn btn-primary" onClick={() => playAll(false)} data-testid="artist-play-all">
                <Play size={16} aria-hidden="true" />
                Play all
              </button>
            </>
          ) : null
        }
      />

      {tracks.length === 0 ? (
        <EmptyState
          icon={UserRound}
          title="No tracks by this artist"
          description="Tracks with this artist name will appear here."
          testId="artist-empty"
        />
      ) : (
        <div className="flex flex-col gap-9">
          <section aria-labelledby="artist-top-heading">
            <SectionHeading title="Top tracks" count={String(topTracks.length)} id="artist-top-heading" />
            <TrackList
              tracks={topTracks as Track[]}
              contextIds={topIds}
              contextLabel={`${artist.name} top tracks`}
              showAlbum
              showArtwork
              testId="artist-top-tracks"
              ariaLabel={`Top tracks by ${artist.name}`}
            />
          </section>

          {albums.length > 0 ? (
            <section aria-labelledby="artist-albums-heading">
              <SectionHeading title="Discography" count={pluralize(albums.length, 'album')} id="artist-albums-heading" />
              <div className="album-grid" data-testid="artist-albums">
                {albums.map((album) => (
                  <AlbumCard key={album.id} album={album} />
                ))}
              </div>
            </section>
          ) : null}

          <section aria-labelledby="artist-all-heading">
            <SectionHeading title="All tracks" count={String(tracks.length)} id="artist-all-heading" />
            <TrackList
              tracks={tracks}
              contextIds={allIds}
              contextLabel={artist.name}
              showAlbum
              showArtwork
              numberedBy="trackNumber"
              testId="artist-all-tracks"
              ariaLabel={`All tracks by ${artist.name}`}
            />
          </section>
        </div>
      )}
    </PageTransition>
  );
}
