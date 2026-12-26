/**
 * Slice 6 turn 2 screenshots: lyrics UI with immersive mode, and taste graph
 * with the local-only DJ lite queue.
 *
 * All audio tracks are generated fixtures. All lyric text below is original
 * generated fixture text (no copyrighted lyrics). Play history is seeded as
 * real SQLite rows through POST /api/plays on fixture tracks; no network or
 * model call is used. Screenshots are written to docs/screenshots/.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { ROOT, apiClient, importFixtureSet, tempDir } from '../tests/helpers.mjs';

process.env.GALAXY_OFFLINE = '1';

const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const GENERATED_LRC = [
  '[00:00.30]Morning opens quietly',
  '[00:02.00]Windows hold the early blue',
  '[00:03.80]We count every small light',
  '[00:04.60]Hold the morning steady',
  '[00:13.50]Last light fades to gray',
].join('\n');
const GENERATED_PLAIN = [
  'Salt air on the window',
  'Morning is a quiet room',
  'No clocks and no plans',
  'Stay a little longer',
].join('\n');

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
async function dismissToasts(page) {
  const buttons = page.locator('button[aria-label="Dismiss notification"]');
  for (let i = 0; i < 6; i += 1) {
    if ((await buttons.count()) === 0) break;
    await buttons.first().click().catch(() => {});
    await page.waitForTimeout(100);
  }
}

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

async function scrollToTestId(page, testId, offset = 70) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await page.locator(`[data-testid="${testId}"]`).evaluate((el, topOffset) => {
    el.scrollIntoView({ block: 'start' });
    let parent = el.parentElement;
    while (parent) {
      const style = getComputedStyle(parent);
      if (/(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight) {
        parent.scrollTop = Math.max(0, parent.scrollTop - topOffset);
        break;
      }
      parent = parent.parentElement;
    }
  }, offset);
  await page.waitForTimeout(350);
}

async function pauseIfPlaying(page) {
  const nowPlayingButton = page.locator('[data-testid="now-playing-toggle"]');
  const barButton = page.locator('[data-testid="player-toggle"]');
  let button = barButton;
  if (await nowPlayingButton.isVisible().catch(() => false)) {
    button = nowPlayingButton;
  } else if (await barButton.isVisible().catch(() => false)) {
    button = barButton;
  } else {
    return;
  }
  if ((await button.getAttribute('aria-label')) === 'Pause') {
    await button.click();
    await page.waitForTimeout(200);
  }
}

async function createNowPlaying(page, baseUrl, trackId) {
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.locator(`[data-testid="track-play-${trackId}"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 15000 });
  const queueButton = page.locator('[data-testid="open-queue"]');
  if (await queueButton.isVisible()) {
    await queueButton.click();
  } else {
    await page.locator('[data-testid="player-bar"] button[aria-label="Open now playing"]').click();
  }
  await page.waitForURL('**/now-playing');
  await page.waitForSelector('[data-testid="now-playing-title"]', { timeout: 15000 });
  await page.waitForTimeout(400);
}

async function seedEnoughPlays(api, library) {
  const byTitle = (title) => library.tracks.find((track) => track.title === title);
  const firstLight = byTitle('First Light');
  const hourglass = byTitle('Hourglass');
  const afterglow = byTitle('Afterglow');
  const violet = byTitle('Violet Static');
  const seed = async (sessionId, trackId, msPlayedDelta, completed) => {
    const res = await api.post('/api/plays', { sessionId, trackId, msPlayedDelta, completed });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  };
  // Nova Vale: 4 finished + 1 short skip = 80% finish rate over 5 sessions.
  await seed('shot-nova-done-1', firstLight.id, 9000, true);
  await seed('shot-nova-done-2', hourglass.id, 9000, true);
  await seed('shot-nova-done-3', hourglass.id, 9000, true);
  await seed('shot-nova-done-4', firstLight.id, 9000, true);
  await seed('shot-nova-skip-1', firstLight.id, 1200, false);
  // Real counted plays for other artists so the graph has enough data.
  await seed('shot-mira-done-1', afterglow.id, 9000, true);
  await seed('shot-mira-skip-1', afterglow.id, 1000, false);
  await seed('shot-lantern-play-1', violet.id, 9000, false);
}

