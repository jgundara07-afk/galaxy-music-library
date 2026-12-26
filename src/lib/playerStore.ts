import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { api, ApiError } from './api';
import { clamp } from './format';
import { beginPlay, endPlay, pausePlay } from './playStats';
import { insertAfterCurrent, pickNextIndex, pickPrevIndex, removeQueueItem, type RepeatMode } from './queue';
import { AudioEngine, type EngineMode } from './audioEngine';
import { clampCrossfadeSec, equalPowerGains, pickReplayGainDb, preloadLeadMs, replayGainLinear, shouldStartCrossfade, type ReplayGainMode } from './crossfade';
import { clampDb } from './eq';
import type { EqPreset, PlayerCommand, PlayerData, PlayerSession, Track } from './types';
import { useUiStore } from './uiStore';

const PLAYBACK_ERROR = 'This track could not be played. The file may be missing or unreadable.';
const RESUME_KEY = 'galaxy-player-resume-v1';
const ZERO_BANDS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export interface TransitionInfo {
  mode: 'gapless' | 'crossfade' | 'cut';
  gapMs: number | null;
  at: string;
  fromTrackId: number | null;
  toTrackId: number | null;
}

export interface FadeGains {
  out: number;
  in: number;
  progress: number;
}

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
  // Player V2: crossfade, ReplayGain, EQ, engine status and measured transitions.
  crossfadeSec: number;
  replayGainMode: ReplayGainMode;
  eq: { presetName: string; preampDb: number; bands: number[] };
  eqPresets: EqPreset[];
  engineMode: EngineMode | 'idle';
  activeReplayGainDb: number | null;
  lastGapMs: number | null;
  lastTransition: TransitionInfo | null;
  fadeGains: FadeGains | null;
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
  loadPlayerPrefs: () => Promise<void>;
  restoreSession: () => void;
  setCrossfadeSec: (sec: number) => void;
  setReplayGainMode: (mode: ReplayGainMode) => void;
  applyEqPreset: (name: string) => void;
  setEqBand: (index: number, db: number) => void;
  setEqPreamp: (db: number) => void;
  saveEqPreset: (name: string) => Promise<boolean>;
  deleteEqPreset: (id: number) => Promise<void>;
}

let trackResolver: ((id: number) => Track | undefined) | null = null;
let rafId: number | null = null;
let activeSlotIndex = 0;
let restoredOnce = false;
let resumeSavedAt = 0;
let eqSaveTimer: number | null = null;
// SQLite is the source of truth for the queue and position. localStorage is only a fast cache.
let prefsFinished = false;
let serverSession: PlayerSession | null = null;
let sessionHydrating = false;
let sessionTimer: number | null = null;

interface NextPreload {
  slot: number;
  trackId: number;
  queueIndex: number;
  url: string;
}

interface FadeState {
  outgoing: number;
  incoming: number;
  fromTrackId: number | null;
  nextTrackId: number;
  nextIndex: number;
  durationMs: number;
  startedAt: number;
  pausedAt: number | null;
}

interface HandoffState {
  endedAt: number;
  nextSlot: number;
  nextTrackId: number;
  nextIndex: number;
  fromTrackId: number | null;
}

let nextPreload: NextPreload | null = null;
let fade: FadeState | null = null;
let handoff: HandoffState | null = null;

const otherSlot = (index: number): number => (index === 0 ? 1 : 0);

function showPlaybackError(): void {
  usePlayerStore.setState({ isPlaying: false, playbackError: PLAYBACK_ERROR });
  useUiStore.getState().showToast(PLAYBACK_ERROR, 'error');
}

function currentTrackFor(trackId: number | null): Track | undefined {
  return trackId == null ? undefined : trackResolver?.(trackId);
}

function gainForTrack(track: Track | undefined): { linear: number; db: number | null } {
  const mode = usePlayerStore.getState().replayGainMode;
  const db = pickReplayGainDb(mode, track);
  return { linear: replayGainLinear(db), db };
}

function readResume(): { trackId: number; positionMs: number } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(RESUME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.trackId !== 'number' || typeof parsed.positionMs !== 'number') return null;
    return { trackId: parsed.trackId, positionMs: Math.max(0, parsed.positionMs) };
  } catch {
    return null;
  }
}

function saveResume(force = false): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const now = Date.now();
    if (!force && now - resumeSavedAt < 700) return;
    resumeSavedAt = now;
    const state = usePlayerStore.getState();
    if (state.currentTrackId == null) {
      localStorage.removeItem(RESUME_KEY);
      return;
    }
    localStorage.setItem(RESUME_KEY, JSON.stringify({ trackId: state.currentTrackId, positionMs: Math.max(0, Math.round(state.currentTimeMs)) }));
  } catch {
    // Resume position is best effort.
  }
  // Mirror the position and queue to SQLite so a new origin still restores them.
  if (force) flushSession(false);
  else scheduleSessionSave(1200);
}

