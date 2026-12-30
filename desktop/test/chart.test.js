const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { placeChartLabels } = require('../src/renderer/chart');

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
});
