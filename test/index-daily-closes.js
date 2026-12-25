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
const value = (index, date) => {
  if (index === 'sox' && date === friday) return 10194.41172;
  const last = index === 'ndx' ? 27826.76 : 10194.41;
  return Number((last - (dates.length - 1 - dates.indexOf(date)) * 8.25).toFixed(2));
};
const giw = index => dates.map(date => ({ x: Date.parse(date), y: value(index, date) }));
const kline = (date, close) => [date, 123, close, 456, 100].join(',');
const json = body => ({ ok: true, json: async () => body });
const hosts = ['indexes.nasdaqomx.com', 'push2his.eastmoney.com', 'stock.finance.sina.com.cn',
  'query1.finance.yahoo.com', 'api.nasdaq.com'];
const warnings = [];
const timeouts = new WeakMap();
let server;

// Verify the actual requests outside fetch so fallback handling cannot hide a failed assertion.
function mockFeeds(...responses) {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url: new URL(url), ...options });
    const result = responses.shift();
    if (result instanceof Error) throw result;
    if (!result) throw new Error('unexpected request');
    return result;
  };
  return calls;
}

function checkCalls(calls, count) {
  assert.deepEqual(calls.map(call => call.url.hostname), hosts.slice(0, count));
  assert.deepEqual(calls.map(call => timeouts.get(call.signal)), [3500, 2500, 2200, 2200, 2200].slice(0, count));
  for (const call of calls) assert.equal(call.headers['User-Agent'], 'Mozilla/5.0');
}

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
  const points = giw('ndx');
  for (const date of ['2026-12-19', '2026-12-21', '2026-12-13', '2026-11-26', '2024-12-04']) {
    points.push({ x: Date.parse(date), y: 27300 });
  }
  points.push(null, { x: Infinity, y: 27300 }, { x: Date.parse(friday) + 1, y: 27800 },
    { x: Date.parse('2026-11-30'), y: 499 }, { x: Date.parse('2026-12-01'), y: 200001 },
    { x: Date.parse('2026-12-02'), y: '2.78e4' });
  const calls = mockFeeds(json(points));
  const [first, second] = await Promise.all([server.officialIndexCloses('ndx'), server.officialIndexCloses('ndx')]);
  assert.equal(first, second);
  checkCalls(calls, 1);
  const [call] = calls;
  assert.equal(call.url.href, 'https://indexes.nasdaqomx.com/Index/HistoryChartData');
  assert.equal(call.method, 'POST');
  assert.equal(call.headers.Referer, 'https://indexes.nasdaqomx.com/Index/History/NDX');
  assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(call.body);
  assert.equal(form.get('id'), 'NDX');
  assert.equal(form.get('endDate'), friday + 'T00:00:00.000');
  assert.match(form.get('startDate'), /^2026-\d\d-\d\dT00:00:00\.000$/);
  assert.ok(form.get('startDate') < dates[0]);
  assert.deepEqual(Object.keys(first).sort(), dates);
  for (const date of dates) assert.equal(first[date], value('ndx', date));
  assert.deepEqual(warnings, []);
}

async function testPartial() {
  const points = giw('sox');
  points[2].y = 0;
  points[4].y = Infinity;
  points[7].y = 27000;
  points[10].y = null;
  const calls = mockFeeds(
    json(points),
    json({ data: { code: 'SOX', market: 251, klines: [
      kline(dates[2], value('sox', dates[2])), kline(dates[4], '-'), kline(friday, 10194.41),
      kline('2026-12-19', 10180), kline('2026-12-21', 10181), null, 'invalid'
    ] } }),
    { ok: true, text: async () => 'var x=(' + JSON.stringify([
      { d: dates[4], c: String(value('sox', dates[4])) }, { d: friday, c: 10194.4 }
    ]) + ');' },
    json({ chart: { result: [{
      timestamp: dates.map(date => et(date, '09:30') / 1000),
      indicators: { quote: [{ close: dates.map((date, i) => i === 7 ? value('sox', date) : null) }] }
    }] } }),
    json({ data: { tradesTable: { rows: [{
      date: '12/17/2026', closeLast: '$' + value('sox', dates[10]).toLocaleString('en-US')
    }] } } })
  );
  const daily = await server.officialIndexCloses('sox');
  checkCalls(calls, 5);
  assert.ok(warnings.some(line => /SOX.*GIW.*2026-12-17/.test(line)));
  assert.ok(!warnings.some(line => line.includes('汇总')));
  assert.equal(new URLSearchParams(calls[0].body).get('id'), 'SOX');
  assert.equal(calls[1].url.searchParams.get('secid'), '251.SOX');
  assert.equal(calls[2].url.searchParams.get('symbol'), '.SOX');
  assert.equal(calls[2].headers.Referer, 'https://finance.sina.com.cn');
  assert.deepEqual(Object.keys(daily).sort(), dates);
  for (const date of dates) assert.equal(daily[date], value('sox', date));
  const disk = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(disk.sox, daily);
  assert.equal(disk.ndx[friday], 27826.76);
  assert.equal(fs.existsSync(file + '.tmp'), false);
}

