'use strict';

const assert = require('node:assert/strict');
const features = require('../public/chart-features');

function point(ts, close, extra = {}) {
  return { ts, close, open: close, high: close, low: close, ...extra };
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    }
  };
}

function testOhlcAggregation() {
  const rows = [point(0, 10), point(60_000, 12), point(120_000, 9), point(300_000, 11)];
  const candles = features.aggregateCandles(rows, 5 * 60_000);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].open, 10);
  assert.equal(candles[0].high, 12);
  assert.equal(candles[0].low, 9);
  assert.equal(candles[0].close, 9);
  assert.equal(candles[1].close, 11);
  assert.equal(features.formatOhlcLabel(candles[0]), '开 10.00  高 12.00  低 9.00  收 9.00');

  const native = [
    { ts: 0, open: 10, high: 11, low: 9.5, close: 10.4 },
    { ts: 60_000, open: 10.4, high: 10.8, low: 10.1, close: 10.2 }
  ];
  assert.equal(features.hasNativeOhlc(rows), false);
  assert.equal(features.hasNativeOhlc(native), true);
  const preferred = features.toCandleRows(native, 56);
  assert.equal(preferred.length, 2);
  assert.equal(preferred[0].high, 11);
  assert.equal(preferred[1].low, 10.1);

  const line = features.displayRows(rows, 'line');
  assert.equal(line.length, 4);
  const plotted = features.displayRows(
    Array.from({ length: 120 }, (_, index) => point(index * 60_000, 100 + Math.sin(index / 6) * 3)),
    'candle'
  );
  assert.ok(plotted.length < 120);
  assert.ok(plotted.every((row) => row.high >= row.low));
}

function testMultiDayDoesNotCrossDayKey() {
  const day1 = Date.parse('2026-12-23T23:50:00-05:00');
  const day2 = Date.parse('2026-12-24T00:10:00-05:00');
  const rows = [
    point(day1, 100, { dayKey: '2026-12-23' }),
    point(day1 + 60_000, 101, { dayKey: '2026-12-23' }),
    point(day1 + 120_000, 99, { dayKey: '2026-12-23' }),
    point(day2, 102, { dayKey: '2026-12-24' }),
    point(day2 + 60_000, 104, { dayKey: '2026-12-24' }),
    point(day2 + 120_000, 103, { dayKey: '2026-12-24' })
  ];
  const sharedBucket = Math.floor(day1 / (2 * 60 * 60_000));
  assert.equal(Math.floor(day2 / (2 * 60 * 60_000)), sharedBucket);
  const candles = features.aggregateCandles(rows, 2 * 60 * 60_000);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].dayKey, '2026-12-23');
  assert.equal(candles[1].dayKey, '2026-12-24');
  assert.equal(candles[0].open, 100);
  assert.equal(candles[0].close, 99);
  assert.equal(candles[1].open, 102);
  assert.equal(candles[1].high, 104);
  assert.ok(candles.every((candle) => candle.dayKey === '2026-12-23' || candle.dayKey === '2026-12-24'));

  const built = features.toCandleRows(rows, 56);
  const keys = [...new Set(built.map((row) => row.dayKey))];
  assert.deepEqual(keys, ['2026-12-23', '2026-12-24']);
  for (const candle of built) {
    const members = rows.filter((row) => row.dayKey === candle.dayKey);
    assert.ok(members.some((row) => row.close === candle.close));
    assert.ok(candle.high <= Math.max(...members.map((row) => row.close)));
    assert.ok(candle.low >= Math.min(...members.map((row) => row.close)));
  }
}

