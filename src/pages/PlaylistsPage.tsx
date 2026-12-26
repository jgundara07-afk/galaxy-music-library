import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp, ListMusic, Plus } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatTotalDuration, pluralize } from '../lib/format';
import { LIBRARY_KEY, useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { M3U8ImportResult, Playlist, Track } from '../lib/types';
import { AppDialog } from '../components/Dialog';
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
  const queryClient = useQueryClient();
  const openCreatePlaylist = useUiStore((state) => state.openCreatePlaylist);
  const showToast = useUiStore((state) => state.showToast);
  const playlists = library?.playlists ?? [];

  const [importOpen, setImportOpen] = useState(false);
  const [m3uContent, setM3uContent] = useState('');
  const [m3uName, setM3uName] = useState('');
  const [m3uError, setM3uError] = useState<string | null>(null);
  const [m3uResult, setM3uResult] = useState<M3U8ImportResult | null>(null);
  const m3uFileRef = useRef<HTMLInputElement | null>(null);

  const resetImport = () => {
    setM3uContent('');
    setM3uName('');
    setM3uError(null);
    setM3uResult(null);
    if (m3uFileRef.current) m3uFileRef.current.value = '';
  };

  const importMutation = useMutation({
    mutationFn: () => api.importPlaylistM3u8(m3uContent, m3uName.trim()),
    onSuccess: (result) => {
      setM3uResult(result);
      setM3uError(null);
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      showToast(
        `Imported ${result.imported} ${result.imported === 1 ? 'track' : 'tracks'} into “${result.playlist.name}”${result.missing.length > 0 ? `; ${result.missing.length} ${result.missing.length === 1 ? 'entry was' : 'entries were'} skipped` : ''}.`,
        result.missing.length > 0 ? 'info' : 'success',
      );
    },
    onError: (err: unknown) => {
      setM3uResult(null);
      setM3uError(err instanceof ApiError ? `${err.message} ${err.recovery}`.trim() : 'That playlist file could not be imported. Check the file and try again.');
    },
  });

  const onPickM3uFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setM3uError('That file is larger than 1 MB. Choose a smaller .m3u8 file.');
      return;
    }
    try {
      setM3uContent(await file.text());
      setM3uError(null);
      setM3uResult(null);
    } catch {
      setM3uError('That file could not be read. Try again.');
    }
  };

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
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                resetImport();
                setImportOpen(true);
              }}
              data-testid="import-m3u8-open"
            >
              <FileUp size={16} aria-hidden="true" />
              Import M3U8
            </button>
            <button type="button" className="btn btn-primary" onClick={() => openCreatePlaylist()} data-testid="new-playlist">
              <Plus size={16} aria-hidden="true" />
              New playlist
            </button>
          </>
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

      <AppDialog
        open={importOpen}
        onOpenChange={(open) => {
          if (!importMutation.isPending) setImportOpen(open);
        }}
        title="Import M3U8 playlist"
        description="Choose an .m3u8 file or paste its text. Relative paths are matched to tracks in your library; anything missing is listed below and nothing is deleted."
        testId="import-m3u8-dialog"
        footer={
          m3uResult ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(false)}>
                Close
              </button>
              <Link to={`/playlists/${m3uResult.playlist.id}`} className="btn btn-primary" onClick={() => setImportOpen(false)} data-testid="m3u8-open-playlist">
                Open playlist
              </Link>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(false)} disabled={importMutation.isPending}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => importMutation.mutate()}
                disabled={importMutation.isPending || m3uContent.trim().length === 0}
                data-testid="m3u8-submit"
              >
                <FileUp size={16} aria-hidden="true" />
                {importMutation.isPending ? 'Importing…' : 'Import playlist'}
              </button>
            </>
          )
        }
      >
        {m3uResult ? (
          <div className="flex flex-col gap-3" data-testid="m3u8-result" role="status">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              <div>
                <p className="text-[14px] font-medium text-ink">
                  Imported {m3uResult.imported} of {m3uResult.total} {m3uResult.total === 1 ? 'entry' : 'entries'} into “{m3uResult.playlist.name}”.
                </p>
                {m3uResult.missing.length === 0 ? (
                  <p className="mt-1 text-[12px] text-glow">Every entry matched a track in your library.</p>
                ) : (
                  <p className="mt-1 text-[12px] text-glow">These entries were skipped. Import the files, then import this playlist again.</p>
                )}
              </div>
            </div>
            {m3uResult.missing.length > 0 ? (
              <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto" data-testid="m3u8-missing">
                {m3uResult.missing.map((item) => (
                  <li key={`${item.reason}-${item.path}`} className="rounded-[8px] border border-line bg-ground px-3 py-2">
                    <div className="break-all font-mono text-[12px] text-ink">{item.path}</div>
                    <div className="mt-0.5 text-[12px] text-glow">
                      {item.reason === 'missing'
                        ? 'No matching track in your library'
                        : item.reason === 'absolute_path'
                          ? 'Absolute paths are not used; use relative paths inside your library'
                          : 'Path is outside the library folder'}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <label className="label" htmlFor="m3u8-file">
                M3U8 file
              </label>
              <input
                ref={m3uFileRef}
                id="m3u8-file"
                type="file"
                accept=".m3u8,.m3u,audio/x-mpegurl,text/plain"
                className="field h-auto py-2 text-[14px] file:mr-3 file:rounded-[8px] file:border-0 file:bg-raised file:px-3 file:py-1.5 file:text-[12px] file:text-ink"
                onChange={(event) => void onPickM3uFile(event)}
                data-testid="m3u8-file-input"
              />
            </div>
            <div>
              <label className="label" htmlFor="m3u8-name">
                Playlist name (optional)
              </label>
              <input
                id="m3u8-name"
                className="field"
                value={m3uName}
                onChange={(event) => setM3uName(event.target.value)}
                placeholder="Uses the name in the file when left blank"
                maxLength={80}
                autoComplete="off"
                data-testid="m3u8-name"
              />
            </div>
            <div>
              <label className="label" htmlFor="m3u8-content">
                Or paste playlist text
              </label>
              <textarea
                id="m3u8-content"
                className="field h-32 resize-y font-mono text-[12px] leading-relaxed"
                value={m3uContent}
                onChange={(event) => {
                  setM3uContent(event.target.value);
                  setM3uError(null);
                }}
                placeholder={'#EXTM3U\n#EXTINF:180,Artist - Title\nArtist/Album/01 - Title.mp3'}
                spellCheck={false}
                data-testid="m3u8-content"
              />
            </div>
            {m3uError ? (
              <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="m3u8-error">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{m3uError}</span>
              </div>
            ) : null}
          </div>
        )}
      </AppDialog>
    </PageTransition>
  );
}
