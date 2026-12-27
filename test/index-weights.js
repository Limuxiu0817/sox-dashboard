'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');
process.env.SOX_SKIP_LISTEN = '1';
const server = require('../server');
server.__indexFeeds.trend = server.__indexFeeds.quote = async () => null;
const {
  fallbackWeights, modifiedWeights, rankedMembers, weightCoverage, validatedWeights
} = require('../index-weights');
const seeds = require('../index-weights.json');
const lists = { sox: require('../constituents.json'), ndx: require('../ndx_constituents.json') };
const friday = '2026-12-18';
const et = time => Date.parse(time + ':00-05:00');
const pre = et(friday + 'T04:00');
const regular = et(friday + 'T09:30');
const sum = array => array.reduce((a, b) => a + b, 0);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);
const bars = (ts, ...prices) => prices.map((close, i) => ({ ts: ts + i * 60000, close }));

function setup(key, store = {}, constituents = lists[key]) {
  const ctx = { constituents, store };
  server.__setContexts({ [key]: ctx });
  return ctx;
}

function checkWeights(key, weights) {
  const values = Object.values(weights);
  assert.equal(values.length, key === 'sox' ? 30 : 101);
  assert.deepEqual(Object.keys(weights).sort(), lists[key].map(m => m.symbol).sort());
  assert.ok(values.every(w => Number.isFinite(w) && w > 0));
  assert.ok(Math.max(...values) > Math.min(...values));
  near(sum(values), 1);
}

function testDynamic() {
  for (const key of Object.keys(lists)) {
    const list = lists[key];
    for (const seed of Object.values(seeds)) checkWeights(key, seed[key]);
    assert.equal(modifiedWeights(key, list, {}), null);
    const ctx = setup(key);
    const weights = server.indexWeightsForDate(key, friday);
    checkWeights(key, weights);
    const top = rankedMembers(list, weights, 12);
    assert.deepEqual(top.map(m => weights[m.symbol]),
      Object.values(weights).sort((a, b) => b - a).slice(0, 12));
    near(weightCoverage(weights, top), sum(top.map(m => weights[m.symbol])));
    assert.ok(weightCoverage(weights, top) > 12 / list.length);
    const bad = list.map(m => ({ ...m, weight: 1 / list.length }));
    assert.equal(validatedWeights(bad, ctx.constituents), null);
  }
  const store = Object.fromEntries(lists.sox.map(({ symbol }, i) => [symbol, { marketCap: 40 - i }]));
  store.NVDA.marketCap = 1e6;
  store.AVGO.marketCap = 1e5;
  store.MU.marketCap = 1e4;
  store.SITM.marketCap = NaN;
  const sox = modifiedWeights('sox', lists.sox, store);
  checkWeights('sox', sox);
  near(sox.NVDA, 0.12);
  near(sox.AVGO, 0.10);
  near(sox.MU, 0.08);
  assert.ok(Object.values(sox).sort((a,b) => b-a)[3] <= 0.04 + 1e-12);
  setup('sox', store);
  near(server.indexWeightsForDate('sox', friday).NVDA, 0.12);

  const ndx = Object.fromEntries(lists.ndx.map(({ symbol }) => [symbol, { marketCap: 1 }]));
  ndx.GOOG.marketCap = ndx.GOOGL.marketCap = 4;
  const split = modifiedWeights('ndx', lists.ndx, ndx);
  checkWeights('ndx', split);
  const seed = fallbackWeights('ndx', lists.ndx);
  near(split.GOOGL / split.GOOG, seed.GOOGL / seed.GOOG);
  near(split.GOOGL + split.GOOG, 4 / (99 + 4));
  delete ndx.GOOG;
  near(modifiedWeights('ndx', lists.ndx, ndx).GOOG, split.GOOG);
  ndx.AAPL.marketCap = 10000;
  const capped = modifiedWeights('ndx', lists.ndx, ndx);
  near(capped.AAPL, 0.14);
  for (const symbol of ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'GOOGL']) {
    ndx[symbol].marketCap = 100;
  }
  const grouped = modifiedWeights('ndx', lists.ndx, ndx);
  near(grouped.GOOG + grouped.GOOGL + 5 * grouped.AAPL, 0.40);
  ndx.GOOGL.marketCap = 1;
  for (const symbol of ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN']) ndx[symbol].marketCap = 15;
  const annual = Object.values(modifiedWeights('ndx', lists.ndx, ndx)).sort((a,b) => b-a);
  near(sum(annual.slice(0, 5)), 0.385);
  assert.ok(annual[5] <= 0.044);
}

