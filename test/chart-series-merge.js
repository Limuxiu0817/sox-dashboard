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
  // pruneMinuteHistory 只保留 20 天，固定时钟避免这个用例随实际日期失效。
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-05T12:00:00Z');
  try {
    const stock = {
      tradeDate: '2026-12-04',
      minutes: { overnight: [{ timestamp: 1, price: 10 }], pre: [], regular: [], post: [] }
    };
    server.rolloverMinuteSeries(stock, '2026-12-05');
    assert.strictEqual(stock.minutes, null);
    const archived = server.unpackMinuteSeries(stock.minuteHistory['2026-12-04'].overnight);
    assert.strictEqual(archived[0].price, 10);
    assert.strictEqual(server.collectStockMinutePoints(stock, 'overnight')[0].price, 10);
    server.rolloverMinuteSeries(stock, '2026-12-05');
    assert.strictEqual(server.unpackMinuteSeries(stock.minuteHistory['2026-12-04'].overnight).length, 1);
  } finally {
    Date.now = realNow;
  }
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
  const withLaterDay = server.mergeMultiDayPreferring(primary, [
    ...fallback,
    row(240_000, 77, { dayKey: '2026-12-05' })
  ]);
  assert.deepStrictEqual(
    withLaterDay.map((point) => point.dayKey),
    ['2026-12-03', '2026-12-03', '2026-12-04', '2026-12-04']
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
  for (const file of ['styles.css', 'app.js', 'chart-features.js', 'zero-point-wave-avatar.png', 'ghs.png']) {
    const version = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(__dirname, '../public', file)))
      .digest('hex')
      .slice(0, 12);
    assert.ok(html.includes(`/${file}?v=${version}`), `${file} cache key`);
  }
}

function bars(spec) {
  return spec.map(([time, close]) => ({ time, close }));
}

function closeTo(actual, expected) {
  assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `expected ${expected}, got ${actual}`
  );
}

function dayCloses(rows) {
  const byDay = new Map();
  for (const row of rows) {
    if (!byDay.has(row.dayKey)) byDay.set(row.dayKey, []);
    byDay.get(row.dayKey).push(row.close);
  }
  return byDay;
}

function withClock(now, fn) {
  const realNow = Date.now;
  Date.now = () => now;
  try {
    return fn();
  } finally {
    Date.now = realNow;
  }
}

// 周一 22:40 夜盘已经切到下一交易日。多日线的一天从夜盘开盘（周日 20:00）到盘后收盘（周一 19:58）。
// 常规盘收盘钉在已知收盘价，右端是盘后收盘，不随天数变化，也不等于常规盘收盘本身。
function testMultiDayRightCloseStaysOnPreviousDay() {
  const overnightNow = Date.parse('2026-12-15T03:40:00Z');
  const sessionNow = Date.parse('2026-12-14T20:00:00Z');
  const history = {
    AAA: bars([
      ['2026-12-10 16:00:00', 80],
      ['2026-12-11 16:00:00', 80],
      ['2026-12-11 19:00:00', 88],
      ['2026-12-13 20:00:00', 88],
      ['2026-12-14 00:00:00', 90],
      ['2026-12-14 10:00:00', 96],
      ['2026-12-14 16:00:00', 100],
      ['2026-12-14 19:58:00', 110],
      ['2026-12-14 20:00:00', 500],
      ['2026-12-14 22:30:00', 999]
    ]),
    BBB: bars([
      ['2026-12-10 16:00:00', 160],
      ['2026-12-11 16:00:00', 160],
      ['2026-12-11 19:00:00', 176],
      ['2026-12-13 20:00:00', 176],
      ['2026-12-14 00:00:00', 180],
      ['2026-12-14 10:00:00', 192],
      ['2026-12-14 16:00:00', 200],
      ['2026-12-14 19:58:00', 220],
      ['2026-12-14 20:00:00', 500],
      ['2026-12-14 22:30:00', 999]
    ])
  };
  const members = [{ symbol: 'AAA' }, { symbol: 'BBB' }];
  server.__setContexts({ sox: { store: {}, constituents: members } });
  withClock(overnightNow, () => {
    const two = server.buildAiHistoryComposite(members, history, 'full', 2, true, 'sox', null, 1000);
    const four = server.buildAiHistoryComposite(members, history, 'full', 4, true, 'sox', null, 1000);
    assert.deepStrictEqual(
      [...new Set(two.map((row) => row.dayKey))],
      ['2026-12-11', '2026-12-14']
    );
    const monday = two.filter((row) => row.dayKey === '2026-12-14');
    assert.strictEqual(monday[0].time, '2026-12-13 20:00:00');
    assert.notStrictEqual(monday[0].time.slice(0, 10), '2026-12-14');
    closeTo(monday[0].close, 880);
    closeTo(monday.find((row) => row.time === '2026-12-14 16:00:00').close, 1000);
    assert.strictEqual(monday[monday.length - 1].time, '2026-12-14 19:58:00');
    closeTo(monday[monday.length - 1].close, 1100);
    assert.ok(Math.abs(monday[monday.length - 1].close - 1000) > 1);
    closeTo(four[four.length - 1].close, 1100);
    assert.strictEqual(four[four.length - 1].time, two[two.length - 1].time);
    assert.deepStrictEqual(
      dayCloses(two).get('2026-12-14'),
      dayCloses(four).get('2026-12-14')
    );
    assert.ok(two.every((row) => row.ts < Date.parse('2026-12-15T01:00:00Z')));
  });
  withClock(sessionNow, () => {
    const two = server.buildAiHistoryComposite(members, history, 'full', 2, true, 'sox', null, 800);
    assert.deepStrictEqual(
      [...new Set(two.map((row) => row.dayKey))],
      ['2026-12-10', '2026-12-11']
    );
    assert.strictEqual(two[two.length - 1].time, '2026-12-11 19:00:00');
    closeTo(two[two.length - 1].close, 880);
  });
}

