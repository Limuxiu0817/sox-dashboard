'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

process.env.SOX_SKIP_LISTEN = '1';
const server = require('../server');

const META_FILE = path.join(__dirname, '../data/all_time_meta.json');
const originalFetch = global.fetch;
const originalMetaFile = fs.existsSync(META_FILE) ? fs.readFileSync(META_FILE) : null;

const FULL_HISTORY = {
  LRCX: { high: 438.5, low: 0.0667 },
  ASML: { high: 1999.96, low: 2.3742 },
  TSM: { high: 487.47, low: 2.8429 }
};

const TRUNCATED = {
  high: 1999.96, low: 16.416, source: 'Nasdaq 官方历史图',
  coverageStart: '10/1/2007', coverageEnd: '12/24/2026',
  upgradeAfter: '2099-01-01T00:00:00Z'
};

function request(url) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = (status) => {
      if (status !== 200) reject(new Error(String(status)));
    };
    res.end = (body) => {
      res.emit('close');
      resolve(JSON.parse(body));
    };
    server.__server.emit('request', { url }, res);
  });
}

function yahooPayload(symbol) {
  const range = FULL_HISTORY[symbol];
  return {
    chart: {
      result: [
        {
          timestamp: [Date.parse(symbol === 'ASML' ? '1995-03-15' : '1990-08-23') / 1000,
            Date.parse('2026-06-30') / 1000],
          indicators: {
            quote: [
              {
                high: [range.low + 0.01, range.high],
                low: [range.low, range.high - 1]
              }
            ]
          }
        }
      ]
    }
  };
}

function mockHistoryFetch(yahooStatus = 200, nasdaqLrcx) {
  global.fetch = async (url) => {
    const href = String(url);
    const symbol = Object.keys(FULL_HISTORY).find((item) => href.includes(item));
    if (!symbol) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    if (href.includes('api.nasdaq.com')) {
      if (symbol === 'LRCX' && nasdaqLrcx) return nasdaqLrcx();
      if (symbol === 'ASML') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              chart: [
                { z: { dateTime: '10/1/2007', high: '40', low: '16.416' } },
                { z: { dateTime: '12/24/2026', high: '1380.36', low: '1300' } }
              ]
            }
          })
        };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    }
    if (href.includes('finance.yahoo.com')) {
      if (yahooStatus !== 200) return { ok: false, status: yahooStatus };
      return { ok: true, status: 200, json: async () => yahooPayload(symbol) };
    }
    return originalFetch(url);
  };
}

function restoreMetaFile() {
  if (originalMetaFile) fs.writeFileSync(META_FILE, originalMetaFile);
  else if (fs.existsSync(META_FILE)) fs.unlinkSync(META_FILE);
}

function seedContexts() {
  const storeFor = (symbols) =>
    Object.fromEntries(
      symbols.map((symbol) => [
        symbol,
        {
          symbol,
          historyHigh: symbol === 'NVDA' ? 242.982 : FULL_HISTORY[symbol]?.high || 100,
          historyLow: symbol === 'NVDA' ? 0.03 : -1,
          historyQuoteValid: symbol === 'NVDA',
          full: { price: 100 },
          regular: { price: 100 }
        }
      ])
    );
  const contexts = {
    sox: {
      constituents: [
        { symbol: 'LRCX', name: '泛林集团', public: true },
        { symbol: 'ASML', name: '阿斯麦', public: true },
        { symbol: 'TSM', name: '台积电', public: true },
        { symbol: 'NVDA', name: '英伟达', public: true }
      ],
      store: storeFor(['LRCX', 'ASML', 'TSM', 'NVDA'])
    },
    ndx: { constituents: [{ symbol: 'ASML', name: '阿斯麦' }], store: storeFor(['ASML']) },
    top10: { constituents: [], store: {} },
    ai: { constituents: [], store: {} }
  };
  server.__setContexts(contexts);
  return contexts;
}

async function assertAsmlData() {
  for (const index of ['sox', 'ndx']) {
    const data = await request('/api/data?index=' + index);
    const stock = data.stocks.find((item) => item.symbol === 'ASML');
    assert.equal(stock.historyLow, 2.374, index);
    assert.equal(stock.historyHigh, 1999.96, index);
  }
}

