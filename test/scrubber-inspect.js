'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.SCRUBBER_TEST_PORT || 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const ARTIFACT_DIR = process.env.SCRUBBER_ARTIFACT_DIR || '';

function loadPlaywright() {
  const candidates = [
    'playwright',
    'playwright-core',
    path.join(process.env.PLAYWRIGHT_MODULE_DIR || '', 'playwright'),
    path.join(process.env.PLAYWRIGHT_MODULE_DIR || '', 'node_modules', 'playwright')
  ].filter((candidate) => candidate && candidate !== 'playwright' && candidate !== 'playwright-core' ? true : Boolean(candidate));
  for (const candidate of ['playwright', 'playwright-core', ...candidates]) {
    try {
      return require(candidate);
    } catch {
      /* try next */
    }
  }
  return null;
}

function request(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}${urlPath}`, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
  });
}

async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ''}`);
}

async function ensureServer() {
  try {
    const ping = await request('/');
    if (ping.status === 200) return null;
  } catch {
    /* start a local server */
  }
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  await waitFor(async () => {
    const ping = await request('/');
    return ping.status === 200;
  }, 25000, 'local dashboard server');
  return child;
}

function fixtureIndexPayload() {
  const start = Date.parse('2026-12-24T14:30:00.000Z');
  const rows = Array.from({ length: 120 }, (_, index) => {
    const close = 9600 + index * 2;
    return {
      ts: start + index * 60_000,
      time: new Date(start + index * 60_000).toISOString(),
      open: close - 1,
      high: close + 3,
      low: close - 4,
      close,
      dayKey: '2026-12-24',
      regularClosePoint: index === 119
    };
  });
  return {
    ok: true,
    index: 'sox',
    period: 'full',
    days: 1,
    rows,
    bounds: { start, end: start + 119 * 60_000 },
    preClose: 9831.26,
    previousRegularClose: 9831.26,
    regularClose: rows[rows.length - 1].close,
    regularPreClose: 9831.26,
    price: rows[rows.length - 1].close,
    changePct: -0.5,
    changeValue: -50,
    tradingDay: false,
    source: 'scrubber-inspect-fixture',
    warning: '当前休市，展示最近交易日历史走势'
  };
}

function fixtureStockPayload() {
  const start = Date.parse('2026-12-24T14:30:00.000Z');
  const rows = Array.from({ length: 120 }, (_, index) => {
    const close = 180 + index * 0.15;
    return {
      ts: start + index * 60_000,
      time: new Date(start + index * 60_000).toISOString(),
      open: close - 0.05,
      high: close + 0.2,
      low: close - 0.2,
      close
    };
  });
  return {
    ok: true,
    rows,
    bounds: { start, end: start + 119 * 60_000 }
  };
}

async function installChartFixtures(page) {
  const indexPayload = fixtureIndexPayload();
  const stockPayload = fixtureStockPayload();
  await page.route('**/api/index-kline**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(indexPayload)
    });
  });
  await page.route('**/api/kline**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(stockPayload)
    });
  });
}

function inspectSnapshot() {
  const badge = document.getElementById('sessionBadge');
  const price = document.getElementById('indexChartPrice');
  const basis = document.getElementById('indexChartBasis');
  const ohlc = document.getElementById('indexOhlcReadout');
  const cursor = document.getElementById('indexScrubCursor');
  return {
    badge: badge ? badge.textContent : '',
    inspecting: Boolean(badge && badge.classList.contains('inspect')),
    price: price ? price.textContent : '',
    change: document.getElementById('indexChartChange')?.textContent || '',
    basisHidden: basis ? basis.hidden : true,
    basis: basis ? basis.textContent : '',
    ohlcHidden: ohlc ? ohlc.hidden : true,
    ohlc: ohlc ? ohlc.textContent : '',
    cursorActive: Boolean(cursor && cursor.classList.contains('active')),
    clicks: Number(window.__scrubberClicks || 0)
  };
}

async function maybeShot(page, name) {
  if (!ARTIFACT_DIR) return;
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(ARTIFACT_DIR, name), fullPage: false });
}

