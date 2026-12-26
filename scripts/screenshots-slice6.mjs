/**
 * Slice 6 turn 1 screenshots: rights-safe search/add, mobile PWA preview
 * (installed-style and offline), and redesign prototype A/B.
 *
 * Uses a throwaway temp data directory with generated fixture audio. The
 * official-source search response below is a labeled fixture; no live network
 * call is made. Screenshots are added next to the existing docs/screenshots.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { ROOT, apiClient, importFixtureSet, tempDir } from '../tests/helpers.mjs';

process.env.GALAXY_OFFLINE = '1';

const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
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

let searchPayload = { recordings: [] };
async function fixtureSearchFetch(url) {
  const target = String(url);
  if (target.includes('musicbrainz.org/ws/2/recording')) {
    return new Response(JSON.stringify(searchPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response('fixture mock: not found', { status: 404 });
}

let saved = 0;
async function dismissToasts(page) {
  const buttons = page.locator('button[aria-label="Dismiss notification"]');
  for (let i = 0; i < 4; i += 1) {
    if ((await buttons.count()) === 0) break;
    await buttons.first().click().catch(() => {});
    await page.waitForTimeout(120);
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

async function startPlaying(page, baseUrl) {
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  const first = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
  await first.locator('[data-testid^="track-play-"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 15000 });
}

async function openNowPlaying(page) {
  const queueButton = page.locator('[data-testid="open-queue"]');
  if (await queueButton.isVisible()) {
    await queueButton.click();
  } else {
    await page.locator('[data-testid="player-bar"] button[aria-label="Open now playing"]').click();
  }
  await page.waitForURL('**/now-playing');
  await page.waitForSelector('[data-testid="now-playing-title"]', { timeout: 15000 });
  await page.waitForTimeout(500);
}

async function searchAndAdd(page, baseUrl, label) {
  const isMobile = label === '375';
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  const panel = page.locator('[data-testid="search-add-panel"]');
  await panel.scrollIntoViewIfNeeded();
  await page.locator('[data-testid="search-add-title"]').fill('Open Skies');
  await page.locator('[data-testid="search-add-artist"]').fill('Public Domain Players');
  await page.locator('[data-testid="search-add-submit"]').click();
  await page.waitForSelector('[data-testid="search-add-result-0"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="search-add-fixture"]', { timeout: 10000 });
  assert.equal(await page.locator('[data-testid="rights-badge-confirmed_free-0"]').count(), 1, 'confirmed free badge before add');
  assert.equal(await page.locator('[data-testid="rights-badge-unknown-1"]').count(), 1, 'unknown badge before add');
  assert.equal(await page.locator('[data-testid="rights-badge-blocked-2"]').count(), 1, 'blocked badge before add');
  assert.equal(await page.locator('[data-testid="search-add-duplicate-3"]').count(), 1, 'duplicate result state');
  assert.equal(await page.locator('[data-testid="search-add-btn-2"]').isDisabled(), true, 'blocked result cannot be added');
  assert.equal(await page.locator('[data-testid="search-add-btn-3"]').isDisabled(), true, 'duplicate result cannot be added');
  // Add one confirmed-free result and one unknown result: wishlist only, never a download.
  await page.locator('[data-testid="search-add-btn-0"]').click();
  await page.waitForSelector('[data-testid="search-wishlist-entry-0"]', { timeout: 10000 });
  if ((await page.locator('[data-testid="search-add-btn-1"]').isEnabled())) {
    await page.locator('[data-testid="search-add-btn-1"]').click();
    await page.waitForSelector('[data-testid="search-wishlist-entry-1"]', { timeout: 10000 });
  }
  await dismissToasts(page);
  if (isMobile) {
    await panel.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 62));
  } else {
    await panel.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 18));
  }
  await page.waitForTimeout(300);
  await shot(page, `${label}-search-add-rights`);
}

