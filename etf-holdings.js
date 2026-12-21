'use strict';

const funds = {
  sox: { ticker: 'SOXQ', path: 'invesco-phlx-semiconductor-etf' },
  ndx: { ticker: 'QQQ', path: 'invesco-qqq-trust' }
};
const months = 'January February March April May June July August September October November December'
  .toLowerCase().split(' ');

function holdingsDate(html) {
  const match = /Etf holdings as of\s*<span\b[^>]*>\s*([a-z]+)\s+(\d{1,2}),\s*(\d{4})\s*<\/span>/i.exec(html);
  if (!match) throw new Error('未找到 ETF 持仓日期');
  const [, month, day, year] = match;
  const number = months.indexOf(month.toLowerCase()) + 1;
  const date = [year, String(number).padStart(2, '0'), day.padStart(2, '0')].join('-');
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('ETF 持仓日期无效');
  }
  return { date, offset: match.index + match[0].length };
}

function cellText(cell) {
  return cell.replace(/<[^>]*>/g, '').trim();
}

function parseHoldings(html, members) {
  html = html.replace(/&nbsp;/gi, ' ');
  const { date, offset } = holdingsDate(html);
  const table = /<table\b[^>]*>([\s\S]*?)<\/table>/i.exec(html.slice(offset))?.[1];
  if (!table || /<table\b/i.test(table)) throw new Error('ETF 持仓表缺失或截断');

  const symbols = new Set(members.map(m => m.symbol));
  const percentages = new Map();
  const rows = table.split(/<tr\b[^>]*>/i).slice(1);
  for (const row of rows) {
    const end = row.search(/<\/tr>/i);
    if (end < 0) throw new Error('ETF 持仓行截断');
    const body = row.slice(0, end);
    if (!/<td\b/i.test(body)) continue;
    const cells = body.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
    if (cells.length < 3 || cells.length !== body.match(/<td\b/gi).length) {
      throw new Error('ETF 持仓列不完整');
    }
    const symbol = cellText(cells[2]).toUpperCase();
    if (!symbols.has(symbol)) continue; // Cash and securities outside the current GIW list.
    const precise = /\baria-valuenow\s*=\s*["']\s*(\d+(?:\.\d+)?)\s*["']/i.exec(cells[0]);
    const value = Number(precise?.[1] ?? /^(\d+(?:\.\d+)?)\s*%$/.exec(cellText(cells[0]))?.[1]);
    if (percentages.has(symbol) || !Number.isFinite(value) || value <= 0 || value > 100) {
      throw new Error(`ETF 持仓权重无效或重复（${symbol}）`);
    }
    percentages.set(symbol, value);
  }
  const total = [...percentages.values()].reduce((sum, value) => sum + value, 0);
  if (percentages.size < members.length * 0.85 || total < 80 - 1e-9 || total > 105 + 1e-9) {
    throw new Error(`ETF 持仓匹配 ${percentages.size}/${members.length}，合计 ${total.toFixed(2)}%`);
  }
  return { date, percentages, total };
}

function etfWeights(key, html, members, store = {}) {
  const { date, percentages, total } = parseHoldings(html, members);
  const missing = members.filter(m => !percentages.has(m.symbol));
  if (missing.length) {
    // Allocate only the unmatched share. Rounded totals can leave no residual.
    const budget = total < 100 - 1e-9 ? 100 - total : 0.01 * missing.length;
    const caps = missing.map(({ symbol }) => Number(store[symbol]?.marketCap));
    const known = caps.filter(cap => Number.isFinite(cap) && cap > 0);
    const average = known.length ? known.reduce((a, b) => a + b) / known.length : 1;
    for (const [i, { symbol }] of missing.entries()) {
      const cap = Number.isFinite(caps[i]) && caps[i] > 0 ? caps[i] : average;
      percentages.set(symbol, budget * (cap / average) / missing.length);
    }
  }
  const sum = [...percentages.values()].reduce((a, b) => a + b, 0);
  return {
    weights: Object.fromEntries(members.map(({ symbol }) => [symbol, percentages.get(symbol) / sum])),
    weightDate: date,
    weightSource: funds[key].ticker + ' 持仓权重' + (missing.length ? '（新股估算补齐）' : '')
  };
}

async function fetchEtfWeights(key, members, store) {
  const url = `https://companiesmarketcap.com/${funds[key].path}/holdings/`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok || response.status === 206) throw new Error(`ETF HTTP ${response.status}`);
  return etfWeights(key, await response.text(), members, store);
}

module.exports = { parseHoldings, etfWeights, fetchEtfWeights };
