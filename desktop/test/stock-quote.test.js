const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { displayStockQuote, stockQuoteBasis } = require('../src/shared/stock-quote');
const { resolveWatchQuotes } = require('../src/shared/watchlist');
const { contributionValue } = require('../src/shared/contribution');
const { sortStocks } = require('../src/shared/sort');

const nvda = {
  symbol: 'NVDA',
  name: '英伟达',
  prevClose: 141.85,
  indexWeight: 0.1,
  regular: { price: 140.11, changePct: -1.23 },
  overnight: { price: 140.73, changePct: 0.44 },
  post: { price: 140.4, changePct: 0.21 },
  full: { price: 140.73, changePct: -0.79 }
};

describe('overnight and post stock quote basis', () => {
  it('reproduces the NVDA overnight contradiction against previous close', () => {
    const oldChangeValue = nvda.overnight.price - nvda.prevClose;
    assert.equal(Number(oldChangeValue.toFixed(2)), -1.12);
    assert.equal(nvda.overnight.changePct, 0.44);
  });

  it('uses the latest regular close for overnight change, basis and color inputs', () => {
    const quote = displayStockQuote(nvda, 'overnight');
    assert.equal(stockQuoteBasis(nvda, 'overnight'), 140.11);
    assert.equal(quote.basisLabel, '常规盘收盘');
    assert.equal(quote.price, 140.73);
    assert.ok(Math.abs(quote.changeValue - 0.62) < 1e-9);
    assert.ok(Math.abs(quote.changePct - ((140.73 - 140.11) / 140.11) * 100) < 1e-9);
    assert.ok(quote.changePct > 0);
    assert.ok(quote.changeValue > 0);
  });

  it('uses the latest regular close for post-market quotes', () => {
    const quote = displayStockQuote(nvda, 'post');
    assert.equal(quote.basis, 140.11);
    assert.equal(quote.basisLabel, '常规盘收盘');
    assert.ok(quote.changeValue > 0);
    assert.ok(quote.changePct > 0);
  });

  it('keeps regular, pre and full-day quotes relative to previous close', () => {
    const regular = displayStockQuote(
      { ...nvda, pre: { price: 141.2, changePct: -0.46 }, regular: { price: 140.11, changePct: -1.23 } },
      'regular'
    );
    assert.equal(regular.basis, 141.85);
    assert.equal(regular.basisLabel, '昨收');
    assert.ok(Math.abs(regular.changeValue - (140.11 - 141.85)) < 1e-9);

    const full = displayStockQuote(nvda, 'full');
    assert.equal(full.basis, 141.85);
    assert.ok(full.changeValue < 0);
  });

  it('falls back to previous close when regular close is missing', () => {
    const quote = displayStockQuote({ prevClose: 141.85, overnight: { price: 140.73, changePct: 0.44 } }, 'overnight');
    assert.equal(quote.basis, 141.85);
    assert.equal(quote.basisLabel, '昨收');
  });

  it('keeps watchlist, contribution and sorting on the same overnight basis', () => {
    const quotes = resolveWatchQuotes([{ index: 'sox', symbol: 'NVDA' }], {
      boards: { sox: { data: { stocks: [nvda] } } }
    }, 'overnight');
    assert.ok(quotes[0].changePct > 0);
    assert.ok(contributionValue(nvda, 'overnight') > 0);
    const ranked = sortStocks(
      [
        nvda,
        {
          symbol: 'AVGO',
          prevClose: 100,
          regular: { price: 100 },
          overnight: { price: 99, changePct: 1 }
        }
      ],
      { key: 'changePct', direction: 'desc', period: 'overnight' }
    );
    assert.equal(ranked[0].symbol, 'NVDA');
  });
});
