const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function stripDiacritics(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function slugify(value, fallback = 'untitled', maxLength = 64) {
  const slug = stripDiacritics(value)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug || fallback;
}

export function safeSegment(value, fallback = 'untitled', maxLength = 64) {
  let clean = String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!clean) clean = fallback;
  if (WINDOWS_RESERVED.test(clean)) clean = `${clean} file`;
  clean = clean.slice(0, maxLength).trim().replace(/[. ]+$/g, '');
  return clean || fallback;
}

/**
 * Turns a file name into a readable title when embedded tags are missing.
 * "03 - low_gravity.mp3" -> "low gravity"
 */
export function titleFromFilename(fileName) {
  const base = String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[a-z0-9]{1,6}$/i, '');
  const cleaned = base
    .replace(/_/g, ' ')
    .replace(/^\s*\d{1,3}\s*(?:[-.)]|\s)\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'Untitled track';
}

export function parsePositiveInt(value) {
  if (value == null) return null;
  const match = String(value).match(/\d+/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export function parseYear(value) {
  if (value == null) return null;
  const match = String(value).match(/(?:19|20)\d{2}/);
  if (!match) return null;
  const year = Number(match[0]);
  return year >= 1900 && year <= 2100 ? year : null;
}

export function normalizeTagKey(key) {
  return String(key || '')
    .toLowerCase()
    .replace(/^tag:/, '')
    .trim();
}

export function normalizeForSearch(value) {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
