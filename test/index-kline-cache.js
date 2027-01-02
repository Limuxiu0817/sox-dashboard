'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-kline-cache-'));
const file = path.join(dir, 'index_canonical_multiday.json.gz');
const socket = net.createServer((client) => client.end());
const et = (value) => Date.parse(value + ':00-05:00');
const friday = '2026-12-18';
const saturday = et('2026-12-19T10:00');
const christmas = et('2026-12-25T06:11');
const realNow = Date.now.bind(Date);
let server;
let now = saturday;
let historyDelayMs = 0;
let historyCalls = 0;

function request(url) {
  const started = realNow();
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = (code) => {
      if (code !== 200) reject(new Error(url + ' HTTP ' + code));
    };
    res.end = (body) => {
      res.emit('close');
      resolve({ payload: JSON.parse(body), elapsed: realNow() - started });
    };
    server.__server.emit('request', { url }, res);
  });
}

function members() {
  return Array.from({ length: 4 }, (_, i) => ({
    symbol: 'S' + i,
    name: 'S' + i,
    public: true
  }));
}

function historyRows(dates) {
  const rows = {};
  for (const { symbol } of members()) {
    rows[symbol] = [];
    for (const date of dates) {
      const open = et(date + 'T09:30');
      rows[symbol].push({ ts: open - 330 * 60000, close: 100 });
      for (let i = 0; i < 8; i += 1) rows[symbol].push({ ts: open + i * 60000, close: 100 + i });
      rows[symbol].push({ ts: et(date + 'T19:59'), close: 108 });
    }
  }
  return rows;
}

function snapshotStore(date) {
  const store = {};
  for (const { symbol } of members()) {
    const minutes = { overnight: [], pre: [], regular: [], post: [] };
    const open = et(date + 'T09:30');
    minutes.overnight.push({ timestamp: et(date + 'T00:00') - 4 * 3600000, price: 99, changePct: -1 });
    minutes.overnight.push({ timestamp: et(date + 'T03:59'), price: 99.5, changePct: -0.5 });
    for (let i = 0; i < 6; i += 1) {
      minutes.pre.push({ timestamp: open - (60 - i) * 60000, price: 100, changePct: 0 });
    }
    for (let i = 0; i < 8; i += 1) {
      minutes.regular.push({ timestamp: open + i * 60000, price: 100 + i, changePct: i });
    }
    minutes.post.push({ timestamp: et(date + 'T16:01'), price: 107, changePct: 7 });
    minutes.post.push({ timestamp: et(date + 'T16:59'), price: 108, changePct: 8 });
    minutes.post.push({ timestamp: et(date + 'T19:59'), price: 108, changePct: 8 });
    store[symbol] = {
      symbol,
      marketCap: 10,
      prevClose: 100,
      tradeDate: date,
      minutes
    };
  }
  return store;
}

function canonicalPayload(period, date, close = 12345) {
  const start = et(date + (period === 'full' ? 'T04:00' : 'T09:30'));
  const end = et(date + (period === 'full' ? 'T19:59' : 'T15:59'));
  return {
    ok: true,
    index: 'sox',
    period,
    days: 10,
    multiDay: true,
    rows: [
      { dayKey: date, ts: start, time: date + ' 04:00:00', open: close, high: close, low: close, close },
      { dayKey: date, ts: end, time: date + ' 19:59:00', open: close + 1, high: close + 1, low: close + 1, close: close + 1 }
    ],
    bounds: { start, end },
    preClose: close,
    previousRegularClose: close,
    price: close + 1,
    source: 'test-canonical',
    estimated: true,
    estimatedCoverage: 1,
    estimatedCoverageByDate: { [date]: 1 },
    partial: false,
    stale: false,
    tradingDay: true
  };
}

function seedCanonical(period, date, timestamp, close) {
  const payload = canonicalPayload(period, date, close);
  server.__multiDayCache.set('sox:v5:' + period + ':canonical:' + date, {
    timestamp,
    payload,
    etDate: date,
    stale: timestamp === 0
  });
  return payload;
}

function setupContexts(date) {
  const list = members();
  const store = snapshotStore(date);
  server.__setContexts({
    sox: { constituents: list, store },
    ndx: { constituents: list, store },
    ai: { constituents: [] },
    top10: { constituents: [] }
  });
  server.__previousCloseCache.set('sox', { price: 10000, date: '2026-12-17', source: 'test' });
  server.__dailyCache.set('sox', {
    closes: { '2026-12-17': 10000, [date]: 10100 },
    expires: now + 30 * 60 * 1000
  });
}

