/**
 * LinkedIn screenshot pack (quick delta turn 3, item 9).
 *
 * Copies the best existing fixture screens into docs/screenshots/linkedin/ and
 * captures one new MCP settings screen that shows the masked token together
 * with the audit line for the token rotate. Every screen uses the generated
 * fixture library only: no real library, no copyrighted lyrics, no real
 * artwork beyond generated covers, no token in the DOM or in the image.
 *
 * 1440x900 and 375x812 proof screenshots of the MCP masked-audit state are
 * also saved into docs/screenshots/.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createGalaxyServer } from '../server/index.mjs';
import { ROOT, apiClient, importFixtureSet, tempDir } from '../tests/helpers.mjs';

process.env.GALAXY_OFFLINE = '1';

const SHOTS = path.join(ROOT, 'docs', 'screenshots');
const OUT = path.join(SHOTS, 'linkedin');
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

const COPIES = [
  ['1440-lyrics-immersive-gap.png', '01-immersive-lyrics-gap-1440.png'],
  ['1440-explain-drawer.png', '02-metadata-provenance-explain-drawer-1440.png'],
  ['1440-quality-evidence.png', '03-quality-spectrogram-evidence-1440.png'],
  ['1440-demo-research-candidate.png', '04-research-review-citations-1440.png'],
  ['1440-library-clean.png', '05-cleaned-library-after-delta-1440.png'],
  ['1440-mini-player-linux.png', '07-mini-player-preview-labeled-1440.png'],
  ['375-pwa-cached-preview-label.png', '08-mobile-pwa-preview-labeled-375.png'],
];

async function open(page, baseUrl, pathname, selector) {
  await page.goto(`${baseUrl}${pathname}`, { waitUntil: 'domcontentloaded' });
  if (selector) await page.waitForSelector(selector, { timeout: 20000 });
  await page.waitForTimeout(300);
}

async function dismissToasts(page) {
  const buttons = page.locator('button[aria-label="Dismiss notification"]');
  for (let i = 0; i < 6; i += 1) {
    if ((await buttons.count()) === 0) break;
    await buttons.first().click().catch(() => {});
    await page.waitForTimeout(100);
  }
}

async function captureMcpMaskedAudit(browser, baseUrl, width, height, filePath, label, composePath) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await open(page, baseUrl, '/settings', '[data-testid="mcp-settings"]');
    await page.waitForSelector('[data-testid="mcp-audit-list"]', { timeout: 15000 });
    await dismissToasts(page);
    const current = (await apiClient(baseUrl).get('/api/mcp/status')).body;
    assert.equal(await page.locator('[data-testid="mcp-token"]').getAttribute('data-token-visible'), 'false', `${label}: token masked`);
    assert.equal((await page.content()).includes(current.token), false, `${label}: no token in DOM`);
    const auditText = await page.locator('[data-testid="mcp-audit-list"]').innerText();
    assert.match(auditText, /mcp_token_rotate/, `${label}: audit line shows token rotate`);
    assert.equal(auditText.includes(current.token), false, `${label}: audit line has no token`);
    // Put the token box near the top and the audit list in the same view.
    await page.evaluate(() => {
      const anchor = document.querySelector('[data-testid="mcp-token"]');
      if (anchor) window.scrollTo(0, Math.max(0, anchor.getBoundingClientRect().top + window.scrollY - 70));
    });
    await page.waitForTimeout(400);
    if (width >= 1000) {
      const box = await page.evaluate(() => {
        const list = document.querySelector('[data-testid="mcp-audit-list"]').getBoundingClientRect();
        return { listBottom: Math.round(list.bottom), inner: window.innerHeight };
      });
      assert.ok(box.listBottom <= box.inner, `${label}: token and audit line fit in the viewport (${box.listBottom} <= ${box.inner})`);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    // Mobile uses a full-page capture so the masked token and the audit line are both in the image.
    await page.screenshot({ path: filePath, animations: 'disabled', caret: 'hide', fullPage: width < 1000 });
    console.log(`  saved ${path.relative(ROOT, filePath)} (masked token + audit line)`);
    if (composePath) {
      // LinkedIn image: only the masked token block and the audit block, so no
      // local folder paths from the surrounding settings page appear.
      const tokenBlock = await page.locator('[data-testid="mcp-token"]').locator('xpath=ancestor::dd[1]').screenshot({ animations: 'disabled' });
      const auditBlock = await page.locator('[data-testid="mcp-audit"]').screenshot({ animations: 'disabled' });
      const compose = await browser.newPage({ viewport: { width: 1040, height: 900 }, deviceScaleFactor: 1 });
      try {
        await compose.setContent(`<!doctype html><html><body style="margin:0;background:#0f0b1a;padding:28px 30px;display:flex;flex-direction:column;gap:22px;font-family:system-ui,sans-serif;color:#cbb8f0">
          <div style="font:600 13px/1.4 system-ui,sans-serif;letter-spacing:0.14em;color:#a78bd6">AI AND MCP - TOKEN MASKED BY DEFAULT</div>
          <img src="data:image/png;base64,${tokenBlock.toString('base64')}" style="display:block;width:100%;border-radius:10px;border:1px solid #3b2a63" />
          <div style="font:600 13px/1.4 system-ui,sans-serif;letter-spacing:0.14em;color:#a78bd6">RECENT MCP ACTIVITY - ROTATE AUDIT LINE, NO TOKEN</div>
          <img src="data:image/png;base64,${auditBlock.toString('base64')}" style="display:block;width:100%;border-radius:10px;border:1px solid #3b2a63" />
        </body></html>`);
        await compose.waitForTimeout(300);
        const contentHeight = await compose.evaluate(() => document.body.scrollHeight);
        await compose.setViewportSize({ width: 1040, height: contentHeight + 8 });
        await compose.screenshot({ path: composePath, animations: 'disabled' });
        console.log(`  saved ${path.relative(ROOT, composePath)} (LinkedIn crop: masked token + audit line)`);
      } finally {
        await compose.close();
      }
    }
  } finally {
    await context.close();
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing. Run "npm run build" before capturing screenshots.');
  }
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output', '--disable-features=Translate,MediaRouter'],
  });
  const root = tempDir('galaxy-linkedin-');
  const app = createGalaxyServer({ dataDir: path.join(root, 'data'), port: 0, offline: true });
  await app.start(0);
  try {
    const api = apiClient(app.url);
    const imported = await importFixtureSet(app, api);
    assert.equal(imported.finished.imported, 10, 'fixture library imported');
    // Rotate the token once so the audit line mcp_token_rotate exists. The old
    // token stops at once; only the masked state is screenshot.
    const rotated = await api.post('/api/mcp/token/regenerate', {});
    assert.equal(rotated.status, 200, 'token rotate ok');
    const audit = (await api.get('/api/mcp/audit?limit=100')).body.entries;
    assert.ok(audit.some((entry) => entry.tool === 'mcp_token_rotate' && entry.status === 'ok'), 'rotate audit line exists');
    assert.equal(JSON.stringify(audit).includes(rotated.body.token), false, 'audit line is secret-free');

    // Proof screenshots at 1440 and 375 of the new MCP masked + audit state.
    await captureMcpMaskedAudit(browser, app.url, 1440, 1220, path.join(SHOTS, '1440-mcp-settings-masked-audit.png'), '1440', path.join(OUT, '06-mcp-settings-masked-audit-1440.png'));
    await captureMcpMaskedAudit(browser, app.url, 375, 812, path.join(SHOTS, '375-mcp-settings-masked-audit.png'), '375');
  } finally {
    await browser.close();
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }

  for (const [from, to] of COPIES) {
    const source = path.join(SHOTS, from);
    assert.ok(fs.existsSync(source), `missing source screenshot ${from}`);
    fs.copyFileSync(source, path.join(OUT, to));
    console.log(`  copied ${to}`);
  }
  const files = fs.readdirSync(OUT).filter((name) => name.endsWith('.png')).sort();
  console.log(`LinkedIn pack written to docs/screenshots/linkedin/ (${files.length} images)`);
}

main().catch((error) => {
  console.error('\nLinkedIn screenshot pack failed');
  console.error(error?.stack || error);
  process.exit(1);
});
