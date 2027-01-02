import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateCandles,
  candleChangePct,
  displayRows,
  hasNativeOhlc,
  toCandleRows
} from '../src/core/candles';
import type { KlineRow } from '../src/core/types';

function point(ts: number, close: number, extra: Partial<KlineRow> = {}): KlineRow {
  return { ts, close, open: close, high: close, low: close, ...extra };
}

describe('line and candle conversion', () => {
  it('detects native OHLC only when highs and lows actually range', () => {
    const flat = [point(0, 10), point(60_000, 11), point(120_000, 9)];
    const ranged = [
      { ts: 0, open: 10, high: 11, low: 9.5, close: 10.4 },
      { ts: 60_000, open: 10.4, high: 10.8, low: 10.1, close: 10.2 }
    ];
    assert.equal(hasNativeOhlc(flat), false);
    assert.equal(hasNativeOhlc(ranged), true);
  });

  it('aggregates minute points into OHLC buckets', () => {
    const rows = [
      point(0, 10),
      point(60_000, 12),
      point(120_000, 9),
      point(300_000, 11)
    ];
    const candles = aggregateCandles(rows, 5 * 60_000);
    assert.equal(candles.length, 2);
    assert.equal(candles[0].open, 10);
    assert.equal(candles[0].high, 12);
    assert.equal(candles[0].low, 9);
    assert.equal(candles[0].close, 9);
    assert.equal(candles[1].close, 11);
    assert.equal(candleChangePct(candles[0]), -10);
  });

  it('keeps line mode rows unchanged and builds candles for chart mode', () => {
    const rows = Array.from({ length: 120 }, (_, index) => point(index * 60_000, 100 + Math.sin(index / 6) * 3));
    assert.equal(displayRows(rows, 'line').length, 120);
    const candles = displayRows(rows, 'candle');
    assert.ok(candles.length < rows.length);
    assert.ok(candles.length >= 8);
    assert.ok(candles.every((row) => Number(row.high) >= Number(row.low)));
    assert.equal(toCandleRows(rows).length, candles.length);
  });
});
