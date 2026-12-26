import test from 'node:test';
import assert from 'node:assert/strict';
import { assertImportPermission, validateYouTubeLink } from '../server/links.mjs';

test('accepts single-video YouTube links and strips playlist parameters', () => {
  assert.deepEqual(validateYouTubeLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42s'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });
  assert.equal(validateYouTubeLink('https://youtu.be/dQw4w9WgXcQ?si=abc').videoId, 'dQw4w9WgXcQ');
  assert.equal(validateYouTubeLink('https://music.youtube.com/watch?v=dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
  assert.equal(validateYouTubeLink('https://m.youtube.com/shorts/dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
  assert.equal(validateYouTubeLink('https://www.youtube.com/live/dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ');
});

test('rejects other sites, playlists, channels, search pages, and malformed links', () => {
  const bad = [
    ['https://vimeo.com/123456', 'link_not_allowed'],
    ['https://soundcloud.com/artist/track', 'link_not_allowed'],
    ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'link_not_allowed'],
    ['https://www.youtube.com/playlist?list=PL123', 'link_not_video'],
    ['https://www.youtube.com/@somechannel', 'link_not_video'],
    ['https://www.youtube.com/results?search_query=music', 'link_not_video'],
    ['https://www.youtube.com/watch?v=too-short', 'link_not_video'],
    ['javascript:alert(1)', 'link_invalid'],
    ['not a url', 'link_invalid'],
    ['', 'link_missing'],
  ];
  for (const [url, code] of bad) {
    assert.throws(() => validateYouTubeLink(url), (error) => error.code === code, `expected ${code} for ${url}`);
  }
});

test('requires explicit permission before any download is allowed', () => {
  assert.doesNotThrow(() => assertImportPermission(true));
  assert.throws(() => assertImportPermission(false), (error) => error.code === 'permission_required');
  assert.throws(() => assertImportPermission(undefined), (error) => error.code === 'permission_required');
  assert.throws(() => assertImportPermission('yes'), (error) => error.code === 'permission_required');
});
