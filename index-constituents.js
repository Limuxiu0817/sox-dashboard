'use strict';

const fs = require('node:fs');
const { officialWeight, validatedWeights } = require('./index-weights');

const GIW_SOURCE = 'Nasdaq Global Index Watch';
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
  // A truncated tail of small NDX holdings may still sum to nearly 100%.
  // Without a feed count, require a complete sum for a shrinking list.
  const tolerance = declaredCount == null && rows.length < current?.length ? 0.001 : 0.1;
  const weights = validatedWeights(rows, rows, tolerance);
  if (!weights) {
    throw new Error('权重无效或合计偏离 100%');
  }
  return weights;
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
  return { rows, weights: validateRows(key, rows, current, counts[0]) };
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

function readHistory(entries, members, through) {
  const history = new Map();
  for (const [date, weights] of entries.slice(-24)) {
    if (!validDate(date) || date > through) continue;
    const rows = Object.entries(weights).map(([symbol, weight]) => ({ symbol, weight }));
    const valid = validatedWeights(rows, members);
    if (valid) history.set(date, valid);
  }
  return history;
}

// Upgrade the existing per-index weight file in place. The list and its SOD
// weights share a single rename, so a restart can never see half a rebalance.
function loadSnapshot(file, key, local, through) {
  if (!fs.existsSync(file)) return null;
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(saved)) return { history: readHistory(saved, local, through) };
  const { index, rows, tradeDate, updatedAt, count } = saved;
  if (!Object.hasOwn(limits, index) || (key && index !== key) ||
      !validDate(tradeDate) || tradeDate > through || typeof updatedAt !== 'string' ||
      !Number.isFinite(Date.parse(updatedAt)) || count !== rows?.length) {
    throw new Error('成分股快照元数据不合法');
  }
  const weights = validateRows(index, rows, null, count);
  const list = mergeConstituents(rows, local);
  const history = readHistory(saved.history, list, tradeDate);
  history.set(tradeDate, weights);
  return { list, history, tradeDate, updatedAt };
}

async function saveSnapshot(file, index, rows, tradeDate, updatedAt, weights) {
  const history = [...weights].filter(([date]) => date < tradeDate).slice(-23);
  const snapshot = { index, tradeDate, updatedAt, count: rows.length, rows, history };
  const temp = file + '.' + process.pid + '.tmp';
  try {
    await fs.promises.writeFile(temp, JSON.stringify(snapshot));
    await fs.promises.rename(temp, file);
  } catch (err) {
    await fs.promises.unlink(temp).catch(() => {});
    throw err;
  }
}

module.exports = { GIW_SOURCE, parseGiw, mergeConstituents, loadSnapshot, saveSnapshot };
