/**
 * Slice 6 turn 3 screenshots: desktop mini-player preview against the real local
 * backend, and YouTube playlist import in fixture stub mode.
 *
 * Everything here is generated fixture content: generated tone audio, generated
 * SVG thumbnails and the labeled fixtures/youtube-playlist-stub.json playlist.
 * No real YouTube request is made, and no copyrighted audio or lyric text is
 * fetched or stored. Screenshots go to docs/screenshots/.
 *
 * The mini-player cards are the browser route /mini-player rendered against the
 * same local backend as the main window. They are Linux previews, not an
 * always-on-top desktop window; the Windows shell/tray proof is blocked and
 * listed in docs/PROOF-MATRIX.md.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { ROOT, apiClient, importFixtureSet, tempDir } from '../tests/helpers.mjs';

process.env.GALAXY_OFFLINE = '1';

const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const FIXTURE_URL = 'https://www.youtube.com/playlist?list=PLfixture0001';
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
function chromePath() {
  const found = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Chrome or Chromium executable found. Set CHROME_PATH.');
  return found;
}

let saved = 0;
async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled', caret: 'hide' });
  saved += 1;
  console.log(`  saved ${name}.png`);
}

async function open(page, baseUrl, pathname, selector) {
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'domcontentloaded' });
  if (selector) await page.waitForSelector(selector, { timeout: 20000 });
  await page.waitForTimeout(250);
}

async function dismissToasts(page) {
  const buttons = page.locator('button[aria-label="Dismiss notification"]');
  for (let i = 0; i < 6; i += 1) {
    if ((await buttons.count()) === 0) break;
    await buttons.first().click().catch(() => {});
    await page.waitForTimeout(100);
  }
}

async function scrollToTestId(page, testId, offset = 70) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await page.locator(`[data-testid="${testId}"]`).evaluate((el, topOffset) => {
    el.scrollIntoView({ block: 'start' });
    let parent = el.parentElement;
    let adjusted = false;
    while (parent) {
      const style = getComputedStyle(parent);
      if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight) {
        parent.scrollTop = Math.max(0, parent.scrollTop - topOffset);
        adjusted = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (!adjusted) window.scrollBy(0, -topOffset);
  }, offset);
  await page.waitForTimeout(350);
}

function newContext(browser, width, height) {
  return browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
}

async function clickSliderAt(page, testId, fraction) {
  const box = await page.locator(`[data-testid="${testId}"]`).boundingBox();
  assert.ok(box && box.width > 0, `${testId} slider is visible`);
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
}

async function waitForReport(api, predicate, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = (await api.get('/api/player/now-playing')).body.report;
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`${label}: player report did not reach the expected state; last=${JSON.stringify(last)}`);
}

async function captureMini(browser, baseUrl, trackId) {
  const desktop = await newContext(browser, 1440, 900);
  const mainPage = await desktop.newPage();
  const miniPage = await desktop.newPage();
  const mobile = await newContext(browser, 375, 812);
  const mobilePage = await mobile.newPage();
  try {
    // Main window: plays a fixture track and keeps reporting to the local backend.
    await open(mainPage, baseUrl, '/', '[data-testid="library-count"]');
    await mainPage.locator(`[data-testid="track-play-${trackId}"]`).click();
    await mainPage.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 15000 });
    assert.equal(await mainPage.locator('[data-testid="open-mini-player"]').getAttribute('aria-label'), 'Open mini player');

    // Mini-player window: a separate page on /mini-player against the same backend. It has no audio engine.
    await open(miniPage, baseUrl, '/mini-player', '[data-testid="mini-player"]');
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-title"]')?.textContent?.includes('First Light'), null, { timeout: 10000 });
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-play-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 10000 });

    const previewNote = (await miniPage.locator('[data-testid="mini-preview-note"]').innerText()).trim();
    assert.match(previewNote, /Linux preview/, 'preview note must say Linux preview');
    assert.match(previewNote, /blocked: needs Jatin on Windows/, 'preview note must carry the exact Windows blocked phrase');
    assert.equal(await miniPage.locator('[data-testid="mini-player"]').getAttribute('data-tauri'), 'false');
    assert.equal((await miniPage.locator('[data-testid="mini-artist"]').innerText()).trim(), 'Nova Vale');
    await shot(miniPage, '1440-mini-player-linux');

    // Same live report on a 375x812 viewport while the main player is still playing.
    const playing = (await apiClient(baseUrl).get('/api/player/now-playing')).body.report;
    assert.equal(playing.title, 'First Light');
    assert.equal(playing.isPlaying, true);
    await open(mobilePage, baseUrl, '/mini-player', '[data-testid="mini-player"]');
    await mobilePage.waitForFunction(() => document.querySelector('[data-testid="mini-title"]')?.textContent?.includes('First Light'), null, { timeout: 10000 });
    await mobilePage.waitForFunction(() => document.querySelector('[data-testid="mini-play-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 10000 });
    await shot(mobilePage, '375-mini-player-linux');
    await mobile.close();

    // Mini player commands go through the local backend and drive the same state as the main app.
    const api = apiClient(baseUrl);
    const report = async () => (await api.get('/api/player/now-playing')).body.report;

    await miniPage.locator('[data-testid="mini-play-toggle"]').click();
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-play-toggle"]')?.getAttribute('aria-label') === 'Play', null, { timeout: 5000 });
    await mainPage.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Play', null, { timeout: 5000 });
    assert.equal((await report()).isPlaying, false, 'main backend report is paused after mini pause');

    await miniPage.locator('[data-testid="mini-play-toggle"]').click();
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-play-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 5000 });
    await mainPage.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 5000 });
    assert.equal((await report()).isPlaying, true, 'main backend report is playing after mini play');

    // Seek via the mini scrub slider: about 50% of the track.
    await miniPage.waitForFunction(() => !document.querySelector('[data-testid="mini-seek"]')?.hasAttribute('data-disabled'), null, { timeout: 5000 });
    await clickSliderAt(miniPage, 'mini-seek', 0.5);
    const afterSeek = await waitForReport(
      api,
      (entry) => entry.currentTimeMs >= 5000 && Math.abs(entry.currentTimeMs - entry.durationMs * 0.5) < 2800,
      'mini scrub seek',
    );
    assert.ok(afterSeek.currentTimeMs >= 5000, `seek moved shared playback state, got ${afterSeek.currentTimeMs}ms (${afterSeek.currentTimeMs}/${afterSeek.durationMs})`);
    await miniPage.waitForFunction(() => {
      const raw = document.querySelector('[data-testid="mini-current-time"]')?.textContent?.trim() || '0:00';
      const [m, s] = raw.split(':').map(Number);
      return m * 60 + s >= 5;
    }, null, { timeout: 5000 });

    // Volume via the mini volume slider: about 25%.
    await miniPage.waitForFunction(() => !document.querySelector('[data-testid="mini-volume"]')?.hasAttribute('data-disabled'), null, { timeout: 5000 });
    await clickSliderAt(miniPage, 'mini-volume', 0.25);
    const afterVolume = await waitForReport(api, (entry) => entry.volume > 0.05 && entry.volume < 0.55, 'mini volume');
    await miniPage.waitForFunction(() => {
      const value = Number(document.querySelector('[data-testid="mini-volume-thumb"]')?.getAttribute('aria-valuenow') || -1);
      return value >= 10 && value <= 45;
    }, null, { timeout: 5000 });
    assert.ok(afterVolume.volume > 0.05 && afterVolume.volume < 0.55, `mini volume changed shared volume, got ${afterVolume.volume}`);

    // Next and previous share the main queue.
    await miniPage.locator('[data-testid="mini-next"]').click();
    await miniPage.waitForFunction(() => {
      const title = document.querySelector('[data-testid="mini-title"]')?.textContent?.trim();
      return title && title !== 'First Light';
    }, null, { timeout: 6000 });
    const nextTitle = (await miniPage.locator('[data-testid="mini-title"]').innerText()).trim();
    const afterNext = await waitForReport(api, (entry) => entry.title === nextTitle && entry.currentTrackId !== playing.currentTrackId, 'mini next');
    assert.equal(afterNext.title, nextTitle, 'player report changed track after mini next');
    assert.notEqual(afterNext.currentTrackId, playing.currentTrackId);

    // Previous steps back in the same queue: go one more track forward, then back.
    await miniPage.locator('[data-testid="mini-next"]').click();
    const secondNext = await waitForReport(api, (entry) => entry.title !== nextTitle, 'mini second next');
    await miniPage.waitForFunction(() => !document.querySelector('[data-testid="mini-prev"]')?.hasAttribute('disabled'), null, { timeout: 5000 });
    await miniPage.locator('[data-testid="mini-prev"]').click();
    const afterPrev = await waitForReport(api, (entry) => entry.title === nextTitle, 'mini previous');
    assert.equal(afterPrev.title, nextTitle, 'mini previous stepped back to the previous queue entry');
    assert.notEqual(secondNext.currentTrackId, afterPrev.currentTrackId);

    // Return to First Light through the real main library UI; the mini player follows the same state.
    await mainPage.locator(`[data-testid="track-play-${trackId}"]`).click();
    const backToFirst = await waitForReport(api, (entry) => entry.title === 'First Light' && entry.isPlaying, 'main library play First Light');
    assert.equal(backToFirst.currentTrackId, playing.currentTrackId);
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-title"]')?.textContent?.includes('First Light'), null, { timeout: 6000 });

    // Like toggles the same library row.
    assert.equal(await miniPage.locator('[data-testid="mini-like"]').getAttribute('aria-pressed'), 'false');
    await miniPage.locator('[data-testid="mini-like"]').click();
    await miniPage.waitForFunction(() => document.querySelector('[data-testid="mini-like"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 });
    const likedLibrary = (await api.get('/api/library')).body;
    const likedTrack = likedLibrary.tracks.find((track) => track.title === 'First Light');
    assert.equal(likedTrack.liked, true, 'like from mini player updated the library row');

    // In browser preview there is no tray; the hide button reports the blocked state honestly.
    await miniPage.locator('[data-testid="mini-hide-to-tray"]').click();
    const hideError = (await miniPage.locator('[data-testid="mini-error"]').innerText()).trim();
    assert.match(hideError, /blocked: needs Jatin on Windows/, 'tray collapse in browser preview reports the Windows block');
  } finally {
    await mobile.close().catch(() => {});
    await desktop.close().catch(() => {});
  }
}

async function expandFixture(page) {
  await page.locator('[data-testid="ytpl-use-fixture"]').click();
  await page.locator('[data-testid="ytpl-expand"]').click();
  await page.waitForSelector('[data-testid="ytpl-preview"]', { timeout: 10000 });
  await page.waitForTimeout(250);
}

async function capturePlaylist(browser, baseUrl) {
  const desktop = await newContext(browser, 1440, 900);
  const page = await desktop.newPage();
  try {
    await open(page, baseUrl, '/add', '[data-testid="ytpl-panel"]');
    await dismissToasts(page);
    await scrollToTestId(page, 'ytpl-panel', 66);
    await expandFixture(page);

    // Expansion: count, order, duration, channel, thumbnails, rights and fixture label before any download.
    assert.equal((await page.locator('[data-testid="ytpl-count"]').innerText()).trim(), '7 entries');
    assert.equal(await page.locator('[data-testid="ytpl-entries"] > li').count(), 7);
    assert.equal(await page.locator('[data-testid="ytpl-entries"] img').count(), 7, 'every entry shows a generated fixture thumbnail');
    assert.match(await page.locator('[data-testid="ytpl-fixture-label"]').innerText(), /Fixture playlist stub/);
    assert.match(await page.locator('[data-testid="ytpl-source-ceiling"]').innerText(), /lossy/i);
    assert.match(await page.locator('[data-testid="ytpl-source-ceiling"]').innerText(), /permanent/i);
    assert.match(await page.locator('[data-testid="ytpl-source-ceiling"]').innerText(), /no FLAC upgrade is claimed/i);
    assert.match(await page.locator('[data-testid="ytpl-entry-0"]').innerText(), /1\./);
    assert.match(await page.locator('[data-testid="ytpl-entry-0"]').innerText(), /Fixture Bright Pulse/);
    assert.match(await page.locator('[data-testid="ytpl-entry-0"]').innerText(), /\d+:\d{2}/);
    assert.match(await page.locator('[data-testid="ytpl-entry-0"]').innerText(), /Galaxy Fixture Channel/);
    assert.equal(await page.locator('[data-testid="ytpl-entry-3"] input[type="checkbox"]').isDisabled(), true, 'blocked entry cannot be selected');
    assert.match(await page.locator('[data-testid="ytpl-rights-2"]').innerText(), /Unknown rights/);
    assert.match(await page.locator('[data-testid="ytpl-rights-2"]').innerText(), /wishlist only/i);
    assert.match(await page.locator('[data-testid="ytpl-rights-3"]').innerText(), /Blocked/);
    assert.match(await page.locator('[data-testid="ytpl-unknown-note"]').innerText(), /wishlist only/i);
    // Selection default: all selectable entries (6 of 7; blocked one excluded).
    assert.equal(await page.locator('[data-testid="ytpl-selected-count"]').innerText(), '6 selected');
    assert.equal(await page.locator('[data-testid="ytpl-entries"] input[type="checkbox"]:checked').count(), 6);
    await scrollToTestId(page, 'ytpl-panel', 66);
    await shot(page, '1440-youtube-playlist-preview-fixture');

    // Scroll to the last entries so unknown rights, blocked and failure fixture entries are visible.
    await scrollToTestId(page, 'ytpl-entry-4', 220);
    await shot(page, '1440-youtube-playlist-rights-fixture');

    // Selection controls: none, range, all.
    await scrollToTestId(page, 'ytpl-panel', 66);
    await page.locator('[data-testid="ytpl-select-none"]').click();
    assert.equal((await page.locator('[data-testid="ytpl-selected-count"]').innerText()).trim(), '0 selected');
    await page.locator('[data-testid="ytpl-range-from"]').fill('1');
    await page.locator('[data-testid="ytpl-range-to"]').fill('2');
    await page.locator('[data-testid="ytpl-select-range"]').click();
    assert.equal((await page.locator('[data-testid="ytpl-selected-count"]').innerText()).trim(), '2 selected');
    assert.equal(await page.locator('[data-testid="ytpl-check-0"]').isChecked(), true);
    assert.equal(await page.locator('[data-testid="ytpl-check-1"]').isChecked(), true);
    assert.equal(await page.locator('[data-testid="ytpl-check-2"]').isChecked(), false);
    await page.locator('[data-testid="ytpl-select-all"]').click();
    assert.equal((await page.locator('[data-testid="ytpl-selected-count"]').innerText()).trim(), '6 selected');

    // Job A: range 1..2 (confirmed-free entries only), pause, resume, complete.
    await page.locator('[data-testid="ytpl-select-none"]').click();
    await page.locator('[data-testid="ytpl-range-from"]').fill('1');
    await page.locator('[data-testid="ytpl-range-to"]').fill('2');
    await page.locator('[data-testid="ytpl-select-range"]').click();
    assert.equal((await page.locator('[data-testid="ytpl-selected-count"]').innerText()).trim(), '2 selected');
    await page.locator('[data-testid="ytpl-start"]').click();
    await page.waitForSelector('[data-testid="ytpl-job"]', { timeout: 5000 });
    await page.waitForSelector('[data-testid="ytpl-pause"]', { timeout: 5000 });
    await page.locator('[data-testid="ytpl-pause"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ytpl-job"]')?.getAttribute('data-status') === 'paused', null, { timeout: 5000 });
    assert.ok(await page.locator('[data-testid="ytpl-resume"]').isVisible(), 'resume button appears while paused');
    await dismissToasts(page);
    await scrollToTestId(page, 'ytpl-job', 90);
    await shot(page, '1440-youtube-playlist-paused-fixture');

    await page.locator('[data-testid="ytpl-resume"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ytpl-job"]')?.getAttribute('data-status') === 'completed', null, { timeout: 15000 });
    const completedText = await page.locator('[data-testid="ytpl-job"]').innerText();
    assert.match(completedText, /Import complete/);
    assert.match(completedText, /2 imported/);
    assert.match(completedText, /no FLAC upgrade is claimed/i);
    assert.match(completedText, /Fixture playlist stub \(not live YouTube data\)/);
    assert.equal(await page.locator('[data-testid="ytpl-job-entry-0"]').getAttribute('data-status'), 'imported');
    assert.equal(await page.locator('[data-testid="ytpl-job-entry-1"]').getAttribute('data-status'), 'imported');
    await dismissToasts(page);
    await scrollToTestId(page, 'ytpl-job', 90);
    await shot(page, '1440-youtube-playlist-completed-fixture');

    const playlistHref = await page.locator('[data-testid="ytpl-playlist-link"]').getAttribute('href');
    assert.match(playlistHref || '', /^\/playlists\//);
    const api = apiClient(baseUrl);
    const playlistId = playlistHref.split('/').pop();
    const playlist = (await api.get(`/api/playlists/${playlistId}`)).body;
    assert.deepEqual(playlist.trackIds.map((id) => api ? id : id).length, 2);
    const tracks = (await api.get('/api/library')).body.tracks;
    const orderedTitles = playlist.trackIds.map((id) => tracks.find((track) => track.id === id).title);
    assert.deepEqual(orderedTitles, ['First Light', 'Low Gravity'], 'Galaxy playlist keeps source order');

    // Mobile 375x812: preview and completed job at the same live backend state.
    const mobile = await newContext(browser, 375, 812);
    const mobilePage = await mobile.newPage();
    try {
      await open(mobilePage, baseUrl, '/add', '[data-testid="ytpl-panel"]');
      await dismissToasts(mobilePage);
      await scrollToTestId(mobilePage, 'ytpl-panel', 62);
      await expandFixture(mobilePage);
      await dismissToasts(mobilePage);
      await scrollToTestId(mobilePage, 'ytpl-panel', 62);
      await shot(mobilePage, '375-youtube-playlist-preview-fixture');
      await mobilePage.waitForSelector('[data-testid="ytpl-job"]', { timeout: 5000 });
      await scrollToTestId(mobilePage, 'ytpl-job', 66);
      assert.equal(await mobilePage.locator('[data-testid="ytpl-job"]').getAttribute('data-status'), 'completed');
      await shot(mobilePage, '375-youtube-playlist-completed-fixture');
    } finally {
      await mobile.close();
    }

    // Back on desktop: re-expand shows the two imported entries as duplicate video IDs.
    await scrollToTestId(page, 'ytpl-panel', 66);
    await page.locator('[data-testid="ytpl-expand"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ytpl-duplicate-0"]')?.textContent?.includes('Already in your library'), null, { timeout: 8000 });
    assert.match(await page.locator('[data-testid="ytpl-duplicate-0"]').innerText(), /Already in your library/);
    assert.equal(await page.locator('[data-testid="ytpl-check-0"]').isDisabled(), true, 'duplicate video ID cannot be selected again');
    assert.match(await page.locator('[data-testid="ytpl-count"]').innerText(), /7 entries/);

    // Job B: select all remaining, start, pause, then cancel; nothing else downloads.
    await page.locator('[data-testid="ytpl-select-all"]').click();
    const remainingSelected = await page.locator('[data-testid="ytpl-entries"] input[type="checkbox"]:checked').count();
    assert.equal(remainingSelected, 4, 'entries 3, 5, 6 and 7 remain selectable');
    await page.locator('[data-testid="ytpl-start"]').click();
    await page.waitForSelector('[data-testid="ytpl-pause"]', { timeout: 5000 });
    await page.locator('[data-testid="ytpl-pause"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ytpl-job"]')?.getAttribute('data-status') === 'paused', null, { timeout: 5000 });
    await page.locator('[data-testid="ytpl-cancel"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="ytpl-job"]')?.getAttribute('data-status') === 'cancelled', null, { timeout: 15000 });
    const cancelledText = await page.locator('[data-testid="ytpl-job"]').innerText();
    assert.match(cancelledText, /Import cancelled/);
    assert.match(cancelledText, /2 wishlist/);
    assert.match(cancelledText, /Fixture playlist stub/);
    assert.equal(await page.locator('[data-testid="ytpl-playlist-link"]').count(), 0, 'a cancelled job with no imported entry creates no playlist');
    const finalLibrary = (await api.get('/api/library')).body;
    assert.equal(finalLibrary.tracks.length, 2, 'wishlist, blocked and cancelled entries never added tracks');
    await dismissToasts(page);
    await scrollToTestId(page, 'ytpl-job', 90);
    await shot(page, '1440-youtube-playlist-cancelled-fixture');
  } finally {
    await desktop.close().catch(() => {});
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" before capturing screenshots.');
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });

  const rootMini = tempDir('galaxy-s6-t3-mini-');
  const appMini = createGalaxyServer({ dataDir: path.join(rootMini, 'data'), port: 0, offline: true });
  await appMini.start(0);
  try {
    const api = apiClient(appMini.url);
    const imported = await importFixtureSet(appMini, api);
    assert.equal(imported.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const firstLight = library.tracks.find((track) => track.title === 'First Light');
    console.log('Slice 6 turn 3 mini-player Linux preview 1440x900 and 375x812 (fixture tracks, live local backend)');
    await captureMini(browser, appMini.url, firstLight.id);
  } finally {
    await appMini.close().catch(() => {});
    fs.rmSync(rootMini, { recursive: true, force: true });
  }

  const rootList = tempDir('galaxy-s6-t3-playlist-');
  const appList = createGalaxyServer({
    dataDir: path.join(rootList, 'data'),
    port: 0,
    offline: true,
    youtubePlaylistOptions: { fixture: true, downloadDelayMs: 420 },
  });
  await appList.start(0);
  try {
    const api = apiClient(appList.url);
    // No pre-imported fixture library here: the fixture playlist itself supplies the
    // generated tracks so rights, playlist creation and fingerprint dedupe are visible.
    console.log('Slice 6 turn 3 YouTube playlist fixture stub 1440x900 and 375x812 (labeled generated fixture playlist, no live YouTube)');
    await capturePlaylist(browser, appList.url);
  } finally {
    await appList.close().catch(() => {});
    fs.rmSync(rootList, { recursive: true, force: true });
  }

  await browser.close();
  console.log(`\nCaptured ${saved} slice 6 turn 3 screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nSlice 6 turn 3 screenshot capture failed');
  console.error(error?.stack || error);
  process.exit(1);
});
