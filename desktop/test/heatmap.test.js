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

  it('keeps remaining treemap area filled for uneven sector sizes', () => {
    const many = [
      { symbol: 'A', category: '半导体设备', indexWeightPct: 18, full: { changePct: -1 } },
      { symbol: 'B', category: '半导体设备', indexWeightPct: 12, full: { changePct: -1.2 } },
      { symbol: 'C', category: 'GPU', indexWeightPct: 22, full: { changePct: 0.7 } },
      { symbol: 'D', category: '存储', indexWeightPct: 9, full: { changePct: -0.4 } },
      { symbol: 'E', category: '模拟芯片', indexWeightPct: 3, full: { changePct: 0.2 } },
      { symbol: 'F', category: '材料', indexWeightPct: 1.2, full: { changePct: -0.1 } },
      { symbol: 'G', category: '其他', indexWeightPct: 0.8, full: { changePct: 0.1 } }
    ];
    const width = 900;
    const height = 560;
    const cells = layoutHeatmap(many, width, height, 'weight');
    const stocks = cells.filter((cell) => cell.type === 'stock');
    const sectors = cells.filter((cell) => cell.type === 'sector');
    const sectorArea = sectors.reduce((sum, cell) => sum + cell.w * cell.h, 0);
    assert.ok(sectorArea > width * height * 0.92);
    assert.ok(stocks.every((cell) => cell.w >= 2 && cell.h >= 2));
    assert.ok(sectors.every((cell) => cell.y + cell.h <= height + 1 && cell.x + cell.w <= width + 1));
  });

  it('colors gains and losses with the selected convention', () => {
    assert.match(heatColor(2, 'us'), /31, 192, 127/);
    assert.match(heatColor(2, 'cn'), /255, 89, 100/);
  });
});
