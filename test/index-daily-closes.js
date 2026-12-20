'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-closes-'));
const file = path.join(dir, 'index_daily_closes.json');
const socket = net.createServer(client => client.end());
const dates = [3,4,7,8,9,10,11,14,15,16,17,18].map(day => '2026-12-' + String(day).padStart(2, '0'));
const et = (date, time) => Date.parse(date + 'T' + time + ':00-05:00');
const friday = dates.at(-1);
const now = et('2026-12-19', '10:00');
const value = (index, date) => (index === 'ndx' ? 27300 : 10000) + dates.indexOf(date) * 8.25;
const bars = index => dates.map(date => ({ date, close: value(index, date) }));
let server;

function request(index, period, days) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = status => { if (status !== 200) reject(new Error(String(status))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', {
      url: `/api/index-kline?index=${index}&period=${period}&days=${days}&fast=1`
    }, res);
  });
}

async function testPriority() {
  const calls = [];
  const http = [];
  server.__historyPool.request = async (op, params, timeout) => {
    calls.push({ op, params, timeout });
    const rows = bars('ndx');
    rows.push({ date: '2026-12-19', close: 27300 }, { date: '2026-12-21', close: 27301 },
      { date: '2026-12-13', close: 27303 }, { date: '2026-11-26', close: 27200 },
      { date: '2026-12-00', close: 27304 }, { date: '2024-12-04', close: 20000 });
    return { ok: true, rows };
  };
  global.fetch = async url => { http.push(url); throw new Error('timeout'); };
  const [first, second] = await Promise.all([server.officialIndexCloses('ndx'), server.officialIndexCloses('ndx')]);
  assert.equal(first, second);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'index_daily');
  assert.equal(calls[0].params.symbol, '.NDX');
  assert.equal(calls[0].params.end, friday);
  assert.ok(calls[0].params.start < dates[0] && calls[0].timeout <= 3000);
  assert.deepEqual(http, []);
  assert.deepEqual(Object.keys(first).sort(), dates);
  for (const date of dates) assert.equal(first[date], value('ndx', date));
}

async function testPartial() {
  const sources = [];
  server.__historyPool.request = async (op, { symbol }) => {
    sources.push(symbol);
    const rows = bars('sox');
    rows[7].close = 0;
    rows[8].close = Infinity;
    rows[9].close = 27000;
    return { ok: true, rows };
  };
  global.fetch = async (url, { signal }) => {
    sources.push(new URL(url).hostname);
    if (!(signal instanceof AbortSignal)) throw new Error('timeout required');
    if (url.includes('yahoo')) {
      return { ok: true, json: async () => ({ chart: { result: [{
        timestamp: dates.map(date => et(date, '09:30') / 1000),
        indicators: { quote: [{ close: dates.map((date, i) =>
          i === 7 ? value('sox', date) : i === 11 ? 10100 : null) }] }
      }] } }) };
    }
    const rows = [8, 9].map(i => ({
      date: '12/' + dates[i].slice(-2) + '/2026',
      closeLast: '$' + value('sox', dates[i]).toLocaleString('en-US')
    }));
    return { ok: true, json: async () => ({ data: { tradesTable: { rows } } }) };
  };
  const daily = await server.officialIndexCloses('sox');
  assert.deepEqual(sources, ['.SOX', 'query1.finance.yahoo.com', 'api.nasdaq.com']);
  for (const date of dates) assert.equal(daily[date], value('sox', date));
  const disk = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(disk.sox, daily);
  assert.equal(disk.ndx[friday], value('ndx', friday));
}

