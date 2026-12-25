const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { layoutHeatmap, groupBySector, heatColor } = require('../src/shared/heatmap');

const stocks = [
  { symbol: 'NVDA', name: '英伟达', category: 'GPU', indexWeightPct: 10, marketCap: 100, full: { changePct: 1.2 } },
  { symbol: 'AVGO', name: '博通', category: 'GPU', indexWeightPct: 8, marketCap: 80, full: { changePct: -0.4 } },
  { symbol: 'AMAT', name: '应用材料', category: '设备', indexWeightPct: 4, marketCap: 40, full: { changePct: 0.3 } }
];

describe('sector heatmap', () => {
  it('groups by sector and lays out weighted treemap cells', () => {
    const groups = groupBySector(stocks, 'weight');
    assert.equal(groups[0].sector, 'GPU');
    const cells = layoutHeatmap(stocks, 400, 240, 'weight');
    assert.ok(cells.some((cell) => cell.type === 'sector' && cell.sector === 'GPU'));
    assert.equal(cells.filter((cell) => cell.type === 'stock').length, 3);
    assert.ok(cells.filter((cell) => cell.type === 'stock').every((cell) => cell.w > 0 && cell.h > 0));
  });

  it('colors gains and losses with the selected convention', () => {
    assert.match(heatColor(2, 'us'), /31, 192, 127/);
    assert.match(heatColor(2, 'cn'), /255, 89, 100/);
  });
});