function sessionPayload(): Omit<PlayerSession, 'updatedAt'> {
  const state = usePlayerStore.getState();
  return {
    queue: state.queue,
    queueIndex: state.queueIndex,
    currentTrackId: state.currentTrackId,
    positionMs: Math.max(0, Math.round(state.currentTimeMs)),
    shuffle: state.shuffle,
    repeatMode: state.repeatMode,
    volume: state.volume,
    muted: state.muted,
    contextLabel: state.contextLabel,
  };
}

/** Writes the current queue and position to SQLite. keepalive is used when the page hides. */
function flushSession(keepalive = false): void {
  if (sessionHydrating || typeof window === 'undefined' || !restoredOnce) return;
  if (sessionTimer !== null) {
    window.clearTimeout(sessionTimer);
    sessionTimer = null;
  }
  const payload = sessionPayload();
  if (keepalive) {
    try {
      void fetch('/api/player/session', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // best effort on page hide
    }
    return;
  }
  void api.savePlayerSession(payload).catch(() => {});
}

function scheduleSessionSave(delay = 500): void {
  if (sessionHydrating || typeof window === 'undefined' || !restoredOnce) return;
  if (sessionTimer !== null) return;
  sessionTimer = window.setTimeout(() => {
    sessionTimer = null;
    flushSession(false);
  }, delay);
}

/** Applies the SQLite session: it wins over the local cache because origins can change. */
function applyServerSession(session: PlayerSession): void {
  const state = usePlayerStore.getState();
  let queue = (Array.isArray(session.queue) ? session.queue : []).filter((id) => Number.isInteger(id) && id > 0 && Boolean(trackResolver?.(id)));
  let currentTrackId: number | null = session.currentTrackId != null && trackResolver?.(Number(session.currentTrackId)) ? Number(session.currentTrackId) : null;
  let queueIndex = Math.max(0, Math.min(Math.max(0, queue.length - 1), Number(session.queueIndex) || 0));
  if (currentTrackId === null && queue.length > 0) currentTrackId = queue[queueIndex] ?? queue[0];
  const foundIndex = currentTrackId !== null ? queue.indexOf(currentTrackId) : -1;
  if (foundIndex >= 0) queueIndex = foundIndex;
  if (queue.length === 0) queue = [];
  const volume = Number.isFinite(Number(session.volume)) ? Math.min(1, Math.max(0, Number(session.volume))) : state.volume;
  const muted = Boolean(session.muted);
  const positionMs = currentTrackId !== null ? Math.max(0, Math.round(Number(session.positionMs) || 0)) : 0;
  sessionHydrating = true;
  try {
    engine.setVolume(volume);
    engine.setMuted(muted);
    usePlayerStore.setState({
      queue,
      queueIndex,
      currentTrackId,
      currentTimeMs: positionMs,
      durationMs: currentTrackId !== null ? trackResolver?.(currentTrackId)?.durationMs ?? 0 : 0,
      shuffle: Boolean(session.shuffle),
      repeatMode: ['off', 'all', 'one'].includes(session.repeatMode) ? session.repeatMode : 'off',
      volume,
      muted,
      contextLabel: String(session.contextLabel || 'Your library').slice(0, 120),
      isPlaying: false,
      playbackError: null,
    });
    if (currentTrackId !== null) {
      loadTrack(currentTrackId, false, positionMs);
    }
    saveResume(true);
  } finally {
    sessionHydrating = false;
  }
}

// ---------- audio engine wiring ----------

const engine = new AudioEngine({
  onPlaying: handlePlaying,
  onPaused: handlePaused,
  onEnded: handleEnded,
  onError: handleError,
  onTimeUpdate: handleTimeUpdate,
  onDuration: handleDuration,
});

function syncTime(): void {
  const state = usePlayerStore.getState();
  if (state.currentTrackId === null) return;
  const current = engine.slotTimeMs(activeSlotIndex);
  const slotDuration = engine.slotDurationMs(activeSlotIndex);
  const actualDuration = slotDuration > 0 ? slotDuration : state.durationMs;
  const next: Partial<PlayerState> = {};
  if (Math.abs(current - state.currentTimeMs) >= 16) next.currentTimeMs = Math.min(current, actualDuration || current);
  if (actualDuration > 0 && Math.abs(actualDuration - state.durationMs) > 80) next.durationMs = actualDuration;
  if (Object.keys(next).length > 0) {
    usePlayerStore.setState(next);
    saveResume(false);
  }
}

function stopRaf(): void {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
  rafId = null;
}

function startRaf(): void {
  if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
  rafId = requestAnimationFrame(tick);
}

function tick(): void {
  rafId = null;
  const state = usePlayerStore.getState();
  if (!state.isPlaying && !fade) return;
  if (!fade) syncTime();
  if (fade) {
    stepFade();
  } else if (!handoff && state.isPlaying) {
    maybePrepareNext(state);
    const remaining = (state.durationMs || 0) - (state.currentTimeMs || 0);
    if (shouldStartCrossfade(remaining, state.crossfadeSec)) startCrossfade(state);
  }
  const after = usePlayerStore.getState();
  if (after.isPlaying || fade) rafId = requestAnimationFrame(tick);
}

function handlePlaying(slotIndex: number): void {
  const state = usePlayerStore.getState();
  if (fade) {
    if (slotIndex === fade.incoming) {
      beginPlay(fade.nextTrackId);
      usePlayerStore.setState({ isPlaying: true, playbackError: null });
      startRaf();
    }
    return;
  }
  if (handoff && slotIndex === handoff.nextSlot) {
    const done = handoff;
    handoff = null;
    const gapMs = Math.round((performance.now() - done.endedAt) * 100) / 100;
    beginPlay(done.nextTrackId);
    usePlayerStore.setState({
      isPlaying: true,
      playbackError: null,
      lastGapMs: gapMs,
      lastTransition: { mode: 'gapless', gapMs, at: new Date().toISOString(), fromTrackId: done.fromTrackId, toTrackId: done.nextTrackId },
    });
    startRaf();
    return;
  }
  if (slotIndex !== activeSlotIndex) return;
  if (state.currentTrackId !== null) beginPlay(state.currentTrackId);
  usePlayerStore.setState({ isPlaying: true, playbackError: null });
  startRaf();
}

function handlePaused(slotIndex: number): void {
  if (slotIndex !== activeSlotIndex) return;
  pausePlay();
  const state = usePlayerStore.getState();
  const current = engine.slotTimeMs(activeSlotIndex);
  if (state.isPlaying) {
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: current });
  }
  saveResume(true);
  if (!fade) stopRaf();
}

