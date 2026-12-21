'use strict';

const fs = require('node:fs');
const { officialWeight, validatedWeights } = require('./index-weights');

const GIW_SOURCE = 'Nasdaq GIW 官方名单';
const GIW_WEIGHT_SOURCE = 'Nasdaq GIW 官方权重';
const limits = {
  sox: { min: 25, max: 35, minOverlap: 20 },
  ndx: { min: 95, max: 108, minOverlap: 70 }
};

function validateRows(key, rows, current, declaredCount) {
  const { min, max, minOverlap } = limits[key];
  if (!Array.isArray(rows) || rows.length < min || rows.length > max ||
      (declaredCount != null && Number(declaredCount) !== rows.length)) {
    throw new Error(`成分数量异常或响应不完整（${rows?.length ?? 0}）`);
  }
  const symbols = new Set();
  for (const row of rows) {
    const symbol = row?.symbol;
    if (typeof symbol !== 'string' || !/^[A-Z]{1,6}(?:[.-][A-Z])?$/.test(symbol) ||
        symbols.has(symbol) || typeof row.name !== 'string' || !row.name.trim() ||
        row.name.length > 256) {
      throw new Error('成分代码重复、非法或公司名缺失');
    }
    symbols.add(symbol);
  }
  if (current && current.filter(m => symbols.has(m.symbol)).length < minOverlap) {
    throw new Error('与现有成分股重合度过低');
  }
  // A small missing tail can still pass the range and overlap checks.
  if (declaredCount == null && rows.length < current?.length) {
    throw new Error('GIW 名单缩短且未提供总条数');
  }
}

function parseGiw(key, payload, current, tradeDate) {
  const data = payload?.aaData;
  const reportedDate = payload?.TradeDate ?? payload?.tradeDate;
  if (tradeDate && /^\d{4}-\d{2}-\d{2}/.test(reportedDate) && reportedDate.slice(0, 10) !== tradeDate) {
    throw new Error('GIW 交易日不匹配');
  }
  if (payload?.error || payload?.sError || !Array.isArray(data) || !data.length || data.length > limits[key].max) {
    throw new Error('GIW 未返回完整名单');
  }
  const counts = [payload.iTotalRecords, payload.iTotalDisplayRecords, payload.recordsTotal]
    .filter(value => value != null);
  if (counts.some(value => Number(value) !== data.length)) throw new Error('GIW 响应截断');
  const rows = data.map(row => ({
    symbol: typeof row?.Symbol === 'string' ? row.Symbol.trim().toUpperCase() : '',
    name: typeof row?.Name === 'string' ? row.Name.trim().replace(/\s+/g, ' ') : '',
    weight: officialWeight(row || {})
  }));
  validateRows(key, rows, current, counts[0]);
  return {
    rows: rows.map(({ symbol, name }) => ({ symbol, name })),
    weights: validatedWeights(rows, rows, 0.1)
  };
}

// Only display metadata comes from the local list. Never copy a cached weight
// onto a constituent where it could override the dated fallback calculation.
function mergeConstituents(rows, local) {
  const bySymbol = new Map(local.map(item => [item.symbol, item]));
  return rows.map(({ symbol, name }) => {
    const item = bySymbol.get(symbol);
    return {
      code: symbol, futuCode: 'US.' + symbol, market: 'US', public: true,
      ...(item || { category: '新增成分' }),
      symbol, name: item?.name || item?.cnName || name, enName: name
    };
  });
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}

// The map key is the first session using a basket. The ETF holdings date
// can precede it, especially when new members enter at the open.
function readSelection(rows, members, date, meta) {
  const { weightDate = date, weightSource = GIW_WEIGHT_SOURCE } = meta;
  const weights = validatedWeights(rows, members, 0.1, { allowEqual: weightSource !== GIW_WEIGHT_SOURCE });
  if (!weights || !validDate(weightDate) || weightDate > date ||
      typeof weightSource !== 'string' || !weightSource.trim()) return null;
  return { weights, weightDate, weightSource };
}

function readHistory(entries, members, through) {
  const history = new Map();
  if (!Array.isArray(entries)) return history;
  for (const entry of entries.slice(-24)) {
    if (!Array.isArray(entry)) continue;
    const [date, weights, meta] = entry;
    if (!validDate(date) || date > through) continue;
    const rows = Object.entries(weights || {}).map(([symbol, weight]) => ({ symbol, weight }));
    const selection = readSelection(rows, members, date, meta || {});
    if (selection) history.set(date, selection);
  }
  return history;
}

function loadSnapshot(file, key, local, through) {
  if (!fs.existsSync(file)) return null;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(saved)) return { history: readHistory(saved, local, through) };
  const { index, rows, tradeDate, updatedAt, count, weightEffectiveDate = tradeDate } = saved;
  if (!Object.hasOwn(limits, index) || (key && index !== key) || !Array.isArray(rows) || count !== rows.length) {
    throw new Error('成分股快照元数据不合法');
  }
  // A cold start may have fetched ETF weights while only the local list was available.
  let list;
  if (tradeDate !== null) {
    if (!validDate(tradeDate) || tradeDate > through || typeof updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(updatedAt))) {
      throw new Error('成分股快照日期不合法');
    }
    validateRows(index, rows, local, count);
    list = mergeConstituents(rows, local);
  }
  const members = list || local;
  const history = readHistory(saved.history, members, through);
  if (validDate(weightEffectiveDate) && weightEffectiveDate <= through) {
    const selection = readSelection(rows, members, weightEffectiveDate, saved);
    if (selection) history.set(weightEffectiveDate, selection);
  }
  return { list, history, tradeDate, updatedAt };
}

async function saveSnapshot(file, index, rows, tradeDate, updatedAt, selections) {
  const entries = [...selections].sort(([a], [b]) => a.localeCompare(b));
  const [weightEffectiveDate, latest] = entries.pop() || [null, null];
  const history = entries.slice(-23).map(([date, { weights, ...meta }]) => [date, weights, meta]);
  // Preserve PR #27's rows and history. A list-only snapshot has no row weights.
  const snapshot = {
    index, tradeDate, updatedAt, count: rows.length, history, weightEffectiveDate,
    weightDate: latest?.weightDate ?? null, weightSource: latest?.weightSource ?? null,
    rows: rows.map(({ symbol, name, enName }) => ({ symbol, name: enName || name, weight: latest?.weights[symbol] }))
  };
  const temp = file + '.' + process.pid + '.tmp';
  try {
    await fs.promises.writeFile(temp, JSON.stringify(snapshot));
    await fs.promises.rename(temp, file);
  } catch (err) {
    await fs.promises.unlink(temp).catch(() => {});
    throw err;
  }
}

module.exports = { GIW_SOURCE, GIW_WEIGHT_SOURCE, parseGiw, mergeConstituents, loadSnapshot, saveSnapshot };
