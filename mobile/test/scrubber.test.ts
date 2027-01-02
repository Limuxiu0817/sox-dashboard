import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeIndexKline } from '../src/core/normalize';
import {
  beginInspect,
  crossedDetent,
  endInspect,
  inspectClockLabel,
  inspectQuote,
  liveQuote,
  moveInspect,
  rowIndexForRatio,
  sessionTimeLabel,
  tickIndexForRatio
} from '../src/core/scrubber';

const payload = normalizeIndexKline({
  ok: true,
  index: 'sox',
  period: 'full',
  tradingDay: false,
  price: 9699.79,
  preClose: 9831.26,
  regularClose: 9743.25,
  regularPreClose: 9831.26,
  bounds: { start: 0, end: 1000 },
  rows: [
    { ts: 0, close: 9800, dayKey: '2026-12-24' },
    { ts: 400, close: 9880, dayKey: '2026-12-24' },
    { ts: 1000, close: 9699.79, dayKey: '2026-12-24', regularClosePoint: true }
  ]
});

describe('mechanical time scrubber', () => {
  it('maps ratios onto detent ticks and nearest minute rows', () => {
    assert.equal(tickIndexForRatio(0, 49), 0);
    assert.equal(tickIndexForRatio(1, 49), 48);
    assert.equal(tickIndexForRatio(0.5, 49), 24);
    assert.equal(rowIndexForRatio(payload.rows, payload.bounds, 0), 0);
    assert.equal(rowIndexForRatio(payload.rows, payload.bounds, 0.42), 1);
    assert.equal(rowIndexForRatio(payload.rows, payload.bounds, 1), 2);
  });

  it('fires a detent only when the tick index changes', () => {
    assert.equal(crossedDetent(null, 3), false);
    assert.equal(crossedDetent(3, 3), false);
    assert.equal(crossedDetent(3, 4), true);
    const start = beginInspect(payload.rows, payload.bounds, 0.1);
    const same = moveInspect(start, payload.rows, payload.bounds, 0.11);
    const next = moveInspect(same.state, payload.rows, payload.bounds, 0.4);
    assert.equal(same.crossed, false);
    assert.equal(next.crossed, true);
  });

  it('switches hero quote into inspect mode and restores the closed-market live quote on release', () => {
    const live = liveQuote(payload, 'closed');
    assert.equal(live.price, 9743.25);
    const inspecting = beginInspect(payload.rows, payload.bounds, 0.4);
    const looked = inspectQuote(payload, 'closed', payload.rows[inspecting.rowIndex]);
    assert.equal(looked.price, 9880);
    assert.notEqual(looked.price, live.price);
    assert.match(inspectClockLabel(payload.rows[inspecting.rowIndex].ts), /^回看 \d{2}:\d{2} 美东$/);
    assert.match(
      inspectClockLabel(Date.UTC(2026, 11, 24, 4, 0), { multiDay: true, dayKey: '2026-12-24' }),
      /^回看 12\/24 \d{2}:\d{2} 美东$/
    );
    const released = endInspect();
    assert.equal(released.active, false);
    const restored = liveQuote(payload, 'closed');
    assert.equal(restored.price, 9743.25);
    assert.equal(restored.preClose, 9831.26);
  });

  it('formats session edge clocks in Eastern Time', () => {
    assert.equal(sessionTimeLabel(null), '--:--');
    assert.match(sessionTimeLabel(Date.UTC(2026, 11, 24, 14, 35)), /^\d{2}:\d{2}$/);
    assert.equal(sessionTimeLabel(Date.UTC(2026, 11, 24, 1, 0), true), '12/23 20:00');
  });
});
