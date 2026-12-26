export const MINI_BOUNDS_KEY = 'galaxy.mini.bounds';
export const MINI_WINDOW_SIZE = { width: 408, height: 178 };
export const MINI_PREVIEW_LABEL =
  'Linux preview · browser route /mini-player · always-on-top, drag/snap, tray and global shortcuts blocked: needs Jatin on Windows';

export interface MiniPosition {
  x: number;
  y: number;
}

export interface MiniSize {
  width: number;
  height: number;
}

export interface MiniWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Keeps the widget fully inside a monitor work area. */
export function clampMiniPosition(position: MiniPosition, size: MiniSize, workArea: MiniWorkArea): MiniPosition {
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - size.width);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - size.height);
  return {
    x: Math.round(Math.min(maxX, Math.max(workArea.x, position.x))),
    y: Math.round(Math.min(maxY, Math.max(workArea.y, position.y))),
  };
}

/**
 * Snaps the widget to nearby work-area edges (within threshold px) or clamps it.
 * Pure function shared by unit tests and the desktop window code.
 */
export function snapMiniPosition(
  position: MiniPosition,
  size: MiniSize,
  workArea: MiniWorkArea,
  threshold = 24,
): MiniPosition {
  const clamped = clampMiniPosition(position, size, workArea);
  let { x, y } = clamped;
  const right = workArea.x + workArea.width - size.width;
  const bottom = workArea.y + workArea.height - size.height;
  if (Math.abs(x - workArea.x) <= threshold) x = workArea.x;
  else if (Math.abs(x - right) <= threshold) x = right;
  if (Math.abs(y - workArea.y) <= threshold) y = workArea.y;
  else if (Math.abs(y - bottom) <= threshold) y = bottom;
  return { x: Math.round(x), y: Math.round(y) };
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Browser fallback for remembered widget position. The Tauri shell stores the same bounds in a file. */
export function readStoredMiniPosition(storage: StorageLike | null = defaultStorage()): MiniPosition | null {
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(MINI_BOUNDS_KEY) || 'null');
    if (!parsed || !Number.isFinite(Number(parsed.x)) || !Number.isFinite(Number(parsed.y))) return null;
    return { x: Math.round(Number(parsed.x)), y: Math.round(Number(parsed.y)) };
  } catch {
    return null;
  }
}

export function writeStoredMiniPosition(position: MiniPosition, storage: StorageLike | null = defaultStorage()): MiniPosition {
  const clean = { x: Math.round(position.x), y: Math.round(position.y) };
  try {
    storage?.setItem(MINI_BOUNDS_KEY, JSON.stringify(clean));
  } catch {
    // Position memory is best effort when storage is blocked.
  }
  return clean;
}

export function applyStoredMiniPosition(
  position: MiniPosition,
  size: MiniSize = MINI_WINDOW_SIZE,
  workArea: MiniWorkArea = { x: 0, y: 0, width: 1920, height: 1080 },
  storage: StorageLike | null = defaultStorage(),
): MiniPosition {
  const saved = readStoredMiniPosition(storage);
  return snapMiniPosition(saved || position, size, workArea, 0);
}

type TauriWindow = Window & {
  __TAURI__?: {
    core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    event?: { listen?: (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void> };
  };
};

export function tauriGlobal(): TauriWindow['__TAURI__'] | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as TauriWindow).__TAURI__;
}

export function isTauriRuntime(): boolean {
  return Boolean(tauriGlobal()?.core?.invoke);
}

export async function tauriInvoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
  const invoke = tauriGlobal()?.core?.invoke;
  if (!invoke) return undefined;
  return (await invoke(command, args)) as T;
}

/** Opens the mini-player route as a separate Tauri window, or a small browser popup in web preview. */
export async function openMiniPlayer(): Promise<'tauri' | 'browser' | 'blocked'> {
  if (isTauriRuntime()) {
    await tauriInvoke('open_mini_player');
    return 'tauri';
  }
  if (typeof window === 'undefined') return 'blocked';
  const popup = window.open('/mini-player', 'galaxy-mini-player', 'popup=yes,width=440,height=250');
  return popup ? 'browser' : 'blocked';
}
