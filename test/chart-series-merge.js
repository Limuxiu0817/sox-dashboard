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
  // rememberSessionSeries 会清理 10 天前的缓存，固定时钟让这个用例不随实际日期失效。
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-05T12:00:00Z');
  try {
    runHistoricalBoundsUseWalkedMinutes();
  } finally {
    Date.now = realNow;
  }
}

function runHistoricalBoundsUseWalkedMinutes() {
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

// 周五、周六、周日晚 20:00 之后（ET）full 窗口不能落到没有夜盘的周末空档，
// 否则只剩 20:00 一个点；必须继续展示最近完整交易日（周四夜盘到周五盘后）。
function testFullWindowStaysOnLastTradingDayAfterPostEnd() {
  const expected = server.sessionBounds('full', Date.parse('2026-12-11T15:00:00Z'));
  assert.strictEqual(expected.start, Date.parse('2026-12-11T01:00:00Z'));
  assert.strictEqual(expected.end, Date.parse('2026-12-12T01:00:00Z'));
  const evenings = {
    fridayLive: '2026-12-12T03:00:00Z',
    saturdayEvening: '2026-12-13T03:00:00Z',
    sundayEvening: '2026-12-14T03:00:00Z'
  };
  for (const [name, iso] of Object.entries(evenings)) {
    const now = Date.parse(iso);
    const reference = server.indexSessionIsLive('full', now)
      ? now
      : server.mostRecentCompletedIndexPeriodReference('full', now);
    const bounds = server.sessionBounds('full', reference);
    assert.deepStrictEqual(bounds, expected, name);
    // 子时段窗口取自 full 窗口本身：夜盘是周四晚到周五凌晨，不是周五晚到周六凌晨。
    const overnight = server.sessionBounds('overnight', bounds.end - 60_000);
    assert.strictEqual(overnight.start, expected.start, name);
    assert.strictEqual(overnight.end, Date.parse('2026-12-11T09:00:00Z'), name);
  }
  // 周日晚 20:00 起次日（周一）是交易日，live 的 full 窗口仍然切到当晚夜盘。
  const mondayEarly = Date.parse('2026-12-14T06:00:00Z');
  assert.strictEqual(server.indexSessionIsLive('full', mondayEarly), true);
  assert.strictEqual(server.sessionBounds('full', mondayEarly).start, Date.parse('2026-12-14T01:00:00Z'));
  // 周二晚 20:00 之后次日仍交易，窗口照旧切到当晚。
  const tuesdayEvening = Date.parse('2026-12-09T02:00:00Z');
  assert.strictEqual(server.sessionBounds('full', tuesdayEvening).start, Date.parse('2026-12-09T01:00:00Z'));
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

testAssetCacheBustMatchesFiles();
testClosedDayReplaysLastSession();
testFullWindowStaysOnLastTradingDayAfterPostEnd();
testMergeKeepsEarlierPath();
testSeriesStartsLateIgnoresBaseline();
testRolloverArchivesWalkedMinutes();
testHistoricalBoundsUseWalkedMinutes();
testMultiDayMergeKeepsMissingDays();
console.log('chart series merge tests passed');