function composite(history, period, days, now, base = 1000) {
  const members = [{ symbol: 'AAA' }, { symbol: 'BBB' }];
  server.__setContexts({ sox: { store: {}, constituents: members } });
  return withClock(now, () =>
    server.buildAiHistoryComposite(members, history, period, days, true, 'sox', null, base)
  );
}

function testOtherPeriodsKeepTheirOwnClose() {
  const history = {
    AAA: bars([
      ['2026-12-10 04:05:00', 100],
      ['2026-12-10 09:29:00', 110],
      ['2026-12-10 10:00:00', 100],
      ['2026-12-10 15:59:00', 100],
      ['2026-12-10 16:01:00', 100],
      ['2026-12-10 19:59:00', 110],
      ['2026-12-10 22:00:00', 100],
      ['2026-12-11 02:00:00', 100],
      ['2026-12-11 04:05:00', 80],
      ['2026-12-11 09:29:00', 88],
      ['2026-12-11 10:00:00', 80],
      ['2026-12-11 15:59:00', 80],
      ['2026-12-11 16:01:00', 80],
      ['2026-12-11 19:59:00', 88],
      ['2026-12-11 22:00:00', 80],
      ['2026-12-12 02:00:00', 80],
      ['2026-12-14 04:05:00', 100],
      ['2026-12-14 09:29:00', 110],
      ['2026-12-14 10:00:00', 100],
      ['2026-12-14 15:59:00', 120],
      ['2026-12-14 16:01:00', 120],
      ['2026-12-14 19:59:00', 132],
      ['2026-12-14 22:00:00', 120],
      ['2026-12-14 23:31:00', 132]
    ]),
    BBB: bars([
      ['2026-12-10 04:05:00', 200],
      ['2026-12-10 09:29:00', 220],
      ['2026-12-10 10:00:00', 200],
      ['2026-12-10 15:59:00', 200],
      ['2026-12-10 16:01:00', 200],
      ['2026-12-10 19:59:00', 220],
      ['2026-12-10 22:00:00', 200],
      ['2026-12-11 02:00:00', 200],
      ['2026-12-11 04:05:00', 160],
      ['2026-12-11 09:29:00', 176],
      ['2026-12-11 10:00:00', 160],
      ['2026-12-11 15:59:00', 160],
      ['2026-12-11 16:01:00', 160],
      ['2026-12-11 19:59:00', 176],
      ['2026-12-11 22:00:00', 160],
      ['2026-12-12 02:00:00', 160],
      ['2026-12-14 04:05:00', 200],
      ['2026-12-14 09:29:00', 220],
      ['2026-12-14 10:00:00', 200],
      ['2026-12-14 15:59:00', 240],
      ['2026-12-14 16:01:00', 240],
      ['2026-12-14 19:59:00', 264],
      ['2026-12-14 22:00:00', 240],
      ['2026-12-14 23:31:00', 264]
    ])
  };
  const evening = Date.parse('2026-12-15T02:00:00Z'); // Monday 21:00 ET
  const afterClose = Date.parse('2026-12-14T22:00:00Z'); // Monday 17:00 ET
  const tuesdayMorning = Date.parse('2026-12-15T15:00:00Z'); // Tuesday 10:00 ET
  const duringRegular = Date.parse('2026-12-14T16:00:00Z'); // Monday 11:00 ET

  const pre2 = composite(history, 'pre', 2, evening);
  const pre5 = composite(history, 'pre', 5, evening);
  assert.ok(pre2.length > 0, 'pre multi-day is empty');
  assert.strictEqual(pre2[pre2.length - 1].time, '2026-12-14 09:29:00');
  assert.strictEqual(pre5[pre5.length - 1].time, pre2[pre2.length - 1].time);
  closeTo(pre5[pre5.length - 1].close, pre2[pre2.length - 1].close);
  assert.deepStrictEqual(
    [...new Set(pre2.map((row) => row.dayKey))],
    ['2026-12-11', '2026-12-14']
  );

  const regularEvening = composite(history, 'regular', 2, evening, 8886.08);
  const regularFive = composite(history, 'regular', 5, evening, 8886.08);
  assert.strictEqual(regularEvening[regularEvening.length - 1].time, '2026-12-14 15:59:00');
  closeTo(regularEvening[regularEvening.length - 1].close, 8886.08);
  closeTo(regularFive[regularFive.length - 1].close, regularEvening[regularEvening.length - 1].close);
  assert.ok(regularEvening.every((row) => !row.time.includes('19:')));

  const regularAfternoon = composite(history, 'regular', 2, afterClose, 8886.08);
  assert.strictEqual(regularAfternoon[regularAfternoon.length - 1].time, '2026-12-14 15:59:00');
  closeTo(regularAfternoon[regularAfternoon.length - 1].close, 8886.08);

  const regularLive = composite(history, 'regular', 2, duringRegular, 800);
  assert.strictEqual(regularLive[regularLive.length - 1].dayKey, '2026-12-11');
  assert.ok(!regularLive.some((row) => row.dayKey === '2026-12-14'));

  const post2 = composite(history, 'post', 2, evening);
  const post5 = composite(history, 'post', 5, evening);
  assert.ok(post2.length > 0, 'post multi-day is empty');
  assert.strictEqual(post2[post2.length - 1].time, '2026-12-14 19:59:00');
  closeTo(post5[post5.length - 1].close, post2[post2.length - 1].close);
  assert.ok(post2.every((row) => row.time >= '2026-12-11 16:00:00'));

  const overnight2 = composite(history, 'overnight', 2, tuesdayMorning);
  const overnight5 = composite(history, 'overnight', 5, tuesdayMorning);
  assert.ok(overnight2.length > 0, 'overnight multi-day is empty');
  assert.strictEqual(overnight2[overnight2.length - 1].time, '2026-12-14 23:31:00');
  closeTo(overnight5[overnight5.length - 1].close, overnight2[overnight2.length - 1].close);
  assert.ok(overnight2.every((row) => row.time < '2026-12-15'));
}

