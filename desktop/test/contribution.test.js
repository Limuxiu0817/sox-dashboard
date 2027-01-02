const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { contributionValue, rankContributions } = require('../src/shared/contribution');

const stocks = [
  { symbol: 'NVDA', name: '英伟达', indexWeight: 0.1, indexWeightPct: 10, full: { changePct: 2 } },
  { symbol: 'AVGO', name: '博通', indexWeight: 0.08, indexWeightPct: 8, full: { changePct: -1.5 } },
  { symbol: 'LSCC', name: '莱迪思', indexWeight: 0.01, indexWeightPct: 1, full: { changePct: 0.5 } },
  { symbol: 'MISS', name: '缺失', indexWeight: null, full: { changePct: 3 } }
];

describe('index weight contribution', () => {
  it('computes contribution as weight times change percent', () => {
    assert.equal(contributionValue(stocks[0], 'full'), 0.2);
    assert.equal(contributionValue(stocks[3], 'full'), null);
  });

  it('ranks top leaders and laggards', () => {
    const ranked = rankContributions(stocks, 'full');
    assert.equal(ranked.topLeaders[0].symbol, 'NVDA');
    assert.equal(ranked.topLaggards[0].symbol, 'AVGO');
    assert.equal(ranked.rows.length, 3);
  });

  it('keeps contribution values numeric so the UI can label them as percentage points', () => {
    const { formatContribution } = require('../src/shared/format');
    assert.equal(formatContribution(contributionValue(stocks[0], 'full')), '0.200 百分点');
  });
});