async function testRestartAndReplay() {
  server.__dailyCache.clear();
  let calls = 0;
  server.__historyPool.request = async () => { calls++; return null; };
  global.fetch = async () => { calls++; throw new Error('offline'); };
  server.loadDailyCloses();
  for (const index of ['ndx', 'sox']) {
    const daily = await server.officialIndexCloses(index);
    assert.equal(calls, 0);
    const members = [{ symbol: 'NVDA' }];
    const rows = { NVDA: dates.flatMap(date => [
      { ts: et(date, '09:30'), close: 100 },
      { ts: et(date, '15:59'), close: index === 'ndx' ? 99.7 : 101.26 },
      { ts: et(date, '19:59'), close: 102 }
    ]) };
    server.__historyCache.set(index + ':lb17:lim12:2026-12-19', { timestamp: now, members, rows });
    server.adoptIndexTrend(index, { source: '富途网页历史分时', preClose: daily[dates.at(-2)],
      rows: [{ ts: et(friday, '09:31'), close: daily[friday] - 10 },
        { ts: et(friday, '16:00'), close: daily[friday] - 1 }] });
    for (const period of ['regular', 'full']) {
      const single = await request(index, period, 1);
      assert.equal(period === 'full' ? single.regularClose : single.price, daily[friday]);
      if (period === 'full') assert.notEqual(single.price, single.regularClose);
      for (const days of [2, 3, 4, 5, 10]) {
        const multi = await request(index, period, days);
        const closes = multi.rows.filter(row => row.regularClosePoint);
        assert.deepEqual(closes.map(r => r.dayKey), dates.slice(-days));
        for (const row of closes) assert.equal(row.close, value(index, row.dayKey));
        assert.equal(multi.price, single.price);
        assert.equal(multi.preClose, daily[dates.at(-2)]);
      }
    }
  }
  assert.equal(calls, 0);
  server.clearIndexCaches('sox');
  assert.equal((await server.officialIndexCloses('sox'))[friday], value('sox', friday));
  assert.equal(calls, 1);
}

async function testRetentionAndRecovery() {
  const saved = {};
  for (let i = 0; i < 150; i++) saved[new Date(now - 86400000 * i).toISOString().slice(0, 10)] = 27300;
  server.__dailyCache.clear();
  fs.writeFileSync(file, JSON.stringify({ ndx: saved }));
  server.loadDailyCloses();
  assert.equal(Object.keys(server.__dailyCache.get('ndx').closes).length, 60);
  Date.now = () => et('2026-12-21', '15:50');
  const calls = [];
  server.__historyPool.request = async () => { calls.push('OpenD'); return null; };
  global.fetch = async url => {
    if (url.includes('yahoo')) { calls.push('Yahoo'); throw new Error('timeout'); }
    calls.push('Nasdaq');
    const rows = [{ date: '12/21/2026', close: '27,400.12' }];
    return { ok: true, json: async () => ({ data: { tradesTable: { rows } } }) };
  };
  const live = await server.officialIndexCloses('ndx');
  assert.equal(live['2026-12-21'], undefined);
  Date.now = () => et('2026-12-21', '16:05');
  const refreshed = await server.officialIndexCloses('ndx');
  assert.deepEqual(calls, ['OpenD', 'Yahoo', 'Nasdaq']);
  assert.equal(refreshed['2026-12-21'], 27400.12);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file)).ndx).length, 60);
}

async function testDelayedRecovery() {
  Date.now = () => now;
  server.__dailyCache.clear();
  server.clearIndexCaches('ndx');
  const rows = bars('ndx');
  const missing = rows.splice(7, 1)[0];
  let attempts = 0;
  server.__historyPool.request = async () => ({ ok: true, rows: ++attempts === 1 ? rows : bars('ndx') });
  global.fetch = async () => { throw new Error('offline'); };
  const partial = await server.officialIndexCloses('ndx');
  assert.equal(partial[missing.date], undefined);
  assert.equal(JSON.parse(fs.readFileSync(file)).ndx[missing.date], undefined);
  const key = 'ndx:v5:regular:canonical:2026-12-19';
  server.__multiDayCache.set(key, { timestamp: now, payload: { rows: [{ close: 123 }] } });
  await server.officialIndexCloses('ndx');
  assert.equal(attempts, 1);
  Date.now = () => now + 61000;
  const complete = await server.officialIndexCloses('ndx');
  assert.equal(complete[missing.date], missing.close);
  assert.equal(attempts, 2);
  assert.equal(server.__multiDayCache.has(key), false);
}

async function main() {
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  process.env.SOX_SKIP_LISTEN = '1';
  process.env.FUTU_HOST = '127.0.0.1';
  process.env.FUTU_PORT = socket.address().port;
  process.env.INDEX_DAILY_CLOSE_FILE = file;
  Date.now = () => now;
  server = require('../server');
  const context = () => ({ constituents: [{ symbol: 'NVDA' }], store: {} });
  server.__setContexts({ ndx: context(), sox: context() });
  await testPriority();
  await testPartial();
  await testRestartAndReplay();
  await testRetentionAndRecovery();
  await testDelayedRecovery();
  console.log('index daily close tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  socket.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
