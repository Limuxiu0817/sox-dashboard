process.env.SOX_SKIP_LISTEN = '1';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const server = require('../server');

function row(ts, close, extra = {}) {
  return { ts, close, open: close, high: close, low: close, time: String(ts), ...extra };
}

function testMergeKeepsEarlierPath() {
  const merged = server.mergeIndexSeries(
    [
      [row(0, 10), row(60_000, 11), row(120_000, 12)],
      [row(120_000, 20), row(180_000, 21)]
    ],
    null
  );
  assert.deepStrictEqual(
    merged.map((point) => [point.ts, point.close]),
    [
      [0, 10],
      [60_000, 11],
      [120_000, 20],
      [180_000, 21]
    ]
  );
  const bounded = server.mergeIndexSeries([merged], { start: 60_000, end: 120_000 });
  assert.deepStrictEqual(
    bounded.map((point) => point.ts),
    [60_000, 120_000]
  );
}

function testSeriesStartsLateIgnoresBaseline() {
  const bounds = { start: 0, end: 24 * 60 * 60 * 1000 };
  assert.strictEqual(
    server.seriesStartsLate(
      [row(0, 100, { syntheticBaseline: true }), row(14 * 60 * 60 * 1000, 90)],
      bounds
    ),
    true
  );
  assert.strictEqual(
    server.seriesStartsLate([row(60_000, 100), row(bounds.end - 60_000, 90)], bounds),
    false
  );
}

function testRolloverArchivesWalkedMinutes() {
  const stock = {
    tradeDate: '2026-12-04',
    minutes: { overnight: [{ timestamp: 1, price: 10 }], pre: [], regular: [], post: [] }
  };
  server.rolloverMinuteSeries(stock, '2026-12-05');
  assert.strictEqual(stock.minutes, null);
  assert.strictEqual(stock.minuteHistory['2026-12-04'].overnight[0].price, 10);
  assert.strictEqual(server.collectStockMinutePoints(stock, 'overnight')[0].price, 10);
  server.rolloverMinuteSeries(stock, '2026-12-05');
  assert.strictEqual(stock.minuteHistory['2026-12-04'].overnight.length, 1);
}

function testHistoricalBoundsUseWalkedMinutes() {
  const fridayAfternoon = Date.parse('2026-12-04T20:00:00Z');
  const full = server.sessionBounds('full', fridayAfternoon);
  const overnight = server.sessionBounds('overnight', fridayAfternoon);
  const regular = server.sessionBounds('regular', fridayAfternoon);
  assert.ok(overnight.start >= full.start && overnight.end <= full.end);
  assert.ok(regular.start > overnight.end);
  const points = [];
  for (let ts = overnight.start; ts <= overnight.end; ts += 60_000) {
    const elapsed = (ts - overnight.start) / (overnight.end - overnight.start);
    points.push({
      timestamp: ts,
      price: 100 * (1 - elapsed * 0.02),
      changePct: -elapsed * 2
    });
  }
  const outside = {
    timestamp: regular.start + 30 * 60_000,
    price: 80,
    changePct: -20
  };
  server.__setContexts({
    sox: {
      constituents: [{ symbol: 'NVDA', public: true }],
      store: {
        NVDA: {
          prevClose: 100,
          marketCap: 1000,
          minutes: {
            overnight: points,
            pre: [],
            regular: [outside],
            post: []
          }
        }
      }
    }
  });
  const rows = server.buildSyntheticIndexSeries('sox', 'overnight', 10000, false, null, overnight);
  assert.ok(rows.length > 30, `expected overnight path, got ${rows.length}`);
  assert.ok(rows[0].ts <= overnight.start + 60_000);
  assert.ok(rows[rows.length - 1].ts >= overnight.end - 60_000);
  assert.ok(rows.every((point) => point.ts >= overnight.start && point.ts <= overnight.end));
  assert.ok(rows[0].close > rows[rows.length - 1].close);

  const regularSlice = [];
  for (let ts = regular.start; ts <= regular.end; ts += 60_000) {
    regularSlice.push(row(ts, 9362));
  }
  const remembered = server.rememberSessionSeries('sox', 'full', full, [
    ...rows,
    ...regularSlice
  ]);
  const stub = regularSlice.slice(-90);
  const merged = server.rememberSessionSeries('sox', 'full', full, stub);
  assert.strictEqual(merged[0].ts, remembered[0].ts);
  assert.ok(merged.length > stub.length + 30);
  assert.ok(merged.some((point) => point.ts < regular.start));
  assert.strictEqual(merged[merged.length - 1].close, 9362);

  server.clearIndexCaches('sox');
  assert.strictEqual(server.readSessionSeries('sox', 'full', full).length, 0);
}

