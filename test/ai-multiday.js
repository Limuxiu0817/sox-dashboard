'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
process.env.SOX_SKIP_LISTEN = '1';
process.env.CANONICAL_FOREGROUND_WAIT_MS = '200';
const api = require('../server');
const et = time => Date.parse(time.replace(' ', 'T') + ':00-05:00');
const now = et('2026-12-30 01:33');
Date.now = () => now;
const members = [{ symbol: 'NVDA', sectorKey: 'compute' }];
const stock = { symbol: 'NVDA', prevClose: 100, minutes: {} };
api.__setContexts({ ai: { constituents: members, store: { NVDA: stock }, status: { session: 'overnight' } } });
const bars = times => times.map((t, i) => ({ ts: et(t), close: 100 + i }));
const history = bars([
  '2026-12-18 20:00', '2026-12-24 17:00', '2026-12-25 01:00',
  '2026-12-27 20:00', '2026-12-27 22:10', '2026-12-28 03:59',
  '2026-12-28 04:00', '2026-12-28 09:29', '2026-12-28 09:30',
  '2026-12-28 15:59', '2026-12-28 16:00', '2026-12-28 19:59',
  '2026-12-28 20:00', '2026-12-29 03:59', '2026-12-29 04:00',
  '2026-12-29 09:29', '2026-12-29 09:30', '2026-12-29 15:59',
  '2026-12-29 16:00', '2026-12-29 19:59', '2026-12-29 20:00',
  '2026-12-30 01:32', '2026-12-30 02:00'
]);

function request(period, days, closeEarly = false) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = code => { if (code !== 200) reject(new Error('HTTP ' + code)); };
    // 等请求处理器的 finally 释放槽位后再检查计数。
    res.end = body => setImmediate(() => resolve(JSON.parse(body)));
    api.__server.emit('request', {
      url: '/api/index-kline?index=ai&fast=1&period=' + period + '&days=' + days
    }, res);
    if (closeEarly) res.emit('close');
  });
}

function testBoundaries() {
  assert.equal(api.buildCanonicalLocalFallback('ai', 'regular'), null);
  assert.deepEqual(api.snapshotMultiDayHistory('ai'), { members: [], rows: {}, bases: {}, scope: 'snapshot' });
  for (const row of history.slice(0, 3)) {
    assert.equal(api.multiDayRowInPeriod(row.ts, 'overnight', 'US'), false);
  }
  for (const row of history.slice(3, 6)) {
    assert.ok(api.multiDayRowInPeriod(row.ts, 'overnight', 'US'));
    assert.equal(api.multiDayDateKey(row.ts, 'overnight', 'US'), '2026-12-28');
    assert.equal(api.multiDayDateKey(row.ts, 'full', 'US'), '2026-12-28');
  }
  for (const period of ['pre', 'regular', 'post', 'overnight']) {
    const bounds = api.sessionBounds(period, et('2026-12-29 11:00'));
    const times = [bounds.end - 120000, bounds.end - 60000, bounds.end];
    stock.minutes[period] = times.map((timestamp, i) => ({
      timestamp, price: i === 2 ? 120 : 100 + i, changePct: i === 2 ? 20 : i
    }));
    const rows = api.buildAiPeriodRows(period, bounds, 'overnight');
    assert.equal(rows.at(-1).ts, period === 'regular' ? bounds.end : bounds.end - 60000);
    assert.ok(rows.some(row => row.ts === bounds.end - 120000));
  }
  const night = et('2026-12-23 21:00');
  const full = api.sessionBounds('full', night);
  assert.deepEqual(api.subSessionBounds(full, 'overnight'), {
    start: et('2026-12-23 20:00'), end: et('2026-12-24 04:00')
  });
  stock.minutes = { overnight: [
    { timestamp: night, price: 101, changePct: 1 },
    { timestamp: night + 60000, price: 102, changePct: 2 }
  ] };
  Date.now = () => night + 60000;
  const result = api.buildAiIndexPayload('full');
  assert.ok(result.rows.length >= 2);
  assert.equal(result.rows.at(-1).ts, night + 60000);
  assert.equal(result.aiSectorSeries[0].rows.at(-1).ts, night + 60000);
  Date.now = () => now;
}

async function main() {
  testBoundaries();
  api.__historyPool.request = async () => ({ ok: true, rows: history });
  for (const [period, last] of Object.entries({
    pre: '2026-12-29 09:29', regular: '2026-12-29 15:59', post: '2026-12-29 19:59',
    overnight: '2026-12-30 01:32', full: '2026-12-29 19:59'
  })) {
    for (const days of [2, 5, 10]) {
      const result = await request(period, days);
      assert.ok(result.rows.length >= 4, period);
      assert.equal(result.rows.at(-1).ts, et(last), period);
      assert.equal(result.price, result.rows.at(-1).close);
      if (period === 'overnight') {
        assert.equal(result.rows.at(-1).dayKey, '2026-12-30');
        assert.ok(result.rows.every(row => row.ts >= history[3].ts));
        if (days > 2) assert.equal(result.rows[0].ts, history[3].ts);
      }
    }
  }

  // 冷启动：历史请求超时后先交付本地合成，后台成功后替换。
  api.__multiDayCache.clear();
  api.__aiHistoryCache.clear();
  let release;
  api.__historyPool.request = () => new Promise(resolve => { release = resolve; });
  stock.minutes = { regular: history.slice(16, 18).map(row => ({ timestamp: row.ts, price: row.close })) };
  const pending = request('regular', 5, true);
  assert.equal(api.__activeHeavyRequests(), 1);
  const fallback = await pending;
  assert.ok(fallback.stale && fallback.rows.length === 2);
  assert.equal(api.__activeHeavyRequests(), 0);
  release({ ok: true, rows: history });
  await Promise.all(api.__canonicalInFlight.values());
  assert.ok((await request('regular', 5)).rows.length > 2);

  // 无本地快照也不能因为前台等待预算耗尽而丢掉同一笔即将完成的历史。
  api.__multiDayCache.clear();
  api.__aiHistoryCache.clear();
  stock.minutes = {};
  api.__historyPool.request = () => new Promise(resolve =>
    setTimeout(() => resolve({ ok: true, rows: history }), 250));
  const slow = await request('overnight', 2, true);
  assert.equal(slow.rows.at(-1).ts, et('2026-12-30 01:32'));
  assert.equal(api.__activeHeavyRequests(), 0);
  // 一个成员慢，已返回的成员可先成线，不能把不完整结果存成正式缓存。
  api.__multiDayCache.clear();
  api.__aiHistoryCache.clear();
  members.push({ symbol: 'AMD', sectorKey: 'compute' });
  api.__historyPool.request = async (op, params) => params.symbol === 'AMD'
    ? new Promise(resolve => { release = resolve; }) : { ok: true, rows: history };
  const partial = await request('regular', 2);
  assert.ok(partial.stale && partial.rows.length >= 4);
  assert.equal(api.__multiDayCache.size, 0);
  release({ ok: true, rows: history });
  await Promise.all(api.__canonicalInFlight.values());
  assert.equal((await request('regular', 2)).stale, false);
  await assert.rejects(request('bad', 2), /400/);
  assert.equal(api.__activeHeavyRequests(), 0);
  console.log('AI multi-day, cold fallback, request lifecycle and session boundaries passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
