'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
process.env.SOX_SKIP_LISTEN = '1';
const server = require('../server');

const date = '2026-12-17';
const prior = '2026-12-16';
const et = (time, day = date) => Date.parse(day + 'T' + time + ':00-05:00');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b);
const tick = () => new Promise(resolve => setImmediate(resolve));
const cases = {
  ndx: { time: '11:14', prevClose: 26252.68, price: 27144.51, lowPrice: 26715.66, highPrice: 27144.58 },
  sox: { time: '11:05', prevClose: 9369.93, price: 9949.86, lowPrice: 9747.93, highPrice: 9969.03 }
};
let now;
Date.now = () => now;
global.fetch = async () => { throw new Error('offline'); };

function request(key, period = 'regular') {
  const url = '/api/index-kline?fast=1&index=' + key + '&period=' + period;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fast poll waited on feed: ' + url)), 1000);
    const res = new EventEmitter();
    res.writeHead = status => { if (status !== 200) reject(new Error(String(status))); };
    res.end = body => {
      clearTimeout(timer);
      res.emit('close');
      resolve(JSON.parse(body));
    };
    server.__server.emit('request', { url }, res);
  });
}

function setup(key, prevClose) {
  server.clearIndexCaches(key);
  server.__dailyCache.set(key, { day: now < et('16:00') ? prior : date,
    closes: { [prior]: prevClose }, expires: now + 60000 });
  const ctx = { constituents: [{ symbol: 'A', weight: 0.25 }, { symbol: 'B', weight: 0.75 }], store: {} };
  server.__setContexts({ [key]: ctx });
  return ctx;
}

function checkQuote(payload, q) {
  assert.equal(payload.price, q.price);
  assert.equal(payload.rows.at(-1).close, q.price);
  assert.equal(payload.rangeHigh, q.highPrice);
  assert.equal(payload.rangeLow, q.lowPrice);
  assert.equal(payload.preClose, q.prevClose);
  near(payload.changePct, 100 * (q.price / q.prevClose - 1));
  near(payload.amplitude, 100 * (q.highPrice - q.lowPrice) / q.prevClose);
  const minutes = new Set();
  for (const row of payload.rows) {
    assert.ok(row.ts >= payload.bounds.start && row.ts <= Math.min(now, payload.bounds.end));
    assert.ok(row.low >= q.lowPrice && row.high <= q.highPrice);
    assert.ok(row.low <= row.close && row.close <= row.high);
    minutes.add(Math.floor(row.ts / 60000));
  }
  assert.equal(minutes.size, payload.rows.length);
}

async function refresh(key, state, period) {
  const q = cases[key];
  now = et(q.time);
  setup(key, q.prevClose);
  if (state !== 'empty') {
    const ts = state === 'prior' ? et('15:59', prior) : now - 60000;
    server.__trendCache.set(key, {
      timestamp: state === 'expired' ? now - 6000 : now, stale: state === 'stale',
      source: 'Nasdaq 官方指数分时', preClose: q.prevClose, rows: [{ ts, close: q.price - 3 }]
    });
  }
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = [];
  server.__indexFeeds.openDReady = async () => true;
  server.__klinePool.request = async (op, params) => {
    calls.push([op, params.symbol, params.period, params.current]);
    await gate;
    return { ok: true, rows: [
      { time: date + ' 09:30:00', close: q.lowPrice + 3, low: q.lowPrice + 1 },
      { ts: now - 60000, close: q.price - 5 },
      { ts: now, close: q.price - 1 },
      { ts: now + 60000, close: q.price + 100 }
    ] };
  };
  server.__quotePool.request = async (op, params) => {
    calls.push([op, ...params.symbols]);
    await gate;
    return { ok: true, rows: [{ ...q, symbol: params.symbols[0], lastPrice: q.price,
      updateTime: date + ' ' + q.time + ':00' }] };
  };
  const first = await request(key, period);
  assert.equal(first.rows.length, ['prior', 'empty'].includes(state) ? 0 : 1);
  await request(key, period);
  const symbol = '.' + key.toUpperCase();
  assert.deepEqual(calls.sort(), [['kline', symbol, 'regular', true], ['snapshot', symbol]]);
  release();
  await tick();
  for (const view of ['regular', 'full']) {
    const result = await request(key, view);
    checkQuote(result, q);
    assert.equal(result.estimated, false);
    assert.equal(result.rows.length, 3);
    assert.equal(result.rows[0].close, q.lowPrice + 3);
    assert.equal(result.rows[1].close, q.price - 5);
  }
  assert.equal(calls.length, 2, 'fresh polls must reuse both caches');
  // Applying a tick must not overwrite the cached candle or roll back a newer trade.
  const last = server.__trendCache.get(key).rows.at(-1);
  assert.equal(last.close, q.price - 1);
  const cached = server.__quoteCache.get(key);
  now += 60000;
  cached.ts = now;
  cached.timestamp = now;
  server.__trendCache.get(key).timestamp = now;
  const advanced = await request(key);
  checkQuote(advanced, q);
  assert.equal(advanced.rows.length, 4);
  assert.equal(advanced.rows.at(-1).ts, now);
  cached.ts -= 120000;
  last.high = q.highPrice;
  const newer = await request(key);
  assert.equal(newer.price, last.close);
  assert.equal(newer.rangeHigh, last.high);
  assert.equal(newer.rangeLow, q.lowPrice + 1);
}

