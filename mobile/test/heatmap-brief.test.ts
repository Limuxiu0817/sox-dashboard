import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildShareCardModel, generateSessionBrief } from '../src/core/brief';
import { buildHeatmap, groupHeatmap, heatColor, layoutTreemap } from '../src/core/heatmap';
import { normalizeBoardPayload, normalizeIndexKline } from '../src/core/normalize';

describe('heatmap layout and brief generator', () => {
  const stocks = normalizeBoardPayload({
    index: 'sox',
    session: 'closed',
    sessionLabel: '休市',
    stocks: [
      { symbol: 'NVDA', name: '英伟达', category: 'GPU', indexWeight: 0.4, marketCap: 100, full: { price: 10, changePct: 2 } },
      { symbol: 'AMD', name: '超威', category: 'GPU', indexWeight: 0.3, marketCap: 80, full: { price: 9, changePct: -1 } },
      { symbol: 'AVGO', name: '博通', category: '网络', indexWeight: 0.3, marketCap: 90, full: { price: 8, changePct: 0.5 } }
    ]
  }).stocks;

  it('lays out a treemap that fills the board without overlap explosions', () => {
    const cells = layoutTreemap(
      [
        { id: 'A', label: 'A', sublabel: 'A', value: 50, changePct: 1, group: 'G' },
        { id: 'B', label: 'B', sublabel: 'B', value: 30, changePct: -1, group: 'G' },
        { id: 'C', label: 'C', sublabel: 'C', value: 20, changePct: 0, group: 'G' }
      ],
      0,
      0,
      100,
      100
    );
    assert.equal(cells.length, 3);
    const area = cells.reduce((sum, cell) => sum + cell.w * cell.h, 0);
    assert.ok(Math.abs(area - 10000) < 1);
    const heat = buildHeatmap(stocks, 'full', 320, 240, 'weight');
    assert.equal(heat.length, 3);
    assert.ok(heat.every((cell) => cell.w > 0 && cell.h > 0));
  });

  it('groups sectors and maps heat colors by direction', () => {
    const groups = groupHeatmap(stocks, 'full');
    assert.equal(groups[0].group, 'GPU');
    assert.notEqual(heatColor(2, 'green-up'), heatColor(-2, 'green-up'));
    assert.notEqual(heatColor(2, 'green-up'), heatColor(2, 'red-up'));
  });

  it('generates a closed-market brief with replay badge and contribution names', () => {
    const board = normalizeBoardPayload({
      index: 'sox',
      session: 'closed',
      sessionLabel: '休市',
      etTime: '12/25 09:22:26',
      stocks: stocks.map((stock) => ({ ...stock, full: stock.full }))
    });
    const kline = normalizeIndexKline({
      index: 'sox',
      period: 'full',
      tradingDay: false,
      regularClose: 9743.25,
      regularPreClose: 9831.26,
      price: 9699,
      preClose: 9831.26,
      rows: [{ ts: 1, close: 9743.25, dayKey: '2026-12-24' }]
    });
    const brief = generateSessionBrief([{ indexKey: 'sox', board, kline }], 'full', 1);
    assert.equal(brief.replay, '回放 12/24');
    assert.match(brief.text, /零点波动/);
    assert.match(brief.text, /回放 12\/24/);
    assert.match(brief.text, /NVDA|AMD|AVGO/);
    const card = buildShareCardModel([{ indexKey: 'sox', board, kline }], 'full');
    assert.equal(card.badge, '回放 12/24');
    assert.equal(card.rows[0].price, '9743.25');
  });
});