function testMultiDayMergeKeepsMissingDays() {
  const primary = [
    row(120_000, 10, { dayKey: '2026-12-04' }),
    row(180_000, 11, { dayKey: '2026-12-04' })
  ];
  const fallback = [
    row(0, 8, { dayKey: '2026-12-03' }),
    row(60_000, 9, { dayKey: '2026-12-03' }),
    row(120_000, 99, { dayKey: '2026-12-04' })
  ];
  const merged = server.mergeMultiDayPreferring(primary, fallback);
  assert.deepStrictEqual(
    merged.map((point) => [point.dayKey, point.close]),
    [
      ['2026-12-03', 8],
      ['2026-12-03', 9],
      ['2026-12-04', 10],
      ['2026-12-04', 11]
    ]
  );
}

function testClosedDayReplaysLastSession() {
  const saturdayPre = Date.parse('2026-12-05T13:16:00Z');
  const fridayPre = Date.parse('2026-12-04T13:16:00Z');
  assert.strictEqual(server.indexSessionIsLive('pre', saturdayPre), false);
  assert.strictEqual(server.indexSessionIsLive('regular', Date.parse('2026-12-05T16:00:00Z')), false);
  assert.strictEqual(server.indexSessionIsLive('post', Date.parse('2026-12-05T21:30:00Z')), false);
  assert.strictEqual(server.indexSessionIsLive('overnight', Date.parse('2026-12-06T01:30:00Z')), false);
  assert.strictEqual(server.indexSessionIsLive('full', saturdayPre), false);
  assert.strictEqual(server.indexSessionIsLive('regular', Date.parse('2026-12-07T15:00:00Z')), true);
  for (const period of ['pre', 'regular', 'post', 'overnight', 'full']) {
    const reference = server.mostRecentCompletedIndexPeriodReference(period, saturdayPre);
    assert.deepStrictEqual(
      server.sessionBounds(period, reference),
      server.sessionBounds(period, fridayPre),
      period
    );
  }
}

function testAssetCacheBustMatchesFiles() {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  for (const file of ['styles.css', 'app.js', 'zero-point-wave-avatar.png', 'ghs.png']) {
    const version = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(__dirname, '../public', file)))
      .digest('hex')
      .slice(0, 12);
    assert.ok(html.includes(`/${file}?v=${version}`), `${file} cache key`);
  }
}

function testPreserveMinutePathKeepsWeightedLevel() {
  const now = Date.parse('2026-12-10T12:20:00Z');
  const pre = server.sessionBounds('pre', now);
  const anchor = 9228.14;
  const points = [];
  for (let ts = pre.start + 60000; ts <= now - 60000; ts += 60000) {
    points.push({ timestamp: ts, price: 102 + ((ts / 60000) % 5) * 0.02, changePct: 2 });
  }
  const RealDate = Date;
  const fixedNow = now;
  global.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(fixedNow);
      return new RealDate(...args);
    }
    static now() {
      return fixedNow;
    }
  };
  try {
    server.__setContexts({
      sox: {
        constituents: [{ symbol: 'NVDA', public: true }],
        store: {
          NVDA: {
            prevClose: 100,
            marketCap: 1000,
            regular: { price: 100 },
            pre: { price: 99.3, changePct: -0.7, time: '', label: '' },
            minutes: { pre: points, regular: [], post: [], overnight: [] }
          }
        }
      }
    });
    const kept = server.buildSyntheticIndexSeries('sox', 'pre', anchor, false, null, pre, {
      preserveMinutePath: true
    });
    const spliced = server.buildSyntheticIndexSeries('sox', 'pre', anchor, false, null, pre);
    assert.ok(kept.length > 10);
    const keptLast = kept[kept.length - 1].close;
    assert.ok(
      Math.abs(keptLast / anchor - 1.02) < 0.002,
      `kept level ${keptLast}`
    );
    assert.ok(Math.abs(keptLast - kept[kept.length - 2].close) / anchor < 0.002);
    assert.ok(
      Math.abs(spliced[spliced.length - 1].close / anchor - 0.993) < 0.004,
      `spliced level ${spliced[spliced.length - 1].close}`
    );
    assert.ok(spliced[spliced.length - 1].close < keptLast - anchor * 0.01);
  } finally {
    global.Date = RealDate;
  }
}

testAssetCacheBustMatchesFiles();
testClosedDayReplaysLastSession();
testMergeKeepsEarlierPath();
testSeriesStartsLateIgnoresBaseline();
testRolloverArchivesWalkedMinutes();
testHistoricalBoundsUseWalkedMinutes();
testMultiDayMergeKeepsMissingDays();
testPreserveMinutePathKeepsWeightedLevel();
console.log('chart series merge tests passed');
