/**
 * Captures the documentation screenshots for Galaxy Music Library.
 *
 * Uses a throwaway data directory populated with the generated fixtures, one
 * allowed-link import (yt-dlp transport stubbed, as in the E2E suite), two
 * playlists and a handful of counted plays so every screen shows real content.
 * Screenshots are written to docs/screenshots/ at 1440x900 and 375x812.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { FIXTURES, ROOT, apiClient, createFakeYtDlp, fixturePath, importFixtureSet, tempDir } from '../tests/helpers.mjs';
import { applyFieldWithProvenance, applySourceList, recordRejected } from '../server/provenance.mjs';
import { analyzeTrackQuality } from '../server/quality.mjs';
import { generateQualityFixtureSet } from './quality-fixtures.mjs';

process.env.GALAXY_OFFLINE = '1';

const OUT_DIR = path.join(ROOT, 'docs', 'screenshots');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

function chromePath() {
  const found = CHROME_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Chrome or Edge executable found. Set CHROME_PATH to generate screenshots.');
  return found;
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
  if (result.status !== 0 || !fs.existsSync(out)) throw new Error(`Could not generate link source with ffmpeg: ${result.stderr || result.error}`);
  return out;
}

let saved = 0;
let expectedLibraryCount = 13;
let liveMatchedTitle = null;
let qualityVerifiedTitle = null;
let qualitySuspectTitle = null;
let upgradeTargetId = null;
let upgradeTargetTitle = 'Harbor Lights';
let upgradeSourceIds = [];
let appRef = null;
let researchTargetId = null;
let researchUiTargetId = null;
let researchReviewId = null;

// Mock loopback model endpoint and mock source page for the Research button screenshots.
// No live model and no live web request happen in this script.
const researchMock = { mode: 'model', delayMs: 0, ready: false };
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
async function researchMockFetch(url) {
  const target = String(url);
  if (target.endsWith('/api/tags')) {
    if (!researchMock.ready) return mockHttpResponse(404, 'mock endpoint off', 'text/plain');
    return mockHttpResponse(200, { models: [{ name: 'qwen2.5:7b-instruct' }] });
  }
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

async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(550);
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: 'disabled', caret: 'hide' });
  saved += 1;
  console.log(`  saved ${name}.png`);
}

async function open(page, baseUrl, pathname, selector) {
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'domcontentloaded' });
  if (selector) await page.waitForSelector(selector, { timeout: 20000 });
  await page.waitForTimeout(350);
}

async function openTrackEditor(page, baseUrl, title) {
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="library-count"]', { timeout: 20000 });
  const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: title }).first();
  await row.scrollIntoViewIfNeeded();
  const idAttr = await row.getAttribute('data-track-id');
  await row.locator(`[data-testid="track-menu-${idAttr}"]`).click();
  await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]', { timeout: 15000 });
  await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('[data-testid="research-track-panel"]', { timeout: 15000 });
}

async function patchJson(baseUrl, pathname, body, method = 'PATCH') {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  assert.ok(response.status === 200 || response.status === 201, `${method} ${pathname} -> ${response.status}`);
  return response.json();
}

function watchErrors(page, label) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} console: ${message.text()}`);
  });
  return errors;
}

async function capturePopulated(context, baseUrl, label) {
  const page = await context.newPage();
  const errors = watchErrors(page, label);
  const isMobile = label === '375';

  // Library (primary screen)
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.waitForFunction((expected) => document.querySelector('[data-testid="library-count"]')?.textContent === expected, `${expectedLibraryCount} tracks`, { timeout: 15000 });
  await shot(page, `${label}-library`);

  // Review queue (two pending inbox suggestions)
  await open(page, baseUrl, '/review', '[data-testid="review-list"]');
  await page.waitForSelector('[data-testid^="review-card-"]');
  await shot(page, `${label}-review-queue`);

  // Albums
  await open(page, baseUrl, '/albums', '[data-testid="album-grid"]');
  await shot(page, `${label}-albums`);

  // Album detail
  const orbit = page.locator('[data-testid^="album-card-"]').filter({ hasText: 'Orbit Sketches' }).first();
  await orbit.scrollIntoViewIfNeeded();
  await orbit.click();
  await page.waitForSelector('[data-testid="album-tracklist"]');
  await page.waitForTimeout(450);
  await shot(page, `${label}-album`);

  // Playlists
  await open(page, baseUrl, '/playlists', '[data-testid="playlist-grid"]');
  await shot(page, `${label}-playlists`);

  // Playlist detail
  const orbitPlaylist = page.locator('[data-testid^="playlist-card-"]').filter({ hasText: 'Late night orbit' }).first();
  await orbitPlaylist.scrollIntoViewIfNeeded();
  await orbitPlaylist.click();
  await page.waitForSelector('[data-testid="playlist-tracklist"]');
  await page.waitForTimeout(450);
  await shot(page, `${label}-playlist`);

  // Search with grouped results
  await open(page, baseUrl, '/search', '[data-testid="search-input"]');
  await page.locator('[data-testid="search-input"]').fill('tidal');
  await page.waitForSelector('[data-testid="search-results"]');
  await page.waitForFunction(() => /for “tidal”/.test(document.querySelector('[data-testid="search-count"]')?.textContent || ''), null, { timeout: 10000 });
  await shot(page, `${label}-search`);

  // Search that matches a lyric line from a sidecar .lrc file
  await page.locator('[data-testid="search-input"]').fill('passing through');
  await page.waitForSelector('[data-testid="lyrics-hits"]');
  await page.waitForFunction(() => /1 result for “passing through”/.test(document.querySelector('[data-testid="search-count"]')?.textContent || ''), null, { timeout: 10000 });
  await shot(page, `${label}-search-lyrics`);

  // Add Music (both dropzone and the permitted-link form)
  await open(page, baseUrl, '/add', '[data-testid="dropzone"]');
  await page.waitForSelector('[data-testid="youtube-url"]');
  await shot(page, `${label}-add-music`);

  // Now Playing with a live queue
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  const firstLight = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'First Light' }).first();
  await firstLight.locator('[data-testid^="track-play-"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="player-toggle"]')?.getAttribute('aria-label') === 'Pause', null, { timeout: 15000 });
  // At 375 px the queue button is hidden; the player artwork button opens Now Playing.
  if (isMobile) {
    await page.locator('[data-testid="player-bar"] button[aria-label="Open now playing"]').click();
  } else {
    await page.locator('[data-testid="open-queue"]').click();
  }
  await page.waitForURL('**/now-playing');
  await page.waitForSelector('[data-testid="now-playing-title"]');
  await page
    .waitForFunction(
      () => {
        const text = document.querySelector('[data-testid="player-current-time"]')?.textContent || '0:00';
        const [minutes, seconds] = text.split(':').map(Number);
        return (minutes || 0) * 60 + (seconds || 0) >= 3;
      },
      null,
      { timeout: 15000 },
    )
    .catch(() => {});
  await shot(page, `${label}-now-playing`);

  // Equalizer, crossfade, and ReplayGain panel with the Bass preset applied
  await page.waitForSelector('[data-testid="eq-panel"]', { timeout: 10000 });
  await page.locator('[data-testid="eq-preset-bass"]').scrollIntoViewIfNeeded();
  await page.locator('[data-testid="eq-preset-bass"]').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="eq-preset-bass"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 8000 });
  await page.waitForTimeout(450);
  await page.locator('[data-testid="eq-panel"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(350);
  await shot(page, `${label}-eq`);

  // Lyrics panel with synced lines and offset controls
  await page.waitForSelector('[data-testid="lyrics-synced"]', { timeout: 10000 }).catch(() => {});
  await page.locator('[data-testid="lyrics-panel"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  await shot(page, `${label}-lyrics`);
  const nowToggle = page.locator('[data-testid="now-playing-toggle"]');
  if ((await nowToggle.getAttribute('aria-label')) === 'Pause') await nowToggle.click();
  await page.waitForTimeout(300);

  // Stats
  await open(page, baseUrl, '/stats', '[data-testid="stats-content"]');
  await shot(page, `${label}-stats`);
  await page.locator('[data-testid="chart-range-30"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="daily-chart"] > div').length === 30, null, { timeout: 5000 });
  await shot(page, `${label}-stats-30-days`);

  // Settings
  await open(page, baseUrl, '/settings', '[data-testid="library-dir"]');
  await shot(page, `${label}-settings`);

  // Inbox settings (folder, watcher switch, scan summary)
  await page.locator('[data-testid="inbox-settings"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  await shot(page, `${label}-inbox-settings`);

  // Enrichment readiness empty state (schema v6)
  await page.locator('[data-testid="enrichment-settings"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(500);
  await shot(page, `${label}-enrichment-settings`);

  // AI and MCP settings: panel top (status, masked token, permissions, vault) and lower part (clients, audit)
  await open(page, baseUrl, '/settings', '[data-testid="mcp-settings"]');
  await page.locator('[data-testid="mcp-settings"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(500);
  await shot(page, `${label}-mcp-settings`);
  await page.locator('[data-testid="mcp-clients"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(500);
  await shot(page, `${label}-mcp-clients`);
  await page.locator('[data-testid="mcp-audit"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(500);
  await shot(page, `${label}-mcp-audit`);

  // Metadata editor open on the low-confidence fixture
  await open(page, baseUrl, '/?filter=review', '[data-testid="library-count"]');
  await page.waitForFunction((expected) => new RegExp(`Showing 4 of ${expected} tracks`).test(document.querySelector('[data-testid="library-count"]')?.textContent || ''), expectedLibraryCount, { timeout: 15000 });
  const flagged = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Track 09' }).first();
  const flaggedId = await flagged.getAttribute('data-track-id');
  await flagged.scrollIntoViewIfNeeded();
  await flagged.locator(`[data-testid="track-menu-${flaggedId}"]`).click();
  await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]');
  await page.waitForTimeout(500);
  await shot(page, `${label}-metadata-editor`);
  // Library knowledge further down the dialog.
  await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await shot(page, `${label}-track-details`);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });

  // Explain drawer on an enriched track with a citation and a rejected alternative.
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.waitForFunction((expected) => document.querySelector('[data-testid="library-count"]')?.textContent === expected, `${expectedLibraryCount} tracks`, { timeout: 15000 });
  const afterglowRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: 'Afterglow' }).first();
  await afterglowRow.scrollIntoViewIfNeeded();
  const afterglowId = await afterglowRow.getAttribute('data-track-id');
  await afterglowRow.locator(`[data-testid="track-menu-${afterglowId}"]`).click();
  await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]');
  await page.waitForSelector('[data-testid="completeness-score"]', { timeout: 10000 });
  await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
  // Credits and samples panel with user provenance.
  await page.waitForSelector('[data-testid="credits-list"]', { timeout: 10000 });
  await page.locator('[data-testid="extra-credits"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(450);
  await shot(page, `${label}-credits-samples`);
  await page.locator('[data-testid="explain-field-leaked_date"]').scrollIntoViewIfNeeded();
  await page.waitForSelector('[data-testid="explain-field-leaked_date"]', { timeout: 10000 });
  await page.locator('[data-testid="explain-field-leaked_date"]').click();
  await page.waitForSelector('[data-testid="explain-drawer"]');
  await page.locator('[data-testid="explain-drawer"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
  await page.waitForTimeout(450);
  await shot(page, `${label}-explain-drawer`);
  await page.locator('[data-testid="explain-close"]').click();
  await page.waitForSelector('[data-testid="explain-drawer"]', { state: 'detached' });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });

  // Live-matched track from the real-title pass: MusicBrainz provenance rows captured on the live run.
  if (liveMatchedTitle) {
    const liveRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: liveMatchedTitle }).first();
    await liveRow.scrollIntoViewIfNeeded();
    const liveRowId = await liveRow.getAttribute('data-track-id');
    await liveRow.locator(`[data-testid="track-menu-${liveRowId}"]`).click();
    await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="explain-field-album"]', { timeout: 10000 });
    await page.locator('[data-testid="metadata-extra"]').scrollIntoViewIfNeeded();
    await page.locator('[data-testid="explain-field-album"]').click();
    await page.waitForSelector('[data-testid="explain-drawer"]');
    await page.locator('[data-testid="explain-drawer"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.evaluate((offset) => window.scrollBy(0, -offset), isMobile ? 156 : 10);
    await page.waitForTimeout(450);
    await shot(page, `${label}-live-match`);
    await page.locator('[data-testid="explain-close"]').click();
    await page.waitForSelector('[data-testid="explain-drawer"]', { state: 'detached' });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });
  }

  // Quality signal card screenshots: live verified FLAC and suspect transcode FLAC.
  for (const [title, shotName] of [
    [qualityVerifiedTitle, `${label}-quality-verified`],
    [qualitySuspectTitle, `${label}-quality-suspect`],
  ]) {
    if (!title) continue;
    await open(page, baseUrl, '/', '[data-testid="library-filter-input"]');
    await page.waitForFunction((expected) => document.querySelector('[data-testid="library-count"]')?.textContent === expected, `${expectedLibraryCount} tracks`, { timeout: 15000 });
    await page.locator('[data-testid="library-filter-input"]').fill(title);
    const row = page.locator('[data-testid^="track-row-"]').filter({ hasText: title }).first();
    await row.waitFor({ timeout: 10000 });
    const rowId = await row.getAttribute('data-track-id');
    await row.locator(`[data-testid="track-menu-${rowId}"]`).click();
    await page.getByRole('menuitem', { name: 'Edit metadata' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]');
    await page.waitForSelector('[data-testid="extra-quality"]', { timeout: 10000 });
    await page.locator('[data-testid="extra-quality"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await shot(page, shotName);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[data-testid="metadata-dialog"]', { state: 'hidden' });
    await page.locator('[data-testid="library-filter-input"]').fill('');
    await page.waitForFunction((expected) => document.querySelector('[data-testid="library-count"]')?.textContent === expected, `${expectedLibraryCount} tracks`, { timeout: 15000 });
  }

  // Quality surfaces (Slice 3, turn 2): row badges, album summary, quality filters and evidence view.
  await open(page, baseUrl, '/?q=Signal%20and%20Noise', '[data-testid="library-filter-input"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="track-row-"]').length === 3, null, { timeout: 15000 });
  if (isMobile) {
    await page.locator('[data-testid^="track-row-"]').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
  }
  await shot(page, `${label}-quality-row-badges`);

  await open(page, baseUrl, '/albums', '[data-testid="album-grid"]');
  const signalAlbum = page.locator('[data-testid^="album-card-"]').filter({ hasText: 'Signal and Noise' }).first();
  await signalAlbum.scrollIntoViewIfNeeded();
  await signalAlbum.click();
  await page.waitForSelector('[data-testid="album-quality-summary"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="album-tracklist"]');
  await page.waitForTimeout(400);
  await shot(page, `${label}-quality-album-summary`);

  await open(page, baseUrl, '/?lossless=1&verified=1', '[data-testid="library-count"]');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="quality-filter-lossless"]')?.getAttribute('aria-pressed') === 'true' &&
      document.querySelector('[data-testid="quality-filter-verified"]')?.getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 10000 },
  );
  if (isMobile) {
    await page.locator('[data-testid="quality-filter-lossless"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(400);
  await shot(page, `${label}-quality-filters`);

  if (qualitySuspectTitle) {
    await open(page, baseUrl, `/?q=${encodeURIComponent(qualitySuspectTitle)}`, '[data-testid="library-filter-input"]');
    const suspectRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: qualitySuspectTitle }).first();
    await suspectRow.waitFor({ timeout: 10000 });
    const suspectId = await suspectRow.getAttribute('data-track-id');
    await suspectRow.locator(`[data-testid="track-menu-${suspectId}"]`).click();
    await page.getByRole('menuitem', { name: 'Quality evidence' }).click();
    await page.waitForSelector('[data-testid="quality-evidence-dialog"]');
    await page.waitForSelector('[data-testid="quality-evidence-content"]', { timeout: 10000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="evidence-spectrogram"]');
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 10000 });
    await page.waitForTimeout(500);
    await shot(page, `${label}-quality-evidence`);
    await page.locator('[data-testid="quality-evidence-close"]').click();
    await page.waitForSelector('[data-testid="quality-evidence-dialog"]', { state: 'hidden' });
  }

  // Batch editor with a preview diff (dialog is cancelled, nothing is written)
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.waitForSelector('[data-testid="open-batch-edit"]');
  await page.locator('[data-testid="open-batch-edit"]').click();
  await page.waitForSelector('[data-testid="batch-dialog"]');
  await page.locator('[data-testid="batch-field-genre"]').fill('Electronic');
  await page.locator('[data-testid="batch-preview"]').click();
  await page.waitForSelector('[data-testid="batch-preview-result"]', { timeout: 15000 });
  await page.waitForTimeout(450);
  await shot(page, `${label}-batch-editor`);
  await page.locator('[data-testid="batch-dialog"]').getByRole('button', { name: 'Close', exact: true }).click();
  await page.waitForSelector('[data-testid="batch-dialog"]', { state: 'hidden' });

  // Smart view: Liked Songs
  await open(page, baseUrl, '/views/liked', '[data-testid="smart-view-tracklist"]');
  await shot(page, `${label}-smart-view`);

  // Artist view reached from search
  await open(page, baseUrl, '/search', '[data-testid="search-input"]');
  await page.locator('[data-testid="search-input"]').fill('Mira Sol');
  await page.waitForSelector('[data-testid="search-artists"]');
  await page.locator('[data-testid^="artist-result-"]').first().click();
  await page.waitForSelector('[data-testid="artist-all-tracks"]');
  await page.waitForTimeout(450);
  await shot(page, `${label}-artist`);

  // M3U8 import with a missing-file report
  const libraryNow = await (await fetch(`${baseUrl}/api/library`)).json();
  const ferryNow = libraryNow.playlists.find((entry) => entry.name === 'Ferry finds');
  const exportedM3u = await (await fetch(`${baseUrl}/api/playlists/${ferryNow.id}/export.m3u8`)).text();
  const importText = `${exportedM3u.replace('#PLAYLIST:Ferry finds', '#PLAYLIST:Ferry finds copy')}#EXTINF:200,Ghost Artist - Missing Track\nGhost Artist/Nowhere/99 - Missing Track.mp3\n`;
  await open(page, baseUrl, '/playlists', '[data-testid="playlist-grid"]');
  await page.locator('[data-testid="import-m3u8-open"]').click();
  await page.waitForSelector('[data-testid="import-m3u8-dialog"]');
  await page.locator('[data-testid="m3u8-content"]').fill(importText);
  await page.locator('[data-testid="m3u8-name"]').fill('Ferry finds copy');
  await page.locator('[data-testid="m3u8-submit"]').click();
  await page.waitForSelector('[data-testid="m3u8-result"]', { timeout: 10000 });
  await page.waitForTimeout(350);
  await shot(page, `${label}-playlist-import`);
  await page.locator('[data-testid="import-m3u8-dialog"]').getByRole('button', { name: 'Close', exact: true }).click();
  await page.waitForSelector('[data-testid="import-m3u8-dialog"]', { state: 'hidden' });

  // Slice 3 turn 3: upgrade queue, replace dialog with archive and undo, storage budget panel.
  if (upgradeTargetId) {
    await open(page, baseUrl, '/upgrade', '[data-testid="upgrade-candidates"]');
    await page.waitForSelector(`[data-testid="upgrade-candidate-${upgradeTargetId}"]`, { timeout: 15000 });
    await page.evaluate((id) => {
      const card = document.querySelector(`[data-testid="upgrade-candidate-${id}"]`);
      card?.scrollIntoView({ block: 'start' });
      window.scrollBy(0, window.innerWidth < 640 ? -150 : -24);
    }, upgradeTargetId);
    await page.waitForTimeout(450);
    await shot(page, `${label}-upgrade-queue`);

    await page.locator(`[data-testid="replace-track-${upgradeTargetId}"]`).click();
    await page.waitForSelector('[data-testid="replace-track-dialog"]');
    await page.waitForSelector('[data-testid="replace-source-select"]', { timeout: 10000 });
    const optionValues = await page.locator('[data-testid="replace-source-select"] option').evaluateAll((options) => options.map((option) => option.value));
    const chosenSource = upgradeSourceIds.map(String).find((id) => optionValues.includes(id));
    assert.ok(chosenSource, 'a seeded lossless source is available in the replace dialog');
    await page.locator('[data-testid="replace-source-select"]').selectOption(chosenSource);
    await page.locator('[data-testid="replace-acquisition-origin"]').selectOption('cd_rip');
    await page.locator('[data-testid="replace-check"]').click();
    await page.waitForSelector('[data-testid="replace-check-result"]', { timeout: 30000 });
    assert.equal(await page.locator('[data-testid="replace-check-result"]').getAttribute('data-result'), 'matched', 'replace check matches');
    await page.locator('[data-testid="replace-confirm"]').click();
    await page.waitForSelector('[data-testid="replace-result"]', { timeout: 30000 });
    await page.waitForSelector('[data-testid="replace-undo"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="replace-archive-path"]', { timeout: 10000 });
    const dismissToast = page.locator('button[aria-label="Dismiss notification"]');
    if (await dismissToast.count()) await dismissToast.first().click().catch(() => {});
    if (isMobile) {
      await page.locator('[data-testid="replace-result"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(300);
    }
    await shot(page, `${label}-upgrade-replace-dialog`);
    await page.locator('[data-testid="replace-undo"]').click();
    await page.waitForSelector('[data-testid="replace-undo-result"]', { timeout: 30000 });
    await page.locator('[data-testid="replace-close"]').click();
    await page.waitForSelector('[data-testid="replace-track-dialog"]', { state: 'hidden' });

    await open(page, baseUrl, '/settings', '[data-testid="storage-budget-panel"]');
    await page.waitForSelector('[data-testid="storage-budget-total"]', { timeout: 15000 });
    await page.locator('[data-testid="storage-budget-panel"]').evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, window.innerWidth < 640 ? -80 : -24);
    });
    await page.waitForTimeout(450);
    await shot(page, `${label}-storage-budget`);
  }

  // Slice 4 turn 1: research settings lane, no-model degraded label, queued citation.
  if (researchTargetId && researchReviewId) {
    await open(page, baseUrl, '/settings', '[data-testid="research-settings"]');
    await page.waitForSelector('[data-testid="research-lane-status"]', { timeout: 15000 });
    await page.locator('[data-testid="research-settings"]').evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, window.innerWidth < 640 ? -156 : -10);
    });
    await page.waitForTimeout(500);
    await shot(page, `${label}-research-settings`);

    const setLane = (lane) =>
      fetch(`${baseUrl}/api/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ researchLane: lane }),
      });
    assert.equal((await setLane('none')).status, 200, 'switch research lane to none for degraded screenshot');
    await open(page, baseUrl, '/settings', '[data-testid="research-settings"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="research-lane-status"]')?.getAttribute('data-lane') === 'none', null, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="research-lane-select"]')?.value === 'none', null, { timeout: 10000 });
    await page.waitForSelector('[data-testid="research-degraded-hint"]', { timeout: 10000 });
    if (isMobile) {
      await page.locator('[data-testid="research-lane-status"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    } else {
      await page.locator('[data-testid="research-settings"]').evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -10);
      });
    }
    await page.waitForTimeout(550);
    await shot(page, `${label}-research-degraded`);
    assert.equal((await setLane('local')).status, 200, 'restore research lane to local');

    await open(page, baseUrl, '/review', '[data-testid="review-list"]');
    const researchCard = page.locator(`[data-testid="review-card-${researchReviewId}"]`);
    await researchCard.waitFor({ state: 'visible', timeout: 15000 });
    const dismiss = page.locator('button[aria-label="Dismiss notification"]');
    if (await dismiss.count()) await dismiss.first().click().catch(() => {});
    await researchCard.evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, window.innerWidth < 640 ? -110 : -20);
    });
    await page.waitForTimeout(500);
    await shot(page, `${label}-research-candidate`);

    // Slice 4 turn 2: accept with research provenance, explain drawer, revert audit line.
    const acceptedReview = await patchJson(baseUrl, `/api/reviews/${researchReviewId}/accept`, {}, 'POST');
    assert.equal(acceptedReview.changed, true, 'fixture review accepted for research provenance screenshot');
    await openTrackEditor(page, baseUrl, 'Paper Satellites (Vault Demo)');
    await page.waitForSelector('[data-testid="explain-field-year"]', { timeout: 10000 });
    await page.locator('[data-testid="explain-field-year"]').click();
    await page.waitForSelector('[data-testid="explain-drawer"]', { timeout: 10000 });
    await page.locator('[data-testid="explain-drawer"]').evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, window.innerWidth < 640 ? -12 : -20);
    });
    await page.waitForTimeout(450);
    await shot(page, `${label}-research-accepted-explain`);
    await page.locator('[data-testid="explain-revert"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="explain-drawer"]'), null, { timeout: 10000 });
    await page.locator('[data-testid="explain-field-year"]').click();
    await page.waitForSelector('[data-testid="explain-reverted-audit"]', { timeout: 10000 });
    await page.locator('[data-testid="explain-reverted-audit"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(450);
    await shot(page, `${label}-research-reverted-audit`);
    await page.locator('[data-testid="explain-close"]').click().catch(() => {});
    await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="metadata-dialog"]'), null, { timeout: 10000 }).catch(() => {});

    // Reset the throwaway demo track and re-queue a fresh fixture review for the next viewport.
    appRef.store.db.prepare('DELETE FROM metadata_provenance WHERE track_id = ?').run(researchTargetId);
    appRef.store.db.prepare('DELETE FROM metadata_undo WHERE track_id = ?').run(researchTargetId);
    appRef.store.db.prepare('DELETE FROM metadata_reviews WHERE track_id = ?').run(researchTargetId);
    appRef.store.db.prepare("DELETE FROM enrichment_jobs WHERE track_id = ? AND kind = 'research'").run(researchTargetId);
    appRef.store.db
      .prepare("UPDATE tracks SET year = NULL, leaked_date = NULL, release_status = 'unknown', version_type = 'unknown', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), researchTargetId);
    const requeued = await patchJson(baseUrl, `/api/tracks/${researchTargetId}/research`, { fixture: true }, 'POST');
    assert.ok(requeued.reviewId, 'fixture research re-queued for the next viewport');
    researchReviewId = requeued.reviewId;

    // Slice 4 turn 2: Research button states on the second demo track (mock loopback model only).
    researchMock.ready = true;
    researchMock.mode = 'model';
    researchMock.delayMs = 0;
    await patchJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' });
    await openTrackEditor(page, baseUrl, 'Paper Satellites (Session Tape)');
    await page.waitForSelector('[data-testid="research-none-yet"]', { timeout: 15000 });
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="research-track"]');
      return button && !button.disabled;
    }, null, { timeout: 15000 });
    await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await shot(page, `${label}-research-track-empty`);

    // Unavailable: no-model lane blocks the button with a clear reason and install hint.
    await patchJson(baseUrl, '/api/settings', { researchLane: 'none' });
    await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="metadata-dialog"]'), null, { timeout: 10000 }).catch(() => {});
    await openTrackEditor(page, baseUrl, 'Paper Satellites (Session Tape)');
    await page.waitForSelector('[data-testid="research-unavailable"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="research-hint"]', { timeout: 10000 });
    await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await shot(page, `${label}-research-unavailable`);

    // Returned nothing: mock local model returns no supported fields.
    await patchJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: 'qwen2.5:7b-instruct' });
    researchMock.mode = 'empty';
    await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="metadata-dialog"]'), null, { timeout: 10000 }).catch(() => {});
    await openTrackEditor(page, baseUrl, 'Paper Satellites (Session Tape)');
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="research-track"]');
      return button && !button.disabled;
    }, null, { timeout: 15000 });
    await page.locator('[data-testid="research-track"]').click();
    await page.waitForSelector('[data-testid="research-nothing"]', { timeout: 15000 });
    await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(350);
    await shot(page, `${label}-research-nothing`);

    // Running state: delayed mock loopback model; then it lands on the review queue.
    const dismissNothingToast = page.locator('button[aria-label="Dismiss notification"]');
    if (await dismissNothingToast.count()) await dismissNothingToast.first().click().catch(() => {});
    researchMock.mode = 'model';
    researchMock.delayMs = 1500;
    await page.locator('[data-testid="research-track"]').click();
    await page.waitForSelector('[data-testid="research-running"]', { timeout: 5000 });
    await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(250);
    await shot(page, `${label}-research-running`);
    await page.waitForURL(/\/review$/, { timeout: 15000 });
    await page.waitForSelector('[data-testid="review-list"]', { timeout: 15000 });
    const localReviews = await (await fetch(`${baseUrl}/api/reviews?status=pending`)).json();
    const localPending = localReviews.reviews.find((review) => review.trackId === researchUiTargetId && review.kind === 'research');
    if (localPending) await patchJson(baseUrl, `/api/reviews/${localPending.id}/reject`, {}, 'POST');

    // Cloud job log with cost in cents (mock cloud endpoint, no live request).
    researchMock.delayMs = 0;
    await patchJson(baseUrl, '/api/settings', {
      researchLane: 'cloud',
      researchCloudModel: 'qwen/qwen3-8b',
      researchCloudKey: 'sk-shots-mock-key',
      researchTrackCapCents: 10,
      researchBatchCapCents: 100,
    });
    const cloudRun = await patchJson(baseUrl, `/api/tracks/${researchUiTargetId}/research`, {}, 'POST');
    if (cloudRun.reviewId) await patchJson(baseUrl, `/api/reviews/${cloudRun.reviewId}/reject`, {}, 'POST');
    await openTrackEditor(page, baseUrl, 'Paper Satellites (Session Tape)');
    await page.waitForSelector('[data-testid="research-job-log"]', { timeout: 15000 });
    await page.waitForFunction(() => /cents \(cloud\)/.test(document.querySelector('[data-testid="research-job-log"]')?.textContent || ''), null, { timeout: 15000 });
    await page.locator('[data-testid="research-track-panel"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(350);
    await shot(page, `${label}-research-cloud-job-log`);
    await page.locator('[data-testid="metadata-dialog"]').getByRole('button', { name: 'Cancel' }).click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-testid="metadata-dialog"]'), null, { timeout: 10000 }).catch(() => {});
    appRef.store.db.prepare("DELETE FROM enrichment_jobs WHERE track_id = ? AND kind = 'research'").run(researchUiTargetId);
    researchMock.ready = false;
    researchMock.mode = 'model';
    researchMock.delayMs = 0;
    await patchJson(baseUrl, '/api/settings', { researchLane: 'local', researchEndpoint: 'http://127.0.0.1:11434', researchModel: '', researchCloudKeyClear: true });
  }

  if (isMobile) {
    await open(page, baseUrl, '/', '[data-testid="library-count"]');
    await page.locator('[data-testid="open-mobile-nav"]').click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await drawer.waitFor({ state: 'visible' });
    await page.waitForTimeout(450);
    await shot(page, '375-nav-drawer');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
  }

  await page.close();
  assert.deepEqual(errors, [], `browser errors while capturing ${label}:\n${errors.join('\n')}`);
}

async function captureEmpty(context, baseUrl, label) {
  const page = await context.newPage();
  const errors = watchErrors(page, `${label}-empty`);
  const cases = [
    ['empty-library', '/', '[data-testid="library-empty-state"]'],
    ['empty-albums', '/albums', '[data-testid="albums-empty-state"]'],
    ['empty-playlists', '/playlists', '[data-testid="playlists-empty-state"]'],
    ['empty-search', '/search', '[data-testid="search-empty-state"]'],
    ['empty-now-playing', '/now-playing', '[data-testid="now-playing-empty-state"]'],
    ['empty-stats', '/stats', '[data-testid="stats-empty-state"]'],
    ['empty-review', '/review', '[data-testid="review-empty-state"]'],
  ];
  for (const [name, route, selector] of cases) {
    if (label === '375' && name !== 'empty-library') continue;
    await open(page, baseUrl, route, selector);
    await shot(page, `${label}-${name}`);
  }
  await page.close();
  assert.deepEqual(errors, [], `browser errors while capturing empty states:\n${errors.join('\n')}`);
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" before capturing screenshots.');
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const root = tempDir('galaxy-shots-');
  const dataDir = path.join(root, 'data');
  const emptyDir = path.join(root, 'empty');
  const stubsDir = path.join(root, 'stubs');
  fs.mkdirSync(stubsDir, { recursive: true });
  const linkSource = generateLinkSource(stubsDir);
  const fakeYtdlp = createFakeYtDlp(stubsDir);
  process.env.GALAXY_YTDLP = fakeYtdlp;
  process.env.FAKE_YTDLP_SOURCE = linkSource;

  const app = createGalaxyServer({ dataDir, port: 0, offline: true, researchOptions: { fetchImpl: researchMockFetch } });
  appRef = app;
  await app.start(0);
  const api = apiClient(app.url);
  const emptyApp = createGalaxyServer({ dataDir: emptyDir, port: 0, offline: true, mcpHttpPort: 0 });
  await emptyApp.start(0);

  console.log('Populating the screenshot library…');
  const fixtureImport = await importFixtureSet(app, api);
  assert.equal(fixtureImport.finished.imported, 10);
  const linkImport = await api.post('/api/imports', { sourceType: 'youtube', total: 1 });
  const linkResult = await api.post(`/api/imports/${linkImport.body.id}/link`, { url: 'https://www.youtube.com/watch?v=galaxyDemo1', confirmed: true });
  assert.equal(linkResult.body.status, 'imported');
  await api.post(`/api/imports/${linkImport.body.id}/finish`, {});

  // Seed the demo library with one public-domain track matched by the bounded real-title live pass.
  // Values and provenance come from docs/EVAL-MOAT-SPRINT-LIVE.json (entries[1], live run on 2026-12-26).
  try {
    const liveData = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'EVAL-MOAT-SPRINT-LIVE.json'), 'utf8'));
    const realEntry = (liveData.entries || []).find((entry) => entry.kind === 'real_titles');
    const liveMatch = (realEntry?.matches || []).find((match) => match.liveSourceProvenanceWritten);
    if (liveMatch) {
      const liveArtistId = app.store.getOrCreateArtist(liveMatch.inputArtist);
      const liveTrackId = app.store.insertTrack({
        title: liveMatch.inputTitle,
        artistId: liveArtistId,
        albumId: null,
        year: null,
        durationMs: 200000,
        filePath: path.join(dataDir, 'Library', 'live-match-track.mp3'),
        fileHash: 'shot-live-match-1',
        sourceHash: 'shot-live-match-src-1',
        format: 'mp3',
        originalName: `${liveMatch.inputArtist} - ${liveMatch.inputTitle}.mp3`,
        sourceType: 'local',
        albumArtist: liveMatch.inputArtist,
      });
      const allowed = ['album', 'musicbrainz_recording_id', 'released_date', 'release_status', 'year', 'version_type', 'credits'];
      for (const row of liveMatch.provenanceRows || []) {
        if (!row.applied || !allowed.includes(row.field)) continue;
        if (row.field === 'credits') {
          applySourceList(app.store, liveTrackId, 'credits', row.value, { sourceType: row.sourceType, sourceName: row.sourceName || 'MusicBrainz', sourceUrl: row.sourceUrl, evidenceTier: row.evidenceTier, confidence: row.confidence, quote: row.quote, retrievedAt: row.retrievedAt }, { note: 'live pass credits' });
          continue;
        }
        applyFieldWithProvenance(app.store, liveTrackId, {
          field: row.field,
          value: row.value,
          candidate: { sourceType: row.sourceType, sourceName: row.sourceName || (row.sourceType === 'musicbrainz' ? 'MusicBrainz' : 'Display year rule'), sourceUrl: row.sourceUrl, evidenceTier: row.evidenceTier, confidence: row.confidence, quote: row.quote, retrievedAt: row.retrievedAt },
          confidence: row.confidence,
          note: row.sourceType === 'musicbrainz' ? 'live match from bounded real-title pass' : 'deterministic rule',
        });
      }
      liveMatchedTitle = liveMatch.inputTitle;
      expectedLibraryCount = 14;
    }
  } catch {
    // No live data file present: screenshots still work with the 13 fixture tracks.
  }

  // Seed three synthetic quality demo tracks from the calibration fixture set:
  // a credible-origin FLAC (Verified Lossless), an MP3-to-FLAC transcode (Suspect Transcode)
  // and a YouTube MP3 (Lossy Source Ceiling). All analysis is real and local.
  try {
    const qualityFilesDir = path.join(root, 'quality-files');
    const generated = generateQualityFixtureSet(qualityFilesDir);
    const qualityArtist = app.store.getOrCreateArtist('Calibration Fixture');
    const qualityAlbum = app.store.getOrCreateAlbum('Signal and Noise', qualityArtist, 2026);
    let qualityTrackNumber = 0;
    const addQualityTrack = async (title, file, format, opts, extraTrack = {}) => {
      qualityTrackNumber += 1;
      const trackId = app.store.insertTrack({
        title,
        artistId: qualityArtist,
        albumId: qualityAlbum,
        trackNumber: qualityTrackNumber,
        year: 2026,
        durationMs: 12000,
        filePath: file,
        fileHash: `shot-quality-${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
        sourceHash: `shot-quality-src-${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
        format,
        originalName: path.basename(file),
        sourceType: extraTrack.sourceType || 'local',
        sourceUrl: extraTrack.sourceUrl || null,
        albumArtist: 'Calibration Fixture',
      });
      const quality = await analyzeTrackQuality(app.store, trackId, { dataDir, ...opts });
      return { trackId, quality };
    };
    const verifiedFile = generated.files.find((entry) => entry.id === 'flac_original').file;
    const suspectFile = generated.files.find((entry) => entry.id === 'mp3_128_to_flac').file;
    const youtubeFile = path.join(qualityFilesDir, 'temp_mp3_128_to_flac.mp3');
    const verifiedDemo = await addQualityTrack('Still Water (Verified Demo)', verifiedFile, 'flac', { acquisitionOrigin: 'bandcamp', acquisitionSource: 'Bandcamp purchase' });
    const suspectDemo = await addQualityTrack('Signal Lost (Transcode Demo)', suspectFile, 'flac', { acquisitionOrigin: 'unknown', acquisitionSource: 'unknown' });
    if (fs.existsSync(youtubeFile)) {
      const youtubeFriendly = path.join(qualityFilesDir, 'Window Light.mp3');
      fs.copyFileSync(youtubeFile, youtubeFriendly);
      await addQualityTrack('Window Light (YouTube Demo)', youtubeFriendly, 'mp3', {}, { sourceType: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=qualityDemo' });
    }
    // Turn 3 upgrade queue demo: one lossy, played, liked track and two identical
    // imported Verified Lossless copies (one is consumed per viewport capture).
    const harborDir = path.join(dataDir, 'Library', 'Calibration Fixture', 'Harbor Demos');
    fs.mkdirSync(harborDir, { recursive: true });
    const harborAlbum = app.store.getOrCreateAlbum('Harbor Demos', qualityArtist, 2026);
    const harborMp3 = path.join(harborDir, 'Harbor Lights.mp3');
    fs.copyFileSync(path.join(qualityFilesDir, 'temp_mp3_128_to_flac.mp3'), harborMp3);
    const harborTargetId = app.store.insertTrack({
      title: 'Harbor Lights',
      artistId: qualityArtist,
      albumId: harborAlbum,
      albumArtist: 'Calibration Fixture',
      trackNumber: 1,
      year: 2026,
      genre: 'Ambient',
      durationMs: 12000,
      filePath: harborMp3,
      fileHash: 'shot-harbor-target',
      sourceHash: 'shot-harbor-target-src',
      format: 'mp3',
      bitrate: 128000,
      sampleRate: 44100,
      sizeBytes: fs.statSync(harborMp3).size,
      originalName: 'Harbor Lights.mp3',
      sourceType: 'local',
    });
    app.store.db
      .prepare("UPDATE tracks SET liked = 1, genre = 'Ambient', isrc = 'USABC2600047', musicbrainz_recording_id = 'mbid-harbor-47', ai_notes = 'Harbor Lights note kept after replace' WHERE id = ?")
      .run(harborTargetId);
    const harborNow = new Date().toISOString();
    for (let i = 0; i < 47; i += 1) {
      app.store.db
        .prepare('INSERT INTO plays (session_id, track_id, started_at, updated_at, ms_played, completed, counted) VALUES (?, ?, ?, ?, 12000, 1, 1)')
        .run(`shot-harbor-play-${i}`, harborTargetId, harborNow, harborNow);
    }
    const harborQuality = await analyzeTrackQuality(app.store, harborTargetId, { dataDir, acquisitionOrigin: 'unknown', acquisitionSource: 'unknown' });
    assert.equal(harborQuality.qualityLabel, 'lossy_source_ceiling', 'Harbor Lights demo target is lossy');
    const harborSourceIds = [];
    for (let i = 1; i <= 2; i += 1) {
      const sourcePath = path.join(harborDir, `Harbor Lights-${i}.flac`);
      fs.copyFileSync(generated.files.find((entry) => entry.id === 'flac_original').file, sourcePath);
      const sourceTrackId = app.store.insertTrack({
        title: 'Harbor Lights',
        artistId: qualityArtist,
        albumId: harborAlbum,
        albumArtist: 'Calibration Fixture',
        trackNumber: 1,
        year: 2026,
        genre: 'Ambient',
        durationMs: 12000,
        filePath: sourcePath,
        fileHash: `shot-harbor-source-${i}`,
        sourceHash: `shot-harbor-source-src-${i}`,
        format: 'flac',
        sizeBytes: fs.statSync(sourcePath).size,
        originalName: `Harbor Lights-${i}.flac`,
        sourceType: 'local',
      });
      const sourceQuality = await analyzeTrackQuality(app.store, sourceTrackId, { dataDir, acquisitionOrigin: 'cd_rip', acquisitionSource: 'CD rip' });
      assert.equal(sourceQuality.qualityLabel, 'verified_lossless', 'Harbor Lights demo source is verified');
      harborSourceIds.push(sourceTrackId);
    }
    upgradeTargetId = harborTargetId;
    upgradeSourceIds = harborSourceIds;
    expectedLibraryCount += 3;

    // Slice 4 turn 1 research demo: one messy leak demo track, with a labeled
    // fixture transcript queued for review (never presented as live).
    const researchDir = path.join(dataDir, 'Library', 'Calibration Fixture', 'Research Demos');
    fs.mkdirSync(researchDir, { recursive: true });
    const researchFile = path.join(researchDir, 'The Lantern Set - Paper Satellites (Vault Demo) leak.mp3');
    fs.copyFileSync(path.join(ROOT, 'fixtures', 'music', '05 - The Lantern Set - Paper Satellites.mp3'), researchFile);
    const researchArtist = app.store.getOrCreateArtist('The Lantern Set');
    const researchTarget = app.store.insertTrack({
      title: 'Paper Satellites (Vault Demo)',
      artistId: researchArtist,
      albumId: null,
      albumArtist: 'The Lantern Set',
      trackNumber: null,
      year: null,
      genre: null,
      durationMs: 12000,
      filePath: researchFile,
      fileHash: 'shot-research-target',
      sourceHash: 'shot-research-target-src',
      format: 'mp3',
      bitrate: 128000,
      sampleRate: 44100,
      sizeBytes: fs.statSync(researchFile).size,
      originalName: 'The Lantern Set - Paper Satellites (Vault Demo) leak.mp3',
      sourceType: 'local',
    });
    app.store.db
      .prepare("UPDATE tracks SET year = NULL, release_status = 'unknown', version_type = 'unknown' WHERE id = ?")
      .run(researchTarget);
    researchTargetId = researchTarget;
    expectedLibraryCount += 1;
    const researchUiFile = path.join(researchDir, 'The Lantern Set - Paper Satellites (Session Tape).mp3');
    fs.copyFileSync(path.join(ROOT, 'fixtures', 'music', '05 - The Lantern Set - Paper Satellites.mp3'), researchUiFile);
    const researchUiTarget = app.store.insertTrack({
      title: 'Paper Satellites (Session Tape)',
      artistId: researchArtist,
      albumId: null,
      albumArtist: 'The Lantern Set',
      trackNumber: null,
      year: null,
      genre: null,
      durationMs: 12000,
      filePath: researchUiFile,
      fileHash: 'shot-research-ui-target',
      sourceHash: 'shot-research-ui-target-src',
      format: 'mp3',
      bitrate: 128000,
      sampleRate: 44100,
      sizeBytes: fs.statSync(researchUiFile).size,
      originalName: 'The Lantern Set - Paper Satellites (Session Tape).mp3',
      sourceType: 'local',
    });
    app.store.db
      .prepare("UPDATE tracks SET year = NULL, release_status = 'unknown', version_type = 'unknown' WHERE id = ?")
      .run(researchUiTarget);
    researchUiTargetId = researchUiTarget;
    expectedLibraryCount += 1;
    const fixtureResearch = await api.post(`/api/tracks/${researchTarget}/research`, { fixture: true });
    assert.equal(fixtureResearch.status, 200, 'fixture research seed ran');
    assert.equal(fixtureResearch.body.fixture, true, 'research seed is labeled fixture');
    assert.ok(fixtureResearch.body.reviewId, 'research seed queued a review with citation');
    researchReviewId = fixtureResearch.body.reviewId;

    if (verifiedDemo.quality?.qualityLabel === 'verified_lossless') {
      qualityVerifiedTitle = 'Still Water (Verified Demo)';
      expectedLibraryCount += 1;
    }
    if (suspectDemo.quality?.qualityLabel === 'suspect_transcode') {
      qualitySuspectTitle = 'Signal Lost (Transcode Demo)';
      expectedLibraryCount += 1;
    }
    if (fs.existsSync(youtubeFile)) expectedLibraryCount += 1;
  } catch (error) {
    console.log(`Quality demo tracks were skipped: ${error.message}`);
  }

  const library = (await api.get('/api/library')).body;
  const trackByTitle = (title) => {
    const found = library.tracks.find((track) => track.title === title);
    assert.ok(found, `missing fixture track ${title}`);
    return found;
  };

  const orbitPlaylist = await api.post('/api/playlists', { name: 'Late night orbit', description: 'Quiet listening after hours' });
  assert.equal(orbitPlaylist.status, 201);
  for (const title of ['First Light', 'Afterglow', 'Salt Air', 'Night Ferry', 'Hourglass']) {
    const added = await api.post(`/api/playlists/${orbitPlaylist.body.id}/tracks`, { trackId: trackByTitle(title).id });
    assert.ok(added.status === 200 || added.status === 201, `add ${title} to playlist -> ${added.status}`);
  }
  if (upgradeTargetId) {
    const addedHarbor = await api.post(`/api/playlists/${orbitPlaylist.body.id}/tracks`, { trackId: upgradeTargetId });
    assert.ok(addedHarbor.status === 200 || addedHarbor.status === 201, 'add Harbor Lights to orbit playlist');
  }
  const ferryPlaylist = await api.post('/api/playlists', { name: 'Ferry finds', description: 'Songs for the crossing' });
  assert.equal(ferryPlaylist.status, 201);
  for (const title of ['Night Ferry', 'Low Gravity']) {
    await api.post(`/api/playlists/${ferryPlaylist.body.id}/tracks`, { trackId: trackByTitle(title).id });
  }

  // Inbox scan: two messy files go through the real scanner so the review queue has content.
  const inbox = path.join(dataDir, 'Inbox');
  fs.mkdirSync(inbox, { recursive: true });
  const midnightFile = path.join(inbox, 'Nova Vale - Midnight Run (Official Video) [HD].mp3');
  const midnightMade = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=8', '-c:a', 'libmp3lame', '-q:a', '5', midnightFile],
    { encoding: 'utf8' },
  );
  assert.equal(midnightMade.status, 0, `could not generate inbox audio: ${midnightMade.stderr}`);
  const paperMade = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-y', '-i', fixturePath(9), '-map', '0:a:0', '-map_metadata', '-1', '-c', 'copy', path.join(inbox, 'The Lantern Set - Paper Planes (Lyrics).mp3')],
    { encoding: 'utf8' },
  );
  assert.equal(paperMade.status, 0, `could not generate inbox audio: ${paperMade.stderr}`);
  const inboxReport = await api.post('/api/inbox/scan', { dryRun: false });
  assert.equal(inboxReport.status, 200);
  assert.equal(inboxReport.body.copied, 2);
  assert.equal(inboxReport.body.needsReview, 2);

  // A small, honest listening history so Stats has real content to render.
  const seededPlays = [
    ['shot-first-light-a', 'First Light'],
    ['shot-afterglow-a', 'Afterglow'],
    ['shot-salt-air-a', 'Salt Air'],
    ['shot-first-light-b', 'First Light'],
    ['shot-night-ferry-a', 'Night Ferry'],
    ['shot-afterglow-b', 'Afterglow'],
    ['shot-first-light-c', 'First Light'],
    ['shot-permission-a', 'Permission Granted'],
    ['shot-hourglass-a', 'Hourglass'],
  ];
  for (const [sessionId, title] of seededPlays) {
    const result = app.store.recordPlay({ sessionId, trackId: trackByTitle(title).id, msPlayedDelta: 45000, completed: true });
    assert.equal(result.counted, true);
  }

  // Sidecar lyrics for First Light so search-by-lyrics and the lyrics panel show real synced content.
  const firstLightBasics = trackByTitle('First Light');
  const firstLightFile = app.store.getTrackFile(firstLightBasics.id);
  const lrcPath = firstLightFile.file_path.replace(/\.[^.]+$/, '.lrc');
  fs.writeFileSync(
    lrcPath,
    '[00:00.50]City lights are waking\n[00:02.50]Silver on the water\n[00:05.00]We were only passing through\n[00:08.00]First light, first light\n[00:11.00]Hold the morning steady\n',
    'utf8',
  );
  const resolvedLyrics = await api.post(`/api/tracks/${firstLightBasics.id}/lyrics/resolve`, { online: false });
  assert.equal(resolvedLyrics.status, 200);
  assert.equal(resolvedLyrics.body.source, 'sidecar');
  assert.equal(resolvedLyrics.body.synced.length, 5);

  // Slice 2 provenance for the explain drawer: leaked date with citation, year rule, rejected alternative.
  const afterglow = trackByTitle('Afterglow');
  const retrievedAt = '2026-12-26T10:00:00.000Z';
  applyFieldWithProvenance(app.store, afterglow.id, {
    field: 'leaked_date',
    value: '2022',
    candidate: {
      sourceType: 'musicbrainz',
      sourceName: 'MusicBrainz',
      sourceUrl: 'https://musicbrainz.org/recording/shot-afterglow',
      evidenceTier: 'structured',
      confidence: 92,
      quote: 'First circulated in 2022 per MusicBrainz annotation',
      retrievedAt,
    },
    confidence: 92,
    note: 'leaked date from official structured source',
  });
  recordRejected(app.store, {
    trackId: afterglow.id,
    field: 'leaked_date',
    value: '2025',
    sourceType: 'musicbrainz',
    sourceName: 'Wikipedia',
    evidenceTier: 'reference',
    confidence: 60,
    quote: 'Leaked 2025 per article',
    reason: 'date_conflict_over_one_year',
  });
  applyFieldWithProvenance(app.store, afterglow.id, {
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

  // Credits and samples for the track detail panel, written through the same API the UI uses.
  const creditsAdded = await api.post(`/api/tracks/${afterglow.id}/credits`, { personName: 'Nova Sound', role: 'producer' });
  assert.equal(creditsAdded.status, 200);
  const creditsFeatured = await api.post(`/api/tracks/${afterglow.id}/credits`, { personName: 'Sol Reyes', role: 'featured_artist' });
  assert.equal(creditsFeatured.status, 200);
  const sampleAdded = await api.post(`/api/tracks/${afterglow.id}/samples`, { sampledTitle: 'Glass Hours', sampledArtist: 'Nova Vale', sampledYear: 2021 });
  assert.equal(sampleAdded.status, 200);

  // Review queue citation example: a low-confidence genre candidate with its official source (differs from the current tag).
  const saltAir = trackByTitle('Salt Air');
  app.store.createReview({
    trackId: saltAir.id,
    kind: 'enrichment',
    confidence: 80,
    current: { genre: saltAir.genre },
    candidate: { genre: 'Shoegaze' },
    candidates: [
      {
        field: 'genre',
        value: 'Shoegaze',
        source: 'MusicBrainz',
        sourceType: 'musicbrainz',
        url: 'https://musicbrainz.org/release-group/shot-rg-salt-air',
        quote: 'Genres: Shoegaze, Dream Pop',
        evidenceTier: 'structured',
        confidence: 80,
        retrievedAt,
      },
    ],
  });

  // Run the real offline enrichment batch so Settings shows jobs and provenance rows exist.
  const enrichmentRun = await api.post('/api/enrichment/run', {});
  assert.equal(enrichmentRun.status, 200);
  assert.ok(enrichmentRun.body.processed >= 13, `enrichment processed ${enrichmentRun.body.processed} tracks`);

  // Two liked tracks so Liked Songs has real content.
  for (const title of ['First Light', 'Salt Air']) {
    const liked = await api.patch(`/api/tracks/${trackByTitle(title).id}/like`, { liked: true });
    assert.equal(liked.status, 200);
  }

  // Vault notes and one real MCP read call so the AI and MCP settings screens show real data.
  const vaultReport = await api.post('/api/vault/generate', {});
  assert.equal(vaultReport.status, 200);
  assert.equal(vaultReport.body.written, expectedLibraryCount);
  const mcpStatus = (await api.get('/api/mcp/status')).body;
  const mcpCalls = [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_library', arguments: { query: 'light' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'explain_metadata', arguments: { track_id: trackByTitle('First Light').id } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'quality_report', arguments: { scope: 'library' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'upgrade_candidates', arguments: {} } },
  ];
  for (const call of mcpCalls) {
    const mcpProbe = await fetch(mcpStatus.http.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpStatus.token}` },
      body: JSON.stringify(call),
    });
    assert.equal(mcpProbe.status, 200, `screenshot MCP call ${call.params.name} -> ${mcpProbe.status}`);
    const payload = await mcpProbe.json();
    assert.equal(Boolean(payload.result?.isError), false, `screenshot MCP call ${call.params.name} succeeded`);
  }

  const budgetSeed = await api.patch('/api/settings', { storageBudgetGb: 0.001 });
  assert.equal(budgetSeed.status, 200, 'set warning budget for storage budget screenshots');
  const budgetCheck = await api.get('/api/storage/budget');
  assert.equal(budgetCheck.body.budgetExceeded, true, 'storage budget screenshot shows the warn-only exceeded state');

  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });

  try {
    console.log('Desktop 1440x900');
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await capturePopulated(desktop, app.url, '1440');
    await captureEmpty(desktop, emptyApp.url, '1440');
    await desktop.close();

    // The desktop replace consumed one seeded imported source copy.
    if (upgradeTargetId) expectedLibraryCount -= 1;

    console.log('Mobile 375x812');
    const mobile = await browser.newContext({
      viewport: { width: 375, height: 812 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    await capturePopulated(mobile, app.url, '375');
    await captureEmpty(mobile, emptyApp.url, '375');
    await mobile.close();
  } finally {
    await browser.close().catch(() => {});
    await app.close().catch(() => {});
    await emptyApp.close().catch(() => {});
    delete process.env.GALAXY_YTDLP;
    delete process.env.FAKE_YTDLP_SOURCE;
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\nCaptured ${saved} screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nScreenshot capture failed');
  console.error(error?.stack || error);
  process.exit(1);
});