async function seedLyricsFixtures(app, api, library) {
  const byTitle = (title) => library.tracks.find((track) => track.title === title);
  const firstLight = byTitle('First Light');
  const saltAir = byTitle('Salt Air');
  const firstFile = app.store.getTrackFile(firstLight.id);
  assert.ok(firstFile?.file_path && fs.existsSync(firstFile.file_path), 'First Light managed file exists');
  fs.writeFileSync(firstFile.file_path.replace(/\.[^./\\]+$/, '.lrc'), `${GENERATED_LRC}\n`, 'utf8');
  const firstResolved = await api.post(`/api/tracks/${firstLight.id}/lyrics/resolve`, { online: false });
  assert.equal(firstResolved.status, 200, JSON.stringify(firstResolved.body));
  assert.equal(firstResolved.body.source, 'sidecar');
  assert.equal(firstResolved.body.synced.length, 5);

  // Plain lyrics fixture: no timestamps at all, so the UI must never invent timing.
  const plainFile = app.store.getTrackFile(saltAir.id);
  assert.ok(plainFile?.file_path && fs.existsSync(plainFile.file_path), 'Salt Air managed file exists');
  fs.writeFileSync(plainFile.file_path.replace(/\.[^./\\]+$/, '.lrc'), `${GENERATED_PLAIN}\n`, 'utf8');
  const plainResolved = await api.post(`/api/tracks/${saltAir.id}/lyrics/resolve`, { online: false });
  assert.equal(plainResolved.status, 200, JSON.stringify(plainResolved.body));
  assert.equal(plainResolved.body.source, 'sidecar');
  assert.equal(plainResolved.body.synced.length, 0);
  assert.equal(plainResolved.body.hasLyrics, true);
  return { firstLight, saltAir, afterglow: byTitle('Afterglow') };
}

