'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-trend-'));
const file = path.join(dir, 'index_trend_snapshots.json.gz');
process.env.SOX_SKIP_LISTEN = '1';
process.env.INDEX_TREND_SNAPSHOT_FILE = file;
const server = require('../server');
server.__indexFeeds.trend = server.__indexFeeds.quote = async () => null;
const friday = '2026-12-18';
const et = (time, date = friday) => Date.parse(date + 'T' + time + ':00-05:00');
const point = (time, close, date) => ({ ts: et(time, date), close });
const regular = server.sessionBounds('regular', et('12:00'));
const sessionKey = 'ndx:weighted:regular:' + regular.start;
const eastmoney = '东方财富指数行情';
const bad = point('09:30', 24399.77);
const good = [point('09:31', 27335.27), point('09:32', 27341), point('15:59', 27400)];
const trend = { source: '富途网页历史分时', preClose: 27300, rows: [
  bad, { ...good[0], low: 24399.77 }, point('09:33', 26000), good[1],
  point('09:34', 27350), good[2], point('16:00', 24888.18)
] };
const levels = [27335.27, 27341, 27350, 27400];
const prices = rows => rows.map(r => r.close);

function request() {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = status => { if (status !== 200) reject(new Error(String(status))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url: '/api/index-kline?index=ndx&period=regular&days=1&fast=1' }, res);
  });
}

async function testSnapshot() {
  const session = { rows: trend.rows, updatedAt: Date.now() };
  const data = { indexes: { ndx: trend }, sessions: {
    [sessionKey]: session, ['ndx:full:' + regular.start]: session
  }};
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(data)));
  server.loadIndexTrendSnapshots();
  assert.deepEqual(prices(server.__trendCache.get('ndx').rows), levels);
  assert.deepEqual(prices(server.readSessionSeries('ndx', 'regular', regular)), levels);
  server.persistIndexTrendSnapshotsSync();
  const clean = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  assert.deepEqual(prices(clean.indexes.ndx.rows), levels);
  for (const value of Object.values(clean.sessions)) assert.deepEqual(prices(value.rows), levels);
  assert.ok(!JSON.stringify(clean).includes('24399.77'));
  // Also guard fast responses when an older in-memory series bypasses the fetch path.
  server.__trendCache.set('ndx', trend);
  assert.deepEqual(prices(server.indexTrendSnapshotPayload().indexes.ndx.rows), levels);
  const result = await request();
  assert.deepEqual(prices(result.rows), levels);
  assert.equal(result.openPrice, 27335.27);
  assert.equal(result.rangeLow, 27335.27);
  assert.equal(result.preClose, 27300);
  assert.equal(result.price, 27400);
}

async function testOpening() {
  Date.now = () => et('09:31');
  const current = server.adoptIndexTrend('ndx', { ...trend, rows: [bad, good[0]] });
  assert.deepEqual(prices(current.rows), [27335.27]);
  assert.deepEqual(prices((await request()).rows), [27335.27]);
  assert.throws(() => server.adoptIndexTrend('ndx', {
    source: eastmoney, preClose: 27300, rows: [bad]
  }));
  Date.now = () => et('10:00', '2026-12-19');
}

function testMerge() {
  // The primary web series starts at 09:31. An earlier source left a lone 09:30.
  server.__trendCache.set('ndx', { source: eastmoney, rows: [bad] });
  const merged = server.adoptIndexTrend('ndx', { ...trend, rows: good });
  assert.deepEqual(prices(merged.rows), prices(good));
  const previous = server.__trendCache.get('ndx');
  for (const invalid of [
    { preClose: 24888.18, rows: [point('15:59', 24399.77)] },
    { preClose: 27300, rows: [point('15:59', 24888.18)] },
    { preClose: 27300, rows: [point('15:59', 27300, '2026-12-17')] },
    { preClose: 27300, rows: [point('10:00', 27300)] },
    { preClose: 27300, rows: [point('15:59', 27300, '2026-12-21')] }
  ]) {
    assert.throws(() => server.adoptIndexTrend('ndx', { ...invalid, source: eastmoney }));
    assert.equal(server.__trendCache.get('ndx'), previous);
  }
  const mixed = server.adoptIndexTrend('ndx', {
    source: eastmoney, preClose: 27300, rows: [bad, point('09:31', 27305), point('16:00', 27401)]
  });
  assert.deepEqual(prices(mixed.rows), [...prices(good), 27401]);
  assert.equal(server.__previousCloseCache.has('ndx'), false);
  // No comparison across trading days, and sparse but valid session moves survive.
  const gap = server.adoptIndexTrend('sox', { source: 'Nasdaq 官方指数分时', preClose: 10000,
    rows: [point('16:00', 10000, '2026-12-17'), point('09:30', 10600), point('09:31', 10603), point('16:00', 10604)] });
  assert.deepEqual(prices(gap.rows), [10000, 10600, 10603, 10604]);
}

async function testFallback() {
  server.__dailyCache.set('ndx', { closes: { '2026-12-17': 27300, [friday]: 27400 } });
  const payload = { code: 'NDX100', preClose: 27300, trends: [
    '2026-12-18 22:30,24399.77,24399.77', '2026-12-18 22:31,27335,27335.27',
    '2026-12-19 04:59,27400,27400'
  ] };
  const urls = [];
  global.fetch = async url => {
    urls.push(new URL(url));
    return { ok: true, json: async () => ({ data: payload }) };
  };
  const window = await server.fetchIndexTrendWindow('ndx', 5);
  assert.deepEqual(prices(window.rows), [27335.27, 27400]);
  payload.code = 'NDX';
  await assert.rejects(server.fetchIndexTrendWindow('ndx', 5), /指数代码不匹配/);
  payload.code = 'NDX100';
  payload.preClose = 24888.18;
  await assert.rejects(server.fetchIndexTrendWindow('ndx', 5));
  Object.assign(payload, { f57: 'NDX100', f43: 2439977, f60: 2488818, f86: et('16:00') / 1000 });
  await assert.rejects(server.fetchEastmoneyIndexQuote('ndx'));
  Object.assign(payload, { f43: 2740000, f60: 2730000, f86: et('16:00', '2026-12-17') / 1000 });
  await assert.rejects(server.fetchEastmoneyIndexQuote('ndx'));
  payload.f86 = et('16:00') / 1000;
  assert.equal((await server.fetchEastmoneyIndexQuote('ndx')).price, 27400);
  payload.f57 = 'NDX';
  await assert.rejects(server.fetchEastmoneyIndexQuote('ndx'));
  assert.ok(urls.every(url => url.searchParams.get('secid') === '100.NDX100'));
  assert.equal(server.__previousCloseCache.has('ndx'), false);
}

async function main() {
  Date.now = () => et('10:00', '2026-12-19');
  server.__setContexts({ ndx: { store: {}, constituents: [] } });
  await testSnapshot();
  server.__trendCache.clear();
  await testOpening();
  testMerge();
  await testFallback();
  console.log('index trend quality tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
