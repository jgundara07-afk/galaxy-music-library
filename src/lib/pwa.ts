import { useEffect, useState } from 'react';
import type { LibraryData } from './types';

export const CACHED_LIBRARY_KEY = 'galaxy.cachedLibrary.v1';

export function readCachedLibrary(): LibraryData | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(CACHED_LIBRARY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LibraryData;
    if (!parsed || !Array.isArray(parsed.tracks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCachedLibrary(data: LibraryData) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CACHED_LIBRARY_KEY, JSON.stringify(data));
  } catch {
    // Storage can be full or unavailable; the live library still works.
  }
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    setOnline(navigator.onLine !== false);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  return online;
}

export function useStandaloneDisplay(): boolean {
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const media = window.matchMedia?.('(display-mode: standalone)');
    const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    const update = () => setStandalone(Boolean(media?.matches) || iosStandalone);
    update();
    media?.addEventListener?.('change', update);
    return () => media?.removeEventListener?.('change', update);
  }, []);
  return standalone;
}