async function testAsmlWithoutYahoo() {
  server.__resetAllTimeMetaState();
  const contexts = seedContexts();
  for (const index of ['sox', 'ndx']) contexts[index].store.ASML.historyLow = TRUNCATED.low;
  fs.writeFileSync(META_FILE, JSON.stringify({ ASML: TRUNCATED }));
  server.loadAllTimeMetaCache();
  assert.equal(server.__allTimeCache.has('ASML'), false);
  assert.equal(JSON.parse(fs.readFileSync(META_FILE)).ASML, undefined);
  assert.equal(server.rememberAllTimeMeta('ASML', TRUNCATED), null);
  await assertAsmlData(); // A list request can precede the first metadata request.

  server.__allTimeCache.set('ASML', { ...TRUNCATED, coverageStart: '2007-10-01' });
  server.__indexFeeds.openDReady = async () => true;
  let calls = 0;
  server.__klinePool.request = async (op, { symbol }) => {
    assert.equal(op, 'meta');
    assert.equal(symbol, 'ASML');
    calls += 1;
    return { ok: false, error: 'get_rehab: empty' };
  };
  mockHistoryFetch(403);
  const url = '/api/meta?symbol=ASML';
  const [meta, duplicate] = await Promise.all([request(url), request(url)]);
  assert.deepEqual(meta, duplicate);
  assert.deepEqual(Object.keys(meta).sort(),
    ['coverageEnd', 'coverageStart', 'high', 'low', 'ok', 'source', 'symbol', 'updatedAt']);
  assert.equal(meta.low, 2.374);
  assert.equal(meta.high, 1999.96);
  assert.equal(meta.coverageStart, '1995-03-15');
  assert.equal(meta.coverageEnd, '2026-12-24');
  assert.match(meta.source, /拆合股.*Nasdaq/);
  for (const index of ['sox', 'ndx']) assert.equal(contexts[index].store.ASML.historyLow, meta.low);
  await assertAsmlData();
  const saved = JSON.parse(fs.readFileSync(META_FILE)).ASML;
  assert.equal(saved.low, meta.low);
  assert.ok(Date.parse(saved.upgradeAfter) > Date.now());

  server.__resetAllTimeMetaState();
  seedContexts();
  server.loadAllTimeMetaCache();
  await assertAsmlData();
  assert.deepEqual(await request(url), meta);
  assert.equal(calls, 1);
}

async function testOpenDAndFallbackExpiry() {
  server.__resetAllTimeMetaState();
  const { sox } = seedContexts();
  fs.writeFileSync(META_FILE, '{}');
  server.loadAllTimeMetaCache();
  server.__indexFeeds.openDReady = async () => true;
  const calls = [];
  server.__klinePool.request = async (op, { symbol }) => {
    calls.push([op, symbol]);
    return { ok: true, ...FULL_HISTORY[symbol], coverageStart: '1995-03-15', coverageEnd: '2026-12-24' };
  };
  const asml = await request('/api/meta?symbol=ASML');
  assert.equal(asml.source, 'Futu OpenD');
  assert.equal(asml.low, 2.374);
  assert.equal(asml.coverageStart, '1995-03-15');
  await assertAsmlData();

  // Unknown listing date: an old fallback must be retried despite a positive
  // cached low and an invalid live snapshot. A normal snapshot still wins.
  server.__allTimeCache.set('TSM', { ...TRUNCATED, upgradeAfter: '2000-01-01' });
  assert.equal((await request('/api/meta?symbol=TSM')).low, 2.843);
  assert.equal((await request('/api/meta?symbol=NVDA')).low, 0.03);
  assert.deepEqual(calls, [['meta', 'ASML'], ['meta', 'TSM']]);

  // A shorter response on the next refresh must not undo the improvement.
  server.__allTimeCache.get('TSM').upgradeAfter = '2000-01-01';
  server.__klinePool.request = async () => ({
    ok: true, high: 487.47, low: 16.416, coverageStart: '10/1/2007', coverageEnd: '12/24/2026'
  });
  assert.equal((await request('/api/meta?symbol=TSM')).low, 2.843);
  assert.equal(server.__allTimeCache.get('TSM').coverageStart, '1995-03-15');

  // A known later start is rejected even before the nominal expiry.
  sox.store.LRCX.listingDate = '1984-05-11';
  assert.equal(server.rememberAllTimeMeta('LRCX', TRUNCATED), null);
  server.__allTimeCache.set('LRCX', TRUNCATED);
  server.__indexFeeds.openDReady = async () => false;
  mockHistoryFetch(403);
  const lrcx = await request('/api/meta?symbol=LRCX');
  assert.equal(lrcx.low, 0.067);
  assert.equal(lrcx.coverageStart, '1984-05-04');
}