function testScrubberInspectAndRestore() {
  const rows = [
    point(0, 9800, { dayKey: '2026-12-24' }),
    point(400, 9880, { dayKey: '2026-12-24' }),
    point(1000, 9699.79, { dayKey: '2026-12-24', regularClosePoint: true })
  ];
  const bounds = { start: 0, end: 1000 };
  assert.equal(features.tickIndexForRatio(0, 49), 0);
  assert.equal(features.tickIndexForRatio(1, 49), 48);
  assert.equal(features.rowIndexForRatio(rows, bounds, 0.42), 1);

  const start = features.beginInspect(rows, bounds, 0.1);
  const same = features.moveInspect(start, rows, bounds, 0.11);
  const next = features.moveInspect(same.state, rows, bounds, 0.4);
  assert.equal(same.crossed, false);
  assert.equal(next.crossed, true);
  assert.equal(next.state.rowIndex, 1);

  const live = { price: 9743.25, preClose: 9831.26, changeValue: -88.01, changePct: -0.895 };
  const inspecting = features.inspectQuoteFromPoint(rows[next.state.rowIndex].close, live.preClose);
  assert.equal(inspecting.price, 9880);
  assert.notEqual(inspecting.price, live.price);
  assert.match(features.inspectClockLabel(rows[next.state.rowIndex].ts), /^回看 \d{2}:\d{2} 美东$/);
  assert.match(
    features.inspectClockLabel(rows[next.state.rowIndex].ts, { multiDay: true, dayKey: '2026-12-24' }),
    /^回看 12\/24 \d{2}:\d{2} 美东$/
  );

  const released = features.endInspect();
  assert.equal(released.active, false);
  assert.equal(released.ratio, 1);
  const restored = features.restoreHeadline(live);
  assert.equal(restored.price, 9743.25);
  assert.equal(restored.preClose, 9831.26);
  assert.equal(restored.inspecting, false);
  assert.ok(features.springRatio(0.2, 0) < 0.21);
  assert.equal(features.springRatio(0.2, 1), 1);

  const candles = features.toCandleRows(
    [
      point(0, 10, { dayKey: '2026-12-24' }),
      point(60_000, 12, { dayKey: '2026-12-24' }),
      point(120_000, 9, { dayKey: '2026-12-24' })
    ],
    8
  );
  const candleInspect = features.beginInspect(candles, { start: 0, end: 120_000 }, 0);
  assert.equal(features.candleOhlc(candles[candleInspect.rowIndex]).open, 10);
}

function testInspectRequiresScrubberPress() {
  assert.equal(features.inspectPointerIntent('chart', 'pointermove', { dragging: false, pointerType: 'mouse', button: 0 }), 'ignore');
  assert.equal(features.inspectPointerIntent('chart', 'pointerdown', { dragging: false, pointerType: 'mouse', button: 0 }), 'ignore');
  assert.equal(features.inspectPointerIntent('chart', 'pointermove', { dragging: true, pointerType: 'mouse', button: 0 }), 'ignore');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointermove', { dragging: false, pointerType: 'mouse', button: 0 }), 'ignore');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointermove', { dragging: false, pointerType: 'touch' }), 'ignore');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointerdown', { dragging: false, pointerType: 'mouse', button: 2 }), 'ignore');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointerdown', { dragging: false, pointerType: 'mouse', button: 0 }), 'start');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointerdown', { dragging: false, pointerType: 'touch', button: 0 }), 'start');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointermove', { dragging: true, pointerType: 'mouse', button: 0 }), 'move');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointerup', { dragging: true, pointerType: 'mouse', button: 0 }), 'end');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointercancel', { dragging: true, pointerType: 'touch' }), 'end');
  assert.equal(features.inspectPointerIntent('scrubber', 'pointerup', { dragging: false, pointerType: 'mouse', button: 0 }), 'ignore');

  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
  assert.equal(app.includes('bindChartInspect('), false);
  assert.match(app, /inspectIntentFor\('scrubber', event, dragging\) !== 'start'/);
  assert.match(app, /inspectIntentFor\('scrubber', event, dragging\) !== 'move'/);
}

function testMutePersistenceAndClickThrottle() {
  const storage = memoryStorage();
  assert.equal(features.readMute(storage), false);
  features.writeMute(storage, true);
  assert.equal(storage.getItem(features.MUTE_KEY), '1');
  assert.equal(features.readMute(storage), true);
  features.writeMute(storage, false);
  assert.equal(features.readMute(storage), false);

  const gate = features.createClickGate(20);
  assert.equal(gate.shouldPlay(1000), true);
  assert.equal(gate.shouldPlay(1010), false);
  assert.equal(gate.shouldPlay(1020), true);
}

testOhlcAggregation();
testMultiDayDoesNotCrossDayKey();
testScrubberInspectAndRestore();
testInspectRequiresScrubberPress();
testMutePersistenceAndClickThrottle();
console.log('chart feature tests passed');
