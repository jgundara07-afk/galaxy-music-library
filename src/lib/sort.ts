import type { Track, TrackFilter, TrackSort } from './types';

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export function filterTracks(tracks: Track[], filter: TrackFilter): Track[] {
  switch (filter) {
    case 'review':
      return tracks.filter((track) => track.needsReview);
    case 'local':
      return tracks.filter((track) => track.sourceType === 'local');
    case 'links':
      return tracks.filter((track) => track.sourceType === 'youtube');
    default:
      return tracks;
  }
}

export function sortTracks(tracks: Track[], sort: TrackSort, playCounts?: Map<number, number>): Track[] {
  const list = [...tracks];
  const byTitle = (a: Track, b: Track) => collator.compare(a.title, b.title) || a.id - b.id;
  switch (sort) {
    case 'title':
      return list.sort(byTitle);
    case 'artist':
      return list.sort((a, b) => collator.compare(a.artist, b.artist) || byTitle(a, b));
    case 'album':
      return list.sort(
        (a, b) =>
          collator.compare(a.album || '\uffff', b.album || '\uffff') ||
          collator.compare(a.artist, b.artist) ||
          (a.trackNumber ?? 9999) - (b.trackNumber ?? 9999) ||
          byTitle(a, b),
      );
    case 'duration':
      return list.sort((a, b) => b.durationMs - a.durationMs || byTitle(a, b));
    case 'plays':
      return list.sort(
        (a, b) => (playCounts?.get(b.id) ?? 0) - (playCounts?.get(a.id) ?? 0) || byTitle(a, b),
      );
    case 'recent':
    default:
      return list.sort((a, b) => {
        const diff = new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime();
        return diff || b.id - a.id;
      });
  }
}

export const TRACK_SORT_LABELS: Record<TrackSort, string> = {
  recent: 'Recently added',
  title: 'Title A to Z',
  artist: 'Artist A to Z',
  album: 'Album A to Z',
  duration: 'Longest first',
  plays: 'Most played',
};

export const TRACK_FILTER_LABELS: Record<TrackFilter, string> = {
  all: 'All tracks',
  review: 'Needs review',
  local: 'From this PC',
  links: 'From links',
};
