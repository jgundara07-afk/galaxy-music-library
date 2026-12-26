import type { Album, LibraryData, Playlist, Track } from './types';

export function normalizeSearchText(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

interface TrackEntry {
  item: Track;
  title: string;
  artist: string;
  album: string;
  all: string;
  titleTokens: string[];
}

interface AlbumEntry {
  item: Album;
  title: string;
  artist: string;
  all: string;
}

interface PlaylistEntry {
  item: Playlist;
  name: string;
  description: string;
  all: string;
}

export interface SearchIndex {
  tracks: TrackEntry[];
  albums: AlbumEntry[];
  playlists: PlaylistEntry[];
}

export interface SearchResults {
  tracks: Track[];
  albums: Album[];
  playlists: Playlist[];
  total: number;
}

export function createSearchIndex(library: Pick<LibraryData, 'tracks' | 'albums' | 'playlists'>): SearchIndex {
  return {
    tracks: library.tracks.map((item) => {
      const title = normalizeSearchText(item.title);
      const artist = normalizeSearchText(item.artist);
      const album = normalizeSearchText(item.album || '');
      return { item, title, artist, album, all: `${title} ${artist} ${album}`.trim(), titleTokens: title.split(' ') };
    }),
    albums: library.albums.map((item) => {
      const title = normalizeSearchText(item.title);
      const artist = normalizeSearchText(item.artist);
      return { item, title, artist, all: `${title} ${artist}` };
    }),
    playlists: library.playlists.map((item) => {
      const name = normalizeSearchText(item.name);
      const description = normalizeSearchText(item.description);
      return { item, name, description, all: `${name} ${description}` };
    }),
  };
}

function allTokensMatch(tokens: string[], haystack: string): boolean {
  for (const token of tokens) {
    if (!haystack.includes(token)) return false;
  }
  return true;
}

function fieldScore(field: string, tokens: string[], weights: { exact: number; prefix: number; wordPrefix: number; includes: number }): number {
  const joined = tokens.join(' ');
  if (field === joined) return weights.exact;
  if (field.startsWith(joined)) return weights.prefix;
  if (tokens.length > 1 && tokens.every((token) => field.split(' ').some((word) => word.startsWith(token)))) {
    return weights.wordPrefix;
  }
  return weights.includes;
}

export function runSearch(index: SearchIndex, rawQuery: string): SearchResults {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return { tracks: [], albums: [], playlists: [], total: 0 };
  const tokens = normalized.split(' ').filter(Boolean);

  const trackMatches: Array<{ item: Track; score: number }> = [];
  for (const entry of index.tracks) {
    if (!allTokensMatch(tokens, entry.all)) continue;
    let score = 0;
    if (allTokensMatch(tokens, entry.title)) score += fieldScore(entry.title, tokens, { exact: 120, prefix: 90, wordPrefix: 70, includes: 50 });
    if (allTokensMatch(tokens, `${entry.artist} ${entry.album}`.trim())) score += fieldScore(`${entry.artist} ${entry.album}`.trim(), tokens, { exact: 55, prefix: 45, wordPrefix: 38, includes: 28 });
    // Prefer title matches over artist-only matches and shorter titles slightly.
    score -= Math.min(8, Math.floor(entry.title.length / 16));
    trackMatches.push({ item: entry.item, score });
  }
  trackMatches.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title) || a.item.id - b.item.id);

  const albumMatches: Array<{ item: Album; score: number }> = [];
  for (const entry of index.albums) {
    if (!allTokensMatch(tokens, entry.all)) continue;
    let score = 0;
    if (allTokensMatch(tokens, entry.title)) score += fieldScore(entry.title, tokens, { exact: 110, prefix: 85, wordPrefix: 68, includes: 48 });
    if (allTokensMatch(tokens, entry.artist)) score += fieldScore(entry.artist, tokens, { exact: 45, prefix: 36, wordPrefix: 30, includes: 22 });
    albumMatches.push({ item: entry.item, score });
  }
  albumMatches.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title));

  const playlistMatches: Array<{ item: Playlist; score: number }> = [];
  for (const entry of index.playlists) {
    if (!allTokensMatch(tokens, entry.all)) continue;
    let score = 0;
    if (allTokensMatch(tokens, entry.name)) score += fieldScore(entry.name, tokens, { exact: 100, prefix: 78, wordPrefix: 62, includes: 44 });
    if (entry.description && allTokensMatch(tokens, entry.description)) score += 20;
    playlistMatches.push({ item: entry.item, score });
  }
  playlistMatches.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));

  const tracks = trackMatches.map((m) => m.item);
  const albums = albumMatches.map((m) => m.item);
  const playlists = playlistMatches.map((m) => m.item);
  return { tracks, albums, playlists, total: tracks.length + albums.length + playlists.length };
}

export function searchLibrary(library: Pick<LibraryData, 'tracks' | 'albums' | 'playlists'>, query: string): SearchResults {
  return runSearch(createSearchIndex(library), query);
}