async function testDisjointHistoryIsNotPersisted() {
  server.__resetAllTimeMetaState();
  seedContexts();
  fs.writeFileSync(META_FILE, '{}');
  server.__indexFeeds.openDReady = async () => false;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, json: async () => ({
      data: { chart: [{ z: { dateTime: '12/24/2026', high: '1999.96', low: '1300' } }] }
    }) };
  };
  const meta = await request('/api/meta?symbol=ASML');
  assert.equal(meta.low, 2.374);
  assert.equal(meta.coverageEnd, '2021-07-19');
  assert.equal(server.__allTimeCache.has('ASML'), false);
  assert.deepEqual(await request('/api/meta?symbol=ASML'), meta);
  assert.equal(calls, 2); // Failure cooldown, no repeated downloads.
}

const LRCX_URL = '/api/meta?symbol=LRCX';
const LRCX_ARCHIVE_START = '1984-05-04';
const LRCX_DAILY = {
  ok: true, ...FULL_HISTORY.LRCX, coverageStart: '1990-08-23', coverageEnd: '2026-12-28'
};
const LRCX_STALE = {
  high: 437.337, low: 0.94, source: 'Futu OpenD',
  coverageStart: '2006-12-14', coverageEnd: '2026-12-28',
  updatedAt: '2026-12-29T03:19:36.820Z',
  upgradeAfter: '2099-01-01T00:00:00Z'
};

function setupLrcx(listingDate) {
  server.__resetAllTimeMetaState();
  fs.writeFileSync(META_FILE, '{}');
  const contexts = seedContexts();
  contexts.sox.store.LRCX.listingDate = listingDate;
  for (const index of ['ndx', 'ai']) {
    contexts[index].constituents.push({ symbol: 'LRCX' });
    contexts[index].store.LRCX = { ...contexts.sox.store.LRCX };
  }
  return contexts;
}

async function testPlaceholderListingDate() {
  const { sox } = setupLrcx('1970-01-01'); // Also occurs in saved snapshots.
  server.__indexFeeds.openDReady = async () => true;
  server.__klinePool.request = async () => LRCX_DAILY;
  mockHistoryFetch(403);
  const meta = await request(LRCX_URL);
  assert.equal(meta.low, 0.067);
  assert.equal(meta.high, 438.5);
  assert.match(meta.source, /拆合股.*Futu/);
  assert.equal(meta.coverageStart, LRCX_ARCHIVE_START);
  assert.ok(Date.parse(server.__allTimeCache.get('LRCX').upgradeAfter) > Date.now());
  for (const index of ['sox', 'ndx', 'ai']) {
    const data = await request('/api/data?index=' + index);
    const stock = data.stocks.find(item => item.symbol === 'LRCX');
    assert.equal(stock.historyLow, meta.low, index);
    assert.equal(stock.historyHigh, meta.high, index);
  }

  // A good snapshot still takes precedence, even with no usable listing date.
  Object.assign(sox.store.TSM, {
    listingDate: '1970-01-01', historyQuoteValid: true, historyLow: 2.813, historyHigh: 487.47
  });
  const tsm = await request('/api/meta?symbol=TSM');
  assert.equal(tsm.low, 2.813);
  assert.equal(tsm.high, 487.47);
  assert.equal(tsm.coverageStart, '上市以来');
}