async function captureDesktop(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    // Search/add with rights states: fixture official-source data, labeled in UI.
    await searchAndAdd(page, baseUrl, '1440');

    // Current design (default) library.
    await open(page, baseUrl, '/', '[data-testid="library-count"]');
    assert.equal(await page.locator('[data-testid="prototype-banner"]').count(), 0, 'current design is the default');
    await shot(page, '1440-redesign-library-current');
    // Toggle to prototype B (real toggle, same components/data).
    await page.locator('[data-testid="design-toggle"]').click();
    await page.waitForSelector('[data-testid="prototype-banner"]', { timeout: 10000 });
    assert.equal(await page.locator('[data-testid="design-toggle"]').getAttribute('aria-pressed'), 'true');
    await shot(page, '1440-redesign-library-prototype');

    // Now playing in both directions.
    await page.locator('[data-testid="design-toggle"]').click();
    await page.waitForSelector('[data-testid="prototype-banner"]', { state: 'detached', timeout: 10000 });
    await startPlaying(page, baseUrl);
    await openNowPlaying(page);
    await shot(page, '1440-redesign-now-playing-current');
    await page.locator('[data-testid="design-toggle"]').click();
    await page.waitForSelector('[data-testid="prototype-banner"]', { timeout: 10000 });
    await shot(page, '1440-redesign-now-playing-prototype');
    // Leave the toggle back on the default for later captures.
    await page.locator('[data-testid="design-toggle"]').click();
  } finally {
    await context.close();
  }
}

async function captureMobile(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  await context.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      if (query === '(display-mode: standalone)') {
        return {
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        };
      }
      return original(query);
    };
  });
  const page = await context.newPage();
  try {
    await searchAndAdd(page, baseUrl, '375');

    // Installed-style layout (standalone display-mode emulated in the browser).
    await open(page, baseUrl, '/?source=pwa', '[data-testid="library-count"]');
    await page.waitForSelector('[data-testid="pwa-standalone-bar"]', { timeout: 10000 });
    const previewNote = await page.locator('[data-testid="pwa-standalone-bar"]').innerText();
    assert.match(previewNote, /Install on a phone is not tested here\. Jatin can test install on his phone\./);
    await shot(page, '375-pwa-installed-preview');

    // Real offline state: load online once, wait for the service worker to control
    // the page (second load), cache the library snapshot, then go offline and reload.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 20000 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15000 });
    await page.waitForTimeout(800);
    assert.ok(await page.evaluate(() => Boolean(localStorage.getItem('galaxy.cachedLibrary.v1'))), 'cached library snapshot saved');
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="offline-banner"]', { timeout: 20000 });
    await page.waitForSelector('[data-testid="library-count"]', { timeout: 20000 });
    const bannerText = await page.locator('[data-testid="offline-banner"]').innerText();
    assert.match(bannerText, /Offline, showing cached library\./);
    assert.equal(await page.locator('[data-testid="library-empty-state"]').count(), 0, 'offline cached library is not an empty state');
    await dismissToasts(page);
    await shot(page, '375-pwa-offline');
    await context.setOffline(false);
  } finally {
    await context.close();
  }
}

