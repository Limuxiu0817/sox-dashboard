(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const INDEX_KEYS = ['sox', 'ndx', 'ai', 'top10'];
  const PERIOD_KEYS = ['pre', 'regular', 'post', 'overnight', 'full'];

  function asNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeSessionValue(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      price: asNumber(source.price),
      changePct: asNumber(source.changePct),
      high: asNumber(source.high),
      low: asNumber(source.low),
      time: source.time || null,
      label: source.label || null
    };
  }

  function normalizeStock(raw) {
    const stock = raw && typeof raw === 'object' ? raw : {};
    const normalized = {
      symbol: String(stock.symbol || '').toUpperCase(),
      code: stock.code || stock.symbol || '',
      name: stock.name || stock.cnName || stock.symbol || '--',
      enName: stock.enName || '',
      category: stock.category || stock.sector || '其他',
      sector: stock.sector || null,
      sectorKey: stock.sectorKey || null,
      prevClose: asNumber(stock.prevClose),
      marketCap: asNumber(stock.marketCap),
      marketCapCurrency: stock.marketCapCurrency || 'USD',
      market: stock.market || 'US',
      indexWeight: asNumber(stock.indexWeight),
      indexWeightPct: asNumber(stock.indexWeightPct),
      week52High: asNumber(stock.week52High),
      week52Low: asNumber(stock.week52Low),
      historyHigh: asNumber(stock.historyHigh),
      historyLow: asNumber(stock.historyLow),
      tradeDate: stock.tradeDate || null,
      public: stock.public !== false
    };
    for (const period of PERIOD_KEYS) {
      normalized[period] = normalizeSessionValue(stock[period]);
    }
    return normalized;
  }

  function normalizeDataPayload(raw, requestedIndex) {
    const data = raw && typeof raw === 'object' ? raw : {};
    const index = INDEX_KEYS.includes(data.index) ? data.index : requestedIndex || 'sox';
    return {
      ok: data.ok !== false,
      index,
      indexTitle: data.indexTitle || '',
      indexLabel: data.indexLabel || '',
      source: data.source || '',
      lastUpdated: data.lastUpdated || null,
      beijingLabel: data.beijingLabel || '',
      etTime: data.etTime || '',
      session: data.session || 'closed',
      sessionLabel: data.sessionLabel || '休市',
      marketOpen: Boolean(data.marketOpen),
      nextRefreshIn: asNumber(data.nextRefreshIn),
      error: data.error || null,
      futuConnected: Boolean(data.futuConnected),
      constituentCount: asNumber(data.constituentCount),
      indexWeightMeta: data.indexWeightMeta || null,
      stocks: Array.isArray(data.stocks) ? data.stocks.map(normalizeStock) : [],
      aiSectors: data.aiSectors || null
    };
  }

  function normalizeKlineRow(row) {
    if (!row || typeof row !== 'object') return null;
    const ts = asNumber(row.ts);
    const close = asNumber(row.close);
    if (!Number.isFinite(ts) || !Number.isFinite(close)) return null;
    return {
      ts,
      time: row.time || null,
      dayKey: row.dayKey || null,
      open: asNumber(row.open) ?? close,
      high: asNumber(row.high) ?? close,
      low: asNumber(row.low) ?? close,
      close,
      volume: asNumber(row.volume),
      regularClosePoint: Boolean(row.regularClosePoint),
      sessionBase: asNumber(row.sessionBase)
    };
  }

  function normalizeIndexKline(raw, requested = {}) {
    const payload = raw && typeof raw === 'object' ? raw : {};
    const rows = Array.isArray(payload.rows)
      ? payload.rows.map(normalizeKlineRow).filter(Boolean)
      : [];
    return {
      ok: payload.ok !== false,
      index: payload.index || requested.index || 'sox',
      period: payload.period || requested.period || 'full',
      days: asNumber(payload.days) || requested.days || 1,
      multiDay: Boolean(payload.multiDay) || (asNumber(payload.days) || requested.days || 1) > 1,
      rows,
      bounds: payload.bounds || null,
      preClose: asNumber(payload.previousRegularClose ?? payload.preClose),
      previousRegularClose: asNumber(payload.previousRegularClose ?? payload.preClose),
      regularClose: asNumber(payload.regularClose),
      regularPreClose: asNumber(payload.regularPreClose),
      price: asNumber(payload.price),
      changePct: asNumber(payload.changePct),
      changeValue: asNumber(payload.changeValue),
      source: payload.source || '指数分时',
      openPrice: asNumber(payload.openPrice),
      averagePrice: asNumber(payload.averagePrice),
      rangeHigh: asNumber(payload.rangeHigh),
      rangeLow: asNumber(payload.rangeLow),
      amplitude: asNumber(payload.amplitude),
      advances: asNumber(payload.advances),
      declines: asNumber(payload.declines),
      unchanged: asNumber(payload.unchanged),
      constituentCount: asNumber(payload.constituentCount),
      week52High: asNumber(payload.week52High ?? payload.yearHigh),
      week52Low: asNumber(payload.week52Low ?? payload.yearLow),
      estimated: Boolean(payload.estimated),
      estimatedCoverage: asNumber(payload.estimatedCoverage),
      stale: Boolean(payload.stale),
      warning: payload.warning || '',
      tradingDay: typeof payload.tradingDay === 'boolean' ? payload.tradingDay : null,
      partial: Boolean(payload.partial),
      error: payload.error || null
    };
  }

  function normalizeStockKline(raw) {
    const payload = raw && typeof raw === 'object' ? raw : {};
    return {
      ok: payload.ok !== false,
      symbol: payload.symbol || '',
      market: payload.market || 'US',
      timezone: payload.timezone || 'America/New_York',
      rows: Array.isArray(payload.rows) ? payload.rows.map(normalizeKlineRow).filter(Boolean) : [],
      bounds: payload.bounds || null,
      warning: payload.warning || '',
      stale: Boolean(payload.stale),
      partial: Boolean(payload.partial),
      error: payload.error || null
    };
  }

  function normalizeMeta(raw) {
    const payload = raw && typeof raw === 'object' ? raw : {};
    const high = asNumber(payload.high);
    const low = asNumber(payload.low);
    return {
      ok: payload.ok !== false,
      symbol: String(payload.symbol || '').toUpperCase(),
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      source: payload.source || null,
      error: payload.error || null
    };
  }

  function computeVwap(rows) {
    let notional = 0;
    let volume = 0;
    for (const row of rows || []) {
      if (!Number.isFinite(row.volume) || row.volume <= 0 || !Number.isFinite(row.close)) continue;
      notional += row.close * row.volume;
      volume += row.volume;
    }
    return volume > 0 ? notional / volume : null;
  }

  return {
    asNumber,
    normalizeSessionValue,
    normalizeStock,
    normalizeDataPayload,
    normalizeKlineRow,
    normalizeIndexKline,
    normalizeStockKline,
    normalizeMeta,
    computeVwap
  };
});
