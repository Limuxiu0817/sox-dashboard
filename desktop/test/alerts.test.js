const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeRule, evaluateAlerts, recordPrices, defaultThreshold } = require('../src/shared/alerts');

const snapshot = {
  session: 'closed',
  boards: {
    sox: {
      displayQuote: { price: 9743.25, changePct: -0.9 },
      data: {
        stocks: [{ symbol: 'NVDA', name: '英伟达', full: { price: 141.83, changePct: 0.72 } }]
      }
    }
  }
};

describe('price and volatility alerts', () => {
  it('uses kind-specific default thresholds so index price alerts are not 3', () => {
    assert.equal(defaultThreshold('price_above', 'index'), 10000);
    assert.equal(defaultThreshold('price_above', 'stock'), 100);
    assert.equal(defaultThreshold('change_pct', 'index'), 3);
    assert.equal(sanitizeRule({ kind: 'price_above', targetType: 'index' }).threshold, 10000);
  });

  it('pauses price and change alerts during closed-market replay', () => {
    const rule = sanitizeRule({
      targetType: 'index',
      index: 'sox',
      kind: 'change_pct',
      threshold: 0.5,
      cooldownMs: 60000
    });
    const result = evaluateAlerts({ rules: [rule], log: [] }, snapshot, { now: 1000 });
    assert.equal(result.events.length, 0);
    assert.equal(result.paused, true);
    assert.equal(result.store.log.length, 0);
  });

  it('fires change-percent rules while the market is open', () => {
    const rule = sanitizeRule({
      targetType: 'index',
      index: 'sox',
      kind: 'change_pct',
      threshold: 0.5,
      cooldownMs: 60000
    });
    const result = evaluateAlerts({ rules: [rule], log: [] }, { ...snapshot, session: 'regular' }, { now: 1000 });
    assert.equal(result.events.length, 1);
    assert.match(result.events[0].body, /涨跌幅/);
  });

  it('honors cooldown to avoid repeated notifications', () => {
    const rule = sanitizeRule({
      targetType: 'stock',
      index: 'sox',
      symbol: 'NVDA',
      kind: 'price_above',
      threshold: 140,
      cooldownMs: 60000,
      lastTriggeredAt: 1000
    });
    const openSnapshot = { ...snapshot, session: 'regular' };
    const blocked = evaluateAlerts({ rules: [rule], log: [] }, openSnapshot, { now: 2000 });
    const allowed = evaluateAlerts({ rules: [rule], log: [] }, openSnapshot, { now: 70000 });
    assert.equal(blocked.events.length, 0);
    assert.equal(allowed.events.length, 1);
  });

  it('detects short-term surges from recorded price history while the market is open', () => {
    const openSnapshot = { ...snapshot, session: 'regular' };
    let history = recordPrices({}, { boards: { sox: { displayQuote: { price: 100 }, data: { stocks: [] } } } }, 1000);
    history = recordPrices(history, { boards: { sox: { displayQuote: { price: 103 }, data: { stocks: [] } } } }, 20000);
    const rule = sanitizeRule({ targetType: 'index', index: 'sox', kind: 'surge', threshold: 2 });
    const live = evaluateAlerts({ rules: [rule], log: [] }, openSnapshot, { history, now: 20000 });
    const closed = evaluateAlerts({ rules: [rule], log: [] }, snapshot, { history, now: 20000 });
    assert.equal(live.events.length, 1);
    assert.equal(closed.events.length, 0);
  });
});