function handleEnded(slotIndex: number): void {
  if (slotIndex !== activeSlotIndex) return;
  const state = usePlayerStore.getState();
  endPlay(true);
  stopRaf();

  if (state.repeatMode === 'one' && state.currentTrackId !== null) {
    engine.seekSlot(activeSlotIndex, 0);
    usePlayerStore.setState({ currentTimeMs: 0, isPlaying: false });
    void engine.playSlot(activeSlotIndex).catch((error: DOMException) => {
      if (error?.name !== 'AbortError') showPlaybackError();
    });
    return;
  }

  const pre = nextPreload && nextPreload.slot === otherSlot(activeSlotIndex) ? nextPreload : null;
  nextPreload = null;
  if (pre) {
    const endedAt = performance.now();
    const nextSlotIdx = pre.slot;
    const nextTrack = currentTrackFor(pre.trackId);
    const gain = gainForTrack(nextTrack);
    engine.setEnvelope(nextSlotIdx, 1);
    activeSlotIndex = nextSlotIdx;
    handoff = { endedAt, nextSlot: nextSlotIdx, nextTrackId: pre.trackId, nextIndex: pre.queueIndex, fromTrackId: state.currentTrackId };
    usePlayerStore.setState({
      currentTrackId: pre.trackId,
      queueIndex: pre.queueIndex,
      currentTimeMs: 0,
      durationMs: nextTrack?.durationMs ?? 0,
      isPlaying: false,
      activeReplayGainDb: gain.db,
    });
    void engine.playSlot(nextSlotIdx).catch((error: DOMException) => {
      if (error?.name === 'AbortError') return;
      handoff = null;
      showPlaybackError();
    });
    return;
  }
  advance(true);
}

function handleError(slotIndex: number): void {
  if (slotIndex !== activeSlotIndex) return;
  if (!engine.hasSource(slotIndex)) return;
  endPlay(false);
  stopRaf();
  showPlaybackError();
}

function handleTimeUpdate(slotIndex: number): void {
  if (slotIndex !== activeSlotIndex) return;
  if (rafId === null) syncTime();
}

function handleDuration(slotIndex: number, durationSec: number): void {
  if (slotIndex !== activeSlotIndex) return;
  const durationMs = Math.round(durationSec * 1000);
  if (durationMs > 0) usePlayerStore.setState({ durationMs });
}

// ---------- gapless preload and crossfade ----------

