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
          timestamp: [Date.parse('1990-08-23T00:00:00Z') / 1000, Date.parse('2026-06-30T00:00:00Z') / 1000],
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

function mockHistoryFetch() {
  global.fetch = async (url) => {
    const href = String(url);
    const symbol = Object.keys(FULL_HISTORY).find((item) => href.includes(item));
    if (!symbol) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    if (href.includes('api.nasdaq.com')) {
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
  server.__setContexts({
    sox: {
      constituents: [
        { symbol: 'LRCX', name: '泛林集团', public: true },
        { symbol: 'ASML', name: '阿斯麦', public: true },
        { symbol: 'TSM', name: '台积电', public: true },
        { symbol: 'NVDA', name: '英伟达', public: true }
      ],
      store: storeFor(['LRCX', 'ASML', 'TSM', 'NVDA'])
    },
    ndx: { constituents: [], store: {} },
    top10: { constituents: [], store: {} },
    ai: { constituents: [], store: {} }
  });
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
    testMergeFutuRejectsNegativeLow();
    testPoisonedCacheIsDroppedOnLoad();
    testFrontendRejectsNonPositiveHistoryPrices();
    await testNegativeSnapshotLowIsRepaired();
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