async function testNasdaqWithoutYahoo() {
  server.__indexFeeds.openDReady = async () => false;
  mockHistoryFetch(403, () => ({
    ok: true, json: async () => ({ data: { chart: [
      { z: { dateTime: '8/23/1990', high: '0.08', low: '0.0667' } },
      { z: { dateTime: '12/28/2026', high: '438.5', low: '400' } }
    ] } })
  }));
  for (const date of ['1970-01-01', '1/1/1970', '1984-02-30', 'invalid', undefined]) {
    setupLrcx(date);
    const [warmup, meta] = await Promise.all([
      server.fetchFutuMeta('LRCX', { futuOnly: true }), request(LRCX_URL)
    ]);
    assert.equal(warmup.low, meta.low);
    assert.equal(meta.low, 0.067, date);
    assert.equal(meta.high, 438.5, date);
    assert.match(meta.source, /拆合股.*Nasdaq/);
    assert.equal(meta.coverageStart, LRCX_ARCHIVE_START);
    assert.ok(Date.parse(server.__allTimeCache.get('LRCX').upgradeAfter) > Date.now());
  }
}

async function testStoredRangeDuringOutage() {
  const contexts = setupLrcx('1970-01-01');
  contexts.ai.store.LRCX.historyLow = 0.067; // Only one index still has the repaired low.
  server.__indexFeeds.openDReady = async () => false;
  let calls = 0;
  mockHistoryFetch(403, () => {
    calls++;
    throw new Error('Nasdaq timeout');
  });
  const meta = await request(LRCX_URL);
  assert.equal(meta.high, 438.5);
  assert.equal(meta.low, 0.067);
  assert.equal(meta.coverageStart, LRCX_ARCHIVE_START);
  assert.deepEqual(await request(LRCX_URL), meta);
  assert.equal(calls, 1);
  assert.equal(server.__allTimeCache.has('LRCX'), false);
  assert.equal(JSON.parse(fs.readFileSync(META_FILE)).LRCX, undefined);

  // A slow worker must not hold up the response or cancel the shared repair.
  const now = Date.now;
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const watchdog = setTimeout(finish, 5000, LRCX_DAILY);
  try {
    Date.now = () => now() + 11 * 60000;
    server.__indexFeeds.openDReady = async () => true;
    server.__klinePool.request = () => pending;
    assert.deepEqual(await request(LRCX_URL), meta);
    finish(LRCX_DAILY);
    assert.equal((await request(LRCX_URL)).coverageStart, LRCX_ARCHIVE_START);
  } finally {
    clearTimeout(watchdog);
    Date.now = now;
  }
}

async function testPartialDailyRangeIsRetryable() {
  setupLrcx('1984-05-11');
  server.__indexFeeds.openDReady = async () => true;
  server.__klinePool.request = async () => ({
    ok: true, high: 437.337, low: 0.94, coverageStart: '2006-12-14', coverageEnd: '2026-12-28'
  });
  mockHistoryFetch(403);
  const meta = await request(LRCX_URL);
  assert.equal(meta.low, 0.067);
  assert.equal(meta.high, 438.5);
  assert.equal(meta.coverageStart, LRCX_ARCHIVE_START);
  assert.match(meta.source, /拆合股.*Futu/);
  assert.equal(server.__allTimeCache.get('LRCX').low, 0.067);
}

