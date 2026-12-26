import { describe, expect, it } from 'vitest';
import {
  QUALITY_LABELS,
  QUALITY_LABEL_TEXT,
  albumQualitySummary,
  filterTracksByQuality,
  isLosslessOnlyLabel,
  isVerifiedOnlyLabel,
  qualityLabelText,
  weakestQualityLabel,
} from './quality';
import { filterTracks, sortTracks } from './sort';
import type { Track } from './types';

function track(id: number, qualityLabel: string | undefined, extra: Partial<Track> = {}): Track {
  return {
    id,
    title: `Track ${id}`,
    artistId: 1,
    artist: 'Artist',
    albumId: null,
    album: null,
    albumArtist: 'Artist',
    liked: false,
    thumbUrl: null,
    trackNumber: null,
    discNumber: null,
    year: null,
    genre: null,
    durationMs: 1000,
    format: 'flac',
    bitrate: null,
    sampleRate: 44100,
    sizeBytes: 100,
    coverUrl: null,
    metadataConfidence: 80,
    needsReview: false,
    sourceType: 'local',
    sourceUrl: null,
    originalName: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    streamUrl: '/api/tracks/1/audio',
    qualityLabel,
    ...extra,
  };
}

describe('quality badge rules', () => {
  it('uses exactly the six section 6.2 label texts and never a verdict word', () => {
    expect([...QUALITY_LABELS]).toEqual([
      'verified_lossless',
      'lossless_container_unverified',
      'suspect_transcode',
      'lossy_high',
      'lossy_source_ceiling',
      'unknown',
    ]);
    expect(QUALITY_LABEL_TEXT).toEqual({
      verified_lossless: 'Verified Lossless',
      lossless_container_unverified: 'Lossless Container Unverified',
      suspect_transcode: 'Suspect Transcode',
      lossy_high: 'Lossy High',
      lossy_source_ceiling: 'Lossy Source Ceiling',
      unknown: 'Unknown',
    });
    for (const text of Object.values(QUALITY_LABEL_TEXT)) expect(text).not.toMatch(/fake/i);
  });

  it('shows a text label for every stored value and falls back to Unknown for missing values', () => {
    expect(qualityLabelText('verified_lossless')).toBe('Verified Lossless');
    expect(qualityLabelText('suspect_transcode')).toBe('Suspect Transcode');
    expect(qualityLabelText('lossy_source_ceiling')).toBe('Lossy Source Ceiling');
    expect(qualityLabelText(undefined)).toBe('Unknown');
    expect(qualityLabelText(null)).toBe('Unknown');
    expect(qualityLabelText('')).toBe('Unknown');
    expect(qualityLabelText('not_a_label')).toBe('Unknown');
  });
});

