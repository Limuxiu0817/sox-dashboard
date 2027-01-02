(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function displayChangePct(stock, period) {
    if (typeof require === 'function') {
      try {
        return require('./stock-quote').displayStockQuote(stock, period).changePct;
      } catch {
        // Renderer falls through to the shared browser helper.
      }
    }
    if (typeof ZPW !== 'undefined' && typeof ZPW.displayStockQuote === 'function') {
      return ZPW.displayStockQuote(stock, period).changePct;
    }
    return stock?.[period]?.changePct ?? stock?.full?.changePct ?? null;
  }

  function contributionValue(stock, period = 'full') {
    if (stock?.indexWeight === null || stock?.indexWeight === undefined) return null;
    const weight = Number(stock.indexWeight);
    const rawChange = displayChangePct(stock, period);
    if (rawChange === null || rawChange === undefined) return null;
    const changePct = Number(rawChange);
    if (!Number.isFinite(weight) || !Number.isFinite(changePct)) return null;
    return weight * changePct;
  }

  function rankContributions(stocks, period = 'full') {
    const rows = (stocks || [])
      .map((stock) => ({
        symbol: stock.symbol,
        name: stock.name,
        category: stock.category,
        indexWeight: stock.indexWeight ?? null,
        indexWeightPct: stock.indexWeightPct ?? null,
        changePct: displayChangePct(stock, period),
        contribution: contributionValue(stock, period)
      }))
      .filter((row) => Number.isFinite(row.contribution));
    const leaders = [...rows].filter((row) => row.contribution > 0).sort((a, b) => b.contribution - a.contribution);
    const laggards = [...rows].filter((row) => row.contribution < 0).sort((a, b) => a.contribution - b.contribution);
    return {
      rows: [...rows].sort((a, b) => b.contribution - a.contribution),
      leaders,
      laggards,
      topLeaders: leaders.slice(0, 8),
      topLaggards: laggards.slice(0, 8)
    };
  }

  return { contributionValue, rankContributions };
});
