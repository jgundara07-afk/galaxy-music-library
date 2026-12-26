import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import { AppDialog } from './Dialog';

export function PlaylistDialog() {
  const dialog = useUiStore((state) => state.playlistDialog);
  const closePlaylistDialog = useUiStore((state) => state.closePlaylistDialog);
  const showToast = useUiStore((state) => state.showToast);
  const { data: library } = useLibrary();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const isEdit = dialog?.mode === 'edit';
  const existing = isEdit && dialog?.playlistId !== undefined ? library?.playlists.find((p) => p.id === dialog.playlistId) : undefined;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog) return;
    if (dialog.mode === 'edit') {
      setName(existing?.name ?? '');
      setDescription(existing?.description ?? '');
    } else {
      setName('');
      setDescription('');
    }
    setError(null);
    // Only re-initialize when the dialog target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!dialog) throw new Error('No playlist dialog');
      if (dialog.mode === 'edit') {
        if (dialog.playlistId === undefined) throw new Error('Missing playlist');
        return api.updatePlaylist(dialog.playlistId, { name, description });
      }
      const created = await api.createPlaylist(name, description);
      if (dialog.addTrackId !== undefined) {
        await api.addToPlaylist(created.id, dialog.addTrackId);
      }
      return created;
    },
    onSuccess: (playlist) => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      if (!dialog) return;
      if (dialog.mode === 'edit') {
        showToast('Playlist updated.', 'success');
      } else if (dialog.addTrackId !== undefined) {
        const track = library?.tracks.find((t) => t.id === dialog.addTrackId);
        showToast(track ? `Created “${playlist.name}” and added “${track.title}”.` : `Created “${playlist.name}”.`, 'success');
      } else {
        showToast(`Created “${playlist.name}”.`, 'success');
        navigate(`/playlists/${playlist.id}`);
      }
      closePlaylistDialog();
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError) {
        setError(err.recovery ? `${err.message} ${err.recovery}` : err.message);
      } else {
        setError('The playlist could not be saved. Try again.');
      }
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError('Give the playlist a name.');
      return;
    }
    if (clean.length > 80) {
      setError('Keep the playlist name under 80 characters.');
      return;
    }
    setError(null);
    mutation.mutate();
  };

  return (
    <AppDialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) closePlaylistDialog();
      }}
      title={isEdit ? 'Edit playlist' : 'New playlist'}
      description={
        isEdit
          ? 'Rename this playlist or update its description.'
          : dialog?.addTrackId !== undefined
            ? 'Name a new playlist and the selected track will be added to it.'
            : 'Playlists are saved on this PC with your library.'
      }
      testId="playlist-dialog"
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div>
          <label className="label" htmlFor="playlist-name">
            Name
          </label>
          <input
            id="playlist-name"
            className="field"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Late night orbit"
            maxLength={120}
            autoComplete="off"
            aria-invalid={Boolean(error && error.toLowerCase().includes('name'))}
            autoFocus
          />
        </div>
        <div>
          <label className="label" htmlFor="playlist-description">
            Description <span className="normal-case tracking-normal text-soft">(optional)</span>
          </label>
          <textarea
            id="playlist-description"
            className="field"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What is this playlist for?"
            maxLength={300}
            rows={3}
          />
        </div>
        {error ? (
          <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2 text-[14px] text-rose" role="alert">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center justify-end gap-3">
          <button type="button" className="btn btn-ghost" onClick={closePlaylistDialog} disabled={mutation.isPending}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={mutation.isPending} data-testid="save-playlist">
            {mutation.isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Create playlist'}
          </button>
        </div>
      </form>
    </AppDialog>
  );
}