function maybePrepareNext(state: PlayerState): void {
  const idle = otherSlot(activeSlotIndex);
  // Keep a valid existing preload (index must still point at the same track).
  if (nextPreload && nextPreload.slot === idle && state.queue[nextPreload.queueIndex] === nextPreload.trackId) {
    return;
  }
  if (nextPreload) {
    nextPreload = null;
    engine.clearSlot(idle);
  }
  if (fade && fade.outgoing === idle) return;
  const nextIndex = pickNextIndex({
    length: state.queue.length,
    currentIndex: state.queueIndex,
    shuffle: state.shuffle,
    repeatMode: state.repeatMode,
    wrapManual: false,
  });
  if (nextIndex < 0) return;
  const nextId = state.queue[nextIndex];
  const nextTrack = currentTrackFor(nextId);
  if (!nextTrack) return;
  const gain = gainForTrack(nextTrack);
  engine.loadSlot(idle, nextTrack.streamUrl, { replayGain: gain.linear, startMs: 0 });
  nextPreload = { slot: idle, trackId: nextId, queueIndex: nextIndex, url: nextTrack.streamUrl };
}

function startCrossfade(state: PlayerState): void {
  if (fade || handoff) return;
  if (!nextPreload || nextPreload.slot !== otherSlot(activeSlotIndex)) return;
  if (!engine.isSlotReady(nextPreload.slot)) return;
  if (state.durationMs <= 0) return;
  const outgoing = activeSlotIndex;
  const incoming = nextPreload.slot;
  const pre = nextPreload;
  nextPreload = null;
  const nextTrack = currentTrackFor(pre.trackId);
  const gain = gainForTrack(nextTrack);
  endPlay(true);
  fade = {
    outgoing,
    incoming,
    fromTrackId: state.currentTrackId,
    nextTrackId: pre.trackId,
    nextIndex: pre.queueIndex,
    durationMs: Math.max(0.2, state.crossfadeSec),
    startedAt: performance.now(),
    pausedAt: null,
  };
  activeSlotIndex = incoming;
  engine.setEnvelope(outgoing, 1);
  engine.setEnvelope(incoming, 0);
  usePlayerStore.setState({
    currentTrackId: pre.trackId,
    queueIndex: pre.queueIndex,
    currentTimeMs: 0,
    durationMs: nextTrack?.durationMs ?? 0,
    isPlaying: true,
    playbackError: null,
    activeReplayGainDb: gain.db,
    fadeGains: { out: 1, in: 0, progress: 0 },
  });
  void engine.playSlot(incoming).catch((error: DOMException) => {
    if (error?.name === 'AbortError') return;
    cancelFade();
    showPlaybackError();
  });
}

function stepFade(): void {
  if (!fade || fade.pausedAt != null) return;
  const progress = Math.min(1, Math.max(0, (performance.now() - fade.startedAt) / (fade.durationMs * 1000)));
  const gains = equalPowerGains(progress);
  engine.setEnvelope(fade.outgoing, gains.out);
  engine.setEnvelope(fade.incoming, gains.in);
  usePlayerStore.setState({ fadeGains: { out: gains.out, in: gains.in, progress } });
  if (progress >= 1) finishFade();
}

function finishFade(): void {
  if (!fade) return;
  const done = fade;
  fade = null;
  engine.setEnvelope(done.incoming, 1);
  engine.clearSlot(done.outgoing);
  usePlayerStore.setState({
    fadeGains: null,
    lastTransition: { mode: 'crossfade', gapMs: null, at: new Date().toISOString(), fromTrackId: done.fromTrackId, toTrackId: done.nextTrackId },
  });
}

function cancelFade(): void {
  if (!fade) return;
  const done = fade;
  fade = null;
  engine.clearSlot(done.outgoing);
  engine.clearSlot(done.incoming);
  usePlayerStore.setState({ fadeGains: null });
}

// ---------- track loading ----------

function loadTrack(trackId: number, autoplay: boolean, initialSeekMs: number | null = null): boolean {
  const track = currentTrackFor(trackId);
  if (!track) {
    usePlayerStore.setState({ isPlaying: false, playbackError: 'This track is no longer in your library.' });
    return false;
  }
  if (fade) cancelFade();
  handoff = null;
  endPlay(false);
  stopRaf();
  const idle = otherSlot(activeSlotIndex);
  if (nextPreload || engine.hasSource(idle)) {
    nextPreload = null;
    engine.clearSlot(idle);
  }
  const gain = gainForTrack(track);
  engine.init();
  engine.loadSlot(activeSlotIndex, track.streamUrl, { replayGain: gain.linear, startMs: initialSeekMs ?? 0 });
  usePlayerStore.setState({
    currentTrackId: trackId,
    currentTimeMs: initialSeekMs ?? 0,
    durationMs: track.durationMs,
    isPlaying: false,
    playbackError: null,
    activeReplayGainDb: gain.db,
    fadeGains: null,
    engineMode: engine.mode,
  });
  if (autoplay) {
    void engine.playSlot(activeSlotIndex).catch((error: DOMException) => {
      if (error?.name !== 'AbortError') showPlaybackError();
    });
  }
  return true;
}

