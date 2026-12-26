import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { clamp } from './format';
import { beginPlay, endPlay, pausePlay } from './playStats';
import { insertAfterCurrent, pickNextIndex, pickPrevIndex, removeQueueItem, type RepeatMode } from './queue';
import type { Track } from './types';
import { useUiStore } from './uiStore';

const PLAYBACK_ERROR = 'This track could not be played. The file may be missing or unreadable.';

interface PlayerState {
  queue: number[];
  queueIndex: number;
  currentTrackId: number | null;
  currentTimeMs: number;
  durationMs: number;
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  contextLabel: string;
  playbackError: string | null;
  setResolver: (resolver: ((id: number) => Track | undefined) | null) => void;
  playTrack: (trackId: number, contextIds?: number[], label?: string) => void;
  togglePlay: () => void;
  pause: () => void;
  next: () => void;
  previous: () => void;
  seek: (ms: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  addToQueue: (trackId: number) => void;
  playNext: (trackId: number) => void;
  jumpToQueueIndex: (index: number) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  reconcileQueue: (validIds: Set<number>) => void;
  releaseForFileEdit: (trackId: number) => void;
}

let audioEl: HTMLAudioElement | null = null;
let trackResolver: ((id: number) => Track | undefined) | null = null;
let pendingSeekMs: number | null = null;
let rafId: number | null = null;

function showPlaybackError(): void {
  usePlayerStore.setState({ isPlaying: false, playbackError: PLAYBACK_ERROR });
  useUiStore.getState().showToast(PLAYBACK_ERROR, 'error');
}

function syncTime(): void {
  if (!audioEl) return;
  const state = usePlayerStore.getState();
  const current = Math.max(0, Math.round(audioEl.currentTime * 1000));
  const actualDuration = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? Math.round(audioEl.duration * 1000) : state.durationMs;
  const next: Partial<PlayerState> = {};
  if (Math.abs(current - state.currentTimeMs) >= 16) next.currentTimeMs = Math.min(current, actualDuration || current);
  if (actualDuration > 0 && Math.abs(actualDuration - state.durationMs) > 80) next.durationMs = actualDuration;
  if (Object.keys(next).length > 0) usePlayerStore.setState(next);
}

function stopRaf(): void {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
  rafId = null;
}

function startRaf(): void {
  if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
  const tick = () => {
    syncTime();
    const state = usePlayerStore.getState();
    if (audioEl && !audioEl.paused && !audioEl.ended && state.isPlaying) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  };
  rafId = requestAnimationFrame(tick);
}

function handleEnded(): void {
  const state = usePlayerStore.getState();
  endPlay(true);
  stopRaf();
  if (state.repeatMode === 'one' && state.currentTrackId !== null) {
    const el = ensureAudio();
    if (el) {
      el.currentTime = 0;
      usePlayerStore.setState({ currentTimeMs: 0, isPlaying: false });
      void el.play().catch((error: DOMException) => {
        if (error?.name !== 'AbortError') showPlaybackError();
      });
    }
    return;
  }
  advance(true);
}

function handlePause(): void {
  if (!audioEl) return;
  pausePlay();
  stopRaf();
  const state = usePlayerStore.getState();
  if (state.isPlaying) {
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: Math.round(audioEl.currentTime * 1000) });
  }
}

function handleError(): void {
  if (!audioEl || !audioEl.getAttribute('src')) return;
  endPlay(false);
  stopRaf();
  showPlaybackError();
}

function ensureAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (audioEl) return audioEl;
  const el = new Audio();
  el.preload = 'metadata';
  const state = usePlayerStore.getState();
  el.volume = clamp(state.volume, 0, 1);
  el.muted = state.muted;
  el.addEventListener('playing', () => {
    const currentId = usePlayerStore.getState().currentTrackId;
    if (currentId !== null) beginPlay(currentId);
    usePlayerStore.setState({ isPlaying: true, playbackError: null });
    startRaf();
  });
  el.addEventListener('pause', handlePause);
  el.addEventListener('timeupdate', () => {
    if (rafId === null) syncTime();
  });
  el.addEventListener('durationchange', () => {
    if (!audioEl || !Number.isFinite(audioEl.duration) || audioEl.duration <= 0) return;
    const durationMs = Math.round(audioEl.duration * 1000);
    usePlayerStore.setState({ durationMs });
  });
  el.addEventListener('loadedmetadata', () => {
    if (!audioEl) return;
    if (pendingSeekMs !== null) {
      const limit = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration * 1000 : pendingSeekMs;
      const target = clamp(pendingSeekMs, 0, limit);
      try {
        audioEl.currentTime = target / 1000;
      } catch {
        // ignore seek failure on unusual files
      }
      pendingSeekMs = null;
    }
    syncTime();
  });
  el.addEventListener('ended', handleEnded);
  el.addEventListener('error', handleError);
  audioEl = el;
  return el;
}

function loadTrack(trackId: number, autoplay: boolean, initialSeekMs: number | null = null): boolean {
  const track = trackResolver?.(trackId);
  if (!track) {
    usePlayerStore.setState({ isPlaying: false, playbackError: 'This track is no longer in your library.' });
    return false;
  }
  endPlay(false);
  const el = ensureAudio();
  if (!el) return false;
  try {
    el.pause();
  } catch {
    // ignore
  }
  stopRaf();
  pendingSeekMs = initialSeekMs;
  el.src = track.streamUrl;
  el.load();
  usePlayerStore.setState({
    currentTrackId: trackId,
    currentTimeMs: initialSeekMs ?? 0,
    durationMs: track.durationMs,
    isPlaying: false,
    playbackError: null,
  });
  if (autoplay) {
    void el.play().catch((error: DOMException) => {
      if (error?.name !== 'AbortError') showPlaybackError();
    });
  }
  return true;
}

function requestPlayCurrent(): void {
  const state = usePlayerStore.getState();
  const id = state.currentTrackId;
  if (id === null) return;
  const el = ensureAudio();
  if (!el) return;
  if (!el.getAttribute('src')) {
    loadTrack(id, true);
    return;
  }
  if (el.ended || (state.durationMs > 0 && state.currentTimeMs >= state.durationMs - 120)) {
    try {
      el.currentTime = 0;
    } catch {
      // ignore
    }
    usePlayerStore.setState({ currentTimeMs: 0 });
  }
  void el.play().catch((error: DOMException) => {
    if (error?.name !== 'AbortError') showPlaybackError();
  });
}

function advance(auto: boolean): void {
  const state = usePlayerStore.getState();
  if (state.queue.length === 0) {
    usePlayerStore.setState({ isPlaying: false });
    return;
  }
  let currentIndex = state.queueIndex;
  if (currentIndex < 0 || currentIndex >= state.queue.length || state.queue[currentIndex] !== state.currentTrackId) {
    currentIndex = state.currentTrackId === null ? -1 : state.queue.indexOf(state.currentTrackId);
  }
  const nextIndex = pickNextIndex({
    length: state.queue.length,
    currentIndex,
    shuffle: state.shuffle,
    repeatMode: state.repeatMode,
    wrapManual: !auto,
  });
  if (nextIndex < 0) {
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: state.durationMs });
    return;
  }
  usePlayerStore.setState({ queueIndex: nextIndex });
  loadTrack(state.queue[nextIndex], true);
}