async function waitForIdle(timeoutMs = 12000) {
  historyDelayMs = 0;
  const start = realNow();
  while (server.__canonicalInFlight.size && realNow() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function testStaleWhileRevalidate() {
  now = saturday;
  historyDelayMs = 1200;
  historyCalls = 0;
  server.__multiDayCache.clear();
  server.__historyCache.clear();
  setupContexts(friday);
  const stale = seedCanonical('full', friday, 0, 11111);
  const first = await request('/api/index-kline?index=sox&period=full&days=1&fast=1');
  assert.ok(first.elapsed < 400, 'stale full replay took ' + first.elapsed + 'ms');
  assert.equal(first.payload.ok, true);
  assert.equal(first.payload.warning, '当前休市，展示最近交易日历史走势');
  assert.equal(first.payload.rows.at(-1).close, stale.rows.at(-1).close);
  assert.equal(first.payload.stale, true);
  const second = await request('/api/index-kline?index=sox&period=full&days=2&fast=1');
  assert.ok(second.elapsed < 400, 'stale multi-day took ' + second.elapsed + 'ms');
  assert.equal(second.payload.rows.at(-1).close, stale.rows.at(-1).close);
  await waitForIdle();
}

async function testEtDateRolloverReuse() {
  historyDelayMs = 1200;
  historyCalls = 0;
  server.__multiDayCache.clear();
  server.__historyCache.clear();
  now = saturday;
  setupContexts(friday);
  const previous = seedCanonical('pre', friday, saturday - 1000, 12222);
  now = et('2026-12-20T00:05');
  server.__dailyCache.set('sox', {
    closes: { '2026-12-17': 10000, [friday]: 10100 },
    expires: now + 30 * 60 * 1000
  });
  const rolled = await request('/api/index-kline?index=sox&period=pre&days=1&fast=1');
  assert.ok(rolled.elapsed < 400, 'ET rollover reuse took ' + rolled.elapsed + 'ms');
  assert.equal(rolled.payload.rows.at(-1).close, previous.rows.at(-1).close);
  const reused = server.lookupCanonicalMultiDayEntry('sox', 'pre');
  assert.equal(reused.date, '2026-12-20');
  assert.equal(reused.entry.payload.rows.at(-1).close, previous.rows.at(-1).close);
  await waitForIdle();
}

async function testBoundedColdCacheFallback() {
  now = saturday;
  historyDelayMs = 2500;
  historyCalls = 0;
  server.__multiDayCache.clear();
  server.__historyCache.clear();
  setupContexts(friday);
  const cold = await request('/api/index-kline?index=sox&period=full&days=1&fast=1');
  assert.ok(cold.elapsed < 900, 'cold fallback took ' + cold.elapsed + 'ms');
  assert.equal(cold.payload.ok, true);
  assert.ok(cold.payload.rows.length >= 2, 'cold fallback returned no rows');
  assert.equal(cold.payload.warning, '当前休市，展示最近交易日历史走势');
  const multi = await request('/api/index-kline?index=sox&period=post&days=2&fast=1');
  assert.ok(multi.elapsed < 900, 'cold multi-day fallback took ' + multi.elapsed + 'ms');
  assert.equal(multi.payload.ok, true);
  await waitForIdle();
}

async function testDiskPersistence() {
  now = saturday;
  historyDelayMs = 0;
  server.__multiDayCache.clear();
  setupContexts(friday);
  const payload = seedCanonical('overnight', friday, saturday, 13333);
  const writing = server.persistCanonicalMultiDayCache();
  assert.equal(server.persistCanonicalMultiDayCache(), writing);
  await writing;
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.existsSync(file + '.tmp'), false);
  const disk = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  assert.equal(disk.entries['sox:v5:overnight:canonical:' + friday].payload.price, payload.price);
  server.__multiDayCache.clear();
  server.__resetCanonicalMultiDayState();
  server.loadCanonicalMultiDayCache();
  const loaded = server.lookupCanonicalMultiDayEntry('sox', 'overnight');
  assert.equal(loaded.entry.payload.rows.at(-1).close, payload.rows.at(-1).close);
  historyDelayMs = 1200;
  const replay = await request('/api/index-kline?index=sox&period=overnight&days=1&fast=1');
  assert.ok(replay.elapsed < 400, 'disk-loaded replay took ' + replay.elapsed + 'ms');
  assert.equal(replay.payload.rows.at(-1).close, payload.rows.at(-1).close);
  await waitForIdle();
}

async function testSerialWrites() {
  const write = fs.promises.writeFile;
  let active = 0;
  let peak = 0;
  let writes = 0;
  let second;
  const fileBefore = fs.readFileSync(file);
  try {
    fs.promises.writeFile = async (...args) => {
      active++;
      peak = Math.max(peak, active);
      if (++writes === 1) {
        seedCanonical('regular', friday, saturday, 15200);
        second = server.persistCanonicalMultiDayCache();
      }
      try {
        return await write(...args);
      } finally {
        active--;
      }
    };
    const first = server.persistCanonicalMultiDayCache();
    await first;
    assert.equal(second, first);
    assert.equal(peak, 1);
    assert.equal(writes, 2);
    const disk = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
    assert.equal(disk.entries['sox:v5:regular:canonical:' + friday].payload.price, 15201);
    assert.ok(!fs.readFileSync(file).equals(fileBefore));
    const good = fs.readFileSync(file);
    fs.promises.writeFile = async (...args) => {
      await write(...args);
      throw new Error('simulated disk error');
    };
    await server.persistCanonicalMultiDayCache();
    assert.deepEqual(fs.readFileSync(file), good);
    assert.ok(!fs.existsSync(file + '.tmp'));
  } finally {
    fs.promises.writeFile = write;
  }
}

function testForegroundWaitDefaultsAndOverride() {
  const previous = process.env.CANONICAL_FOREGROUND_WAIT_MS;
  try {
    delete process.env.CANONICAL_FOREGROUND_WAIT_MS;
    assert.equal(server.canonicalForegroundWaitMs(true), 1500);
    assert.equal(server.canonicalForegroundWaitMs(false), 2500);
    process.env.CANONICAL_FOREGROUND_WAIT_MS = '400';
    assert.equal(server.canonicalForegroundWaitMs(true), 400);
    assert.equal(server.canonicalForegroundWaitMs(false), 400);
    process.env.CANONICAL_FOREGROUND_WAIT_MS = '50';
    assert.equal(server.canonicalForegroundWaitMs(true), 200);
    process.env.CANONICAL_FOREGROUND_WAIT_MS = '0';
    assert.equal(server.canonicalForegroundWaitMs(true), 1500);
    process.env.CANONICAL_FOREGROUND_WAIT_MS = '';
    assert.equal(server.canonicalForegroundWaitMs(false), 2500);
  } finally {
    if (previous == null) delete process.env.CANONICAL_FOREGROUND_WAIT_MS;
    else process.env.CANONICAL_FOREGROUND_WAIT_MS = previous;
  }
}

function testOvernightTtlOnlyWhenWindowOpen() {
  const previous = now;
  try {
    now = saturday;
    assert.equal(server.canonicalMultiDayTtl('overnight'), 30 * 60 * 1000);
    assert.equal(server.canonicalMultiDayTtl('full'), 30 * 60 * 1000);
    now = christmas;
    assert.equal(server.canonicalMultiDayTtl('overnight'), 30 * 60 * 1000);
    now = et('2026-12-21T10:00');
    assert.equal(server.canonicalMultiDayTtl('overnight'), 30 * 60 * 1000);
    now = et('2026-12-20T21:00');
    assert.equal(server.canonicalMultiDayTtl('overnight'), 60000);
    now = et('2026-12-21T21:30');
    assert.equal(server.canonicalMultiDayTtl('overnight'), 60000);
  } finally {
    now = previous;
  }
}

async function testFastModeDoesNotBlockOnHoliday() {
  now = christmas;
  historyDelayMs = 2500;
  historyCalls = 0;
  server.__multiDayCache.clear();
  server.__historyCache.clear();
  setupContexts('2026-12-24');
  server.__dailyCache.set('sox', {
    closes: { '2026-12-23': 10000, '2026-12-24': 10100 },
    expires: now + 30 * 60 * 1000
  });
  const started = realNow();
  const [full, pre, post] = await Promise.all([
    request('/api/index-kline?index=sox&period=full&days=1&fast=1'),
    request('/api/index-kline?index=sox&period=pre&days=1&fast=1'),
    request('/api/index-kline?index=sox&period=post&days=1&fast=1')
  ]);
  const elapsed = realNow() - started;
  assert.ok(elapsed < 1200, 'holiday fast=1 batch took ' + elapsed + 'ms');
  for (const result of [full, pre, post]) {
    assert.equal(result.payload.ok, true);
    assert.ok(
      result.payload.rows.length >= 2,
      result.payload.period + ' rows=' + result.payload.rows.length + ' source=' + result.payload.source
    );
    assert.equal(result.payload.tradingDay, false);
    assert.equal(result.payload.warning, '当前休市，展示最近交易日历史走势');
  }
  await waitForIdle();
}

async function main() {
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  process.env.SOX_SKIP_LISTEN = '1';
  process.env.FUTU_HOST = '127.0.0.1';
  process.env.FUTU_PORT = String(socket.address().port);
  process.env.INDEX_CANONICAL_FILE = file;
  process.env.CANONICAL_FOREGROUND_WAIT_MS = '400';
  Date.now = () => now;
  server = require('../server');
  server.__indexFeeds.trend = async () => null;
  server.__historyPool.request = async () => {
    historyCalls += 1;
    if (historyDelayMs) await new Promise((resolve) => setTimeout(resolve, historyDelayMs));
    return { ok: true, rows: [] };
  };
  global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  try {
    testForegroundWaitDefaultsAndOverride();
    testOvernightTtlOnlyWhenWindowOpen();
    await testStaleWhileRevalidate();
    await testEtDateRolloverReuse();
    await testBoundedColdCacheFallback();
    await testDiskPersistence();
    await testSerialWrites();
    await testFastModeDoesNotBlockOnHoliday();
    console.log('index kline cache tests passed');
  } finally {
    await waitForIdle();
    await server.persistCanonicalMultiDayCache();
    socket.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
