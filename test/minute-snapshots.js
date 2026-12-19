process.env.SOX_SKIP_LISTEN = '1';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const server = require('../server');

function point(ts, price, extra = {}) {
  return {
    timestamp: ts,
    time: new Date(ts).toISOString(),
    price,
    changePct: 0,
    ...extra
  };
}

function testCompactMinuteSeriesCoalescesAndDropsInvalid() {
  const series = server.compactMinuteSeries(
    [
      point(1_000, 10),
      point(1_500, 11),
      { timestamp: 'bad', price: 12 },
      point(61_000, 13)
    ],
    'regular'
  );
  assert.strictEqual(series.length, 2);
  assert.strictEqual(series[0].price, 11);
  assert.strictEqual(series[1].price, 13);
  assert.strictEqual(series[0].time, undefined);
}

function testPruneMinuteHistoryKeepsWindow() {
  const now = Date.parse('2026-12-19T00:00:00Z');
  const history = {};
  for (let day = 1; day <= 16; day += 1) {
    const tradeDate = `2026-12-${String(day).padStart(2, '0')}`;
    history[tradeDate] = {
      regular: [point(Date.parse(`${tradeDate}T15:00:00Z`), 100 + day)]
    };
  }
  const pruned = server.pruneMinuteHistory(history, 12, now);
  const dates = Object.keys(pruned).sort();
  assert.deepStrictEqual(dates, [
    '2026-12-05',
    '2026-12-06',
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13',
    '2026-12-14',
    '2026-12-15',
    '2026-12-16'
  ]);
  const packed = pruned['2026-12-16'].regular;
  assert.strictEqual(Array.isArray(packed), false);
  assert.strictEqual(server.unpackMinuteSeries(packed)[0].price, 116);
}

async function testStreamingLoadPrunesAndKeepsFormat() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sox-minute-'));
  const file = path.join(dir, 'minute_snapshots.json.gz');
  const payload = {
    version: 2,
    updatedAt: '2026-12-18T21:00:00.000Z',
    indexes: {
      sox: {
        NVDA: {
          tradeDate: '2026-12-18',
          minutes: {
            regular: [point(Date.parse('2026-12-18T15:00:00Z'), 140)]
          },
          minuteHistory: {
            '2026-11-01': { regular: [point(Date.parse('2026-11-01T15:00:00Z'), 100)] },
            '2026-12-17': { regular: [point(Date.parse('2026-12-17T15:00:00Z'), 139)] }
          }
        }
      }
    }
  };
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(payload))));
  const indexes = await server.readMinuteSnapshotStreaming(file, Date.parse('2026-12-19T00:00:00Z'));
  const entry = indexes.sox.NVDA;
  assert.strictEqual(entry.tradeDate, '2026-12-18');
  assert.strictEqual(server.unpackMinuteSeries(entry.minutes.regular)[0].price, 140);
  assert.deepStrictEqual(Object.keys(entry.minuteHistory), ['2026-12-17']);
  fs.rmSync(dir, { recursive: true, force: true });
}

function testEmptyHistoryIsNotUsable() {
  assert.strictEqual(server.historyMapHasRows({ NVDA: [], AMD: [] }), false);
  assert.strictEqual(server.historyMapHasRows({ NVDA: [{ close: 1 }] }), true);
}

async function testCanonicalEmptyResultIsNotCached() {
  server.__multiDayCache.clear();
  server.__historyCache.clear();
  server.__previousCloseCache.set('ndx', {
    price: 21000,
    source: 'test',
    updatedAt: new Date().toISOString()
  });
  server.__setContexts({
    ndx: {
      constituents: [{ symbol: 'AAPL', name: '苹果' }],
      store: { AAPL: { symbol: 'AAPL', marketCap: 1, prevClose: 100 } }
    }
  });
  const payload = await server.getCanonicalMultiDayPayload('ndx', 'full');
  assert.strictEqual(payload, null);
  assert.strictEqual(server.__multiDayCache.size, 0);
  assert.strictEqual(
    [...server.__historyCache.values()].some((entry) => !server.historyMapHasRows(entry.rows)),
    false
  );
}

async function main() {
  testCompactMinuteSeriesCoalescesAndDropsInvalid();
  testPruneMinuteHistoryKeepsWindow();
  await testStreamingLoadPrunesAndKeepsFormat();
  testEmptyHistoryIsNotUsable();
  await testCanonicalEmptyResultIsNotCached();
  console.log('minute snapshot tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