async function hoverCenter(page, selector) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, `${selector} should be visible`);
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
  await page.waitForTimeout(80);
}

async function dragScrubber(page, selector, fromRatio, toRatio) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, `${selector} should be visible`);
  const y = box.y + box.height * 0.5;
  const startX = box.x + box.width * fromRatio;
  const endX = box.x + box.width * toRatio;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.waitForTimeout(40);
  const steps = 8;
  for (let i = 1; i <= steps; i += 1) {
    const x = startX + ((endX - startX) * i) / steps;
    await page.mouse.move(x, y);
    await page.waitForTimeout(25);
  }
}

async function readIndex(page) {
  return page.evaluate(inspectSnapshot);
}

async function waitForIndexChart(page) {
  await waitFor(async () => {
    const ready = await page.evaluate(() => {
      const price = document.getElementById('indexChartPrice')?.textContent || '';
      const message = document.getElementById('indexChartMessage');
      return price && price !== '--' && message && message.hidden;
    });
    return ready;
  }, 30000, 'index chart data');
}

async function exerciseIndex(page, viewportName) {
  await waitForIndexChart(page);
  const idle = await readIndex(page);
  assert.equal(idle.inspecting, false, `${viewportName} idle badge`);
  assert.equal(idle.cursorActive, false, `${viewportName} idle cursor`);
  await maybeShot(page, `${viewportName}_index_idle.png`);

  await hoverCenter(page, '#indexChart');
  await hoverCenter(page, '#indexScrubTrack');
  const hovered = await readIndex(page);
  assert.equal(hovered.inspecting, false, `${viewportName} hover must not inspect`);
  assert.equal(hovered.cursorActive, false, `${viewportName} hover must not activate cursor`);
  assert.equal(hovered.price, idle.price, `${viewportName} hover must keep headline price`);
  assert.equal(hovered.change, idle.change, `${viewportName} hover must keep change`);
  assert.equal(hovered.basis, idle.basis, `${viewportName} hover must keep basis label`);
  assert.equal(hovered.basisHidden, idle.basisHidden, `${viewportName} hover must keep basis visibility`);
  assert.equal(hovered.ohlcHidden, true, `${viewportName} hover must keep OHLC hidden`);
  assert.equal(hovered.clicks, idle.clicks, `${viewportName} hover must not play ticks`);
  await maybeShot(page, `${viewportName}_index_hover_idle.png`);

  const chartBox = await page.locator('#indexChart').boundingBox();
  await page.mouse.click(chartBox.x + 80, chartBox.y + 40);
  const chartClicked = await readIndex(page);
  assert.equal(chartClicked.inspecting, false, `${viewportName} chart click must not inspect`);
  assert.equal(chartClicked.clicks, idle.clicks, `${viewportName} chart click must not play ticks`);

  await dragScrubber(page, '#indexScrubTrack', 0.82, 0.28);
  const scrubbing = await readIndex(page);
  assert.equal(scrubbing.inspecting, true, `${viewportName} scrubber drag inspects`);
  assert.match(scrubbing.badge, /^回看 /, `${viewportName} scrubber drag shows 回看`);
  assert.equal(scrubbing.cursorActive, true, `${viewportName} scrubber drag activates cursor`);
  assert.notEqual(scrubbing.price, idle.price, `${viewportName} scrubber drag changes headline price`);
  assert.equal(scrubbing.basisHidden, true, `${viewportName} scrubber drag hides basis label`);
  assert.ok(scrubbing.clicks > idle.clicks, `${viewportName} scrubber drag plays ticks`);
  await maybeShot(page, `${viewportName}_index_scrubbing.png`);

  await page.mouse.up();
  await page.waitForTimeout(320);
  const restored = await readIndex(page);
  assert.equal(restored.inspecting, false, `${viewportName} release restores badge`);
  assert.equal(restored.cursorActive, false, `${viewportName} release restores cursor`);
  assert.equal(restored.price, idle.price, `${viewportName} release restores headline price`);
  assert.equal(restored.basis, idle.basis, `${viewportName} release restores basis label`);
  assert.equal(restored.basisHidden, idle.basisHidden, `${viewportName} release restores basis visibility`);
  await maybeShot(page, `${viewportName}_index_released.png`);

  await page.locator('#indexChartMode .chart-mode-button[data-mode="candle"]').click();
  await dragScrubber(page, '#indexScrubTrack', 0.7, 0.35);
  const candle = await readIndex(page);
  assert.equal(candle.inspecting, true, `${viewportName} kline drag inspects`);
  assert.equal(candle.ohlcHidden, false, `${viewportName} kline drag shows OHLC`);
  assert.match(candle.ohlc, /开 /, `${viewportName} kline OHLC text`);
  await page.mouse.up();
  await page.waitForTimeout(320);
  const candleRestored = await readIndex(page);
  assert.equal(candleRestored.ohlcHidden, true, `${viewportName} kline release hides OHLC`);
  await page.locator('#indexChartMode .chart-mode-button[data-mode="line"]').click();
}

