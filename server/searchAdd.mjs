import crypto from 'node:crypto';
import { searchRecordings } from './musicbrainz.mjs';
import { AppError } from './errors.mjs';

/**
 * Rights-safe search and wishlist add (Slice 6 item 1).
 *
 * Rules:
 * - Only explicit free/public-domain source metadata becomes "confirmed_free".
 * - An explicit restriction becomes "blocked" and can never be added.
 * - Everything else, including missing or unknown metadata, stays "unknown".
 * - Unknown is never shown as a green light.
 * - Add writes a wishlist entry with the source link and the rights state. It
 *   never downloads a file and never claims that a download happened.
 */

export const RIGHTS = {
  confirmed_free: {
    state: 'confirmed_free',
    label: 'Confirmed free / public domain',
    note: 'The source marks this as free or public domain. Check the source page before any download.',
  },
  unknown: {
    state: 'unknown',
    label: 'Unknown rights',
    note: 'Rights are not confirmed for this source. Check the source page before any download. This is not permission to download.',
  },
  blocked: {
    state: 'blocked',
    label: 'Blocked for commercial download',
    note: 'Blocked for commercial download. This result cannot be added.',
  },
};

const BLOCKED_VALUES = new Set([
  'blocked',
  'blocked_for_commercial_download',
  'commercial_download_blocked',
  'not_for_commercial_download',
  'all_rights_reserved',
  'copyright',
]);
const CONFIRMED_VALUES = new Set([
  'public_domain',
  'public-domain',
  'publicdomain',
  'public domain',
  'pd',
  'cc0',
  'cc0-1.0',
  'cc-by',
  'cc-by-4.0',
  'cc-by-sa',
  'confirmed_free',
  'free',
]);

export function normalizeKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function rightsToken(input) {
  if (!input) return '';
  if (typeof input === 'string') return input.trim().toLowerCase();
  const raw = input.rightsEvidence ?? input.rights ?? input.license ?? input.rightsState ?? input.rights_state ?? '';
  return String(raw || '').trim().toLowerCase();
}

/**
 * Conservative rights classifier. Only known allowlisted values confirm free
 * or public domain. Known restrictions block. All other values stay unknown.
 */
export function classifyRights(input) {
  const token = rightsToken(input);
  if (token && (BLOCKED_VALUES.has(token) || token.includes('blocked') || token.includes('not for commercial') || token.includes('all rights reserved'))) {
    return { ...RIGHTS.blocked, evidence: token };
  }
  if (token && (CONFIRMED_VALUES.has(token) || token.includes('public domain') || token.includes('publicdomain') || token.includes('cc0'))) {
    return { ...RIGHTS.confirmed_free, evidence: token };
  }
  return { ...RIGHTS.unknown, evidence: token || null };
}

function findDuplicate(tracks, title, artist) {
  const titleKey = normalizeKey(title);
  const artistKey = normalizeKey(artist);
  if (!titleKey) return null;
  return (
    tracks.find((track) => {
      const sameTitle = normalizeKey(track.title) === titleKey;
      if (!sameTitle) return false;
      if (!artistKey) return true;
      return normalizeKey(track.artist) === artistKey;
    }) || null
  );
}

function cacheKeyFor(title, artist) {
  return `search:add:mb:${normalizeKey(title)}|${normalizeKey(artist)}`;
}

function sourceUrlFor(result) {
  return result.recordingId ? `https://musicbrainz.org/recording/${result.recordingId}` : 'https://musicbrainz.org';
}

function toSafeResult(result, tracks, index) {
  const rights = classifyRights({ rightsEvidence: result.rights });
  const duplicate = findDuplicate(tracks, result.title, result.artist);
  const blocked = rights.state === 'blocked';
  return {
    key: String(result.recordingId || `${normalizeKey(result.title)}-${normalizeKey(result.artist)}-${index}`),
    recordingId: result.recordingId || null,
    title: result.title || '',
    artist: result.artist || 'Unknown artist',
    album: result.album || '',
    year: result.year ?? null,
    source: result.source || 'MusicBrainz',
    sourceUrl: sourceUrlFor(result),
    rightsState: rights.state,
    rightsLabel: rights.label,
    rightsNote: rights.note,
    rightsEvidence: rights.evidence,
    canAdd: !blocked && !duplicate,
    blockedForAdd: blocked,
    duplicate: Boolean(duplicate),
    duplicateTrackId: duplicate ? duplicate.id : null,
    duplicateLabel: duplicate ? `Already in your library as ${duplicate.title}` : null,
  };
}

/**
 * Search configured official sources (MusicBrainz) for a title + artist.
 * Uses the existing MusicBrainz search, cache table and request throttle.
 */
