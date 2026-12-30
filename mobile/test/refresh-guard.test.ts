import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  acceptResponse,
  defaultAlertThreshold,
  missingBriefKlineKeys,
  preferFreshKline,
  shouldRetryStale
} from '../src/core/refresh-guard';

describe('refresh guards and alert defaults', () => {
  it('drops outdated responses after a newer board or period request', () => {
    assert.equal(acceptResponse(1, 2, { indexKey: 'sox' }, { indexKey: 'sox' }), false);
    assert.equal(acceptResponse(2, 2, { indexKey: 'sox', period: 'full' }, { indexKey: 'ndx', period: 'full' }), false);
    assert.equal(acceptResponse(2, 2, { period: 'overnight', days: 1 }, { period: 'overnight', days: 1 }), true);
  });

  it('retries stale stock klines and keeps the fresh rows', () => {
    assert.equal(shouldRetryStale({ stale: true, rows: [1] }), true);
    assert.equal(shouldRetryStale({ stale: false, rows: [1] }), false);
    const fresh = preferFreshKline(
      { stale: true, rows: [{ ts: 1 }] },
      { stale: false, rows: [{ ts: 2 }, { ts: 3 }] }
    );
    assert.equal(fresh.rows?.length, 2);
    const kept = preferFreshKline({ stale: true, rows: [{ ts: 1 }] }, { stale: true, rows: [] });
    assert.equal(kept.rows?.length, 1);
  });

  it('requires brief klines for every index after the period or day span changes', () => {
    const missing = missingBriefKlineKeys(['sox:full:1'], ['sox', 'ndx', 'ai', 'top10'], 'overnight', 1);
    assert.deepEqual(missing, ['sox:overnight:1', 'ndx:overnight:1', 'ai:overnight:1']);
    assert.deepEqual(missingBriefKlineKeys(['sox:full:3', 'ndx:full:3', 'ai:full:3'], ['sox', 'ndx', 'ai'], 'full', 3), []);
  });

  it('sets price alert defaults from the current quote instead of 3', () => {
    assert.equal(defaultAlertThreshold('change_pct', 9721), 3);
    assert.equal(defaultAlertThreshold('spike', 9721), 1.2);
    assert.equal(defaultAlertThreshold('price_above', 9721.42), 10013.06);
    assert.equal(defaultAlertThreshold('price_below', 182.65), 177.17);
    assert.equal(defaultAlertThreshold('price_above', null), 0);
  });
});