async function captureLyricsDesktop(browser, baseUrl, tracks) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await createNowPlaying(page, baseUrl, tracks.firstLight.id);
    await page.waitForSelector('[data-testid="lyrics-synced"]');
    await dismissToasts(page);

    // Synced label and timestamps hidden by default.
    assert.equal((await page.locator('[data-testid="lyrics-kind-label"]').innerText()).trim(), 'Synced lyrics (.lrc)');
    assert.equal(await page.locator('[data-testid="lyrics-toggle-timestamps"]').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('[data-testid="lyrics-synced"]').getAttribute('data-timestamps-visible'), 'false');
    assert.equal(await page.locator('.lyrics-time').count(), 0, 'timestamps are hidden by default');
    await scrollToTestId(page, 'lyrics-panel', 72);
    await shot(page, '1440-lyrics-now-playing');

    // Toggle shows timestamps for editing; toggle again hides them.
    await page.locator('[data-testid="lyrics-toggle-timestamps"]').click();
    assert.equal(await page.locator('[data-testid="lyrics-toggle-timestamps"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.lyrics-time').count(), 5, 'all five timestamps are shown when toggled');
    await scrollToTestId(page, 'lyrics-panel', 72);
    await shot(page, '1440-lyrics-timestamps-on');
    await page.locator('[data-testid="lyrics-toggle-timestamps"]').click();
    assert.equal(await page.locator('.lyrics-time').count(), 0);

    // Click a line to seek, then pause on that line before opening immersive mode.
    await page.locator('[data-testid="lyric-line-3"]').click();
    await page.waitForFunction(() => {
      const raw = document.querySelector('[data-testid="player-current-time"]')?.textContent || '0:00';
      const parts = raw.trim().split(':').map(Number);
      return parts.length === 2 && parts[0] * 60 + parts[1] >= 4;
    }, null, { timeout: 8000 });
    await pauseIfPlaying(page);
    await page.waitForFunction(() => document.querySelector('[data-testid="lyric-line-3"]')?.getAttribute('aria-current') === 'true', null, { timeout: 5000 });

    await page.locator('[data-testid="lyrics-immersive-open"]').click();
    await page.waitForSelector('[data-testid="immersive-lyrics"]');
    assert.equal((await page.locator('[data-testid="immersive-active-line"]').innerText()).trim(), 'Hold the morning steady');
    assert.equal(await page.locator('[data-testid="immersive-lyrics"]').getAttribute('data-reduced-motion'), 'true');
    // The 8.9 s gap between line 4 and line 5 is already a long gap; it starts near empty.
    assert.equal(await page.locator('[data-testid="immersive-gap-progress"]').getAttribute('data-long-gap'), 'true');
    const gapBefore = Number(await page.locator('[data-testid="immersive-gap-progress"]').getAttribute('data-progress'));

    // Keyboard seek forward inside the 8.9 s instrumental gap: the bar fills across it.
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => {
      const value = Number(document.querySelector('[data-testid="immersive-gap-progress"]')?.getAttribute('data-progress') || '0');
      return value >= 40;
    }, null, { timeout: 4000 });
    const gapProgress = Number(await page.locator('[data-testid="immersive-gap-progress"]').getAttribute('data-progress'));
    assert.ok(gapProgress >= gapBefore + 40, `gap progress should advance after +5 s seek, got ${gapBefore} -> ${gapProgress}`);
    assert.equal(await page.locator('[data-testid="immersive-gap-progress"]').getAttribute('data-long-gap'), 'true');
    assert.equal((await page.locator('[data-testid="immersive-active-line"]').innerText()).trim(), 'Hold the morning steady');
    assert.equal((await page.locator('[data-testid="immersive-next-line"]').innerText()).trim(), 'Last light fades to gray');
    assert.match(await page.locator('[data-testid="immersive-gap-label"]').innerText(), /Instrumental gap/);
    await page.waitForTimeout(250);
    await shot(page, '1440-lyrics-immersive-gap');

    // Same overlay under prototype B (Tidal Teal): fixed immersive colors keep AA contrast.
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="immersive-lyrics"]', { state: 'detached' });
    await page.locator('[data-testid="design-toggle"]').click();
    await page.waitForSelector('[data-testid="prototype-banner"]', { timeout: 10000 });
    await page.locator('[data-testid="lyrics-immersive-open"]').click();
    await page.waitForSelector('[data-testid="immersive-lyrics"]');
    await shot(page, '1440-lyrics-immersive-gap-prototype');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="immersive-lyrics"]', { state: 'detached' });
    await page.locator('[data-testid="design-toggle"]').click();
    await page.waitForSelector('[data-testid="prototype-banner"]', { state: 'detached', timeout: 10000 });

    // Keyboard controls: ArrowLeft seeks back, Space toggles play/pause, ArrowDown seeks to next line, Escape closes.
    await page.locator('[data-testid="lyrics-immersive-open"]').click();
    await page.waitForSelector('[data-testid="immersive-lyrics"]');
    const beforeLeft = await page.locator('[data-testid="player-current-time"]').innerText();
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(350);
    const afterLeft = await page.locator('[data-testid="player-current-time"]').innerText();
    assert.notEqual(afterLeft, beforeLeft, 'ArrowLeft seeks back');
    const wasPlaying = (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause';
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    const nowPlaying = (await page.locator('[data-testid="player-toggle"]').getAttribute('aria-label')) === 'Pause';
    assert.notEqual(nowPlaying, wasPlaying, 'Space toggles play/pause');
    await page.keyboard.press('Space');
    await page.waitForTimeout(250);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('[data-testid="lyric-line-4"]')?.getAttribute('aria-current') === 'true', null, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="immersive-lyrics"]', { state: 'detached' });

    // Plain lyrics: label is honest, no timestamps toggle, no fake active line or timing.
    await createNowPlaying(page, baseUrl, tracks.saltAir.id);
    await page.waitForSelector('[data-testid="lyrics-plain"]');
    await pauseIfPlaying(page);
    await dismissToasts(page);
    assert.equal((await page.locator('[data-testid="lyrics-kind-label"]').innerText()).trim(), 'Plain lyrics — timing is not available');
    assert.equal(await page.locator('[data-testid="lyrics-toggle-timestamps"]').count(), 0, 'plain lyrics have no timestamps toggle');
    assert.equal(await page.locator('[data-testid="lyrics-synced"]').count(), 0);
    assert.match(await page.locator('[data-testid="lyrics-plain"]').innerText(), /Salt air on the window/);
    await scrollToTestId(page, 'lyrics-panel', 72);
    await shot(page, '1440-lyrics-plain');

    await page.locator('[data-testid="lyrics-immersive-open"]').click();
    await page.waitForSelector('[data-testid="immersive-lyrics"]');
    assert.equal(await page.locator('[data-testid="immersive-plain"]').count(), 1);
    assert.equal(await page.locator('[data-testid="immersive-active-line"]').count(), 0, 'plain lyrics never get a fake active line');
    assert.equal(await page.locator('[data-testid="immersive-gap-progress"]').count(), 0, 'plain lyrics never get fake timing progress');
    assert.match(await page.locator('[data-testid="immersive-plain"]').innerText(), /Plain lyrics — timing is not available/);
    await shot(page, '1440-lyrics-immersive-plain');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="immersive-lyrics"]', { state: 'detached' });

    // Shared user offset: set +500 ms on the plain track, then change track and confirm it is kept.
    await page.locator('[data-testid="lyrics-offset-plus"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="lyrics-offset-value"]')?.textContent?.trim() === '+500 ms', null, { timeout: 4000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('galaxy.lyrics.offsetMs')), '500');
    await createNowPlaying(page, baseUrl, tracks.firstLight.id);
    await page.waitForSelector('[data-testid="lyrics-synced"]');
    await pauseIfPlaying(page);
    assert.equal((await page.locator('[data-testid="lyrics-offset-value"]').innerText()).trim(), '+500 ms', 'user offset kept across track changes');
    await page.locator('[data-testid="lyrics-offset-reset"]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="lyrics-offset-value"]')?.textContent?.trim() === '0 ms', null, { timeout: 4000 });
    await dismissToasts(page);

    // Empty state: honest, no invented lines, and no immersive button.
    await createNowPlaying(page, baseUrl, tracks.afterglow.id);
    await page.waitForSelector('[data-testid="lyrics-empty"]');
    await pauseIfPlaying(page);
    await dismissToasts(page);
    const emptyText = await page.locator('[data-testid="lyrics-empty"]').innerText();
    assert.match(emptyText, /No lyrics found\./);
    assert.match(emptyText, /Galaxy never invents lyric lines\./);
    assert.equal(await page.locator('[data-testid="lyrics-immersive-open"]').count(), 0);
    await scrollToTestId(page, 'lyrics-panel', 72);
    await shot(page, '1440-lyrics-empty');
  } finally {
    await context.close();
  }
}

