const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { sortStocks, filterStocks, compareWeight } = require('../src/shared/sort');

const stocks = [
  { symbol: 'AAA', name: '甲', indexWeightPct: 1.2, marketCap: 10, full: { price: 10, changePct: 1.5 }, category: '芯片' },
  { symbol: 'BBB', name: '乙', indexWeightPct: null, marketCap: 30, full: { price: 20, changePct: -0.4 }, category: '设备' },
  { symbol: 'CCC', name: '丙', indexWeightPct: 4.8, marketCap: null, full: { price: 8, changePct: 0.2 }, category: '芯片' }
];

describe('sorting and search', () => {
  it('sorts weight with nulls last in both directions', () => {
    const desc = sortStocks(stocks, { key: 'indexWeight', direction: 'desc' }).map((item) => item.symbol);
    const asc = sortStocks(stocks, { key: 'indexWeight', direction: 'asc' }).map((item) => item.symbol);
    assert.deepEqual(desc, ['CCC', 'AAA', 'BBB']);
    assert.deepEqual(asc, ['AAA', 'CCC', 'BBB']);
    assert.equal(compareWeight(stocks[1], stocks[0], 'desc'), 1);
  });

  it('sorts numeric columns and keeps missing market cap last', () => {
    const byCap = sortStocks(stocks, { key: 'marketCap', direction: 'desc' }).map((item) => item.symbol);
    const byChange = sortStocks(stocks, { key: 'changePct', direction: 'desc', period: 'full' }).map((item) => item.symbol);
    assert.deepEqual(byCap, ['BBB', 'AAA', 'CCC']);
    assert.deepEqual(byChange, ['AAA', 'CCC', 'BBB']);
  });

  it('filters by code, name or category', () => {
    assert.deepEqual(filterStocks(stocks, '芯片').map((item) => item.symbol), ['AAA', 'CCC']);
    assert.deepEqual(filterStocks(stocks, 'bbb').map((item) => item.symbol), ['BBB']);
  });
});
