import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ListEnd,
  ListPlus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, useLibrary } from '../lib/queries';
import type { Track } from '../lib/types';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';

interface TrackActionsMenuProps {
  track: Track;
  playlistId?: number;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: (direction: 'up' | 'down') => void;
  onRemoveFromPlaylist?: () => void;
}

export function TrackActionsMenu({
  track,
  playlistId,
  canMoveUp = false,
  canMoveDown = false,
  onMove,
  onRemoveFromPlaylist,
}: TrackActionsMenuProps) {
  const queryClient = useQueryClient();
  const { data: library } = useLibrary();
  const playNext = usePlayerStore((state) => state.playNext);
  const addToQueue = usePlayerStore((state) => state.addToQueue);
  const openEditor = useUiStore((state) => state.openEditor);
  const openQualityEvidence = useUiStore((state) => state.openQualityEvidence);
  const openRemoveTrack = useUiStore((state) => state.openRemoveTrack);
  const openCreatePlaylist = useUiStore((state) => state.openCreatePlaylist);
  const showToast = useUiStore((state) => state.showToast);

  const addMutation = useMutation({
    mutationFn: (playlistIdTarget: number) => api.addToPlaylist(playlistIdTarget, track.id),
    onSuccess: (result, playlistIdTarget) => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      const name = library?.playlists.find((p) => p.id === playlistIdTarget)?.name || 'playlist';
      showToast(result.added ? `Added “${track.title}” to ${name}.` : `“${track.title}” is already in ${name}.`, 'success');
    },
    onError: (error: unknown) => {
      const message = error instanceof ApiError ? error.message : 'That track could not be added to the playlist.';
      showToast(message, 'error');
    },
  });

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="icon-btn row-menu-btn"
          aria-label={`More options for ${track.title}`}
          data-testid={`track-menu-${track.id}`}
        >
          <MoreHorizontal size={18} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu-content" sideOffset={6} align="end" collisionPadding={12}>
          <DropdownMenu.Item className="menu-item" onSelect={() => playNext(track.id)}>
            <ListEnd size={15} aria-hidden="true" />
            Play next
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => addToQueue(track.id)}>
            <ListPlus size={15} aria-hidden="true" />
            Add to queue
          </DropdownMenu.Item>

          <DropdownMenu.Separator className="menu-sep" />
          <DropdownMenu.Label className="menu-label">Add to playlist</DropdownMenu.Label>
          {(library?.playlists ?? []).map((playlist) => (
            <DropdownMenu.Item
              key={playlist.id}
              className="menu-item"
              disabled={addMutation.isPending}
              onSelect={() => addMutation.mutate(playlist.id)}
            >
              <Plus size={15} aria-hidden="true" />
              <span className="truncate">{playlist.name}</span>
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Item className="menu-item" onSelect={() => openCreatePlaylist(track.id)}>
            <Plus size={15} aria-hidden="true" />
            New playlist…
          </DropdownMenu.Item>

          {playlistId !== undefined ? (
            <>
              <DropdownMenu.Separator className="menu-sep" />
              <DropdownMenu.Label className="menu-label">In this playlist</DropdownMenu.Label>
              <DropdownMenu.Item className="menu-item" disabled={!canMoveUp} onSelect={() => onMove?.('up')}>
                <ArrowUp size={15} aria-hidden="true" />
                Move up
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" disabled={!canMoveDown} onSelect={() => onMove?.('down')}>
                <ArrowDown size={15} aria-hidden="true" />
                Move down
              </DropdownMenu.Item>
              <DropdownMenu.Item className="menu-item" onSelect={() => onRemoveFromPlaylist?.()}>
                <X size={15} aria-hidden="true" />
                Remove from playlist
              </DropdownMenu.Item>
            </>
          ) : null}

          <DropdownMenu.Separator className="menu-sep" />
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => openQualityEvidence(track.id)}
            data-testid={`track-quality-evidence-${track.id}`}
          >
            <Activity size={15} aria-hidden="true" />
            Quality evidence
          </DropdownMenu.Item>
          <DropdownMenu.Item className="menu-item" onSelect={() => openEditor(track.id)}>
            <Pencil size={15} aria-hidden="true" />
            Edit metadata
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="menu-sep" />
          <DropdownMenu.Item className="menu-item is-danger" onSelect={() => openRemoveTrack(track.id)}>
            <Trash2 size={15} aria-hidden="true" />
            Remove from library
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function PlayGlyph() {
  return <Play size={14} aria-hidden="true" />;
}
