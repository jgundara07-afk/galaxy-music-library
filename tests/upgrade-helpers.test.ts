import { describe, expect, it } from 'vitest';
import { acquisitionLabel, budgetInputError, formatGb, formatGbRange, replacementActionLabel } from '../src/lib/upgrade';
import { baseTitle, compareFingerprints, evaluateMatch, versionSignature } from '../server/upgradeMatch.mjs';

const base = {
  durationDeltaMs: 0,
  toleranceMs: 1500,
  fingerprintSimilarity: 0.97,
  targetTitle: 'Track 47',
  sourceTitle: 'Track 47',
  targetArtist: 'Nova Vale',
  sourceArtist: 'Nova Vale',
  targetAlbum: 'First Light',
  sourceAlbum: 'First Light',
  targetVersionType: 'unknown',
  sourceVersionType: 'unknown',
};

describe('upgrade match rules', () => {
  it('accepts the same recording by fingerprint, duration and metadata', () => {
    expect(evaluateMatch(base).reasonCode).toBe('matched');
    expect(evaluateMatch(base).ok).toBe(true);
  });

  it('blocks duration, fingerprint and metadata mismatches', () => {
    expect(evaluateMatch({ ...base, durationDeltaMs: 4000 }).reasonCode).toBe('duration_mismatch');
    expect(evaluateMatch({ ...base, fingerprintSimilarity: 0.31 }).reasonCode).toBe('fingerprint_mismatch');
    expect(evaluateMatch({ ...base, chromaprintMatch: false }).reasonCode).toBe('fingerprint_mismatch');
    expect(evaluateMatch({ ...base, sourceArtist: 'Other Artist' }).reasonCode).toBe('metadata_mismatch');
    expect(evaluateMatch({ ...base, sourceTitle: 'Different Song' }).reasonCode).toBe('metadata_mismatch');
  });

  it('routes a remaster or live version mismatch to the version graph', () => {
    const remaster = evaluateMatch({ ...base, sourceTitle: 'Track 47 (Remastered 2011)' });
    expect(remaster.reasonCode).toBe('version_or_remaster_mismatch');
    expect(remaster.relation).toBe('remaster_of');
    const live = evaluateMatch({ ...base, sourceTitle: 'Track 47 - Live at the Hall', targetVersionType: 'original', sourceVersionType: 'live' });
    expect(live.reasonCode).toBe('version_or_remaster_mismatch');
    expect(live.relation).toBe('version_of');
    expect(versionSignature('Track 47 (Remastered 2011)', null)).toEqual(['remaster', 'remaster-2011']);
    expect(baseTitle('Track 47 (Remastered 2011)')).toBe('track 47');
  });

  it('scores identical fingerprints as 1', () => {
    const fp = { ok: true, spectral: [1, 2, 3], envelope: [1, 2, 3] };
    expect(compareFingerprints(fp, fp).similarity).toBe(1);
    expect(compareFingerprints(fp, { ok: false }).similarity).toBeNull();
  });
});

describe('upgrade and storage helpers', () => {
  it('formats GB values and ranges', () => {
    expect(formatGb(0)).toBe('0.00 GB');
    expect(formatGb(12.345)).toBe('12.35 GB');
    expect(formatGb(0.0023)).toBe('0.002 GB');
    expect(formatGbRange(20, 28)).toBe('20.00 to 28.00 GB');
  });

  it('validates the warning budget input without blocking at runtime', () => {
    expect(budgetInputError('')).toMatch(/Enter a warning budget/);
    expect(budgetInputError('-1')).toMatch(/0 or more/);
    expect(budgetInputError('abc')).toMatch(/number/);
    expect(budgetInputError('250')).toBeNull();
    expect(budgetInputError('0')).toBeNull();
  });

  it('labels acquisition sources and audit actions in plain words', () => {
    expect(acquisitionLabel('bandcamp')).toBe('Bandcamp');
    expect(acquisitionLabel('qobuz')).toBe('Qobuz');
    expect(acquisitionLabel('cd_rip')).toBe('CD rip');
    expect(acquisitionLabel('artist_official')).toBe('Artist purchase');
    expect(replacementActionLabel('replace_completed')).toBe('Replace completed');
    expect(replacementActionLabel('undo')).toBe('Undo completed');
  });
});