// 周二 00:58 夜盘还没收完。夜盘多日线要画到这一分钟，2/5 日右端同价；全天仍停在周一盘后。
function testOvernightMultiDayKeepsLiveSession() {
  const now = Date.parse('2026-12-15T05:58:00Z');
  const history = {
    AAA: bars([
      ['2026-12-14 02:00:00', 100],
      ['2026-12-14 03:59:00', 110],
      ['2026-12-14 15:59:00', 100],
      ['2026-12-14 16:00:00', 100],
      ['2026-12-14 19:58:00', 110],
      ['2026-12-14 22:00:00', 100],
      ['2026-12-15 00:58:00', 110],
      ['2026-12-15 02:00:00', 150]
    ]),
    BBB: bars([
      ['2026-12-14 02:00:00', 200],
      ['2026-12-14 03:59:00', 220],
      ['2026-12-14 15:59:00', 200],
      ['2026-12-14 16:00:00', 200],
      ['2026-12-14 19:58:00', 220],
      ['2026-12-14 22:00:00', 200],
      ['2026-12-15 00:58:00', 220],
      ['2026-12-15 02:00:00', 300]
    ])
  };
  const overnightEnds = [2, 3, 4, 5, 10].map((days) => {
    const rows = composite(history, 'overnight', days, now, 1000);
    assert.ok(rows.length > 0, `overnight ${days}d empty`);
    return rows[rows.length - 1];
  });
  for (const last of overnightEnds) {
    assert.strictEqual(last.time, '2026-12-15 00:58:00');
    closeTo(last.close, 1100);
  }
  assert.ok(
    composite(history, 'overnight', 2, now).every((row) => row.time !== '2026-12-15 02:00:00')
  );
  const full = composite(history, 'full', 2, now, 1000);
  assert.strictEqual(full[full.length - 1].time, '2026-12-14 19:58:00');
  closeTo(full[full.length - 1].close, 1100);
  closeTo(full.find((row) => row.time === '2026-12-14 16:00:00').close, 1000);
  assert.ok(full.every((row) => row.time < '2026-12-14 20:00:00' || row.dayKey !== '2026-12-15'));
  const regular = composite(history, 'regular', 2, now, 1000);
  assert.strictEqual(regular[regular.length - 1].time, '2026-12-14 15:59:00');
  closeTo(regular[regular.length - 1].close, 1000);
  assert.ok(regular.every((row) => !row.time.includes('19:58') && !row.time.includes('00:58')));
}

