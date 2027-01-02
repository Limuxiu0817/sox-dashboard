const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  isReplay,
  replayBadge,
  replayFullDay,
  indexQuote,
  formatMarketNotice,
  chooseDefaultPeriod,
  pollIntervalMs,
  resolveIndexBreadth,
  indexQuoteBasis
} = require('../src/shared/quote');

const closedFull = {
  period: 'full',
  days: 1,
  multiDay: false,
  tradingDay: false,
  warning: '当前休市，展示最近交易日历史走势',
  price: 9699.792798544306,
  preClose: 9831.2648117783,
  changePct: -1.3372848331425686,
  changeValue: -131.4720132339935,
  regularClose: 9743.25257466981,
  regularPreClose: 9831.2648117783,
  bounds: { start: 1798074000000, end: 1798160400000 },
  rows: [
    { ts: 1798135140000, close: 9743.25257466981, regularClosePoint: true, dayKey: '2026-12-24' },
    { ts: 1798149600000, close: 9699.792798544306, regularClosePoint: false, dayKey: '2026-12-24' }
  ]
};

describe('closed-market quote semantics', () => {
  it('uses official regular close for default full-day values while the market is closed', () => {
    assert.equal(isReplay('closed', closedFull), true);
    assert.equal(replayFullDay('closed', closedFull), true);
    const quote = indexQuote('closed', closedFull);
    assert.equal(quote.price, 9743.25257466981);
    assert.equal(quote.preClose, 9831.2648117783);
    assert.ok(Math.abs(quote.changeValue - (9743.25257466981 - 9831.2648117783)) < 1e-9);
    assert.ok(quote.changePct < 0);
    assert.notEqual(quote.price, closedFull.price);
  });

  it('lets the crosshair inspect a hovered close during full-day replay', () => {
    const quote = indexQuote('closed', closedFull, closedFull.rows[1]);
    assert.equal(quote.price, 9699.792798544306);
  });

  it('keeps live payload price when the selected period is not closed full-day replay', () => {
    const live = { ...closedFull, period: 'regular', tradingDay: true };
    const quote = indexQuote('regular', live);
    assert.equal(quote.price, closedFull.price);
    assert.equal(replayFullDay('regular', live), false);
  });

  it('builds the unified replay badge from dayKey or falls back to 休市回放', () => {
    assert.equal(replayBadge(closedFull), '回放 12/24');
    assert.equal(replayBadge({ rows: [], bounds: null }), '休市回放');
    assert.equal(formatMarketNotice(closedFull, { session: 'closed' }), '当前休市，展示 12月24日 走势');
  });

  it('defaults closed sessions to the full-day period and throttles polling', () => {
    assert.equal(chooseDefaultPeriod('sox', 'closed'), 'full');
    assert.equal(chooseDefaultPeriod('sox', 'regular'), 'regular');
    assert.equal(chooseDefaultPeriod('top10', 'regular'), 'full');
    assert.equal(pollIntervalMs({ session: 'regular', liveMs: 1500 }), 1500);
    assert.equal(pollIntervalMs({ session: 'closed' }), 10000);
    assert.equal(pollIntervalMs({ session: 'regular', hidden: true }), 15000);
  });

  it('shows missing multi-day breadth as empty instead of current constituent counts', () => {
    const breadth = resolveIndexBreadth(
      { multiDay: true, days: 3, advances: null, declines: null, unchanged: null },
      [{ full: { changePct: 1 } }, { full: { changePct: -1 } }],
      'full',
      3
    );
    assert.equal(breadth.advances, null);
    assert.equal(breadth.declines, null);
    assert.equal(breadth.unchanged, null);
  });

  it('labels closed full-day quotes as official close and multi-day replay as session end', () => {
    assert.equal(indexQuoteBasis('closed', { period: 'full', days: 1, multiDay: false }), '官方收盘');
    assert.equal(indexQuoteBasis('closed', { period: 'full', days: 3, multiDay: true }), '全天结束价');
    assert.equal(indexQuoteBasis('regular', { period: 'full', days: 1 }), '');
    assert.equal(indexQuoteBasis('closed', { period: 'full', days: 1 }, true), '');
  });
});
