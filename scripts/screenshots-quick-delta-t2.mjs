/**
 * Quick delta turn 2 proof and screenshots (items 4 to 7):
 *   - fixture labels in the app (search/add unknown rights, mobile cached-library
 *     preview, YouTube playlist live error wording, research no-model/error states)
 *   - research empty, error, rejected-proposal review detail and explain missing fields
 *   - quality inconclusive and suspect evidence dialog (seeded fixture quality rows)
 *   - mini-player status in Settings and doctor
 *
 * All data is generated fixtures plus labeled seeded fixture plays/quality rows.
 * No live network, live model or live YouTube request is made. No token is shown.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { runResearch } from '../server/research.mjs';
import { buildEvidenceText, saveQuality } from '../server/quality.mjs';
import { classifyYouTubePlaylistError } from '../server/tools.mjs';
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
  if (String(url).includes('musicbrainz.org/ws/2/recording')) {
    return new Response(JSON.stringify(searchPayload), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('fixture mock: not found', { status: 404 });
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
  await page.waitForTimeout(200);
}

async function dismissToasts(page) {
  const buttons = page.locator('button[aria-label="Dismiss notification"]');
  for (let i = 0; i < 6; i += 1) {
    if ((await buttons.count()) === 0) break;
    await buttons.first().click().catch(() => {});
    await page.waitForTimeout(90);
  }
}

async function newContext(browser, width, height, extra = {}) {
  return browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...extra });
}

async function openEditor(page, baseUrl, track) {
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.waitForSelector(`[data-testid="track-row-${track.id}"]`, { timeout: 15000 });
  const row = page.locator(`[data-testid="track-row-${track.id}"]`);
  await row.scrollIntoViewIfNeeded();
  await page.locator(`[data-testid="track-menu-${track.id}"]`).click();
  await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
  await page.waitForSelector('[data-testid="metadata-extra"]', { timeout: 15000 });
  await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('[data-testid="research-track-panel"]', { timeout: 15000 });
}

async function closeEditor(page) {
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 10000 });
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist/index.html is missing. Run "npm run build" first.');
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Plain labels for live YouTube playlist errors fail before any download.
  const liveErrors = [
    ['ERROR: Private video. Sign in if you have access', 'playlist_private', /private/i],
    ['ERROR: [youtube:tab] This playlist does not exist or was removed', 'playlist_deleted', /deleted/i],
    ['ERROR: The uploader has not made this video available in your country', 'playlist_region_locked', /region locked/i],
    ['ERROR: Sign in to confirm your age', 'playlist_age_restricted', /age restricted/i],
  ];
  for (const [stderr, code, message] of liveErrors) {
    const result = classifyYouTubePlaylistError(stderr);
    assert.equal(result.code, code);
    assert.match(result.message, message);
    assert.match(result.recovery, /Nothing was downloaded/);
  }
  console.log('  youtube playlist live errors: private, deleted, region locked and age restricted read plainly, nothing downloaded');

  const root = tempDir('galaxy-quick-delta-t2-');
  const app = createGalaxyServer({
    dataDir: path.join(root, 'data'),
    port: 0,
    offline: true,
    searchOptions: { offline: false, fetchImpl: fixtureSearchFetch, fixtureLabel: true },
  });
  await app.start(0);
  const api = apiClient(app.url);
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });

  try {
    const imported = await importFixtureSet(app, api);
    assert.equal(imported.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const duplicate = library.tracks[0];
    const paper = library.tracks.find((t) => t.title === 'Paper Satellites') || library.tracks[1];
    const inconclusiveTrack = library.tracks.find((t) => t.title === 'First Light') || library.tracks[0];
    const suspectTrack = library.tracks.find((t) => t.title === 'Track 09' && t.id !== paper.id) || library.tracks.find((t) => t.id !== inconclusiveTrack.id && t.id !== paper.id);

    searchPayload = {
      recordings: [
        { id: 't2-free', title: 'Open Skies', 'artist-credit': [{ name: 'Public Domain Players' }], releases: [{ title: 'Free Recordings', date: '1999', status: 'Official' }], score: 98, rights: 'public_domain' },
        { id: 't2-unknown', title: 'Maybe Later', 'artist-credit': [{ name: 'The Unclear' }], releases: [{ title: 'No Rights Metadata', date: '2004', status: 'Official' }], score: 91 },
        { id: 't2-dup', title: duplicate.title, 'artist-credit': [{ name: duplicate.artist }], releases: [{ title: 'Fixture Album', date: '2020', status: 'Official' }], score: 85, rights: 'public_domain' },
      ],
    };

    // ---------- Desktop 1440 ----------
    const desktop = await newContext(browser, 1440, 900);
    const page = await desktop.newPage();
    try {
      console.log('Item 4: search/add unknown rights says no download');
      await open(page, app.url, '/', '[data-testid="library-count"]');
      const panel = page.locator('[data-testid="search-add-panel"]');
      await panel.scrollIntoViewIfNeeded();
      await page.locator('[data-testid="search-add-title"]').fill('Open Skies');
      await page.locator('[data-testid="search-add-artist"]').fill('Public Domain Players');
      await page.locator('[data-testid="search-add-submit"]').click();
      await page.waitForSelector('[data-testid="search-add-result-1"]', { timeout: 15000 });
      assert.match(await page.locator('[data-testid="search-add-unknown-no-download-1"]').innerText(), /Unknown rights: wishlist only\. No download happens\./);
      await page.locator('[data-testid="search-add-btn-0"]').click();
      await page.waitForSelector('[data-testid="search-wishlist-entry-0"]', { timeout: 10000 });
      if (await page.locator('[data-testid="search-add-btn-1"]').isEnabled()) {
        await page.locator('[data-testid="search-add-btn-1"]').click();
        await page.waitForSelector('[data-testid="search-wishlist-entry-1"]', { timeout: 10000 });
      }
      const wishlist = await page.locator('[data-testid="search-add-wishlist"]').innerText();
      assert.match(wishlist, /wishlist only, never a download/);
      assert.match(wishlist, /Wishlist entry only\. Not downloaded\./);
      assert.equal(await page.locator('[data-testid="search-add-panel"]').innerText().then((t) => /never downloads a file/i.test(t)), true, 'panel says it never downloads a file');
      await dismissToasts(page);
      await panel.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 18));
      await page.waitForTimeout(250);
      await shot(page, '1440-search-add-unknown-no-download');

      console.log('Item 5: research no model, model offline with retry, rejected review detail, explain missing fields');
      await api.patch('/api/settings', { researchLane: 'none' });
      await openEditor(page, app.url, paper);
      await page.waitForSelector('[data-testid="research-unavailable"]', { timeout: 15000 });
      const noModel = await page.locator('[data-testid="research-track-panel"]').innerText();
      assert.match(noModel, /Research unavailable/);
      assert.match(noModel, /Ollama or llama\.cpp/);
      assert.match(noModel, /Enrich \(deterministic rules\) still works without one/);
      assert.equal(await page.locator('[data-testid="enrich-track"]').isEnabled(), true, 'deterministic Enrich still works with no model');
      assert.equal(await page.locator('[data-testid="research-retry"]').count(), 1, 'retry is offered');
      await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, '1440-research-no-model');
      await closeEditor(page);

      await api.patch('/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:9', researchModel: 'qwen2.5:7b-instruct' });
      const beforeRow = JSON.stringify((await api.get('/api/library')).body.tracks.find((t) => t.id === paper.id));
      await openEditor(page, app.url, paper);
      await page.waitForSelector('[data-testid="research-unavailable"]', { timeout: 15000 });
      const offlineText = await page.locator('[data-testid="research-unavailable"]').innerText();
      assert.match(offlineText, /Research unavailable/);
      assert.match(offlineText, /Connection refused|Not reachable|No answer/);
      assert.match(offlineText, /Cached sources were kept/i);
      await page.locator('[data-testid="research-retry"]').click();
      await page.waitForFunction(() => /unavailable/i.test(document.querySelector('[data-testid="research-job-log"]')?.innerText || ''), null, { timeout: 20000 });
      const retryJob = await page.locator('[data-testid="research-job-log"]').innerText();
      assert.match(retryJob, /unavailable/);
      assert.match(retryJob, /local/);
      assert.equal(await page.locator('[data-testid="research-track-panel"]').innerText().then((t) => /No result was invented/i.test(t)), true, 'no result invented on failure');
      const afterRow = JSON.stringify((await api.get('/api/library')).body.tracks.find((t) => t.id === paper.id));
      assert.equal(beforeRow, afterRow, 'failed research never changes the track row');
      await dismissToasts(page);
      await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, '1440-research-error');
      await closeEditor(page);

      // Validator rejection stored on the queued review detail, nothing applied.
      const source = {
        url: 'fixture://validator-reject-proof',
        title: 'Fixture transcript (not live)',
        tier: 'reference',
        fixture: true,
        excerpt: '[FIXTURE - not live] Paper Satellites is an unreleased demo. Leaked on March 14, 2022.',
      };
      const cite = (quote) => ({ url: source.url, quote });
      const summary = await runResearch(app.store, paper.id, {
        fixture: {
          sources: [source],
          transcript: {
            fields: {
              release_status: { value: 'leaked', citation: cite('Paper Satellites is an unreleased demo.'), confidence: 60 },
              leaked_date: { value: '1999-01-01', citation: cite('Leaked on January 1, 1999.'), confidence: 60 },
            },
          },
        },
      });
      assert.ok(summary.reviewId, 'fixture research queued a review');
      assert.ok(summary.rejected.length >= 1, 'validator rejected the uncited date');
      const reviewId = summary.reviewId;
      await open(page, app.url, '/review', '[data-testid="review-list"]');
      await page.waitForSelector(`[data-testid="review-card-${reviewId}"]`, { timeout: 15000 });
      await page.waitForSelector(`[data-testid="review-rejected-${reviewId}"]`, { timeout: 10000 });
      const rejectedText = await page.locator(`[data-testid="review-rejected-${reviewId}"]`).innerText();
      assert.match(rejectedText, /Rejected proposals \(not applied\)/i);
      assert.match(rejectedText, /Reason: .*quote|Reason: .*injection|quote_not_in_excerpt|prompt_injection_detected/);
      assert.match(rejectedText, /track row is unchanged/i);
      assert.equal(await page.locator(`[data-testid="review-citations-${reviewId}"]`).innerText().then((t) => /1999-01-01/.test(t)), false, 'rejected value is not shown as a citation');
      await page.locator(`[data-testid="review-rejected-${reviewId}"]`).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, '1440-review-rejected-reason');

      // Explain drawer shows the missing fields. Run deterministic enrich first so provenance fields exist.
      const enriched = await api.post(`/api/tracks/${paper.id}/enrich`, {});
      assert.ok(enriched.status === 200 || enriched.status === 201, `deterministic enrich still works: ${enriched.status}`);
      await openEditor(page, app.url, paper);
      const explainButton = page.locator('[data-testid^="explain-field-"]').first();
      await explainButton.scrollIntoViewIfNeeded();
      await explainButton.click();
      await page.waitForSelector('[data-testid="explain-drawer"]', { timeout: 10000 });
      await page.waitForSelector('[data-testid="explain-missing"]', { timeout: 10000 });
      const missingText = await page.locator('[data-testid="explain-missing"]').innerText();
      assert.match(missingText, /Missing fields/);
      assert.match(missingText, /stay unknown/);
      await page.locator('[data-testid="explain-drawer"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shot(page, '1440-explain-missing-fields');
      await closeEditor(page);

      // Honest empty review queue after rejecting the pending research review.
      const rejectRes = await api.post(`/api/reviews/${reviewId}/reject`, {});
      assert.ok(rejectRes.status === 200 || rejectRes.status === 201);
      await open(page, app.url, '/review', '[data-testid="review-empty-state"]');
      assert.match(await page.locator('[data-testid="review-empty-state"]').innerText(), /Nothing to review/);
      await dismissToasts(page);
      await shot(page, '1440-review-empty');

      console.log('Item 6: quality inconclusive and suspect evidence dialogs');
      const now = new Date().toISOString();
      const inconclusiveQuality = {
        codec: 'flac',
        container: 'flac',
        bitDepth: 16,
        sampleRate: 44100,
        bitrate: null,
        encoder: null,
        sourceCeiling: 'lossless_source',
        acquisitionSource: 'unknown',
        transformations: [],
        qualityLabel: 'lossless_container_unverified',
        spectralCutoffHz: 17520,
        spectralShelfDbPerKhz: 4.2,
        spectralConfidence: 'inconclusive',
        spectrogramFile: null,
        analyzedAt: now,
        qualityNotes: 'The spectrum rolls off near 17.5 kHz, but the shelf (4 dB per kHz) is not steep enough to call it a transcode. This fits a dark, filtered, vinyl or vintage master.',
      };
      saveQuality(app.store, inconclusiveTrack.id, inconclusiveQuality);
      await openEditor(page, app.url, inconclusiveTrack);
      await page.waitForSelector('[data-testid="open-quality-evidence"]', { timeout: 15000 });
      await page.locator('[data-testid="open-quality-evidence"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.locator('[data-testid="open-quality-evidence"]').click();
      await page.waitForSelector('[data-testid="quality-evidence-content"]', { timeout: 15000 });
      assert.equal(await page.locator('[data-testid="evidence-label"]').getAttribute('data-label'), 'lossless_container_unverified');
      const inconclusiveText = await page.locator('[data-testid="quality-evidence-dialog"]').innerText();
      assert.match(inconclusiveText, /Evidence is not enough/);
      assert.match(inconclusiveText, /Dark, lo-fi, vinyl and quiet audio can look like a transcode\. Galaxy will not guess\./);
      assert.match(await page.locator('[data-testid="evidence-cutoff"]').innerText(), /kHz/);
      assert.match(await page.locator('[data-testid="evidence-shelf"]').innerText(), /dB per kHz/);
      assert.match(await page.locator('[data-testid="evidence-confidence"]').innerText(), /Inconclusive/i);
      assert.match(await page.locator('[data-testid="evidence-ceiling"]').innerText(), /Source ceiling:/);
      assert.match(await page.locator('[data-testid="evidence-transformations"]').innerText(), /None recorded/);
      assert.match(await page.locator('[data-testid="evidence-verify"]').innerText(), /What would verify a lossless origin/i);
      await shot(page, '1440-quality-inconclusive');
      await page.locator('[data-testid="quality-evidence-close"]').click();
      await page.waitForSelector('[data-testid="quality-evidence-dialog"]', { state: 'hidden', timeout: 10000 });
      await closeEditor(page);

      const suspectQuality = {
        ...inconclusiveQuality,
        transformations: ['likely_lossy_ancestor'],
        qualityLabel: 'suspect_transcode',
        spectralCutoffHz: 16760,
        spectralShelfDbPerKhz: 95.3,
        spectralConfidence: 'likely_transcode',
      };
      suspectQuality.qualityNotes = buildEvidenceText('suspect_transcode', suspectQuality);
      saveQuality(app.store, suspectTrack.id, suspectQuality);
      await openEditor(page, app.url, suspectTrack);
      await page.waitForSelector('[data-testid="open-quality-evidence"]', { timeout: 15000 });
      await page.locator('[data-testid="open-quality-evidence"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.locator('[data-testid="open-quality-evidence"]').click();
      await page.waitForSelector('[data-testid="quality-evidence-content"]', { timeout: 15000 });
      assert.equal(await page.locator('[data-testid="evidence-label"]').getAttribute('data-label'), 'suspect_transcode');
      const suspectText = await page.locator('[data-testid="quality-evidence-dialog"]').innerText();
      assert.match(suspectText, /evidence wording, not a verdict/i);
      assert.match(suspectText, /never changes, deletes or replaces the audio file/i);
      assert.match(await page.locator('[data-testid="evidence-transformations"]').innerText(), /likely lossy ancestor/);
      assert.equal(/\bFAKE\b/.test(suspectText), false, 'no FAKE stamp in suspect wording');
      assert.equal(await page.locator('[data-testid="evidence-inconclusive"]').count(), 0, 'suspect evidence is not labeled inconclusive');
      await shot(page, '1440-quality-suspect');
      await page.locator('[data-testid="quality-evidence-close"]').click();
      await page.waitForSelector('[data-testid="quality-evidence-dialog"]', { state: 'hidden', timeout: 10000 });
      await closeEditor(page);

      console.log('Item 7: mini-player status in Settings and doctor');
      const doctor = (await api.get('/api/doctor')).body;
      assert.match(doctor.miniPlayer.routePreview, /available/);
      assert.match(doctor.miniPlayer.nativeShell, /unproven/);
      assert.match(doctor.modes.join(' '), /Mini-player|Research:/);
      await open(page, app.url, '/settings', '[data-testid="mini-player-status"]');
      await page.locator('[data-testid="mini-player-status"]').scrollIntoViewIfNeeded();
      const statusText = await page.locator('[data-testid="mini-player-status"]').innerText();
      assert.match(statusText, /Route preview available at \/mini-player/);
      assert.match(statusText, /unproven until the Windows compile/);
      await dismissToasts(page);
      await page.locator('[data-testid="mini-player-status"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(page, '1440-settings-mini-player-status');

      // No placeholder text ships as product copy on key screens.
      for (const route of ['/', '/add', '/settings', '/review', '/taste', '/now-playing']) {
        await open(page, app.url, route, null);
        await page.waitForTimeout(350);
        const text = await page.locator('body').innerText();
        assert.equal(/lorem ipsum|coming soon|placeholder text|\bTODO\b/i.test(text), false, `no placeholder copy on ${route}`);
      }
      console.log('  no placeholder copy on library, add, settings, review, taste and now playing');
    } finally {
      await desktop.close();
    }

    // ---------- Desktop 375 ----------
    const mobile = await newContext(browser, 375, 812, { isMobile: true, hasTouch: true });
    const mpage = await mobile.newPage();
    try {
      console.log('Item 4/5/7 mobile 375x812 labels and states');
      await open(mpage, app.url, '/', '[data-testid="library-count"]');
      await mpage.waitForSelector(`[data-testid="track-row-${paper.id}"]`, { timeout: 15000 });
      await openEditor(mpage, app.url, paper);
      await mpage.waitForSelector('[data-testid="research-unavailable"]', { timeout: 15000 });
      await mpage.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await dismissToasts(mpage);
      await shot(mpage, '375-research-error');
      await mpage.getByRole('button', { name: 'Cancel' }).click();
      await mpage.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 10000 });

      // No model state.
      await api.patch('/api/settings', { researchLane: 'none' });
      await openEditor(mpage, app.url, paper);
      await mpage.waitForSelector('[data-testid="research-unavailable"]', { timeout: 15000 });
      assert.match(await mpage.locator('[data-testid="research-track-panel"]').innerText(), /Enrich \(deterministic rules\) still works without one/);
      await mpage.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(mpage, '375-research-no-model');
      await mpage.getByRole('button', { name: 'Cancel' }).click();
      await mpage.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden', timeout: 10000 });
      await api.patch('/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' });

      // Mini-player status and mobile cached-library preview label.
      await open(mpage, app.url, '/settings', '[data-testid="mini-player-status"]');
      await dismissToasts(mpage);
      await mpage.locator('[data-testid="mini-player-status"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(mpage, '375-settings-mini-player-status');
    } finally {
      await mobile.close();
    }

    const pwa = await newContext(browser, 375, 812, { isMobile: true, hasTouch: true });
    await pwa.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        if (query === '(display-mode: standalone)') {
          return { matches: true, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false };
        }
        return original(query);
      };
    });
    const ppage = await pwa.newPage();
    try {
      await open(ppage, app.url, '/?source=pwa', '[data-testid="pwa-standalone-bar"]');
      await ppage.waitForSelector('[data-testid="library-count"]', { timeout: 15000 });
      const bar = await ppage.locator('[data-testid="pwa-standalone-bar"]').innerText();
      assert.match(bar, /Cached library preview/);
      assert.match(bar, /Cached library preview only\. Not streaming or sync of the same library\./);
      assert.equal(/same library streaming|syncs your library|stream from your PC/i.test(bar), false, 'no streaming or sync claim');
      await dismissToasts(ppage);
      await shot(ppage, '375-pwa-cached-preview-label');
    } finally {
      await pwa.close();
    }
  } finally {
    await browser.close();
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nQuick delta turn 2 proof passed; captured ${saved} screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nQuick delta turn 2 proof failed');
  console.error(error?.stack || error);
  process.exit(1);
});
