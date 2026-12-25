const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { toggleWatch, isWatched, resolveWatchQuotes, sanitizeWatchlist } = require('../src/shared/watchlist');
const { loadJson, saveJson } = require('../src/shared/json-store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zpw-watch-'));
const file = path.join(dir, 'watchlist.json');

describe('watchlist', () => {
  it('toggles stars and resolves live quotes', () => {
    let items = toggleWatch([], 'sox', 'nvda');
    assert.equal(isWatched(items, 'sox', 'NVDA'), true);
    items = toggleWatch(items, 'sox', 'NVDA');
    assert.equal(isWatched(items, 'sox', 'NVDA'), false);
    const quotes = resolveWatchQuotes([{ index: 'sox', symbol: 'NVDA' }], {
      boards: { sox: { data: { stocks: [{ symbol: 'NVDA', name: '英伟达', full: { price: 141.83, changePct: 0.72 } }] } } }
    });
    assert.equal(quotes[0].price, 141.83);
  });

  it('persists watchlist JSON', () => {
    const saved = saveJson(file, sanitizeWatchlist([{ index: 'ndx', symbol: 'AAPL' }]));
    assert.deepEqual(loadJson(file, []), saved);
  });
});

after(() => fs.rmSync(dir, { recursive: true, force: true }));
