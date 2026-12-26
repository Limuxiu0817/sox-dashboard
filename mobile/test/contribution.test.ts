import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contributionPct, contributionPoints, rankContributions } from '../src/core/contribution';
import { normalizeStock } from '../src/core/normalize';

describe('index weight contribution', () => {
  it('computes percentage-point and index-point contribution', () => {
    assert.equal(contributionPct(0.1, 5), 0.5);
    assert.equal(contributionPoints(1000, 0.1, 5), 5);
    assert.equal(contributionPct(null, 5), null);
  });

  it('ranks leaders and laggards by weight times change', () => {
    const stocks = [
      normalizeStock({ symbol: 'AAA', name: 'A', indexWeight: 0.2, full: { changePct: 2 } })!,
      normalizeStock({ symbol: 'BBB', name: 'B', indexWeight: 0.5, full: { changePct: -1 } })!,
      normalizeStock({ symbol: 'CCC', name: 'C', indexWeight: 0.15, full: { changePct: 4 } })!,
      normalizeStock({ symbol: 'DDD', name: 'D', indexWeight: 0.05, full: { changePct: 0.2 } })!
    ];
    const ranked = rankContributions(stocks, 'full', 2000);
    assert.equal(ranked.leaders[0].symbol, 'CCC');
    assert.equal(ranked.leaders[0].contributionPct, 0.6);
    assert.equal(ranked.leaders[1].symbol, 'AAA');
    assert.equal(ranked.laggards[0].symbol, 'BBB');
    assert.equal(ranked.laggards[0].contributionPct, -0.5);
    assert.equal(ranked.laggards[0].contributionPoints, -10);
  });
});
