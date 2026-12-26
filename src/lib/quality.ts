import type { Track } from './types';

/**
 * Quality labels are evidence wording only. They are never a verdict.
 * Keep this text identical to server/quality.mjs LABEL_TEXT.
 */
export const QUALITY_LABELS = [
  'verified_lossless',
  'lossless_container_unverified',
  'suspect_transcode',
  'lossy_high',
  'lossy_source_ceiling',
  'unknown',
] as const;

export type QualityLabel = (typeof QUALITY_LABELS)[number];

export const QUALITY_LABEL_TEXT: Record<QualityLabel, string> = {
  verified_lossless: 'Verified Lossless',
  lossless_container_unverified: 'Lossless Container Unverified',
  suspect_transcode: 'Suspect Transcode',
  lossy_high: 'Lossy High',
  lossy_source_ceiling: 'Lossy Source Ceiling',
  unknown: 'Unknown',
};

/** Weakest first, strongest last. Unknown is weakest because it is an omission until analysis runs. */
export const QUALITY_STRENGTH: Record<QualityLabel, number> = {
  unknown: 0,
  suspect_transcode: 1,
  lossy_source_ceiling: 2,
  lossy_high: 3,
  lossless_container_unverified: 4,
  verified_lossless: 5,
};

export const SOURCE_CEILING_TEXT: Record<string, string> = {
  lossless_source: 'Lossless source',
  lossy_source: 'Lossy source (permanent)',
  unknown: 'Unknown',
};

export function normaliseQualityLabel(label: string | null | undefined): QualityLabel {
  return (QUALITY_LABELS as readonly string[]).includes(label || '') ? (label as QualityLabel) : 'unknown';
}

export function qualityLabelText(label: string | null | undefined): string {
  return QUALITY_LABEL_TEXT[normaliseQualityLabel(label)];
}

/**
 * Lossless only shows tracks whose container is lossless and whose source is not
 * a known lossy ceiling. Suspect Transcode stays visible with its label because
 * hiding it would leave out evidence. Unknown stays out until analysis runs.
 */
export function isLosslessOnlyLabel(label: string | null | undefined): boolean {
  const clean = normaliseQualityLabel(label);
  return clean === 'verified_lossless' || clean === 'lossless_container_unverified' || clean === 'suspect_transcode';
}

export function isVerifiedOnlyLabel(label: string | null | undefined): boolean {
  return normaliseQualityLabel(label) === 'verified_lossless';
}

export interface QualityFilterState {
  losslessOnly: boolean;
  verifiedOnly: boolean;
}

export const NO_QUALITY_FILTER: QualityFilterState = { losslessOnly: false, verifiedOnly: false };

export function filterTracksByQuality(tracks: Track[], state: QualityFilterState): Track[] {
  if (!state.losslessOnly && !state.verifiedOnly) return tracks;
  return tracks.filter((track) => {
    if (state.losslessOnly && !isLosslessOnlyLabel(track.qualityLabel)) return false;
    if (state.verifiedOnly && !isVerifiedOnlyLabel(track.qualityLabel)) return false;
    return true;
  });
}

export function weakestQualityLabel(labels: Array<string | null | undefined>): QualityLabel | null {
  if (labels.length === 0) return null;
  let weakest: QualityLabel = 'verified_lossless';
  for (const label of labels) {
    const clean = normaliseQualityLabel(label);
    if (QUALITY_STRENGTH[clean] < QUALITY_STRENGTH[weakest]) weakest = clean;
  }
  return weakest;
}

export interface AlbumQualitySummary {
  weakestLabel: QualityLabel | null;
  labelText: string;
  mixed: boolean;
  pending: boolean;
  counts: Record<QualityLabel, number>;
  text: string;
}

/** Plain album summary: the weakest label when files differ, with no colour-only signal. */
export function albumQualitySummary(labels: Array<string | null | undefined>): AlbumQualitySummary {
  const counts = Object.fromEntries(QUALITY_LABELS.map((label) => [label, 0])) as Record<QualityLabel, number>;
  for (const label of labels) counts[normaliseQualityLabel(label)] += 1;
  const weakestLabel = weakestQualityLabel(labels);
  if (!weakestLabel) {
    return {
      weakestLabel: null,
      labelText: 'Unknown',
      mixed: false,
      pending: false,
      counts,
      text: 'No tracks to summarize',
    };
  }
  const distinct = QUALITY_LABELS.filter((label) => counts[label] > 0);
  const mixed = distinct.length > 1;
  const pending = counts.unknown > 0;
  const weakestText = QUALITY_LABEL_TEXT[weakestLabel];
  let text: string;
  if (!mixed) {
    text = weakestLabel === 'unknown' ? 'Unknown (analysis pending)' : weakestText;
  } else {
    text = `Labels differ. Weakest: ${weakestText}${weakestLabel === 'unknown' ? ' (analysis pending)' : ''}`;
  }
  return { weakestLabel, labelText: weakestText, mixed, pending, counts, text };
}

export function albumQualitySummaryForTracks(tracks: Track[]): AlbumQualitySummary {
  return albumQualitySummary(tracks.map((track) => track.qualityLabel));
}