function requestPlayCurrent(): void {
  const state = usePlayerStore.getState();
  const id = state.currentTrackId;
  if (id === null) return;
  if (!engine.hasSource(activeSlotIndex)) {
    loadTrack(id, true);
    return;
  }
  if (state.durationMs > 0 && state.currentTimeMs >= state.durationMs - 120 && !fade) {
    engine.seekSlot(activeSlotIndex, 0);
    usePlayerStore.setState({ currentTimeMs: 0 });
  }
  void engine.playSlot(activeSlotIndex).catch((error: DOMException) => {
    if (error?.name !== 'AbortError') showPlaybackError();
  });
}

function nextIndexFor(state: PlayerState, auto: boolean): number {
  let currentIndex = state.queueIndex;
  if (currentIndex < 0 || currentIndex >= state.queue.length || state.queue[currentIndex] !== state.currentTrackId) {
    currentIndex = state.currentTrackId === null ? -1 : state.queue.indexOf(state.currentTrackId);
  }
  return pickNextIndex({
    length: state.queue.length,
    currentIndex,
    shuffle: state.shuffle,
    repeatMode: state.repeatMode,
    wrapManual: !auto,
  });
}

function advance(auto: boolean): void {
  const state = usePlayerStore.getState();
  if (state.queue.length === 0) {
    usePlayerStore.setState({ isPlaying: false });
    return;
  }
  const nextIndex = nextIndexFor(state, auto);
  if (nextIndex < 0) {
    usePlayerStore.setState({ isPlaying: false, currentTimeMs: state.durationMs });
    saveResume(true);
    return;
  }
  usePlayerStore.setState({ queueIndex: nextIndex });
  loadTrack(state.queue[nextIndex], true);
}

function stopEverything(clearQueue: boolean): void {
  if (fade) cancelFade();
  handoff = null;
  nextPreload = null;
  endPlay(false);
  stopRaf();
  engine.clearSlot(0);
  engine.clearSlot(1);
  const state = usePlayerStore.getState();
  usePlayerStore.setState({
    queue: clearQueue ? [] : state.queue,
    queueIndex: clearQueue ? 0 : state.queueIndex,
    currentTrackId: clearQueue ? null : state.currentTrackId,
    currentTimeMs: 0,
    isPlaying: false,
    playbackError: null,
    fadeGains: null,
    activeReplayGainDb: null,
  });
  if (clearQueue) saveResume(true);
}

// ---------- preferences from the server ----------

function applyServerPlayer(data: PlayerData): void {
  const bands = data.eq.bands?.length === 10 ? data.eq.bands.map((value) => clampDb(value)) : [...ZERO_BANDS];
  engine.setEq({ preampDb: data.eq.preampDb, bands });
  usePlayerStore.setState({
    crossfadeSec: clampCrossfadeSec(data.crossfadeSec),
    replayGainMode: data.replayGainMode,
    eq: { presetName: data.eq.presetName, preampDb: clampDb(data.eq.preampDb), bands },
    eqPresets: data.eq.presets || [],
  });
  refreshReplayGain();
  serverSession = data.session ?? null;
}

function refreshReplayGain(): void {
  const state = usePlayerStore.getState();
  const current = currentTrackFor(state.currentTrackId);
  if (current && engine.hasSource(activeSlotIndex)) {
    const gain = gainForTrack(current);
    engine.setReplayGain(activeSlotIndex, gain.linear);
    usePlayerStore.setState({ activeReplayGainDb: gain.db });
  }
  if (nextPreload) {
    const next = currentTrackFor(nextPreload.trackId);
    if (next) engine.setReplayGain(nextPreload.slot, gainForTrack(next).linear);
  }
}

function reportPrefError(error: unknown, fallback: string): void {
  const message = error instanceof ApiError ? `${error.message} ${error.recovery}`.trim() : fallback;
  useUiStore.getState().showToast(message, 'error');
}