function testCanonicalSliceSharesRightEdge() {
  const rows = [];
  for (const day of ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14']) {
    rows.push({ dayKey: day, ts: Date.parse(`${day}T14:30:00Z`), close: 1000, time: `${day} 09:30:00` });
    rows.push({ dayKey: day, ts: Date.parse(`${day}T21:00:00Z`), close: 1100, time: `${day} 16:00:00` });
    rows.push({ dayKey: day, ts: Date.parse(`${day}T00:59:00Z`) + 86400000, close: 8932.11, time: `${day} 19:59:00` });
  }
  const canonical = {
    rows,
    price: 8932.11,
    preClose: 8886.08,
    source: '富途成分股历史合成 · 基准 8886.08 · 最近10个交易日',
    partial: true
  };
  const projected = [2, 3, 4, 5, 10].map((days) => server.projectMultiDayPayload(canonical, days));
  for (const payload of projected) {
    assert.strictEqual(payload.rows[payload.rows.length - 1].time, '2026-12-14 19:59:00');
    closeTo(payload.rows[payload.rows.length - 1].close, 8932.11);
    closeTo(payload.price, 8932.11);
    closeTo(payload.preClose, 8886.08);
    assert.strictEqual(payload.partial, false);
  }
  assert.strictEqual(server.sliceMultiDayRows(rows, 2).filter((row) => row.time.endsWith('19:59:00')).length, 2);
  const eastmoney = [
    { dayKey: '2026-12-14', ts: 1, close: 8886.08, time: '2026-12-14 16:00:00' }
  ];
  assert.notStrictEqual(projected[0].rows.at(-1).time, eastmoney[0].time);
}

function testMissingIndexBaseDoesNotScaleFrom1000() {
  const members = [{ symbol: 'AAA' }, { symbol: 'BBB' }];
  server.__setContexts({ sox: { store: {}, constituents: members } });
  const history = {
    AAA: bars([
      ['2026-12-14 16:00:00', 100],
      ['2026-12-14 19:59:00', 110]
    ]),
    BBB: bars([
      ['2026-12-14 16:00:00', 200],
      ['2026-12-14 19:59:00', 220]
    ])
  };
  const now = Date.parse('2026-12-15T02:40:00Z');
  const missing = withClock(now, () =>
    server.buildAiHistoryComposite(members, history, 'full', 10, true, 'sox', null, undefined)
  );
  assert.deepStrictEqual(missing, []);
  const anchored = withClock(now, () =>
    server.buildAiHistoryComposite(members, history, 'full', 10, true, 'sox', null, 8886.08)
  );
  closeTo(anchored[anchored.length - 1].close, 8886.08 * 1.1);
  closeTo(anchored.find((row) => row.time === '2026-12-14 16:00:00').close, 8886.08);
}

