const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDataPayload, normalizeIndexKline, computeVwap } = require('../src/shared/normalize');

describe('API normalization', () => {
  it('normalizes board payloads and keeps raw weight precision', () => {
    const data = normalizeDataPayload(
      {
        ok: true,
        index: 'sox',
        session: 'closed',
        sessionLabel: '休市',
        stocks: [
          {
            symbol: 'nvda',
            name: '英伟达',
            indexWeightPct: 1.3846631430585692,
            marketCap: 100,
            full: { price: 141.83, changePct: 0.72 }
          }
        ]
      },
      'sox'
    );
    assert.equal(data.stocks[0].symbol, 'NVDA');
    assert.equal(data.stocks[0].indexWeightPct, 1.3846631430585692);
    assert.equal(data.stocks[0].full.price, 141.83);
    assert.equal(data.session, 'closed');
  });

  it('normalizes index kline rows and computes VWAP from volume', () => {
    const kline = normalizeIndexKline({
      ok: true,
      period: 'full',
      previousRegularClose: 10,
      regularClose: 11,
      rows: [
        { ts: 1, close: 10, volume: 2 },
        { ts: 2, close: 12, volume: 2, regularClosePoint: true }
      ]
    });
    assert.equal(kline.preClose, 10);
    assert.equal(kline.regularClose, 11);
    assert.equal(kline.rows[1].regularClosePoint, true);
    assert.equal(computeVwap(kline.rows), 11);
  });

  it('preserves stock kline stale and partial flags from the latest API', () => {
    const { normalizeStockKline } = require('../src/shared/normalize');
    const payload = normalizeStockKline({
      ok: true,
      symbol: 'LSCC',
      rows: [{ ts: 1, close: 10 }],
      stale: true,
      partial: true,
      warning: '分时数据暂不可用，请稍后重试'
    });
    assert.equal(payload.stale, true);
    assert.equal(payload.partial, true);
    assert.equal(payload.warning, '分时数据暂不可用，请稍后重试');
  });

  it('normalizes historical high and low from /api/meta and blanks invalid values', () => {
    const { normalizeMeta } = require('../src/shared/normalize');
    const meta = normalizeMeta({ ok: true, symbol: 'nvda', high: 212.19, low: 0.5 });
    assert.equal(meta.symbol, 'NVDA');
    assert.equal(meta.high, 212.19);
    assert.equal(meta.low, 0.5);
    const missing = normalizeMeta({ ok: true, symbol: 'LRCX', high: null, low: -1 });
    assert.equal(missing.high, null);
    assert.equal(missing.low, null);
  });
});
