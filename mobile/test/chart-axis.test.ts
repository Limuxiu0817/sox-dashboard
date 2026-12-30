import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chartRatioForTs,
  dayDividerTimestamps,
  equalDayRanges,
  rowIndexForChartRatio
} from '../src/core/chart-axis';
import { generateSessionBrief } from '../src/core/brief';
import { formatInteger } from '../src/core/format';
import { normalizeBoardPayload, normalizeIndexKline } from '../src/core/normalize';
import type { KlineRow } from '../src/core/types';

function row(ts: number, dayKey: string, close = 100): KlineRow {
  return { ts, close, dayKey };
}

describe('multi-day chart axis and missing breadth', () => {
  const rows = [
    row(Date.UTC(2026, 11, 24, 1, 0), '2026-12-24', 10),
    row(Date.UTC(2026, 11, 24, 20, 0), '2026-12-24', 11),
    row(Date.UTC(2026, 11, 28, 1, 0), '2026-12-28', 12),
    row(Date.UTC(2026, 11, 28, 20, 0), '2026-12-28', 13),
    row(Date.UTC(2026, 11, 29, 1, 0), '2026-12-29', 14),
    row(Date.UTC(2026, 11, 29, 20, 0), '2026-12-29', 9)
  ];
  const bounds = { start: rows[0].ts, end: rows[rows.length - 1].ts };

  it('gives each trading day an equal share of the axis and marks day starts', () => {
    const ranges = equalDayRanges(rows);
    assert.equal(ranges.length, 3);
    assert.ok(Math.abs(chartRatioForTs(rows[1].ts, rows, bounds) - 1 / 3) < 1e-9);
    assert.ok(Math.abs(chartRatioForTs(rows[2].ts, rows, bounds) - 1 / 3) < 1e-9);
    assert.ok(chartRatioForTs(rows[3].ts, rows, bounds) > 0.6);
    assert.deepEqual(dayDividerTimestamps(rows), [rows[2].ts, rows[4].ts]);
  });

  it('maps scrubber and inspect ratios onto the compressed day axis', () => {
    assert.equal(rowIndexForChartRatio(rows, bounds, 0), 0);
    assert.equal(rowIndexForChartRatio(rows, bounds, 1), 5);
    const midSecondDay = rowIndexForChartRatio(rows, bounds, 0.5);
    assert.equal(rows[midSecondDay].dayKey, '2026-12-28');
  });

  it('shows website placeholders when multi-day advances are missing', () => {
    assert.equal(formatInteger(null), '--');
    const board = normalizeBoardPayload({
      index: 'sox',
      session: 'overnight',
      sessionLabel: '夜盘',
      stocks: [{ symbol: 'NVDA', name: '英伟达', full: { price: 140.5, changePct: 0.28 } }]
    });
    const kline = normalizeIndexKline({
      index: 'sox',
      period: 'full',
      days: 3,
      multiDay: true,
      advances: null,
      declines: null,
      price: 9642.2,
      preClose: 9825.07,
      rows: [{ ts: 1, close: 9642.2, dayKey: '2026-12-29' }]
    });
    assert.equal(kline.advances, null);
    const brief = generateSessionBrief([{ indexKey: 'sox', board, kline }], 'full', 1);
    assert.match(brief.text, /涨 -- · 跌 --/);
    assert.doesNotMatch(brief.text, /涨 0 · 跌 0/);
  });
});
