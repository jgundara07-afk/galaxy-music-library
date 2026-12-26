import { create } from 'zustand';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

export interface PlaylistDialogState {
  mode: 'create' | 'edit';
  playlistId?: number;
  addTrackId?: number;
}

interface UiState {
  editorTrackId: number | null;
  qualityEvidenceTrackId: number | null;
  removeTrackId: number | null;
  playlistDialog: PlaylistDialogState | null;
  toasts: ToastItem[];
  openEditor: (trackId: number) => void;
  closeEditor: () => void;
  openQualityEvidence: (trackId: number) => void;
  closeQualityEvidence: () => void;
  openRemoveTrack: (trackId: number) => void;
  closeRemoveTrack: () => void;
  openCreatePlaylist: (addTrackId?: number) => void;
  openEditPlaylist: (playlistId: number) => void;
  closePlaylistDialog: () => void;
  showToast: (message: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
}

let toastSequence = 1;

export const useUiStore = create<UiState>((set) => ({
  editorTrackId: null,
  qualityEvidenceTrackId: null,
  removeTrackId: null,
  playlistDialog: null,
  toasts: [],
  openEditor: (trackId) => set({ editorTrackId: trackId }),
  closeEditor: () => set({ editorTrackId: null }),
  openQualityEvidence: (trackId) => set({ qualityEvidenceTrackId: trackId }),
  closeQualityEvidence: () => set({ qualityEvidenceTrackId: null }),
  openRemoveTrack: (trackId) => set({ removeTrackId: trackId }),
  closeRemoveTrack: () => set({ removeTrackId: null }),
  openCreatePlaylist: (addTrackId) => set({ playlistDialog: { mode: 'create', addTrackId } }),
  openEditPlaylist: (playlistId) => set({ playlistDialog: { mode: 'edit', playlistId } }),
  closePlaylistDialog: () => set({ playlistDialog: null }),
  showToast: (message, tone = 'info') =>
    set((state) => ({
      toasts: [...state.toasts.slice(-2), { id: toastSequence++, message, tone }],
    })),
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));