async function testOfficial() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'index-weights-'));
  const ctx = setup('sox');
  ctx.weightsFile = path.join(dir, 'weights.json');
  const rows = lists.sox.map(({ symbol }, i) => ({
    Symbol: symbol, Name: symbol, IndexWeight: (i ? 3 : 13) + '%'
  }));
  let request;
  global.fetch = async (url, init) => {
    if (url.includes('companiesmarketcap.com')) throw new Error('offline');
    request = init;
    return { ok: true, json: async () => ({ aaData: rows }) };
  };
  try {
    const { changed, error } = await server.syncIndexConstituent('sox');
    assert.equal(error, undefined);
    assert.equal(changed, false);
    assert.ok(request.signal instanceof AbortSignal);
    assert.equal(request.body.get('timeOfDay'), 'SOD');
    const date = request.body.get('tradeDate');
    near(server.indexWeightsForDate('sox', date).NVDA, 0.13);
    near(server.readOfficialWeights(ctx.weightsFile, ctx.constituents).get(date).NVDA, 0.13);
    rows[0].IndexWeight = 'N/A';
    await server.syncIndexConstituent('sox');
    near(server.indexWeightsForDate('sox', date).NVDA, 0.13);
    global.fetch = async () => { throw new Error('offline'); };
    await server.syncIndexConstituent('sox');
    near(server.indexWeightsForDate('sox', date).NVDA, 0.13);
    near(server.indexWeightsForDate('sox', '2027-01-12').NVDA, fallbackWeights('sox', lists.sox).NVDA);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testBasket(key, head, tail, missing) {
  const store = {};
  const ctx = setup(key, store);
  const weights = server.indexWeightsForDate(key, friday);
  const coverage = weights[head] + weights[tail];
  const share = weights[head];
  const history = { members: lists[key], rows: {
    [head]: bars(pre, 110, 110, 100),
    [tail]: bars(pre + 60000, 100, 110)
  }, bases: { [head]: 100, [tail]: 100 } };
  const stats = {};
  const calculate = () => server.calibratedIndexRows(key, history, 'pre', 1,
    { '2026-12-17': 1000 }, friday, stats);
  const rows = calculate();
  near(stats.coverage, coverage);
  assert.equal(stats.count, 2);
  near(rows[0].close, 1000 + share * 100);
  near(rows[0].close, rows[1].close);
  near((rows[0].close - 1000) / (rows[2].close - 1000), weights[head] / weights[tail]);
  // A late new member and a mid-session feed update must not reweight the path.
  history.rows[missing] = bars(pre, 100, 200);
  ctx.weightHistory = new Map([[friday, {
    weightDate: friday, weights: { ...weights, [head]: weights[tail], [tail]: weights[head] }
  }]]);
  const expanded = calculate();
  near(expanded[0].close, rows[0].close);
  near(expanded[1].close, rows[1].close + 1000 * weights[missing]);
  near(expanded[2].close, rows[2].close + 1000 * weights[missing]);
  history.rows[tail] = [];
  history.rows[head] = bars(pre + 180000, 100);
  near(calculate().at(-1).close, expanded.at(-1).close);
  near(stats.coverage, coverage + weights[missing]);
  near(server.indexWeightsForDate(key, '2026-12-21')[head], weights[tail]);

  for (const symbol of [head, tail]) {
    const price = symbol === head ? 110 : 100;
    store[symbol] = {
      prevClose: 100, regular: { price, changePct: -20 },
      minutes: { regular: bars(regular, 100, price).map(({ts, close}) =>
        ({ timestamp: ts, price: close, changePct: -20 })) }
    };
  }
  near(server.estimatePeriodPrice(key, 'regular', 1000, friday), 1000 + share * 100);
  const bounds = server.sessionBounds('regular', regular);
  const fallback = server.buildSyntheticIndexSeries(key, 'regular', 1000, false, null, bounds, { stats });
  near(fallback.at(-1).close, 1000 + share * 100);
  near(stats.coverage, coverage);
  const full = server.buildSyntheticIndexSeries(key, 'full', 1000, false, null,
    server.sessionBounds('full', regular), { preserveMinutePath: true, stats });
  near(full.at(-1).close, fallback.at(-1).close);
  near(stats.coverage, coverage);

  const persisted = JSON.parse(JSON.stringify(server.indexTrendSnapshotPayload().baskets));
  const restarted = setup(key, store);
  // A new basket effective next session must not change the frozen Friday basket.
  restarted.weightHistory = new Map([['2026-12-21', ctx.weightHistory.get(friday)]]);
  server.restoreDailyBaskets(persisted);
  near(server.indexWeightsForDate(key, friday)[head], weights[head]);
  assert.equal(restarted.indexDays.get(friday).history.members.length, 3);
  near(restarted.indexDays.get(friday).snapshot.coverage, coverage);
}

function request(url) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = code => { if (code !== 200) reject(new Error(String(code))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url }, res);
  });
}

