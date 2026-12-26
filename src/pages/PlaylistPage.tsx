import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, ListMusic, Pencil, Play, Plus, Search, Shuffle, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatClock, formatTotalDuration, pluralize } from '../lib/format';
import { LIBRARY_KEY, useLibrary } from '../lib/queries';
import { normalizeSearchText } from '../lib/search';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import type { Track } from '../lib/types';
import { AppDialog } from '../components/Dialog';
import { Artwork } from '../components/Artwork';
import { PageTransition } from '../components/Page';
import { TrackList } from '../components/TrackList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';

function errorCopy(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.recovery ? `${error.message} ${error.recovery}` : error.message;
  return fallback;
}

export function PlaylistDetailPage() {
  const { playlistId } = useParams();
  const numericId = Number(playlistId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const playTrack = usePlayerStore((state) => state.playTrack);
  const openEditPlaylist = useUiStore((state) => state.openEditPlaylist);
  const showToast = useUiStore((state) => state.showToast);

  const [addQuery, setAddQuery] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const playlist = library?.playlists.find((item) => item.id === numericId);

  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);

  const tracks = useMemo(() => {
    if (!playlist) return [];
    return playlist.trackIds.map((id) => trackMap.get(id)).filter((track): track is Track => Boolean(track));
  }, [playlist, trackMap]);

  const contextIds = useMemo(() => tracks.map((track) => track.id), [tracks]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
  };

  const moveMutation = useMutation({
    mutationFn: ({ trackId, direction }: { trackId: number; direction: 'up' | 'down' }) =>
      api.movePlaylistTrack(numericId, trackId, direction),
    onSuccess: () => invalidate(),
    onError: (err: unknown) => showToast(errorCopy(err, 'The track could not be moved.'), 'error'),
  });

  const removeMutation = useMutation({
    mutationFn: (trackId: number) => api.removeFromPlaylist(numericId, trackId),
    onSuccess: () => {
      invalidate();
      showToast('Removed from playlist.', 'success');
    },
    onError: (err: unknown) => showToast(errorCopy(err, 'The track could not be removed from this playlist.'), 'error'),
  });

  const addMutation = useMutation({
    mutationFn: (track: Track) => api.addToPlaylist(numericId, track.id),
    onSuccess: (result, track) => {
      invalidate();
      showToast(result.added ? `Added “${track.title}” to this playlist.` : `“${track.title}” is already in this playlist.`, 'success');
    },
    onError: (err: unknown) => showToast(errorCopy(err, 'The track could not be added.'), 'error'),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deletePlaylist(numericId),
    onSuccess: () => {
      invalidate();
      setConfirmDelete(false);
      showToast('Playlist deleted. Its tracks are still in your library.', 'success');
      navigate('/playlists');
    },
    onError: (err: unknown) => setDeleteError(errorCopy(err, 'The playlist could not be deleted. Try again.')),
  });

  const exportMutation = useMutation({
    mutationFn: () => api.exportPlaylistM3u8(numericId),
    onSuccess: ({ blob, filename }) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Exported “${playlist?.name ?? 'playlist'}” as ${filename}.`, 'success');
    },
    onError: (err: unknown) => showToast(errorCopy(err, 'The playlist could not be exported. Try again.'), 'error'),
  });

  if (isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading playlist" />
      </PageTransition>
    );
  }

  if (isError) {
    return (
      <PageTransition>
        <ErrorState
          title="This playlist could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your playlists could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      </PageTransition>
    );
  }

  if (!playlist) {
    return (
      <PageTransition>
        <EmptyState icon={ListMusic} title="Playlist not found" description="This playlist does not exist anymore. It may have been deleted.">
          <Link to="/playlists" className="btn btn-primary">
            Back to playlists
          </Link>
        </EmptyState>
      </PageTransition>
    );
  }

  const inPlaylist = new Set(playlist.trackIds);
  const libraryTracks = library?.tracks ?? [];
  const availableTracks = libraryTracks.filter((track) => !inPlaylist.has(track.id));
  const addTokens = normalizeSearchText(addQuery).split(' ').filter(Boolean);
  const addCandidates = availableTracks
    .filter((track) => {
      if (addTokens.length === 0) return true;
      const haystack = normalizeSearchText(`${track.title} ${track.artist} ${track.album || ''}`);
      return addTokens.every((token) => haystack.includes(token));
    })
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, 8);

  const totalMs = tracks.reduce((sum, track) => sum + track.durationMs, 0);

  const playAll = (shuffle = false) => {
    if (tracks.length === 0) return;
    let ids = [...contextIds];
    if (shuffle) {
      for (let i = ids.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    }
    playTrack(ids[0], ids, shuffle ? `${playlist.name} shuffled` : playlist.name);
    if (shuffle) showToast(`Playing “${playlist.name}” shuffled.`, 'info');
  };

  return (
    <PageTransition>
      <div className="mb-6">
        <Link to="/playlists" className="btn btn-ghost btn-sm -ml-2 text-soft hover:text-ink">
          <ArrowLeft size={16} aria-hidden="true" />
          All playlists
        </Link>
      </div>

      <header className="mb-8 flex flex-col gap-6 sm:flex-row sm:items-end">
        <Artwork src={tracks.find((track) => track.coverUrl)?.coverUrl} alt={`${playlist.name} cover`} className="h-[160px] w-[160px] sm:h-[180px] sm:w-[180px]" glow={tracks.length > 0} />
        <div className="min-w-0 flex-1">
          <div className="eyebrow mb-2">Playlist</div>
          <h1 className="page-title" data-testid="page-title">
            {playlist.name}
          </h1>
          {playlist.description ? <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-soft">{playlist.description}</p> : null}
          <div className="mt-2 text-[14px] text-soft">
            {pluralize(tracks.length, 'track')}
            {tracks.length > 0 ? ` / ${formatTotalDuration(totalMs)}` : ''}
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" onClick={() => playAll(false)} disabled={tracks.length === 0} data-testid="play-playlist">
              <Play size={16} aria-hidden="true" />
              Play
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => playAll(true)} disabled={tracks.length === 0}>
              <Shuffle size={16} aria-hidden="true" />
              Shuffle
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => openEditPlaylist(playlist.id)}>
              <Pencil size={16} aria-hidden="true" />
              Edit
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => exportMutation.mutate()}
              disabled={tracks.length === 0 || exportMutation.isPending}
              title="Download this playlist as an .m3u8 file with relative paths in your library"
              data-testid="export-m3u8"
            >
              <Download size={16} aria-hidden="true" />
              {exportMutation.isPending ? 'Exporting…' : 'Export M3U8'}
            </button>
            <button
              type="button"
              className="icon-btn is-danger"
              onClick={() => {
                setDeleteError(null);
                setConfirmDelete(true);
              }}
              aria-label="Delete playlist"
              title="Delete playlist"
              data-testid="delete-playlist"
            >
              <Trash2 size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <TrackList
        tracks={tracks}
        contextIds={contextIds}
        contextLabel={playlist.name}
        showAlbum={false}
        showArtwork
        playlistId={playlist.id}
        onMove={(trackId, direction) => moveMutation.mutate({ trackId, direction })}
        onRemoveFromPlaylist={(trackId) => removeMutation.mutate(trackId)}
        testId="playlist-tracklist"
        ariaLabel={`Tracks in ${playlist.name}`}
        emptyState={
          <EmptyState
            icon={ListMusic}
            title="This playlist is empty"
            description="Add tracks from your library using the panel below. You can reorder them later from each track's menu."
            compact
          />
        }
      />

      <section className="panel mt-8 px-4 py-5 sm:px-5" aria-labelledby="add-tracks-heading" id="add-tracks">
        <div className="flex flex-col gap-1">
          <h2 className="section-title" id="add-tracks-heading">
            Add tracks
          </h2>
          <p className="text-[14px] text-glow">
            {libraryTracks.length === 0
              ? 'Your library is empty, so there is nothing to add yet.'
              : availableTracks.length === 0
                ? 'Every track in your library is already in this playlist.'
                : `${pluralize(availableTracks.length, 'track')} in your library ${availableTracks.length === 1 ? 'is' : 'are'} not in this playlist yet.`}
          </p>
        </div>

        {libraryTracks.length === 0 ? (
          <div className="mt-4">
            <Link to="/add" className="btn btn-secondary btn-sm">
              <Plus size={15} aria-hidden="true" />
              Add music to your library
            </Link>
          </div>
        ) : availableTracks.length > 0 ? (
          <>
            <div className="relative mt-4">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-glow" aria-hidden="true" />
              <input
                type="search"
                className="field pl-9 pr-9"
                placeholder="Find a track by title, artist, or album"
                value={addQuery}
                onChange={(event) => setAddQuery(event.target.value)}
                aria-label="Find a track to add to this playlist"
                autoComplete="off"
                spellCheck={false}
                data-testid="add-track-search"
              />
              {addQuery ? (
                <button
                  type="button"
                  className="icon-btn absolute right-1.5 top-1/2 h-7 w-7 -translate-y-1/2"
                  onClick={() => setAddQuery('')}
                  aria-label="Clear track search"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {addCandidates.length === 0 ? (
              <p className="mt-4 text-[14px] text-glow" role="status">
                No tracks outside this playlist match “{addQuery.trim()}”.
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-1" data-testid="add-track-results">
                {addCandidates.map((track) => (
                  <li key={track.id} className="flex items-center gap-3 rounded-[8px] px-2 py-2 hover:bg-raised">
                    <Artwork src={track.coverUrl} alt={`${track.album || track.title} cover`} className="h-9 w-9" rounded="control" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium text-ink">{track.title}</div>
                      <div className="truncate text-[12px] text-glow">
                        {track.artist}
                        {track.album ? ` / ${track.album}` : ''}
                      </div>
                    </div>
                    <span className="hidden font-mono text-[12px] text-glow sm:inline">{formatClock(track.durationMs)}</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => addMutation.mutate(track)}
                      disabled={addMutation.isPending && addMutation.variables?.id === track.id}
                      aria-label={`Add ${track.title} to playlist`}
                      data-testid={`add-track-${track.id}`}
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </section>

      <AppDialog
        open={confirmDelete}
        onOpenChange={(open) => {
          if (!deleteMutation.isPending) setConfirmDelete(open);
        }}
        title="Delete this playlist?"
        description={`“${playlist.name}” will be deleted. The tracks stay in your library. This cannot be undone.`}
        testId="delete-playlist-dialog"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(false)} disabled={deleteMutation.isPending}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
              data-testid="confirm-delete-playlist"
            >
              <Trash2 size={16} aria-hidden="true" />
              {deleteMutation.isPending ? 'Deleting…' : 'Delete playlist'}
            </button>
          </>
        }
      >
        {deleteError ? (
          <p className="text-[14px] text-rose" role="alert">
            {deleteError}
          </p>
        ) : (
          <p className="text-[14px] text-glow">You can create a new playlist at any time.</p>
        )}
      </AppDialog>
    </PageTransition>
  );
}