async function exerciseModal(page, viewportName) {
  const row = page.locator('#tableBody tr[data-symbol]').first();
  await row.scrollIntoViewIfNeeded();
  await row.waitFor({ timeout: 20000 });
  await row.click();
  await page.locator('#minuteChart').waitFor({ timeout: 20000 });
  await waitFor(async () => {
    const ready = await page.evaluate(() => {
      const price = document.getElementById('modalPrice')?.textContent || '';
      const message = document.getElementById('chartMessage');
      return price && price !== '--' && message && message.hidden;
    });
    return ready;
  }, 25000, `${viewportName} modal chart data`);

  const idle = await page.evaluate(() => ({
    price: document.getElementById('modalPrice')?.textContent || '',
    badgeHidden: document.getElementById('modalInspectBadge')?.hidden !== false,
    cursorActive: Boolean(document.getElementById('modalScrubCursor')?.classList.contains('active')),
    clicks: Number(window.__scrubberClicks || 0)
  }));

  await hoverCenter(page, '#minuteChart');
  await hoverCenter(page, '#modalScrubTrack');
  const hovered = await page.evaluate(() => ({
    price: document.getElementById('modalPrice')?.textContent || '',
    badgeHidden: document.getElementById('modalInspectBadge')?.hidden !== false,
    cursorActive: Boolean(document.getElementById('modalScrubCursor')?.classList.contains('active')),
    clicks: Number(window.__scrubberClicks || 0)
  }));
  assert.equal(hovered.price, idle.price, `${viewportName} modal hover keeps price`);
  assert.equal(hovered.badgeHidden, true, `${viewportName} modal hover hides inspect badge`);
  assert.equal(hovered.cursorActive, false, `${viewportName} modal hover keeps cursor idle`);
  assert.equal(hovered.clicks, idle.clicks, `${viewportName} modal hover plays no ticks`);

  await dragScrubber(page, '#modalScrubTrack', 0.78, 0.32);
  const scrubbing = await page.evaluate(() => ({
    price: document.getElementById('modalPrice')?.textContent || '',
    badgeHidden: document.getElementById('modalInspectBadge')?.hidden !== false,
    badge: document.getElementById('modalInspectBadge')?.textContent || '',
    cursorActive: Boolean(document.getElementById('modalScrubCursor')?.classList.contains('active')),
    clicks: Number(window.__scrubberClicks || 0)
  }));
  assert.equal(scrubbing.badgeHidden, false, `${viewportName} modal drag shows inspect badge`);
  assert.match(scrubbing.badge, /^回看 /, `${viewportName} modal drag shows 回看`);
  assert.equal(scrubbing.cursorActive, true, `${viewportName} modal drag activates cursor`);
  assert.notEqual(scrubbing.price, idle.price, `${viewportName} modal drag changes price`);
  assert.ok(scrubbing.clicks > idle.clicks, `${viewportName} modal drag plays ticks`);
  await maybeShot(page, `${viewportName}_modal_scrubbing.png`);

  await page.mouse.up();
  await page.waitForTimeout(320);
  const restored = await page.evaluate(() => ({
    price: document.getElementById('modalPrice')?.textContent || '',
    badgeHidden: document.getElementById('modalInspectBadge')?.hidden !== false,
    cursorActive: Boolean(document.getElementById('modalScrubCursor')?.classList.contains('active'))
  }));
  assert.equal(restored.price, idle.price, `${viewportName} modal release restores price`);
  assert.equal(restored.badgeHidden, true, `${viewportName} modal release hides inspect badge`);
  assert.equal(restored.cursorActive, false, `${viewportName} modal release restores cursor`);
  await page.keyboard.press('Escape');
}

