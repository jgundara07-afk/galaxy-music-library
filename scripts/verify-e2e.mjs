/**
 * End-to-end verification for Galaxy Music Library.
 *
 * Boots the real local server (built frontend in dist/, real SQLite store, real
 * ffmpeg/ffprobe) and drives the UI in headless Chrome through the acceptance
 * journey:
 *   1. empty states and navigation
 *   2. import the 10 generated fixture MP3s via the Add Music screen
 *   3. import one allowed YouTube link (yt-dlp transport stubbed for determinism)
 *   4. dedupe on re-import, library search / filter / sort
 *   5. real audio playback, keyboard shortcuts, queue, listening stats
 *   6. playlist CRUD, reorder, search, metadata fixes
 *   7. stats content, settings (format toggle, backup export, folder move)
 *   8. restart persistence and history clearing
 *   9. 375px responsive checks
 *  10. 1000-track library in the UI (virtualized list, search / sort timing)
 *
 * A real yt-dlp network import is NOT part of this script because YouTube
 * availability changes over time; see docs/ACCEPTANCE.md for that result.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { GalaxyStore } from '../server/db.mjs';
import { applyFieldWithProvenance } from '../server/provenance.mjs';
import { analyzeTrackQuality } from '../server/quality.mjs';
import { resolveTool } from '../server/tools.mjs';
import { generateQualityFixtureSet } from './quality-fixtures.mjs';
import { FIXTURES, ROOT, createFakeYtDlp, fixturePath, tempDir } from '../tests/helpers.mjs';

process.env.GALAXY_OFFLINE = '1';

const results = [];
const scalePageErrors = [];
let browser;
let currentPage;

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Chrome or Edge executable found. Set CHROME_PATH to run the E2E checks.');
  return found;
}

async function step(name, fn) {
  const started = performance.now();
  try {
    await fn();
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: true, ms });
    console.log(`  PASS  ${name}  (${ms} ms)`);
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    results.push({ name, ok: false, ms, error });
    console.error(`  FAIL  ${name}  (${ms} ms)`);
    console.error(`        ${error.message.split('\n').join('\n        ')}`);
    if (currentPage && !currentPage.isClosed()) {
      const shot = path.join(process.env.TEMP || ROOT, `galaxy-e2e-failure-${results.length}.png`);
      await currentPage.screenshot({ path: shot, fullPage: false }).catch(() => {});
      console.error(`        screenshot: ${shot}`);
    }
    throw error;
  }
}

function attachErrorCollection(page, bucket) {
  page.on('pageerror', (error) => bucket.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const source = message.location()?.url;
      bucket.push(`console: ${message.text()}${source ? ` [${source}]` : ''}`);
    }
  });
  return page;
}

async function waitFor(check, label, timeout = 10000, interval = 100) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for: ${label}${lastError ? ` (${lastError.message})` : ''}`);
}

async function getJson(baseUrl, pathname) {
  const response = await fetch(`${baseUrl}${pathname}`);
  assert.equal(response.status, 200, `GET ${pathname} -> ${response.status}`);
  return response.json();
}

async function postJson(baseUrl, pathname, body, method = 'POST') {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  assert.ok(response.status === 200 || response.status === 201, `${method} ${pathname} -> ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

function parseClock(text) {
  const [minutes, seconds] = String(text).trim().split(':').map(Number);
  return (minutes || 0) * 60 + (seconds || 0);
}

async function rowTitles(page, selector = '[data-testid^="track-row-"]') {
  return page.locator(`${selector} .track-title-btn`).allInnerTexts();
}

function trackRow(page, title, root = '') {
  return page.locator(`${root} [data-testid^="track-row-"]`.trim()).filter({ hasText: title });
}

async function openRowMenu(page, title, root = '') {
  const row = trackRow(page, title, root).first();
  await row.waitFor({ state: 'visible' });
  const id = await row.getAttribute('data-track-id');
  await row.locator(`[data-testid="track-menu-${id}"]`).click();
  await page.getByRole('menu').waitFor({ state: 'visible' });
}

async function chooseMenuItem(page, name) {
  await page.getByRole('menuitem', { name }).click();
  await page.getByRole('menu').waitFor({ state: 'hidden' }).catch(() => {});
}

async function gotoPage(page, baseUrl, pathname, selector = '[data-testid="player-bar"]') {
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(selector, { timeout: 15000 });
}

async function openTrackEditor(page, baseUrl, title) {
  await gotoPage(page, baseUrl, '/');
  await page.waitForSelector('[data-testid="library-count"]');
  const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: title }).first();
  await row.scrollIntoViewIfNeeded();
  const idAttr = await row.getAttribute('data-track-id');
  await row.locator(`[data-testid="track-menu-${idAttr}"]`).click();
  await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]');
  await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('[data-testid="research-track-panel"]', { timeout: 15000 });
}

function mockHttpResponse(status, body, contentType = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

// Mock loopback model endpoint and mock source page for the E2E Research button.
// No live model and no live web request happen in this script.
const researchMock = { mode: 'model', delayMs: 0 };
async function researchMockFetch(url, init) {
  const target = String(url);
  if (target.endsWith('/api/tags')) return mockHttpResponse(200, { models: [{ name: 'qwen2.5:7b-instruct' }] });
  const mockFields = () =>
    researchMock.mode === 'empty'
      ? {}
      : {
          year: {
            value: 2022,
            citation: { url: 'https://en.wikipedia.org/wiki/Paper_Satellites', quote: 'Leaked on March 14, 2022.' },
            confidence: 60,
          },
        };
  if (target.endsWith('/api/chat')) {
    if (researchMock.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, researchMock.delayMs));
    return mockHttpResponse(200, { message: { content: JSON.stringify({ fields: mockFields() }) } });
  }
  if (target.includes('/v1/chat/completions')) {
    if (researchMock.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, researchMock.delayMs));
    return mockHttpResponse(200, {
      choices: [{ message: { content: JSON.stringify({ fields: mockFields() }) } }],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
    });
  }
  if (target.includes('en.wikipedia.org/wiki/Paper_Satellites')) {
    return mockHttpResponse(
      200,
      '<html><head><title>Paper Satellites - Wikipedia</title></head><body>Paper Satellites is an unreleased demo. Leaked on March 14, 2022.</body></html>',
      'text/html',
    );
  }
  if (target.includes('robots.txt')) return mockHttpResponse(404, '', 'text/plain');
  return mockHttpResponse(404, 'mock endpoint: not found', 'text/plain');
}

function generateLinkSource(dir) {
  const out = path.join(dir, 'permission-granted.mp3');
  const cover = path.join(ROOT, 'fixtures', 'music', 'covers', 'tidal-bloom.png');
  const result = spawnSync(
    'ffmpeg',
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=392:duration=13',
      '-i', cover,
      '-map', '0:a:0', '-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic',
      '-c:a', 'libmp3lame', '-q:a', '4', '-id3v2_version', '3',
      '-metadata', 'title=Permission Granted',
      '-metadata', 'artist=Link Import Demo',
      '-metadata', 'album=Allowed Links',
      '-metadata', 'date=2026',
      '-metadata', 'track=1',
      '-metadata', 'genre=Ambient',
      '-metadata:s:v', 'title=Album cover',
      '-metadata:s:v', 'comment=Cover (front)',
      out,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0 || !fs.existsSync(out)) {
    throw new Error(`Could not generate the link-import source audio with ffmpeg: ${result.stderr || result.error}`);
  }
  return out;
}

function seedThousandTracks(dataDir) {
  const store = new GalaxyStore(dataDir);
  const now = new Date().toISOString();
  store.transaction(() => {
    for (let i = 0; i < 1000; i += 1) {
      const albumNumber = Math.floor(i / 10);
      const artist = `Artist ${String(Math.floor(albumNumber / 3)).padStart(2, '0')}`;
      const album = `Record ${String(albumNumber).padStart(3, '0')}`;
      const artistId = store.getOrCreateArtist(artist);
      const albumId = store.getOrCreateAlbum(album, artistId, 2000 + (i % 25));
      store.insertTrack({
        title: `Track ${String(i + 1).padStart(4, '0')} ${i % 7 === 0 ? 'Aurora' : 'Drift'}`,
        artistId,
        albumId,
        trackNumber: (i % 10) + 1,
        year: 2000 + (i % 25),
        genre: i % 2 ? 'Ambient' : 'Electronic',
        durationMs: 150000 + (i % 90) * 1000,
        filePath: path.join(dataDir, 'Library', `${i}.mp3`),
        fileHash: `file-hash-${i}`,
        sourceHash: `source-hash-${i}`,
        format: 'mp3',
        sizeBytes: 1000,
        metadataConfidence: 100,
        needsReview: false,
        sourceType: 'local',
        addedAt: now,
        updatedAt: now,
      });
    }
  });
  store.close();
}

async function main() {
  const startedAt = Date.now();
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" before the E2E checks.');
  }

  const root = tempDir('galaxy-e2e-');
  const dataDir = path.join(root, 'data');
  const stubsDir = fs.mkdtempSync(path.join(process.env.TEMP || root, 'galaxy-e2e-stubs-'));
  const linkSource = generateLinkSource(stubsDir);
  const fakeYtdlp = createFakeYtDlp(stubsDir);
  const recordFile = path.join(stubsDir, 'ytdlp-args.json');
  process.env.GALAXY_YTDLP = fakeYtdlp;
  process.env.FAKE_YTDLP_SOURCE = linkSource;
  process.env.FAKE_YTDLP_RECORD = recordFile;

  let app = createGalaxyServer({ dataDir, port: 0, offline: true, researchOptions: { fetchImpl: researchMockFetch } });
  await app.start(0);
  let baseUrl = app.url;

  browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    // --disable-audio-output keeps media playback on a deterministic fake clock in
    // headless Chrome (a real output device adds ~2 s of startup latency on some machines).
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  currentPage = page;
  const phaseOneErrors = [];
  attachErrorCollection(page, phaseOneErrors);

  const fixtureFiles = FIXTURES.map((_, index) => fixturePath(index));

  console.log('\nPhase 1 — core acceptance journey (real server, built UI, headless Chrome)');

  await step('empty states and navigation across every screen', async () => {
    await gotoPage(page, baseUrl, '/');
    assert.equal(await page.locator('[data-testid="library-empty-state"]').isVisible(), true);
    await gotoPage(page, baseUrl, '/albums');
    await page.waitForSelector('[data-testid="albums-empty-state"]');
    await gotoPage(page, baseUrl, '/playlists');
    await page.waitForSelector('[data-testid="playlists-empty-state"]');
    await gotoPage(page, baseUrl, '/search');
    await page.waitForSelector('[data-testid="search-empty-state"]');
    await gotoPage(page, baseUrl, '/now-playing');
    await page.waitForSelector('[data-testid="now-playing-empty-state"]');
    await gotoPage(page, baseUrl, '/stats');
    await page.waitForSelector('[data-testid="stats-empty-state"]');
    await gotoPage(page, baseUrl, '/add');
    assert.equal((await page.locator('[data-testid="page-title"]').innerText()).trim(), 'Add music');
    await gotoPage(page, baseUrl, '/settings', '[data-testid="library-dir"]');
    assert.match(await page.locator('[data-testid="library-dir"]').innerText(), /Library/);
    await gotoPage(page, baseUrl, '/does-not-exist');
    await page.waitForSelector('[data-testid="not-found-state"]');
    // "/" jumps to Search and focuses the input.
    await gotoPage(page, baseUrl, '/');
    await page.locator('[data-testid="page-title"]').click();
    await page.keyboard.press('/');
    await page.waitForURL('**/search');
    await page.waitForSelector('[data-testid="search-input"]');
    // Focus is set in a passive effect after the route commits, so poll briefly.
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'search-input', 'slash shortcut focuses search input');
  });

  await step('import 10 fixture MP3s through the Add Music screen', async () => {
    await gotoPage(page, baseUrl, '/add');
    await page.locator('[data-testid="file-input"]').setInputFiles(fixtureFiles);
    await page.waitForSelector('[data-testid="import-summary"]', { timeout: 120000 });
    const summary = page.locator('[data-testid="import-summary"]');
    assert.equal(await summary.getAttribute('data-status'), 'completed');
    const items = page.locator('[data-testid="import-item"]');
    assert.equal(await items.count(), 10);
    assert.equal(await page.locator('[data-testid="import-item"][data-status="imported"]').count(), 10);
    const text = await summary.innerText();
    assert.match(text, /10 imported, 0 already in your library, 0 not imported/);
    // The imported rows are isProcessed server-side exactly once and persisted (not a client-only illusion).
    const imported = await getJson(baseUrl, '/api/library');
    assert.equal(imported.tracks.length, 10);
    assert.equal(imported.albums.length, 3);
    assert.equal(imported.tracks.filter((track) => track.needsReview).length, 2);
    for (const track of imported.tracks) {
      const head = await fetch(`${baseUrl}/api/tracks/${track.id}/audio`, { headers: { Range: 'bytes=0-63' } });
      assert.equal(head.status, 206, `streamable audio for ${track.title}`);
      assert.equal(head.headers.get('content-type'), 'audio/mpeg');
      await head.arrayBuffer();
    }

    await page.getByRole('link', { name: /Review flagged tracks/i }).click();
    await page.waitForURL('**/?filter=review');
    await page.waitForSelector('[data-testid="library-count"]');
    assert.match(await page.locator('[data-testid="library-count"]').innerText(), /Showing 2 of 10 tracks/);
    assert.deepEqual((await rowTitles(page)).sort(), ['Silver Thread', 'Track 09']);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '10 tracks', 'library count 10');
    assert.equal(await page.locator('[data-testid^="track-row-"]').count(), 10);
  });

  await step('import one allowed YouTube link (single video, consent required, stub transport)', async () => {
    await gotoPage(page, baseUrl, '/add');
    const urlInput = page.locator('[data-testid="youtube-url"]');
    const confirm = page.locator('[data-testid="link-confirm"]');
    const submit = page.locator('[data-testid="import-link"]');
    assert.equal(await submit.isDisabled(), true, 'import button starts disabled');
    const linkUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&index=3';
    await urlInput.fill(linkUrl);
    assert.equal(await submit.isDisabled(), true, 'consent is required before importing a link');
    await confirm.click();
    assert.equal(await confirm.getAttribute('data-state'), 'checked');
    assert.equal(await submit.isEnabled(), true);
    await submit.click();
    await page.waitForSelector('[data-testid="link-result"]', { timeout: 60000 });
    assert.equal(await page.locator('[data-testid="link-result"]').getAttribute('data-status'), 'imported');
    const resultText = await page.locator('[data-testid="link-result"]').innerText();
    assert.match(resultText, /Imported “Permission Granted”/);
    assert.match(resultText, /Link Import Demo/);
    // Permission resets and the URL clears after a successful import.
    await waitFor(async () => (await urlInput.inputValue()) === '', 'URL cleared after import');
    assert.equal(await confirm.getAttribute('data-state'), 'unchecked');
    // yt-dlp was asked for the canonical single-video URL only.
    const args = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    assert.ok(args.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'canonical single-video URL passed to yt-dlp');
    assert.ok(!args.some((argument) => argument.includes('list=')), 'playlist parameters are stripped');
    assert.ok(args.includes('--no-playlist'));

    // Re-importing the same link is caught as a duplicate.
    await urlInput.fill('https://youtu.be/dQw4w9WgXcQ');
    await confirm.click();
    await submit.click();
    await waitFor(async () => (await page.locator('[data-testid="link-result"]').getAttribute('data-status')) === 'duplicate', 'duplicate link result');
    assert.match(await page.locator('[data-testid="link-result"]').innerText(), /Already in your library/);

    // Playlist URLs are rejected with a specific message and leave the form usable.
    await urlInput.fill('https://www.youtube.com/playlist?list=PL1234567890');
    if ((await confirm.getAttribute('data-state')) !== 'checked') await confirm.click();
    await submit.click();
    await page.waitForSelector('[data-testid="link-error"]');
    assert.match(await page.locator('[data-testid="link-error"]').innerText(), /single YouTube video|playlist/i);

    await gotoPage(page, baseUrl, '/');
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', '11 tracks after link import');
    assert.equal(await trackRow(page, 'Permission Granted').count(), 1);
    assert.match(await trackRow(page, 'Permission Granted').innerText(), /Link/);
    assert.equal(await page.locator('[data-testid="filter-links"] .chip-count').innerText(), '1');
  });

  await step('duplicate local file is skipped without adding a second copy', async () => {
    await gotoPage(page, baseUrl, '/add');
    await page.locator('[data-testid="file-input"]').setInputFiles([fixtureFiles[0]]);
    await page.waitForSelector('[data-testid="import-summary"]', { timeout: 60000 });
    const summary = page.locator('[data-testid="import-summary"]');
    assert.equal(await summary.getAttribute('data-status'), 'completed');
    assert.match(await summary.innerText(), /0 imported, 1 already in your library, 0 not imported/);
    assert.equal(await page.locator('[data-testid="import-item"][data-status="duplicate"]').count(), 1);
    const library = await getJson(baseUrl, '/api/library');
    assert.equal(library.tracks.length, 11);
  });

  await step('library filter, sort, and search work against the real catalog', async () => {
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    assert.equal(await page.locator('[data-testid="library-count"]').innerText(), '11 tracks');

    const filterInput = page.locator('[data-testid="library-filter-input"]');
    await filterInput.fill('silver');
    await waitFor(async () => /Showing 1 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'filtered to Silver Thread');
    assert.deepEqual(await rowTitles(page), ['Silver Thread']);
    await page.getByRole('button', { name: 'Clear track filter' }).click();
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'filter cleared');

    await page.locator('[data-testid="filter-review"]').click();
    await waitFor(async () => /Showing 2 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'review filter');
    await page.locator('[data-testid="filter-links"]').click();
    await waitFor(async () => /Showing 1 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'links filter');
    assert.deepEqual(await rowTitles(page), ['Permission Granted']);
    await page.locator('[data-testid="filter-all"]').click();
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'all filter');
    await page.waitForURL((url) => !url.searchParams.has('filter'));

    const sort = page.locator('[data-testid="library-sort"]');
    await sort.selectOption('title');
    await page.waitForURL('**/?sort=title');
    await waitFor(async () => {
      const titles = await rowTitles(page);
      const sorted = [...titles].sort((a, b) => a.localeCompare(b));
      return titles.length === 11 && JSON.stringify(titles) === JSON.stringify(sorted);
    }, 'title sort ascending');
    const titleSorted = await rowTitles(page);
    assert.equal(titleSorted[0], 'Afterglow');

    await sort.selectOption('artist');
    await page.waitForURL('**/?sort=artist');
    await waitFor(async () => {
      const artists = await page.locator('[data-testid^="track-row-"] [role="cell"] span.truncate.text-\\[12px\\]').allInnerTexts();
      const sorted = [...artists].sort((a, b) => a.localeCompare(b));
      return artists.length === 11 && JSON.stringify(artists) === JSON.stringify(sorted);
    }, 'artist sort ascending');

    await sort.selectOption('duration');
    await page.waitForURL('**/?sort=duration');
    await waitFor(async () => {
      const clocks = await page.locator('[data-testid^="track-row-"] .track-duration').allInnerTexts();
      const seconds = clocks.map(parseClock);
      return seconds.length === 11 && seconds.every((value, index) => index === 0 || seconds[index - 1] >= value);
    }, 'duration sort longest first');

    await sort.selectOption('recent');
    await page.waitForURL((url) => !url.searchParams.has('sort'));
    // Typing in the library filter narrows the list and reads a real result count.
    await filterInput.fill('mira sol');
    await waitFor(async () => /Showing 3 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'artist text filter');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'filters cleared again');
  });

  await step('playback, keyboard shortcuts, queue, and counted listening stats', async () => {
    await page.locator('[data-testid="page-title"]').click();
    const firstLight = trackRow(page, 'First Light');
    await firstLight.locator('[data-testid^="track-play-"]').click();
    const toggle = page.locator('[data-testid="player-toggle"]');
    await waitFor(async () => (await toggle.getAttribute('aria-label')) === 'Pause', 'audio playing', 8000);
    assert.match(await firstLight.getAttribute('class'), /is-current/);
    assert.equal(parseClock(await page.locator('[data-testid="player-duration"]').innerText()), 14);
    await waitFor(async () => parseClock(await page.locator('[data-testid="player-current-time"]').innerText()) >= 2, 'playhead advances', 12000);
    assert.match(await page.locator('[data-testid="player-bar"]').innerText(), /First Light/);

    // Space pauses and resumes when focus is not in a field or button.
    await page.locator('[data-testid="page-title"]').click();
    await page.keyboard.press('Space');
    await waitFor(async () => (await toggle.getAttribute('aria-label')) === 'Play', 'Space pauses');
    const pausedAt = await page.locator('[data-testid="player-current-time"]').innerText();
    await page.waitForTimeout(700);
    assert.equal(await page.locator('[data-testid="player-current-time"]').innerText(), pausedAt, 'playhead holds while paused');
    await page.keyboard.press('Space');
    await waitFor(async () => (await toggle.getAttribute('aria-label')) === 'Pause', 'Space resumes');

    // M mutes and unmutes.
    await page.keyboard.press('m');
    await waitFor(async () => (await page.getByRole('button', { name: 'Unmute' }).count()) > 0, 'M mutes');
    await page.keyboard.press('m');
    await waitFor(async () => (await page.getByRole('button', { name: 'Mute' }).count()) > 0, 'M unmutes');

    // Arrow keys seek ±5 s (clamped at the start).
    await page.keyboard.press('ArrowLeft');
    await waitFor(async () => parseClock(await page.locator('[data-testid="player-current-time"]').innerText()) === 0, 'ArrowLeft seeks back');
    await page.keyboard.press('ArrowRight');
    await waitFor(async () => parseClock(await page.locator('[data-testid="player-current-time"]').innerText()) >= 4, 'ArrowRight seeks forward');

    // Listen past the counting threshold (min(30 s, half of 14 s) = 7 s of real playback
    // time, accumulated across the pause/resume above), then pause.
    await waitFor(async () => parseClock(await page.locator('[data-testid="player-current-time"]').innerText()) >= 11, 'listened past the counting threshold', 30000);
    await page.locator('[data-testid="page-title"]').click();
    await page.keyboard.press('Space');
    await waitFor(async () => (await toggle.getAttribute('aria-label')) === 'Play', 'paused after listening');
    const stats = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/stats');
      return payload.summary.totalPlays === 1 ? payload : null;
    }, 'stats counted the play after pause', 8000);
    assert.equal(stats.topTracks[0].title, 'First Light');
    assert.ok(stats.summary.listeningMs >= 7000, `listening time ${stats.summary.listeningMs} ms`);

    // Queue: add one track to the end, queue another to play next.
    await openRowMenu(page, 'Afterglow');
    await chooseMenuItem(page, 'Add to queue');
    await openRowMenu(page, 'Salt Air');
    await chooseMenuItem(page, 'Play next');
    await page.locator('[data-testid="open-queue"]').click();
    await page.waitForURL('**/now-playing');
    assert.equal(await page.locator('[data-testid="now-playing-title"]').innerText(), 'First Light');
    assert.equal(await page.locator('[data-testid="queue-list"] [data-testid^="queue-item-"]').count(), 13);

    // Next plays the "Play next" track.
    await page.getByRole('button', { name: 'Next track' }).first().click();
    await waitFor(async () => (await page.locator('[data-testid="now-playing-title"]').innerText()) === 'Salt Air', 'Next plays queued track', 8000);
    await waitFor(async () => (await page.locator('[data-testid="now-playing-toggle"]').getAttribute('aria-label')) === 'Pause', 'queued track is playing', 8000);
    await page.waitForTimeout(500);
    await page.locator('[data-testid="now-playing-toggle"]').click();
    await waitFor(async () => (await page.locator('[data-testid="now-playing-toggle"]').getAttribute('aria-label')) === 'Play', 'paused on Now Playing');
    // "Play next" inserted a Salt Air entry immediately after First Light (queue index 11),
    // ahead of the copy that was already in the library queue.
    const currentQueueItem = page.locator('[data-testid="queue-item-11"]');
    assert.equal(await currentQueueItem.getAttribute('aria-current'), 'true');
    assert.match(await currentQueueItem.innerText(), /Salt Air[\s\S]*Now playing/);

    // Remove one queue entry, then clear the rest.
    await page.getByRole('button', { name: /^Remove .* from queue$/ }).first().click();
    await waitFor(async () => (await page.locator('[data-testid="queue-list"] [data-testid^="queue-item-"]').count()) === 12, 'queue item removed');
    await page.locator('[data-testid="clear-queue"]').click();
    await page.waitForSelector('[data-testid="now-playing-empty-state"]');
    assert.equal(await page.locator('[data-testid="queue-list"]').count(), 0);
  });

  await step('playlist create, add, reorder, remove, edit, play, and delete', async () => {
    await gotoPage(page, baseUrl, '/playlists');
    await page.waitForSelector('[data-testid="playlists-empty-state"]');
    await page.locator('[data-testid="new-playlist"]').click();
    await page.waitForSelector('[data-testid="playlist-dialog"]');
    await page.locator('#playlist-name').fill('Late night orbit');
    await page.locator('#playlist-description').fill('Quiet listening after hours');
    await page.locator('[data-testid="save-playlist"]').click();
    await page.waitForURL(/\/playlists\/\d+$/);
    // A new playlist is empty, so the track table is replaced by the add-tracks panel.
    await page.waitForSelector('[data-testid="add-track-search"]');
    assert.equal(await page.locator('[data-testid="page-title"]').innerText(), 'Late night orbit');
    assert.equal(await page.locator('[data-testid="playlist-tracklist"]').count(), 0);

    const addSearch = page.locator('[data-testid="add-track-search"]');
    await addSearch.fill('afterglow');
    await page.locator('[data-testid="add-track-results"] button').first().click();
    await waitFor(async () => (await rowTitles(page, '[data-testid="playlist-tracklist"]')).includes('Afterglow'), 'Afterglow added');
    await addSearch.fill('first light');
    await page.locator('[data-testid="add-track-results"] button').first().click();
    await waitFor(async () => (await rowTitles(page, '[data-testid="playlist-tracklist"]')).length === 2, 'First Light added');
    assert.deepEqual(await rowTitles(page, '[data-testid="playlist-tracklist"]'), ['Afterglow', 'First Light']);

    // Reorder: move First Light up.
    await openRowMenu(page, 'First Light', '[data-testid="playlist-tracklist"]');
    await chooseMenuItem(page, 'Move up');
    await waitFor(async () => {
      const titles = await rowTitles(page, '[data-testid="playlist-tracklist"]');
      return JSON.stringify(titles) === JSON.stringify(['First Light', 'Afterglow']);
    }, 'playlist reordered');

    // Remove Afterglow from the playlist (track stays in the library).
    await openRowMenu(page, 'Afterglow', '[data-testid="playlist-tracklist"]');
    await chooseMenuItem(page, 'Remove from playlist');
    await waitFor(async () => {
      const titles = await rowTitles(page, '[data-testid="playlist-tracklist"]');
      return JSON.stringify(titles) === JSON.stringify(['First Light']);
    }, 'Afterglow removed from playlist');

    // Edit name and description.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.waitForSelector('[data-testid="playlist-dialog"]');
    await page.locator('#playlist-name').fill('Night orbit');
    await page.locator('#playlist-description').fill('Slower songs for late hours');
    await page.locator('[data-testid="save-playlist"]').click();
    await waitFor(async () => (await page.locator('[data-testid="page-title"]').innerText()) === 'Night orbit', 'playlist renamed');

    // Play the playlist and pause.
    await page.locator('[data-testid="play-playlist"]').click();
    await waitFor(async () => (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause', 'playlist playing', 8000);
    assert.match(await page.locator('[data-testid="player-bar"]').innerText(), /First Light/);
    await page.locator('[data-testid="player-toggle"]').click();

    // Delete with confirmation.
    await page.locator('[data-testid="delete-playlist"]').click();
    await page.waitForSelector('[data-testid="delete-playlist-dialog"]');
    await page.locator('[data-testid="confirm-delete-playlist"]').click();
    await page.waitForURL('**/playlists');
    await page.waitForSelector('[data-testid="playlists-empty-state"]');
    const library = await getJson(baseUrl, '/api/library');
    assert.equal(library.tracks.length, 11);
    assert.equal(library.playlists.length, 0);
  });

  await step('create a playlist from a track row menu and find it with search', async () => {
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    await openRowMenu(page, 'Night Ferry');
    await chooseMenuItem(page, 'New playlist…');
    await page.waitForSelector('[data-testid="playlist-dialog"]');
    await page.locator('#playlist-name').fill('Ferry finds');
    await page.locator('[data-testid="save-playlist"]').click();
    await page.waitForSelector('[data-testid="playlist-dialog"]', { state: 'hidden' });
    await gotoPage(page, baseUrl, '/playlists');
    await page.waitForSelector('[data-testid="playlist-grid"]');
    const card = page.locator('[data-testid^="playlist-card-"]').filter({ hasText: 'Ferry finds' });
    await card.waitFor();
    assert.match(await card.innerText(), /1 track/);
  });

  await step('global search: Ctrl+K, grouped results, playlists, empty results, Escape', async () => {
    await gotoPage(page, baseUrl, '/stats');
    await page.waitForSelector('[data-testid="stats-content"]');
    await page.keyboard.press('Control+k');
    await page.waitForURL('**/search');
    const input = page.locator('[data-testid="search-input"]');
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'search-input', 'Ctrl+K focuses search');

    await input.fill('tidal');
    await page.waitForSelector('[data-testid="search-results"]');
    await waitFor(async () => /for “tidal”/.test(await page.locator('[data-testid="search-count"]').innerText()), 'search results counted');
    const resultsText = await page.locator('[data-testid="search-results"]').innerText();
    assert.match(resultsText, /Tracks/);
    assert.match(resultsText, /Albums/);
    assert.match(resultsText, /Afterglow/);
    assert.match(resultsText, /Salt Air/);
    const searchTrackTitles = await rowTitles(page, '[data-testid="search-tracklist"]');
    assert.deepEqual(searchTrackTitles, ['Afterglow', 'Night Ferry', 'Salt Air']);
    assert.equal(await page.locator('[data-testid="search-results"] [data-testid^="album-card-"]').count(), 1);

    // Escape clears the query and returns to the start panel.
    await input.press('Escape');
    await waitFor(async () => (await input.inputValue()) === '', 'Escape clears search');

    await input.fill('ferry finds');
    await page.waitForSelector('[data-testid="search-results"]');
    await waitFor(async () => /Ferry finds/.test(await page.locator('[data-testid="search-results"]').innerText()), 'playlist found in search');

    await input.fill('soft signals');
    await waitFor(async () => (await page.locator('[data-testid="search-results"] [data-testid^="album-card-"]').count()) === 1, 'album result for soft signals');
    assert.match(await page.locator('[data-testid="search-results"]').innerText(), /Soft Signals/);

    await input.fill('zzzzqqq');
    await page.waitForSelector('[data-testid="search-no-results"]');
    assert.match(await page.locator('[data-testid="search-no-results"]').innerText(), /Nothing matched/);
    await page.locator('[data-testid="search-clear"]').click();
    await waitFor(async () => (await input.inputValue()) === '', 'clear button empties search');
  });

  await step('metadata editor fixes flagged tracks, validates input, and updates albums', async () => {
    // Inline validation on the full library: a title is required.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'full library before validation');
    // Schema v6 foundation: the doctor reports optional tools and schema version; track details show empty states.
    const doctor = await getJson(baseUrl, '/api/doctor');
    assert.equal(doctor.schemaVersion, 9, 'doctor reports schema v9');
    assert.ok(doctor.fpcalc && typeof doctor.fpcalc.found === 'boolean', 'doctor reports fpcalc found or missing with a hint');
    assert.ok(doctor.research && typeof doctor.research.found === 'boolean' && typeof doctor.research.degraded === 'boolean', 'doctor reports the model lane');
    assert.equal(typeof doctor.acoustid.configured, 'boolean', 'doctor reports AcoustID readiness');
    assert.equal(doctor.modes.length, 3, 'doctor reports degraded mode labels');
    const firstLightForExtra = (await getJson(baseUrl, '/api/library')).tracks.find((track) => track.title === 'First Light');
    const extra = await getJson(baseUrl, `/api/tracks/${firstLightForExtra.id}/metadata-extra`);
    assert.equal(extra.identity.versionType, 'unknown');
    assert.equal(extra.enrichment.status, 'pending');
    assert.deepEqual(extra.dates, { recorded: null, leaked: null, released: null, uploaded: null });
    assert.equal(extra.quality, null);
    assert.deepEqual(extra.credits, []);
    assert.deepEqual(extra.provenance, []);

    await openRowMenu(page, 'First Light');
    await chooseMenuItem(page, 'Edit metadata');
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="metadata-extra"]', { timeout: 10000 });
    const extraText = await page.locator('[data-testid="metadata-extra"]').innerText();
    assert.match(extraText, /No recorded, leaked, released or uploaded dates yet/, 'empty dates state shown');
    assert.match(extraText, /No credits recorded yet\. Unknown credits stay unknown\./, 'empty credits state shown');
    assert.match(extraText, /No samples recorded yet\. Unknown samples stay unknown\./, 'empty samples state shown');
    assert.match(extraText, /Unknown\. Quality analysis has not run/, 'empty quality state shown');
    assert.match(extraText, /No provenance records yet/, 'empty provenance state shown');
    await page.locator('[data-testid="meta-title"]').fill('');
    await page.locator('[data-testid="save-metadata"]').click();
    await page.waitForSelector('[data-testid="metadata-error"]');
    assert.match(await page.locator('[data-testid="metadata-error"]').innerText(), /Add a title before saving/);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });

    // Fix Silver Thread: add album, track number, year, genre, and cover art.
    await gotoPage(page, baseUrl, '/?filter=review');
    await page.waitForSelector('[data-testid="library-count"]');
    await waitFor(async () => /Showing 2 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'review list shows two tracks');
    await openRowMenu(page, 'Silver Thread');
    await chooseMenuItem(page, 'Edit metadata');
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    assert.match(await page.locator('[data-testid="metadata-dialog"]').innerText(), /Needs review/);
    assert.equal(await page.locator('[data-testid="meta-title"]').inputValue(), 'Silver Thread');
    assert.equal(await page.locator('[data-testid="meta-artist"]').inputValue(), 'The Lantern Set');
    await page.locator('[data-testid="meta-album"]').fill('Night Atlas');
    await page.locator('[data-testid="meta-track"]').fill('10');
    await page.locator('[data-testid="meta-year"]').fill('2023');
    await page.locator('[data-testid="meta-genre"]').fill('Ambient');
    await page.locator('[data-testid="cover-file-input"]').setInputFiles(path.join(ROOT, 'fixtures', 'music', 'covers', 'tidal-bloom.png'));
    await waitFor(async () => (await page.locator('[data-testid="metadata-dialog"] img').first().getAttribute('src') || '').startsWith('data:image'), 'cover preview shown');
    await page.locator('[data-testid="save-metadata"]').click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 20000 });
    await waitFor(async () => /Showing 1 of 11 tracks/.test(await page.locator('[data-testid="library-count"]').innerText()), 'Silvers Thread left the review queue');

    // Fix Track 09: title, artist, album, track, year, genre.
    await openRowMenu(page, 'Track 09');
    await chooseMenuItem(page, 'Edit metadata');
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.locator('[data-testid="meta-title"]').fill('Drift Signal');
    await page.locator('[data-testid="meta-artist"]').fill('Nova Vale');
    await page.locator('[data-testid="meta-album"]').fill('Orbit Sketches');
    await page.locator('[data-testid="meta-track"]').fill('9');
    await page.locator('[data-testid="meta-year"]').fill('2024');
    await page.locator('[data-testid="meta-genre"]').fill('Ambient');
    await page.locator('[data-testid="save-metadata"]').click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 20000 });

    // No review flags remain.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'library shows 11 tracks after metadata fixes');
    await trackRow(page, 'Drift Signal').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="filter-review"] .chip-count').innerText(), '0');
    assert.equal(await page.locator('.review-callout').count(), 0);
    assert.equal(await page.locator('[data-testid^="track-row-"] .badge').filter({ hasText: 'Review' }).count(), 0);
    assert.equal(await trackRow(page, 'Drift Signal').count(), 1);
    assert.equal(await trackRow(page, 'Silver Thread').count(), 1);

    const library = await getJson(baseUrl, '/api/library');
    const silver = library.tracks.find((track) => track.title === 'Silver Thread');
    assert.equal(silver.album, 'Night Atlas');
    assert.equal(silver.trackNumber, 10);
    assert.equal(silver.year, 2023);
    assert.equal(silver.genre, 'Ambient');
    assert.equal(silver.coverUrl !== null, true);
    assert.equal(silver.needsReview, false);
    assert.equal(silver.metadataConfidence, 100);
    const drift = library.tracks.find((track) => track.title === 'Drift Signal');
    assert.equal(drift.artist, 'Nova Vale');
    assert.equal(drift.album, 'Orbit Sketches');
    assert.equal(drift.needsReview, false);
    assert.equal(library.tracks.length, 11);

    // The new album appears in Albums and groups the track.
    await gotoPage(page, baseUrl, '/albums');
    await page.waitForSelector('[data-testid="album-grid"]');
    const nightAtlas = page.locator('[data-testid^="album-card-"]').filter({ hasText: 'Night Atlas' });
    await nightAtlas.waitFor();
    assert.match(await nightAtlas.innerText(), /The Lantern Set/);
    assert.match(await nightAtlas.innerText(), /1 track/);
    await nightAtlas.click();
    await page.waitForURL('**/albums/*');
    await page.waitForSelector('[data-testid="album-tracklist"]');
    assert.deepEqual(await rowTitles(page, '[data-testid="album-tracklist"]'), ['Silver Thread']);
    await page.locator('[data-testid="play-album"]').click();
    await waitFor(async () => (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause', 'album plays', 8000);
    await page.locator('[data-testid="player-toggle"]').click();
    await gotoPage(page, baseUrl, '/albums');
    await page.locator('[data-testid^="album-card-"]').filter({ hasText: 'Orbit Sketches' }).click();
    await page.waitForSelector('[data-testid="album-tracklist"]');
    await waitFor(async () => (await rowTitles(page, '[data-testid="album-tracklist"]')).length === 4, 'Orbit Sketches now has 4 tracks');
  });

  await step('stats page shows real listening data with a 14-day chart', async () => {
    await gotoPage(page, baseUrl, '/stats');
    await page.waitForSelector('[data-testid="stats-content"]');
    const total = Number(await page.locator('[data-testid="stat-total-plays"]').innerText());
    assert.ok(total >= 1, `expected at least one counted play, saw ${total}`);
    assert.notEqual((await page.locator('[data-testid="stat-listening-time"]').innerText()).trim(), '');
    assert.match(await page.locator('[data-testid="top-tracks"]').innerText(), /First Light/);
    assert.equal(await page.locator('[data-testid="daily-chart"] > div').count(), 14);
    assert.ok((await page.locator('[data-testid="recent-plays"] li').count()) >= 1);

    // Library at a glance: unplayed, lossless, liked, and library hours are real numbers.
    const libraryNow = await getJson(baseUrl, '/api/library');
    const statsNow = await getJson(baseUrl, '/api/stats');
    assert.equal(Number(await page.locator('[data-testid="stat-unplayed"]').innerText()), statsNow.summary.unplayedTracks);
    assert.equal(Number(await page.locator('[data-testid="stat-lossless"]').innerText()), statsNow.summary.losslessTracks);
    assert.equal(Number(await page.locator('[data-testid="stat-liked"]').innerText()), statsNow.summary.likedTracks);
    assert.notEqual((await page.locator('[data-testid="stat-library-time"]').innerText()).trim(), '');
    assert.ok(statsNow.summary.libraryTracks === libraryNow.tracks.length, 'library track count matches');
    assert.ok(statsNow.summary.unplayedTracks >= 1 && statsNow.summary.unplayedTracks <= statsNow.summary.libraryTracks);

    // 30-day chart toggle: 30 bars, then back to the default 14.
    await page.locator('[data-testid="chart-range-30"]').click();
    await waitFor(async () => (await page.locator('[data-testid="daily-chart"] > div').count()) === 30, '30-day chart bars');
    assert.equal(await page.locator('[data-testid="chart-range-30"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('[data-testid="stats-content"]').innerText(), /Last 30 days/);
    await page.locator('[data-testid="chart-range-14"]').click();
    await waitFor(async () => (await page.locator('[data-testid="daily-chart"] > div').count()) === 14, '14-day chart bars restored');
  });

  await step('settings: MP3 conversion toggle, JSON backup export, and folder move', async () => {
    await gotoPage(page, baseUrl, '/settings', '[data-testid="library-dir"]');
    const convert = page.locator('[data-testid="convert-toggle"]');
    // Original formats are preserved by default; conversion is an explicit choice with a warning.
    assert.equal(await convert.getAttribute('data-state'), 'unchecked');
    assert.equal(await page.locator('[data-testid="convert-warning"]').count(), 0);
    await convert.click();
    await waitFor(async () => (await convert.getAttribute('data-state')) === 'checked', 'conversion toggle on');
    await page.waitForSelector('[data-testid="convert-warning"]');
    assert.match(await page.locator('[data-testid="convert-warning"]').innerText(), /Lossless files.*downgraded/i);
    await page.waitForTimeout(400);
    let settings = await getJson(baseUrl, '/api/settings');
    assert.equal(settings.convertToMp3, true);
    await convert.click();
    await waitFor(async () => (await convert.getAttribute('data-state')) === 'unchecked', 'conversion toggle off');
    await waitFor(async () => (await page.locator('[data-testid="convert-warning"]').count()) === 0, 'conversion warning hidden');
    await page.waitForTimeout(400);
    settings = await getJson(baseUrl, '/api/settings');
    assert.equal(settings.convertToMp3, false);

    // Backup download.
    const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
    await page.locator('[data-testid="export-backup"]').click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^galaxy-music-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const backupPath = path.join(root, 'backup.json');
    await download.saveAs(backupPath);
    const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert.equal(backup.format, 'galaxy-music-library-backup');
    assert.equal(backup.tracks.length, 11);
    assert.ok(backup.albums.some((album) => album.title === 'Night Atlas'));
    assert.ok(backup.playlists.some((playlist) => playlist.name === 'Ferry finds'));
    assert.ok(backup.plays.length >= 1);

    // Move the managed library folder.
    const nextLibrary = path.join(root, 'Moved Music', 'Galaxy Library');
    await page.locator('[data-testid="open-change-folder"]').click();
    await page.waitForSelector('[data-testid="move-folder-dialog"]');
    await page.locator('[data-testid="new-library-path"]').fill(nextLibrary);
    await page.locator('[data-testid="confirm-move-folder"]').click();
    await page.waitForSelector('[data-testid="move-folder-dialog"]', { state: 'hidden', timeout: 20000 });
    await waitFor(async () => (await page.locator('[data-testid="library-dir"]').innerText()).replace(/\s+/g, ' ').includes('Moved Music'), 'library dir updated in UI');
    settings = await getJson(baseUrl, '/api/settings');
    assert.equal(settings.libraryDir, nextLibrary);
    const movedLibrary = await getJson(baseUrl, '/api/library');
    assert.equal(movedLibrary.tracks.length, 11);
    const audio = await fetch(`${baseUrl}/api/tracks/${movedLibrary.tracks[0].id}/audio`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(audio.status, 206);
    assert.ok(fs.existsSync(nextLibrary));
  });

  await step('no browser console errors during the core journey', async () => {
    // Newer Chrome logs every non-2xx fetch as a console error. The playlist link
    // rejection test intentionally gets a handled 400 from /api/imports/:id/link
    // and shows it in the form; allow only that expected network log entry.
    const unexpected = phaseOneErrors.filter(
      (entry) => !/Failed to load resource: the server responded with a status of 400 \(Bad Request\) \[[^\]]*\/api\/imports\/[^/]+\/link\]$/.test(entry),
    );
    assert.deepEqual(unexpected, []);
  });

  console.log('\nPhase 2 — restart persistence');

  await step('library, playlists, metadata edits, settings, and stats survive a server restart', async () => {
    const beforeStats = await getJson(baseUrl, '/api/stats');
    await app.close();
    app = createGalaxyServer({ dataDir, port: 0, offline: true, researchOptions: { fetchImpl: researchMockFetch } });
    await app.start(0);
    baseUrl = app.url;
    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '11 tracks', 'library persisted');
    assert.equal(await trackRow(page, 'Drift Signal').count(), 1);
    assert.equal(await trackRow(page, 'Silver Thread').count(), 1);

    await gotoPage(page, baseUrl, '/albums');
    await page.waitForSelector('[data-testid="album-grid"]');
    assert.equal(await page.locator('[data-testid^="album-card-"]').filter({ hasText: 'Night Atlas' }).count(), 1);

    await gotoPage(page, baseUrl, '/playlists');
    await page.waitForSelector('[data-testid="playlist-grid"]');
    assert.equal(await page.locator('[data-testid^="playlist-card-"]').filter({ hasText: 'Ferry finds' }).count(), 1);

    await gotoPage(page, baseUrl, '/stats');
    await page.waitForSelector('[data-testid="stats-content"]');
    assert.equal(Number(await page.locator('[data-testid="stat-total-plays"]').innerText()), beforeStats.summary.totalPlays);
    const afterStats = await getJson(baseUrl, '/api/stats');
    assert.equal(afterStats.summary.totalPlays, beforeStats.summary.totalPlays);
    assert.equal(afterStats.summary.listeningMs, beforeStats.summary.listeningMs);

    await gotoPage(page, baseUrl, '/settings', '[data-testid="library-dir"]');
    assert.ok((await page.locator('[data-testid="library-dir"]').innerText()).includes('Moved Music'));
  });

  await step('clear listening history from Stats with confirmation', async () => {
    await gotoPage(page, baseUrl, '/stats');
    await page.waitForSelector('[data-testid="stats-content"]');
    await page.locator('[data-testid="open-clear-stats"]').click();
    await page.waitForSelector('[data-testid="clear-stats-dialog"]');
    await page.locator('[data-testid="confirm-clear-stats"]').click();
    await page.waitForSelector('[data-testid="stats-empty-state"]', { timeout: 10000 });
    const stats = await getJson(baseUrl, '/api/stats');
    assert.equal(stats.summary.totalPlays, 0);
    assert.equal(stats.summary.listeningMs, 0);
    const library = await getJson(baseUrl, '/api/library');
    assert.equal(library.tracks.length, 11);
  });

  console.log('\nPhase 2b — smart metadata: inbox, review queue, batch edit');

  await step('smart metadata: inbox scan, review queue, and batch edit with backup and rollback', async () => {
    // Two messy files land in the default inbox folder. The server is offline, so both
    // wait in the review queue with filename suggestions.
    const inbox = path.join(dataDir, 'Inbox');
    fs.mkdirSync(inbox, { recursive: true });
    const midnightOriginal = path.join(inbox, 'Nova Vale - Midnight Run (Official Video) [HD].mp3');
    const made = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8', '-c:a', 'libmp3lame', '-q:a', '5', midnightOriginal],
      { windowsHide: true },
    );
    assert.equal(made.status, 0, made.stderr?.toString());
    const paperOriginal = path.join(inbox, 'The Lantern Set - Paper Planes (Lyrics).mp3');
    const stripped = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y', '-i', fixturePath(9), '-map', '0:a:0', '-map_metadata', '-1', '-c', 'copy', paperOriginal],
      { windowsHide: true },
    );
    assert.equal(stripped.status, 0, stripped.stderr?.toString());
    fs.writeFileSync(path.join(inbox, 'half-written.mp3.crdownload'), Buffer.from('partial'));
    const originalsBefore = new Map([
      [midnightOriginal, fs.readFileSync(midnightOriginal)],
      [paperOriginal, fs.readFileSync(paperOriginal)],
    ]);

    // Scan from Settings: folder, watcher state, and scan summary are visible.
    await gotoPage(page, baseUrl, '/settings', '[data-testid="inbox-settings"]');
    // Settings shows the enrichment empty state and doctor readiness rows.
    await page.waitForSelector('[data-testid="enrichment-settings"]');
    assert.match(await page.locator('[data-testid="enrichment-empty"]').innerText(), /No enrichment jobs yet/);
    await page.waitForSelector('[data-testid="doctor-fpcalc"]', { timeout: 10000 });
    assert.ok((await page.locator('[data-testid="doctor-fpcalc"]').innerText()).length > 0, 'doctor fpcalc row shown');
    assert.ok((await page.locator('[data-testid="doctor-model"]').innerText()).length > 0, 'doctor model row shown');
    assert.ok((await page.locator('[data-testid="doctor-acoustid"]').innerText()).length > 0, 'doctor AcoustID row shown');
    assert.equal(await page.locator('[data-testid="doctor-modes"] span').count(), 3, 'three mode labels shown');
    assert.ok((await page.locator('[data-testid="inbox-dir-input"]').inputValue()).endsWith('Inbox'));
    assert.equal(await page.locator('[data-testid="inbox-watcher-toggle"]').getAttribute('data-state'), 'unchecked');
    await page.locator('[data-testid="inbox-scan-now"]').click();
    await page.waitForSelector('[data-testid="inbox-scan-summary"]', { timeout: 20000 });
    const summary = await page.locator('[data-testid="inbox-scan-summary"]').innerText();
    assert.match(summary, /2 scanned \/ 2 copied \/ 0 duplicates \/ 2 need review \/ 0 failed \/ 0 skipped/, `inbox summary: ${summary}`);

    // Originals stay byte-for-byte in the inbox; library grew by two clean managed copies.
    for (const [file, bytes] of originalsBefore) {
      assert.equal(fs.existsSync(file), true, `inbox original still exists: ${file}`);
      assert.equal(Buffer.compare(fs.readFileSync(file), bytes), 0, `inbox original unchanged: ${file}`);
    }
    let library = await getJson(baseUrl, '/api/library');
    assert.equal(library.tracks.length, 13);
    const midnight = library.tracks.find((track) => track.title === 'Midnight Run');
    const paper = library.tracks.find((track) => track.title === 'Paper Planes');
    assert.ok(midnight && paper, 'inbox tracks are in the library');
    assert.equal(midnight.artist, 'Nova Vale');
    assert.equal(midnight.needsReview, true);
    assert.equal(paper.artist, 'The Lantern Set');
    const inboxAfter = await getJson(baseUrl, '/api/inbox/status');
    assert.ok(inboxAfter.folder.endsWith('Inbox'));
    assert.equal(inboxAfter.enabled, false);
    assert.equal(inboxAfter.lastSummary.copied, 2);
    assert.equal(inboxAfter.lastSummary.needsReview, 2);

    // Review queue: two pending cards with diffs and confidence.
    await gotoPage(page, baseUrl, '/review');
    await page.waitForSelector('[data-testid="review-list"]');
    assert.equal(await page.locator('[data-testid^="review-card-"]').count(), 2);
    const pending = (await getJson(baseUrl, '/api/reviews?status=pending')).reviews;
    assert.equal(pending.length, 2);
    const midnightReview = pending.find((review) => review.candidate.title === 'Midnight Run');
    const paperReview = pending.find((review) => review.candidate.title === 'Paper Planes');
    assert.ok(midnightReview && paperReview, 'pending reviews for both inbox files');
    const midnightCard = await page.locator(`[data-testid="review-card-${midnightReview.id}"]`).innerText();
    assert.match(midnightCard, /Confidence 70/);
    assert.match(midnightCard, /Nova Vale - Midnight Run \(Official Video\) \[HD\]\.mp3/);
    assert.match(midnightCard, /Nova Vale/);
    assert.match(midnightCard, /Midnight Run/);

    // Accept the filename suggestion: tags are written with a backup, the track is no longer flagged.
    await page.locator(`[data-testid="review-accept-${midnightReview.id}"]`).click();
    await waitFor(async () => (await page.locator('[data-testid^="review-card-"]').count()) === 1, 'accepted review left the queue', 15000);
    await waitFor(async () => {
      const current = await getJson(baseUrl, '/api/library');
      const track = current.tracks.find((entry) => entry.id === midnight.id);
      return track && track.needsReview === false && track.metadataConfidence === 100 && track.title === 'Midnight Run';
    }, 'accepted track updated in the library');
    const tagFiles = fs.existsSync(path.join(dataDir, 'Backups', 'tags')) ? fs.readdirSync(path.join(dataDir, 'Backups', 'tags'), { recursive: true }) : [];
    assert.ok(tagFiles.length >= 1, 'a tag backup snapshot was written before the review accept');

    // Reject the second suggestion: current tags are kept and the item leaves the queue.
    await page.locator(`[data-testid="review-reject-${paperReview.id}"]`).click();
    await page.waitForSelector('[data-testid="review-empty-state"]', { timeout: 15000 });
    assert.match(await page.locator('[data-testid="review-empty-state"]').innerText(), /Nothing to review/);
    assert.equal((await getJson(baseUrl, '/api/reviews?status=pending')).reviews.length, 0);
    library = await getJson(baseUrl, '/api/library');
    const paperAfterReject = library.tracks.find((entry) => entry.id === paper.id);
    assert.equal(paperAfterReject.needsReview, true, 'rejected suggestion keeps the track flagged');

    // Library: 13 tracks, one still flagged, batch edit opens from the header.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    await waitFor(async () => (await page.locator('[data-testid="library-count"]').innerText()) === '13 tracks', 'library shows 13 tracks after inbox scan');
    await trackRow(page, 'Midnight Run').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="filter-review"] .chip-count').innerText(), '1');
    await page.locator('[data-testid="open-batch-edit"]').click();
    await page.waitForSelector('[data-testid="batch-dialog"]');
    await page.waitForSelector('[data-testid="batch-preview"]');
    assert.match(await page.locator('[data-testid="batch-dialog"]').innerText(), /13 selected/);

    const beforeGenres = new Map(library.tracks.map((track) => [track.id, track.genre]));
    const affected = library.tracks.filter((track) => track.genre !== 'Electronic').length;
    assert.ok(affected > 0, 'some tracks need the genre change');
    await page.locator('[data-testid="batch-field-genre"]').fill('Electronic');
    await page.locator('[data-testid="batch-preview"]').click();
    await page.waitForSelector('[data-testid="batch-preview-result"]', { timeout: 15000 });
    const previewText = await page.locator('[data-testid="batch-preview-result"]').innerText();
    assert.match(previewText, new RegExp(`${affected} tracks will change`), `preview heading: ${previewText}`);
    const firstChanged = library.tracks.find((track) => track.genre !== 'Electronic');
    assert.match(await page.locator(`[data-testid="batch-preview-${firstChanged.id}"]`).innerText(), /Genre:.*→.*Electronic/);

    // Apply needs an explicit confirmation, then writes and reports a batch id.
    await page.locator('[data-testid="batch-apply"]').click();
    await page.waitForSelector('[data-testid="batch-confirm-apply"]');
    assert.match(await page.locator('[data-testid="batch-preview-result"]').innerText(), /Backups are saved first/);
    await page.locator('[data-testid="batch-confirm-apply"]').click();
    await page.waitForSelector('[data-testid="batch-result"]', { timeout: 30000 });
    const resultText = await page.locator('[data-testid="batch-result"]').innerText();
    assert.match(resultText, new RegExp(`${affected} tracks updated`), `batch result: ${resultText}`);
    assert.match(resultText, /Batch mb-[0-9a-f]+/);
    await waitFor(async () => {
      const current = await getJson(baseUrl, '/api/library');
      return current.tracks.every((track) => track.genre === 'Electronic');
    }, 'batch genre applied to every track', 15000);
    const backupsAfterApply = fs.readdirSync(path.join(dataDir, 'Backups', 'tags'), { recursive: true }).filter((file) => String(file).endsWith('.mp3'));
    assert.ok(backupsAfterApply.length >= affected, `expected at least ${affected} backup snapshots, found ${backupsAfterApply.length}`);
    const batchIdMatch = /Batch (mb-[0-9a-f]+)/.exec(resultText);
    assert.ok(batchIdMatch, `batch id in result: ${resultText}`);
    const batchId = batchIdMatch[1];
    const batches = (await getJson(baseUrl, '/api/metadata/batches')).batches;
    const thisBatch = batches.find((batch) => batch.batchId === batchId);
    assert.ok(thisBatch, 'batch is listed in recent batches');
    assert.equal(thisBatch.applied, affected);
    assert.equal(thisBatch.reverted, 0);

    // Roll back the batch: files and database return to the exact previous genre values.
    await page.locator('[data-testid="batch-rollback"]').click();
    await page.locator('[data-testid="batch-rollback"]').waitFor({ state: 'detached', timeout: 30000 });
    await waitFor(async () => {
      const current = await getJson(baseUrl, '/api/library');
      return current.tracks.every((track) => beforeGenres.get(track.id) === track.genre);
    }, 'rollback restored every genre', 15000);
    const afterRollback = (await getJson(baseUrl, '/api/metadata/batches')).batches.find((batch) => batch.batchId === batchId);
    assert.equal(afterRollback.reverted, affected);
    assert.equal(afterRollback.applied, 0);
    assert.ok(fs.existsSync(path.join(dataDir, 'Backups', 'tags')), 'backup snapshots remain after rollback');

    await page.locator('[data-testid="batch-dialog"]').getByRole('button', { name: 'Close', exact: true }).click();
    await page.waitForSelector('[data-testid="batch-dialog"]', { state: 'hidden' });
  });

  console.log('\nPhase 2b2 — Slice 2: explain drawer, provenance, revert, review citations, enrichment batch');

  await step('slice 2: explain drawer shows source, quote, tier, confidence; revert clears the field; review queue shows citations; settings runs the enrichment batch', async () => {
    const lib = await getJson(baseUrl, '/api/library');
    const firstLight = lib.tracks.find((track) => track.title === 'First Light');
    assert.ok(firstLight, 'First Light exists');
    const retrievedAt = '2026-12-26T10:00:00.000Z';
    applyFieldWithProvenance(app.store, firstLight.id, {
      field: 'leaked_date',
      value: '2022',
      candidate: {
        sourceType: 'musicbrainz',
        sourceName: 'MusicBrainz',
        sourceUrl: 'https://musicbrainz.org/recording/e2e-first-light',
        evidenceTier: 'structured',
        confidence: 92,
        quote: 'First circulated in 2022 per MusicBrainz annotation',
        retrievedAt,
      },
      confidence: 92,
      note: 'e2e seeded provenance',
    });
    applyFieldWithProvenance(app.store, firstLight.id, {
      field: 'year',
      value: 2022,
      candidate: {
        sourceType: 'deterministic_rule',
        sourceName: 'Display year rule (leaked)',
        sourceUrl: null,
        evidenceTier: 'structured',
        confidence: 90,
        quote: 'Display year from leaked date: 2022',
        retrievedAt,
      },
      confidence: 90,
      note: 'display year cache from dates',
    });
    const explainApi = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    const leakedExplain = explainApi.fields.find((field) => field.field === 'leaked_date');
    assert.equal(leakedExplain.value, '2022');
    assert.equal(leakedExplain.tier, 'structured');
    assert.equal(leakedExplain.sourceName, 'MusicBrainz');
    assert.equal(leakedExplain.sourceUrl, 'https://musicbrainz.org/recording/e2e-first-light');
    assert.equal(leakedExplain.quote, 'First circulated in 2022 per MusicBrainz annotation');
    assert.equal(leakedExplain.confidence, 92);
    assert.equal(leakedExplain.retrievedAt, retrievedAt);
    assert.ok(explainApi.completeness && typeof explainApi.completeness.score === 'number', 'completeness returned with explain');

    const seededReview = app.store.createReview({
      trackId: firstLight.id,
      kind: 'enrichment',
      confidence: 80,
      current: { genre: firstLight.genre },
      candidate: { genre: 'Dream Pop' },
      candidates: [
        {
          field: 'genre',
          value: 'Dream Pop',
          source: 'MusicBrainz',
          sourceType: 'musicbrainz',
          url: 'https://musicbrainz.org/release-group/e2e-rg-1',
          quote: 'Genres: Dream Pop, Shoegaze',
          evidenceTier: 'structured',
          confidence: 80,
          retrievedAt,
        },
      ],
    });

    // Review queue shows the candidate with its citation, then Skip removes it.
    await gotoPage(page, baseUrl, '/review');
    await page.waitForSelector(`[data-testid="review-card-${seededReview.id}"]`);
    const citationText = await page.locator(`[data-testid="review-citations-${seededReview.id}"]`).innerText();
    assert.match(citationText, /MusicBrainz \/ tier structured/, `citation text: ${citationText}`);
    assert.match(citationText, /Genres: Dream Pop, Shoegaze/);
    assert.match(citationText, /https:\/\/musicbrainz\.org\/release-group\/e2e-rg-1/);
    assert.match(citationText, /confidence 80/);
    assert.match(await page.locator(`[data-testid="review-card-${seededReview.id}"]`).innerText(), /Ambient → Dream Pop/);
    await page.locator(`[data-testid="review-reject-${seededReview.id}"]`).click();
    await waitFor(async () => (await page.locator(`[data-testid="review-card-${seededReview.id}"]`).count()) === 0, 'seeded review left the queue', 15000);

    // Track detail: Enrich button, completeness score, Explain drawer, Revert.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
    await row.scrollIntoViewIfNeeded();
    const idAttr = await row.getAttribute('data-track-id');
    await row.locator(`[data-testid="track-menu-${idAttr}"]`).click();
    await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="completeness-score"]', { timeout: 10000 });
    assert.match(await page.locator('[data-testid="completeness-score"]').innerText(), /Completeness\s+\d+ \/ 100/);
    await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
    await page.locator('[data-testid="enrich-track"]').click();
    await waitFor(async () => (await page.locator('[data-testid="explain-fields"]').innerText()).includes('leaked date'), 'enrich refreshed explain fields', 15000);
    await page.locator('[data-testid="explain-field-leaked_date"]').click();
    await page.waitForSelector('[data-testid="explain-drawer"]');
    const drawerText = await page.locator('[data-testid="explain-drawer"]').innerText();
    assert.match(drawerText, /Why this value/i);
    assert.match(await page.locator('[data-testid="explain-value"]').innerText(), /2022/);
    assert.match(await page.locator('[data-testid="explain-tier"]').innerText(), /Tier: structured \/ Confidence: 92 \/ 100/);
    assert.match(await page.locator('[data-testid="explain-source"]').innerText(), /MusicBrainz \(musicbrainz\)/);
    assert.match(await page.locator('[data-testid="explain-quote"]').innerText(), /First circulated in 2022 per MusicBrainz annotation/);
    assert.equal(await page.locator('[data-testid="explain-source-link"]').getAttribute('href'), 'https://musicbrainz.org/recording/e2e-first-light');
    assert.match(drawerText, /Retrieved: 2026-12-26T10:00:00.000Z/);
    await page.locator('[data-testid="explain-revert"]').click();
    await page.waitForSelector('[data-testid="explain-drawer"]', { state: 'detached', timeout: 10000 });
    await waitFor(async () => {
      const after = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
      const field = after.fields.find((entry) => entry.field === 'leaked_date');
      return field && field.value == null && /Reverted/i.test(field.sourceName || '');
    }, 'revert cleared leaked date with a user row', 10000);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });

    // Settings enrichment batch: Run button fills, labels offline mode, writes jobs and provenance.
    await gotoPage(page, baseUrl, '/settings', '[data-testid="enrichment-settings"]');
    await page.locator('[data-testid="enrichment-settings"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.locator('[data-testid="enrichment-run"]').click();
    await page.waitForSelector('[data-testid="enrichment-jobs"]', { timeout: 20000 });
    const statusText = await page.locator('[data-testid="enrichment-status"]').innerText();
    assert.match(statusText, /pending review/, `status text: ${statusText}`);
    assert.match(statusText, /offline: deterministic rules only/, `status text: ${statusText}`);
    const jobText = await page.locator('[data-testid="enrichment-jobs"]').innerText();
    assert.match(jobText, /deterministic/, `job text: ${jobText}`);
    const statusApi = await getJson(baseUrl, '/api/enrichment/status');
    assert.ok(statusApi.recentJobs.length > 0, 'jobs recorded');
    const enrichedExplain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    const versionField = enrichedExplain.fields.find((field) => field.field === 'version_type');
    assert.ok(versionField && versionField.sourceName === 'Version rule', 'enrichment wrote deterministic provenance for version_type');
  });

  await step('slice 2 turn 2: credits and samples in track detail with edit, delete, revert, empty states and user provenance', async () => {
    const lib = await getJson(baseUrl, '/api/library');
    const firstLight = lib.tracks.find((track) => track.title === 'First Light');
    assert.ok(firstLight, 'First Light exists');
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
    await row.scrollIntoViewIfNeeded();
    const idAttr = await row.getAttribute('data-track-id');
    await row.locator(`[data-testid="track-menu-${idAttr}"]`).click();
    await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="credits-section"]', { timeout: 10000 });
    await page.locator('[data-testid="credits-section"]').scrollIntoViewIfNeeded();

    // Honest empty states when data is missing.
    assert.match(await page.locator('[data-testid="credits-empty"]').innerText(), /No credits recorded yet\. Unknown credits stay unknown\./, 'credits empty state honest');
    assert.match(await page.locator('[data-testid="samples-empty"]').innerText(), /No samples recorded yet\. Unknown samples stay unknown\./, 'samples empty state honest');

    // Add a credit with user provenance.
    await page.locator('[data-testid="credit-add"]').click();
    await page.locator('[data-testid="credit-name"]').fill('Nova Sound');
    await page.locator('[data-testid="credit-role"]').selectOption('producer');
    await page.locator('[data-testid="credit-save"]').click();
    await page.waitForSelector('[data-testid^="credit-row-"]', { timeout: 10000 });
    let creditText = await page.locator('[data-testid^="credit-row-"]').innerText();
    assert.match(creditText, /Nova Sound/, `credit name: ${creditText}`);
    assert.match(creditText, /producer/, `credit role: ${creditText}`);
    assert.match(creditText, /Source: user_edit/, `credit source: ${creditText}`);
    assert.match(creditText, /provenance #\d+/, `credit provenance link: ${creditText}`);
    let extra = await getJson(baseUrl, `/api/tracks/${firstLight.id}/metadata-extra`);
    assert.equal(extra.credits.length, 1);
    assert.ok(extra.credits[0].provenanceId, 'credit has a provenance row id');
    let explain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    let creditsField = explain.fields.find((field) => field.field === 'credits');
    assert.equal(creditsField.tier, 'user');
    assert.equal(creditsField.sourceType, 'user_edit');
    assert.equal(creditsField.value[0].personName, 'Nova Sound');

    // Edit the credit (role change) and check the superseded provenance row chain.
    const creditId = extra.credits[0].id;
    await page.locator(`[data-testid="credit-edit-${creditId}"]`).click();
    await page.locator('[data-testid="credit-role"]').selectOption('writer');
    await page.locator('[data-testid="credit-save"]').click();
    await waitFor(async () => /writer/.test(await page.locator('[data-testid^="credit-row-"]').innerText()), 'credit role updated to writer', 10000);
    const provRows = app.store.db.prepare("SELECT * FROM metadata_provenance WHERE track_id = ? AND field = 'credits' ORDER BY id").all(firstLight.id);
    assert.ok(provRows.length >= 2, 'edit wrote a second provenance row');
    assert.equal(provRows[provRows.length - 2].superseded_by, provRows[provRows.length - 1].id, 'older row is superseded, not deleted');
    assert.equal(provRows[provRows.length - 1].source_type, 'user_edit');

    // Revert credits restores the previous applied list.
    await page.locator('[data-testid="credits-revert"]').click();
    await waitFor(async () => /producer/.test(await page.locator('[data-testid^="credit-row-"]').innerText()), 'revert restored producer role', 10000);
    explain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    creditsField = explain.fields.find((field) => field.field === 'credits');
    assert.match(creditsField.sourceName, /Reverted/i);
    assert.equal(creditsField.value[0].role, 'producer');

    // Samples: add with blank year (stays unknown), edit year, remove, provenance stays.
    await page.locator('[data-testid="sample-add"]').click();
    await page.locator('[data-testid="sample-title"]').fill('Glass Hours');
    await page.locator('[data-testid="sample-artist"]').fill('Nova Vale');
    await page.locator('[data-testid="sample-save"]').click();
    await page.waitForSelector('[data-testid^="sample-row-"]', { timeout: 10000 });
    let sampleText = await page.locator('[data-testid^="sample-row-"]').innerText();
    assert.match(sampleText, /Glass Hours/);
    assert.match(sampleText, /Nova Vale \/ year unknown/, `blank year stays unknown: ${sampleText}`);
    assert.match(sampleText, /Source: user_edit/);
    assert.match(sampleText, /provenance #\d+/);
    extra = await getJson(baseUrl, `/api/tracks/${firstLight.id}/metadata-extra`);
    assert.equal(extra.samples.length, 1);
    assert.equal(extra.samples[0].sampledYear, null);
    const sampleId = extra.samples[0].id;
    await page.locator(`[data-testid="sample-edit-${sampleId}"]`).click();
    await page.locator('[data-testid="sample-year"]').fill('2021');
    await page.locator('[data-testid="sample-save"]').click();
    await waitFor(async () => /2021/.test(await page.locator('[data-testid^="sample-row-"]').innerText()), 'sample year saved', 10000);
    explain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    const samplesField = explain.fields.find((field) => field.field === 'samples');
    assert.equal(samplesField.tier, 'user');
    assert.equal(samplesField.value[0].sampledYear, 2021);
    extra = await getJson(baseUrl, `/api/tracks/${firstLight.id}/metadata-extra`);
    const editedSampleId = extra.samples[0].id;
    await page.locator(`[data-testid="sample-remove-${editedSampleId}"]`).click();
    await page.waitForSelector('[data-testid="samples-empty"]', { timeout: 10000 });
    explain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    assert.deepEqual(explain.fields.find((field) => field.field === 'samples').value, []);
    assert.equal(explain.fields.find((field) => field.field === 'samples').tier, 'user');

    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });
  });

  await step('slice 3 turn 1: quality signal card shows Unknown first, Analyze writes the label with evidence, and the audio file is untouched', async () => {
    const lib = await getJson(baseUrl, '/api/library');
    const firstLight = lib.tracks.find((track) => track.title === 'First Light');
    assert.ok(firstLight, 'First Light exists');
    const rawBefore = { ...app.store.db.prepare('SELECT file_hash, file_path, recording_id FROM tracks WHERE id = ?').get(firstLight.id) };
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
    await row.scrollIntoViewIfNeeded();
    const idAttr = await row.getAttribute('data-track-id');
    await row.locator(`[data-testid="track-menu-${idAttr}"]`).click();
    await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="extra-quality"]', { timeout: 10000 });
    await page.locator('[data-testid="extra-quality"]').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('[data-testid="quality-label"]').innerText(), 'Unknown', 'pending quality label is Unknown');
    assert.match(await page.locator('[data-testid="quality-evidence"]').innerText(), /Unknown\. Quality analysis has not run|ffprobe is missing|ffmpeg is missing/, 'pending quality explains why');
    await page.locator('[data-testid="quality-analyze"]').click();
    await waitFor(async () => (await page.locator('[data-testid="quality-label"]').innerText()) === 'Lossy Source Ceiling', 'quality label after analyze', 20000);
    assert.match(await page.locator('[data-testid="quality-ceiling"]').innerText(), /Lossy source \(permanent\)/, 'source ceiling says permanent');
    const evidence = await page.locator('[data-testid="quality-evidence"]').innerText();
    assert.match(evidence, /Lossy MP3|lossy source ceiling|permanent/i, `evidence wording: ${evidence}`);
    assert.doesNotMatch(evidence, /fake/i, 'quality evidence never uses a fake verdict');
    const facts = await page.locator('[data-testid="quality-facts"]').innerText();
    assert.match(facts, /Codec MP3/i, `quality facts: ${facts}`);
    const spectral = await page.locator('[data-testid="quality-spectral"]').innerText();
    assert.match(spectral, /Spectrum:/, 'signal card lists spectral evidence');
    const extra = await getJson(baseUrl, `/api/tracks/${firstLight.id}/metadata-extra`);
    assert.equal(extra.quality.qualityLabel, 'lossy_source_ceiling');
    assert.equal(extra.quality.codec, 'mp3');
    assert.equal(extra.quality.sourceCeiling, 'lossy_source');
    assert.equal(extra.quality.spectralConfidence, 'inconclusive');
    assert.ok(extra.quality.analyzedAt, 'analyzed timestamp saved');
    const rawAfter = { ...app.store.db.prepare('SELECT file_hash, file_path, recording_id FROM tracks WHERE id = ?').get(firstLight.id) };
    assert.deepEqual(rawAfter, rawBefore, 'quality analysis leaves the audio file and recording identity untouched');
    const explain = await getJson(baseUrl, `/api/tracks/${firstLight.id}/explain`);
    assert.ok(Array.isArray(explain.fields), 'explain still loads after quality analysis');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });
  });

  await step('slice 3 turn 2: quality badges, album summary, quality filters, and spectrogram evidence view', async () => {
    // Row badge after analysis in the previous step (Unknown before, text label now).
    await gotoPage(page, baseUrl, '/?q=First%20Light', '[data-testid="library-filter-input"]');
    await page.waitForSelector('[data-testid^="track-row-"]');
    const firstLightRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
    const firstLightId = await firstLightRow.getAttribute('data-track-id');
    const firstLightBadge = firstLightRow.locator(`[data-testid="track-quality-badge-${firstLightId}"]`);
    await firstLightBadge.waitFor();
    assert.equal(await firstLightBadge.innerText(), 'Lossy Source Ceiling', 'row badge shows the analyzed label as text');
    assert.equal(await firstLightBadge.getAttribute('data-label'), 'lossy_source_ceiling');

    // Unanalysed track keeps Unknown on its row, never a guessed quality.
    await gotoPage(page, baseUrl, '/?q=Salt%20Air', '[data-testid="library-filter-input"]');
    const saltRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Salt Air' }).first();
    await saltRow.waitFor();
    const saltId = await saltRow.getAttribute('data-track-id');
    assert.equal(await saltRow.locator(`[data-testid="track-quality-badge-${saltId}"]`).innerText(), 'Unknown', 'pending row badge is Unknown');

    // Seed a mixed-label album with two real local quality analyses (verified FLAC and MP3-to-FLAC).
    const qualityDir = path.join(root, 'e2e-quality-files');
    const generated = generateQualityFixtureSet(qualityDir);
    const qualityArtist = app.store.getOrCreateArtist('Calibration Fixture');
    const qualityAlbum = app.store.getOrCreateAlbum('Signal and Noise E2E', qualityArtist, 2026);
    const insertQuality = (title, file, trackNumber, fileHash) =>
      app.store.insertTrack({
        title,
        artistId: qualityArtist,
        albumId: qualityAlbum,
        trackNumber,
        year: 2026,
        durationMs: 12000,
        filePath: file,
        fileHash,
        sourceHash: `${fileHash}-src`,
        format: file.endsWith('.flac') ? 'flac' : 'mp3',
        originalName: path.basename(file),
        sourceType: 'local',
        albumArtist: 'Calibration Fixture',
      });
    const verifiedId = insertQuality('Still Water E2E', generated.files.find((entry) => entry.id === 'flac_original').file, 1, 'e2e-quality-verified');
    const suspectId = insertQuality('Signal Lost E2E', generated.files.find((entry) => entry.id === 'mp3_128_to_flac').file, 2, 'e2e-quality-suspect');
    const verifiedQuality = await analyzeTrackQuality(app.store, verifiedId, { dataDir, acquisitionOrigin: 'bandcamp', acquisitionSource: 'Bandcamp purchase' });
    const suspectQuality = await analyzeTrackQuality(app.store, suspectId, { dataDir, acquisitionOrigin: 'unknown', acquisitionSource: 'unknown' });
    assert.equal(verifiedQuality.qualityLabel, 'verified_lossless');
    assert.equal(suspectQuality.qualityLabel, 'suspect_transcode');

    const library = await getJson(baseUrl, '/api/library');
    const byQualityId = (id) => library.tracks.find((track) => track.id === id);
    assert.equal(byQualityId(verifiedId).qualityLabel, 'verified_lossless', 'library API carries quality label for badges');
    assert.equal(byQualityId(suspectId).qualityLabel, 'suspect_transcode');
    assert.equal(byQualityId(Number(firstLightId)).qualityLabel, 'lossy_source_ceiling');
    assert.equal(byQualityId(Number(saltId)).qualityLabel, 'unknown');
    const losslessCount = library.tracks.filter((track) => ['verified_lossless', 'lossless_container_unverified', 'suspect_transcode'].includes(track.qualityLabel)).length;
    const verifiedCount = library.tracks.filter((track) => track.qualityLabel === 'verified_lossless').length;
    assert.ok(losslessCount >= 2, `lossless count: ${losslessCount}`);
    assert.ok(verifiedCount >= 1, `verified count: ${verifiedCount}`);

    // Row badges and album summary in the UI.
    await gotoPage(page, baseUrl, '/?q=Signal%20and%20Noise%20E2E', '[data-testid="library-filter-input"]');
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === 2, 'two seeded quality rows', 15000);
    assert.equal(await page.locator(`[data-testid="track-quality-badge-${verifiedId}"]`).innerText(), 'Verified Lossless');
    assert.equal(await page.locator(`[data-testid="track-quality-badge-${suspectId}"]`).innerText(), 'Suspect Transcode');

    await gotoPage(page, baseUrl, '/albums', '[data-testid="album-grid"]');
    const qualityAlbumCard = page.locator(`[data-testid="album-card-${qualityAlbum}"]`);
    await qualityAlbumCard.waitFor();
    const cardSummary = await qualityAlbumCard.locator(`[data-testid="album-quality-summary-${qualityAlbum}"]`).innerText();
    assert.equal(cardSummary, 'Labels differ. Weakest: Suspect Transcode', `album card summary: ${cardSummary}`);
    await qualityAlbumCard.click();
    await page.waitForSelector('[data-testid="album-quality-summary"]');
    assert.equal(await page.locator('[data-testid="album-quality-summary"]').innerText(), 'Quality: Labels differ. Weakest: Suspect Transcode');
    assert.equal(await page.locator('[data-testid="album-quality-summary"]').getAttribute('data-weakest'), 'suspect_transcode');

    // Lossless only filter with the existing sort and search.
    await gotoPage(page, baseUrl, '/?lossless=1&sort=title', '[data-testid="library-count"]');
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === losslessCount, 'lossless rows match API count', 15000);
    assert.equal(await page.locator('[data-testid="quality-filter-lossless"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-testid="quality-filter-verified"]').getAttribute('aria-pressed'), 'false');
    const losslessTitles = await page.locator('[data-testid^="track-row-"] .track-title-btn').allInnerTexts();
    assert.deepEqual(losslessTitles, [...losslessTitles].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })), `lossless list keeps title sort: ${losslessTitles.join(' | ')}`);
    assert.ok(losslessTitles.includes('Still Water E2E') && losslessTitles.includes('Signal Lost E2E'), 'lossless filter shows verified and suspect lossless containers');
    assert.ok(!losslessTitles.includes('Salt Air'), 'unknown tracks stay out of Lossless only');
    await page.locator('[data-testid="library-filter-input"]').fill('Lost');
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === 1, 'search combines with lossless filter', 10000);
    assert.equal(await page.locator('[data-testid^="track-row-"] .track-title-btn').innerText(), 'Signal Lost E2E');

    // Both filters active: Lossless only and Verified only.
    await gotoPage(page, baseUrl, '/?lossless=1&verified=1', '[data-testid="library-count"]');
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === verifiedCount, 'verified rows match API count', 15000);
    assert.equal(await page.locator('[data-testid="quality-filter-lossless"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-testid="quality-filter-verified"]').getAttribute('aria-pressed'), 'true');
    const bothTitles = await page.locator('[data-testid^="track-row-"] .track-title-btn').allInnerTexts();
    assert.ok(bothTitles.includes('Still Water E2E') && !bothTitles.includes('Signal Lost E2E'), 'both filters leave only verified tracks');

    // Honest empty state when combined filters and search match nothing.
    await page.locator('[data-testid="library-filter-input"]').fill('zzzz-no-match');
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === 0, 'empty combined filter state', 10000);
    await waitFor(async () => (await page.locator('main').innerText()).includes('No tracks match'), 'empty filter state is honest', 10000);
    await page.getByRole('button', { name: 'Clear filters' }).last().click();
    await waitFor(async () => (await page.locator('[data-testid^="track-row-"]').count()) === library.tracks.length, 'clear filters restores the full list', 15000);

    // Spectrogram evidence view from the row menu.
    await gotoPage(page, baseUrl, '/?q=Signal%20Lost%20E2E', '[data-testid="library-filter-input"]');
    const suspectRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Signal Lost E2E' }).first();
    await suspectRow.waitFor();
    await suspectRow.locator(`[data-testid="track-menu-${suspectId}"]`).click();
    await page.getByRole('menuitem', { name: 'Quality evidence' }).click();
    await page.waitForSelector('[data-testid="quality-evidence-dialog"]');
    await page.waitForSelector('[data-testid="quality-evidence-content"]', { timeout: 10000 });
    assert.equal(await page.locator('[data-testid="evidence-label"]').innerText(), 'Suspect Transcode');
    assert.match(await page.locator('[data-testid="evidence-cutoff"]').innerText(), /^16\.\d\d kHz$/, 'evidence cutoff value');
    assert.match(await page.locator('[data-testid="evidence-shelf"]').innerText(), /^9\d\.\d dB per kHz$/, 'evidence shelf value');
    assert.equal(await page.locator('[data-testid="evidence-confidence"]').innerText(), 'Evidence of a likely lossy ancestor');
    assert.doesNotMatch(await page.locator('[data-testid="evidence-analyzed"]').innerText(), /Not analyzed yet/, 'evidence shows analyzed date');
    assert.match(await page.locator('[data-testid="evidence-analyzed"]').innerText(), /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    const sentence = await page.locator('[data-testid="evidence-sentence"]').innerText();
    assert.match(sentence, /not a verdict/i, 'evidence sentence says evidence, not a verdict');
    assert.doesNotMatch(sentence, /fake/i, 'evidence view never uses a verdict word');
    const spectrogramImg = page.locator('[data-testid="evidence-spectrogram"]');
    await spectrogramImg.waitFor();
    await waitFor(() => spectrogramImg.evaluate((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0), 'evidence spectrogram loaded', 10000);
    await page.locator('[data-testid="quality-evidence-close"]').click();
    await page.waitForSelector('[data-testid="quality-evidence-dialog"]', { state: 'hidden' });

    // Evidence view for a pending track is honest: Unknown, no invented values.
    await gotoPage(page, baseUrl, '/?q=Salt%20Air', '[data-testid="library-filter-input"]');
    const pendingRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Salt Air' }).first();
    await pendingRow.waitFor();
    await pendingRow.locator(`[data-testid="track-menu-${saltId}"]`).click();
    await page.getByRole('menuitem', { name: 'Quality evidence' }).click();
    await page.waitForSelector('[data-testid="quality-evidence-empty"]', { timeout: 10000 });
    assert.equal(await page.locator('[data-testid="evidence-label"]').innerText(), 'Unknown');
    assert.match(await page.locator('[data-testid="evidence-sentence"]').innerText(), /pending/i, 'pending evidence says analysis is pending');
    assert.equal(await page.locator('[data-testid="evidence-spectrogram"]').count(), 0, 'no fake spectrogram for a pending track');
    await page.locator('[data-testid="quality-evidence-close"]').click();
    await page.waitForSelector('[data-testid="quality-evidence-dialog"]', { state: 'hidden' });

    // Remove the two seeded E2E quality tracks so later count assertions see the original fixture library.
    app.store.deleteTrack(verifiedId);
    app.store.deleteTrack(suspectId);
    app.store.cleanupOrphans();
  });

  await step('slice 3 turn 3: upgrade queue ranks, wishlist CSV, replace dialog with archive and undo, stats stay, and storage budget warns only', async () => {
    const upgradeDir = path.join(root, 'e2e-upgrade-files');
    fs.mkdirSync(upgradeDir, { recursive: true });
    const generated = generateQualityFixtureSet(upgradeDir);
    const sourceFlac = path.join(upgradeDir, 'Harbor Lights.flac');
    const ffmpeg = resolveTool('ffmpeg');
    const makeFlac = spawnSync(
      ffmpeg,
      [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', generated.sourceWav,
        '-c:a', 'flac',
        '-metadata', 'title=Harbor Lights',
        '-metadata', 'artist=Calibration Fixture',
        '-metadata', 'album=Harbor Demos',
        '-metadata', 'date=2026',
        '-metadata', 'track=1',
        sourceFlac,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(makeFlac.status, 0, `tagged flac fixture: ${makeFlac.stderr}`);
    const targetMp3 = path.join(upgradeDir, 'Harbor Lights.mp3');
    fs.copyFileSync(path.join(upgradeDir, 'temp_mp3_128_to_flac.mp3'), targetMp3);

    const upgradeArtist = app.store.getOrCreateArtist('Calibration Fixture');
    const upgradeAlbum = app.store.getOrCreateAlbum('Harbor Demos', upgradeArtist, 2026);
    const targetId = app.store.insertTrack({
      title: 'Harbor Lights',
      artistId: upgradeArtist,
      albumId: upgradeAlbum,
      albumArtist: 'Calibration Fixture',
      trackNumber: 1,
      year: 2026,
      genre: 'Ambient',
      durationMs: 12000,
      filePath: targetMp3,
      fileHash: 'e2e-upgrade-target-hash',
      sourceHash: 'e2e-upgrade-target-src',
      format: 'mp3',
      bitrate: 128000,
      sampleRate: 44100,
      sizeBytes: fs.statSync(targetMp3).size,
      originalName: 'Harbor Lights.mp3',
      sourceType: 'local',
    });
    app.store.db.prepare("UPDATE tracks SET liked = 1, genre = 'Ambient', isrc = 'USABC2600047', musicbrainz_recording_id = 'mbid-harbor-47', ai_notes = 'Keep this note after replace' WHERE id = ?").run(targetId);
    for (let i = 0; i < 47; i += 1) {
      app.store.db.prepare('INSERT INTO plays (session_id, track_id, started_at, updated_at, ms_played, completed, counted) VALUES (?, ?, ?, ?, 12000, 1, 1)').run(`e2e-upgrade-play-${i}`, targetId, new Date().toISOString(), new Date().toISOString());
    }
    const oldQuality = await analyzeTrackQuality(app.store, targetId, { dataDir, acquisitionOrigin: 'unknown', acquisitionSource: 'unknown' });
    assert.equal(oldQuality.qualityLabel, 'lossy_source_ceiling', 'seeded upgrade target starts lossy');
    const oldPath = app.store.getTrackFile(targetId).file_path;
    const oldHash = crypto.createHash('sha256').update(fs.readFileSync(oldPath)).digest('hex');
    const e2ePlaylist = await postJson(baseUrl, '/api/playlists', { name: 'Harbor E2E', description: 'Upgrade acceptance' });
    app.store.addTrackToPlaylist(e2ePlaylist.id, targetId);

    // Supply the better file through the existing import API.
    const imp = await postJson(baseUrl, '/api/imports', { sourceType: 'local', total: 1 });
    const uploadResponse = await fetch(`${baseUrl}/api/imports/${imp.id}/files?name=${encodeURIComponent('Harbor Lights.flac')}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: fs.readFileSync(sourceFlac),
    });
    assert.equal(uploadResponse.status, 200);
    const upload = await uploadResponse.json();
    assert.equal(upload.status, 'imported', JSON.stringify(upload));
    const sourceId = upload.track.id;
    await postJson(baseUrl, `/api/imports/${imp.id}/finish`, {});
    assert.equal(app.store.getTrackFile(targetId).file_path, oldPath);

    // Queue page: candidate, reasons and wishlist CSV export.
    await gotoPage(page, baseUrl, '/upgrade', '[data-testid="upgrade-candidates"]');
    await page.waitForSelector(`[data-testid="upgrade-candidate-${targetId}"]`, { timeout: 10000 });
    const reasonsText = await page.locator(`[data-testid="upgrade-reasons-${targetId}"]`).innerText();
    assert.match(reasonsText, /Played 47 times/, 'queue reason lists plays');
    assert.match(reasonsText, /Liked/, 'queue reason lists liked');
    assert.match(reasonsText, /Lossy source ceiling/, 'queue reason lists lossy ceiling');
    assert.match(reasonsText, /playlist/, 'queue reason lists playlist membership');
    const summaryText = await page.locator('[data-testid="upgrade-summary"]').innerText();
    assert.match(summaryText, /Candidates/i);
    const howText = await page.locator('[data-testid="upgrade-how"]').innerText();
    assert.match(howText, /Bandcamp, Qobuz, CD or the artist/);
    assert.match(howText, /does not download, search or add/);
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.locator('[data-testid="export-wishlist"]').click()]);
    assert.match(download.suggestedFilename(), /wishlist.*\.csv$/i, 'wishlist download filename');
    const downloadedPath = await download.path();
    const csvText = fs.readFileSync(downloadedPath, 'utf8');
    assert.match(csvText, /title,artist,isrc,musicbrainz_recording_id,quality_label,plays,liked,purchase_from,reasons/);
    assert.match(csvText, /Harbor Lights,Calibration Fixture,USABC2600047,mbid-harbor-47,Lossy Source Ceiling,47,yes,Bandcamp \/ Qobuz \/ CD \/ Artist purchase/);

    // Replace dialog: check match, replace, verify archive and undo.
    await page.locator(`[data-testid="replace-track-${targetId}"]`).click();
    await page.waitForSelector('[data-testid="replace-track-dialog"]');
    await page.locator('[data-testid="replace-source-select"]').selectOption(String(sourceId));
    await page.locator('[data-testid="replace-acquisition-origin"]').selectOption('cd_rip');
    await page.locator('[data-testid="replace-check"]').click();
    await page.waitForSelector('[data-testid="replace-check-result"]', { timeout: 30000 });
    assert.equal(await page.locator('[data-testid="replace-check-result"]').getAttribute('data-result'), 'matched');
    const checkText = await page.locator('[data-testid="replace-check-result"]').innerText();
    assert.match(checkText, /Match passed/);
    assert.match(checkText, /Fingerprint similarity/);
    assert.match(checkText, /Duration difference/);
    const stepsText = await page.locator('[data-testid="replace-steps"]').innerText();
    assert.match(stepsText, /Archive old|archive folder/i);
    assert.match(stepsText, /Undo restores/i);
    await page.locator('[data-testid="replace-confirm"]').click();
    await page.waitForSelector('[data-testid="replace-result"]', { timeout: 30000 });
    const archivePath = await page.locator('[data-testid="replace-archive-path"]').innerText();
    assert.match(archivePath, /Archive/);
    assert.ok(fs.existsSync(archivePath.trim()), 'old file exists in the archive folder');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(archivePath.trim())).digest('hex'), oldHash, 'archived old file checksum matches original');
    assert.equal(fs.existsSync(oldPath), false, 'old active copy left the library');
    assert.equal(await page.locator('[data-testid="replace-undo"]').count(), 1, 'undo action is available after replace');
    const auditText = await page.locator('[data-testid="replace-audit"]').innerText();
    assert.match(auditText, /local_user/);
    assert.match(auditText, /Replace completed/);

    const libraryAfterReplace = await getJson(baseUrl, '/api/library');
    const upgraded = libraryAfterReplace.tracks.find((track) => track.id === targetId);
    assert.equal(upgraded.qualityLabel, 'verified_lossless', 'label becomes Verified Lossless');
    assert.equal(libraryAfterReplace.tracks.some((track) => track.id === sourceId), false, 'imported source duplicate consumed');
    assert.equal(upgraded.id, targetId, 'recording identity stays the same track');
    const statsAfterReplace = await getJson(baseUrl, '/api/stats');
    assert.equal(statsAfterReplace.topTracks.find((entry) => entry.trackId === targetId).plays, 47, '47 plays stay after replace');
    const rawAfterReplace = app.store.db.prepare('SELECT liked, genre, ai_notes FROM tracks WHERE id = ?').get(targetId);
    assert.equal(Number(rawAfterReplace.liked), 1, 'liked stays');
    assert.equal(rawAfterReplace.genre, 'Ambient', 'user genre edit stays');
    assert.equal(rawAfterReplace.ai_notes, 'Keep this note after replace', 'notes stay');
    const playlistsAfterReplace = await getJson(baseUrl, '/api/library');
    assert.ok(playlistsAfterReplace.playlists.find((entry) => entry.name === 'Harbor E2E').trackIds.includes(targetId), 'playlist membership stays');
    const serverHistory = await getJson(baseUrl, `/api/tracks/${targetId}/quality/replacements`);
    assert.equal(serverHistory.replacements[0].state, 'completed');
    assert.equal(serverHistory.replacements[0].canUndo, true);
    assert.ok(serverHistory.audit.some((row) => row.action === 'replace' && row.actor === 'local_user' && row.createdAt));
    const newActive = app.store.getTrackFile(targetId).file_path;
    const newHash = crypto.createHash('sha256').update(fs.readFileSync(newActive)).digest('hex');
    assert.notEqual(newHash, oldHash);

    // Undo restores the previous file and label.
    await page.locator('[data-testid="replace-undo"]').click();
    await page.waitForSelector('[data-testid="replace-undo-result"]', { timeout: 30000 });
    assert.match(await page.locator('[data-testid="replace-undo-result"]').innerText(), /Previous file is back/);
    await page.locator('[data-testid="replace-close"]').click();
    await page.waitForSelector('[data-testid="replace-track-dialog"]', { state: 'hidden' });
    const libraryAfterUndo = await getJson(baseUrl, '/api/library');
    assert.equal(libraryAfterUndo.tracks.find((track) => track.id === targetId).qualityLabel, 'lossy_source_ceiling', 'undo restores previous label');
    assert.equal(app.store.getTrackFile(targetId).file_path, oldPath, 'undo restores previous file path');
    assert.ok(fs.existsSync(oldPath), 'restored file exists');
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(oldPath)).digest('hex'), oldHash, 'restored file matches original checksum');
    assert.ok(fs.existsSync(archivePath.trim()), 'old archived file remains as a record');
    assert.equal((await getJson(baseUrl, '/api/stats')).topTracks.find((entry) => entry.trackId === targetId).plays, 47, 'plays stay after undo');
    const historyAfterUndo = await getJson(baseUrl, `/api/tracks/${targetId}/quality/replacements`);
    assert.equal(historyAfterUndo.replacements[0].state, 'undone');
    assert.equal(historyAfterUndo.replacements[0].canUndo, false);
    assert.ok(historyAfterUndo.audit.some((row) => row.action === 'undo' && row.actor === 'local_user' && row.createdAt));
    assert.ok(historyAfterUndo.audit.some((row) => row.action === 'replace_completed' && row.actor === 'local_user' && row.createdAt));

    // Storage budget panel: by label, fixed projections, queue projection, warning budget warns only.
    await gotoPage(page, baseUrl, '/settings', '[data-testid="storage-budget-panel"]');
    await page.waitForSelector('[data-testid="storage-budget-total"]', { timeout: 10000 });
    const budgetPanelText = await page.locator('[data-testid="storage-budget-panel"]').innerText();
    assert.match(budgetPanelText, /Library size by label/);
    assert.match(budgetPanelText, /Lossy Source Ceiling/);
    assert.match(budgetPanelText, /20 to 28 GB/);
    assert.match(budgetPanelText, /9\.60 GB|about 9\.6 GB/);
    assert.match(budgetPanelText, /Current upgrade queue/);
    assert.match(budgetPanelText, /Warn only\. Never blocks\./);
    const queueProjection = await page.locator('[data-testid="storage-projection-queue"]').innerText();
    assert.match(queueProjection, /candidates/);
    await page.locator('[data-testid="storage-budget-input"]').fill('0.001');
    await page.locator('[data-testid="storage-budget-save"]').click();
    await waitFor(async () => (await page.locator('[data-testid="storage-budget-warning"]').getAttribute('data-exceeded')) === 'true', 'budget warning exceeded after save', 10000);
    const warningText = await page.locator('[data-testid="storage-budget-warning"]').innerText();
    assert.match(warningText, /warning only/i);
    assert.match(warningText, /Nothing is blocked/i);
    assert.equal((await getJson(baseUrl, '/api/library')).tracks.length, libraryAfterUndo.tracks.length, 'budget warning never blocks or removes tracks');
    await page.locator('[data-testid="storage-budget-input"]').fill('0');
    await page.locator('[data-testid="storage-budget-save"]').click();
    await waitFor(async () => (await page.locator('[data-testid="storage-budget-warning"]').getAttribute('data-exceeded')) === 'false', 'budget can be turned back off', 10000);

    // Cleanup seeded data so later count assertions see the original fixture library.
    app.store.deleteTrack(targetId);
    app.store.deletePlaylist(e2ePlaylist.id);
    app.store.cleanupOrphans();
    fs.rmSync(upgradeDir, { recursive: true, force: true });
  });

  await step('slice 4 turn 1: research settings lane, no-model degraded label, queued fixture candidate with citation, job log', async () => {
    const researchDir = path.join(dataDir, 'Research E2E');
    fs.mkdirSync(researchDir, { recursive: true });
    const researchFile = path.join(researchDir, 'lantern paper satellites leak.mp3');
    fs.copyFileSync(fixturePath(4), researchFile);
    const researchArtist = app.store.getOrCreateArtist('The Lantern Set');
    const targetId = app.store.insertTrack({
      title: 'Paper Satellites (Vault Demo)',
      artistId: researchArtist,
      albumId: null,
      albumArtist: 'The Lantern Set',
      trackNumber: null,
      year: null,
      genre: null,
      durationMs: 12000,
      filePath: researchFile,
      fileHash: 'e2e-research-target-hash',
      sourceHash: 'e2e-research-target-src',
      format: 'mp3',
      originalName: 'lantern_set_paper_satellites_leak.mp3',
      sourceType: 'local',
    });
    try {
      app.store.db.prepare("UPDATE tracks SET year = NULL, release_status = 'unknown', version_type = 'unknown' WHERE id = ?").run(targetId);
      const saved = await postJson(baseUrl, '/api/settings', { researchLane: 'none' }, 'PATCH');
      assert.equal(saved.researchLane, 'none');
      assert.equal('researchCloudKey' in saved, false, 'settings never return the raw cloud key');
      assert.equal(saved.researchCloudKeySet, false);
      const info = await getJson(baseUrl, '/api/research/status');
      assert.equal(info.status.lane, 'none');
      assert.equal(info.status.degraded, true);
      assert.match(info.status.error, /No model lane is selected/);
      assert.match(info.status.hint, /Ollama/);
      assert.match(info.status.hint, /llama\.cpp/);
      assert.match(info.status.hint, /ollama pull qwen2\.5:7b-instruct/);
      assert.match(info.privacyLabel, /No track data leaves this PC/);

      await gotoPage(page, baseUrl, '/settings', '[data-testid="research-settings"]');
      await page.locator('[data-testid="research-settings"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await waitFor(async () => (await page.locator('[data-testid="research-lane-select"]').inputValue()) === 'none', 'research lane select shows none');
      await page.waitForTimeout(250);
      const laneOptions = await page.locator('[data-testid="research-lane-select"] option').evaluateAll((options) => options.map((option) => option.value));
      assert.deepEqual(laneOptions, ['local', 'cloud', 'none']);
      const laneStatus = page.locator('[data-testid="research-lane-status"]');
      assert.equal(await laneStatus.getAttribute('data-degraded'), 'true');
      assert.equal(await laneStatus.getAttribute('data-lane'), 'none');
      assert.match(await laneStatus.innerText(), /Degraded: no model lane selected/);
      assert.match(await page.locator('[data-testid="research-privacy-label"]').innerText(), /No track data leaves this PC/);

      const research = await postJson(baseUrl, `/api/tracks/${targetId}/research`, { fixture: true });
      assert.equal(research.available, true);
      assert.equal(research.fixture, true, 'fixture transcript is labeled fixture');
      assert.equal(research.lane, 'fixture');
      assert.match(research.label, /Fixture transcript \(not live\)/);
      assert.deepEqual(research.applied, [], 'model fields never auto-apply');
      assert.ok(research.reviewId, 'research candidate queued for review');
      assert.equal(app.store.getTrack(targetId).year, null, 'track field stays unknown until review accept');
      const review = app.store.getReview(research.reviewId);
      assert.equal(review.kind, 'research');
      assert.equal(review.status, 'pending');
      assert.equal(review.candidate.year, 2022);
      const citation = review.candidates.find((entry) => entry.field === 'year');
      assert.ok(citation, 'year citation present');
      assert.equal(citation.sourceType, 'open_model_research');
      assert.equal(citation.fixture, true);
      assert.match(citation.source, /Fixture transcript \(not live\)/);
      assert.match(citation.quote, /Leaked on March 14, 2022/);
      assert.ok(citation.url && citation.hash && citation.retrievedAt);
      const job = research.job;
      assert.equal(job.kind, 'research');
      assert.equal(job.status, 'done');
      assert.equal(job.attempts, 1);
      assert.equal(job.costCents, 0);
      assert.equal(job.model, 'fixture-transcript');
      assert.equal(job.lane, 'fixture');
      assert.ok(job.startedAt && job.finishedAt);
      assert.equal(job.error, null);

      await gotoPage(page, baseUrl, '/review', '[data-testid="review-list"]');
      const badge = page.locator(`[data-testid="research-badge-${review.id}"]`);
      await badge.waitFor({ state: 'visible', timeout: 10000 });
      assert.match(await badge.innerText(), /Research candidate \/ not applied/);
      const card = page.locator(`[data-testid="review-card-${review.id}"]`);
      await card.scrollIntoViewIfNeeded();
      const cardText = await card.innerText();
      assert.match(cardText, /Fixture transcript \(not live\)/);
      assert.match(cardText, /Leaked on March 14, 2022/);
      assert.match(cardText, /open_model_research/);
      assert.match(cardText, /Paper Satellites \(Vault Demo\)/);
      console.log('  [research] fixture candidate queued with checked citation; track unchanged; job log complete; no live model or live web claim');
    } finally {
      app.store.deleteTrack(targetId);
      await postJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: '' }, 'PATCH');
      fs.rmSync(researchDir, { recursive: true, force: true });
    }
  });

  await step('slice 4 turn 2: demo research accept/reject/revert with provenance, explain drawer, Research button states and job log', async () => {
    const researchDir = path.join(dataDir, 'Research E2E Turn 2');
    fs.mkdirSync(researchDir, { recursive: true });
    const researchFile = path.join(researchDir, 'lantern paper satellites vault demo.mp3');
    fs.copyFileSync(fixturePath(4), researchFile);
    const researchArtist = app.store.getOrCreateArtist('The Lantern Set');
    const targetId = app.store.insertTrack({
      title: 'Paper Satellites (Vault Demo)',
      artistId: researchArtist,
      albumId: null,
      albumArtist: 'The Lantern Set',
      trackNumber: null,
      year: null,
      genre: null,
      durationMs: 12000,
      filePath: researchFile,
      fileHash: 'e2e-research-t2-target-hash',
      sourceHash: 'e2e-research-t2-target-src',
      format: 'mp3',
      originalName: 'lantern_set_paper_satellites_leak.mp3',
      sourceType: 'local',
    });
    try {
      app.store.db.prepare("UPDATE tracks SET year = NULL, release_status = 'unknown', version_type = 'unknown' WHERE id = ?").run(targetId);

      // 1. No-model lane: Research button is blocked with the honest degraded state and install hint.
      await postJson(baseUrl, '/api/settings', { researchLane: 'none' }, 'PATCH');
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await page.waitForSelector('[data-testid="research-unavailable"]', { timeout: 10000 });
      assert.match(await page.locator('[data-testid="research-privacy-label"]').innerText(), /No track data leaves this PC/);
      assert.match(await page.locator('[data-testid="research-unavailable"]').innerText(), /Research unavailable/);
      assert.match(await page.locator('[data-testid="research-hint"]').innerText(), /Ollama/);
      assert.match(await page.locator('[data-testid="research-hint"]').innerText(), /llama\.cpp/);
      assert.equal(await page.locator('[data-testid="research-track"]').isDisabled(), true, 'Research button is blocked when the lane is unavailable');
      assert.match(await page.locator('[data-testid="research-job-log"]').innerText(), /No research jobs yet for this track/);
      await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click();
      await waitFor(async () => (await page.locator('[data-testid="metadata-dialog"]').count()) === 0, 'track editor closed after unavailable check', 10000);

      // Ready local lane with no research job yet: plain no-research-yet empty state.
      await postJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' }, 'PATCH');
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await page.waitForSelector('[data-testid="research-none-yet"]', { timeout: 15000 });
      assert.match(await page.locator('[data-testid="research-none-yet"]').innerText(), /No research yet for this track/);
      assert.equal(await page.locator('[data-testid="research-unavailable"]').count(), 0, 'ready lane shows no unavailable state');
      await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click();
      await waitFor(async () => (await page.locator('[data-testid="metadata-dialog"]').count()) === 0, 'track editor closed after no-research-yet check', 10000);

      // 2. Fixture demo case: 3 missing fields with checked citations, job logged, track row untouched.
      const fixture = await postJson(baseUrl, `/api/tracks/${targetId}/research`, { fixture: true });
      assert.equal(fixture.available, true);
      assert.equal(fixture.fixture, true);
      assert.equal(fixture.lane, 'fixture');
      assert.deepEqual(fixture.accepted.map((entry) => entry.field).sort(), ['leaked_date', 'release_status', 'year']);
      assert.ok(fixture.reviewId, 'fixture research queued for review');
      assert.equal(fixture.job.status, 'done');
      assert.equal(fixture.job.lane, 'fixture');
      assert.equal(fixture.job.costCents, 0);
      assert.equal(app.store.getTrack(targetId).year, null, 'track row untouched before review accept');
      assert.equal(Number(app.store.db.prepare('SELECT COUNT(*) AS n FROM metadata_provenance WHERE track_id = ? AND source_type = ?').get(targetId, 'open_model_research').n), 0);

      await gotoPage(page, baseUrl, '/review', '[data-testid="review-list"]');
      const card = page.locator(`[data-testid="review-card-${fixture.reviewId}"]`);
      await card.waitFor({ state: 'visible', timeout: 15000 });
      await card.scrollIntoViewIfNeeded();
      const cardText = await card.innerText();
      assert.match(cardText, /Research candidate \/ not applied/);
      assert.match(cardText, /year/);
      assert.match(cardText, /2022/);
      assert.match(cardText, /released|leaked|status/i);
      assert.match(cardText, /Source: Fixture transcript \(not live\)/);
      assert.match(cardText, /model fixture-transcript/);
      assert.match(cardText, /fixture \(not live\)/);
      const yearSource = await page.locator(`[data-testid="review-field-source-year"]`).innerText();
      assert.match(yearSource, /Fixture transcript \(not live\)/);
      assert.match(yearSource, /fixture:\/\/galaxy-demo\/research-transcript/);
      const yearRow = card.locator('dl > div').filter({ hasText: /^year/i }).first();
      assert.match(await yearRow.innerText(), /blank/i);
      assert.match(await yearRow.innerText(), /2022/);

      // 3. Accept in the review queue: research provenance, not official.
      await page.locator(`[data-testid="review-accept-${fixture.reviewId}"]`).click();
      await waitFor(async () => (await page.locator(`[data-testid="review-card-${fixture.reviewId}"]`).count()) === 0, 'research candidate left the review queue after accept', 15000);
      assert.equal(app.store.getTrack(targetId).year, 2022);
      const acceptedRow = app.store.db.prepare('SELECT leaked_date, release_status FROM tracks WHERE id = ?').get(targetId);
      assert.equal(acceptedRow.leaked_date, '2022-03-14');
      assert.equal(acceptedRow.release_status, 'leaked');
      const explainedAccepted = await getJson(baseUrl, `/api/tracks/${targetId}/explain`);
      const yearAccepted = explainedAccepted.fields.find((field) => field.field === 'year');
      assert.ok(yearAccepted, 'accepted year has explain provenance');
      assert.equal(yearAccepted.tier, 'model_inference', 'not an official tier');
      assert.equal(yearAccepted.sourceType, 'open_model_research');
      assert.equal(yearAccepted.confidence, 60, 'validator confidence kept');
      assert.equal(yearAccepted.model, 'fixture-transcript');
      assert.equal(yearAccepted.fixture, true);
      assert.match(yearAccepted.sourceName, /Fixture transcript \(not live\)/);
      assert.equal(yearAccepted.sourceUrl, 'fixture://galaxy-demo/research-transcript');
      assert.match(yearAccepted.quote, /Leaked on March 14, 2022/);
      assert.ok(yearAccepted.retrievedAt, 'retrieved date kept');
      assert.match(yearAccepted.note, /research candidate accepted by user/);

      // 4. Explain drawer shows research provenance honestly; revert restores old value and keeps the audit line.
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await page.waitForSelector('[data-testid="explain-field-year"]', { timeout: 10000 });
      await page.locator('[data-testid="explain-field-year"]').click();
      await page.waitForSelector('[data-testid="explain-drawer"]');
      assert.equal((await page.locator('[data-testid="explain-field"]').innerText()).trim(), 'year');
      assert.match(await page.locator('[data-testid="explain-value"]').innerText(), /2022/);
      assert.match(await page.locator('[data-testid="explain-tier"]').innerText(), /Tier: model_inference \/ Confidence: 60 \/ 100/);
      assert.match(await page.locator('[data-testid="explain-source"]').innerText(), /Fixture transcript \(not live\) \(open model research\)/);
      assert.match(await page.locator('[data-testid="explain-model"]').innerText(), /Model: fixture-transcript/);
      assert.match(await page.locator('[data-testid="explain-fixture"]').innerText(), /Fixture transcript \(not live\)/);
      assert.match(await page.locator('[data-testid="explain-research"]').innerText(), /not an official source/);
      assert.equal(await page.locator('[data-testid="explain-source-link"]').getAttribute('href'), 'fixture://galaxy-demo/research-transcript');
      assert.match(await page.locator('[data-testid="explain-drawer"]').innerText(), /Retrieved:/);
      await page.locator('[data-testid="explain-revert"]').click();
      await waitFor(async () => (await page.locator('[data-testid="explain-drawer"]').count()) === 0, 'explain drawer closed after revert', 10000);
      assert.equal(app.store.getTrack(targetId).year, null, 'revert restored the old year');
      await page.locator('[data-testid="explain-field-year"]').click();
      await page.waitForSelector('[data-testid="explain-drawer"]');
      assert.match(await page.locator('[data-testid="explain-tier"]').innerText(), /Tier: user/);
      const auditText = await page.locator('[data-testid="explain-reverted-audit"]').innerText();
      assert.match(auditText, /2022/);
      assert.match(auditText, /open_model_research/);
      assert.match(auditText, /tier model_inference/);
      assert.match(auditText, /confidence 60/);
      assert.match(auditText, /model fixture-transcript/);
      assert.match(auditText, /fixture \(not live\)/);
      assert.match(auditText, /reverted by user/);
      const undo = app.store.db.prepare("SELECT * FROM metadata_undo WHERE track_id = ? AND source = 'revert' ORDER BY id DESC LIMIT 1").get(targetId);
      assert.ok(undo, 'revert leaves a journal audit line');
      await page.locator('[data-testid="explain-close"]').click();
      await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click();
      await waitFor(async () => (await page.locator('[data-testid="metadata-dialog"]').count()) === 0, 'track editor closed', 10000);

      // Restore missing fields so the Research button has work to do.
      await postJson(baseUrl, `/api/tracks/${targetId}/provenance/revert`, { field: 'leaked_date' }, 'POST');
      await postJson(baseUrl, `/api/tracks/${targetId}/provenance/revert`, { field: 'release_status' }, 'POST');
      assert.equal(app.store.db.prepare('SELECT leaked_date FROM tracks WHERE id = ?').get(targetId).leaked_date, null);

      // 5. Research button with mock loopback model: running state, job log, lands on review queue.
      researchMock.mode = 'model';
      researchMock.delayMs = 700;
      await postJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' }, 'PATCH');
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await waitFor(async () => !(await page.locator('[data-testid="research-track"]').isDisabled()), 'Research button enabled on ready local lane', 15000);
      assert.match(await page.locator('[data-testid="research-privacy-label"]').innerText(), /loopback endpoint on this PC/);
      assert.match(await page.locator('[data-testid="research-job-log"]').innerText(), /#\d+ done \/ fixture \(not live\) \/ fixture-transcript \/ cost 0 cents/);
      await page.locator('[data-testid="research-track"]').click();
      await page.waitForSelector('[data-testid="research-running"]', { timeout: 5000 });
      assert.match(await page.locator('[data-testid="research-track"]').innerText(), /Researching/);
      assert.equal(await page.locator('[data-testid="research-track"]').isDisabled(), true, 'Research button disabled while running');
      assert.match(await page.locator('[data-testid="research-running"]').innerText(), /Track row is not changed|track row is not changed/i);
      await page.waitForURL(/\/review$/, { timeout: 15000 });
      await page.waitForSelector('[data-testid="review-list"]', { timeout: 15000 });
      await waitFor(async () => {
        const pending = await getJson(baseUrl, '/api/reviews?status=pending');
        return pending.reviews.some((review) => review.trackId === targetId && review.kind === 'research');
      }, 'local mock research landed in the review queue', 15000);
      const localPending = await getJson(baseUrl, '/api/reviews?status=pending');
      const localReview = localPending.reviews.find((review) => review.trackId === targetId && review.kind === 'research');
      assert.equal(localReview.candidates[0].model, 'qwen2.5:7b-instruct');
      assert.equal(localReview.candidates[0].fixture, false, 'mock local model run is not labeled fixture');
      assert.equal(app.store.getTrack(targetId).year, null, 'Research button never applies fields directly');
      await page.locator(`[data-testid="review-reject-${localReview.id}"]`).click();
      await waitFor(async () => (await page.locator(`[data-testid="review-card-${localReview.id}"]`).count()) === 0, 'local mock candidate rejected and cleared', 15000);
      assert.equal(app.store.getTrack(targetId).year, null, 'reject leaves the track as it was');

      // 6. Research returned nothing: plain fact, no fake result.
      researchMock.mode = 'empty';
      researchMock.delayMs = 0;
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await waitFor(async () => !(await page.locator('[data-testid="research-track"]').isDisabled()), 'Research button enabled before empty run', 15000);
      await page.locator('[data-testid="research-track"]').click();
      await page.waitForSelector('[data-testid="research-nothing"]', { timeout: 10000 });
      assert.match(await page.locator('[data-testid="research-nothing"]').innerText(), /Research returned no supported fields\. Nothing was queued\. The track was not changed\./);
      assert.equal(app.store.getTrack(targetId).year, null);
      assert.equal((await getJson(baseUrl, '/api/reviews?status=pending')).reviews.filter((review) => review.trackId === targetId).length, 0, 'empty research queued nothing');

      // 7. Cloud job log shows cost in cents; mock cloud endpoint, no live request.
      researchMock.mode = 'model';
      await postJson(baseUrl, '/api/settings', { researchLane: 'cloud', researchCloudModel: 'qwen/qwen3-8b', researchCloudKey: 'sk-e2e-mock-key', researchTrackCapCents: 10, researchBatchCapCents: 100 }, 'PATCH');
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      await waitFor(async () => !(await page.locator('[data-testid="research-track"]').isDisabled()), 'Research button enabled on mocked cloud lane', 15000);
      assert.match(await page.locator('[data-testid="research-privacy-label"]').innerText(), /Cloud sends only title, artist/);
      await page.locator('[data-testid="research-track"]').click();
      await page.waitForURL(/\/review$/, { timeout: 15000 });
      await waitFor(async () => {
        const pending = await getJson(baseUrl, '/api/reviews?status=pending');
        return pending.reviews.some((review) => review.trackId === targetId && review.kind === 'research');
      }, 'mock cloud research landed in review', 15000);
      const cloudPending = await getJson(baseUrl, '/api/reviews?status=pending');
      const cloudReview = cloudPending.reviews.find((review) => review.trackId === targetId && review.kind === 'research');
      await postJson(baseUrl, `/api/reviews/${cloudReview.id}/reject`, {}, 'POST');
      await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
      const jobLogText = await page.locator('[data-testid="research-job-log"]').innerText();
      assert.match(jobLogText, /cost \d+(\.\d+)? cents \(cloud\)/, 'cloud job log shows cost in cents');
      console.log('  [research turn 2] fixture review accepted/reverted with research provenance and audit line; Research button blocked/ready/running/empty/cloud states verified with mock endpoints only');
    } finally {
      researchMock.mode = 'model';
      researchMock.delayMs = 0;
      app.store.deleteTrack(targetId);
      await postJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: '', researchCloudKeyClear: true }, 'PATCH');
      fs.rmSync(researchDir, { recursive: true, force: true });
    }
  });

  console.log('\nPhase 2c — full-text search with lyrics, likes, smart views, artist view, M3U8, lyrics panel');

  await step('FTS5 search: sidecar lyrics are indexed, lyric phrase matches, highlighted, timed, and badged', async () => {
    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    assert.ok(firstLight, 'First Light exists');
    const trackFile = app.store.getTrackFile(firstLight.id);
    assert.ok(trackFile?.file_path, 'managed file for First Light exists');
    assert.ok(fs.existsSync(trackFile.file_path), `managed file exists on disk: ${trackFile.file_path}`);
    const sidecar = trackFile.file_path.replace(/\.[^./\\]+$/, '.lrc');
    fs.writeFileSync(
      sidecar,
      '[00:00.50]City lights are waking\n[00:02.50]Silver on the water\n[00:05.00]We were only passing through\n[00:08.00]First light, first light\n',
      'utf8',
    );
    const resolved = await postJson(baseUrl, `/api/tracks/${firstLight.id}/lyrics/resolve`, { online: false });
    assert.equal(resolved.hasLyrics, true);
    assert.equal(resolved.source, 'sidecar');
    assert.equal(resolved.synced.length, 4);
    const lyrics = await getJson(baseUrl, `/api/tracks/${firstLight.id}/lyrics`);
    assert.equal(lyrics.source, 'sidecar');
    assert.equal(lyrics.offsetMs, 0);

    await gotoPage(page, baseUrl, '/search');
    const input = page.locator('[data-testid="search-input"]');
    await input.fill('passing through');
    await page.waitForSelector('[data-testid="search-results"]');
    await waitFor(async () => /1 result for “passing through”/.test(await page.locator('[data-testid="search-count"]').innerText()), 'lyric phrase counts one track');
    const hitText = await page.locator('[data-testid="lyrics-hits"]').innerText();
    assert.match(hitText, /First Light/);
    assert.match(hitText, /passing/);
    assert.match(hitText, /through/);
    assert.equal(await page.locator(`[data-testid="lyrics-hit-${firstLight.id}"]`).count(), 1);
    assert.equal(await page.locator(`[data-testid="track-row-${firstLight.id}"] [data-testid="track-lyrics-badge-${firstLight.id}"]`).count(), 1, 'lyrics badge on the track row');
    assert.match(await page.locator('[data-testid="search-timing"]').innerText(), /index time \d+(\.\d+)? ms/);
    // Accents and punctuation are ignored by the index.
    await input.fill('we were only passing thru');
    await page.waitForSelector('[data-testid="search-no-results"]');
  });

  await step('liked tracks, heart button, and smart views', async () => {
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    const likeBtn = page.locator(`[data-testid="track-like-${firstLight.id}"]`);
    await likeBtn.waitFor({ state: 'visible' });
    assert.equal(await likeBtn.getAttribute('aria-pressed'), 'false');
    await likeBtn.click();
    await waitFor(async () => (await likeBtn.getAttribute('aria-pressed')) === 'true', 'heart fills optimistically');
    await waitFor(async () => {
      const current = await getJson(baseUrl, '/api/library');
      return current.tracks.find((track) => track.id === firstLight.id)?.liked === true;
    }, 'like saved to the library');

    // Smart view chips on the Library are read from /api/smart-views.
    const views = (await getJson(baseUrl, '/api/smart-views')).views;
    assert.deepEqual(views.map((view) => view.key), ['liked', 'most-played', 'recently-added', 'lossless', 'unplayed', 'needs-review']);
    assert.deepEqual(views.find((view) => view.key === 'liked').trackIds, [firstLight.id]);
    await page.waitForSelector('[data-testid="smart-view-chips"]');
    await page.locator('[data-testid="smart-view-liked"]').click();
    await page.waitForURL('**/views/liked');
    await page.waitForSelector('[data-testid="smart-view-tracklist"]');
    assert.equal(await page.locator('[data-testid="smart-view-count"]').innerText(), '1 track');
    assert.deepEqual(await rowTitles(page, '[data-testid="smart-view-tracklist"]'), ['First Light']);

    // Unplayed: history was cleared earlier, so every track is unplayed.
    await gotoPage(page, baseUrl, '/views/unplayed');
    await page.waitForSelector('[data-testid="smart-view-tracklist"]');
    assert.equal(await page.locator('[data-testid="smart-view-count"]').innerText(), '13 tracks');

    // Most Played is empty right after clearing history and explains itself.
    await gotoPage(page, baseUrl, '/views/most-played');
    await page.waitForSelector('[data-testid="smart-view-empty"]');
    assert.match(await page.locator('[data-testid="smart-view-empty"]').innerText(), /Most Played is empty/);
  });

  await step('artist view: top tracks, discography, and navigation from search', async () => {
    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    const artist = library.artists.find((entry) => entry.id === firstLight.artistId);
    assert.ok(artist, 'First Light artist exists');
    const artistAlbums = library.albums.filter((album) => album.artistId === artist.id || album.artist === artist.name);

    await gotoPage(page, baseUrl, '/search');
    await page.locator('[data-testid="search-input"]').fill(artist.name);
    await page.waitForSelector('[data-testid="search-artists"]');
    await page.locator(`[data-testid="artist-result-${artist.id}"]`).click();
    await page.waitForURL(`**/artists/${artist.id}`);
    await page.waitForSelector('[data-testid="artist-all-tracks"]');
    assert.equal(await page.locator('[data-testid="page-title"]').innerText(), artist.name);
    assert.ok((await page.locator('[data-testid="artist-top-tracks"] [data-testid^="track-row-"]').count()) >= 1, 'artist shows top tracks');
    assert.ok((await page.locator('[data-testid="artist-all-tracks"] [data-testid^="track-row-"]').count()) >= 1, 'artist lists all tracks');
    if (artistAlbums.length > 0) {
      assert.equal(await page.locator('[data-testid="artist-albums"] [data-testid^="album-card-"]').count(), artistAlbums.length, 'discography lists the artist albums');
    }
  });

  await step('M3U8 export and import: relative paths, metadata comments, imported playlist, and missing-file report', async () => {
    const library = await getJson(baseUrl, '/api/library');
    const playlist = library.playlists.find((entry) => entry.name === 'Ferry finds');
    const nightFerry = library.tracks.find((track) => track.title === 'Night Ferry');
    assert.ok(playlist && nightFerry, 'Ferry finds and Night Ferry exist');

    await gotoPage(page, baseUrl, `/playlists/${playlist.id}`);
    await page.waitForSelector('[data-testid="export-m3u8"]');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-testid="export-m3u8"]').click()]);
    const downloadPath = await download.path();
    const exported = fs.readFileSync(downloadPath, 'utf8');
    assert.match(exported, /^#EXTM3U/);
    assert.match(exported, /#PLAYLIST:Ferry finds/);
    assert.match(exported, /#EXTINF:\d+,.+ - /);
    assert.match(exported, /#GALAXY:track_id=\d+;album=.*;album_artist=.*;year=.*;genre=/);
    const pathLine = exported.split(/\r?\n/).find((line) => /\.(mp3|flac)$/i.test(line));
    assert.ok(pathLine && !path.isAbsolute(pathLine) && !pathLine.includes('\\'), `relative POSIX path expected, got ${pathLine}`);
    assert.match(download.suggestedFilename(), /\.m3u8$/);

    const importText = `${exported.replace('#PLAYLIST:Ferry finds', '#PLAYLIST:Ferry finds copy')}#EXTINF:200,Ghost Artist - Missing Track\nGhost Artist/Nowhere/99 - Missing Track.mp3\n#EXTINF:120,Some Artist - Outside\n/etc/hosts.mp3\n`;
    await gotoPage(page, baseUrl, '/playlists');
    await page.waitForSelector('[data-testid="playlist-grid"]');
    await page.locator('[data-testid="import-m3u8-open"]').click();
    await page.waitForSelector('[data-testid="import-m3u8-dialog"]');
    await page.locator('[data-testid="m3u8-content"]').fill(importText);
    await page.locator('[data-testid="m3u8-name"]').fill('Ferry finds copy');
    await page.locator('[data-testid="m3u8-submit"]').click();
    await page.waitForSelector('[data-testid="m3u8-result"]', { timeout: 10000 });
    const resultText = await page.locator('[data-testid="m3u8-result"]').innerText();
    assert.match(resultText, /Imported 1 of 3 entries into “Ferry finds copy”/, `import result: ${resultText}`);
    assert.equal(await page.locator('[data-testid="m3u8-missing"] li').count(), 2);
    const missingText = await page.locator('[data-testid="m3u8-missing"]').innerText();
    assert.match(missingText, /Ghost Artist\/Nowhere\/99 - Missing Track\.mp3/);
    assert.match(missingText, /No matching track in your library/);
    assert.match(missingText, /\/etc\/hosts\.mp3/);
    assert.match(missingText, /Absolute paths are not used/);

    await page.locator('[data-testid="m3u8-open-playlist"]').click();
    await page.waitForURL(/\/playlists\/\d+$/);
    await page.waitForSelector('[data-testid="playlist-tracklist"]');
    assert.deepEqual(await rowTitles(page, '[data-testid="playlist-tracklist"]'), ['Night Ferry']);
    const after = await getJson(baseUrl, '/api/library');
    const copy = after.playlists.find((entry) => entry.name === 'Ferry finds copy');
    assert.ok(copy, 'imported playlist saved');
    assert.deepEqual(copy.trackIds, [nightFerry.id]);
  });

  await step('lyrics panel: synced lines, active line, click-to-seek, offset, and offline search message', async () => {
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    const afterglow = library.tracks.find((track) => track.title === 'Afterglow');
    await page.locator(`[data-testid="track-play-${firstLight.id}"]`).click();
    await waitFor(async () => (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause', 'First Light playing', 8000);
    await page.locator('[data-testid="open-queue"]').click();
    await page.waitForURL('**/now-playing');
    await page.waitForSelector('[data-testid="lyrics-synced"]');
    assert.equal(await page.locator('[data-testid^="lyric-line-"]').count(), 4);
    const panelText = await page.locator('[data-testid="lyrics-panel"]').innerText();
    assert.match(panelText, /\.lrc file/);
    assert.match(panelText, /We were only passing through/);

    // The active line follows the player clock.
    await waitFor(
      async () =>
        (await page.locator('[data-testid="lyric-line-1"]').getAttribute('aria-current')) === 'true' ||
        (await page.locator('[data-testid="lyric-line-2"]').getAttribute('aria-current')) === 'true',
      'active lyric line advances with playback',
      14000,
    );

    // Clicking a line seeks the player to that timestamp.
    await page.locator('[data-testid="lyric-line-3"]').click();
    await waitFor(async () => parseClock(await page.locator('[data-testid="player-current-time"]').innerText()) >= 7, 'clicking a lyric line seeks the player', 8000);

    // Offset: +500 ms is persisted per track.
    await page.locator('[data-testid="lyrics-offset-plus"]').click();
    await waitFor(async () => (await page.locator('[data-testid="lyrics-offset-value"]').innerText()).trim() === '+500 ms', 'offset shows +500 ms');
    const persisted = await waitFor(async () => {
      const payload = await getJson(baseUrl, `/api/tracks/${firstLight.id}/lyrics`);
      return payload.offsetMs === 500 ? payload : null;
    }, 'offset persisted to the API', 5000);
    assert.equal(persisted.source, 'sidecar');

    // A track with no lyrics shows the empty state; searching online is blocked while offline.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    await page.locator(`[data-testid="track-play-${afterglow.id}"]`).click();
    await waitFor(async () => /Afterglow/.test(await page.locator('[data-testid="player-bar"]').innerText()), 'Afterglow playing', 8000);
    await page.locator('[data-testid="open-queue"]').click();
    await page.waitForURL('**/now-playing');
    await page.waitForSelector('[data-testid="lyrics-empty"]');
    const emptyText = await page.locator('[data-testid="lyrics-empty"]').innerText();
    assert.match(emptyText, /No lyrics found\./);
    assert.match(emptyText, /Add a \.lrc file beside the track or search online\./);
    // Pause first so the short fixture does not end and hand over to the next queue track mid-check.
    if ((await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause') await page.locator('[data-testid="player-toggle"]').click();
    await page.locator('[data-testid="lyrics-search-online"]').click();
    await page.waitForSelector('[data-testid="lyrics-notice"]');
    assert.match(await page.locator('[data-testid="lyrics-notice"]').innerText(), /[Oo]ffline/);
    assert.equal(await page.locator('[data-testid="lyrics-empty"]').count(), 1, 'still no lyrics in offline mode');
  });

  await step('restart persistence: like, lyrics, offset, search index, and imported playlist survive another restart', async () => {
    await app.close();
    app = createGalaxyServer({ dataDir, port: 0, offline: true, researchOptions: { fetchImpl: researchMockFetch } });
    await app.start(0);
    baseUrl = app.url;
    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
    const library = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/library');
      return payload.tracks.length === 13 ? payload : null;
    }, 'library after second restart');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    assert.equal(firstLight.liked, true, 'like persisted');
    const lyrics = await getJson(baseUrl, `/api/tracks/${firstLight.id}/lyrics`);
    assert.equal(lyrics.hasLyrics, true);
    assert.equal(lyrics.source, 'sidecar');
    assert.equal(lyrics.synced.length, 4);
    assert.equal(lyrics.offsetMs, 500);
    const search = await getJson(baseUrl, `/api/search?q=${encodeURIComponent('passing through')}`);
    assert.equal(search.total, 1);
    assert.equal(search.tracks[0].id, firstLight.id);
    const views = (await getJson(baseUrl, '/api/smart-views')).views;
    assert.deepEqual(views.find((view) => view.key === 'liked').trackIds, [firstLight.id]);
    assert.ok(library.playlists.some((entry) => entry.name === 'Ferry finds copy'), 'imported playlist persisted');
    const likeBtn = page.locator(`[data-testid="track-like-${firstLight.id}"]`);
    await likeBtn.waitFor({ state: 'visible' });
    assert.equal(await likeBtn.getAttribute('aria-pressed'), 'true', 'heart is still filled after restart');

    // Searching after the restart still finds the lyric line in the UI.
    await gotoPage(page, baseUrl, '/search');
    await page.locator('[data-testid="search-input"]').fill('passing through');
    await page.waitForSelector('[data-testid="search-results"]');
    await waitFor(async () => /1 result for “passing through”/.test(await page.locator('[data-testid="search-count"]').innerText()), 'lyrics search after restart');
  });

  console.log('\nPhase 2d — player V2: EQ presets, crossfade, ReplayGain, gapless gap, session restore');

  const playerState = () => page.evaluate(() => window.__galaxyPlayer.getState());
  const audioDebug = () => page.evaluate(() => window.__galaxyAudio());

  await step('WebAudio engine, 10-band EQ presets, user preset save and delete, curve, and limiter', async () => {
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const library = await getJson(baseUrl, '/api/library');
    const afterglow = library.tracks.find((track) => track.title === 'Afterglow');
    assert.ok(afterglow && typeof afterglow.replayGainTrackDb === 'number', 'Afterglow has a ReplayGain estimate');
    await page.locator(`[data-testid="track-play-${afterglow.id}"]`).click();
    await waitFor(async () => (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause', 'Afterglow playing', 8000);
    const dbg = await audioDebug();
    assert.equal(dbg.mode, 'webaudio', 'WebAudio graph is active');
    assert.equal(dbg.limiter, true, 'soft limiter node is in the graph');
    assert.equal(dbg.bands.length, 10);
    assert.ok(dbg.bands.every((gain) => gain === 0), 'flat bands at start');
    assert.equal((await playerState()).engineMode, 'webaudio');

    await page.locator('[data-testid="open-queue"]').click();
    await page.waitForURL('**/now-playing');
    await page.waitForSelector('[data-testid="eq-panel"]');
    const flatCurve = await page.locator('[data-testid="eq-curve"] path').getAttribute('d');

    // Built-in Bass preset: curve, bands, preamp, and the audio graph change together.
    await page.locator('[data-testid="eq-preset-bass"]').click();
    await waitFor(async () => (await playerState()).eq.presetName === 'Bass', 'Bass preset active');
    const stateAfterBass = await playerState();
    assert.deepEqual(stateAfterBass.eq.bands, [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0]);
    assert.equal(stateAfterBass.eq.preampDb, -2);
    const bassGraph = await audioDebug();
    assert.deepEqual(bassGraph.bands, [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0]);
    const bassCurve = await page.locator('[data-testid="eq-curve"] path').getAttribute('d');
    assert.notEqual(bassCurve, flatCurve, 'frequency response curve changes with the preset');
    const bassApi = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/player');
      return payload.eq.presetName === 'Bass' ? payload : null;
    }, 'Bass preset saved to the server');
    assert.equal(bassApi.eq.preampDb, -2);

    // Save the current curve as a user preset.
    await page.locator('[data-testid="eq-preset-name"]').fill('Night drive');
    await page.locator('[data-testid="eq-save-preset"]').click();
    await page.waitForSelector('[data-testid="eq-preset-night-drive"]');
    await waitFor(async () => (await playerState()).eq.presetName === 'Night drive', 'user preset applied');
    const saved = await getJson(baseUrl, '/api/player');
    const nightPreset = saved.eq.presets.find((preset) => preset.name === 'Night drive');
    assert.ok(nightPreset && nightPreset.isBuiltin === false, 'user preset saved');
    assert.deepEqual(nightPreset.bands, [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0]);

    // Move the 1 kHz band with the keyboard: the preset becomes Custom and autosaves.
    const band1k = page.locator('[data-testid="eq-band-1000-thumb"]');
    await band1k.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await waitFor(async () => (await playerState()).eq.bands[5] === 1, '1 kHz band moved to +1 dB');
    assert.equal((await playerState()).eq.presetName, 'Custom');
    const customApi = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/player');
      return payload.eq.presetName === 'Custom' && payload.eq.bands[5] === 1 ? payload : null;
    }, 'custom EQ curve saved to the server');
    assert.equal(customApi.eq.bands[5], 1);
    assert.equal((await audioDebug()).bands[5], 1, 'audio graph follows the band change');

    // Save a second user preset from the Custom curve, then delete it through the UI.
    await page.locator('[data-testid="eq-preset-name"]').fill('Quick curve');
    await page.locator('[data-testid="eq-save-preset"]').click();
    await waitFor(async () => (await playerState()).eq.presetName === 'Quick curve', 'second user preset applied');
    const quick = (await getJson(baseUrl, '/api/player')).eq.presets.find((preset) => preset.name === 'Quick curve');
    assert.ok(quick && quick.bands[5] === 1, 'second user preset saved with the custom band');
    await page.locator('[data-testid="eq-delete-preset"]').click();
    await waitFor(async () => (await playerState()).eq.presetName === 'Flat', 'deleting the active user preset resets to Flat');
    await waitFor(async () => (await page.locator('[data-testid="eq-preset-quick-curve"]').count()) === 0, 'deleted preset chip removed');

    // Built-in preset delete through the API is refused.
    const presetsNow = (await getJson(baseUrl, '/api/player')).eq.presets;
    const flat = presetsNow.find((preset) => preset.name === 'Flat');
    const denied = await fetch(`${baseUrl}/api/player/eq/presets/${flat.id}`, { method: 'DELETE' });
    assert.equal(denied.status, 400, 'built-in preset delete is refused');

    // Leave Bass active and paused for the next checks.
    await page.locator('[data-testid="eq-preset-bass"]').click();
    await waitFor(async () => (await playerState()).eq.presetName === 'Bass', 'Bass active again');
    await waitFor(async () => (await getJson(baseUrl, '/api/player')).eq.presetName === 'Bass', 'Bass saved again');
    if ((await playerState()).isPlaying) {
      await page.locator('[data-testid="now-playing-toggle"]').click();
      await waitFor(async () => !(await playerState()).isPlaying, 'paused after EQ checks', 5000);
    }
  });

  await step('crossfade (equal-power), ReplayGain track mode, skip during crossfade, and measured gapless gap', async () => {
    // Make sure the restored/current track is playing before the timing checks.
    if (!(await playerState()).isPlaying) {
      await page.locator('[data-testid="now-playing-toggle"]').click();
      await waitFor(async () => (await playerState()).isPlaying, 'playback resumed for player checks', 8000);
    }

    // Crossfade slider: 0 → 2.0 s with four 0.5 s steps.
    const fadeThumb = page.locator('[data-testid="crossfade-slider-thumb"]');
    await fadeThumb.scrollIntoViewIfNeeded();
    await fadeThumb.focus();
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
    await waitFor(async () => (await playerState()).crossfadeSec === 2, 'crossfade set to 2 s');
    assert.match(await page.locator('[data-testid="crossfade-value"]').innerText(), /2\.0 s/);
    const fadeApi = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/player');
      return payload.crossfadeSec === 2 ? payload : null;
    }, 'crossfade saved to the server');
    assert.equal(fadeApi.crossfadeSec, 2);

    // ReplayGain: Track mode applies the stored gain to the playing slot.
    await page.locator('[data-testid="replaygain-track"]').click();
    await waitFor(async () => (await playerState()).replayGainMode === 'track', 'ReplayGain track mode active');
    const library = await getJson(baseUrl, '/api/library');
    const rgState = await playerState();
    const currentTrack = library.tracks.find((track) => track.id === rgState.currentTrackId);
    assert.ok(currentTrack && typeof currentTrack.replayGainTrackDb === 'number', 'current track has a ReplayGain value');
    assert.ok(Math.abs(rgState.activeReplayGainDb - currentTrack.replayGainTrackDb) < 0.01, 'active gain matches the stored estimate');
    const expectedLinear = 10 ** (Math.max(-12, Math.min(12, currentTrack.replayGainTrackDb)) / 20);
    const rgDebug = await audioDebug();
    assert.ok(
      rgDebug.replayGains.some((gain) => Math.abs(gain - expectedLinear) < 0.001),
      `slot gain ${JSON.stringify(rgDebug.replayGains)} matches ${expectedLinear}`,
    );
    assert.match(await page.locator('[data-testid="replaygain-applied"]').innerText(), /Applied/);
    const rgApi = await waitFor(async () => {
      const payload = await getJson(baseUrl, '/api/player');
      return payload.replayGainMode === 'track' ? payload : null;
    }, 'ReplayGain mode saved to the server');
    assert.equal(rgApi.replayGainMode, 'track');

    // Crossfade in action: seek near the end and sample the equal-power gains.
    const before = await playerState();
    const startIndex = before.queueIndex;
    await page.evaluate(() => {
      const s = window.__galaxyPlayer.getState();
      s.seek(Math.max(0, s.durationMs - 2600));
    });
    const samples = [];
    const fadeDeadline = Date.now() + 12000;
    let sawFade = false;
    while (Date.now() < fadeDeadline) {
      const snap = await playerState();
      if (snap.fadeGains) {
        sawFade = true;
        samples.push({ ...snap.fadeGains, index: snap.queueIndex, playing: snap.isPlaying });
      } else if (sawFade) {
        break;
      }
      await page.waitForTimeout(60);
    }
    assert.ok(sawFade && samples.length >= 3, `crossfade produced samples (${samples.length})`);
    for (const sample of samples) {
      assert.ok(
        Math.abs(sample.out * sample.out + sample.in * sample.in - 1) < 0.03,
        `equal power at progress ${sample.progress}: out=${sample.out} in=${sample.in}`,
      );
      assert.ok(sample.playing, 'playback stays active during the fade');
    }
    assert.ok(samples[samples.length - 1].in >= samples[0].in, 'incoming gain rises during the fade');
    const afterFade = await waitFor(async () => {
      const snap = await playerState();
      return !snap.fadeGains && snap.lastTransition?.mode === 'crossfade' && snap.isPlaying ? snap : null;
    }, 'crossfade finished and next track is playing', 8000);
    assert.equal(afterFade.queueIndex, startIndex + 1, 'queue advanced to the next track');
    assert.notEqual(afterFade.currentTrackId, before.currentTrackId);
    assert.ok(afterFade.currentTimeMs < 6000, 'incoming track is near its start');
    console.log(
      `  [measured] crossfade: ${samples.length} samples over ${Math.round(samples[samples.length - 1].progress * 2000)} ms, equal-power error <= ${Math.max(
        ...samples.map((sample) => Math.abs(sample.out * sample.out + sample.in * sample.in - 1)),
      ).toFixed(4)}`,
    );

    // Start another fade, then press Ctrl+→ (next) in the middle of it: the fade is cancelled and the next track plays.
    await page.locator('[data-testid="now-playing-title"]').click();
    const beforeSkip = await playerState();
    const skipStartIndex = beforeSkip.queueIndex;
    await page.evaluate(() => {
      const s = window.__galaxyPlayer.getState();
      s.seek(Math.max(0, s.durationMs - 2600));
    });
    await waitFor(async () => Boolean((await playerState()).fadeGains), 'second crossfade started', 10000);
    const lastTransitionBeforeSkip = (await playerState()).lastTransition?.at ?? null;
    await page.keyboard.press('Control+ArrowRight');
    // startCrossfade already points queueIndex at the incoming track, so one more Next lands two entries ahead.
    const afterSkip = await waitFor(async () => {
      const snap = await playerState();
      return !snap.fadeGains && snap.isPlaying && snap.queueIndex === skipStartIndex + 2 ? snap : null;
    }, 'next during crossfade jumps to the following track', 8000);
    assert.equal(afterSkip.lastTransition?.at ?? null, lastTransitionBeforeSkip, 'skipped fade is not recorded as a completed crossfade');
    assert.notEqual(afterSkip.currentTrackId, beforeSkip.currentTrackId);

    // Gapless: back to 0 s crossfade, then let the track run to its end.
    await fadeThumb.focus();
    await page.keyboard.press('Home');
    await waitFor(async () => (await playerState()).crossfadeSec === 0, 'crossfade back to 0 s');
    await waitFor(async () => (await getJson(baseUrl, '/api/player')).crossfadeSec === 0, '0 s crossfade saved');
    await page.waitForTimeout(900);
    const beforeGapless = await playerState();
    const gaplessFrom = beforeGapless.queueIndex;
    await page.evaluate(() => {
      const s = window.__galaxyPlayer.getState();
      s.seek(Math.max(0, s.durationMs - 1600));
    });
    const gapless = await waitFor(async () => {
      const snap = await playerState();
      return snap.queueIndex === gaplessFrom + 1 && snap.lastTransition?.mode === 'gapless' && snap.isPlaying ? snap : null;
    }, 'gapless handoff at the track boundary', 10000);
    const gapMs = gapless.lastGapMs;
    assert.ok(typeof gapMs === 'number' && Number.isFinite(gapMs), 'gap was measured');
    assert.ok(gapMs >= 0 && gapMs < 400, `gapless event gap ${gapMs} ms should be small`);
    assert.equal(gapless.lastTransition.fromTrackId, beforeGapless.currentTrackId);
    assert.equal(gapless.lastTransition.toTrackId, gapless.currentTrackId);
    console.log(`  [measured] gapless gap: ${gapMs} ms between ended and playing events (headless Chrome, WebAudio graph, crossfade 0)`);
  });

  await step('player preferences and session restore survive a server restart', async () => {
    const fadeThumb = page.locator('[data-testid="crossfade-slider-thumb"]');
    await fadeThumb.scrollIntoViewIfNeeded();
    await fadeThumb.focus();
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
    await waitFor(async () => (await playerState()).crossfadeSec === 2, 'crossfade set back to 2 s');
    await waitFor(async () => (await getJson(baseUrl, '/api/player')).crossfadeSec === 2, '2 s crossfade saved');

    // Pause via the player strip and remember where we stopped.
    if ((await playerState()).isPlaying) {
      await page.locator('[data-testid="player-toggle"]').click();
      await waitFor(async () => !(await playerState()).isPlaying, 'paused before restart', 5000);
    }
    await page.waitForTimeout(900);
    const saved = await playerState();
    assert.ok(saved.currentTrackId != null && saved.currentTimeMs > 0, 'a position is saved');
    const apiBefore = await getJson(baseUrl, '/api/player');
    assert.equal(apiBefore.eq.presetName, 'Bass');
    assert.equal(apiBefore.crossfadeSec, 2);
    assert.equal(apiBefore.replayGainMode, 'track');
    assert.ok(apiBefore.eq.presets.some((preset) => preset.name === 'Night drive' && !preset.isBuiltin), 'user preset stored');

    // Restart on a DIFFERENT port, so the browser gets a new origin and an empty localStorage.
    // The queue and position must come back from SQLite, not from the local browser cache.
    const oldPort = new URL(baseUrl).port;
    await app.close();
    app = createGalaxyServer({ dataDir, port: 0, offline: true, researchOptions: { fetchImpl: researchMockFetch } });
    await app.start(0);
    baseUrl = app.url;
    const newPort = new URL(baseUrl).port;
    assert.notEqual(newPort, oldPort, 'server restarted on a different port (new browser origin)');
    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
    const restored = await waitFor(async () => {
      const snap = await playerState();
      return snap.currentTrackId === saved.currentTrackId && !snap.isPlaying ? snap : null;
    }, 'session restored paused on the same track from SQLite after an origin change', 10000);
    assert.equal(restored.queueIndex, saved.queueIndex, 'queue index restored');
    assert.deepEqual(restored.queue, saved.queue, 'queue restored');
    assert.equal(restored.shuffle, saved.shuffle);
    assert.equal(restored.repeatMode, saved.repeatMode);
    assert.equal(restored.volume, saved.volume);
    assert.ok(
      Math.abs(restored.currentTimeMs - saved.currentTimeMs) < 2500,
      `resume position ${restored.currentTimeMs} ms close to saved ${saved.currentTimeMs} ms`,
    );
    // The local cache is only a fast cache: poison it with a wrong queue and position, reload,
    // and SQLite must win again.
    await page.evaluate(() => {
      localStorage.setItem(
        'galaxy-player-v1',
        JSON.stringify({ state: { queue: [999999], queueIndex: 0, currentTrackId: 999999, volume: 0.1, muted: true, shuffle: true, repeatMode: 'one' }, version: 0 }),
      );
      localStorage.setItem('galaxy-player-resume-v1', JSON.stringify({ trackId: 999999, positionMs: 123456 }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
    const fromDb = await waitFor(async () => {
      const snap = await playerState();
      return snap.currentTrackId === saved.currentTrackId && !snap.isPlaying ? snap : null;
    }, 'stale local cache ignored; SQLite session wins after reload', 10000);
    assert.deepEqual(fromDb.queue, saved.queue, 'queue from SQLite, not the local cache');
    assert.equal(fromDb.queueIndex, saved.queueIndex);
    assert.equal(fromDb.shuffle, saved.shuffle);
    assert.equal(fromDb.repeatMode, saved.repeatMode);
    assert.equal(fromDb.volume, saved.volume);
    assert.ok(Math.abs(fromDb.currentTimeMs - saved.currentTimeMs) < 2500, 'position from SQLite, not the local cache');


    const apiAfter = await getJson(baseUrl, '/api/player');
    assert.equal(apiAfter.session.currentTrackId, saved.currentTrackId, 'player API returns the SQLite session');
    assert.deepEqual(apiAfter.session.queue, saved.queue);
    assert.ok(Math.abs(apiAfter.session.positionMs - saved.currentTimeMs) < 1500, 'SQLite position matches the saved position');
    assert.equal(apiAfter.eq.presetName, 'Bass');
    assert.deepEqual(apiAfter.eq.bands, [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0]);
    assert.equal(apiAfter.crossfadeSec, 2);
    assert.equal(apiAfter.replayGainMode, 'track');
    assert.ok(apiAfter.eq.presets.some((preset) => preset.name === 'Night drive' && !preset.isBuiltin), 'user preset survived restart');

    // UI after restart reflects the saved settings.
    await gotoPage(page, baseUrl, '/now-playing');
    await page.waitForSelector('[data-testid="eq-panel"]');
    await waitFor(async () => (await page.locator('[data-testid="eq-preset-bass"]').getAttribute('aria-pressed')) === 'true', 'Bass chip active after restart', 8000);
    assert.equal(await page.locator('[data-testid="eq-preset-night-drive"]').count(), 1, 'user preset chip present after restart');
    assert.match(await page.locator('[data-testid="crossfade-value"]').innerText(), /2\.0 s/);
    assert.equal(await page.locator('[data-testid="replaygain-track"]').getAttribute('aria-pressed'), 'true');
    const dbg = await audioDebug();
    assert.deepEqual(dbg.bands, [5, 4.5, 3, 1, 0, 0, 0, 0, 0, 0], 'EQ applied to the audio graph after restart');

    // Clean up the user preset for later checks.
    await page.locator('[data-testid="eq-preset-night-drive"]').click();
    await waitFor(async () => (await page.locator('[data-testid="eq-delete-preset"]').count()) === 1, 'user preset selected');
    await page.locator('[data-testid="eq-delete-preset"]').click();
    await waitFor(async () => (await page.locator('[data-testid="eq-preset-night-drive"]').count()) === 0, 'user preset deleted');
  });

  console.log('\nPhase 2e — markdown vault and MCP server');

  await step('markdown vault: generate, guarded two-way edit, hash loop prevention, tamper rejection, and orphan report', async () => {
    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    assert.ok(firstLight, 'First Light is in the library');
    await gotoPage(page, baseUrl, '/settings');
    await page.waitForSelector('[data-testid="mcp-settings"]', { timeout: 10000 });
    await page.locator('[data-testid="mcp-settings"]').scrollIntoViewIfNeeded();
    const status = await getJson(baseUrl, '/api/mcp/status');
    assert.equal(status.http.running, true, 'MCP HTTP loopback is running');
    assert.match(status.http.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.ok(status.token.length >= 32, 'MCP token was generated');
    assert.match(await page.locator('[data-testid="mcp-http-status"]').innerText(), /Listening on http:\/\/127\.0\.0\.1:\d+\/mcp/);
    assert.match(await page.locator('[data-testid="mcp-vault-dir"]').innerText(), /Vault$/);
    // Token is masked by default; Reveal shows it, Hide masks it again.
    const maskedToken = (await page.locator('[data-testid="mcp-token"]').innerText()).trim();
    assert.notEqual(maskedToken, status.token, 'MCP token is masked by default');
    assert.ok(!maskedToken.includes(status.token.slice(0, 8)), 'masked token shows no part of the token');
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false');
    await page.locator('[data-testid="mcp-reveal-token"]').click();
    assert.equal((await page.locator('[data-testid="mcp-token"]').innerText()).trim(), status.token, 'Reveal token shows the token');
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'true');
    await page.locator('[data-testid="mcp-reveal-token"]').click();
    assert.notEqual((await page.locator('[data-testid="mcp-token"]').innerText()).trim(), status.token, 'Hide token masks it again');
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false');

    // Generate one-way from the database through the Settings button.
    await page.locator('[data-testid="vault-generate"]').click();
    await waitFor(async () => /Vault generated: 13 notes, 13 written, 0 unchanged, 0 backups, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'vault generated from the UI', 10000);
    await waitFor(async () => /13 notes for 13 tracks/.test(await page.locator('[data-testid="vault-summary"]').innerText()), 'vault summary shows 13 notes', 8000);
    const note = await getJson(baseUrl, `/api/vault/notes/${firstLight.id}`);
    assert.equal(note.generated, true);
    assert.ok(fs.existsSync(note.path), 'vault note file exists on disk');
    assert.match(note.markdown, new RegExp(`^track_id: ${firstLight.id}$`, 'm'));
    assert.match(note.markdown, /^file_path: "/m);
    assert.match(note.markdown, /^ai_tags: \[\]$/m);
    assert.match(note.markdown, /## AI Notes/);
    assert.match(note.markdown, /## Listening Stats/);
    const mdCount = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? mdCount(path.join(dir, entry.name)) : entry.name.endsWith('.md') ? 1 : 0), 0);
    assert.equal(mdCount(status.vaultDir), 13, '13 markdown notes under the vault folder');

    // External edit to AI Notes and ai_tags is applied; canonical note and hash are rewritten.
    const edited = note.markdown
      .replace('ai_tags: []', 'ai_tags: ["e2e-tag"]')
      .replace('## AI Notes\n\n## Listening Stats', '## AI Notes\n\nEdited in a text editor.\n\n## Listening Stats');
    fs.writeFileSync(note.path, edited, 'utf8');
    await page.locator('[data-testid="vault-sync"]').click();
    await waitFor(async () => /Sync: 13 scanned, 1 applied, 12 unchanged, 0 rejected, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'vault sync applied the external edit', 10000);
    const afterEdit = await getJson(baseUrl, `/api/vault/notes/${firstLight.id}`);
    assert.match(afterEdit.markdown, /^ai_tags: \["e2e-tag"\]$/m);
    assert.match(afterEdit.markdown, /Edited in a text editor\./);
    assert.equal(afterEdit.markdown, fs.readFileSync(note.path, 'utf8'), 'canonical note written back');

    // Sync again: the stored hash makes it a no-op, so the edit cannot loop.
    await page.locator('[data-testid="vault-sync"]').click();
    await waitFor(async () => /Sync: 13 scanned, 0 applied, 13 unchanged, 0 rejected, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'second sync is a no-op (hash loop guard)', 10000);
    const auditAfterLoop = await getJson(baseUrl, '/api/mcp/audit?limit=100');
    assert.equal(auditAfterLoop.entries.filter((entry) => entry.tool === 'vault_sync' && entry.result.includes('applied ai_tags')).length, 1, 'external edit applied exactly once');

    // Tamper with the read-only file_path: rejected, file left as written, database untouched.
    const tampered = afterEdit.markdown.replace(/^file_path: .*$/m, 'file_path: "Elsewhere/moved.mp3"');
    fs.writeFileSync(note.path, tampered, 'utf8');
    await page.locator('[data-testid="vault-sync"]').click();
    await waitFor(async () => /Sync: 13 scanned, 0 applied, 12 unchanged, 1 rejected, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'tampered note rejected', 10000);
    assert.equal(fs.readFileSync(note.path, 'utf8'), tampered, 'tampered note left for the user');
    const tamperAudit = await getJson(baseUrl, '/api/mcp/audit?limit=100');
    assert.ok(tamperAudit.entries.some((entry) => entry.tool === 'vault_sync' && entry.status === 'rejected' && /tamper/i.test(entry.result)), 'tamper rejection logged');

    // Regenerate restores the canonical note and backs up the tampered file first.
    await page.locator('[data-testid="vault-generate"]').click();
    await waitFor(async () => /Vault generated: 13 notes, 1 written, 12 unchanged, 1 backups, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'vault generate restored the canonical note with a backup', 10000);
    assert.equal(fs.readFileSync(note.path, 'utf8'), afterEdit.markdown, 'canonical note restored');

    // Orphan note: reported, never deleted.
    const orphanDir = path.join(status.vaultDir, 'Artists', 'Ghost', 'Unknown');
    fs.mkdirSync(orphanDir, { recursive: true });
    const orphanPath = path.join(orphanDir, 'ghost.md');
    fs.writeFileSync(orphanPath, '---\ntrack_id: 999999\nfile_path: "x.mp3"\n---\n# Ghost\n', 'utf8');
    await page.locator('[data-testid="vault-generate"]').click();
    await waitFor(async () => /1 orphans\. Orphans: Artists\/Ghost\/Unknown\/ghost\.md/.test(await page.locator('[data-testid="vault-report"]').innerText()), 'orphan note reported', 10000);
    assert.ok(fs.existsSync(orphanPath), 'orphan note not deleted');
    fs.unlinkSync(orphanPath);
    fs.rmSync(orphanDir, { recursive: true, force: true });
    await page.locator('[data-testid="vault-generate"]').click();
    await waitFor(async () => /13 notes, 0 written, 13 unchanged, 0 backups, 0 orphans\./.test(await page.locator('[data-testid="vault-report"]').innerText()), 'vault clean again', 10000);
    console.log(`  [measured] vault: 13 notes generated at ${path.relative(ROOT, status.vaultDir)}; guarded edit applied once; 2 tamper attempts rejected; orphan reported; sample first line: ${note.markdown.split('\n')[0]}`);
  });

  await step('MCP: stdio JSON-RPC transcript, HTTP loopback auth denied/allowed, permission denied, write with rollback, playback command, audit log', async () => {
    const status = await getJson(baseUrl, '/api/mcp/status');
    const httpUrl = status.http.url;
    const token = status.token;
    const mcpRequest = async (message, tokenValue = token) => {
      const response = await fetch(httpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}) },
        body: JSON.stringify(message),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const toolResult = (payload) => {
      const result = payload?.body?.result;
      assert.ok(result, `expected a tool result, got ${JSON.stringify(payload)}`);
      const text = result.content?.[0]?.text ?? '';
      return { isError: Boolean(result.isError), text, json: result.isError ? null : JSON.parse(text) };
    };

    // HTTP loopback auth: refused without a token, accepted with the local token.
    assert.equal((await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null)).status, 401, 'MCP HTTP rejects requests without a token');
    assert.equal((await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'wrong-token')).status, 401, 'MCP HTTP rejects a wrong token');
    const init = await mcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.status, 200);
    assert.equal(init.body.result.serverInfo.name, 'galaxy-music-library');
    const listed = await mcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = listed.body.result.tools.map((tool) => tool.name).sort();
    assert.equal(toolNames.length, 16);
    for (const name of ['search_library', 'get_listening_history', 'get_track_markdown', 'update_track_markdown', 'update_track_metadata', 'batch_update_metadata', 'manage_playlist', 'control_playback', 'set_equalizer', 'get_now_playing', 'import_inbox_scan', 'enrich_track', 'research_track', 'explain_metadata', 'quality_report', 'upgrade_candidates']) {
      assert.ok(toolNames.includes(name), `tools/list has ${name}`);
    }
    for (const name of ['enrich_track', 'research_track', 'explain_metadata', 'quality_report', 'upgrade_candidates']) {
      const def = listed.body.result.tools.find((tool) => tool.name === name);
      assert.equal(def.inputSchema.additionalProperties, false, `${name} has a strict input schema`);
    }
    const resources = await mcpRequest({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    assert.deepEqual(
      resources.body.result.resources.map((resource) => resource.uri).sort(),
      ['music://library/summary', 'music://player/now-playing', 'music://playlists', 'music://stats/summary', 'music://vault/{track_id}'],
    );

    const library = await getJson(baseUrl, '/api/library');
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    const afterglow = library.tracks.find((track) => track.title === 'Afterglow');
    const originalGenre = firstLight.genre;

    // Slice 4 turn 3 MCP tools: read-only explain and quality report work with the local token.
    const explainTool = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 100, method: 'tools/call', params: { name: 'explain_metadata', arguments: { track_id: firstLight.id } } }));
    assert.equal(explainTool.isError, false);
    assert.equal(explainTool.json.track_id, firstLight.id);
    assert.notEqual(explainTool.json.field_found, undefined);
    const qualityTool = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'quality_report', arguments: { scope: 'library' } } }));
    assert.equal(qualityTool.isError, false);
    assert.equal(qualityTool.json.scope, 'library');
    assert.match(qualityTool.json.note, /evidence, not a verdict/);
    const upgradeTool = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'upgrade_candidates', arguments: {} } }));
    assert.equal(upgradeTool.isError, false);
    assert.ok(upgradeTool.json.candidate_count >= 0);
    const missingScopeTool = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 103, method: 'tools/call', params: { name: 'quality_report', arguments: {} } }));
    assert.equal(missingScopeTool.isError, true);
    assert.match(missingScopeTool.text, /Missing required argument: scope/);

    // Write tools are denied while the Settings toggle is off.
    const deniedWrite = toolResult(
      await mcpRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'update_track_metadata', arguments: { track_id: firstLight.id, fields: { genre: 'E2E Genre' } } } }),
    );
    assert.equal(deniedWrite.isError, true);
    assert.match(deniedWrite.text, /Permission denied: write tools are off/);
    assert.equal((await getJson(baseUrl, '/api/library')).tracks.find((track) => track.id === firstLight.id).genre, originalGenre, 'denied write changed nothing');

    // Enable write tools in the UI, then write with MCP and roll back through the undo journal.
    await page.locator('[data-testid="mcp-settings"]').scrollIntoViewIfNeeded();
    await page.locator('[data-testid="mcp-write-toggle"]').click();
    await waitFor(async () => (await getJson(baseUrl, '/api/settings')).mcpWriteEnabled === true, 'write tools enabled in Settings');
    const written = toolResult(
      await mcpRequest({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'update_track_metadata', arguments: { track_id: firstLight.id, fields: { genre: 'E2E Genre', year: 1999 } } },
      }),
    );
    assert.equal(written.isError, false);
    assert.equal(written.json.changed, true);
    assert.match(written.json.batch_id, /^mb-/);
    assert.equal((await getJson(baseUrl, '/api/library')).tracks.find((track) => track.id === firstLight.id).genre, 'E2E Genre');
    const rollback = await fetch(`${baseUrl}/api/metadata/batches/${written.json.batch_id}/rollback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rollback.status, 200);
    assert.equal((await getJson(baseUrl, '/api/library')).tracks.find((track) => track.id === firstLight.id).genre, originalGenre, 'rollback restored the genre');

    // Vault note write via MCP: editable fields apply; changing file_path is rejected.
    const currentNote = await getJson(baseUrl, `/api/vault/notes/${firstLight.id}`);
    const tamperWrite = toolResult(
      await mcpRequest({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'update_track_markdown', arguments: { track_id: firstLight.id, markdown_content: currentNote.markdown.replace(/^file_path: .*$/m, 'file_path: "Elsewhere/x.mp3"') } },
      }),
    );
    assert.equal(tamperWrite.isError, true);
    assert.match(tamperWrite.text, /file_path is read-only/);
    const mcpNoteEdit = currentNote.markdown
      .replace(/^ai_tags: .*$/m, 'ai_tags: ["e2e-tag", "mcp"]')
      .replace(/(## AI Notes\n\n)([\s\S]*?)(\n\n## Listening Stats)/, '$1Written through MCP e2e.$3');
    const noteWrite = toolResult(
      await mcpRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'update_track_markdown', arguments: { track_id: firstLight.id, markdown_content: mcpNoteEdit } } }),
    );
    assert.equal(noteWrite.isError, false);
    assert.equal(noteWrite.json.changed, true);
    const canonicalNote = await getJson(baseUrl, `/api/vault/notes/${firstLight.id}`);
    assert.match(canonicalNote.markdown, /^ai_tags: \["e2e-tag", "mcp"\]$/m);
    assert.match(canonicalNote.markdown, /Written through MCP e2e\./);

    // Playlist management through MCP.
    const playlistCreate = toolResult(
      await mcpRequest({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'manage_playlist', arguments: { action: 'create', playlist_name: 'MCP e2e mix', track_ids: [firstLight.id, afterglow.id] } } }),
    );
    assert.equal(playlistCreate.isError, false);
    const playlistId = playlistCreate.json.playlist.id;
    assert.equal(playlistCreate.json.added, 2);
    assert.ok((await getJson(baseUrl, '/api/library')).playlists.some((playlist) => playlist.name === 'MCP e2e mix'));
    const playlistDelete = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'manage_playlist', arguments: { action: 'delete', playlist_id: playlistId } } }));
    assert.equal(playlistDelete.json.deleted, true);
    assert.equal((await getJson(baseUrl, '/api/library')).playlists.some((playlist) => playlist.name === 'MCP e2e mix'), false);

    // Playback control is denied while its toggle is off, then runs in the open window.
    const deniedPlayback = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'play', track_id: firstLight.id } } }));
    assert.equal(deniedPlayback.isError, true);
    assert.match(deniedPlayback.text, /Permission denied: playback control is off/);
    await page.locator('[data-testid="mcp-playback-toggle"]').click();
    await waitFor(async () => (await getJson(baseUrl, '/api/settings')).mcpPlaybackEnabled === true, 'playback control enabled in Settings');
    const play = await mcpRequest({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'play', track_id: firstLight.id, queue_track_ids: [firstLight.id, afterglow.id] } } });
    const playData = toolResult(play);
    assert.equal(playData.isError, false, playData.text);
    assert.equal(playData.json.result.playing, true);
    await waitFor(async () => {
      const snap = await playerState();
      return snap.currentTrackId === firstLight.id && snap.isPlaying && snap.queue.length === 2 && snap.queue[1] === afterglow.id;
    }, 'MCP play command starts the track in the open window', 8000);
    const pause = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'pause' } } }));
    assert.equal(pause.isError, false, pause.text);
    await waitFor(async () => !(await playerState()).isPlaying, 'MCP pause command stops playback', 5000);

    // Equalizer via MCP: preset, then custom bands and preamp, both reflected in SQLite.
    const eqPreset = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preset_name: 'Treble' } } }));
    assert.equal(eqPreset.isError, false, eqPreset.text);
    await waitFor(async () => (await playerState()).eq.presetName === 'Treble', 'MCP set_equalizer preset applied in the window');
    await waitFor(async () => (await getJson(baseUrl, '/api/player')).eq.presetName === 'Treble', 'MCP EQ preset saved to SQLite', 5000);
    const eqCustom = toolResult(
      await mcpRequest({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preamp_db: -1, bands_10: [1, 0, 0, 0, 0, 0, 0, 0, 0, 2] } } }),
    );
    assert.equal(eqCustom.isError, false, eqCustom.text);
    await waitFor(async () => {
      const eq = (await playerState()).eq;
      return eq.presetName === 'Custom' && eq.preampDb === -1 && eq.bands[0] === 1 && eq.bands[9] === 2;
    }, 'MCP set_equalizer bands applied in the window', 5000);
    await waitFor(async () => {
      const eq = (await getJson(baseUrl, '/api/player')).eq;
      return eq.presetName === 'Custom' && eq.preampDb === -1 && eq.bands[0] === 1 && eq.bands[9] === 2;
    }, 'MCP EQ bands saved to SQLite', 5000);
    const eqRestore = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preset_name: 'Bass' } } }));
    assert.equal(eqRestore.isError, false);
    await waitFor(async () => (await getJson(baseUrl, '/api/player')).eq.presetName === 'Bass', 'Bass preset restored');

    // Live now-playing through MCP sees the open window.
    const liveNow = toolResult(await mcpRequest({ jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'get_now_playing', arguments: {} } }));
    assert.equal(liveNow.isError, false);
    assert.equal(liveNow.json.app_running, true, 'get_now_playing reads the live window');
    assert.equal(liveNow.json.current_track_id, firstLight.id);

    // Standalone stdio JSON-RPC transcript against the same data folder.
    const stdioMessages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'resources/list' },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_library', arguments: { query: 'light' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_now_playing', arguments: {} } },
    ];
    const stdioOut = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp-stdio.mjs')], {
        env: { ...process.env, GALAXY_DATA_DIR: dataDir, GALAXY_OFFLINE: '1' },
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`stdio MCP timed out; stderr: ${err}`));
      }, 15000);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        err += chunk.toString();
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
      child.stdin.write(`${stdioMessages.map((message) => JSON.stringify(message)).join('\n')}\n`);
      child.stdin.end();
    });
    assert.equal(stdioOut.code, 0, stdioOut.err);
    const stdioLines = stdioOut.out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(stdioLines.length, 5, 'one stdio response per request; the notification gets no response');
    const byId = Object.fromEntries(stdioLines.map((message) => [message.id, message]));
    assert.equal(byId[1].result.serverInfo.name, 'galaxy-music-library');
    assert.equal(byId[2].result.tools.length, 16);
    assert.equal(byId[3].result.resources.length, 5);
    const stdioSearch = JSON.parse(byId[4].result.content[0].text);
    assert.ok(stdioSearch.tracks.some((track) => track.id === firstLight.id), 'stdio search finds First Light');
    const stdioNow = JSON.parse(byId[5].result.content[0].text);
    assert.equal(stdioNow.app_running, true);
    assert.equal(stdioNow.current_track_id, firstLight.id);
    console.log(`  [mcp] stdio transcript line 1: ${JSON.stringify({ jsonrpc: stdioLines[0].jsonrpc, id: stdioLines[0].id, result: { protocolVersion: stdioLines[0].result.protocolVersion, serverInfo: stdioLines[0].result.serverInfo } })}`);
    console.log(`  [mcp] stdio: tools/list=${byId[2].result.tools.length} tools, resources/list=${byId[3].result.resources.length} resources, search_library("light")=${stdioSearch.total} matches, get_now_playing app_running=${stdioNow.app_running}`);

    // Audit log: every call logged with transport, permission, status; token never logged.
    const audit = (await getJson(baseUrl, '/api/mcp/audit?limit=100')).entries;
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_metadata' && entry.status === 'denied'), 'denied write audited');
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_metadata' && entry.status === 'ok'), 'allowed write audited');
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_markdown' && entry.status === 'ok' && entry.permission === 'write'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_markdown' && entry.status === 'error'), 'vault tamper audited');
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'control_playback' && entry.status === 'denied'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'control_playback' && entry.status === 'ok' && entry.permission === 'playback'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'set_equalizer' && entry.status === 'ok' && entry.permission === 'playback'));
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'search_library' && entry.status === 'ok'));
    assert.ok(audit.every((entry) => !JSON.stringify(entry).includes(token)), 'audit log never stores the token');
    console.log(`  [measured] MCP: ${audit.length} audit entries (denied write, allowed write, vault tamper, playback denied, playback ok, EQ ok, stdio ok); HTTP auth 401 without token, 200 with token`);
  });

  console.log('\nPhase 3 — responsive checks at 375 px');

  await step('mobile layout: no horizontal overflow, drawer navigation, and player stickiness', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    const routes = ['/', '/albums', '/playlists', '/review', '/views/liked', '/views/unplayed', '/search', '/add', '/now-playing', '/stats', '/settings'];
    for (const route of routes) {
      await gotoPage(page, baseUrl, route);
      await page.waitForTimeout(450);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        sidebarDisplay: getComputedStyle(document.querySelector('aside.sidebar')).display,
        headerDisplay: getComputedStyle(document.querySelector('header.mobile-header')).display,
      }));
      assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${route} overflows horizontally: ${metrics.scrollWidth} > ${metrics.innerWidth}`);
      assert.equal(metrics.sidebarDisplay, 'none', 'desktop sidebar is hidden at 375');
      assert.notEqual(metrics.headerDisplay, 'none', 'mobile header is visible at 375');
      assert.equal(await page.locator('[data-testid="player-bar"]').isVisible(), true, 'player bar visible on mobile');
    }
    // Drawer navigation.
    await gotoPage(page, baseUrl, '/');
    await page.locator('[data-testid="open-mobile-nav"]').click();
    await page.getByRole('dialog', { name: 'Navigation' }).waitFor({ state: 'visible' });
    await page.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name: 'Albums' }).click();
    await page.waitForURL('**/albums');
    await page.waitForSelector('[data-testid="album-grid"]');
    await page.getByRole('dialog', { name: 'Navigation' }).waitFor({ state: 'hidden' });
    // Library list at 375: rows fit and the track can be played.
    await gotoPage(page, baseUrl, '/');
    await page.waitForSelector('[data-testid="library-count"]');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `library rows overflow at 375: ${overflow}px`);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('screenshots-only smoke: 768 px tablet has no horizontal overflow', async () => {
    await page.setViewportSize({ width: 768, height: 1024 });
    for (const route of ['/', '/albums', '/add', '/stats', '/settings']) {
      await gotoPage(page, baseUrl, route);
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${route} overflows horizontally at 768: ${overflow}px`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  console.log('\nPhase 4 — 1000-track library in the UI');

  const scaleDataDir = tempDir('galaxy-e2e-scale-');
  let scaleApp;
  let scalePage;
  try {
    seedThousandTracks(scaleDataDir);
    scaleApp = createGalaxyServer({ dataDir: scaleDataDir, port: 0, offline: true });
    await scaleApp.start(0);
    const scaleUrl = scaleApp.url;
    scalePage = attachErrorCollection(await context.newPage(), scalePageErrors);

    await step('1000 tracks: virtualized list, fast search, sort, and album grid', async () => {
      const started = performance.now();
      await scalePage.goto(`${scaleUrl}/`, { waitUntil: 'domcontentloaded' });
      await scalePage.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
      await waitFor(async () => (await scalePage.locator('[data-testid="library-count"]').innerText()) === '1000 tracks', '1000 tracks listed', 15000);
      await scalePage.waitForSelector('[data-testid="library-tracklist-scroll"]');
      const loadMs = performance.now() - started;
      assert.ok(loadMs < 6000, `1000-track library took ${Math.round(loadMs)} ms to render`);

      const rendered = await scalePage.locator('[data-testid^="track-row-"]').count();
      assert.ok(rendered >= 8 && rendered < 80, `virtualized window rendered ${rendered} rows (expected a window, not 1000)`);
      assert.equal(await scalePage.locator('[data-testid="library-tracklist"]').getAttribute('aria-rowcount'), '1001');

      // Search narrows instantly while typing.
      const filter = scalePage.locator('[data-testid="library-filter-input"]');
      const searchStarted = performance.now();
      await filter.fill('aurora');
      await waitFor(async () => /Showing 143 of 1000 tracks/.test(await scalePage.locator('[data-testid="library-count"]').innerText()), 'aurora filter count', 5000);
      const searchMs = performance.now() - searchStarted;
      assert.ok(searchMs < 2500, `filtering 1000 tracks took ${Math.round(searchMs)} ms`);
      const auroraRows = await scalePage.locator('[data-testid^="track-row-"]').count();
      assert.ok(auroraRows >= 8 && auroraRows < 80, 'filtered list is still virtualized');
      await scalePage.getByRole('button', { name: 'Clear filters' }).click();
      await waitFor(async () => (await scalePage.locator('[data-testid="library-count"]').innerText()) === '1000 tracks', 'filter cleared at 1000');

      // Sorting by title puts Track 0001 first.
      const sort = scalePage.locator('[data-testid="library-sort"]');
      const sortStarted = performance.now();
      await sort.selectOption('title');
      await waitFor(async () => {
        const titles = await rowTitles(scalePage);
        return titles.length > 0 && titles[0] === 'Track 0001 Aurora';
      }, 'title sort on 1000 tracks', 5000);
      const sortMs = performance.now() - sortStarted;
      assert.ok(sortMs < 2500, `sorting 1000 tracks took ${Math.round(sortMs)} ms`);

      // Scroll the virtualized list to the end: the last track renders.
      const scroller = scalePage.locator('[data-testid="library-tracklist-scroll"]');
      await scroller.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await waitFor(async () => (await scalePage.locator('[data-testid="track-row-1000"]').count()) === 1, 'last track renders after scroll', 5000);
      const bottomTitle = await scalePage.locator('[data-testid="track-row-1000"] .track-title-btn').innerText();
      assert.equal(bottomTitle, 'Track 1000 Drift');
      const renderedAtBottom = await scalePage.locator('[data-testid^="track-row-"]').count();
      assert.ok(renderedAtBottom < 80, 'virtualized list still windows its rows at the bottom');

      // Albums: 100 cards, no errors.
      await gotoPage(scalePage, scaleUrl, '/albums');
      await scalePage.waitForSelector('[data-testid="album-grid"]');
      assert.equal(await scalePage.locator('[data-testid^="album-card-"]').count(), 100);

      // Search page on 1000 tracks: searching "aurora" returns 143 tracks quickly.
      await gotoPage(scalePage, scaleUrl, '/search');
      const searchInput = scalePage.locator('[data-testid="search-input"]');
      const pageSearchStarted = performance.now();
      await searchInput.fill('aurora');
      await scalePage.waitForSelector('[data-testid="search-results"]', { timeout: 8000 });
      await waitFor(async () => /143 results for “aurora”/.test(await scalePage.locator('[data-testid="search-count"]').innerText()), 'search count 143', 5000);
      const pageSearchMs = performance.now() - pageSearchStarted;
      assert.ok(pageSearchMs < 2500, `search page query took ${Math.round(pageSearchMs)} ms`);
      const searchRendered = await scalePage.locator('[data-testid="search-tracklist"] [data-testid^="track-row-"]').count();
      assert.ok(searchRendered < 80, 'search results are virtualized');
    });

  } finally {
    if (scalePage && !scalePage.isClosed()) await scalePage.close().catch(() => {});
    if (scaleApp) await scaleApp.close().catch(() => {});
    fs.rmSync(scaleDataDir, { recursive: true, force: true });
  }

  await step('1000-track phase produced no browser console errors', async () => {
    assert.deepEqual(scalePageErrors, []);
  });

  await browser.close();
  browser = null;
  await app.close();
  process.env.GALAXY_YTDLP = '';
  delete process.env.GALAXY_YTDLP;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(stubsDir, { recursive: true, force: true });

  const totalMs = Date.now() - startedAt;
  console.log(`\nE2E complete: ${results.length} checks passed in ${(totalMs / 1000).toFixed(1)} s`);
}

main().catch(async (error) => {
  console.error('\nE2E FAILED');
  if (error?.stack) console.error(error.stack);
  else console.error(error);
  if (browser) await browser.close().catch(() => {});
  // Exit promptly: a failed step leaves an in-process server listening, and an
  // open handle would otherwise keep Node alive forever.
  process.exit(1);
});
