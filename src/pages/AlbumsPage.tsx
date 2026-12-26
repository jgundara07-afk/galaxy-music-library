import { Link } from 'react-router-dom';
import { Disc3, FolderPlus } from 'lucide-react';
import { ApiError } from '../lib/api';
import { pluralize } from '../lib/format';
import { useLibrary } from '../lib/queries';
import { AlbumCard, PageHeader, PageTransition } from '../components/Page';
import { EmptyState, ErrorState } from '../components/States';

export function AlbumsPage() {
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const albums = library?.albums ?? [];

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Browse"
        title="Albums"
        subtitle={
          albums.length > 0
            ? `${pluralize(albums.length, 'album')} built from the album tags in your library.`
            : 'Albums are grouped from the album tags in your music.'
        }
      />

      {isPending ? (
        <div className="album-grid" role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading albums</span>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} aria-hidden="true">
              <div className="aspect-square w-full rounded-[12px] border border-line bg-surface" />
              <div className="mt-3 h-3 w-2/3 rounded bg-surface" />
              <div className="mt-2 h-2.5 w-1/2 rounded bg-surface" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <ErrorState
          title="Albums could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your albums could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      ) : albums.length === 0 ? (
        <EmptyState
          icon={Disc3}
          title="No albums yet"
          description="Albums appear here when imported tracks include an album tag. Tracks without one still live in your Library, and you can add an album from the metadata editor."
          testId="albums-empty-state"
        >
          <Link to="/add" className="btn btn-primary">
            <FolderPlus size={16} aria-hidden="true" />
            Add music
          </Link>
        </EmptyState>
      ) : (
        <div className="album-grid" data-testid="album-grid">
          {albums.map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      )}
    </PageTransition>
  );
}
