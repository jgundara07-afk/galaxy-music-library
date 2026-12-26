const USER_AGENT = 'GalaxyMusicLibrary/0.1 ( private local desktop music library )';
const MB_ROOT = 'https://musicbrainz.org/ws/2';
const COVER_ROOT = 'https://coverartarchive.org';

let nextRequestAt = 0;

export function resetMusicBrainzThrottle() {
  nextRequestAt = 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeLucene(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[+\-!():^[\]{}~*?|&/]/g, (char) => `\\${char}`)
    .trim();
}

export function buildMetadataQuery({ title, artist, album }) {
  const parts = [];
  const t = escapeLucene(title);
  const a = escapeLucene(artist);
  const al = escapeLucene(album);
  if (t) parts.push(`recording:"${t}"`);
  if (a) parts.push(`artist:"${a}"`);
  if (al) parts.push(`release:"${al}"`);
  return parts.join(' AND ');
}

export function mapRecording(recording, score) {
  const credits = Array.isArray(recording['artist-credit']) ? recording['artist-credit'] : [];
  const artist =
    credits
      .map((credit) => `${credit.name || credit.artist?.name || ''}${credit.joinphrase || ''}`)
      .join('')
      .trim() ||
    credits[0]?.artist?.name ||
    'Unknown artist';
  const releases = Array.isArray(recording.releases) ? recording.releases : [];
  const release = releases.find((r) => r.title) || null;
  const date = release?.date || recording['first-release-date'] || '';
  const yearMatch = String(date).match(/(?:19|20)\d{2}/);
  return {
    recordingId: recording.id || null,
    title: recording.title || '',
    artist,
    album: release?.title || '',
    releaseId: release?.id || null,
    releaseStatus: release?.status || null,
    year: yearMatch ? Number(yearMatch[0]) : null,
    releaseGroupId: release?.['release-group']?.id || null,
    coverUrl: release?.['release-group']?.id ? `${COVER_ROOT}/release-group/${release['release-group'].id}/front-500` : null,
    score: Math.max(0, Math.min(100, Number(score ?? recording.score) || 0)),
    source: 'MusicBrainz',
    rights: recording.rights ?? release?.rights ?? recording.license ?? release?.license ?? null,
  };
}

/**
 * Searches MusicBrainz for recordings. Network failures return an empty list so
 * an import can still finish with the embedded tags.
 */
export async function searchRecordings(
  { title, artist = '', album = '' },
  { fetchImpl = fetch, timeoutMs = 4500, throttle = fetchImpl === fetch, limit = 5 } = {},
) {
  if (!title) return [];
  if (process.env.GALAXY_OFFLINE === '1' && fetchImpl === fetch) return [];
  const query = buildMetadataQuery({ title, artist, album });
  if (!query) return [];
  if (throttle) {
    const wait = nextRequestAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextRequestAt = Date.now() + 1100;
  }
  const url = `${MB_ROOT}/recording/?query=${encodeURIComponent(query)}&fmt=json&limit=${limit}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return [];
  }
  if (!response || !response.ok) return [];
  let payload;
  try {
    payload = await response.json();
  } catch {
    return [];
  }
  const recordings = Array.isArray(payload.recordings) ? payload.recordings : [];
  const results = recordings.map((recording) => mapRecording(recording, recording.score));
  if (artist) {
    // A result that names a different artist is rarely a good automatic match.
    results.sort((a, b) => {
      const matchA = a.artist.toLocaleLowerCase().includes(artist.toLocaleLowerCase()) ? 1 : 0;
      const matchB = b.artist.toLocaleLowerCase().includes(artist.toLocaleLowerCase()) ? 1 : 0;
      return matchB - matchA || b.score - a.score;
    });
  }
  return results.slice(0, limit);
}

/**
 * Fetches cover art bytes. Returns null for missing or non-image responses.
 */
export async function fetchCoverBytes(url, { fetchImpl = fetch, timeoutMs = 7000 } = {}) {
  if (!url) return null;
  if (process.env.GALAXY_OFFLINE === '1' && fetchImpl === fetch) return null;
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/png,image/webp,image/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response || !response.ok) return null;
    const type = (response.headers?.get?.('content-type') || 'image/jpeg').toLowerCase();
    if (!type.startsWith('image/')) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 256 || buffer.length > 12 * 1024 * 1024) return null;
    return { buffer, contentType: type };
  } catch {
    return null;
  }
}

export function coverExtensionFor(contentType) {
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  return 'jpg';
}
