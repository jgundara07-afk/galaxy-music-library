import { postPlay } from './api';

export const STATS_CHANGED_EVENT = 'galaxy:stats-changed';

interface PlaySession {
  id: string;
  trackId: number;
  accumulatedMs: number;
  lastTickMs: number;
  active: boolean;
}

let session: PlaySession | null = null;
let timer: number | null = null;

function makeSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `play-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function emitChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STATS_CHANGED_EVENT));
}

function accumulate(): void {
  if (!session || !session.active) return;
  const now = performance.now();
  const delta = Math.max(0, now - session.lastTickMs);
  session.accumulatedMs += delta;
  session.lastTickMs = now;
}

function send(delta: number, completed: boolean, keepalive: boolean): void {
  if (!session) return;
  const payload = {
    sessionId: session.id,
    trackId: session.trackId,
    msPlayedDelta: delta,
    completed,
  };
  postPlay(payload, keepalive)
    .then((response) => {
      if (response.ok) emitChanged();
    })
    .catch(() => {
      // Stats are best-effort; playback must never be interrupted by a failed flush.
    });
}

function flush(completed: boolean, keepalive = false): void {
  if (!session) return;
  accumulate();
  const delta = Math.round(session.accumulatedMs);
  if (delta <= 0 && !completed) return;
  session.accumulatedMs = 0;
  send(delta, completed, keepalive);
}

function ensureTimer(): void {
  if (timer !== null || typeof window === 'undefined') return;
  timer = window.setInterval(() => {
    if (!session || !session.active) return;
    accumulate();
    if (session.accumulatedMs >= 4000) flush(false);
  }, 1000);
}

function clearTimer(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

/** Called when audio actually starts (or resumes) for a track. */
export function beginPlay(trackId: number): void {
  if (session && session.trackId === trackId) {
    if (!session.active) {
      session.active = true;
      session.lastTickMs = performance.now();
    }
    ensureTimer();
    return;
  }
  endPlay(false);
  session = { id: makeSessionId(), trackId, accumulatedMs: 0, lastTickMs: performance.now(), active: true };
  ensureTimer();
}

/** Called on pause. The session stays open so resuming continues the same play. */
export function pausePlay(): void {
  if (!session || !session.active) return;
  flush(false);
  session.active = false;
}

/** Ends the current play session and records the final slice. */
export function endPlay(completed: boolean): void {
  if (!session) return;
  flush(completed);
  if (session) session.active = false;
  session = null;
  clearTimer();
}

/** Flushes while the page is being hidden, without ending the session. */
export function flushForPageHide(): void {
  if (!session || !session.active) return;
  accumulate();
  if (session.accumulatedMs >= 250) {
    const delta = Math.round(session.accumulatedMs);
    session.accumulatedMs = 0;
    send(delta, false, true);
  }
}

export function currentSessionTrackId(): number | null {
  return session?.trackId ?? null;
}
