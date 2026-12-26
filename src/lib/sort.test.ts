import { describe, expect, it } from 'vitest';
import { filterTracks, sortTracks } from './sort';
import type { Track } from './types';

function makeTrack(overrides: Partial<Track> & { id: number; title: string }): Track {
  return {
    artistId: overrides.id,
    artist: 'Artist',
    albumId: null,
    album: null,
    albumArtist: 'Artist',
    trackNumber: null,
    discNumber: null,
    year: null,
    genre: null,
    durationMs: 60_000,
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
    streamUrl: `/api/tracks/${overrides.id}/audio`,
    ...overrides,
  };
}

const tracks: Track[] = [
  makeTrack({ id: 1, title: 'Track 10', artist: 'Beta', album: 'Record B', albumId: 2, trackNumber: 10, durationMs: 100_000, addedAt: '2026-01-03T00:00:00.000Z' }),
  makeTrack({ id: 2, title: 'Track 2', artist: 'Alpha', album: 'Record A', albumId: 1, trackNumber: 2, durationMs: 300_000, addedAt: '2026-01-01T00:00:00.000Z' }),
  makeTrack({ id: 3, title: 'Afterglow', artist: 'Alpha', album: 'Record A', albumId: 1, trackNumber: 1, durationMs: 200_000, addedAt: '2026-01-02T00:00:00.000Z', needsReview: true }),
  makeTrack({ id: 4, title: 'Link Song', artist: 'Gamma', album: null, durationMs: 200_000, addedAt: '2026-01-02T00:00:00.000Z', sourceType: 'youtube' }),
  makeTrack({ id: 5, title: 'Delta', artist: 'Beta', album: null, durationMs: 50_000, addedAt: '2026-01-04T00:00:00.000Z' }),
];

const ids = (list: Track[]) => list.map((item) => item.id);

describe('filterTracks', () => {
  it('returns everything for the all filter', () => {
    expect(ids(filterTracks(tracks, 'all'))).toEqual([1, 2, 3, 4, 5]);
  });

  it('filters flagged, local, and link tracks', () => {
    expect(ids(filterTracks(tracks, 'review'))).toEqual([3]);
    expect(ids(filterTracks(tracks, 'links'))).toEqual([4]);
    expect(ids(filterTracks(tracks, 'local'))).toEqual([1, 2, 3, 5]);
  });
});

describe('sortTracks', () => {
  it('does not mutate the input array', () => {
    const before = ids(tracks);
    sortTracks(tracks, 'title');
    expect(ids(tracks)).toEqual(before);
  });

  it('sorts titles naturally (Track 2 before Track 10)', () => {
    expect(ids(sortTracks(tracks, 'title'))).toEqual([3, 5, 4, 2, 1]);
  });

  it('sorts by artist then by title', () => {
    const sorted = sortTracks(tracks, 'artist');
    expect(sorted.map((item) => item.artist)).toEqual(['Alpha', 'Alpha', 'Beta', 'Beta', 'Gamma']);
    expect(ids(sorted)).toEqual([3, 2, 5, 1, 4]);
  });

  it('sorts by album, leaving untagged albums last, ordered by track number', () => {
    const sorted = sortTracks(tracks, 'album');
    expect(ids(sorted).slice(0, 3)).toEqual([3, 2, 1]);
    expect(sorted.slice(3).every((item) => item.album === null)).toBe(true);
    expect(sorted.slice(3).map((item) => item.artist)).toEqual(['Beta', 'Gamma']);
  });

  it('sorts by duration, longest first, with title tie-breaks', () => {
    const sorted = sortTracks(tracks, 'duration');
    expect(ids(sorted)).toEqual([2, 3, 4, 1, 5]);
  });

  it('sorts by play count, highest first, with title tie-breaks for unplayed tracks', () => {
    const counts = new Map<number, number>([
      [5, 4],
      [1, 2],
    ]);
    const sorted = sortTracks(tracks, 'plays', counts);
    expect(ids(sorted).slice(0, 2)).toEqual([5, 1]);
    expect(ids(sorted).slice(2)).toEqual([3, 4, 2]);
    // Without counts the order falls back to title.
    expect(ids(sortTracks(tracks, 'plays'))).toEqual([3, 5, 4, 2, 1]);
  });

  it('sorts recently added first, breaking ties by newest id', () => {
    expect(ids(sortTracks(tracks, 'recent'))).toEqual([5, 1, 4, 3, 2]);
  });
});
