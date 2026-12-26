import { AppError } from './errors.mjs';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

/**
 * Accepts one YouTube video link. Playlist, channel, search, and Shorts-feed
 * links are rejected so an import is always one item the person confirmed.
 */
export function validateYouTubeLink(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) {
    throw new AppError('link_missing', 'Paste a YouTube video link first.', {
      recovery: 'Copy the link to one video and paste it here.',
    });
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('link_invalid', 'That does not look like a YouTube link.', {
      recovery: 'Use a link like https://www.youtube.com/watch?v=… or https://youtu.be/….',
    });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AppError('link_invalid', 'Only web links can be imported.', {
      recovery: 'Use a link like https://www.youtube.com/watch?v=… or https://youtu.be/….',
    });
  }
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    throw new AppError('link_not_allowed', 'Only YouTube video links can be imported.', {
      recovery: 'Paste a link from youtube.com or youtu.be. Other sites are not supported.',
    });
  }

  let videoId = null;
  const segments = url.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    if (segments.length === 1 && VIDEO_ID.test(segments[0])) videoId = segments[0];
  } else if (url.pathname === '/watch') {
    const v = url.searchParams.get('v');
    if (v && VIDEO_ID.test(v)) videoId = v;
  } else if (segments.length === 2 && segments[0] === 'shorts' && VIDEO_ID.test(segments[1])) {
    videoId = segments[1];
  } else if (segments.length === 2 && segments[0] === 'live' && VIDEO_ID.test(segments[1])) {
    videoId = segments[1];
  }

  if (!videoId) {
    throw new AppError('link_not_video', 'That link is not a single YouTube video.', {
      recovery: 'Open the video itself, copy its link, and paste that here. Playlists and channels are not imported.',
    });
  }
  return { videoId, canonicalUrl: `https://www.youtube.com/watch?v=${videoId}` };
}

export function assertImportPermission(confirmed) {
  if (confirmed !== true) {
    throw new AppError('permission_required', 'Confirm that you own this content or have permission to save it.', {
      recovery: 'Tick the permission box to continue. Galaxy Music Library does not import content you cannot legally save.',
    });
  }
}

const PLAYLIST_ID = /^[A-Za-z0-9_-]{6,80}$/;

/**
 * Accepts a YouTube playlist link (or a watch link with a list id). Used by the
 * playlist import preview. It never fetches anything by itself.
 */
export function validateYouTubePlaylistLink(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) {
    throw new AppError('link_missing', 'Paste a YouTube playlist link first.', {
      recovery: 'Copy a playlist link like https://www.youtube.com/playlist?list=… and paste it here.',
    });
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('link_invalid', 'That does not look like a YouTube link.', {
      recovery: 'Use a link like https://www.youtube.com/playlist?list=….',
    });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AppError('link_invalid', 'Only web links can be imported.', {
      recovery: 'Use a link like https://www.youtube.com/playlist?list=….',
    });
  }
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    throw new AppError('link_not_allowed', 'Only YouTube playlist links can be expanded.', {
      recovery: 'Paste a link from youtube.com or youtu.be. Other sites are not supported.',
    });
  }
  const list = (url.searchParams.get('list') || '').trim();
  const isPlaylistPath = url.pathname === '/playlist';
  const isWatchWithList = url.pathname === '/watch' && Boolean(list);
  if (!list || !PLAYLIST_ID.test(list) || (!isPlaylistPath && !isWatchWithList)) {
    throw new AppError('link_not_playlist', 'That link is not a YouTube playlist.', {
      recovery: 'Open the playlist page, copy the link with ?list=…, and paste it here. A single video has no playlist entries.',
    });
  }
  return { playlistId: list, canonicalUrl: `https://www.youtube.com/playlist?list=${list}` };
}
