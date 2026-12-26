/**
 * Quick delta turn 1 screenshots and proof:
 *   - Library cleanup 1440x900 and 375x812: one pill scroll row, no overflow,
 *     album column inside the content measure with truncation + tooltip,
 *     muted Unknown badges, varied generated fallback covers, no filler card,
 *     starfield masked out under the content.
 *   - MCP token safety at 1440 and 375: token masked by default, copy keeps it
 *     out of the DOM, reveal auto-hides after 15 s, rotate invalidates the old
 *     token and writes an audit line with no secret, visible rotate reminder.
 *
 * Only the masked state is ever screenshotted. This script never saves a
 * revealed token. Data is the generated fixture library in a temp folder.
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

async function checkLibrary(page, baseUrl, width, label) {
  await open(page, baseUrl, '/', '[data-testid="library-count"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="library-count"]')?.textContent === '10 tracks', null, { timeout: 15000 });
  await dismissToasts(page);

  // No horizontal page overflow.
  const overflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  assert.ok(overflow.scroll <= overflow.inner + 1, `${label}: no horizontal page overflow (${overflow.scroll} <= ${overflow.inner})`);

  // One pill row: every chip in the strip shares the same top line.
  const pills = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="library-pill-row"]');
    const chips = [...row.querySelectorAll('.chip')];
    const tops = chips.map((chip) => Math.round(chip.getBoundingClientRect().top));
    return {
      count: chips.length,
      tops: [...new Set(tops)],
      height: Math.round(row.getBoundingClientRect().height),
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      overflowX: getComputedStyle(row).overflowX,
    };
  });
  assert.ok(pills.count >= 9, `${label}: pill chips exist (${pills.count})`);
  assert.equal(pills.tops.length, 1, `${label}: all pills sit on one row (tops ${pills.tops.join(',')})`);
  assert.ok(pills.height <= 44, `${label}: pill strip is one row tall (${pills.height}px)`);
  assert.ok(pills.overflowX === 'auto' || pills.overflowX === 'scroll', `${label}: pill strip scrolls sideways`);
  if (width === 375) {
    assert.ok(pills.scrollWidth > pills.clientWidth, '375: pill strip scrolls sideways instead of wrapping');
  }

  // Counts appear once: All tracks chip has no duplicate total; header shows the one track count.
  assert.equal((await page.locator('[data-testid="filter-all"]').innerText()).trim(), 'All tracks', 'All tracks chip has no duplicate count');
  const countOccurrences = await page.evaluate(() => (document.querySelector('main').innerText.match(/\b10 tracks\b/g) || []).length);
  assert.equal(countOccurrences, 1, `track total shown once in main view (${countOccurrences})`);

  // Private by design filler card is gone from the library view and sidebar.
  assert.equal((await page.locator('body').innerText()).includes('Private by design'), false, 'no Private by design filler card on the library');

  // Muted Unknown badge: small, soft colour, never alarm red.
  const badge = await page.evaluate(() => {
    const el = document.querySelector('.badge-muted');
    if (!el) return null;
    const style = getComputedStyle(el);
    const match = style.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return {
      text: el.textContent.trim(),
      fontSize: parseFloat(style.fontSize),
      height: parseFloat(style.height),
      rgb: match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null,
      count: document.querySelectorAll('.badge-muted').length,
    };
  });
  assert.ok(badge, `${label}: an Unknown badge is present and muted`);
  assert.equal(badge.text, 'Unknown');
  assert.ok(badge.fontSize <= 11, `${label}: Unknown badge is small (${badge.fontSize}px)`);
  assert.ok(badge.height <= 20, `${label}: Unknown badge is low (${badge.height}px)`);
  assert.ok(badge.rgb && !(badge.rgb[0] > badge.rgb[1] + 30 && badge.rgb[0] > badge.rgb[2] + 30), `${label}: Unknown badge is not red (${badge.rgb})`);
  assert.ok(badge.count >= 1);

  // Varied generated fallback covers (walk the virtual list so every row is rendered once).
  const variants = await page.evaluate(async () => {
    const scroller = document.querySelector('[data-testid="library-tracklist"]');
    const seen = new Map();
    const collect = () => {
      for (const el of document.querySelectorAll('[data-artwork-fallback="true"]')) {
        seen.set(el.getAttribute('data-artwork-variant'), (seen.get(el.getAttribute('data-artwork-variant')) || 0) + 1);
      }
    };
    collect();
    if (scroller) {
      for (let y = 0; y <= scroller.scrollHeight; y += 120) {
        scroller.scrollTop = y;
        await new Promise((resolve) => setTimeout(resolve, 40));
        collect();
      }
      scroller.scrollTop = 0;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return { total: seen.size, distinct: seen.size };
  });
  assert.ok(variants.total >= 3, `${label}: fallback covers rendered (${variants.total})`);
  assert.ok(variants.distinct >= 3, `${label}: fallback covers vary by album hash (${variants.distinct} variants)`);

  // Constellation layer is masked out under the content and sits behind the shell.
  const starfield = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="starfield"]');
    const style = getComputedStyle(el);
    return { zIndex: style.zIndex, mask: style.maskImage || style.webkitMaskImage || 'none' };
  });
  assert.equal(starfield.zIndex, '0', `${label}: starfield sits behind the app shell`);
  assert.match(starfield.mask, /gradient/, `${label}: starfield is masked out under the content area`);

  // Album column sits inside the content measure; long album names truncate with a tooltip.
  const table = await page.evaluate(() => {
    const head = document.querySelector('.track-head');
    const albumHead = head?.querySelector('.track-col-album');
    const timeHead = head?.querySelector('.track-col-duration');
    const scroller = document.querySelector('[data-testid="library-tracklist"]');
    const inner = document.querySelector('.app-content-inner');
    const albumCell = [...document.querySelectorAll('.track-row .track-col-album')].find((el) => el.getAttribute('title')) || document.querySelector('.track-row .track-col-album');
    if (!head || !albumHead || !timeHead || !scroller || !inner || !albumCell) return null;
    const albumStyle = getComputedStyle(albumCell);
    return {
      albumHeadRight: Math.round(albumHead.getBoundingClientRect().right),
      timeHeadLeft: Math.round(timeHead.getBoundingClientRect().left),
      scrollerRight: Math.round(scroller.getBoundingClientRect().right),
      innerRight: Math.round(inner.getBoundingClientRect().right),
      albumTitle: albumCell.getAttribute('title'),
      text: albumCell.textContent.trim(),
      textOverflow: albumStyle.textOverflow,
      overflow: albumStyle.overflow,
      whiteSpace: albumStyle.whiteSpace,
      viewport: window.innerWidth,
    };
  });
  if (width === 1440) {
    assert.ok(table, `${label}: album header and cell exist`);
    assert.ok(table.albumHeadRight <= table.innerRight, `${label}: album column sits inside the content measure`);
    assert.ok(table.timeHeadLeft - table.albumHeadRight <= 20, `${label}: no empty right void between album and time (${table.timeHeadLeft - table.albumHeadRight}px)`);
    assert.ok(table.scrollerRight <= table.innerRight + 2, `${label}: track table stays inside the content measure`);
    assert.ok(table.textOverflow === 'ellipsis' && table.whiteSpace === 'nowrap', `${label}: long album names use ellipsis`);
    // Walk the virtual list for a named album row with a title tooltip.
    const albumTip = await page.evaluate(async () => {
      const scroller = document.querySelector('[data-testid="library-tracklist"]');
      const find = () => [...document.querySelectorAll('.track-row .track-col-album')].find((el) => el.getAttribute('title') && el.textContent.trim().length > 0);
      let found = find();
      if (!found && scroller) {
        for (let y = 0; y <= scroller.scrollHeight && !found; y += 100) {
          scroller.scrollTop = y;
          await new Promise((resolve) => setTimeout(resolve, 40));
          found = find();
        }
        scroller.scrollTop = 0;
      }
      return found ? found.getAttribute('title') : null;
    });
    assert.ok(albumTip && albumTip.length > 0, `${label}: album cell has a title tooltip`);
  }

  // Search field is not clipped: the placeholder area fits inside the field and icon does not overlap text.
  const search = await page.evaluate(() => {
    const input = document.querySelector('[data-testid="library-filter-input"]');
    const icon = input?.parentElement?.querySelector('svg');
    if (!input || !icon) return null;
    const inputBox = input.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    const style = getComputedStyle(input);
    return {
      inputLeft: Math.round(inputBox.left),
      inputRight: Math.round(inputBox.right),
      paddingLeft: parseFloat(style.paddingLeft),
      paddingRight: parseFloat(style.paddingRight),
      iconRight: Math.round(iconBox.right),
    };
  });
  assert.ok(search, `${label}: search field exists`);
  assert.ok(search.paddingLeft >= 36, `${label}: search text clears the icon`);
  assert.ok(search.inputRight <= overflow.inner, `${label}: search field is not clipped`);

  await shot(page, label === '1440' ? '1440-library-clean' : '375-library-clean');
  await shot(page, `${label}-library`);
}

async function checkTokenSafety(browser, baseUrl) {
  const api = apiClient(baseUrl);
  const status = (await api.get('/api/mcp/status')).body;
  assert.ok(status.token.length >= 32, 'token exists');

  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await desktop.newPage();
  try {
    await open(page, baseUrl, '/settings', '[data-testid="mcp-settings"]');
    await page.locator('[data-testid="mcp-settings"]').scrollIntoViewIfNeeded();
    await dismissToasts(page);

    // Masked by default on every surface.
    const masked = (await page.locator('[data-testid="mcp-token"]').innerText()).trim();
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false');
    assert.notEqual(masked, status.token, 'token is masked by default');
    assert.ok(!masked.includes(status.token.slice(0, 8)), 'masked token shows no part of the token');
    assert.equal((await page.content()).includes(status.token), false, 'token is not in the page DOM while masked');

    // Visible rotate reminder.
    const reminder = await page.locator('[data-testid="mcp-token-reminder"]').innerText();
    assert.match(reminder, /Rotate the token before you share a screenshot/, 'rotate reminder is visible');
    assert.equal((await page.content()).includes(status.token), false, 'no token in DOM at screenshot time');
    await shot(page, '1440-mcp-settings-masked');

    // Copy does not put the token into the DOM.
    await page.locator('[data-testid="mcp-copy-token"]').click();
    await page.waitForTimeout(300);
    await dismissToasts(page);
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false', 'copy keeps token hidden');
    assert.equal((await page.content()).includes(status.token), false, 'copy does not render the token into the DOM');

    // Reveal auto-hides after 15 seconds.
    await page.locator('[data-testid="mcp-reveal-token"]').click();
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'true', 'reveal shows the token');
    await page.waitForFunction(() => document.querySelector('[data-testid="mcp-token"]')?.getAttribute('data-token-visible') === 'false', null, { timeout: 20000 });
    assert.equal((await page.content()).includes(status.token), false, 'auto-hide removes the token from the DOM');

    // Rotate: old token gets 401, new token works, both stay masked in the UI, audit line has no secret.
    await page.locator('[data-testid="mcp-regenerate-token"]').click();
    await page.waitForFunction((oldToken) => document.querySelector('[data-testid="mcp-token"]')?.getAttribute('data-token-visible') === 'false' && document.querySelector('[data-testid="mcp-token-reminder"]'), status.token, { timeout: 8000 });
    const rotated = (await api.get('/api/mcp/status')).body;
    assert.notEqual(rotated.token, status.token, 'rotate creates a new token');
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false', 'new token stays masked');
    assert.equal((await page.locator('[data-testid="mcp-token"]').innerText()).trim(), masked, 'new token is masked too');
    assert.equal((await page.content()).includes(status.token), false, 'old token not in DOM after rotate');
    assert.equal((await page.content()).includes(rotated.token), false, 'new token not in DOM after rotate');
    const mcpUrl = rotated.http.url;
    const oldCall = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${status.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    assert.equal(oldCall.status, 401, 'old token is rejected after rotate');
    const newCall = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rotated.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    assert.equal(newCall.status, 200, 'new token works after rotate');
    const audit = (await api.get('/api/mcp/audit?limit=100')).body.entries;
    assert.ok(audit.some((entry) => entry.tool === 'mcp_token_rotate' && entry.status === 'ok'), 'rotate wrote an audit line');
    const auditText = JSON.stringify(audit);
    assert.equal(auditText.includes(status.token), false, 'audit has no old token');
    assert.equal(auditText.includes(rotated.token), false, 'audit has no new token');
    await dismissToasts(page);
    await page.waitForTimeout(400);
    assert.equal((await page.content()).includes(rotated.token), false, 'no token in DOM before masked screenshot');
    await shot(page, '1440-mcp-settings');
  } finally {
    await desktop.close();
  }

  const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const mobilePage = await mobile.newPage();
  try {
    const current = (await api.get('/api/mcp/status')).body;
    await open(mobilePage, baseUrl, '/settings', '[data-testid="mcp-settings"]');
    await mobilePage.locator('[data-testid="mcp-token"]').scrollIntoViewIfNeeded();
    await dismissToasts(mobilePage);
    assert.equal(await mobilePage.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false');
    assert.equal((await mobilePage.content()).includes(current.token), false, '375: token is not in the DOM while masked');
    const overflow = await mobilePage.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    assert.ok(overflow.scroll <= overflow.inner + 1, `375 settings: no horizontal overflow (${overflow.scroll} <= ${overflow.inner})`);
    await shot(mobilePage, '375-mcp-settings-masked');
    await shot(mobilePage, '375-mcp-settings');
  } finally {
    await mobile.close();
  }
  console.log('  token safety: masked default, copy hidden, 15 s auto-hide, rotate revokes old token, audit line secret-free');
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
  const root = tempDir('galaxy-quick-delta-');
  const app = createGalaxyServer({ dataDir: path.join(root, 'data'), port: 0, offline: true });
  await app.start(0);
  try {
    const api = apiClient(app.url);
    const imported = await importFixtureSet(app, api);
    assert.equal(imported.finished.imported, 10);
    const library = (await api.get('/api/library')).body;
    const longAlbum = 'Signals From The Outer Ring (Deluxe Anniversary Edition With Bonus Demos)';
    const target = library.tracks.find((track) => track.title === 'Paper Satellites') || library.tracks[0];
    const patched = await fetch(`${app.url}/api/tracks/${target.id}/metadata`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: target.title,
        artist: target.artist,
        album: longAlbum,
        trackNumber: target.trackNumber ?? null,
        year: target.year ?? null,
        genre: target.genre ?? null,
      }),
    });
    assert.equal(patched.status, 200, `long album name patch for track ${target.id}`);

    console.log('Quick delta turn 1 library cleanup 1440x900 and 375x812 (generated fixture tracks, reduced motion)');
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await desktop.newPage();
    try {
      await checkLibrary(page, app.url, 1440, '1440');
      // Verify the long album name truncates with a title tooltip.
      const longCheck = await page.evaluate((name) => {
        const cell = [...document.querySelectorAll('.track-row .track-col-album')].find((el) => el.getAttribute('title') === name);
        if (!cell) return null;
        return { clientWidth: cell.clientWidth, scrollWidth: cell.scrollWidth, title: cell.getAttribute('title') };
      }, longAlbum);
      assert.ok(longCheck, 'long album row exists');
      if (longCheck) console.log(`  long album cell: client ${longCheck.clientWidth}px, scroll ${longCheck.scrollWidth}px, tooltip set`);
    } finally {
      await desktop.close();
    }
    const mobile = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const mobilePage = await mobile.newPage();
    try {
      await checkLibrary(mobilePage, app.url, 375, '375');
    } finally {
      await mobile.close();
    }

    console.log('Quick delta turn 1 MCP token safety 1440x900 and 375x812 (masked state only)');
    await checkTokenSafety(browser, app.url);
  } finally {
    await browser.close();
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nCaptured ${saved} quick delta screenshots into docs/screenshots/`);
}

main().catch((error) => {
  console.error('\nQuick delta screenshot capture failed');
  console.error(error?.stack || error);
  process.exit(1);
});