function testAiFullStopsOnCompletedUsDay() {
  const members = [
    { symbol: 'NVDA', sectorKey: 'compute' },
    { symbol: '02513.HK', sectorKey: 'compute' }
  ];
  server.__setContexts({
    ai: {
      store: { NVDA: { marketCap: 2 }, '02513.HK': { marketCap: 1 } },
      constituents: members
    },
    sox: { store: { NVDA: { marketCap: 2 } }, constituents: [{ symbol: 'NVDA' }] }
  });
  const history = {
    NVDA: bars([
      ['2026-12-11 16:00:00', 100],
      ['2026-12-11 19:59:00', 110],
      ['2026-12-14 16:00:00', 100],
      ['2026-12-14 19:59:00', 110]
    ]),
    '02513.HK': bars([
      ['2026-12-14 10:00:00', 20],
      ['2026-12-15 10:00:00', 30],
      ['2026-12-15 15:30:00', 40]
    ])
  };
  const clocks = {
    '21:30': [Date.parse('2026-12-15T02:30:00Z'), '2026-12-14 19:59:00', '2026-12-14'],
    '01:00': [Date.parse('2026-12-15T06:00:00Z'), '2026-12-14 19:59:00', '2026-12-14'],
    '03:15': [Date.parse('2026-12-15T08:15:00Z'), '2026-12-14 19:59:00', '2026-12-14'],
    '05:00': [Date.parse('2026-12-15T10:00:00Z'), '2026-12-14 19:59:00', '2026-12-14'],
    '12:00': [Date.parse('2026-12-15T17:00:00Z'), '2026-12-14 19:59:00', '2026-12-14'],
    'friday 22:00': [Date.parse('2026-12-12T03:00:00Z'), '2026-12-11 19:59:00', '2026-12-11']
  };
  for (const [label, [now, time, day]] of Object.entries(clocks)) {
    const ends = [2, 3, 5, 10].map((count) => {
      const rows = withClock(now, () =>
        server.buildAiHistoryComposite(members, history, 'full', count, true, 'ai', null, 1000)
      );
      assert.ok(rows.length > 0, `${label} ${count}d empty`);
      return rows[rows.length - 1];
    });
    for (const last of ends) {
      assert.strictEqual(last.time, time, label);
      assert.strictEqual(last.dayKey, day, label);
      closeTo(last.close, ends[0].close);
    }
    assert.ok(ends.every((last) => last.dayKey <= day), label);
    const sox = withClock(now, () =>
      server.buildAiHistoryComposite(
        [{ symbol: 'NVDA' }],
        { NVDA: history.NVDA },
        'full',
        2,
        true,
        'sox',
        null,
        8886.08
      )
    );
    assert.strictEqual(sox[sox.length - 1].time, time, `sox ${label}`);
    assert.strictEqual(sox[sox.length - 1].dayKey, day, `sox ${label}`);
  }
  const prepared = {
    NVDA: [
      {
        ts: Date.parse('2026-12-14T21:00:00Z'),
        close: 100,
        dayKey: '2026-12-14',
        time: '2026-12-14 16:00:00'
      },
      {
        ts: Date.parse('2026-12-15T00:59:00Z'),
        close: 110,
        dayKey: '2026-12-14',
        time: '2026-12-14 19:59:00'
      }
    ],
    '02513.HK': [
      {
        ts: Date.parse('2026-12-15T02:00:00Z'),
        close: 30,
        dayKey: '2026-12-15',
        time: '2026-12-15 10:00:00'
      }
    ]
  };
  const sector = withClock(Date.parse('2026-12-15T08:15:00Z'), () =>
    server.buildAiHistoryComposite(members, {}, 'full', 2, false, 'ai', prepared, 1000)
  );
  assert.strictEqual(sector[sector.length - 1].dayKey, '2026-12-14');
  assert.strictEqual(sector[sector.length - 1].time, '2026-12-14 19:59:00');
  assert.ok(sector.every((row) => row.dayKey <= '2026-12-14'));
}

