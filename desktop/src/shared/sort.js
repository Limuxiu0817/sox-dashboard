(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function displayQuote(stock, period) {
    if (typeof require === 'function') {
      try {
        return require('./stock-quote').displayStockQuote(stock, period);
      } catch {
        // Renderer falls through to the shared browser helper.
      }
    }
    if (typeof ZPW !== 'undefined' && typeof ZPW.displayStockQuote === 'function') {
      return ZPW.displayStockQuote(stock, period);
    }
    const quote = stock?.[period] || stock?.full || stock?.regular || {};
    return { price: quote.price ?? null, changePct: quote.changePct ?? null };
  }

  function numericValue(stock, key, period) {
    if (key === 'indexWeight' || key === 'indexWeightPct') return stock.indexWeightPct;
    if (key === 'marketCap') return stock.marketCap;
    if (key === 'price') {
      return displayQuote(stock, period).price ?? null;
    }
    if (key === 'changePct') {
      return displayQuote(stock, period).changePct ?? null;
    }
    if (['pre', 'regular', 'post', 'overnight', 'full'].includes(key)) {
      return displayQuote(stock, key).changePct ?? null;
    }
    return stock[key];
  }

  function compareNullableNumber(a, b, direction) {
    const aMissing = a === null || a === undefined || !Number.isFinite(Number(a));
    const bMissing = b === null || b === undefined || !Number.isFinite(Number(b));
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1;
    if (bMissing) return -1;
    return direction === 'asc' ? Number(a) - Number(b) : Number(b) - Number(a);
  }

  function compareWeight(a, b, direction) {
    const x = a.indexWeightPct;
    const y = b.indexWeightPct;
    if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
    if (!Number.isFinite(y)) return -1;
    return direction === 'asc' ? x - y : y - x;
  }

  function sortStocks(stocks, options = {}) {
    const list = Array.isArray(stocks) ? [...stocks] : [];
    const key = options.key || 'full';
    const direction = options.direction === 'asc' ? 'asc' : 'desc';
    const period = options.period || 'full';
    if (key === 'indexWeight' || key === 'indexWeightPct') {
      return list.sort((a, b) => compareWeight(a, b, direction));
    }
    return list.sort((a, b) =>
      compareNullableNumber(numericValue(a, key, period), numericValue(b, key, period), direction)
    );
  }

  function filterStocks(stocks, query) {
    const needle = String(query || '')
      .trim()
      .toLowerCase();
    if (!needle) return Array.isArray(stocks) ? stocks : [];
    return (stocks || []).filter((stock) => {
      const hay = [stock.symbol, stock.code, stock.name, stock.enName, stock.category, stock.sector]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    });
  }

  return { numericValue, compareNullableNumber, compareWeight, sortStocks, filterStocks };
});