function scheduleEqSave(): void {
  if (typeof window === 'undefined') return;
  if (eqSaveTimer !== null) window.clearTimeout(eqSaveTimer);
  eqSaveTimer = window.setTimeout(() => {
    eqSaveTimer = null;
    const state = usePlayerStore.getState();
    void api
      .updateEqState({ presetName: state.eq.presetName, preampDb: state.eq.preampDb, bands: state.eq.bands })
      .catch((error) => reportPrefError(error, 'The EQ setting could not be saved.'));
  }, 250);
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
      crossfadeSec: 0,
      replayGainMode: 'off',
      eq: { presetName: 'Flat', preampDb: 0, bands: [...ZERO_BANDS] },
      eqPresets: [],
      engineMode: 'idle',
      activeReplayGainDb: null,
      lastGapMs: null,
      lastTransition: null,
      fadeGains: null,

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
        if (state.currentTrackId === trackId && engine.hasSource(activeSlotIndex)) {
          requestPlayCurrent();
          return;
        }
        loadTrack(trackId, true);
      },

      togglePlay: () => {
        const state = get();
        if (state.isPlaying) {
          if (fade) {
            fade.pausedAt = performance.now();
            engine.pauseSlot(fade.outgoing);
            engine.pauseSlot(fade.incoming);
          } else {
            engine.pauseSlot(activeSlotIndex);
          }
          if (!engine.hasSource(activeSlotIndex)) set({ isPlaying: false });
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
        if (fade && fade.pausedAt != null) {
          // Resume both slots and continue the fade from where it stopped.
          fade.startedAt += performance.now() - fade.pausedAt;
          fade.pausedAt = null;
          void engine.playSlot(fade.outgoing).catch(() => {});
          void engine.playSlot(fade.incoming).catch((error: DOMException) => {
            if (error?.name !== 'AbortError') showPlaybackError();
          });
          startRaf();
          return;
        }
        requestPlayCurrent();
      },

      pause: () => {
        if (fade) {
          fade.pausedAt = performance.now();
          engine.pauseSlot(fade.outgoing);
          engine.pauseSlot(fade.incoming);
        } else {
          engine.pauseSlot(activeSlotIndex);
        }
        if (!engine.hasSource(activeSlotIndex)) set({ isPlaying: false });
      },

      next: () => {
        const state = get();
        if (fade) cancelFade();
        handoff = null;
        const nextIndex = nextIndexFor(state, false);
        if (nextIndex < 0) {
          if (fade) stopEverything(true);
          return;
        }
        set({ queueIndex: nextIndex });
        loadTrack(state.queue[nextIndex], true);
      },

      previous: () => {
        const state = get();
        if (state.currentTrackId === null) return;
        if (fade) cancelFade();
        handoff = null;
        if (state.currentTimeMs > 3000 && !fade) {
          engine.seekSlot(activeSlotIndex, 0);
          set({ currentTimeMs: 0 });
          saveResume(true);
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
          engine.seekSlot(activeSlotIndex, 0);
          set({ currentTimeMs: 0 });
          saveResume(true);
          return;
        }
        set({ queueIndex: prevIndex });
        loadTrack(state.queue[prevIndex], true);
      },

      seek: (ms) => {
        const state = get();
        if (state.currentTrackId === null) return;
        if (fade) {
          // Seeking during a crossfade cancels it and plays the incoming track from the target.
          const done = fade;
          cancelFade();
          const incomingTrack = currentTrackFor(done.nextTrackId);
          const target = clamp(ms, 0, incomingTrack?.durationMs || ms);
          set({ currentTimeMs: target });
          loadTrack(done.nextTrackId, true, target);
          return;
        }
        const duration = state.durationMs || trackResolver?.(state.currentTrackId)?.durationMs || 0;
        const target = clamp(ms, 0, duration > 0 ? duration : ms);
        if (engine.hasSource(activeSlotIndex)) {
          engine.seekSlot(activeSlotIndex, target);
        } else {
          loadTrack(state.currentTrackId, false, target);
        }
        set({ currentTimeMs: target });
        saveResume(true);
      },

      setVolume: (volume) => {
        const next = clamp(volume, 0, 1);
        engine.setVolume(next);
        set({ volume: next });
      },

      toggleMute: () => {
        const muted = !get().muted;
        engine.setMuted(muted);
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
        if (state.currentTrackId === trackId && engine.hasSource(activeSlotIndex) && !fade) {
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
          if (fade) cancelFade();
          handoff = null;
          endPlay(false);
          stopRaf();
          engine.clearSlot(0);
          engine.clearSlot(1);
          const nextId = queue[0];
          set({
            queue,
            queueIndex: 0,
            currentTrackId: nextId,
            currentTimeMs: 0,
            durationMs: trackResolver?.(nextId)?.durationMs ?? 0,
            isPlaying: false,
            playbackError: null,
            activeReplayGainDb: null,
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
        if (fade) cancelFade();
        handoff = null;
        endPlay(false);
        stopRaf();
        engine.clearSlot(activeSlotIndex);
        set({
          isPlaying: false,
          currentTimeMs: 0,
          durationMs: trackResolver?.(trackId)?.durationMs ?? state.durationMs,
          playbackError: null,
        });
      },

      loadPlayerPrefs: async () => {
        try {
          const data = await api.player();
          applyServerPlayer(data);
        } catch {
          // The player still works with local defaults when the server is not reachable.
        } finally {
          prefsFinished = true;
          void get().restoreSession();
        }
      },

      restoreSession: () => {
        if (restoredOnce) return;
        const state = get();
        if (!trackResolver) return;
        if (!prefsFinished) return;
        // A play or click before prefs arrived wins; do not overwrite it with the stored session.
        if (state.isPlaying || (state.currentTrackId === null && engine.hasSource(activeSlotIndex))) {
          restoredOnce = true;
          return;
        }
        restoredOnce = true;
        if (serverSession) {
          applyServerSession(serverSession);
          return;
        }
        // No saved SQLite session yet: restore from the local cache (it will be saved to SQLite next).
        if (state.currentTrackId === null || state.queue.length === 0) return;
        const index = state.queue.indexOf(state.currentTrackId);
        if (index < 0) return;
        const resume = readResume();
        const startMs = resume && resume.trackId === state.currentTrackId ? resume.positionMs : 0;
        if (index !== state.queueIndex) set({ queueIndex: index });
        loadTrack(state.currentTrackId, false, startMs);
      },

      setCrossfadeSec: (sec) => {
        const value = clampCrossfadeSec(sec);
        set({ crossfadeSec: value });
        void api.updatePlayerSettings({ crossfadeSec: value }).catch((error) => reportPrefError(error, 'The crossfade setting could not be saved.'));
      },

      setReplayGainMode: (mode) => {
        if (!['off', 'track', 'album'].includes(mode)) return;
        set({ replayGainMode: mode });
        refreshReplayGain();
        void api.updatePlayerSettings({ replayGainMode: mode }).catch((error) => reportPrefError(error, 'The ReplayGain setting could not be saved.'));
      },

      applyEqPreset: (name) => {
        const state = get();
        const preset = state.eqPresets.find((entry) => entry.name.toLowerCase() === String(name).toLowerCase());
        if (!preset) return;
        const bands = preset.bands.map((value) => clampDb(value));
        engine.setEq({ preampDb: preset.preampDb, bands });
        set({ eq: { presetName: preset.name, preampDb: clampDb(preset.preampDb), bands } });
        void api
          .updateEqState({ presetName: preset.name, preampDb: preset.preampDb, bands })
          .catch((error) => reportPrefError(error, 'The EQ preset could not be saved.'));
      },

      setEqBand: (index, db) => {
        const state = get();
        if (index < 0 || index >= 10) return;
        const bands = state.eq.bands.map((value, i) => (i === index ? clampDb(db) : value));
        const eq = { presetName: 'Custom', preampDb: state.eq.preampDb, bands };
        engine.setEq(eq);
        set({ eq });
        scheduleEqSave();
      },

      setEqPreamp: (db) => {
        const state = get();
        const eq = { presetName: 'Custom', preampDb: clampDb(db), bands: state.eq.bands };
        engine.setEq(eq);
        set({ eq });
        scheduleEqSave();
      },

      saveEqPreset: async (name) => {
        const state = get();
        try {
          const result = await api.createEqPreset({ name, preampDb: state.eq.preampDb, bands: state.eq.bands });
          applyServerPlayer({
            eq: { ...result.state, presets: result.presets },
            crossfadeSec: state.crossfadeSec,
            replayGainMode: state.replayGainMode,
          });
          useUiStore.getState().showToast(`Preset “${result.preset.name}” saved.`, 'success');
          return true;
        } catch (error) {
          reportPrefError(error, 'The preset could not be saved.');
          return false;
        }
      },

      deleteEqPreset: async (id) => {
        try {
          const data = await api.deleteEqPreset(id);
          applyServerPlayer(data);
          useUiStore.getState().showToast('Preset deleted.', 'success');
        } catch (error) {
          reportPrefError(error, 'The preset could not be deleted.');
        }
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
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        engine.setVolume(state.volume);
        engine.setMuted(state.muted);
      },
    },
  ),
);

// Keep the engine volume/mute in sync and persist queue, mode, and volume changes to SQLite.
usePlayerStore.subscribe((state, previous) => {
  if (state.volume !== previous.volume) engine.setVolume(state.volume);
  if (state.muted !== previous.muted) engine.setMuted(state.muted);
  const sessionChanged =
    state.queue !== previous.queue ||
    state.queueIndex !== previous.queueIndex ||
    state.currentTrackId !== previous.currentTrackId ||
    state.shuffle !== previous.shuffle ||
    state.repeatMode !== previous.repeatMode ||
    state.volume !== previous.volume ||
    state.muted !== previous.muted ||
    state.contextLabel !== previous.contextLabel;
  if (sessionChanged) scheduleSessionSave(250);
});

/** Runs a playback or EQ command from the MCP channel in the open window. */
export async function executePlayerCommand(command: PlayerCommand): Promise<Record<string, unknown>> {
  if (command.type === 'control_playback') {
    const action = command.action;
    if (action === 'play') {
      if (command.trackId == null) throw new Error('track_id is required for play.');
      const context = command.queueTrackIds && command.queueTrackIds.length > 0 ? command.queueTrackIds : [command.trackId];
      const queueIds = context.includes(command.trackId) ? context : [...context, command.trackId];
      usePlayerStore.getState().playTrack(command.trackId, queueIds, 'MCP request');
      return { playing: true, track_id: command.trackId, queue_length: queueIds.length };
    }
    if (action === 'pause') {
      usePlayerStore.getState().pause();
      return { playing: false };
    }
    if (action === 'toggle') {
      usePlayerStore.getState().togglePlay();
      return { playing: usePlayerStore.getState().isPlaying };
    }
    if (action === 'set_liked') {
      const state = usePlayerStore.getState();
      const trackId = command.trackId != null ? Number(command.trackId) : state.currentTrackId;
      if (trackId == null) throw new Error('track_id is required to change a like.');
      const result = await api.setLiked(trackId, Boolean(command.liked));
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('galaxy:library-changed', { detail: { trackId } }));
      return { trackId, liked: result.track.liked };
    }
    if (action === 'resume') {
      const state = usePlayerStore.getState();
      if (!state.isPlaying) state.togglePlay();
      return { playing: true, track_id: usePlayerStore.getState().currentTrackId };
    }
    if (action === 'next' || action === 'previous') {
      const state = usePlayerStore.getState();
      if (action === 'next') state.next();
      else state.previous();
      return { track_id: usePlayerStore.getState().currentTrackId };
    }
    if (action === 'seek') {
      const seconds = Number(command.seekSeconds);
      if (!Number.isFinite(seconds)) throw new Error('seek_seconds is required.');
      usePlayerStore.getState().seek(Math.max(0, seconds) * 1000);
      return { position_ms: usePlayerStore.getState().currentTimeMs };
    }
    if (action === 'volume') {
      const volume = Number(command.volume);
      if (!Number.isFinite(volume)) throw new Error('volume is required.');
      usePlayerStore.getState().setVolume(volume);
      return { volume: usePlayerStore.getState().volume };
    }
    if (action === 'queue') {
      const ids = command.queueTrackIds || [];
      if (ids.length === 0) throw new Error('queue_track_ids is required.');
      usePlayerStore.getState().playTrack(ids[0], ids, 'MCP request');
      return { playing: true, track_id: ids[0], queue_length: ids.length };
    }
    throw new Error(`Unknown playback action: ${String(action)}`);
  }
  if (command.type === 'set_equalizer') {
    const state = usePlayerStore.getState();
    if (command.presetName) {
      const preset = state.eqPresets.find((entry) => entry.name.toLowerCase() === String(command.presetName).toLowerCase());
      if (!preset) throw new Error(`EQ preset not found: ${command.presetName}`);
      state.applyEqPreset(preset.name);
      return { preset_name: preset.name, bands: preset.bands, preamp_db: preset.preampDb };
    }
    if (!Array.isArray(command.bands) || command.bands.length !== 10) throw new Error('bands_10 must have 10 values.');
    const preamp = Number.isFinite(Number(command.preampDb)) ? Number(command.preampDb) : state.eq.preampDb;
    state.setEqPreamp(preamp);
    command.bands.forEach((value, index) => usePlayerStore.getState().setEqBand(index, Number(value)));
    const next = usePlayerStore.getState().eq;
    return { preamp_db: next.preampDb, bands: next.bands, preset_name: next.presetName };
  }
  throw new Error(`Unknown command type: ${String(command.type)}`);
}

/** Read-only debug access for automated checks. Not used by the UI. */
export function playerDebugSnapshot(): {
  mode: EngineMode;
  ctxState: string | null;
  limiter: boolean;
  bands: number[];
  envelopes: number[];
  replayGains: number[];
} {
  return engine.debugInfo();
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    saveResume(true);
    flushSession(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveResume(true);
      flushSession(true);
    }
  });
}
