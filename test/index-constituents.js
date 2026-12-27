'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { GIW_SOURCE, GIW_WEIGHT_SOURCE } = require('../index-constituents');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-constituents-'));
const socket = net.createServer(client => client.end());
const lists = { sox: require('../constituents.json'), ndx: require('../ndx_constituents.json') };
const date = '2026-12-21';
const et = time => Date.parse(date + 'T' + time + ':00-05:00');
const realNow = Date.now;
const originalFetch = global.fetch;
const originalWarn = console.warn;
const originalRename = fs.promises.rename;
const warnings = [];
let server;

function request(url, status = 200) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = code => { if (code !== status) reject(new Error(url + ' HTTP ' + code)); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url }, res);
  });
}

function assertAligned(key, payload) {
  const weights = server.indexWeightsForDate(key);
  const { stocks, constituentCount, indexWeightMeta: meta } = payload;
  assert.equal(constituentCount, stocks.length);
  assert.equal(meta.constituentCount, stocks.length);
  assert.equal(meta.weightSource, GIW_WEIGHT_SOURCE);
  assert.equal(meta.constituentSource, GIW_SOURCE);
  assert.equal(meta.weightDate, date);
  assert.ok(Date.parse(meta.constituentsUpdatedAt));
  assert.ok(payload.indexTitle.includes(stocks.length + ' 只'));
  assert.deepEqual(Object.keys(weights).sort(), stocks.map(m => m.symbol).sort());
  assert.ok(Math.abs(stocks.reduce((n, m) => n + m.indexWeightPct, 0) - 100) < 1e-9);
  for (const stock of stocks) {
    assert.ok(stock.indexWeight > 0);
    assert.equal(stock.weight, weights[stock.symbol]);
    assert.equal(stock.indexWeight, stock.weight);
    assert.equal(stock.indexWeightPct, stock.weight * 100);
  }
}