async function testRestartAndReplay() {
  server.__dailyCache.clear();
  let calls = 0;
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
        for (const row of closes) {
          const prior = dates[dates.indexOf(row.dayKey) - 1];
          assert.equal(row.close, value(index, row.dayKey));
          assert.equal(row.sessionBase, value(index, prior));
        }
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

async function testEastmoney() {
  server.__dailyCache.clear();
  Date.now = () => now + 3600000;
  for (const [index, secid] of [['ndx', '100.NDX100'], ['sox', '251.SOX']]) {
    const [market, code] = secid.split('.');
    const klines = dates.map(date => kline(date, value(index, date).toFixed(2)));
    const calls = mockFeeds({ ok: false, status: 503 }, json({ data: { code, market: Number(market), klines } }));
    const daily = await server.officialIndexCloses(index);
    checkCalls(calls, 2);
    assert.equal(calls[1].method || 'GET', 'GET');
    assert.equal(calls[1].url.pathname, '/api/qt/stock/kline/get');
    assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), {
      secid, fields1: 'f1,f2,f3', fields2: 'f51,f52,f53,f54,f55',
      klt: '101', fqt: '0', end: '20500101', lmt: '30'
    });
    assert.equal(calls[1].headers.Referer, 'https://quote.eastmoney.com/');
    assert.match(warnings.at(-1), new RegExp(index.toUpperCase() + '.*GIW.*HTTP 503'));
    for (const date of dates) assert.equal(daily[date], Number(value(index, date).toFixed(2)));
  }
  // After the next refresh GIW restores precision, while implausible corrections are rejected.
  Date.now = () => now + 7200000;
  const points = giw('sox');
  points[7].y *= 1.05;
  const calls = mockFeeds(json(points));
  const refreshed = await server.officialIndexCloses('sox');
  checkCalls(calls, 1);
  assert.equal(refreshed[friday], 10194.41172);
  assert.equal(refreshed[dates[7]], value('sox', dates[7]));
}

async function testRetentionAndRecovery() {
  const saved = {};
  for (let i = 0; i < 150; i++) saved[new Date(now - 86400000 * i).toISOString().slice(0, 10)] = 27300;
  server.__dailyCache.clear();
  fs.writeFileSync(file, JSON.stringify({ ndx: saved }));
  server.loadDailyCloses();
  assert.equal(Object.keys(server.__dailyCache.get('ndx').closes).length, 60);
  Date.now = () => et('2026-12-21', '15:50');
  const calls = mockFeeds(json([{ x: Date.parse('2026-12-21'), y: 27400.12 }]));
  const live = await server.officialIndexCloses('ndx');
  assert.equal(live['2026-12-21'], undefined);
  assert.equal(calls.length, 0);
  Date.now = () => et('2026-12-21', '16:05');
  const refreshed = await server.officialIndexCloses('ndx');
  checkCalls(calls, 1);
  assert.equal(refreshed['2026-12-21'], 27400.12);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file)).ndx).length, 60);
}

