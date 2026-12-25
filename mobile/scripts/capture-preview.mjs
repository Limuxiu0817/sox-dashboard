import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const outDir = process.argv[2] || resolve('C:/tmp/mobile-preview');
mkdirSync(outDir, { recursive: true });
const base = process.env.PREVIEW_URL || 'http://127.0.0.1:4173';

const browser = await chromium.launch();
const phone = await browser.newContext({
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN'
});
const page = await phone.newPage();

async function waitReady(target, path) {
  await target.goto(base + path, { waitUntil: 'networkidle', timeout: 60000 });
  await target.waitForTimeout(1800);
}

async function shot(name) {
  await page.screenshot({ path: resolve(outDir, name), fullPage: false });
}

await page.addInitScript(() => {
  localStorage.setItem(
    'zpw.watchlist',
    JSON.stringify([
      { symbol: 'NVDA', indexKey: 'sox', name: '英伟达', group: '默认', pinned: true, addedAt: Date.now() },
      { symbol: 'AVGO', indexKey: 'sox', name: '博通', group: '默认', pinned: false, addedAt: Date.now() - 1000 },
      { symbol: 'AAPL', indexKey: 'top10', name: '苹果', group: '默认', pinned: false, addedAt: Date.now() - 2000 }
    ])
  );
});

await waitReady(page, '/?index=sox');
await page.waitForSelector('[data-badge="session"]', { timeout: 30000 });
await page.waitForSelector('[data-view="scrubber"]', { timeout: 15000 });
await shot('sox_mobile_terminal.png');
await shot('scrubber_idle.png');

await page.goto(base + '/?index=sox&scrub=0.42', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1800);
await page.waitForSelector('.badge.inspect', { timeout: 15000 });
await shot('scrubber_inspecting.png');

await page.goto(base + '/?index=sox&chart=kline', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1800);
await page.waitForSelector('[data-chart-mode="candle"].active', { timeout: 15000 });
await shot('kline_mode.png');

await page.goto(base + '/?tab=heat&index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1800);
await page.waitForSelector('#heatBoard .heat-cell', { timeout: 30000 });
await shot('heatmap_watchlist.png');

await page.goto(base + '/?tab=contrib&index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1800);
await shot('weight_contribution.png');

await page.goto(base + '/?tab=alerts&index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1200);
await page.selectOption('select[name="kind"]', 'change_pct');
await page.fill('input[name="threshold"]', '3');
await page.click('button[type="submit"]');
await page.waitForTimeout(400);
await shot('alerts_rules.png');
await page.goto(base + '/?tab=brief&index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(1500);
await page.click('[data-action="make-card"]');
await page.waitForSelector('.share-preview', { timeout: 10000 });
await page.locator('.share-preview').scrollIntoViewIfNeeded();
await page.waitForTimeout(400);
await shot('alerts_and_share_card.png');

const land = await browser.newContext({
  viewport: { width: 915, height: 412 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN'
});
const landPage = await land.newPage();
await landPage.goto(base + '/?landscape=1&index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await landPage.waitForTimeout(2000);
await landPage.waitForSelector('[data-view="landscape"]', { timeout: 15000 });
await landPage.screenshot({ path: resolve(outDir, 'landscape_fullscreen_chart.png'), fullPage: false });

const badge = await page.locator('[data-badge="session"]').first().textContent().catch(() => '');
console.log(JSON.stringify({ outDir, badge, ok: true }));
await browser.close();
