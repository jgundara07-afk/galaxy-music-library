import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ListMusic, Plus } from 'lucide-react';
import { ApiError } from '../lib/api';
import { formatTotalDuration, pluralize } from '../lib/format';
import { useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { Playlist, Track } from '../lib/types';
import { Artwork } from '../components/Artwork';
import { PageHeader, PageTransition } from '../components/Page';
import { EmptyState, ErrorState } from '../components/States';

function playlistSummary(playlist: Playlist, trackMap: Map<number, Track>) {
  let durationMs = 0;
  let coverUrl: string | null = null;
  let count = 0;
  for (const id of playlist.trackIds) {
    const track = trackMap.get(id);
    if (!track) continue;
    count += 1;
    durationMs += track.durationMs;
    if (!coverUrl && track.coverUrl) coverUrl = track.coverUrl;
  }
  return { durationMs, coverUrl, count };
}

export function PlaylistsPage() {
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const openCreatePlaylist = useUiStore((state) => state.openCreatePlaylist);
  const playlists = library?.playlists ?? [];

  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Collections"
        title="Playlists"
        subtitle={
          playlists.length > 0
            ? `${pluralize(playlists.length, 'playlist')} saved on this PC.`
            : 'Group tracks for a mood, a drive, or a nightly routine.'
        }
        actions={
          <button type="button" className="btn btn-primary" onClick={() => openCreatePlaylist()} data-testid="new-playlist">
            <Plus size={16} aria-hidden="true" />
            New playlist
          </button>
        }
      />

      {isPending ? (
        <div className="grid gap-4 sm:grid-cols-2" role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading playlists</span>
          {Array.from({ length: 2 }, (_, i) => (
            <div key={i} className="panel flex items-center gap-4 p-4" aria-hidden="true">
              <div className="h-16 w-16 rounded-[12px] bg-raised" />
              <div className="flex-1">
                <div className="h-4 w-1/2 rounded bg-raised" />
                <div className="mt-3 h-3 w-3/4 rounded bg-raised" />
              </div>
            </div>
          ))}
        </div>
      ) : isError ? (
        <ErrorState
          title="Playlists could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your playlists could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      ) : playlists.length === 0 ? (
        <EmptyState
          icon={ListMusic}
          title="No playlists yet"
          description="Playlists are a hand-picked order of tracks from your library. Create one here, or add a track to a new playlist from its row menu."
          testId="playlists-empty-state"
        >
          <button type="button" className="btn btn-primary" onClick={() => openCreatePlaylist()}>
            <Plus size={16} aria-hidden="true" />
            Create a playlist
          </button>
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2" data-testid="playlist-grid">
          {playlists.map((playlist) => {
            const summary = playlistSummary(playlist, trackMap);
            return (
              <li key={playlist.id}>
                <Link
                  to={`/playlists/${playlist.id}`}
                  className="panel group flex h-full items-center gap-4 p-4 transition-[border-color,transform] duration-150 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-0.5 hover:border-glow"
                  data-testid={`playlist-card-${playlist.id}`}
                >
                  <Artwork src={summary.coverUrl} alt={`${playlist.name} cover`} className="h-[72px] w-[72px]" />
                  <div className="min-w-0 flex-1">
                    <div className="section-title truncate transition-colors duration-150 group-hover:text-glow">{playlist.name}</div>
                    {playlist.description ? (
                      <p className="line-clamp-2 mt-1 text-[14px] leading-relaxed text-glow">{playlist.description}</p>
                    ) : null}
                    <div className="mt-2 font-mono text-[12px] text-glow">
                      {pluralize(summary.count, 'track')}
                      {summary.count > 0 ? ` / ${formatTotalDuration(summary.durationMs)}` : ''}
                    </div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </PageTransition>
  );
}