async function testEarlyClose() {
  server.__dailyCache.clear();
  const day = '2026-12-24';
  const points = [...giw('ndx'), ...[21,22,23,24,25].map(d => ({ x: Date.UTC(2026, 11, d), y: 27800 + d }))];
  Date.now = () => et(day, '12:59');
  const calls = mockFeeds(json(points), json(points));
  const live = await server.officialIndexCloses('ndx');
  assert.equal(live[day], undefined);
  assert.equal(new URLSearchParams(calls[0].body).get('endDate'), '2026-12-23T00:00:00.000');
  Date.now = () => et(day, '13:00');
  const closed = await server.officialIndexCloses('ndx');
  assert.equal(closed[day], 27824);
  assert.equal(closed['2026-12-25'], undefined);
  assert.equal(calls.length, 2);
}

async function testDelayedRecovery() {
  Date.now = () => now;
  server.__dailyCache.clear();
  server.clearIndexCaches('ndx');
  const points = giw('ndx');
  const missing = dates[7];
  points.splice(7, 1);
  const offline = new Error('offline');
  const calls = mockFeeds(json(points), offline, offline, offline, offline, json(giw('ndx')));
  const partial = await server.officialIndexCloses('ndx');
  assert.equal(partial[missing], undefined);
  assert.equal(JSON.parse(fs.readFileSync(file)).ndx[missing], undefined);
  const key = 'ndx:v5:regular:canonical:2026-12-19';
  server.__multiDayCache.set(key, { timestamp: now, payload: { rows: [{ close: 123 }] } });
  await server.officialIndexCloses('ndx');
  assert.equal(calls.length, 5);
  Date.now = () => now + 61000;
  const complete = await server.officialIndexCloses('ndx');
  assert.equal(complete[missing], value('ndx', missing));
  assert.equal(calls.length, 6);
  const stale = server.__multiDayCache.get(key);
  assert.equal(stale?.stale, true);
  assert.equal(stale?.timestamp, 0);
  assert.equal(stale?.payload?.rows?.[0]?.close, 123);
}

async function testWarnings() {
  const start = et('2026-12-28', '11:00');
  Date.now = () => start;
  warnings.length = 0;
  server.__dailyCache.clear();
  const saved = { ndx: { [friday]: 27826.76 } };
  fs.writeFileSync(file, JSON.stringify(saved));
  server.loadDailyCloses();
  const fail = () => mockFeeds(
    json([{ x: Date.parse(friday), y: Infinity }]),
    json({ data: { code: 'NDX', market: 100, klines: [kline('2026-12-24', 24888.18)] } }),
    { ok: true, text: async () => 'not JSONP' },
    { ok: false, status: 403 },
    new Error('timeout')
  );
  const calls = fail();
  assert.deepEqual(await server.officialIndexCloses('ndx'), saved.ndx);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), saved);
  checkCalls(calls, 5);
  assert.equal(calls[2].url.searchParams.get('symbol'), '.NDX');
  assert.equal(warnings.length, 6);
  for (const pattern of [/GIW.*没有有效/, /东方财富.*代码不匹配/, /新浪.*格式异常/,
    /Yahoo.*HTTP 403/, /Nasdaq API.*timeout/, /全部来源失败/]) {
    assert.ok(warnings.some(message => message.includes('NDX') && pattern.test(message)), warnings.join('\n'));
  }
  Date.now = () => start + 61000;
  const retry = fail();
  await server.officialIndexCloses('ndx');
  checkCalls(retry, 5);
  assert.equal(warnings.length, 6);
  fail();
  await server.officialIndexCloses('sox');
  assert.equal(warnings.filter(line => line.includes('SOX')).length, 6);
  Date.now = () => start + 301000;
  fail();
  await server.officialIndexCloses('ndx');
  assert.equal(warnings.filter(line => line.includes('NDX')).length, 12);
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
  const openD = [];
  server.__historyPool.request = async op => { openD.push(op); return null; };
  const timeout = AbortSignal.timeout;
  const warn = console.warn;
  AbortSignal.timeout = ms => {
    const signal = timeout(ms);
    timeouts.set(signal, ms);
    return signal;
  };
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await testPriority();
    await testPartial();
    await testRestartAndReplay();
    await testDelayedRecovery();
    await testEastmoney();
    await testRetentionAndRecovery();
    await testEarlyClose();
    await testWarnings();
    assert.ok(!openD.includes('index_daily'));
  } finally {
    AbortSignal.timeout = timeout;
    console.warn = warn;
  }
  console.log('index daily close tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  socket.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