async function exerciseMobileTouch(page) {
  await waitForIndexChart(page);
  const idle = await readIndex(page);
  const box = await page.locator('#indexScrubTrack').boundingBox();
  assert.ok(box, 'mobile scrubber visible');
  await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.5);
  await page.waitForTimeout(80);
  const tapped = await readIndex(page);
  assert.equal(tapped.inspecting, false, 'mobile tap release restores immediately');
  assert.equal(tapped.price, idle.price, 'mobile tap restores price');

  const start = { x: box.x + box.width * 0.75, y: box.y + box.height * 0.5 };
  const end = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.5 };
  await page.evaluate(({ startPoint, endPoint }) => {
    const track = document.getElementById('indexScrubTrack');
    const fire = (type, x, y, buttons) => {
      track.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
        buttons,
        button: 0
      }));
    };
    fire('pointerdown', startPoint.x, startPoint.y, 1);
    fire('pointermove', (startPoint.x + endPoint.x) / 2, startPoint.y, 1);
    fire('pointermove', endPoint.x, endPoint.y, 1);
  }, { startPoint: start, endPoint: end });
  const dragging = await readIndex(page);
  assert.equal(dragging.inspecting, true, 'mobile touch drag inspects');
  assert.notEqual(dragging.price, idle.price, 'mobile touch drag changes price');
  await maybeShot(page, 'mobile_index_touch_scrubbing.png');
  await page.evaluate(({ endPoint }) => {
    const track = document.getElementById('indexScrubTrack');
    track.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'touch',
      clientX: endPoint.x,
      clientY: endPoint.y,
      buttons: 0,
      button: 0
    }));
  }, { endPoint: end });
  await page.waitForTimeout(320);
  const restored = await readIndex(page);
  assert.equal(restored.inspecting, false, 'mobile touch release restores');
  assert.equal(restored.price, idle.price, 'mobile touch release restores price');
}

async function runViewport(browser, viewport, viewportName, mobile) {
  const context = await browser.newContext({
    viewport,
    isMobile: Boolean(mobile),
    hasTouch: Boolean(mobile)
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__scrubberClicks = 0;
    const wrap = (Ctor) => {
      if (!Ctor) return Ctor;
      return class extends Ctor {
        createOscillator() {
          window.__scrubberClicks += 1;
          return super.createOscillator();
        }
      };
    };
    if (window.AudioContext) window.AudioContext = wrap(window.AudioContext);
    if (window.webkitAudioContext) window.webkitAudioContext = wrap(window.webkitAudioContext);
  });
  await installChartFixtures(page);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  if (mobile) {
    await exerciseMobileTouch(page);
    await exerciseModal(page, viewportName);
  } else {
    await exerciseIndex(page, viewportName);
    await exerciseModal(page, viewportName);
  }
  await context.close();
}

async function main() {
  const playwright = loadPlaywright();
  if (!playwright) {
    console.log('scrubber inspect browser tests skipped (playwright not installed)');
    return;
  }
  const server = await ensureServer();
  const launchOptions = { headless: true };
  if (fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')) {
    launchOptions.channel = 'msedge';
  }
  const browser = await playwright.chromium.launch(launchOptions);
  try {
    await runViewport(browser, { width: 1280, height: 860 }, 'desktop', false);
    await runViewport(browser, { width: 390, height: 844 }, 'mobile', true);
    console.log('scrubber inspect tests passed');
  } finally {
    await browser.close();
    if (server) server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