async function captureLyricsMobile(browser, baseUrl, tracks) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await createNowPlaying(page, baseUrl, tracks.firstLight.id);
    await page.waitForSelector('[data-testid="lyrics-synced"]');
    await dismissToasts(page);
    assert.equal(await page.locator('.lyrics-time').count(), 0);
    await scrollToTestId(page, 'lyrics-panel', 66);
    await shot(page, '375-lyrics-now-playing');

    await page.locator('[data-testid="lyric-line-3"]').click();
    await page.waitForFunction(() => {
      const raw = document.querySelector('[data-testid="player-current-time"]')?.textContent || '0:00';
      const parts = raw.trim().split(':').map(Number);
      return parts.length === 2 && parts[0] * 60 + parts[1] >= 4;
    }, null, { timeout: 8000 });
    await pauseIfPlaying(page);
    await page.locator('[data-testid="lyrics-immersive-open"]').click();
    await page.waitForSelector('[data-testid="immersive-lyrics"]');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[data-testid="immersive-gap-progress"]')?.getAttribute('data-long-gap') === 'true', null, { timeout: 4000 });
    assert.equal((await page.locator('[data-testid="immersive-active-line"]').innerText()).trim(), 'Hold the morning steady');
    const box = await page.locator('[data-testid="immersive-lyrics"]').boundingBox();
    assert.deepEqual({ w: Math.round(box.width), h: Math.round(box.height) }, { w: 375, h: 812 }, 'immersive overlay fills the mobile viewport');
    await shot(page, '375-lyrics-immersive-gap');
    await page.keyboard.press('Escape');
  } finally {
    await context.close();
  }
}