async function testLive(key) {
  const now = Date.now;
  const ctx = setup(key);
  Date.now = () => regular + 120000;
  try {
    const weights = server.indexWeightsForDate(key);
    const stocks = (await request('/api/data?index=' + key)).stocks;
    for (const stock of stocks) near(stock.weight, weights[stock.symbol]);
    const [a, b, c] = rankedMembers(ctx.constituents, weights, 3).map(m => m.symbol);
    function setStock(symbol, price) {
      ctx.store[symbol] = { prevClose: 100, tradeDate: friday,
        minutes: { regular: bars(regular, 100, price).map(({ts, close}) => ({
          timestamp: ts, price: close, changePct: 42
        })) } };
    }
    setStock(a, 110);
    setStock(b, 100);
    server.__previousCloseCache.set(key, { price: 1000 });
    const url = '/api/index-kline?fast=1&period=regular&index=' + key;
    const first = await request(url);
    assert.ok(first.estimated);
    near(first.estimatedCoverage, weights[a] + weights[b]);
    near(first.price, 1000 + 100 * weights[a]);
    setStock(c, 150);
    ctx.store[a].marketCap = 1e13;
    ctx.store[b].marketCap = 1;
    Date.now = () => regular + 240000;
    const next = await request(url);
    near(next.price, first.price + 500 * weights[c]);
    near(next.estimatedCoverage, first.estimatedCoverage + weights[c]);
  } finally {
    Date.now = now;
    server.__previousCloseCache.delete(key);
  }
}

async function testCoverage(key) {
  const ctx = setup(key);
  const weights = server.indexWeightsForDate(key, friday);
  const { members } = await server.getIndexHistoryMap(key, 10);
  assert.deepEqual(members, rankedMembers(ctx.constituents, weights, 12));
  const covered = members.slice(0, 9);
  const rows = Object.fromEntries(covered.map(({symbol}, i) => [symbol, [
    ...(i < 5 ? bars(pre - 86400000, 100, 102) : []), ...bars(pre, 100, 101)
  ]]));
  const now = Date.now();
  server.__historyCache.set(key + ':lb17:lim12:2026-12-19', { timestamp: now, members, rows });
  global.fetch = async () => ({
    ok: true,
    json: async () => Array.from({ length: 20 }, (_, i) => ({ x: Date.parse(friday) - i * 86400000, y: 1000 }))
  });
  for (const days of [1, 2, 3, 4, 5, 10]) {
    const replay = await request('/api/index-kline?fast=1&index=' + key + '&period=pre&days=' + days);
    near(replay.estimatedCoverage, weightCoverage(weights, covered));
    assert.equal(replay.estimated, true);
    near(replay.price, 1000 + 10 * weightCoverage(weights, covered));
    if (days > 1) {
      const earlier = server.indexWeightsForDate(key, '2026-12-17');
      near(replay.estimatedCoverageByDate['2026-12-17'], weightCoverage(earlier, covered.slice(0, 5)));
      near(replay.estimatedCoverageByDate[friday], replay.estimatedCoverage);
    }
  }
}

// Replay the real server path with only the prior official close. No calibration
// against the target day's index. Compare the same symbols, bases and minutes.
function testTrackingError(key) {
  const read = name => JSON.parse(zlib.gunzipSync(fs.readFileSync(
    path.join(__dirname, '../data', name + '.json.gz')))).indexes[key];
  const trend = read('index_trend_snapshots');
  const stocks = read('minute_snapshots');
  const date = '2026-11-27';
  setup(key, stocks);
  near(server.indexWeightsForDate(key, date).NVDA, seeds['2026-11-25'][key].NVDA);
  const history = server.snapshotIndexHistory(key, date);
  const series = server.calibratedIndexRows(key, history, 'regular', 1,
    { '2026-11-25': trend.preClose }, date);
  assert.equal(series.length, key === 'sox' ? 8 : 7);
  const errors = series.map(({ts, close}) => {
    const actual = trend.rows.find(row => row.ts === ts).close;
    const ratios = history.members.map(({symbol}) =>
      history.rows[symbol].find(row => row.ts === ts).close / history.bases[symbol]
    );
    const equal = trend.preClose * sum(ratios) / ratios.length;
    return [Math.abs(equal - actual), Math.abs(close - actual)];
  });
  const mae = [0, 1].map(i => sum(errors.map(pair => pair[i])) / errors.length / trend.preClose * 10000);
  assert.ok(mae[1] < mae[0]);
  console.log(key, errors.length, 'snapshots, MAE in bp (equal, weighted)', mae.map(x => x.toFixed(2)));
}

async function main() {
  const now = Date.now;
  const fetch = global.fetch;
  Date.now = () => et('2026-12-19T10:00');
  try {
    testDynamic();
    await testOfficial();
    testBasket('sox', 'AVGO', 'SITM', 'NVDA');
    testBasket('ndx', 'AAPL', 'MSTR', 'NVDA');
    for (const key of Object.keys(lists)) {
      await testLive(key);
      await testCoverage(key);
      testTrackingError(key);
    }
    console.log('index weight tests passed');
  } finally {
    global.fetch = fetch;
    Date.now = now;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