function testProjectMultiDayPayloadStatsPerSlice() {
  const rows = [
    { dayKey: '2026-12-08', ts: 1, close: 10105.4, time: '2026-12-08 10:00:00' },
    { dayKey: '2026-12-09', ts: 2, close: 5000, time: '2026-12-09 10:00:00' },
    { dayKey: '2026-12-11', ts: 3, close: 9100, time: '2026-12-11 10:00:00' },
    { dayKey: '2026-12-14', ts: 4, close: 8886.08, time: '2026-12-14 16:00:00' },
    { dayKey: '2026-12-14', ts: 5, close: 9327.35, time: '2026-12-14 19:59:00' }
  ];
  const canonical = {
    index: 'sox',
    rows,
    price: 9327.35,
    preClose: 8886.08,
    rangeHigh: 10105.4,
    rangeLow: 5000,
    averagePrice: 8483.766,
    amplitude: 50,
    aiSectorSeries: [
      {
        key: 'compute',
        name: '算力',
        level: 10,
        changePct: 1,
        rows: [
          { dayKey: '2026-12-08', ts: 1, close: 1100 },
          { dayKey: '2026-12-14', ts: 5, close: 1050 }
        ]
      }
    ],
    source: '富途成分股历史合成 · 基准 8886.08 · 最近10个交易日'
  };
  const three = server.projectMultiDayPayload(canonical, 3);
  const threeCloses = three.rows.map((row) => row.close);
  closeTo(three.rangeHigh, Math.max(...threeCloses));
  closeTo(three.rangeLow, Math.min(...threeCloses));
  closeTo(three.rangeHigh, 9327.35);
  assert.ok(three.rangeHigh < 10105);
  closeTo(
    three.averagePrice,
    threeCloses.reduce((sum, value) => sum + value, 0) / threeCloses.length
  );
  closeTo(
    three.amplitude,
    ((three.rangeHigh - three.rangeLow) / three.rows[0].close) * 100
  );
  assert.strictEqual(three.rows[three.rows.length - 1].time, '2026-12-14 19:59:00');
  closeTo(three.price, 9327.35);
  closeTo(three.preClose, 8886.08);
  assert.deepStrictEqual(three.aiSectorSeries[0].rows.map((row) => row.dayKey), ['2026-12-14']);
  closeTo(three.aiSectorSeries[0].level, 1050);
  closeTo(three.aiSectorSeries[0].changePct, 5);

  const ten = server.projectMultiDayPayload({ ...canonical, index: 'ai' }, 10);
  closeTo(ten.rangeHigh, 10105.4);
  closeTo(ten.rangeLow, 5000);
  closeTo(ten.amplitude, ((10105.4 - 5000) / 1000) * 100);
  closeTo(ten.aiSectorSeries[0].level, 1050);
}

function testRepairKeepsPreviousClose() {
  const members = [{ symbol: 'NVDA' }];
  server.__setContexts({
    sox: { store: { NVDA: { marketCap: 1 } }, constituents: members }
  });
  server.__previousCloseCache.set('sox', {
    price: 8886.08,
    source: 'test',
    updatedAt: '2026-12-15T00:00:00Z'
  });
  const canonicalKey = 'sox:v5:full:canonical:2026-12-15';
  server.__multiDayCache.set(canonicalKey, {
    timestamp: Date.now(),
    payload: {
      rows: [{ dayKey: '2026-12-15', ts: 9, close: 1, time: '2026-12-15 03:00:00' }],
      partial: false,
      price: 1
    }
  });
  server.clearIndexCaches('sox');
  assert.strictEqual(server.__previousCloseCache.get('sox').price, 8886.08);
  assert.strictEqual(server.__multiDayCache.has(canonicalKey), false);
  const history = {
    NVDA: bars([
      ['2026-12-11 16:00:00', 100],
      ['2026-12-11 19:59:00', 108],
      ['2026-12-14 16:00:00', 100],
      ['2026-12-14 19:59:00', 110]
    ])
  };
  const now = Date.parse('2026-12-15T06:00:00Z');
  const full = withClock(now, () =>
    server.buildAiHistoryComposite(
      members,
      history,
      'full',
      10,
      true,
      'sox',
      null,
      server.__previousCloseCache.get('sox').price
    )
  );
  const payload = {
    index: 'sox',
    rows: full,
    price: full[full.length - 1].close,
    preClose: 8886.08,
    previousRegularClose: 8886.08,
    source: '富途成分股历史合成 · 基准 8886.08 · 最近10个交易日'
  };
  for (const days of [2, 3, 10]) {
    const projected = server.projectMultiDayPayload(payload, days);
    assert.strictEqual(projected.rows[projected.rows.length - 1].time, '2026-12-14 19:59:00');
    closeTo(projected.price, payload.price);
    closeTo(projected.preClose, 8886.08);
    closeTo(projected.rangeHigh, Math.max(...projected.rows.map((row) => row.close)));
  }
}

