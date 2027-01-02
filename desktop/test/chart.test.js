const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { placeChartLabels, buildEqualDayRanges, chartXAt, splitRowsByDay } = require('../src/renderer/chart');

describe('chart label placement', () => {
  it('keeps nearby baseline and VWAP labels apart', () => {
    const placed = placeChartLabels(
      [
        { text: '昨收', y: 80, prefer: 'above' },
        { text: 'VWAP', y: 84, prefer: 'below' }
      ],
      { minGap: 13, top: 12, bottom: 180 }
    );
    assert.equal(placed.length, 2);
    assert.ok(Math.abs(placed[1].labelY - placed[0].labelY) >= 13);
  });

  it('keeps labels inside the plot bounds', () => {
    const placed = placeChartLabels(
      [
        { text: '昨收', y: 14, prefer: 'above' },
        { text: 'VWAP', y: 16, prefer: 'below' }
      ],
      { minGap: 13, top: 12, bottom: 40 }
    );
    assert.ok(placed[0].labelY >= 12);
    assert.ok(placed[placed.length - 1].labelY <= 38);
  });

  it('compresses closed-market gaps by giving each trading day equal width', () => {
    const rows = [
      { ts: 1_000_000, close: 10, dayKey: '2026-12-24' },
      { ts: 1_060_000, close: 11, dayKey: '2026-12-24' },
      { ts: 400_000_000, close: 12, dayKey: '2026-12-28' },
      { ts: 400_060_000, close: 13, dayKey: '2026-12-28' },
      { ts: 500_000_000, close: 14, dayKey: '2026-12-29' },
      { ts: 500_060_000, close: 15, dayKey: '2026-12-29' }
    ];
    const ranges = buildEqualDayRanges(rows, true);
    assert.deepEqual(ranges.map((item) => item.key), ['2026-12-24', '2026-12-28', '2026-12-29']);
    const x24 = chartXAt(1_060_000, { padLeft: 0, chartWidth: 300, equalDayRanges: ranges });
    const x28 = chartXAt(400_000_000, { padLeft: 0, chartWidth: 300, equalDayRanges: ranges });
    const x29 = chartXAt(500_000_000, { padLeft: 0, chartWidth: 300, equalDayRanges: ranges });
    assert.equal(x24, 100);
    assert.equal(x28, 100);
    assert.equal(x29, 200);
    const linearGap = ((400_000_000 - 1_000_000) / (500_060_000 - 1_000_000)) * 300;
    assert.ok(linearGap > 140);
    assert.equal(splitRowsByDay(rows).length, 3);
  });
});
