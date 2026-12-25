#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function rssMb() {
  return process.memoryUsage().rss / 1048576;
}

function generateSnapshot(filePath) {
  const indexes = {
    // Startup prunes inactive tickers. Exercise the full resident market data.
    sox: require('../constituents.json').map(item => item.symbol),
    ndx: require('../ndx_constituents.json').map(item => item.symbol),
    top10: Array.from({ length: 15 }, (_, i) => `T${String(i).padStart(2, '0')}`),
    ai: Array.from({ length: 30 }, (_, i) => `A${String(i).padStart(2, '0')}`)
  };
  const end = Date.parse('2026-12-18T00:00:00Z');
  const dates = Array.from({ length: 14 }, (_, i) =>
    new Date(end - (13 - i) * 86400000).toISOString().slice(0, 10)
  );
  const periodN = { overnight: 480, pre: 330, regular: 390, post: 240 };
  const starts = { overnight: 0, pre: 8 * 3600, regular: 14 * 3600 + 1800, post: 21 * 3600 };

  function sessionPoints(day, period, n, base) {
    const dayTs = Date.parse(`${day}T00:00:00Z`) + starts[period] * 1000;
    const points = [];
    for (let i = 0; i < n; i += 1) {
      const ts = dayTs + i * 60000;
      const price = Math.round((base + (i % 17) * 0.01) * 1000) / 1000;
      points.push({
        timestamp: ts,
        time: new Date(ts).toISOString(),
        price,
        changePct: Math.round(((price / base) - 1) * 10000) / 100
      });
    }
    return points;
  }

  const payload = { version: 2, updatedAt: '2026-12-18T21:00:00.000Z', indexes: {} };
  for (const [indexKey, symbols] of Object.entries(indexes)) {
    payload.indexes[indexKey] = {};
    symbols.forEach((symbol, si) => {
      const base = 50 + si;
      const history = {};
      for (const day of dates.slice(0, -1)) {
        history[day] = Object.fromEntries(
          Object.entries(periodN).map(([period, n]) => [period, sessionPoints(day, period, n, base)])
        );
      }
      payload.indexes[indexKey][symbol] = {
        tradeDate: dates[dates.length - 1],
        minutes: Object.fromEntries(
          Object.entries(periodN).map(([period, n]) => [
            period,
            sessionPoints(dates[dates.length - 1], period, n, base)
          ])
        ),
        minuteHistory: history
      };
    });
  }
  fs.writeFileSync(filePath, zlib.gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 }));
  return fs.statSync(filePath).size;
}

function syntheticHistory(symbols, days = 12) {
  const rows = {};
  const end = Date.parse('2026-12-18T14:30:00Z');
  for (const symbol of symbols) {
    const series = [];
    for (let dayIndex = 0; dayIndex < days; dayIndex += 1) {
      const dayTs = end - (days - 1 - dayIndex) * 86400000;
      const day = new Date(dayTs).getUTCDate();
      for (let minute = 0; minute < 390; minute += 1) {
        const ts = dayTs + minute * 60000;
        const close = 100 + (minute % 11) * 0.05;
        const minuteOfDay = 9 * 60 + 30 + minute;
        const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
        const mm = String(minuteOfDay % 60).padStart(2, '0');
        series.push({
          time: `2026-12-${String(day).padStart(2, '0')} ${hh}:${mm}:00`,
          ts,
          open: close,
          high: close,
          low: close,
          close,
          volume: 1000
        });
      }
    }
    rows[symbol] = series;
  }
  return rows;
}

async function runChild() {
  process.env.SOX_SKIP_LISTEN = '1';
  // Fixture dates end on 2026-12-18; freeze the clock so the budget check
  // does not depend on the calendar day the benchmark is run.
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-19T15:00:00Z');
  const snapshotFile = process.env.MINUTE_SNAPSHOT_FILE;
  let peak = rssMb();
  const timer = setInterval(() => {
    peak = Math.max(peak, rssMb());
  }, 20);
  const server = require(path.join(ROOT, 'server'));
  const loadStart = rssMb();
  await server.loadMinuteSnapshots();
  server.initContexts();
  const afterLoad = rssMb();

  const members = {
    sox: [{ symbol: 'S00' }, { symbol: 'S01' }, { symbol: 'S02' }],
    ndx: [{ symbol: 'N000' }, { symbol: 'N001' }, { symbol: 'N002' }],
    ai: [{ symbol: 'NVDA' }, { symbol: 'AMD' }, { symbol: 'AVGO' }]
  };
  const history = {
    sox: syntheticHistory(members.sox.map((item) => item.symbol)),
    ndx: syntheticHistory(members.ndx.map((item) => item.symbol)),
    ai: syntheticHistory(['NVDA', 'AMD', 'AVGO'])
  };
  for (const indexKey of ['sox', 'ndx', 'ai']) {
    const rows = server.buildAiHistoryComposite(
      members[indexKey],
      history[indexKey],
      'full',
      10,
      true,
      indexKey,
      null,
      indexKey === 'ai' ? 1000 : 20000
    );
    if (!rows.length) {
      throw new Error(`${indexKey} multi-day composite returned no rows`);
    }
  }
  // Keep both expanded baskets resident alongside the streamed snapshot.
  const baskets = {};
  const end = Date.parse('2026-12-19T01:00:00Z');
  Date.now = () => end;
  for (const index of ['sox', 'ndx']) {
    const members = Array.from({ length: 12 }, (_, i) => ({ symbol: 'M' + i }));
    const rows = {};
    for (const { symbol } of members) {
      rows[symbol] = Array.from({ length: 18000 }, (_, i) => ({
        ts: end - (18000 - i) * 60000, close: 100 + i % 5 / 100
      }));
    }
    baskets[index] = { members, rows };
    server.__historyCache.set(index, baskets[index]);
    const curve = server.calibratedIndexRows(index, baskets[index], 'full', 10,
      { '2026-12-18': 10000 });
    if (curve.length < 10000) throw new Error('incomplete calibrated benchmark');
  }
  Date.now = realNow;
  peak = Math.max(peak, rssMb(), process.resourceUsage().maxRSS / 1024);
  if (peak >= 650) throw new Error('RSS exceeded budget: ' + peak);
  clearInterval(timer);
  const result = {
    snapshotFile,
    compressedBytes: fs.statSync(snapshotFile).size,
    loadStartRssMb: Number(loadStart.toFixed(1)),
    afterLoadRssMb: Number(afterLoad.toFixed(1)),
    afterBuildRssMb: Number(rssMb().toFixed(1)),
    peakRssMb: Number(peak.toFixed(1))
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

function runParent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sox-mem-bench-'));
  const snapshotFile = path.join(dir, 'minute_snapshots.json.gz');
  const compressedBytes = generateSnapshot(snapshotFile);
  const child = spawnSync(process.execPath, [__filename, '--child'], {
    env: {
      ...process.env,
      SOX_SKIP_LISTEN: '1',
      MINUTE_SNAPSHOT_FILE: snapshotFile
    },
    encoding: 'utf8'
  });
  fs.rmSync(dir, { recursive: true, force: true });
  if (child.status !== 0) {
    process.stderr.write(child.stderr || child.stdout || 'benchmark child failed\n');
    process.exit(child.status || 1);
  }
  const result = JSON.parse(child.stdout.trim().split('\n').pop());
  result.generatedCompressedBytes = compressedBytes;
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv.includes('--child')) {
  runChild().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runParent();
}
