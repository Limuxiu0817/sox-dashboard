'use strict';

const assert = require('node:assert/strict');
process.env.SOX_SKIP_LISTEN = '1';
process.env.MINUTE_PERSIST_MS = 'Infinity';
const api = require('../server');
const et = t => Date.parse(t + ':00-05:00');
const hk = t => Date.parse(t + ':00+08:00');
let now = et('2026-12-30T01:33');
Date.now = () => now;
const context = () => ({ now, market: 'US', symbol: 'NVDA', session: 'overnight', openDReady: true });
const read = (ctx, period) => api.readStockKline(ctx, period, new AbortController().signal);
const cache = (ctx, period, bounds, age = 0) => {
  api.__klineCache.set(ctx.symbol + ':' + period, {
    bounds, rows: [{ ts: bounds.start + 60000, close: 100 }],
    timestamp: ctx.now - age, session: ctx.session
  });
};

async function testRefresh() {
  const ctx = context();
  const bounds = api.sessionBounds('overnight', now);
  cache(ctx, 'overnight', bounds, 13000);
  let calls = 0;
  const fresh = close => ({ ok: true, rows: [{ ts: now - 60000, close }] });
  api.__klinePool.request = async (op, params, budget) => {
    calls++;
    assert.ok(budget > 0 && budget <= 6000);
    assert.equal(params.period, 'overnight');
    return fresh(105);
  };
  const pair = await Promise.all([read(ctx, 'overnight'), read(ctx, 'overnight')]);
  for (const result of pair) {
    assert.equal(result.rows[0].close, 105);
    assert.ok(!Object.hasOwn(result, 'stale'));
  }
  assert.equal(calls, 1);
  assert.equal(api.__activeHeavyRequests(), 0);
  cache(ctx, 'overnight', bounds, 13000);
  api.__klinePool.request = async () => { throw new Error('offline'); };
  assert.ok((await read(ctx, 'overnight')).stale);
  let release;
  api.__klinePool.request = () => new Promise(resolve => { release = resolve; });
  const started = new Date().getTime();
  const stale = await read(ctx, 'overnight');
  const elapsed = new Date().getTime() - started;
  assert.ok(elapsed >= 1000 && elapsed < 3000, 'refresh grace ' + elapsed);
  assert.ok(stale.stale);
  assert.equal(api.__activeHeavyRequests(), 1);
  release(fresh(107));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(api.__activeHeavyRequests(), 0);
  assert.equal((await read(ctx, 'overnight')).rows[0].close, 107);
}

async function testCompletedWindows() {
  let calls = 0;
  global.fetch = async () => { throw new Error('offline'); };
  api.__klinePool.request = async () => { calls++; return { ok: true, rows: [] }; };
  for (const [market, time, session, period, end] of [
    ['US', '2026-12-30T07:00', 'pre', 'regular', '2026-12-29T16:00'],
    ['US', '2026-12-30T12:00', 'regular', 'post', '2026-12-29T20:00'],
    ['US', '2026-12-30T17:00', 'post', 'regular', '2026-12-30T16:00'],
    ['US', '2026-12-24T14:00', 'post', 'regular', '2026-12-24T13:00'],
    ['US', '2026-12-25T14:00', 'closed', 'post', '2026-12-24T17:00'],
    ['US', '2026-12-26T22:00', 'closed', 'overnight', '2026-12-24T04:00'],
    ['US', '2026-12-27T21:00', 'overnight', 'regular', '2026-12-24T13:00'],
    ['HK', '2026-12-29T08:00', 'closed', 'regular', '2026-12-28T16:00'],
    ['HK', '2026-12-29T17:00', 'closed', 'full', '2026-12-29T16:00'],
    ['HK', '2026-12-26T11:00', 'closed', 'regular', '2026-12-24T12:00'],
    ['HK', '2027-01-01T11:00', 'closed', 'full', '2026-12-31T12:00']
  ]) {
    const stamp = market === 'US' ? et : hk;
    now = stamp(time);
    const ctx = { ...context(), market, session, symbol: market === 'US' ? 'NVDA' : '02513.HK' };
    const bounds = api.stockKlineWindow(ctx, period);
    assert.equal(bounds.end, stamp(end), time);
    cache(ctx, period, bounds, 20000);
    assert.equal((await read(ctx, period)).rows[0].close, 100);
  }
  assert.equal(calls, 0);
  now = et('2026-12-30T17:00');
  const ctx = { ...context(), session: 'post' };
  const old = api.sessionBounds('regular', et('2026-12-29T12:00'));
  cache(ctx, 'regular', old);
  ctx.stock = { minutes: { regular: [{ timestamp: old.end, price: 102 }] } };
  api.__klinePool.request = async () => ({ ok: true, rows: [{ ts: old.end, close: 101 }] });
  assert.equal(await read(ctx, 'regular'), null);
  api.__klinePool.request = async () => ({ ok: true, rows: [{ ts: now - 3600000, close: 103 }] });
  const updated = await read(ctx, 'regular');
  assert.equal(updated.rows[0].close, 103);
  assert.equal(updated.bounds.end, now - 3600000);
}

async function testQuoteCooldown() {
  let count = 0;
  global.fetch = async () => { count++; throw new Error('offline'); };
  api.__quoteCache.set('sox', { price: 101, prevClose: 100, ts: now - 3600000, timestamp: now - 120000 });
  assert.ok((await api.fetchIndexQuoteFallback('sox')).stale);
  assert.ok((await api.fetchIndexQuoteFallback('sox')).stale);
  assert.equal(count, 2);
  await assert.rejects(api.fetchIndexQuoteFallback('ndx'));
  await assert.rejects(api.fetchIndexQuoteFallback('ndx'));
  assert.equal(count, 4);
  api.__quoteCache.get('sox').ts += 60000; // 16:01 仍无效
  await assert.rejects(api.fetchIndexQuoteFallback('sox'));
  assert.equal(count, 4);
  now += 91000;
  await assert.rejects(api.fetchIndexQuoteFallback('sox'));
  assert.equal(count, 6);
}

async function main() {
  await testRefresh();
  await testCompletedWindows();
  await testQuoteCooldown();
  console.log('stock kline refresh, completed US/HK windows and quote cooldown passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
