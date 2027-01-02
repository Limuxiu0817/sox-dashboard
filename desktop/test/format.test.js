const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { formatPrice, formatPct, formatWeight, formatMarketCap, formatChangeValue, metricClass, formatBeijingDateTime, formatEtDateTime, formatContribution } = require('../src/shared/format');

describe('format helpers', () => {
  it('formats prices, percents and empty values like the web client', () => {
    assert.equal(formatPrice(9743.25257), '9743.25');
    assert.equal(formatPrice(null), '--');
    assert.equal(formatPct(0.82), '+0.82%');
    assert.equal(formatPct(-1.337), '-1.34%');
    assert.equal(formatPct(null), '--');
    assert.equal(formatChangeValue(-88.012), '-88.01');
    assert.equal(formatWeight(1.38466), '1.38%');
    assert.equal(formatWeight(null), '--');
    assert.equal(formatMarketCap(26368643111), '263.69亿');
    assert.equal(metricClass(0.1), 'positive');
    assert.equal(metricClass(-0.1), 'negative');
    assert.equal(metricClass(0), 'flat');
    assert.match(formatBeijingDateTime(Date.UTC(2026, 11, 29, 22, 23, 0)), /2026\/12\/30/);
    assert.match(formatEtDateTime(Date.UTC(2026, 11, 29, 22, 23, 0)), /12\/29\/2026/);
    assert.equal(formatContribution(0.136), '0.136 百分点');
    assert.equal(formatContribution(null), '--');
  });
});