async function testStaleLrcxCacheInvalidatedWithoutYahoo() {
  const contexts = setupLrcx('1970-01-01');
  for (const index of ['sox', 'ndx', 'ai']) {
    contexts[index].store.LRCX.historyLow = 0.94;
    contexts[index].store.LRCX.historyHigh = 437.337;
  }
  fs.writeFileSync(META_FILE, JSON.stringify({ LRCX: LRCX_STALE }));
  server.loadAllTimeMetaCache();
  assert.equal(server.__allTimeCache.has('LRCX'), false);
  assert.equal(JSON.parse(fs.readFileSync(META_FILE)).LRCX, undefined);

  server.__indexFeeds.openDReady = async () => true;
  server.__klinePool.request = async () => ({
    ok: true, high: 437.337, low: 0.94, coverageStart: '2006-12-14', coverageEnd: '2026-12-28'
  });
  mockHistoryFetch(403);
  const meta = await request(LRCX_URL);
  assert.equal(meta.low, 0.067);
  assert.equal(meta.high, 438.5);
  assert.equal(meta.coverageStart, LRCX_ARCHIVE_START);
  for (const index of ['sox', 'ndx', 'ai']) {
    const data = await request('/api/data?index=' + index);
    const stock = data.stocks.find(item => item.symbol === 'LRCX');
    assert.equal(stock.historyLow, 0.067, index);
    assert.equal(stock.historyHigh, 438.5, index);
  }
  const saved = JSON.parse(fs.readFileSync(META_FILE)).LRCX;
  assert.equal(saved.low, 0.067);
  assert.equal(saved.coverageStart, LRCX_ARCHIVE_START);
}

async function testShorterCoverageDoesNotOverwriteUnknownListing() {
  server.__resetAllTimeMetaState();
  const { sox } = seedContexts();
  delete sox.store.TSM.listingDate;
  fs.writeFileSync(META_FILE, '{}');
  server.loadAllTimeMetaCache();
  server.__allTimeCache.set('TSM', {
    high: 487.47, low: 2.813, source: 'Nasdaq 官方历史图',
    coverageStart: '1997-10-08', coverageEnd: '2026-12-24',
    upgradeAfter: '2000-01-01T00:00:00Z'
  });
  server.__indexFeeds.openDReady = async () => true;
  server.__klinePool.request = async () => ({
    ok: true, high: 487.47, low: 4.12, coverageStart: '2006-12-14', coverageEnd: '2026-12-28'
  });
  mockHistoryFetch(403);
  const meta = await request('/api/meta?symbol=TSM');
  assert.equal(meta.low, 2.813);
  assert.equal(meta.high, 487.47);
  assert.equal(meta.coverageStart, '1997-10-08');
  assert.equal(server.__allTimeCache.get('TSM').coverageStart, '1997-10-08');
  assert.equal(server.rememberAllTimeMeta('TSM', {
    high: 487.47, low: 4.12, source: 'Futu OpenD',
    coverageStart: '2006-12-14', coverageEnd: '2026-12-28'
  }).coverageStart, '1997-10-08');
}

async function testAsmlTsmStayOnKnownBasis() {
  server.__resetAllTimeMetaState();
  const { sox } = seedContexts();
  Object.assign(sox.store.TSM, {
    listingDate: '1970-01-01', historyQuoteValid: true, historyLow: 2.813, historyHigh: 487.47
  });
  mockHistoryFetch(403);
  server.__indexFeeds.openDReady = async () => false;
  const asml = await request('/api/meta?symbol=ASML');
  const tsm = await request('/api/meta?symbol=TSM');
  assert.equal(asml.low, 2.374);
  assert.equal(asml.high, 1999.96);
  assert.equal(tsm.low, 2.813);
  assert.equal(tsm.high, 487.47);
  await assertAsmlData();
  const data = await request('/api/data?index=sox');
  const tsmRow = data.stocks.find(item => item.symbol === 'TSM');
  assert.equal(tsmRow.historyLow, 2.813);
  assert.equal(tsmRow.historyHigh, 487.47);
}

async function testNegativeSnapshotLowIsRepaired() {
  server.__resetAllTimeMetaState();
  seedContexts();
  mockHistoryFetch();
  for (const symbol of ['LRCX', 'ASML', 'TSM']) {
    const meta = await request('/api/meta?symbol=' + symbol);
    assert.equal(meta.ok, true);
    assert.ok(meta.high > 0, symbol + ' high');
    assert.ok(meta.low > 0, symbol + ' low');
    assert.equal(meta.low, Number(FULL_HISTORY[symbol].low.toFixed(3)));
    assert.equal(meta.high, Number(Math.max(FULL_HISTORY[symbol].high, 100).toFixed(3)));
    const data = await request('/api/data?index=sox');
    const stock = data.stocks.find((item) => item.symbol === symbol);
    assert.equal(stock.historyLow, meta.low);
    assert.equal(stock.historyHigh, meta.high);
    assert.ok(stock.historyHigh > 0);
  }
  const nvda = (await request('/api/data?index=sox')).stocks.find((item) => item.symbol === 'NVDA');
  assert.equal(nvda.historyLow, 0.03);
}

