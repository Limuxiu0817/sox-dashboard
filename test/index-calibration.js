'use strict';

const assert = require('node:assert/strict');
process.env.SOX_SKIP_LISTEN = '1';
const server = require('../server');
const et = value => Date.parse(value + ':00-05:00');
function request(url) {
  return new Promise((resolve, reject) => {
    const res = new (require('node:events').EventEmitter)();
    res.writeHead = code => { if (code !== 200) reject(new Error(String(code))); };
    res.end = body => {
      res.emit('close');
      resolve(JSON.parse(body));
    };
    server.__server.emit('request', { url }, res);
  });
}

const friday = '2026-12-18';
const now = et('2026-12-19T10:00');
Date.now = () => now;

for (const time of ['19T10:00', '19T21:00', '20T10:00']) {
  const ref = server.mostRecentCompletedIndexPeriodReference('overnight', et('2026-12-' + time));
  assert.equal(server.sessionBounds('overnight', ref).end, et('2026-12-18T04:00'));
  assert.deepEqual(server.sessionBounds('full', et('2026-12-' + time)), {
    start: et('2026-12-17T20:00'), end: et('2026-12-18T20:00')
  });
}
assert.equal(server.sessionBounds('full', et('2026-12-25T10:00')).end,
  et('2026-12-24T20:00'));
assert.equal(server.sessionBounds('full', et('2026-12-20T20:01')).start,
  et('2026-12-20T20:00'));

const dates = [3,4,7,8,9,10,11,14,15,16,17,18].map(d => '2026-12-' + String(d).padStart(2, '0'));
const members = Array.from({ length: 12 }, (_, i) => ({ symbol: i === 1 ? 'NVDA' : 'S' + i }));
const store = {};
const rows = {};
for (const { symbol } of members) {
  const minutes = { overnight: [], pre: [], regular: [], post: [] };
  store[symbol] = { marketCap: symbol === 'S0' ? 10 : 1, prevClose: 100, minutes };
  rows[symbol] = [];
  for (const date of dates) {
    const open = et(date + 'T09:30');
    function add(period, offset, price, changePct = 0) {
      const ts = open + offset * 60000;
      rows[symbol].push({ ts, close: price });
      if (date === friday) minutes[period].push({ timestamp: ts, price, changePct });
    }
    if (symbol !== 'S0') {
      add('overnight', -810, 100, 6.47);
      add('overnight', -331, 100, 8.4);
      add('pre', -330, 100, -0.5);
      add('pre', -329, 100, 3.1);
      add('pre', -165, 100, 3.4);
    }
    add('pre', -164, 100, 0.07);
    add('pre', -1, 100, 0.1);
    for (let i = 0; i < 390; i++) add('regular', i, 100);
    add('post', 390, 100, 5);
    add('post', 629, 101, -5);
  }
}
server.__setContexts({ ai: { constituents: [] }, top10: { constituents: [] }, sox: { constituents: members, store }, ndx: { constituents: members, store } });

async function check(index, base) {
  if (index === 'sox') {
    const stock = await request('/api/kline?symbol=NVDA&period=full');
    assert.ok(stock.rows.length > 390);
    assert.equal(stock.rows[0].ts, et('2026-12-17T20:00'));
    assert.equal(stock.rows.at(-1).ts, et(friday + 'T19:59'));
  }
  const prices = dates.map((_, i) => base + i * 10);
  global.fetch = async (url, { body }) => {
    assert.equal(url, 'https://indexes.nasdaqomx.com/Index/HistoryChartData');
    assert.equal(new URLSearchParams(body).get('id'), index.toUpperCase());
    return { ok: true, json: async () => dates.map((date, i) => ({ x: Date.parse(date), y: prices[i] })) };
  };
  const closes = await server.officialIndexCloses(index);
  assert.equal(closes[friday], prices.at(-1));
  server.__historyCache.set(index + ':lb17:lim12:2026-12-19', { timestamp: now, members, rows });
  const snapshots = server.snapshotIndexHistory(index, friday);
  for (const period of ['overnight', 'pre', 'regular', 'post', 'full']) {
    const payload = await server.getCanonicalMultiDayPayload(index, period);
    const single = server.calibratedIndexRows(index, snapshots, period, 1, closes, friday);
    assert.ok(single.length >= 2);
    assert.equal(payload.constituentCount, 12);
    if (period !== 'regular') {
      const url = '/api/index-kline?fast=1&index=' + index + '&period=' + period;
      const replay = await request(url);
      const multi = await request(url + '&days=2');
      assert.equal(replay.preClose, prices.at(-2));
      assert.equal(replay.price, multi.price);
      if (period === 'full') {
        assert.equal(replay.regularClose, prices.at(-1));
        assert.equal(replay.regularPreClose, prices.at(-2));
        assert.notEqual(replay.price, replay.regularClose);
      }
      assert.equal(replay.rows.at(-1).ts, multi.rows.at(-1).ts);
    }
    for (const days of [2,3,4,5,10]) {
      const projected = server.projectMultiDayPayload(payload, days).rows;
      assert.equal(new Set(projected.map(row => row.dayKey)).size, days);
      assert.equal(projected.at(-1).ts, single.at(-1).ts);
      assert.equal(projected.at(-1).close, single.at(-1).close);
      if (period === 'regular' || period === 'full') {
        for (const day of dates.slice(-days)) {
          const row = projected.find(r => r.ts === et(day + 'T15:59'));
          assert.equal(row?.close, closes[day]);
        }
      }
    }
    for (const row of single) {
      if (row.ts < et(friday + 'T09:30')) assert.equal(row.close, prices.at(-2));
    }
    if (period === 'full') {
      assert.equal(single[0].ts, et('2026-12-17T20:00'));
      assert.equal(single.at(-1).ts, et(friday + 'T19:59'));
      assert.ok(Math.abs(single.at(-1).close - prices.at(-1) * 1.01) < 1e-8);
    }
  }
}
async function liveOvernight() {
  const ts = et('2026-12-20T23:33');
  Date.now = () => ts;
  const history = { members: [{ symbol: 'S0' }], rows: { S0: [
    { ts: et('2026-12-18T15:59'), close: 100 },
    { ts: et('2026-12-20T20:00'), close: 100 },
    { ts, close: 101 },
    { ts: ts + 60000, close: 102 }
  ] } };
  const live = server.calibratedIndexRows('sox', history, 'overnight', 2, { [friday]: 10000 });
  assert.equal(live.at(-1).ts, ts);
  const weight = server.indexWeightsForDate('sox', '2026-12-21').S0;
  assert.ok(Math.abs(live.at(-1).close - (10000 + 100 * weight)) < 1e-8);
  assert.equal(live.at(-1).dayKey, '2026-12-21');
}

check('sox', 10000).then(() => check('ndx', 21000)).then(liveOvernight)
  .then(() => console.log('index calibration tests passed'))
  .catch(error => { console.error(error); process.exitCode = 1; });