async function testSync(key) {
  const local = structuredClone(lists[key]);
  const head = local[0].symbol;
  Object.assign(local[0], { cnName: '中文名', category: '原行业', note: '保留字段' });
  const removed = local.at(-1).symbol;
  const def = {
    key, label: key.toUpperCase(), expectedLength: local.length,
    constituentsFile: path.join(dir, key + '.json'), snapshotFile: path.join(dir, key + '-quotes.json')
  };
  fs.writeFileSync(def.constituentsFile, JSON.stringify(local));
  fs.writeFileSync(def.snapshotFile, JSON.stringify({
    [removed]: { symbol: removed, prevClose: 10 },
    [head]: { symbol: head, prevClose: 100, regular: { price: 110, time: '09:30' }, updatedAt: 'kept' }
  }));
  const ctx = server.buildContext(def, dir);
  const contexts = { ai: {}, top10: {}, sox: {}, ndx: {} };
  for (const name of Object.keys(contexts)) contexts[name] = { constituents: [], store: {} };
  contexts[key] = ctx;
  server.__setContexts(contexts);
  const oldWeights = server.indexWeightsForDate(key);
  const oldDay = { weights: oldWeights };
  ctx.indexDays = new Map([[date, oldDay]]);
  const caches = [server.__historyCache, server.__multiDayCache, server.__sessionCache];
  for (const cache of caches) {
    cache.set(key + ':old', {});
    cache.set('ai:unrelated', {});
  }
  server.__dailyCache.set(key, { closes: { '2026-12-18': 10000 } });
  const added = key === 'sox' ? ['NEWA', 'NEWB'] : ['NEWC'];
  const symbols = [...local.slice(0, -1).map(m => m.symbol), ...added];
  const aaData = symbols.map((Symbol, i) => ({
    Symbol, Name: 'Company ' + Symbol,
    Weight: key === 'sox' ? (i ? 3 : 10) + '%' : (i ? 0.0095 : 0.05)
  }));
  let response = { aaData, iTotalRecords: symbols.length };
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, ...options });
    if (url.includes('companiesmarketcap.com')) return { ok: false, status: 403 };
    if (response instanceof Error) throw response;
    return { ok: true, json: async () => response };
  };

  // An outstanding shared fetch cannot overwrite a post-rebalance snapshot.
  const calls = [];
  let release;
  server.__quotePool.request = async (op, { symbols }) => {
    calls.push({ op, symbols });
    if (calls.length === 1) await new Promise(resolve => { release = resolve; });
    return { ok: true, rows: symbols.map(symbol => ({
      symbol, prevClose: 100, lastPrice: symbol === head ? 110 : 100, tradeDate: date, marketCap: 500
    })) };
  };
  const oldQuotes = server.getFutuQuotesShared();
  assert.ok(calls[0].symbols.includes(removed));

  // The old cache remains readable up to the atomic rename (legacy format).
  const legacy = JSON.stringify([['2026-12-18', oldWeights]]);
  fs.writeFileSync(ctx.weightsFile, legacy);
  assert.equal(server.buildContext(def, dir).weightHistory.size, 1);
  let renamed = false;
  fs.promises.rename = async (from, to) => {
    if (to === ctx.weightsFile) {
      assert.equal(path.dirname(from), path.dirname(to));
      assert.equal(fs.readFileSync(to, 'utf8'), legacy);
      assert.equal(JSON.parse(fs.readFileSync(from)).rows.length, symbols.length);
      assert.equal(ctx.indexDays.get(date), oldDay);
      renamed = true;
    }
    return originalRename(from, to);
  };
  const [result, duplicate] = await Promise.all([
    server.syncIndexConstituent(key), server.syncIndexConstituent(key)
  ]);
  fs.promises.rename = originalRename;
  assert.ok(renamed);
  assert.equal(duplicate, result);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://indexes.nasdaqomx.com/Index/WeightingData');
  assert.equal(requests[0].body.get('id'), key.toUpperCase());
  assert.equal(requests[0].body.get('tradeDate'), date);
  assert.equal(requests[0].body.get('timeOfDay'), 'SOD');
  assert.equal(result.changed, true);
  assert.deepEqual(result.added, added);
  assert.deepEqual(result.removed, [removed]);
  assert.equal(ctx.indexDays.size, 0);
  assert.equal(ctx.store[removed], undefined);
  assert.equal(ctx.store[head].prevClose, 100);
  assert.equal(ctx.constituents[0].note, '保留字段');
  assert.equal(ctx.capWeights, null);
  for (const cache of caches) {
    assert.equal(cache.has(key + ':old'), false);
    assert.ok(cache.has('ai:unrelated'));
  }
  assert.equal(server.__dailyCache.get(key).closes['2026-12-18'], 10000);
  const dataUrl = '/api/data?index=' + key;
  const data = await request(dataUrl);
  assertAligned(key, data);
  const first = data.stocks.find(m => m.symbol === head);
  assert.equal(first.name, local[0].name);
  assert.equal(first.cnName, '中文名');
  assert.equal(first.category, '原行业');
  assert.equal(first.regular.time, '09:30');
  assert.equal(first.updatedAt, 'kept');
  assert.equal(first.indexWeightPct.toFixed(2), key === 'sox' ? '10.00' : '5.00');
  for (const symbol of added) {
    const stock = data.stocks.find(m => m.symbol === symbol);
    assert.equal(stock.name, 'Company ' + symbol);
    assert.equal(stock.futuCode, 'US.' + symbol);
    assert.equal(stock.code, symbol);
    assert.equal(stock.category, '新增成分');
    assert.equal(ctx.store[symbol].name, stock.name);
  }
  assert.ok(Math.abs(server.estimatePeriodPrice(key, 'regular', 1000) -
    (1000 + 100 * first.weight)) < 1e-8);
  const refreshed = await request('/api/refresh?index=' + key);
  assertAligned(key, refreshed);
  assert.equal(ctx.indexDays.has(date), false);
  assert.deepEqual(calls[1], { op: 'snapshot', symbols });
  release();
  await oldQuotes;
  const shared = await server.getFutuQuotesShared();
  assert.deepEqual(shared.map(m => m.symbol), symbols);
  assert.equal(calls.length, 2);
  const price = server.estimatePeriodPrice(key, 'regular', 1000);
  assert.ok(Math.abs(price - (1000 + 100 * first.weight)) < 1e-8);
  const symbol = added[0];
  const quote = await request(`/api/quote?index=${key}&symbol=${symbol}`);
  assert.equal(quote.stock.regular.price, 100);
  assert.equal(quote.stock.category, '新增成分');
  const klineCalls = [];
  server.__klinePool.request = async (op, params) => {
    klineCalls.push([op, params.symbol, params.period]);
    return { ok: true, rows: [{ ts: et('08:30'), close: 100 }] };
  };
  assert.equal((await request('/api/kline?period=pre&symbol=' + symbol)).rows[0].close, 100);
  assert.deepEqual(klineCalls, [['kline', symbol, 'pre']]);
  await request('/api/kline?symbol=' + removed, 400);

  // No change must preserve a frozen denominator. A corrected SOD on the
  // same day must invalidate it, even with an unchanged list of symbols.
  const frozen = ctx.indexDays.get(date);
  assert.equal((await server.syncIndexConstituent(key)).weightsChanged, false);
  assert.equal(ctx.indexDays.get(date), frozen);
  [aaData[0].Weight, aaData[1].Weight] = [aaData[1].Weight, aaData[0].Weight];
  assert.equal((await server.syncIndexConstituent(key)).weightsChanged, true);
  assert.equal(ctx.indexDays.has(date), false);
  const corrected = server.indexWeightsForDate(key);
  assert.ok(corrected[head] < first.weight);
  const cacheFile = fs.readFileSync(ctx.weightsFile, 'utf8');
  const restarted = server.buildContext(def, dir);
  contexts[key] = restarted;
  server.restoreDailyBaskets({ [key]: [{ date, weights: frozen.weights }] });
  assert.deepEqual(server.indexWeightsForDate(key), corrected);
  assert.deepEqual(restarted.constituents, ctx.constituents);
  assert.equal(restarted.store[removed], undefined);
  assertAligned(key, await request(dataUrl));

  const warningCount = warnings.length;
  const changedRow = values => ({ aaData: [{ ...aaData[0], ...values }, ...aaData.slice(1)] });
  for (response of [
    null, { aaData: [] }, { aaData: aaData.slice(0, 15) },
    { aaData, tradeDate: '2026-12-18' }, { aaData, sError: 'partial response' },
    { aaData: aaData.map((row, i) => ({ ...row, Symbol: 'Z' +
      String.fromCharCode(65 + Math.floor(i / 26), 65 + i % 26) })) },
    { aaData: aaData.slice(0, -1), iTotalDisplayRecords: aaData.length },
    changedRow({ Symbol: 'BAD$' }), changedRow({ Symbol: ' ' }),
    changedRow({ Symbol: aaData[1].Symbol }), changedRow({ Name: null }),
    new SyntaxError('truncated JSON'), new Error('timeout')
  ]) {
    const result = await server.syncIndexConstituent(key);
    assert.ok(result.error);
    assert.equal(result.changed, false);
    assert.deepEqual(restarted.constituents, ctx.constituents);
    assert.deepEqual(server.indexWeightsForDate(key), corrected);
    assert.equal(fs.readFileSync(ctx.weightsFile, 'utf8'), cacheFile);
  }
  for (response of [
    changedRow({ Weight: 0 }), changedRow({ Weight: -1 }), changedRow({ Weight: 'N/A' }),
    changedRow({ Weight: '80%' }), { aaData: aaData.map(row => ({ ...row, Weight: 1 / aaData.length })) }
  ]) {
    const result = await server.syncIndexConstituent(key);
    assert.equal(result.error, undefined);
    assert.match(result.weightError, /403/);
    assert.equal(restarted.constituentSync.error, null);
    assert.deepEqual(server.indexWeightsForDate(key), corrected);
  }
  assert.equal(warnings.length, warningCount + 2);
  assert.ok(warnings[warningCount].includes('成分股'));
  assert.ok(warnings[warningCount + 1].includes('权重'));
  assert.equal(fs.readFileSync(def.constituentsFile, 'utf8'), JSON.stringify(local));
  assert.equal(fs.readdirSync(dir).some(name => name.endsWith('.tmp')), false);
  if (key === 'ndx') {
    // The missing tail accounts for just 0.05 percentage points. No count
    // is supplied, so a broad 95–108 range and a 1% sum check would accept it.
    const shorter = aaData.slice(0, -1).map((row, i) => ({ ...row, Weight: i ? 0.009 : 0.1085 }));
    response = { aaData: shorter };
    assert.ok((await server.syncIndexConstituent(key)).error);
    assert.equal(fs.readFileSync(ctx.weightsFile, 'utf8'), cacheFile);
    shorter[0].Weight = 0.109;
    response.iTotalRecords = shorter.length;
    const reduction = await server.syncIndexConstituent(key);
    assert.deepEqual(reduction.removed, [symbol]);
    assert.deepEqual(reduction.added, []);
    assert.equal(restarted.constituents.length, 100);
    assertAligned(key, await request(dataUrl));
  }
  const corrupt = JSON.parse(cacheFile);
  // PR #27 saved GIW rows without separate weight dates or sources.
  delete corrupt.weightSource;
  delete corrupt.weightDate;
  delete corrupt.weightEffectiveDate;
  fs.writeFileSync(ctx.weightsFile, JSON.stringify(corrupt));
  const legacyEntry = server.buildContext(def, dir).weightHistory.get(date);
  assert.equal(legacyEntry.weightSource, GIW_WEIGHT_SOURCE);
  assert.equal(legacyEntry.weightDate, date);
  corrupt.rows[0].weight = 0;
  fs.writeFileSync(ctx.weightsFile, JSON.stringify(corrupt));
  const namesOnly = server.buildContext(def, dir);
  assert.deepEqual(namesOnly.constituents, ctx.constituents);
  assert.equal(namesOnly.weightHistory.size, 0);
  corrupt.rows[0].name = '';
  fs.writeFileSync(ctx.weightsFile, JSON.stringify(corrupt));
  assert.deepEqual(server.buildContext(def, dir).constituents, ctx.localConstituents);
}

async function main() {
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  process.env.SOX_SKIP_LISTEN = '1';
  process.env.FUTU_PORT = String(socket.address().port);
  process.env.MINUTE_PERSIST_MS = 'Infinity';
  server = require('../server');
  Date.now = () => et('09:45');
  console.warn = message => warnings.push(message);
  assert.ok(server.syncDue(et('09:15'), et('09:30')));
  assert.ok(!server.syncDue(et('09:15'), et('09:29')));
  assert.ok(!server.syncDue(et('09:15') - 86400000, et('09:30') - 86400000));
  assert.ok(server.syncDue(et('10:15'), et('14:15')));
  for (const key of ['sox', 'ndx']) await testSync(key);
  console.log('GIW rebalance, persistence, quotes, cache invalidation and failure tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  socket.close();
  console.warn = originalWarn;
  fs.promises.rename = originalRename;
  global.fetch = originalFetch;
  Date.now = realNow;
  fs.rmSync(dir, { recursive: true, force: true });
});
