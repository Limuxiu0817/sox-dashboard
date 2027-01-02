'use strict';

// Dated Invesco SOXQ / QQQ equity sleeves, normalized without cash.
// See README for the source revision and the distinction from official SOD data.
const seeds = require('./index-weights.json');
const seedDates = Object.keys(seeds).sort();
const lastSeedDate = seedDates.at(-1);

const sum = rows => rows.reduce((total, row) => total + row.weight, 0);
const descending = (a, b) => b.weight - a.weight;
const positive = n => Number.isFinite(n) && n > 0;

function normalized(rows) {
  const total = sum(rows);
  return Object.fromEntries(rows.map(({ symbol, weight }) => [symbol, weight / total]));
}

function fallbackWeights(key, members, date) {
  // Use the last published close before the session, not a future rebalance.
  const asOf = date ? seedDates.findLast(d => d < date) || seedDates[0] : lastSeedDate;
  return adaptWeights(seeds[asOf][key], members);
}

function adaptWeights(seed, members) {
  // A new listing may reach the membership feed before the weights feed.
  const symbols = new Set(members.map(member => member.symbol));
  const replacements = Object.keys(seed).filter(symbol => !symbols.has(symbol))
    .map(symbol => seed[symbol]).sort((a, b) => b - a);
  const smallest = Math.min(...Object.values(seed));
  return normalized(members.map(({ symbol, weight }) => ({
    symbol, weight: positive(weight) ? weight : seed[symbol] ?? replacements.pop() ?? smallest
  })));
}

function officialWeight(row) {
  const value = row.Weight ?? row.IndexWeight ?? row.Weighting ?? row.WeightPercent ??
    row.PercentWeight ?? row.WeightPercentage ?? row.IndexWeightPercent ?? row.WeightPct ??
    row.IndexWeighting ?? row.weight;
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return NaN;
  const text = value.trim().replace(/\s*%$/, '');
  return /^(?:\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN;
}

function validatedWeights(rows, members, tolerancePct = 1, { allowEqual = false } = {}) {
  if (rows.length !== members.length || !rows.every(row => positive(row.weight))) return null;
  const symbols = new Set(rows.map(row => row.symbol));
  if (symbols.size !== members.length || members.some(m => !symbols.has(m.symbol))) return null;
  const total = sum(rows);
  // GIW can return fractions, percentages, or a names-only/limited response.
  if (Math.abs(total - 1) * 100 > tolerancePct + 1e-9 &&
      Math.abs(total - 100) > tolerancePct + 1e-9) return null;
  if (!allowEqual && rows.every(row => row.weight === rows[0].weight)) return null;
  // A snapshot of normalized fractions should round-trip without floating-point drift.
  if (Math.abs(total - 1) < 1e-12) return Object.fromEntries(rows.map(row => [row.symbol, row.weight]));
  return normalized(rows);
}

// Pin all breaches, then redistribute the remaining budget proportionally.
// A second pass may bring another security up to its cap.
function allocate(rows, budget, cap) {
  let free = rows;
  while (free.length) {
    const scale = budget / sum(free);
    const next = [];
    for (const row of free) {
      const maximum = cap(row);
      if (row.weight * scale > maximum) {
        row.weight = maximum;
        budget -= maximum;
      } else {
        next.push(row);
      }
    }
    if (next.length === free.length) {
      for (const row of free) row.weight *= scale;
      return true;
    }
    free = next;
  }
  return Math.abs(budget) < 1e-10;
}

function capNasdaq100(issuers) {
  // Quarterly company tests. Alphabet counts once here, then splits into
  // securities before the annual security-level concentration tests.
  allocate(issuers, 1, () => Infinity);
  if (issuers.some(row => row.weight > 0.24)) allocate(issuers, 1, () => 0.20);
  const large = issuers.filter(row => row.weight > 0.045);
  if (sum(large) > 0.48) {
    const rest = issuers.filter(row => row.weight <= 0.045);
    if (!allocate(large, 0.40, () => 0.20) || !allocate(rest, 0.60, () => 0.045)) return null;
  }
  const stocks = issuers.flatMap(({ weight, classes, share }) =>
    classes.map(row => ({ symbol: row.symbol, weight: weight * row.weight / share }))
  );
  if (stocks.some(row => row.weight > 0.15)) allocate(stocks, 1, () => 0.14);
  stocks.sort(descending);
  const firstFive = stocks.slice(0, 5);
  if (sum(firstFive) > 0.40 + 1e-12) {
    allocate(firstFive, 0.385, () => 0.14);
    const limit = Math.min(0.044, firstFive[4].weight);
    if (!allocate(stocks.slice(5), 0.615, () => limit)) return null;
  }
  return stocks;
}

function modifiedWeights(key, members, store, fallback = fallbackWeights(key, members)) {
  const companies = new Map();
  for (const { symbol } of members) {
    const id = key === 'ndx' && symbol === 'GOOGL' ? 'GOOG' : symbol;
    if (!companies.has(id)) companies.set(id, { symbol: id, classes: [], share: 0, weight: 0 });
    const company = companies.get(id);
    const cap = Number(store[symbol]?.marketCap);
    // Futu reports issuer market value on BOTH Alphabet lines.
    if (positive(cap)) company.weight = Math.max(company.weight, cap);
    company.classes.push({ symbol, weight: fallback[symbol] });
    company.share += fallback[symbol];
  }
  const issuers = [...companies.values()];
  const known = issuers.filter(row => row.weight > 0);
  const coverage = known.reduce((n, row) => n + row.share, 0);
  if (coverage < 0.90 || !Number.isFinite(sum(known)) ||
      known.every(row => row.weight === known[0].weight)) return null;
  const impliedTotal = sum(known) / coverage;
  for (const row of issuers) {
    if (!row.weight) row.weight = row.share * impliedTotal;
  }
  if (key === 'sox') {
    // A global issuer cap can greatly overstate the US depositary receipts.
    // Keep TSM out of the top-three tier when only worldwide value is available.
    const tsm = companies.get('TSM');
    if (tsm) tsm.weight = Math.min(tsm.weight, impliedTotal * tsm.share);
    issuers.sort(descending);
    for (const [i, row] of issuers.entries()) row.cap = [0.12, 0.10, 0.08][i] ?? 0.04;
    return allocate(issuers, 1, row => row.cap) ? normalized(issuers) : null;
  }
  const stocks = capNasdaq100(issuers);
  return stocks && normalized(stocks);
}

function boardWeights(key, members, store) {
  const rows = members.filter(item => item.public !== false).map(({ symbol }) => ({
    symbol, weight: key === 'ai' ? 1 : store[symbol]?.marketCap
  })).filter(row => positive(row.weight));
  return {
    weights: normalized(rows),
    weightSource: key === 'ai' ? 'AI 主线等权' : '前十五已知总市值',
    weightedCount: rows.length
  };
}

function rankedMembers(members, weights, limit) {
  return members.filter(m => m.public !== false && weights[m.symbol] > 0)
    .sort((a, b) => weights[b.symbol] - weights[a.symbol])
    .slice(0, limit);
}

function weightCoverage(weights, members) {
  const covered = members.reduce((n, m) => n + (weights[m.symbol] || 0), 0);
  return Math.min(1, covered / Object.values(weights).reduce((a, b) => a + b, 0));
}

module.exports = {
  lastSeedDate, fallbackWeights, adaptWeights, officialWeight, validatedWeights, modifiedWeights, boardWeights, rankedMembers, weightCoverage
};