function testMergeFutuRejectsNegativeLow() {
  const stock = { symbol: 'LRCX', historyHigh: 437.337, historyLow: 0.067 };
  server.mergeFutu(
    stock,
    {
      market: 'US',
      lastPrice: 181.6,
      prevClose: 179.05,
      listingDate: '1970-01-01',
      historyHighPrice: 437.337,
      historyLowPrice: -0.084
    },
    'regular',
    '12:00:00',
    [{ symbol: 'LRCX', name: '泛林集团' }],
    new Date()
  );
  assert.equal(stock.historyHigh, 437.337);
  assert.equal(stock.historyLow, 0.067);
  assert.equal(stock.listingDate, undefined);

  const poisoned = { symbol: 'ASML' };
  server.mergeFutu(
    poisoned,
    {
      market: 'US',
      lastPrice: 1380,
      prevClose: 1344,
      historyHighPrice: 1994.746,
      historyLowPrice: -6.34
    },
    'regular',
    '12:00:00',
    [{ symbol: 'ASML', name: '阿斯麦' }],
    new Date()
  );
  assert.equal(poisoned.historyHigh, 1994.746);
  assert.equal(poisoned.historyLow, undefined);
  assert.equal(server.stockPriceRanges(poisoned).historyLow, null);
}

function testPoisonedCacheIsDroppedOnLoad() {
  server.__resetAllTimeMetaState();
  fs.mkdirSync(path.dirname(META_FILE), { recursive: true });
  fs.writeFileSync(
    META_FILE,
    JSON.stringify({
      LRCX: {
        high: 437.337,
        low: -0.084,
        source: 'Futu OpenD',
        coverageStart: '上市以来',
        coverageEnd: '2026-12-28'
      },
      NVDA: {
        high: 242.982,
        low: 0.03,
        source: 'Futu OpenD',
        coverageStart: '上市以来',
        coverageEnd: '2026-12-28'
      }
    })
  );
  server.loadAllTimeMetaCache();
  assert.equal(server.__allTimeCache.has('LRCX'), false);
  assert.equal(server.__allTimeCache.get('NVDA').low, 0.03);
  const rewritten = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  assert.equal(rewritten.LRCX, undefined);
  assert.equal(rewritten.NVDA.low, 0.03);
  assert.equal(server.rememberAllTimeMeta('ASML', { high: 1994.746, low: -6.34 }), null);
}

function testFrontendRejectsNonPositiveHistoryPrices() {
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /function formatHistoryPrice\(value\)/);
  assert.match(app, /Number\.isFinite\(price\) && price > 0 \? price\.toFixed\(2\) : '--'/);
  assert.match(app, /formatHistoryPrice\(meta\.low\)/);
  assert.doesNotMatch(app, /meta\.low\?\.toFixed/);
}

async function main() {
  try {
    server.__indexFeeds.openDReady = async () => false;
    testMergeFutuRejectsNegativeLow();
    testPoisonedCacheIsDroppedOnLoad();
    testFrontendRejectsNonPositiveHistoryPrices();
    await testNegativeSnapshotLowIsRepaired();
    await testAsmlWithoutYahoo();
    await testOpenDAndFallbackExpiry();
    await testDisjointHistoryIsNotPersisted();
    await testPlaceholderListingDate();
    await testNasdaqWithoutYahoo();
    await testStoredRangeDuringOutage();
    await testPartialDailyRangeIsRetryable();
    await testStaleLrcxCacheInvalidatedWithoutYahoo();
    await testShorterCoverageDoesNotOverwriteUnknownListing();
    await testAsmlTsmStayOnKnownBasis();
    console.log('history-low tests passed');
  } finally {
    global.fetch = originalFetch;
    server.__resetAllTimeMetaState();
    restoreMetaFile();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
