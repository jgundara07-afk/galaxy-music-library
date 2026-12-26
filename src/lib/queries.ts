import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from './api';
import { readCachedLibrary, writeCachedLibrary } from './pwa';
import { STATS_CHANGED_EVENT } from './playStats';
import type { LibraryData, StatsData } from './types';

export const LIBRARY_KEY = ['library'] as const;
export const STATS_KEY = ['stats'] as const;
export const SETTINGS_KEY = ['settings'] as const;

export function useLibrary() {
  return useQuery<LibraryData>({
    queryKey: LIBRARY_KEY,
    queryFn: async () => {
      try {
        const data = await api.library();
        writeCachedLibrary(data);
        return data;
      } catch (error) {
        const cached = readCachedLibrary();
        if (cached) return cached;
        throw error;
      }
    },
    staleTime: 15_000,
  });
}

export function useStats(enabled = true) {
  return useQuery<StatsData>({
    queryKey: STATS_KEY,
    queryFn: api.stats,
    staleTime: 10_000,
    enabled,
  });
}

export function useInvalidateLibrary() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    void queryClient.invalidateQueries({ queryKey: STATS_KEY });
  };
}

export function useStatsEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const onChange = () => {
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
    };
    window.addEventListener(STATS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(STATS_CHANGED_EVENT, onChange);
  }, [queryClient]);
}