async function captureTasteDesktop(browser, baseUrl, api) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await open(page, baseUrl, '/taste', '[data-testid="taste-graph-panel"]');
    await page.waitForSelector('[data-testid="taste-real-shape"]');
    assert.equal(await page.locator('[data-testid="taste-not-enough"]').count(), 0);
    assert.match(await page.locator('[data-testid="taste-local-badge"]').innerText(), /Local only/);
    assert.match(await page.locator('[data-testid="taste-artist-rate-Nova Vale"]').innerText(), /80% finished/);
    assert.match(await page.locator('[data-testid="dj-body"]').innerText(), /No network\. No model call\. No machine learning\./);
    await scrollToTestId(page, 'taste-graph-panel', 24);
    await shot(page, '1440-taste-graph');

    await scrollToTestId(page, 'dj-panel', 24);
    await shot(page, '1440-taste-dj');

    // Skip changes the picks visibly.
    const before = (await api.get('/api/taste/dj')).body;
    assert.equal(before.picks.length, 10);
    const firstBefore = before.picks[0];
    assert.match(before.picks[0].reason, /^[A-Z].*\.$/);
    const initialTrackId = await page.locator('[data-testid="dj-pick-0"]').getAttribute('data-track-id');
    await page.locator('[data-testid="dj-skip-0"]').click();
    await page.waitForFunction((oldId) => document.querySelector('[data-testid="dj-pick-0"]')?.getAttribute('data-track-id') !== oldId, initialTrackId, { timeout: 6000 });
    const afterSkip = (await api.get('/api/taste/dj')).body;
    assert.ok(!afterSkip.picks.some((pick) => pick.trackId === firstBefore.trackId), 'skipped track removed from next picks');
    const skippedUiIds = await page.locator('[data-testid^="dj-pick-"]').evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-track-id'))));
    assert.ok(!skippedUiIds.includes(firstBefore.trackId), 'skipped track removed in the UI');
    assert.notEqual(skippedUiIds[0], firstBefore.trackId);
    await dismissToasts(page);

    // Less like this excludes the pick, its artist and its genre, and changes the picks again.
    const firstAfterSkip = afterSkip.picks[0];
    const secondTrackId = await page.locator('[data-testid="dj-pick-0"]').getAttribute('data-track-id');
    await page.locator('[data-testid="dj-less-0"]').click();
    await page.waitForFunction((oldId) => document.querySelector('[data-testid="dj-pick-0"]')?.getAttribute('data-track-id') !== oldId, secondTrackId, { timeout: 6000 });
    const afterLess = (await api.get('/api/taste/dj')).body;
    assert.ok(!afterLess.picks.some((pick) => pick.trackId === firstAfterSkip.trackId), 'less-liked track removed');
    assert.ok(!afterLess.picks.some((pick) => pick.artist === firstAfterSkip.artist), 'less-liked artist removed');
    if (firstAfterSkip.genre) assert.ok(!afterLess.picks.some((pick) => pick.genre === firstAfterSkip.genre), 'less-liked genre removed');
    const lessUiRows = await page.locator('[data-testid^="dj-pick-"]').allInnerTexts();
    assert.ok(!lessUiRows.join(' ').includes(firstAfterSkip.title), 'less-liked title removed in the UI');
    assert.match(await page.locator('[data-testid="dj-feedback-counts"]').innerText(), /1 skipped/);
    await dismissToasts(page);
    await scrollToTestId(page, 'dj-panel', 24);
    await shot(page, '1440-taste-dj-after-feedback');
  } finally {
    await context.close();
  }
}

async function captureTasteMobile(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await open(page, baseUrl, '/taste', '[data-testid="taste-graph-panel"]');
    await page.waitForSelector('[data-testid="taste-real-shape"]');
    await scrollToTestId(page, 'taste-graph-panel', 66);
    await shot(page, '375-taste-graph');
    await scrollToTestId(page, 'dj-panel', 66);
    await shot(page, '375-taste-dj');
  } finally {
    await context.close();
  }
}