function testSelectMultiDayRowsDropsOpenSession() {
  const overnightNow = Date.parse('2026-12-15T03:40:00Z');
  const rows = [
    row(Date.parse('2026-12-10T15:00:00Z'), 10),
    row(Date.parse('2026-12-11T21:00:00Z'), 11),
    row(Date.parse('2026-12-15T00:58:00Z'), 14),
    row(Date.parse('2026-12-15T03:30:00Z'), 99)
  ];
  const selected = server.selectMultiDayRows(rows, 'full', 2, 'US', overnightNow);
  assert.deepStrictEqual(selected.dates, ['2026-12-11', '2026-12-14']);
  assert.strictEqual(selected.rows[selected.rows.length - 1].close, 14);
  assert.ok(selected.rows.every((point) => point.close !== 99));
  const duringSession = server.selectMultiDayRows(
    rows,
    'full',
    2,
    'US',
    Date.parse('2026-12-14T20:00:00Z')
  );
  assert.deepStrictEqual(duringSession.dates, ['2026-12-10', '2026-12-11']);
  assert.strictEqual(duringSession.rows[duringSession.rows.length - 1].close, 11);
  // 周五 22:00 已经没有夜盘，周五白天收盘要留在右端，21:00 之后的点仍去掉。
  const fridayNight = server.selectMultiDayRows(
    [
      row(Date.parse('2026-12-10T15:00:00Z'), 10),
      row(Date.parse('2026-12-12T00:58:00Z'), 11),
      row(Date.parse('2026-12-12T02:00:00Z'), 99)
    ],
    'full',
    2,
    'US',
    Date.parse('2026-12-12T03:00:00Z')
  );
  assert.deepStrictEqual(fridayNight.dates, ['2026-12-10', '2026-12-11']);
  assert.strictEqual(fridayNight.rows[fridayNight.rows.length - 1].close, 11);
}

testAssetCacheBustMatchesFiles();
testClosedDayReplaysLastSession();
testFullWindowStaysOnLastTradingDayAfterPostEnd();
testMergeKeepsEarlierPath();
testSeriesStartsLateIgnoresBaseline();
testRolloverArchivesWalkedMinutes();
testHistoricalBoundsUseWalkedMinutes();
testMultiDayMergeKeepsMissingDays();
testMultiDayRightCloseStaysOnPreviousDay();
testSelectMultiDayRowsDropsOpenSession();
testOtherPeriodsKeepTheirOwnClose();
testOvernightMultiDayKeepsLiveSession();
testCanonicalSliceSharesRightEdge();
testMissingIndexBaseDoesNotScaleFrom1000();
testProjectMultiDayPayloadStatsPerSlice();
testRepairKeepsPreviousClose();
testAiFullStopsOnCompletedUsDay();
testPreserveMinutePathKeepsWeightedLevel();
console.log('chart series merge tests passed');

function testPreserveMinutePathKeepsWeightedLevel() {
  const now = Date.parse('2026-12-10T12:20:00Z');
  const pre = server.sessionBounds('pre', now);
  const anchor = 9228.14;
  const points = [];
  for (let ts = pre.start + 60000; ts <= now - 60000; ts += 60000) {
    points.push({
      timestamp: ts,
      price: 102 + ((ts / 60000) % 5) * 0.02,
      changePct: 2
    });
  }
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(now);
      return new RealDate(...args);
    }
    static now() {
      return now;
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
    assert.ok(kept.length > 10, `kept ${kept.length}`);
    const keptLast = kept[kept.length - 1].close;
    assert.ok(Math.abs(keptLast / anchor - 1.02) < 0.002, `kept level ${keptLast}`);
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