function stopEverything(clearQueue: boolean): void {
  endPlay(false);
  stopRaf();
  if (audioEl) {
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.load();
  }
  const state = usePlayerStore.getState();
  usePlayerStore.setState({
    queue: clearQueue ? [] : state.queue,
    queueIndex: clearQueue ? 0 : state.queueIndex,
    currentTrackId: clearQueue ? null : state.currentTrackId,
    currentTimeMs: 0,
    isPlaying: false,
    playbackError: null,
  });
}

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
      queue: [],
      queueIndex: 0,
      currentTrackId: null,
      currentTimeMs: 0,
      durationMs: 0,
      isPlaying: false,
      volume: 0.8,
      muted: false,
      shuffle: false,
      repeatMode: 'off',
      contextLabel: 'Your library',
      playbackError: null,

      setResolver: (resolver) => {
        trackResolver = resolver;
      },

      playTrack: (trackId, contextIds, label) => {
        const state = get();
        let queue = state.queue;
        let queueIndex = state.queueIndex;
        if (contextIds && contextIds.length > 0) {
          if (contextIds.includes(trackId)) {
            queue = [...contextIds];
            queueIndex = contextIds.indexOf(trackId);
          } else {
            queue = [...contextIds, trackId];
            queueIndex = queue.length - 1;
          }
          set({ queue, queueIndex, contextLabel: label || state.contextLabel });
        } else if (!queue.includes(trackId)) {
          queue = [...queue, trackId];
          queueIndex = queue.length - 1;
          set({ queue, queueIndex, contextLabel: label || 'Your library' });
        } else if (state.currentTrackId !== trackId) {
          queueIndex = queue.indexOf(trackId);
          set({ queueIndex, contextLabel: label || state.contextLabel });
        } else if (label) {
          set({ contextLabel: label });
        }
        const el = ensureAudio();
        if (state.currentTrackId === trackId && el && el.getAttribute('src')) {
          requestPlayCurrent();
          return;
        }
        loadTrack(trackId, true);
      },

      togglePlay: () => {
        const state = get();
        const el = ensureAudio();
        if (state.isPlaying) {
          if (el) el.pause();
          else set({ isPlaying: false });
          return;
        }
        if (state.currentTrackId === null) {
          if (state.queue.length === 0) return;
          const queueIndex = state.queueIndex >= 0 && state.queueIndex < state.queue.length ? state.queueIndex : 0;
          const trackId = state.queue[queueIndex];
          set({ queueIndex, currentTrackId: trackId, durationMs: trackResolver?.(trackId)?.durationMs ?? 0 });
          loadTrack(trackId, true);
          return;
        }
        requestPlayCurrent();
      },

      pause: () => {
        const el = ensureAudio();
        if (el) el.pause();
        else set({ isPlaying: false });
      },

      next: () => advance(false),

      previous: () => {
        const state = get();
        if (state.currentTrackId === null) return;
        const el = ensureAudio();
        if (state.currentTimeMs > 3000 && el) {
          try {
            el.currentTime = 0;
          } catch {
            // ignore
          }
          set({ currentTimeMs: 0 });
          return;
        }
        if (state.queue.length === 0) return;
        let currentIndex = state.queueIndex;
        if (currentIndex < 0 || currentIndex >= state.queue.length || state.queue[currentIndex] !== state.currentTrackId) {
          currentIndex = Math.max(0, state.queue.indexOf(state.currentTrackId));
        }
        const prevIndex = pickPrevIndex({ length: state.queue.length, currentIndex, repeatMode: state.repeatMode });
        if (prevIndex < 0) return;
        if (prevIndex === currentIndex) {
          if (el) {
            try {
              el.currentTime = 0;
            } catch {
              // ignore
            }
          }
          set({ currentTimeMs: 0 });
          return;
        }
        set({ queueIndex: prevIndex });
        loadTrack(state.queue[prevIndex], true);
      },

      seek: (ms) => {
        const state = get();
        if (state.currentTrackId === null) return;
        const duration = state.durationMs || trackResolver?.(state.currentTrackId)?.durationMs || 0;
        const target = clamp(ms, 0, duration > 0 ? duration : ms);
        const el = ensureAudio();
        if (el && el.getAttribute('src')) {
          try {
            el.currentTime = target / 1000;
          } catch {
            pendingSeekMs = target;
          }
          set({ currentTimeMs: target });
        } else {
          loadTrack(state.currentTrackId, false, target);
          set({ currentTimeMs: target });
        }
      },

      setVolume: (volume) => {
        const next = clamp(volume, 0, 1);
        const el = ensureAudio();
        if (el) el.volume = next;
        set({ volume: next });
      },

      toggleMute: () => {
        const muted = !get().muted;
        const el = ensureAudio();
        if (el) el.muted = muted;
        set({ muted });
      },

      toggleShuffle: () => set({ shuffle: !get().shuffle }),

      cycleRepeat: () => {
        const current = get().repeatMode;
        const next: RepeatMode = current === 'off' ? 'all' : current === 'all' ? 'one' : 'off';
        set({ repeatMode: next });
      },

      addToQueue: (trackId) => {
        const state = get();
        const queue = [...state.queue, trackId];
        if (state.currentTrackId === null) {
          set({ queue, queueIndex: 0, currentTrackId: trackId, durationMs: trackResolver?.(trackId)?.durationMs ?? 0, contextLabel: 'Up next' });
          loadTrack(trackId, false);
        } else {
          set({ queue });
        }
      },

      playNext: (trackId) => {
        const state = get();
        if (state.currentTrackId === null || state.queue.length === 0) {
          set({
            queue: [trackId],
            queueIndex: 0,
            currentTrackId: trackId,
            durationMs: trackResolver?.(trackId)?.durationMs ?? 0,
            contextLabel: 'Up next',
          });
          loadTrack(trackId, false);
          return;
        }
        let currentIndex = state.queueIndex;
        if (currentIndex < 0 || currentIndex >= state.queue.length || state.queue[currentIndex] !== state.currentTrackId) {
          currentIndex = Math.max(0, state.queue.indexOf(state.currentTrackId));
        }
        set({ queue: insertAfterCurrent(state.queue, currentIndex, trackId) });
      },

      jumpToQueueIndex: (index) => {
        const state = get();
        if (index < 0 || index >= state.queue.length) return;
        set({ queueIndex: index });
        const trackId = state.queue[index];
        if (state.currentTrackId === trackId && audioEl?.getAttribute('src')) {
          requestPlayCurrent();
          return;
        }
        loadTrack(trackId, true);
      },

      removeFromQueue: (index) => {
        const state = get();
        const result = removeQueueItem(state.queue, state.queueIndex, index);
        if (!result.removedCurrent) {
          set({ queue: result.queue, queueIndex: result.currentIndex });
          return;
        }
        if (result.queue.length === 0) {
          stopEverything(true);
          return;
        }
        const wasPlaying = state.isPlaying;
        set({ queue: result.queue, queueIndex: result.currentIndex });
        loadTrack(result.queue[result.currentIndex], wasPlaying);
      },

      clearQueue: () => stopEverything(true),

      reconcileQueue: (validIds) => {
        const state = get();
        if (state.queue.length === 0) return;
        const queue = state.queue.filter((id) => validIds.has(id));
        if (queue.length === state.queue.length) return;
        if (queue.length === 0) {
          stopEverything(true);
          return;
        }
        const currentStillValid = state.currentTrackId !== null && validIds.has(state.currentTrackId);
        if (!currentStillValid) {
          endPlay(false);
          stopRaf();
          if (audioEl) {
            audioEl.pause();
            audioEl.removeAttribute('src');
            audioEl.load();
          }
          const nextId = queue[0];
          set({
            queue,
            queueIndex: 0,
            currentTrackId: nextId,
            currentTimeMs: 0,
            durationMs: trackResolver?.(nextId)?.durationMs ?? 0,
            isPlaying: false,
            playbackError: null,
          });
          return;
        }
        let queueIndex = 0;
        let seen = 0;
        for (let i = 0; i < state.queue.length; i += 1) {
          if (!validIds.has(state.queue[i])) continue;
          if (i === state.queueIndex) queueIndex = seen;
          seen += 1;
        }
        set({ queue, queueIndex });
      },

      releaseForFileEdit: (trackId) => {
        const state = get();
        if (state.currentTrackId !== trackId) return;
        endPlay(false);
        stopRaf();
        if (audioEl) {
          audioEl.pause();
          audioEl.removeAttribute('src');
          audioEl.load();
        }
        set({
          isPlaying: false,
          currentTimeMs: 0,
          durationMs: trackResolver?.(trackId)?.durationMs ?? state.durationMs,
          playbackError: null,
        });
      },
    }),
    {
      name: 'galaxy-player-v1',
      partialize: (state) => ({
        queue: state.queue,
        queueIndex: state.queueIndex,
        currentTrackId: state.currentTrackId,
        volume: state.volume,
        muted: state.muted,
        shuffle: state.shuffle,
        repeatMode: state.repeatMode,
      }),
    },
  ),
);
