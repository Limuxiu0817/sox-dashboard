import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeBoardPayload, normalizeIndexKline, normalizeStock, normalizeStockKline, sortStocks } from '../src/core/normalize';

describe('API normalization', () => {
  it('normalizes board payload stocks and weight metadata', () => {
    const board = normalizeBoardPayload({
      ok: true,
      index: 'sox',
      session: 'closed',
      sessionLabel: '休市',
      marketOpen: false,
      constituentCount: 1,
      indexWeightMeta: { weightSource: 'SOXQ 持仓权重', weightDate: '2026-12-22' },
      stocks: [
        {
          symbol: 'nvda',
          name: '英伟达',
          category: 'GPU',
          indexWeight: 0.12,
          prevClose: 100,
          full: { price: 110, changePct: 10 }
        }
      ]
    });
    assert.equal(board.index, 'sox');
    assert.equal(board.stocks[0].symbol, 'NVDA');
    assert.equal(board.stocks[0].indexWeightPct, 12);
    assert.equal(board.stocks[0].full.price, 110);
    assert.equal(board.indexWeightMeta?.weightDate, '2026-12-22');
    assert.equal(board.session, 'closed');
  });

  it('drops invalid stocks and kline rows', () => {
    assert.equal(normalizeStock({ name: 'no-symbol' }), null);
    const kline = normalizeIndexKline({
      ok: true,
      index: 'ndx',
      period: 'full',
      tradingDay: false,
      regularClose: 21000,
      regularPreClose: 21100,
      rows: [{ ts: 2, close: 10 }, { close: 9 }, { ts: 1, close: 8 }]
    });
    assert.equal(kline.rows.length, 2);
    assert.equal(kline.rows[0].ts, 1);
    assert.equal(kline.regularClose, 21000);
    assert.equal(kline.tradingDay, false);
    assert.equal(normalizeIndexKline({ advances: null, declines: null, rows: [] }).advances, null);
    assert.equal(normalizeIndexKline({ advances: null, declines: null, rows: [] }).declines, null);
  });

  it('keeps stock kline stale and warning flags', () => {
    const payload = normalizeStockKline({
      ok: true,
      symbol: 'nvda',
      stale: true,
      warning: '港股没有美股盘前、盘后或夜盘，请查看盘中或全天',
      rows: [{ ts: 1, close: 10 }]
    });
    assert.equal(payload.symbol, 'NVDA');
    assert.equal(payload.stale, true);
    assert.match(payload.warning || '', /港股/);
  });

  it('sorts by change, weight and market cap', () => {
    const stocks = [
      normalizeStock({ symbol: 'A', indexWeightPct: 1, marketCap: 10, full: { changePct: 1 } })!,
      normalizeStock({ symbol: 'B', indexWeightPct: 5, marketCap: 30, full: { changePct: -2 } })!,
      normalizeStock({ symbol: 'C', indexWeightPct: 3, marketCap: 20, full: { changePct: 4 } })!
    ];
    assert.deepEqual(sortStocks(stocks, 'full', 'change').map((item) => item.symbol), ['C', 'A', 'B']);
    assert.deepEqual(sortStocks(stocks, 'full', 'weight').map((item) => item.symbol), ['B', 'C', 'A']);
    assert.deepEqual(sortStocks(stocks, 'full', 'cap').map((item) => item.symbol), ['B', 'C', 'A']);
  });
});
