import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRule, detectSpike, evaluateRule, evaluateRules, inCooldown } from '../src/core/alerts';

describe('alert trigger and cooldown engine', () => {
  const now = 1_700_000_000_000;

  it('fires price breakouts only on cross and respects cooldown', () => {
    const rule = createRule({
      kind: 'price_above',
      indexKey: 'sox',
      symbol: 'NVDA',
      label: 'NVDA',
      threshold: 100,
      cooldownMs: 60_000
    });
    const previous = { key: 'sox:NVDA', indexKey: 'sox' as const, symbol: 'NVDA', label: 'NVDA', price: 99, changePct: 1, ts: now - 1000 };
    const current = { ...previous, price: 101, ts: now };
    const event = evaluateRule(rule, current, previous, now);
    assert.ok(event);
    assert.match(event!.message, /上破/);

    const cooled = { ...rule, lastTriggeredAt: now };
    assert.equal(inCooldown(cooled, now + 10_000), true);
    assert.equal(evaluateRule(cooled, current, previous, now + 10_000), null);
    assert.equal(inCooldown(cooled, now + 61_000), false);
    assert.equal(evaluateRule(rule, current, null, now), null);
  });

  it('detects change threshold and short-term spikes', () => {
    const changeRule = createRule({
      kind: 'change_pct',
      indexKey: 'ndx',
      label: 'NDX',
      threshold: 3
    });
    const snap = { key: 'ndx:INDEX', indexKey: 'ndx' as const, symbol: null, label: 'NDX', price: 100, changePct: -3.2, ts: now };
    assert.ok(evaluateRule(changeRule, snap, null, now));

    const prev = { key: 'sox:AMD', indexKey: 'sox' as const, symbol: 'AMD', label: 'AMD', price: 100, changePct: 0, ts: now - 20_000 };
    const spike = { ...prev, price: 102, ts: now };
    assert.ok(detectSpike(prev, spike, 90_000, 1.2)! > 1.2);
    const spikeRule = createRule({ kind: 'spike', indexKey: 'sox', symbol: 'AMD', label: 'AMD', threshold: 1.2 });
    assert.ok(evaluateRule(spikeRule, spike, prev, now));
  });

  it('updates lastTriggeredAt when a batch fires', () => {
    const rule = createRule({ kind: 'price_below', indexKey: 'ai', symbol: 'IREN', label: 'IREN', threshold: 10 });
    const previous = new Map([['ai:IREN', { key: 'ai:IREN', indexKey: 'ai' as const, symbol: 'IREN', label: 'IREN', price: 11, changePct: 0, ts: now - 1 }]]);
    const result = evaluateRules(
      [rule],
      [{ key: 'ai:IREN', indexKey: 'ai', symbol: 'IREN', label: 'IREN', price: 9.5, changePct: -4, ts: now }],
      previous,
      now
    );
    assert.equal(result.events.length, 1);
    assert.equal(result.rules[0].lastTriggeredAt, now);
  });
});