async function captureNotEnough(browser, baseUrl) {
  for (const mode of ['desktop', 'mobile']) {
    const context =
      mode === 'desktop'
        ? await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
        : await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    const page = await context.newPage();
    try {
      await open(page, baseUrl, '/taste', '[data-testid="taste-graph-panel"]');
      await page.waitForSelector('[data-testid="taste-not-enough"]');
      await page.waitForSelector('[data-testid="dj-not-enough"]');
      assert.equal(await page.locator('[data-testid="taste-real-shape"]').count(), 0, 'no made-up graph shape');
      assert.equal(await page.locator('[data-testid="dj-pick-list"]').count(), 0, 'no invented DJ picks');
      assert.equal((await page.locator('[data-testid="taste-counted-plays"]').innerText()).trim(), '1');
      assert.match(await page.locator('[data-testid="taste-not-enough"]').innerText(), /Not enough plays yet/);
      assert.match(await page.locator('[data-testid="dj-not-enough"]').innerText(), /Not enough plays yet/);
      const prefix = mode === 'desktop' ? '1440' : '375';
      await scrollToTestId(page, 'taste-graph-panel', mode === 'desktop' ? 24 : 66);
      await shot(page, `${prefix}-taste-not-enough`);
      await scrollToTestId(page, 'dj-panel', mode === 'desktop' ? 24 : 66);
      await shot(page, `${prefix}-taste-dj-not-enough`);
    } finally {
      await context.close();
    }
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

  const root = tempDir('galaxy-s6-t2-shots-');
  const dataDir = path.join(root, 'data');
  const app = createGalaxyServer({ dataDir, port: 0, offline: true });
  await app.start(0);
  try {
    const api = apiClient(app.url);
    const imported = await importFixtureSet(app, api);
    assert.equal(imported.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const tracks = await seedLyricsFixtures(app, api, library);

    try {
      console.log('Slice 6 turn 2 lyrics desktop 1440x900 (generated fixture lyrics)');
      await captureLyricsDesktop(browser, app.url, tracks);
      console.log('Slice 6 turn 2 lyrics mobile 375x812 (generated fixture lyrics)');
      await captureLyricsMobile(browser, app.url, tracks);
    } finally {
      await app.close().catch(() => {});
    }

    // A fresh data directory for the taste captures: the playback above adds real
    // player sessions, so seed a clean database with only the documented play rows.
    const rootTaste = tempDir('galaxy-s6-t2-taste-');
    const appTaste = createGalaxyServer({ dataDir: path.join(rootTaste, 'data'), port: 0, offline: true });
    await appTaste.start(0);
    try {
      const apiTaste = apiClient(appTaste.url);
      const importedTaste = await importFixtureSet(appTaste, apiTaste);
      assert.equal(importedTaste.finished.imported, 10);
      const libraryTaste = (await apiTaste.get('/api/library')).body;
      await seedEnoughPlays(apiTaste, libraryTaste);
      console.log('Slice 6 turn 2 taste graph and DJ 1440x900 (seeded real play rows)');
      await captureTasteDesktop(browser, appTaste.url, apiTaste);
      console.log('Reset feedback for clean mobile taste captures');
      const reset = await apiTaste.post('/api/taste/feedback/reset', {});
      assert.equal(reset.status, 200, JSON.stringify(reset.body));
      console.log('Slice 6 turn 2 taste graph and DJ 375x812 (seeded real play rows)');
      await captureTasteMobile(browser, appTaste.url);
    } finally {
      await appTaste.close().catch(() => {});
      fs.rmSync(rootTaste, { recursive: true, force: true });
    }

    // A separate clean data directory with one play: honest "not enough plays yet" state.
    const rootFew = tempDir('galaxy-s6-t2-few-');
    const appFew = createGalaxyServer({ dataDir: path.join(rootFew, 'data'), port: 0, offline: true });
    await appFew.start(0);
    try {
      const apiFew = apiClient(appFew.url);
      await importFixtureSet(appFew, apiFew);
      const libraryFew = (await apiFew.get('/api/library')).body;
      const firstLight = libraryFew.tracks.find((track) => track.title === 'First Light');
      const seeded = await apiFew.post('/api/plays', { sessionId: 'shot-few-0001', trackId: firstLight.id, msPlayedDelta: 8000, completed: true });
      assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
      console.log('Slice 6 turn 2 not-enough-plays 1440x900 and 375x812 (one seeded play)');
      await captureNotEnough(browser, appFew.url);
    } finally {
      await appFew.close().catch(() => {});
      fs.rmSync(rootFew, { recursive: true, force: true });
    }
  } finally {
    await browser.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nCaptured ${saved} slice 6 turn 2 screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nSlice 6 turn 2 screenshot capture failed');
  console.error(error?.stack || error);
  process.exit(1);
});
