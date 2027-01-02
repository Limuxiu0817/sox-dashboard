import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeStockMeta } from '../src/core/api';
import { buildShareCardModel, generateSessionBrief } from '../src/core/brief';
import { normalizeBoardPayload, normalizeIndexKline } from '../src/core/normalize';
import {
  alertsPausedForSession,
  chooseDefaultPeriod,
  formatEtStamp,
  indexQuoteBasis
} from '../src/core/replay';
import { endInspect } from '../src/core/scrubber';

describe('session labels, default period, meta and spring reset', () => {
  const closedFull = normalizeIndexKline({
    period: 'full',
    tradingDay: false,
    days: 1,
    regularClose: 9743.25,
    regularPreClose: 9831.26,
    rows: [{ ts: 1, close: 9743.25, dayKey: '2026-12-24', regularClosePoint: true }]
  });
  const closedMulti = normalizeIndexKline({
    period: 'full',
    tradingDay: false,
    days: 3,
    multiDay: true,
    rows: [{ ts: 1, close: 9642.2, dayKey: '2026-12-29' }]
  });

  it('labels official close and multi-day end price without changing quote math', () => {
    assert.equal(indexQuoteBasis(closedFull, 'closed'), '官方收盘');
    assert.equal(indexQuoteBasis(closedFull, 'closed', true), '');
    assert.equal(indexQuoteBasis(closedMulti, 'closed'), '全天结束价');
    assert.equal(indexQuoteBasis({ ...closedFull, tradingDay: true }, 'regular'), '');
  });

  it('defaults the open period to the current session and falls back to full when closed', () => {
    assert.equal(chooseDefaultPeriod('sox', 'overnight'), 'overnight');
    assert.equal(chooseDefaultPeriod('ndx', 'pre'), 'pre');
    assert.equal(chooseDefaultPeriod('ai', 'regular'), 'regular');
    assert.equal(chooseDefaultPeriod('sox', 'post'), 'post');
    assert.equal(chooseDefaultPeriod('sox', 'closed'), 'full');
    assert.equal(chooseDefaultPeriod('top10', 'overnight'), 'full');
  });

  it('pauses alerts during closed replay and keeps meta highs nullable', () => {
    assert.equal(alertsPausedForSession('closed', false), true);
    assert.equal(alertsPausedForSession('overnight', true), false);
    assert.equal(normalizeStockMeta({ high: null, low: 0 }).high, null);
    assert.equal(normalizeStockMeta({ high: 212.19, low: 108.13 }).high, 212.19);
  });

  it('puts Eastern date time and contribution units into the brief and share card', () => {
    const board = normalizeBoardPayload({
      index: 'sox',
      session: 'closed',
      sessionLabel: '休市',
      etTime: '12/25 09:22:26',
      stocks: [{ symbol: 'NVDA', name: '英伟达', indexWeight: 0.2, full: { price: 110, changePct: 2 } }]
    });
    const brief = generateSessionBrief([{ indexKey: 'sox', board, kline: closedFull }], 'full', 1);
    assert.match(brief.text, /采样 美东 12\/25 09:22:26/);
    assert.match(brief.text, /百分点|涨/);
    const card = buildShareCardModel([{ indexKey: 'sox', board, kline: closedFull }], 'full');
    assert.match(card.stamp, /回放 12\/24/);
    assert.match(card.stamp, /采样 美东 12\/25 09:22:26/);
    assert.match(formatEtStamp('12/30 02:08:59'), /美东 12\/30 02:08:59/);
  });

  it('resets the scrubber cursor ratio to the right edge on release', () => {
    const released = endInspect();
    assert.equal(released.active, false);
    assert.equal(released.ratio, 1);
  });
});
