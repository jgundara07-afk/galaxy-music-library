/** Pure helpers for the upgrade queue, replace dialog and storage budget panel. */

export interface AcquisitionOriginOption {
  value: string;
  label: string;
  source: string;
}

export const ACQUISITION_ORIGINS: AcquisitionOriginOption[] = [
  { value: 'bandcamp', label: 'Bandcamp', source: 'Bandcamp' },
  { value: 'qobuz', label: 'Qobuz', source: 'Qobuz' },
  { value: 'cd_rip', label: 'CD rip', source: 'CD rip' },
  { value: 'artist_official', label: 'Artist purchase', source: 'Artist purchase' },
  { value: 'purchased', label: 'Other purchase', source: 'Other purchase' },
  { value: 'unknown', label: 'Unknown', source: 'Unknown' },
];

export const REPLACE_STEPS: string[] = [
  'Match check: fingerprint and duration first, then title and artist metadata. A version or remaster mismatch blocks the upgrade and links the version graph instead of overwriting.',
  'Staged copy with checksum: the supplied file is copied to a staging folder and its checksum is compared with the import.',
  'Pointer swap in one transaction: the old file is copied to the archive folder with a checksum, then the file pointer moves. Recording identity, plays, likes, playlists, notes, metadata and user edits stay on the same track.',
  'Undo and audit: Undo restores the archived file and its previous quality label. Every step records who did what and when.',
];

export function formatGb(value: number | null | undefined): string {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return '0.00 GB';
  if (n > 0 && n < 0.1) return `${n.toFixed(3)} GB`;
  return `${n.toFixed(2)} GB`;
}

export function formatGbRange(min: number, max: number): string {
  return `${Number(min || 0).toFixed(2)} to ${Number(max || 0).toFixed(2)} GB`;
}

export function budgetInputError(value: string): string | null {
  const clean = String(value ?? '').trim();
  if (clean === '') return 'Enter a warning budget in GB. Use 0 to turn the warning off.';
  const n = Number(clean);
  if (!Number.isFinite(n)) return 'Enter a number of GB, for example 250.';
  if (n < 0) return 'The warning budget must be 0 or more GB.';
  if (n > 100000) return 'The warning budget must be 100000 GB or less.';
  return null;
}

export function acquisitionLabel(value: string): string {
  return ACQUISITION_ORIGINS.find((option) => option.value === value)?.label || value || 'Unknown';
}

export function replacementActionLabel(action: string): string {
  switch (action) {
    case 'replace':
      return 'Replace started';
    case 'replace_completed':
      return 'Replace completed';
    case 'replace_failed':
      return 'Replace failed safely';
    case 'replace_blocked':
      return 'Replace blocked';
    case 'replace_warning':
      return 'Replace warning';
    case 'undo':
      return 'Undo completed';
    case 'undo_failed':
      return 'Undo failed safely';
    default:
      return action;
  }
}
