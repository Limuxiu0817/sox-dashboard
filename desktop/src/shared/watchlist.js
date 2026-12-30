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
    const quote = stock?.[period] || stock?.full || {};
    return { price: quote.price ?? null, changePct: quote.changePct ?? null };
  }

  function itemKey(item) {
    return `${item.index}:${item.symbol}`;
  }

  function sanitizeWatchlist(input) {
    const list = Array.isArray(input) ? input : Array.isArray(input?.items) ? input.items : [];
    const seen = new Set();
    const items = [];
    for (const raw of list) {
      const index = ['sox', 'ndx', 'ai', 'top10'].includes(raw?.index) ? raw.index : null;
      const symbol = String(raw?.symbol || '').toUpperCase();
      if (!index || !symbol) continue;
      const key = `${index}:${symbol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ index, symbol, addedAt: raw.addedAt || new Date().toISOString() });
    }
    return items;
  }

  function isWatched(items, index, symbol) {
    return sanitizeWatchlist(items).some((item) => item.index === index && item.symbol === String(symbol || '').toUpperCase());
  }

  function toggleWatch(items, index, symbol) {
    const next = sanitizeWatchlist(items);
    const keySymbol = String(symbol || '').toUpperCase();
    const found = next.findIndex((item) => item.index === index && item.symbol === keySymbol);
    if (found >= 0) next.splice(found, 1);
    else next.unshift({ index, symbol: keySymbol, addedAt: new Date().toISOString() });
    return next;
  }

  function resolveWatchQuotes(items, snapshot, period = 'full') {
    return sanitizeWatchlist(items).map((item) => {
      const stock = snapshot?.boards?.[item.index]?.data?.stocks?.find((row) => row.symbol === item.symbol);
      const quote = displayQuote(stock, period);
      return {
        ...item,
        name: stock?.name || item.symbol,
        category: stock?.category || '--',
        price: quote.price ?? null,
        changePct: quote.changePct ?? null,
        indexWeightPct: stock?.indexWeightPct ?? null,
        marketCap: stock?.marketCap ?? null
      };
    });
  }

  return { itemKey, sanitizeWatchlist, isWatched, toggleWatch, resolveWatchQuotes };
});