describe('Lossless only and Verified only filters', () => {
  const tracks = [
    track(1, 'verified_lossless'),
    track(2, 'lossless_container_unverified'),
    track(3, 'suspect_transcode'),
    track(4, 'lossy_high'),
    track(5, 'lossy_source_ceiling'),
    track(6, 'unknown'),
    track(7, undefined),
  ];

  it('treats verified, unverified and suspect lossless containers as lossless only', () => {
    expect(isLosslessOnlyLabel('verified_lossless')).toBe(true);
    expect(isLosslessOnlyLabel('lossless_container_unverified')).toBe(true);
    expect(isLosslessOnlyLabel('suspect_transcode')).toBe(true);
    expect(isLosslessOnlyLabel('lossy_high')).toBe(false);
    expect(isLosslessOnlyLabel('lossy_source_ceiling')).toBe(false);
    expect(isLosslessOnlyLabel('unknown')).toBe(false);
    expect(isLosslessOnlyLabel(undefined)).toBe(false);
  });

  it('treats only Verified Lossless as verified only', () => {
    expect(isVerifiedOnlyLabel('verified_lossless')).toBe(true);
    const otherLabels: Array<string | undefined> = ['lossless_container_unverified', 'suspect_transcode', 'lossy_high', 'lossy_source_ceiling', 'unknown', undefined];
    for (const label of otherLabels) {
      expect(isVerifiedOnlyLabel(label)).toBe(false);
    }
  });

  it('filters with Lossless only', () => {
    expect(filterTracksByQuality(tracks, { losslessOnly: true, verifiedOnly: false }).map((t) => t.id)).toEqual([1, 2, 3]);
  });

  it('filters with Verified only', () => {
    expect(filterTracksByQuality(tracks, { losslessOnly: false, verifiedOnly: true }).map((t) => t.id)).toEqual([1]);
  });

  it('keeps both filters active at once and still returns only verified tracks', () => {
    expect(filterTracksByQuality(tracks, { losslessOnly: true, verifiedOnly: true }).map((t) => t.id)).toEqual([1]);
  });

  it('leaves the list untouched when no quality filter is active', () => {
    expect(filterTracksByQuality(tracks, { losslessOnly: false, verifiedOnly: false })).toHaveLength(tracks.length);
  });

  it('works together with the existing source filter, search and sort', () => {
    const mixed = [
      track(1, 'verified_lossless', { title: 'Zephyr', addedAt: '2026-01-01T00:00:00.000Z' }),
      track(2, 'verified_lossless', { title: 'Aurora', addedAt: '2026-02-01T00:00:00.000Z' }),
      track(3, 'lossy_source_ceiling', { title: 'Aurora Link', addedAt: '2026-03-01T00:00:00.000Z' }),
      track(4, 'verified_lossless', { title: 'Aurora Remote', sourceType: 'youtube', addedAt: '2026-04-01T00:00:00.000Z' }),
    ];
    const localVerified = filterTracksByQuality(filterTracks(mixed, 'local'), { losslessOnly: false, verifiedOnly: true });
    expect(localVerified.map((t) => t.id)).toEqual([1, 2]);
    const searched = localVerified.filter((t) => t.title.toLowerCase().includes('aurora'));
    expect(sortTracks(searched, 'title').map((t) => t.id)).toEqual([2]);
    expect(sortTracks(searched, 'recent').map((t) => t.id)).toEqual([2]);
  });
});

describe('album quality summary', () => {
  it('states the single label when every file has the same label', () => {
    const summary = albumQualitySummary(['verified_lossless', 'verified_lossless']);
    expect(summary.text).toBe('Verified Lossless');
    expect(summary.mixed).toBe(false);
    expect(summary.weakestLabel).toBe('verified_lossless');
  });

  it('states the weakest label plainly when files differ', () => {
    const summary = albumQualitySummary(['verified_lossless', 'lossy_source_ceiling', 'verified_lossless']);
    expect(summary.text).toBe('Labels differ. Weakest: Lossy Source Ceiling');
    expect(summary.mixed).toBe(true);
    expect(summary.weakestLabel).toBe('lossy_source_ceiling');
    expect(summary.counts.verified_lossless).toBe(2);
    expect(summary.counts.lossy_source_ceiling).toBe(1);
  });

  it('puts Suspect Transcode below lossy labels and keeps Unknown as pending analysis', () => {
    expect(albumQualitySummary(['verified_lossless', 'suspect_transcode', 'lossy_source_ceiling']).text).toBe(
      'Labels differ. Weakest: Suspect Transcode',
    );
    const pending = albumQualitySummary(['verified_lossless', 'unknown']);
    expect(pending.text).toBe('Labels differ. Weakest: Unknown (analysis pending)');
    expect(pending.pending).toBe(true);
  });

  it('reports an album of only Unknown files as pending, never as lossless', () => {
    const summary = albumQualitySummary(['unknown', 'unknown']);
    expect(summary.text).toBe('Unknown (analysis pending)');
    expect(summary.pending).toBe(true);
    expect(summary.mixed).toBe(false);
  });

  it('has an honest empty summary and weakest label fallback', () => {
    expect(albumQualitySummary([]).text).toBe('No tracks to summarize');
    expect(albumQualitySummary([]).weakestLabel).toBeNull();
    expect(weakestQualityLabel([])).toBeNull();
    expect(weakestQualityLabel(['lossy_high', 'lossy_source_ceiling'])).toBe('lossy_source_ceiling');
  });
});
