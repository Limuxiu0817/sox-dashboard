'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HTTP_TIMEOUT_MS = 2200;
// Ten complete sessions, their preceding close, and one extra for a still-open full day.
const REQUIRED_DATES = 12;

async function getJson(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
  });
  if (response.ok === false) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function yahooDaily(symbol, etDateString) {
  const json = await getJson('https://query1.finance.yahoo.com/v8/finance/chart/%5E' +
    symbol + '?range=3mo&interval=1d');
  const chart = json.chart.result[0];
  if (chart.meta?.symbol && chart.meta.symbol !== '^' + symbol) return [];
  const prices = chart.indicators.quote[0].close;
  return chart.timestamp.flatMap((seconds, i) =>
    Number.isFinite(seconds) && seconds > 0 && seconds < 1e11
      ? [{ date: etDateString(seconds * 1000), close: prices[i] }] : []);
}

async function nasdaqDaily(symbol, start, end) {
  const { data } = await getJson('https://api.nasdaq.com/api/quote/' + symbol +
    '/historical?assetclass=index&limit=100&fromdate=' + start + '&todate=' + end);
  if (data.symbol && data.symbol !== symbol) return [];
  return data.tradesTable.rows.flatMap(row => {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(row?.date);
    if (!match) return [];
    const [, month, day, year] = match;
    return [{
      date: [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-'),
      close: String(row.close ?? row.closeLast).replace(/^\$/, '').replaceAll(',', '')
    }];
  });
}

// dates contains only completed US trading days, newest first. Check the whole
// batch before merging so a bad value cannot become the reference for the next.
function validatedCloses(index, dates, rows, known = {}) {
  const prices = {};
  const allowed = new Set(dates);
  for (const row of rows) {
    if (!allowed.has(row?.date)) continue;
    const value = row.close;
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) continue;
    const close = Number(value);
    if (!(close >= 500 && close <= 200000)) continue;
    if (known[row.date] && Math.abs(close / known[row.date] - 1) > 0.02) continue;
    prices[row.date] = close;
  }
  const valid = {};
  const limit = index === 'ndx' ? 0.085 : 0.15;
  for (const [i, date] of dates.entries()) {
    const close = prices[date];
    if (!close) continue;
    const adjacent = [dates[i - 1], dates[i + 1]];
    let neighbors = adjacent.map(key => known[key]).filter(Boolean);
    if (!neighbors.length) neighbors = adjacent.map(key => prices[key]).filter(Boolean);
    if (!neighbors.length || neighbors.some(p => Math.abs(close / p - 1) <= limit)) {
      valid[date] = close;
    }
  }
  return valid;
}

function createDailyCloses({ file, recentDates, etDateString, openD, onChange }) {
  const cache = new Map();
  function load() {
    if (!file || !fs.existsSync(file)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      const dates = recentDates();
      for (const index of ['sox', 'ndx']) {
        const rows = Object.entries(saved[index] || {}).map(([date, close]) => ({ date, close }));
        const closes = validatedCloses(index, dates, rows);
        if (Object.keys(closes).length) cache.set(index, { closes });
      }
    } catch (err) {
      console.error('读取指数日收盘价失败。', err.message);
    }
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const payload = Object.fromEntries([...cache].map(([index, entry]) => [index, entry.closes]));
      fs.writeFileSync(file + '.tmp', JSON.stringify(payload));
      fs.renameSync(file + '.tmp', file);
    } catch (err) {
      console.error('保存指数日收盘价失败。', err.message);
    }
  }

  async function get(index) {
    if (index !== 'sox' && index !== 'ndx') return {};
    const dates = recentDates();
    const today = dates[0];
    const cached = cache.get(index);
    if (cached?.day === today) {
      if (cached.task) return cached.task;
      if (Date.now() < cached.expires) return cached.closes;
    }
    const closes = {};
    for (const date of dates) {
      if (cached?.closes[date]) closes[date] = cached.closes[date];
    }
    const entry = { day: today, closes: { ...closes } };
    cache.set(index, entry);
    const required = dates.slice(0, REQUIRED_DATES);
    const complete = () => required.every(date => closes[date]);
    // A restart with a complete disk cache needs no network round trip.
    if (complete() && !cached?.day) {
      entry.expires = Date.now() + 1800000;
      return closes;
    }
    const symbol = index.toUpperCase();
    const start = dates.at(-1);
    entry.task = (async () => {
      const providers = [
        () => openD('.' + symbol, start, today),
        () => yahooDaily(symbol, etDateString),
        () => nasdaqDaily(symbol, start, today)
      ];
      for (const [priority, provider] of providers.entries()) {
        try {
          const batch = validatedCloses(index, dates, await provider(), closes);
          // OpenD may correct a preliminary close. Other feeds only fill gaps.
          for (const [date, close] of Object.entries(batch)) {
            if (priority === 0 || !closes[date]) closes[date] = close;
          }
        } catch {
          // Keep verified closes across partial responses, timeouts and restarts.
        }
        if (complete()) break;
      }
      if (cache.get(index) === entry) {
        entry.closes = closes;
        entry.expires = Date.now() + (complete() ? 1800000 : 60000);
        if (Object.keys(closes).some(date => cached?.closes[date] !== closes[date])) {
          save();
          onChange(index);
        }
      }
      return closes;
    })().finally(() => { delete entry.task; });
    return entry.task;
  }

  return { cache, load, get };
}

module.exports = { createDailyCloses };
