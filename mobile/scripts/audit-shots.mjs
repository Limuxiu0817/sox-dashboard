import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const outDir = 'C:/opt/cursor/artifacts';
mkdirSync(outDir, { recursive: true });
const base = 'http://127.0.0.1:4180';
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'zh-CN'
});

async function open(path) {
  await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(8000);
}

await open('/?index=sox');
await page.screenshot({ path: `${outDir}/audit_market_overnight.png` });
await open('/?tab=contrib&index=sox');
await page.screenshot({ path: `${outDir}/audit_contrib.png` });
await open('/?tab=heat&index=sox');
await page.screenshot({ path: `${outDir}/audit_heatmap.png` });
await open('/?tab=alerts&index=sox');
await page.screenshot({ path: `${outDir}/audit_alerts.png` });
await open('/?index=sox&chart=kline');
await page.screenshot({ path: `${outDir}/audit_kline.png` });

const price = await page.locator('#heroPrice').textContent().catch(() => '');
const err = await page.locator('.empty').first().textContent().catch(() => '');
console.log(JSON.stringify({ price, err }));
await browser.close();