export async function searchRightsSafe(store, { title, artist = '' }, options = {}) {
  const cleanTitle = String(title || '').trim().slice(0, 160);
  const cleanArtist = String(artist || '').trim().slice(0, 160);
  if (!cleanTitle) {
    throw new AppError('search_query_missing', 'Enter a track title to search official sources.', {
      status: 400,
      recovery: 'Type a track title, and optionally an artist, then search again.',
    });
  }
  const offline = options.offline !== undefined ? Boolean(options.offline) : process.env.GALAXY_OFFLINE === '1';
  const cacheKey = cacheKeyFor(cleanTitle, cleanArtist);
  const tracks = store.listTracks();

  const cachedPayload = store.getLyricsCache(cacheKey);
  if (cachedPayload && Array.isArray(cachedPayload.results)) {
    const results = cachedPayload.results.map((result, index) => toSafeResult(result, tracks, index));
    return {
      query: { title: cleanTitle, artist: cleanArtist },
      source: cachedPayload.source || 'MusicBrainz',
      results,
      state: results.length > 0 ? 'ok' : 'empty',
      cached: true,
      network: false,
      offline,
      fixture: Boolean(cachedPayload.fixture),
      message: offline ? 'Offline. Showing cached search results.' : null,
    };
  }

  if (offline) {
    return {
      query: { title: cleanTitle, artist: cleanArtist },
      source: 'MusicBrainz',
      results: [],
      state: 'no_network',
      cached: false,
      network: false,
      offline: true,
      fixture: false,
      message: 'No network connection. Search official sources needs a connection. Nothing was added or changed.',
    };
  }

  let networkError = false;
  const baseFetch = options.fetchImpl || fetch;
  const trackedFetch = async (...args) => {
    try {
      const response = await baseFetch(...args);
      if (!response || !response.ok) networkError = true;
      return response;
    } catch (error) {
      networkError = true;
      throw error;
    }
  };

  let rawResults = [];
  try {
    rawResults = await searchRecordings(
      { title: cleanTitle, artist: cleanArtist },
      {
        fetchImpl: trackedFetch,
        timeoutMs: Number(options.networkTimeoutMs) || 4500,
        throttle: options.throttle !== undefined ? Boolean(options.throttle) : !options.fetchImpl,
      },
    );
  } catch {
    networkError = true;
  }

  if (networkError) {
    return {
      query: { title: cleanTitle, artist: cleanArtist },
      source: 'MusicBrainz',
      results: [],
      state: 'no_network',
      cached: false,
      network: false,
      offline: false,
      fixture: false,
      message: 'Official sources could not be reached. Check your connection. Nothing was added or changed.',
    };
  }

  const mapped = rawResults.map((result, index) => ({
    recordingId: result.recordingId,
    title: result.title,
    artist: result.artist,
    album: result.album,
    year: result.year,
    source: result.source,
    rights: result.rights ?? null,
  }));
  const fixture = Boolean(options.fixtureLabel);
  store.setLyricsCache(cacheKey, {
    source: 'MusicBrainz',
    results: mapped,
    fixture,
    fetchedAt: new Date().toISOString(),
  });
  const results = mapped.map((result, index) => toSafeResult(result, tracks, index));
  return {
    query: { title: cleanTitle, artist: cleanArtist },
    source: 'MusicBrainz',
    results,
    state: results.length > 0 ? 'ok' : 'empty',
    cached: false,
    network: true,
    offline: false,
    fixture,
    message: results.length === 0 ? 'No results from official sources for that title and artist.' : null,
  };
}

export function listSearchWishlist(store) {
  try {
    const parsed = JSON.parse(store.getSetting('searchWishlist', '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addSearchWishlist(store, input = {}) {
  const title = String(input.title || '').trim().slice(0, 200);
  const artist = String(input.artist || '').trim().slice(0, 200);
  const source = String(input.source || 'MusicBrainz').trim().slice(0, 80) || 'MusicBrainz';
  const sourceUrl = String(input.sourceUrl || '').trim();
  if (!title || !artist) {
    throw new AppError('wishlist_fields_missing', 'A wishlist entry needs a title and an artist.', {
      status: 400,
      recovery: 'Choose a search result that has a title and artist, then add it again.',
    });
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(sourceUrl);
  } catch {
    parsedUrl = null;
  }
  if (!parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new AppError('wishlist_source_link', 'A wishlist entry needs a source link.', {
      status: 400,
      recovery: 'Search official sources again and add the result from there.',
    });
  }

  // Only explicit source evidence can confirm rights. A client-sent label alone
  // never upgrades an entry to confirmed_free.
  const rights = classifyRights({ rightsEvidence: input.rightsEvidence ?? input.rights });
  if (rights.state === 'blocked' || input.rightsState === 'blocked') {
    throw new AppError('rights_blocked', 'This result is blocked for commercial download and cannot be added.', {
      status: 400,
      recovery: 'Choose another result whose rights state is not blocked.',
    });
  }

  const existing = listSearchWishlist(store);
  const same = existing.find(
    (entry) => entry.sourceUrl === sourceUrl && normalizeKey(entry.title) === normalizeKey(title) && normalizeKey(entry.artist) === normalizeKey(artist),
  );
  if (same) return { entry: same, alreadyAdded: true, count: existing.length };

  const entry = {
    id: `wish-${crypto.randomBytes(6).toString('hex')}`,
    title,
    artist,
    album: String(input.album || '').trim().slice(0, 200) || null,
    year: Number.isInteger(Number(input.year)) ? Number(input.year) : null,
    source,
    sourceUrl,
    rightsState: rights.state,
    rightsLabel: rights.label,
    rightsNote: rights.note,
    rightsEvidence: rights.evidence,
    downloadClaim: false,
    wishlistOnly: true,
    addedAt: new Date().toISOString(),
  };
  const next = [...existing, entry];
  store.setSetting('searchWishlist', JSON.stringify(next));
  return { entry, alreadyAdded: false, count: next.length };
}
