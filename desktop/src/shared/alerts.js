(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ALERT_KINDS = ['price_above', 'price_below', 'change_pct', 'surge', 'plunge'];
  const DEFAULT_COOLDOWN_MS = 5 * 60 * 1000;
  const SURGE_WINDOW_MS = 60 * 1000;

  function createId() {
    return `alert_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function defaultThreshold(kind, targetType) {
    if (kind === 'change_pct' || kind === 'surge' || kind === 'plunge') return 3;
    return targetType === 'stock' ? 100 : 10000;
  }

  function sanitizeRule(input) {
    const source = input && typeof input === 'object' ? input : {};
    const kind = ALERT_KINDS.includes(source.kind) ? source.kind : 'change_pct';
    const targetType = source.targetType === 'stock' ? 'stock' : 'index';
    const threshold = Number(source.threshold);
    return {
      id: String(source.id || createId()),
      enabled: source.enabled !== false,
      targetType,
      index: ['sox', 'ndx', 'ai', 'top10'].includes(source.index) ? source.index : 'sox',
      symbol: targetType === 'stock' ? String(source.symbol || '').toUpperCase() : '',
      kind,
      threshold: Number.isFinite(threshold) ? threshold : defaultThreshold(kind, targetType),
      cooldownMs: Math.max(15000, Number(source.cooldownMs) || DEFAULT_COOLDOWN_MS),
      lastTriggeredAt: Number.isFinite(source.lastTriggeredAt) ? source.lastTriggeredAt : null
    };
  }

  function sanitizeStore(input) {
    const source = input && typeof input === 'object' ? input : {};
    return {
      rules: Array.isArray(source.rules) ? source.rules.map(sanitizeRule) : [],
      log: Array.isArray(source.log) ? source.log.slice(0, 200) : []
    };
  }

  function quoteForRule(rule, snapshot, period) {
    const board = snapshot?.boards?.[rule.index];
    if (!board) return null;
    if (rule.targetType === 'index') {
      const quote = board.displayQuote || {};
      return {
        label: rule.index.toUpperCase(),
        price: quote.price,
        changePct: quote.changePct,
        key: `index:${rule.index}`
      };
    }
    const stock = board.data?.stocks?.find((item) => item.symbol === rule.symbol);
    if (!stock) return null;
    let quote = stock[period] || stock.full || stock.regular || {};
    if (typeof require === 'function') {
      try {
        quote = require('./stock-quote').displayStockQuote(stock, period);
      } catch {
        // Renderer falls through to the shared browser helper.
      }
    } else if (typeof ZPW !== 'undefined' && typeof ZPW.displayStockQuote === 'function') {
      quote = ZPW.displayStockQuote(stock, period);
    }
    return {
      label: `${stock.symbol} ${stock.name || ''}`.trim(),
      price: quote.price,
      changePct: quote.changePct,
      key: `stock:${rule.index}:${stock.symbol}`
    };
  }

  function historyMove(history, key, now, windowMs) {
    const rows = history?.[key] || [];
    if (rows.length < 2) return null;
    const latest = rows[rows.length - 1];
    let baseline = rows[0];
    for (const row of rows) {
      if (now - row.ts <= windowMs) {
        baseline = row;
        break;
      }
    }
    if (!Number.isFinite(latest?.price) || !Number.isFinite(baseline?.price) || baseline.price <= 0) return null;
    return ((latest.price - baseline.price) / baseline.price) * 100;
  }

  function evaluateRule(rule, snapshot, options = {}) {
    const now = options.now || Date.now();
    if (!rule?.enabled) return null;
    if (rule.lastTriggeredAt && now - rule.lastTriggeredAt < rule.cooldownMs) return null;
    const quote = quoteForRule(rule, snapshot, options.period || 'full');
    if (!quote) return null;
    let fired = false;
    let detail = '';
    if (rule.kind === 'price_above' && Number.isFinite(quote.price) && quote.price >= rule.threshold) {
      fired = true;
      detail = `价格上破 ${rule.threshold}，现价 ${quote.price.toFixed(2)}`;
    } else if (rule.kind === 'price_below' && Number.isFinite(quote.price) && quote.price <= rule.threshold) {
      fired = true;
      detail = `价格下破 ${rule.threshold}，现价 ${quote.price.toFixed(2)}`;
    } else if (rule.kind === 'change_pct' && Number.isFinite(quote.changePct) && Math.abs(quote.changePct) >= Math.abs(rule.threshold)) {
      fired = true;
      detail = `涨跌幅达到 ${quote.changePct.toFixed(2)}%，阈值 ±${Math.abs(rule.threshold)}%`;
    } else if ((rule.kind === 'surge' || rule.kind === 'plunge') && snapshot?.session !== 'closed') {
      const move = historyMove(options.history, quote.key, now, options.windowMs || SURGE_WINDOW_MS);
      if (rule.kind === 'surge' && Number.isFinite(move) && move >= Math.abs(rule.threshold)) {
        fired = true;
        detail = `短时急拉 ${move.toFixed(2)}%，阈值 ${Math.abs(rule.threshold)}%`;
      }
      if (rule.kind === 'plunge' && Number.isFinite(move) && move <= -Math.abs(rule.threshold)) {
        fired = true;
        detail = `短时急跌 ${move.toFixed(2)}%，阈值 ${Math.abs(rule.threshold)}%`;
      }
    }
    if (!fired) return null;
    return {
      id: `${rule.id}:${now}`,
      ruleId: rule.id,
      ts: now,
      title: `${quote.label} 提醒`,
      body: detail,
      kind: rule.kind,
      index: rule.index,
      symbol: rule.symbol || null,
      price: quote.price ?? null,
      changePct: quote.changePct ?? null
    };
  }

  function alertsPaused(snapshot) {
    return snapshot?.session === 'closed' || snapshot?.tradingDay === false;
  }

  function evaluateAlerts(store, snapshot, options = {}) {
    const next = sanitizeStore(store);
    if (alertsPaused(snapshot)) return { store: next, events: [], paused: true };
    const events = [];
    next.rules = next.rules.map((rule) => {
      const event = evaluateRule(rule, snapshot, options);
      if (!event) return rule;
      events.push(event);
      return { ...rule, lastTriggeredAt: event.ts };
    });
    if (events.length) next.log = [...events, ...next.log].slice(0, 200);
    return { store: next, events, paused: false };
  }

  function recordPrices(history, snapshot, now = Date.now()) {
    const next = history && typeof history === 'object' ? history : {};
    for (const [index, board] of Object.entries(snapshot?.boards || {})) {
      const quote = board?.displayQuote;
      if (Number.isFinite(quote?.price)) {
        const key = `index:${index}`;
        next[key] = [...(next[key] || []), { ts: now, price: quote.price }].filter((row) => now - row.ts <= 180000);
      }
      for (const stock of board?.data?.stocks || []) {
        const price = stock.full?.price ?? stock.regular?.price;
        if (!Number.isFinite(price)) continue;
        const key = `stock:${index}:${stock.symbol}`;
        next[key] = [...(next[key] || []), { ts: now, price }].filter((row) => now - row.ts <= 180000);
      }
    }
    return next;
  }

  return {
    ALERT_KINDS,
    DEFAULT_COOLDOWN_MS,
    SURGE_WINDOW_MS,
    defaultThreshold,
    createId,
    sanitizeRule,
    sanitizeStore,
    quoteForRule,
    evaluateRule,
    evaluateAlerts,
    alertsPaused,
    recordPrices
  };
});