async function captureSideBySide(browser, baseUrl) {
  // Two real 720x900 renders of the same screens, side by side in one 1440x900 image.
  const pairs = [
    { name: 'library', setup: async () => {} },
    { name: 'now-playing', setup: startPlayingThenOpenNowPlaying },
  ];
  for (const pair of pairs) {
    for (const direction of ['current', 'prototype']) {
      const context = await browser.newContext({ viewport: { width: 720, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
      await context.addInitScript((dir) => {
        try {
          localStorage.setItem('galaxy.design', dir);
        } catch {
          // ignore
        }
      }, direction);
      const page = await context.newPage();
      try {
        if (pair.name === 'library') {
          await open(page, baseUrl, '/', '[data-testid="library-count"]');
        } else {
          await pair.setup(page, baseUrl);
        }
        if (direction === 'prototype') {
          await page.waitForSelector('[data-testid="prototype-banner"]', { timeout: 10000 });
        }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        await page.screenshot({ path: `/tmp/galaxy-s6-${pair.name}-${direction}.png`, animations: 'disabled', caret: 'hide' });
      } finally {
        await context.close();
      }
    }
    const comp = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const compPage = await comp.newPage();
    try {
      const left = fs.readFileSync(`/tmp/galaxy-s6-${pair.name}-current.png`).toString('base64');
      const right = fs.readFileSync(`/tmp/galaxy-s6-${pair.name}-prototype.png`).toString('base64');
      await compPage.setContent(`<!doctype html><html><body style="margin:0;width:1440px;height:900px;overflow:hidden;background:#120e1e;display:flex">
        <div style="position:relative;width:720px;height:900px;flex:0 0 720px;overflow:hidden">
          <img src="data:image/png;base64,${left}" style="width:720px;height:900px;display:block"/>
          <span style="position:absolute;left:12px;bottom:12px;padding:5px 10px;border-radius:999px;background:rgba(18,14,30,.9);border:1px solid #7b2d8e;color:#f4f0ff;font:600 12px Inter,sans-serif">Current design (default)</span>
        </div>
        <div style="position:relative;width:720px;height:900px;flex:0 0 720px;overflow:hidden">
          <img src="data:image/png;base64,${right}" style="width:720px;height:900px;display:block"/>
          <span style="position:absolute;left:12px;bottom:12px;padding:5px 10px;border-radius:999px;background:rgba(8,19,26,.92);border:1px solid #14b8a6;color:#f1fbfb;font:600 12px Inter,sans-serif">Prototype B — prototype, not final</span>
        </div>
      </body></html>`);
      await compPage.waitForTimeout(250);
      await compPage.screenshot({ path: path.join(OUT_DIR, `1440-redesign-${pair.name}-side-by-side.png`), animations: 'disabled' });
      saved += 1;
      console.log(`  saved 1440-redesign-${pair.name}-side-by-side.png`);
    } finally {
      await comp.close();
    }
  }
}

async function startPlayingThenOpenNowPlaying(page, baseUrl) {
  await startPlaying(page, baseUrl);
  await openNowPlaying(page);
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" before capturing screenshots.');
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const root = tempDir('galaxy-s6-shots-');
  const dataDir = path.join(root, 'data');
  const app = createGalaxyServer({
    dataDir,
    port: 0,
    offline: true,
    searchOptions: { offline: false, fetchImpl: fixtureSearchFetch, fixtureLabel: true },
  });
  await app.start(0);
  try {
    const api = apiClient(app.url);
    const imported = await importFixtureSet(app, api);
    assert.equal(imported.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const duplicate = library.tracks[0];
    assert.ok(duplicate);
    searchPayload = {
      recordings: [
        {
          id: 'shot-rec-free',
          title: 'Open Skies',
          'artist-credit': [{ name: 'Public Domain Players' }],
          releases: [{ title: 'Free Recordings', date: '1999', status: 'Official' }],
          score: 98,
          rights: 'public_domain',
        },
        {
          id: 'shot-rec-unknown',
          title: 'Maybe Later',
          'artist-credit': [{ name: 'The Unclear' }],
          releases: [{ title: 'No Rights Metadata', date: '2004', status: 'Official' }],
          score: 91,
        },
        {
          id: 'shot-rec-blocked',
          title: 'Paid Only',
          'artist-credit': [{ name: 'Commercial Label' }],
          releases: [{ title: 'All Rights Reserved', date: '2008', status: 'Official' }],
          score: 88,
          rights: 'blocked_for_commercial_download',
        },
        {
          id: 'shot-rec-duplicate',
          title: duplicate.title,
          'artist-credit': [{ name: duplicate.artist }],
          releases: [{ title: 'Fixture Album', date: '2020', status: 'Official' }],
          score: 85,
          rights: 'public_domain',
        },
      ],
    };

    const browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
    });
    try {
      console.log('Slice 6 turn 1 desktop 1440x900');
      await captureDesktop(browser, app.url);
      console.log('Slice 6 turn 1 mobile 375x812');
      await captureMobile(browser, app.url);
      console.log('Slice 6 turn 1 redesign side-by-side');
      await captureSideBySide(browser, app.url);
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    for (const file of fs.readdirSync('/tmp').filter((name) => name.startsWith('galaxy-s6-'))) {
      fs.rmSync(path.join('/tmp', file), { force: true });
    }
  }
  console.log(`\nCaptured ${saved} slice 6 screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nSlice 6 screenshot capture failed');
  console.error(error?.stack || error);
  process.exit(1);
});
