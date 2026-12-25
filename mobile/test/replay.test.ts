import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeIndexKline } from '../src/core/normalize';
import { indexQuote, isReplay, replayBadge, replayFullDay, sessionBadge } from '../src/core/replay';

describe('closed-market replay convention', () => {
  const payload = normalizeIndexKline({
    ok: true,
    index: 'sox',
    period: 'full',
    tradingDay: false,
    price: 9699.79,
    preClose: 9831.26,
    changePct: -1.33,
    regularClose: 9743.25,
    regularPreClose: 9831.26,
    bounds: { start: 1, end: 1_798_160_400_000 },
    rows: [
      { ts: 1, close: 9700, dayKey: '2026-12-24', regularClosePoint: false },
      { ts: 2, close: 9743.25, dayKey: '2026-12-24', regularClosePoint: true }
    ]
  });

  it('detects closed replay from session or tradingDay', () => {
    assert.equal(isReplay('closed', payload), true);
    assert.equal(isReplay('regular', payload), true);
    assert.equal(isReplay('regular', { tradingDay: true }), false);
  });

  it('formats 回放 MM/DD from dayKey and falls back to 休市回放', () => {
    assert.equal(replayBadge(payload), '回放 12/24');
    assert.equal(replayBadge({ rows: [], bounds: null }), '休市回放');
    assert.equal(sessionBadge({ session: 'closed', sessionLabel: '休市', payload }), '回放 12/24');
    assert.equal(sessionBadge({ session: 'regular', sessionLabel: '盘中', payload: { ...payload, tradingDay: true } }), '盘中');
  });

  it('uses official close and regular pre-close for default 全天 quote', () => {
    assert.equal(replayFullDay(payload, 'closed'), true);
    const quote = indexQuote(payload, 'closed');
    assert.equal(quote.price, 9743.25);
    assert.equal(quote.preClose, 9831.26);
    assert.ok(quote.changePct != null && quote.changePct < 0);
    assert.equal(Number(quote.changeValue?.toFixed(2)), Number((9743.25 - 9831.26).toFixed(2)));
  });

  it('keeps live payload price when market is open', () => {
    const live = { ...payload, tradingDay: true, period: 'full' as const };
    const quote = indexQuote(live, 'regular');
    assert.equal(quote.price, 9699.79);
  });
});
