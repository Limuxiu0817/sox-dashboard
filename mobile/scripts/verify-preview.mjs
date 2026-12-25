import { chromium } from 'playwright';

const base = process.env.PREVIEW_URL || 'http://127.0.0.1:4180';
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 412, height: 915 },
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN'
});

const errors = [];
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
});
page.on('requestfailed', (req) => {
  errors.push(`requestfailed: ${req.url()} ${req.failure()?.errorText || ''}`);
});

const apiHits = [];
page.on('response', (res) => {
  if (res.url().includes('/api/')) apiHits.push({ url: res.url(), status: res.status() });
});

await page.goto(base + '/?index=sox', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForSelector('[data-badge="session"]', { timeout: 30000 });
await page.waitForSelector('[data-view="scrubber"]', { timeout: 15000 });
const price = await page.locator('#heroPrice').textContent();
const badge = await page.locator('[data-badge="session"]').textContent();

await page.click('[data-chart-mode="candle"]');
await page.waitForSelector('[data-chart-mode="candle"].active', { timeout: 10000 });
await page.waitForTimeout(400);
const klineActive = await page.locator('[data-chart-mode="candle"].active').count();

const corsErrors = errors.filter((item) => /cors|access-control|failed to fetch/i.test(item));
const sameOriginApi = apiHits.filter((item) => item.url.startsWith(base + '/api/'));
const ok =
  Boolean(price && price !== '--') &&
  Boolean(badge) &&
  klineActive === 1 &&
  sameOriginApi.length > 0 &&
  sameOriginApi.every((item) => item.status === 200) &&
  corsErrors.length === 0 &&
  errors.length === 0;

console.log(JSON.stringify({ ok, price, badge, klineActive, apiHits, errors }, null, 2));
await browser.close();
if (!ok) process.exit(1);
