import { describe, expect, it } from 'vitest';
import { createSearchIndex, normalizeSearchText, runSearch, searchLibrary } from './search';
import type { Album, LibraryData, Playlist, Track } from './types';

function track(id: number, title: string, artist: string, album: string | null = null, genre: string | null = null): Track {
  return {
    id,
    title,
    artistId: id,
    artist,
    albumId: album ? id : null,
    album,
    albumArtist: artist,
    trackNumber: null,
    discNumber: null,
    year: null,
    genre,
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    sampleRate: 44_100,
    sizeBytes: 1000,
    coverUrl: null,
    thumbUrl: null,
    liked: false,
    metadataConfidence: 100,
    needsReview: false,
    sourceType: 'local',
    sourceUrl: null,
    originalName: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    streamUrl: `/api/tracks/${id}/audio`,
  };
}

function album(id: number, title: string, artist: string): Album {
  return {
    id,
    title,
    artistId: id,
    artist,
    year: 2024,
    coverUrl: null,
    trackCount: 1,
    totalDurationMs: 180_000,
    addedAt: '2026-01-01T00:00:00.000Z',
  };
}

function playlist(id: number, name: string, description = ''): Playlist {
  return {
    id,
    name,
    description,
    trackIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const library: Pick<LibraryData, 'tracks' | 'albums' | 'playlists'> = {
  tracks: [
    track(1, 'Afterglow', 'Mira Sol', 'Tidal Bloom', 'Dream Pop'),
    track(2, 'Salt Air', 'Mira Sol', 'Tidal Bloom', 'Dream Pop'),
    track(3, 'Tidal Wave', 'Other Artist', 'Waves', 'Electronic'),
    track(4, 'First Light', 'Nova Vale', 'Orbit Sketches', 'Ambient'),
    track(5, 'Café Noir', 'Élodie', null, 'Jazz'),
    track(6, "Don't Stop", 'The Lantern Set', 'Soft Signals', 'Electronic'),
  ],
  albums: [album(1, 'Tidal Bloom', 'Mira Sol'), album(2, 'Orbit Sketches', 'Nova Vale'), album(3, 'Café Sessions', 'Élodie')],
  playlists: [playlist(1, 'Late night orbit', 'Quiet listening after hours'), playlist(2, 'Ferry finds', 'Songs for the crossing')],
};

const index = createSearchIndex(library);

describe('normalizeSearchText', () => {
  it('lowercases, strips accents, apostrophes, and punctuation', () => {
    expect(normalizeSearchText("Beyoncé's  Café!!")).toBe('beyonces cafe');
    expect(normalizeSearchText('  Salt—Air  ')).toBe('salt air');
    expect(normalizeSearchText(null)).toBe('');
    expect(normalizeSearchText(undefined)).toBe('');
  });
});

describe('runSearch', () => {
  it('returns nothing for a blank query', () => {
    const results = runSearch(index, '   ');
    expect(results.total).toBe(0);
    expect(results.tracks).toEqual([]);
    expect(results.albums).toEqual([]);
    expect(results.playlists).toEqual([]);
  });

  it('matches track titles and ignores case', () => {
    const results = runSearch(index, 'AFTERGLOW');
    expect(results.tracks.map((item) => item.title)).toEqual(['Afterglow']);
    expect(results.total).toBe(1);
  });

  it('is accent-insensitive for tracks and albums', () => {
    const results = runSearch(index, 'cafe');
    expect(results.tracks.map((item) => item.title)).toEqual(['Café Noir']);
    expect(results.albums.map((item) => item.title)).toEqual(['Café Sessions']);
  });

  it('ignores apostrophes when matching', () => {
    const results = runSearch(index, 'dont stop');
    expect(results.tracks.map((item) => item.title)).toEqual(["Don't Stop"]);
  });

  it('requires every token to match across title, artist, and album', () => {
    expect(runSearch(index, 'mira salt').tracks.map((item) => item.title)).toEqual(['Salt Air']);
    expect(runSearch(index, 'tidal bloom').tracks.map((item) => item.title)).toEqual(['Afterglow', 'Salt Air']);
    expect(runSearch(index, 'mira zzz').total).toBe(0);
  });

  it('ranks title matches ahead of album-only matches', () => {
    const results = runSearch(index, 'tidal');
    expect(results.tracks.map((item) => item.title)).toEqual(['Tidal Wave', 'Afterglow', 'Salt Air']);
    expect(results.albums.map((item) => item.title)).toEqual(['Tidal Bloom']);
  });

  it('finds albums by title or artist', () => {
    expect(runSearch(index, 'orbit').albums.map((item) => item.title)).toEqual(['Orbit Sketches']);
    expect(runSearch(index, 'mira sol').albums.map((item) => item.title)).toEqual(['Tidal Bloom']);
  });

  it('finds playlists by name and description tokens', () => {
    expect(runSearch(index, 'ferry').playlists.map((item) => item.name)).toEqual(['Ferry finds']);
    expect(runSearch(index, 'quiet after').playlists.map((item) => item.name)).toEqual(['Late night orbit']);
  });

  it('returns an empty result set rather than throwing for unknown queries', () => {
    const results = searchLibrary(library, 'zzzzqqq');
    expect(results).toEqual({ tracks: [], albums: [], playlists: [], total: 0 });
  });

  it('reports a total that equals the sum of all groups', () => {
    const results = runSearch(index, 'tidal');
    expect(results.total).toBe(results.tracks.length + results.albums.length + results.playlists.length);
  });
});

describe('search performance', () => {
  it('searches a 1000-track library quickly', () => {
    const tracks: Track[] = [];
    const albums: Album[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const albumNumber = Math.floor(i / 10);
      tracks.push(track(i + 1, `Track ${String(i + 1).padStart(4, '0')} ${i % 7 === 0 ? 'Aurora' : 'Drift'}`, `Artist ${Math.floor(albumNumber / 3)}`, `Record ${albumNumber}`));
    }
    for (let a = 0; a < 100; a += 1) albums.push(album(a + 1, `Record ${a}`, `Artist ${Math.floor(a / 3)}`));
    const big = createSearchIndex({ tracks, albums, playlists: [] });
    const started = performance.now();
    const results = runSearch(big, 'aurora');
    const elapsed = performance.now() - started;
    expect(results.tracks.length).toBe(143);
    expect(results.total).toBe(143);
    expect(results.tracks[0].title.startsWith('Track 0001')).toBe(true);
    expect(elapsed).toBeLessThan(150);
  });
});
