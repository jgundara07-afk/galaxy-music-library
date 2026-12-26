import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useInvalidateLibrary, useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import { AppDialog } from './Dialog';

export function RemoveTrackDialog() {
  const removeTrackId = useUiStore((state) => state.removeTrackId);
  const closeRemoveTrack = useUiStore((state) => state.closeRemoveTrack);
  const showToast = useUiStore((state) => state.showToast);
  const { data: library } = useLibrary();
  const invalidate = useInvalidateLibrary();
  const releaseForFileEdit = usePlayerStore((state) => state.releaseForFileEdit);
  const [error, setError] = useState<string | null>(null);

  const track = removeTrackId !== null ? library?.tracks.find((item) => item.id === removeTrackId) : undefined;

  useEffect(() => {
    setError(null);
  }, [removeTrackId]);

  const mutation = useMutation({
    mutationFn: (trackId: number) => api.deleteTrack(trackId),
    onSuccess: (_result, trackId) => {
      invalidate();
      showToast('Track removed from your library.', 'success');
      void trackId;
      closeRemoveTrack();
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError) {
        setError(err.recovery ? `${err.message} ${err.recovery}` : err.message);
      } else {
        setError('The track could not be removed. Try again.');
      }
    },
  });

  const handleRemove = () => {
    if (removeTrackId === null) return;
    setError(null);
    releaseForFileEdit(removeTrackId);
    mutation.mutate(removeTrackId);
  };

  return (
    <AppDialog
      open={removeTrackId !== null}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) closeRemoveTrack();
      }}
      title="Remove this track?"
      testId="remove-track-dialog"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={closeRemoveTrack} disabled={mutation.isPending}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={handleRemove} disabled={mutation.isPending || !track} data-testid="confirm-remove-track">
            <Trash2 size={16} aria-hidden="true" />
            {mutation.isPending ? 'Removing…' : 'Remove track'}
          </button>
        </>
      }
    >
      {track ? (
        <div className="flex flex-col gap-4">
          <p className="text-[14px] leading-relaxed text-ink">
            <span className="font-semibold">“{track.title}”</span> by {track.artist} will be removed from your library and from every playlist.
          </p>
          <p className="text-[14px] leading-relaxed text-glow">
            The audio file is deleted from your Galaxy library folder. If you imported it from another folder on this PC, that original copy is untouched.
            This cannot be undone.
          </p>
          {error ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2 text-[14px] text-rose" role="alert">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="text-[14px] text-glow">That track is no longer in your library.</p>
      )}
    </AppDialog>
  );
}
