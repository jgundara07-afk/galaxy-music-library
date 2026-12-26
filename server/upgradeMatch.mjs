/**
 * Pure matching rules for the upgrade flow (Slice 3, spec 6.5). No file or
 * database access here so these rules can be unit tested directly.
 */
export const FINGERPRINT_MIN_SIMILARITY = 0.8;

export function normalizeText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const VERSION_MARKERS = [
  /\bremaster(?:ed)?\b/,
  /\b\d{4}\s+remaster(?:ed)?\b/,
  /\blive(?:\s+at[^)\]]*)?\b/,
  /\bacoustic\b/,
  /\bdemo\b/,
  /\bradio edit\b/,
  /\bremix\b/,
  /\binstrumental\b/,
  /\bmono\b/,
  /\bstereo\b/,
  /\bdeluxe(?: edition)?\b/,
  /\bextended(?: mix| version)?\b/,
  /\bsingle version\b/,
  /\boriginal mix\b/,
  /\balbum version\b/,
];

function hasVersionMarker(text) {
  const clean = String(text || '').toLowerCase();
  return VERSION_MARKERS.some((pattern) => pattern.test(clean));
}

export function versionSignature(title, album, versionType = 'unknown') {
  const source = `${title || ''} ${album || ''}`.toLowerCase();
  const tokens = [];
  if (/\bremaster(?:ed)?\b/.test(source) || /\b\d{4}\s+remaster(?:ed)?\b/.test(source)) tokens.push('remaster');
  const yearMatch = source.match(/\b(19\d{2}|20\d{2})\s+remaster(?:ed)?\b/) || source.match(/\bremaster(?:ed)?\s*(19\d{2}|20\d{2})\b/);
  if (yearMatch) tokens.push(`remaster-${yearMatch[1]}`);
  for (const [pattern, name] of [
    [/\blive\b/, 'live'],
    [/\bacoustic\b/, 'acoustic'],
    [/\bdemo\b/, 'demo'],
    [/\bradio edit\b/, 'radio-edit'],
    [/\bremix\b/, 'remix'],
    [/\binstrumental\b/, 'instrumental'],
    [/\bmono\b/, 'mono'],
    [/\bstereo\b/, 'stereo'],
    [/\bdeluxe\b/, 'deluxe'],
    [/\bextended\b/, 'extended'],
    [/\bsingle version\b/, 'single-version'],
    [/\boriginal mix\b/, 'original-mix'],
    [/\balbum version\b/, 'album-version'],
  ]) {
    if (pattern.test(source)) tokens.push(name);
  }
  if (versionType && versionType !== 'unknown') tokens.push(`type-${String(versionType).toLowerCase()}`);
  return [...new Set(tokens)].sort();
}

export function baseTitle(title) {
  let text = String(title || '');
  // Remove bracket groups that carry a version marker, for example "(Remastered 2011)" or "[Live]".
  text = text.replace(/\s*[([][^)\]]*[)\]]/g, (group) => (hasVersionMarker(group) ? '' : group));
  // Remove a trailing version suffix after a dash, for example " - Remastered 2011".
  text = text.replace(/\s+[-–—]\s+[^-–—]*(remaster|live|acoustic|demo|remix|edit|version|mix)[^-–—]*$/i, '');
  return normalizeText(text);
}

export function areVersionTypesCompatible(a, b) {
  const av = String(a || 'unknown').toLowerCase();
  const bv = String(b || 'unknown').toLowerCase();
  if (av === 'unknown' || bv === 'unknown' || av === bv) return true;
  return false;
}

/** Cosine similarity of two equal-length number arrays. */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

export function compareFingerprints(a, b) {
  if (!a?.ok || !b?.ok) return { similarity: null, spectralSimilarity: null, envelopeSimilarity: null };
  const spectralSimilarity = Math.max(0, Math.min(1, cosine(a.spectral, b.spectral)));
  const envelopeSimilarity = Math.max(0, Math.min(1, cosine(a.envelope, b.envelope)));
  const similarity = Math.round((0.65 * spectralSimilarity + 0.35 * envelopeSimilarity) * 1000) / 1000;
  return {
    similarity,
    spectralSimilarity: Math.round(spectralSimilarity * 1000) / 1000,
    envelopeSimilarity: Math.round(envelopeSimilarity * 1000) / 1000,
  };
}

/** Decide the match outcome from duration, fingerprint similarity and metadata. Pure. */
export function evaluateMatch({ durationDeltaMs, toleranceMs, fingerprintSimilarity, targetTitle, sourceTitle, targetArtist, sourceArtist, targetAlbum, sourceAlbum, targetVersionType, sourceVersionType, chromaprintMatch = true }) {
  if (Number(durationDeltaMs) > Number(toleranceMs)) return { ok: false, reasonCode: 'duration_mismatch' };
  if (chromaprintMatch === false) return { ok: false, reasonCode: 'fingerprint_mismatch' };
  if (fingerprintSimilarity == null) return { ok: false, reasonCode: 'fingerprint_unavailable' };
  if (Number(fingerprintSimilarity) < FINGERPRINT_MIN_SIMILARITY) return { ok: false, reasonCode: 'fingerprint_mismatch' };
  const titleMatch = baseTitle(targetTitle) === baseTitle(sourceTitle);
  const artistMatch = normalizeText(targetArtist) === normalizeText(sourceArtist);
  if (!titleMatch || !artistMatch) return { ok: false, reasonCode: 'metadata_mismatch', titleMatch, artistMatch };
  const targetSignature = versionSignature(targetTitle, targetAlbum, targetVersionType);
  const sourceSignature = versionSignature(sourceTitle, sourceAlbum, sourceVersionType);
  const typesCompatible = areVersionTypesCompatible(targetVersionType, sourceVersionType);
  const versionMismatch = targetSignature.join('|') !== sourceSignature.join('|') || !typesCompatible;
  const isRemaster = [...targetSignature, ...sourceSignature].some((token) => token.startsWith('remaster'));
  if (versionMismatch) return { ok: false, reasonCode: 'version_or_remaster_mismatch', relation: isRemaster ? 'remaster_of' : 'version_of', targetSignature, sourceSignature };
  return { ok: true, reasonCode: 'matched', titleMatch, artistMatch, targetSignature, sourceSignature };
}
