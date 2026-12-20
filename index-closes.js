'use strict';

const fs = require('node:fs');
const path = require('node:path');

const WARN_INTERVAL_MS = 5 * 60000;
// Ten complete sessions, their preceding close, and one extra for a still-open full day.
const REQUIRED_DATES = 12;

async function requestDaily(url, { timeout = 2200, headers, ...options } = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeout)
  });
  if (response.ok === false) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function giwDaily(symbol, dates) {
  const response = await requestDaily('https://indexes.nasdaqomx.com/Index/HistoryChartData', {
    method: 'POST',
    timeout: 3500,
    headers: {
      Referer: 'https://indexes.nasdaqomx.com/Index/History/' + symbol,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      id: symbol,
      startDate: dates.at(-1) + 'T00:00:00.000',
      endDate: dates[0] + 'T00:00:00.000'
    }).toString()
  });
  const points = await response.json();
  if (!Array.isArray(points)) throw new Error('历史数据格式异常');
  // GIW labels the trading date at UTC midnight. Converting x to ET loses a day.
  const midnight = new Map(dates.map(date => [Date.parse(date + 'T00:00:00Z'), date]));
  return points.map(point => ({ date: midnight.get(point?.x), close: point?.y }));
}

async function eastmoneyDaily(secid) {
  const response = await requestDaily('https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' +
    encodeURIComponent(secid) + '&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55&klt=101&fqt=0&end=20500101&lmt=30', {
    timeout: 2500,
    headers: { Referer: 'https://quote.eastmoney.com/' }
  });
  const { data } = await response.json();
  if (!Array.isArray(data?.klines)) throw new Error('没有日 K 数据');
  const [market, code] = secid.split('.');
  if ((data.code != null && data.code !== code) ||
      (data.market != null && String(data.market) !== market)) throw new Error('指数代码不匹配');
  return data.klines.flatMap(line => {
    if (typeof line !== 'string') return [];
    const fields = line.split(',');
    return fields.length >= 5 ? [{ date: fields[0], close: fields[2] }] : [];
  });
}

async function sinaDaily(symbol) {
  const response = await requestDaily(
    'https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20x=/US_MinKService.getDailyK?symbol=.' + symbol,
    { headers: { Referer: 'https://finance.sina.com.cn' } }
  );
  const match = (await response.text()).match(/var\s+x\s*=\s*\(?\s*(\[[\s\S]*\])\s*\)?\s*;?\s*$/);
  if (!match) throw new Error('日 K 返回格式异常');
  return JSON.parse(match[1]).map(row => ({ date: row?.d ?? row?.date, close: row?.c ?? row?.close }));
}

async function yahooDaily(symbol, etDateString) {
  const response = await requestDaily('https://query1.finance.yahoo.com/v8/finance/chart/%5E' +
    symbol + '?range=3mo&interval=1d');
  const json = await response.json();
  const chart = json.chart?.result?.[0];
  if (!chart) throw new Error(json.chart?.error?.description || '没有日 K 数据');
  if (chart.meta?.symbol && chart.meta.symbol !== '^' + symbol) throw new Error('指数代码不匹配');
  const prices = chart.indicators.quote[0].close;
  return chart.timestamp.flatMap((seconds, i) =>
    Number.isFinite(seconds) && seconds > 0 && seconds < 1e11
      ? [{ date: etDateString(seconds * 1000), close: prices[i] }] : []);
}

async function nasdaqDaily(symbol, start, end) {
  const response = await requestDaily('https://api.nasdaq.com/api/quote/' + symbol +
    '/historical?assetclass=index&limit=100&fromdate=' + start + '&todate=' + end);
  const { data } = await response.json();
  if (!Array.isArray(data?.tradesTable?.rows)) throw new Error('没有日 K 数据');
  if (data.symbol && data.symbol !== symbol) throw new Error('指数代码不匹配');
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

function createDailyCloses({ file, recentDates, etDateString, secids, onChange }) {
  const cache = new Map();
  const warnAfter = new Map();
  function warn(symbol, source, reason) {
    const key = symbol + ':' + source;
    const now = Date.now();
    if (now < (warnAfter.get(key) ?? 0)) return;
    warnAfter.set(key, now + WARN_INTERVAL_MS);
    console.warn(`[指数日收盘价] ${symbol} ${source} ${String(reason).replace(/\s+/g, ' ').slice(0, 140)}`);
  }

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
    entry.task = (async () => {
      const providers = [
        ['Nasdaq GIW', () => giwDaily(symbol, dates)],
        ['东方财富', () => eastmoneyDaily(secids[index])],
        ['新浪', () => sinaDaily(symbol)],
        ['Yahoo', () => yahooDaily(symbol, etDateString)],
        ['Nasdaq API', () => nasdaqDaily(symbol, dates.at(-1), today)]
      ];
      let anyValid = false;
      for (const [priority, [source, provider]] of providers.entries()) {
        try {
          const batch = validatedCloses(index, dates, await provider(), closes);
          if (!Object.keys(batch).length) throw new Error('没有有效的已收盘交易日数据');
          anyValid = true;
          // GIW may correct a preliminary close. Other feeds only fill gaps.
          for (const [date, close] of Object.entries(batch)) {
            if (priority === 0 || !closes[date]) closes[date] = close;
          }
          // A stale HTTP 200 can contain weeks of history but omit the latest close.
          const gap = required.find(date => !closes[date]);
          if (gap) warn(symbol, source, `缺少 ${gap} 有效收盘价`);
        } catch (err) {
          warn(symbol, source, err?.cause?.code || err?.message || err);
        }
        if (complete()) break;
      }
      if (!complete()) {
        const missing = required.filter(date => !closes[date]);
        warn(symbol, '汇总', (anyValid ? '补齐失败' : '全部来源失败') +
          `，缺 ${missing.length} 日，最近缺失 ${missing[0]}`);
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
