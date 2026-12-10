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

function testDirectSeriesFollowsPricesNotStoredPercents() {
  const pre = server.sessionBounds('pre', Date.parse('2026-12-10T11:18:00Z'));
  const anchor = 9228;
  const rising = [];
  const flat = [];
  const end = pre.start + 150 * 60000;
  for (let ts = pre.start + 60000; ts <= end; ts += 60000) {
    const elapsed = (ts - pre.start) / (end - pre.start);
    rising.push({
      timestamp: ts,
      price: 100 * (1 + elapsed * 0.02),
      changePct: elapsed > 0.7 ? -3.2 : elapsed * 2
    });
    flat.push({ timestamp: ts, price: 50, changePct: elapsed > 0.7 ? -3.2 : 0 });
  }
  server.__setContexts({
    sox: {
      constituents: [
        { symbol: 'NVDA', public: true },
        { symbol: 'AVGO', public: true }
      ],
      store: {
        NVDA: {
          prevClose: 100,
          marketCap: 3000,
          minutes: { pre: rising, regular: [], post: [], overnight: [] }
        },
        AVGO: {
          prevClose: 50,
          marketCap: 1500,
          minutes: { pre: flat, regular: [], post: [], overnight: [] }
        }
      }
    }
  });
  const rows = server.buildDirectConstituentIndexSeries('sox', 'pre', anchor, pre);
  assert.ok(rows.length > 30, `expected a continuous premarket path, got ${rows.length}`);
  assert.ok(rows.every((row) => !row.syntheticBaseline));
  assert.ok(rows[0].ts >= pre.start && rows[rows.length - 1].ts <= pre.end);
  const endReturn = rows[rows.length - 1].close / anchor - 1;
  assert.ok(
    endReturn > 0.012 && endReturn < 0.016,
    `stored -3.2% change leaked into the line, end return ${endReturn}`
  );
  let worst = 0;
  for (let index = 1; index < rows.length; index += 1) {
    worst = Math.max(worst, Math.abs(rows[index].close - rows[index - 1].close) / anchor);
    assert.ok(rows[index].ts - rows[index - 1].ts <= 60000);
  }
  assert.ok(worst < 0.005, `price path jumped ${(worst * 100).toFixed(2)}%`);
  assert.ok(rows[rows.length - 1].close > rows[0].close);
}

function testOfficialFragmentDoesNotCoverSession() {
  const bounds = { start: 0, end: 150 * 60000 };
  const fragment = [
    { ts: 40 * 60000, close: 100 },
    { ts: 41 * 60000, close: 80 }
  ];
  assert.strictEqual(server.officialSeriesCovers(fragment, bounds, bounds.end, true), false);
  const dense = [];
  for (let ts = 0; ts <= 120 * 60000; ts += 60000) dense.push({ ts, close: 100 });
  assert.strictEqual(server.officialSeriesCovers(dense, bounds, 130 * 60000, false), true);
  const pre = server.sessionBounds('pre', Date.parse('2026-12-10T11:00:00Z'));
  const sliced = server.sliceRowsToBounds(
    server.normalizeOfficialIndexRows([
      { time: '2026-12-10 03:59:00', close: 10 },
      { time: '2026-12-10 04:00:00', close: 11 },
      { time: '2026-12-10 04:01:00', close: 12 }
    ]),
    pre
  );
  assert.ok(sliced.length >= 2);
  assert.ok(sliced.every((row) => row.ts >= pre.start && row.ts <= pre.end));
  assert.ok(!sliced.some((row) => row.time.includes('03:59')));
}

testAssetCacheBustMatchesFiles();
testClosedDayReplaysLastSession();
testMergeKeepsEarlierPath();
testSeriesStartsLateIgnoresBaseline();
testRolloverArchivesWalkedMinutes();
testHistoricalBoundsUseWalkedMinutes();
testMultiDayMergeKeepsMissingDays();
testDirectSeriesFollowsPricesNotStoredPercents();
testOfficialFragmentDoesNotCoverSession();
console.log('chart series merge tests passed');
