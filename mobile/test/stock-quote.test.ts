import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rankContributions } from '../src/core/contribution';
import { sortStocks, stockQuote } from '../src/core/normalize';
import { displayStockQuote, inspectChangePct, stockQuoteBasis } from '../src/core/stock-quote';
import type { StockRow } from '../src/core/types';

function stock(partial: Partial<StockRow> & Pick<StockRow, 'symbol'>): StockRow {
  const empty = { price: null, changePct: null, high: null, low: null, time: null, label: null };
  return {
    code: partial.symbol,
    name: partial.name || partial.symbol,
    category: 'GPU',
    prevClose: partial.prevClose ?? null,
    marketCap: partial.marketCap ?? null,
    marketCapCurrency: 'USD',
    market: 'US',
    indexWeight: partial.indexWeight ?? null,
    indexWeightPct: partial.indexWeightPct ?? null,
    historyHigh: null,
    historyLow: null,
    week52High: null,
    week52Low: null,
    regular: partial.regular || empty,
    pre: partial.pre || empty,
    post: partial.post || empty,
    overnight: partial.overnight || empty,
    full: partial.full || empty,
    tradeDate: null,
    ...partial
  };
}

const nvda = stock({
  symbol: 'NVDA',
  name: '英伟达',
  prevClose: 141.85,
  indexWeight: 0.1,
  regular: { price: 140.11, changePct: -1.23, high: null, low: null, time: null, label: null },
  overnight: { price: 140.461, changePct: 0.25, high: null, low: null, time: null, label: null },
  post: { price: 140.4, changePct: 0.21, high: null, low: null, time: null, label: null },
  full: { price: 140.461, changePct: -0.98, high: null, low: null, time: null, label: null }
});

describe('overnight and post stock quote basis', () => {
  it('reproduces the NVDA overnight contradiction against previous close', () => {
    assert.equal(Number((nvda.overnight.price! - nvda.prevClose!).toFixed(2)), -1.39);
    assert.equal(nvda.overnight.changePct, 0.25);
  });

  it('uses the latest regular close for overnight change, basis and color inputs', () => {
    const quote = displayStockQuote(nvda, 'overnight');
    assert.equal(stockQuoteBasis(nvda, 'overnight'), 140.11);
    assert.equal(quote.basisLabel, '常规盘收盘');
    assert.equal(quote.price, 140.461);
    assert.ok(Math.abs((quote.changeValue ?? 0) - 0.351) < 1e-9);
    assert.ok(Math.abs((quote.changePct ?? 0) - ((140.461 - 140.11) / 140.11) * 100) < 1e-9);
    assert.ok((quote.changePct ?? 0) > 0);
    assert.ok((quote.changeValue ?? 0) > 0);
    assert.equal(stockQuote(nvda, 'overnight').changePct, quote.changePct);
  });

  it('uses the latest regular close for post-market quotes', () => {
    const quote = displayStockQuote(nvda, 'post');
    assert.equal(quote.basis, 140.11);
    assert.equal(quote.basisLabel, '常规盘收盘');
    assert.ok((quote.changeValue ?? 0) > 0);
    assert.ok((quote.changePct ?? 0) > 0);
  });

  it('keeps regular and full-day quotes relative to previous close', () => {
    const regular = displayStockQuote(nvda, 'regular');
    assert.equal(regular.basis, 141.85);
    assert.equal(regular.basisLabel, '昨收');
    assert.ok(Math.abs((regular.changeValue ?? 0) - (140.11 - 141.85)) < 1e-9);
    const full = displayStockQuote(nvda, 'full');
    assert.equal(full.basis, 141.85);
    assert.ok((full.changeValue ?? 0) < 0);
  });

  it('falls back to previous close when regular close is missing', () => {
    const quote = displayStockQuote(
      stock({
        symbol: 'NVDA',
        prevClose: 141.85,
        overnight: { price: 140.73, changePct: 0.44, high: null, low: null, time: null, label: null }
      }),
      'overnight'
    );
    assert.equal(quote.basis, 141.85);
    assert.equal(quote.basisLabel, '昨收');
  });

  it('keeps sorting, contribution and chart inspect on the same overnight basis', () => {
    const ranked = sortStocks(
      [
        nvda,
        stock({
          symbol: 'AVGO',
          prevClose: 100,
          regular: { price: 100, changePct: 0, high: null, low: null, time: null, label: null },
          overnight: { price: 99, changePct: 1, high: null, low: null, time: null, label: null }
        })
      ],
      'overnight',
      'change'
    );
    assert.equal(ranked[0].symbol, 'NVDA');
    const contrib = rankContributions([nvda], 'overnight', 9700);
    assert.ok((contrib.leaders[0]?.changePct ?? 0) > 0);
    assert.ok((inspectChangePct(140.461, stockQuoteBasis(nvda, 'overnight')) ?? 0) > 0);
  });
});
