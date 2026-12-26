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
  return cleanFilename(fileName).title || 'Untitled track';
}

// Phrases that are noise in downloaded or shared file names.
const JUNK_PHRASE = new RegExp(
  [
    'official\\s+music\\s+video',
    'official\\s+lyric\\s+video',
    'official\\s+video',
    'official\\s+audio',
    'lyric\\s+video',
    'lyrics?',
    'visuali[sz]er',
    'audio\\s+only',
    'full\\s+song',
    'with\\s+lyrics',
    'free\\s+download',
    'no\\s+copyright\\s+(music|audio)',
    'copyright\\s+free',
    'hq',
    'hd',
    '4k',
    '1080p',
    '720p',
    '320\\s?kbps',
    '128\\s?kbps',
    'reupload',
    'm/v',
    'mv',
  ].join('|'),
  'i',
);

const BRACKET_GROUP = /[([{]([^()[\]{}]*)[)\]}]/g;

function stripJunkGroups(text) {
  return text.replace(BRACKET_GROUP, (whole, inner) => {
    const value = String(inner).trim();
    if (!value) return ' ';
    // A bracketed year is kept for the year field and removed from the name.
    if (/^(19|20)\d{2}$/.test(value)) return ' ';
    if (JUNK_PHRASE.test(value)) return ' ';
    // Pure filler groups: download tags, channel names ending in "Topic", dates.
    if (/^(topic|official|audio|video|lyrics?|hd|hq|4k|mp3|download|free)$/i.test(value)) return ' ';
    if (/-\s*topic$/i.test(value)) return ' ';
    return ` ${value} `;
  });
}

/**
 * Cleans a messy file name into metadata candidates. It never touches the file.
 * Returns { title, artist, year, trackNumber, clean }.
 * Examples:
 *   "01 - Artist - Title (Official Video) [HD].mp3" -> artist "Artist", title "Title", trackNumber 1
 *   "Artist - Title | SomeChannel - Topic.mp3" -> artist "Artist", title "Title"
 */
export function cleanFilename(fileName) {
  const base = String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[a-z0-9]{1,6}$/i, '');

  let work = base.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

  // Leading track number: "01 - ", "1. ", "Track 05 - ", "07 ".
  let trackNumber = null;
  const numbered = /^(?:track\s*)?(\d{1,3})\s*(?:[-.)\]]\s*|\s+)/i.exec(work);
  if (numbered && Number(numbered[1]) > 0 && Number(numbered[1]) <= 999) {
    trackNumber = Number(numbered[1]);
    work = work.slice(numbered[0].length).trim();
  }

  // Channel suffixes after a pipe, or "- Topic", or "【...】".
  work = work.replace(/\s*[|｜]\s*[^|]*$/u, ' ').replace(/\s*【[^】]*】\s*/gu, ' ').replace(/\s*-\s*topic\s*$/i, ' ').trim();
  // Trailing download junk without brackets (repeat: "official lyric video hq").
  const trailingJunk = new RegExp(`(?:\\s+[-–]\\s+)?(?:${JUNK_PHRASE.source})\\s*$`, 'i');
  for (let pass = 0; pass < 4; pass += 1) {
    const next = work.replace(trailingJunk, ' ').trim();
    if (next === work) break;
    work = next;
  }
  // Bracket groups anywhere.
  work = stripJunkGroups(work).replace(/\s+/g, ' ').trim();

  // A title that is only junk loses everything; fall back to the base name.
  if (!work || JUNK_PHRASE.test(work) && work.length < 6) work = base.replace(/_/g, ' ').trim();

  // Year, e.g. "(2024)" or " 2024 " or "[2024]".
  let year = null;
  const yearMatch = /(?:^|[\s([{-])((?:19|20)\d{2})(?:$|[\s)\]}])/.exec(work);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    work = (work.slice(0, yearMatch.index) + ' ' + work.slice(yearMatch.index + yearMatch[0].length)).replace(/\s+/g, ' ').trim();
  }

  // "Artist - Title" (also en/em dash). The first separator splits artist and title.
  let artist = '';
  let title = work;
  const sep = /\s+[-–—]\s+/.exec(work);
  if (sep) {
    const left = work.slice(0, sep.index).trim();
    const right = work.slice(sep.index + sep[0].length).trim();
    if (left && right) {
      artist = left;
      title = right;
    }
  }

  // Drop dangling separators and duplicate spaces.
  const tidy = (value) =>
    String(value || '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-–—|]+|[\s\-–—|]+$/g, '')
      .trim();
  title = tidy(title);
  artist = tidy(artist);
  if (!title) title = tidy(work) || 'Untitled track';

  return { title, artist, year, trackNumber, clean: tidy(artist ? `${artist} - ${title}` : title) };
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