async function fallback(key) {
  now = et('11:05');
  const ctx = setup(key, 1000);
  server.__indexFeeds.trend = server.__indexFeeds.quote = async () => null;
  ctx.store.A = { tradeDate: date, prevClose: 100, regular: { price: 108 },
    minutes: { regular: [100, 104, 108].map((price, i) => ({ price, timestamp: now - (2 - i) * 60000 })) } };
  const partial = await request(key);
  assert.equal(partial.estimated, true);
  near(partial.estimatedCoverage, 0.25);
  near(partial.price, 1020);
  near(server.estimatePeriodPrice(key, 'regular', 1000, date), 1020);
  const q = { ts: now, timestamp: now, price: 1016, prevClose: 1000, lowPrice: 999,
    highPrice: 1017, source: '富途 OpenD 指数快照' };
  for (const invalid of [{ ts: et('16:00', prior) }, { ts: now + 60000 }, { highPrice: 1010 },
    { lowPrice: 1020 }, { price: 5000 }]) {
    server.__quoteCache.set(key, { ...q, ...invalid });
    near((await request(key)).price, partial.price);
  }
  server.__quoteCache.set(key, q);
  for (const period of ['regular', 'full']) {
    const anchored = await request(key, period);
    assert.equal(anchored.estimated, true);
    checkQuote(anchored, q);
    assert.equal(anchored.rows[0].close, q.lowPrice);
    near(anchored.rows[1].close, 1010 * q.price / 1020);
    assert.ok(anchored.rows.every(r => !r.regularClosePoint));
  }
  ctx.store = {};
  ctx.indexDays.clear();
  const only = await request(key);
  checkQuote(only, q);
  assert.equal(only.estimated, false);
  assert.equal(only.rows.length, 1);
}

async function extended() {
  now = et('16:05');
  const ctx = setup('sox', 1000);
  const point = (time, price) => ({ timestamp: et(time), price });
  ctx.store.A = { tradeDate: date, prevClose: 100, regular: { price: 110 }, minutes: {
    pre: [point('09:28', 102), point('09:29', 104)],
    regular: [point('09:30', 105), point('15:59', 110)],
    post: [point('16:00', 110), point('16:05', 114.4)]
  }};
  server.__quoteCache.set('sox', { source: '富途 OpenD 指数快照', ts: et('16:00'),
    price: 1040, prevClose: 1000, timestamp: now });
  near((await request('sox', 'post')).price, 1040 * 1.01);
  server.__trendCache.set('sox', { source: 'Nasdaq 官方指数分时', timestamp: now,
    preClose: 1000, rows: [{ ts: et('09:30'), close: 1014 }, { ts: et('15:59'), close: 1040 }] });
  const full = await request('sox', 'full');
  assert.equal(full.rows.find(r => r.ts === et('09:29')).close, 1010);
  assert.equal(full.rows.find(r => r.ts === et('09:30')).close, 1014);
  assert.equal(full.rows.find(r => r.ts === et('16:00')).close, 1040);
  assert.equal(full.regularClose, 1040);
  near(full.price, 1040 * 1.01);

  now = et('09:29');
  server.clearIndexCaches('sox');
  server.__dailyCache.set('sox', { day: prior, closes: {}, expires: now + 60000 });
  server.__quoteCache.set('sox', { source: '富途 OpenD 指数快照', ts: et('16:00', prior),
    price: 1000, prevClose: 970, highPrice: 1001, lowPrice: 969, timestamp: now });
  const pre = await request('sox', 'pre');
  assert.equal(pre.rows.at(-1).ts, now);
  near(pre.preClose, 1000);
  near(pre.price, 1010);
  near(pre.rangeHigh, 1010);
}

async function main() {
  await refresh('ndx', 'prior', 'regular');
  await refresh('sox', 'stale', 'full');
  await refresh('sox', 'empty', 'regular');
  await refresh('ndx', 'expired', 'full');
  for (const key of Object.keys(cases)) await fallback(key);
  await extended();
  console.log('intraday index accuracy tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
