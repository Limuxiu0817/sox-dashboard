import { finite } from './format';
import type {
  BoardPayload,
  ChartBounds,
  IndexKey,
  IndexKlinePayload,
  IndexWeightMeta,
  KlineRow,
  PeriodKey,
  SessionQuote,
  StockKlinePayload,
  StockRow
} from './types';
import { INDEX_KEYS, PERIOD_KEYS } from './types';

function emptyQuote(): SessionQuote {
  return { price: null, changePct: null, high: null, low: null, time: null, label: null };
}

export function normalizeSessionQuote(raw: unknown): SessionQuote {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    price: finite(item.price),
    changePct: finite(item.changePct),
    high: finite(item.high),
    low: finite(item.low),
    time: item.time == null ? null : String(item.time),
    label: item.label == null ? null : String(item.label)
  };
}

export function normalizeStock(raw: unknown): StockRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const symbol = String(item.symbol || item.code || '').toUpperCase();
  if (!symbol) return null;
  return {
    symbol,
    code: String(item.code || symbol),
    name: String(item.name || item.cnName || item.enName || symbol),
    cnName: item.cnName == null ? null : String(item.cnName),
    enName: item.enName == null ? null : String(item.enName),
    category: String(item.category || item.sector || '其他'),
    sector: item.sector == null ? null : String(item.sector),
    sectorKey: item.sectorKey == null ? null : String(item.sectorKey),
    prevClose: finite(item.prevClose),
    marketCap: finite(item.marketCap),
    marketCapCurrency: item.marketCapCurrency == null ? null : String(item.marketCapCurrency),
    market: item.market == null ? null : String(item.market),
    indexWeight: finite(item.indexWeight ?? item.weight),
    indexWeightPct: finite(item.indexWeightPct ?? (finite(item.indexWeight ?? item.weight) != null ? Number(item.indexWeight ?? item.weight) * 100 : null)),
    historyHigh: finite(item.historyHigh),
    historyLow: finite(item.historyLow),
    week52High: finite(item.week52High),
    week52Low: finite(item.week52Low),
    regular: normalizeSessionQuote(item.regular),
    pre: normalizeSessionQuote(item.pre),
    post: normalizeSessionQuote(item.post),
    overnight: normalizeSessionQuote(item.overnight),
    full: normalizeSessionQuote(item.full),
    tradeDate: item.tradeDate == null ? null : String(item.tradeDate)
  };
}

function normalizeWeightMeta(raw: unknown): IndexWeightMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  return {
    weightSource: item.weightSource == null ? null : String(item.weightSource),
    weightDate: item.weightDate == null ? null : String(item.weightDate),
    weightedCount: finite(item.weightedCount),
    constituentSource: item.constituentSource == null ? null : String(item.constituentSource),
    constituentsUpdatedAt: item.constituentsUpdatedAt == null ? null : String(item.constituentsUpdatedAt),
    constituentCount: finite(item.constituentCount),
    lastCheckedAt: item.lastCheckedAt == null ? null : String(item.lastCheckedAt)
  };
}

export function normalizeIndexKey(value: unknown): IndexKey {
  const key = String(value || 'sox') as IndexKey;
  return INDEX_KEYS.includes(key) ? key : 'sox';
}

export function normalizePeriod(value: unknown): PeriodKey {
  const key = String(value || 'full') as PeriodKey;
  return PERIOD_KEYS.includes(key) ? key : 'full';
}

export function normalizeBoardPayload(raw: unknown, fallbackIndex: IndexKey = 'sox'): BoardPayload {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const stocks = Array.isArray(item.stocks)
    ? item.stocks.map(normalizeStock).filter((stock): stock is StockRow => Boolean(stock))
    : [];
  return {
    ok: item.ok !== false,
    index: normalizeIndexKey(item.index || fallbackIndex),
    indexLabel: item.indexLabel == null ? undefined : String(item.indexLabel),
    indexTitle: item.indexTitle == null ? undefined : String(item.indexTitle),
    source: item.source == null ? undefined : String(item.source),
    lastUpdated: item.lastUpdated == null ? null : String(item.lastUpdated),
    etTime: item.etTime == null ? null : String(item.etTime),
    session: String(item.session || 'closed'),
    sessionLabel: String(item.sessionLabel || (item.session === 'closed' ? '休市' : '--')),
    marketOpen: Boolean(item.marketOpen),
    nextRefreshIn: finite(item.nextRefreshIn),
    constituentCount: finite(item.constituentCount) ?? stocks.length,
    indexWeightMeta: normalizeWeightMeta(item.indexWeightMeta),
    stocks,
    aiSectors: (item.aiSectors as Record<string, unknown> | null) ?? null
  };
}

export function normalizeKlineRow(raw: unknown): KlineRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const close = finite(item.close ?? item.price);
  const ts = finite(item.ts);
  if (close == null || ts == null) return null;
  return {
    time: item.time == null ? undefined : String(item.time),
    ts,
    open: finite(item.open),
    high: finite(item.high),
    low: finite(item.low),
    close,
    volume: finite(item.volume),
    dayKey: item.dayKey == null ? undefined : String(item.dayKey),
    regularClosePoint: Boolean(item.regularClosePoint),
    sessionBase: finite(item.sessionBase)
  };
}

function normalizeBounds(raw: unknown): ChartBounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const start = finite(item.start);
  const end = finite(item.end);
  if (start == null || end == null) return null;
  return { start, end };
}

export function normalizeIndexKline(raw: unknown, fallbackIndex: IndexKey = 'sox', fallbackPeriod: PeriodKey = 'full'): IndexKlinePayload {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(item.rows)
    ? item.rows.map(normalizeKlineRow).filter((row): row is KlineRow => Boolean(row)).sort((a, b) => a.ts - b.ts)
    : [];
  return {
    ok: item.ok !== false,
    index: normalizeIndexKey(item.index || fallbackIndex),
    period: normalizePeriod(item.period || fallbackPeriod),
    days: finite(item.days) ?? 1,
    multiDay: Boolean(item.multiDay) || Number(item.days) > 1,
    rows,
    bounds: normalizeBounds(item.bounds),
    preClose: finite(item.preClose),
    previousRegularClose: finite(item.previousRegularClose),
    regularClose: finite(item.regularClose),
    regularPreClose: finite(item.regularPreClose),
    openPrice: finite(item.openPrice),
    averagePrice: finite(item.averagePrice),
    rangeHigh: finite(item.rangeHigh),
    rangeLow: finite(item.rangeLow),
    amplitude: finite(item.amplitude),
    advances: finite(item.advances),
    declines: finite(item.declines),
    unchanged: finite(item.unchanged),
    constituentCount: finite(item.constituentCount),
    week52High: finite(item.week52High ?? item.yearHigh),
    week52Low: finite(item.week52Low ?? item.yearLow),
    price: finite(item.price),
    changePct: finite(item.changePct),
    changeValue: finite(item.changeValue),
    source: item.source == null ? null : String(item.source),
    estimated: Boolean(item.estimated),
    estimatedCoverage: finite(item.estimatedCoverage),
    tradingDay: typeof item.tradingDay === 'boolean' ? item.tradingDay : null,
    stale: Boolean(item.stale),
    partial: Boolean(item.partial),
    warning: item.warning == null ? null : String(item.warning)
  };
}

export function normalizeStockKline(raw: unknown, fallbackSymbol = ''): StockKlinePayload {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(item.rows)
    ? item.rows.map(normalizeKlineRow).filter((row): row is KlineRow => Boolean(row)).sort((a, b) => a.ts - b.ts)
    : [];
  return {
    ok: item.ok !== false,
    symbol: String(item.symbol || fallbackSymbol).toUpperCase(),
    market: item.market == null ? undefined : String(item.market),
    timezone: item.timezone == null ? undefined : String(item.timezone),
    rows,
    bounds: normalizeBounds(item.bounds),
    warning: item.warning == null ? null : String(item.warning),
    stale: Boolean(item.stale),
    partial: Boolean(item.partial)
  };
}

export function stockQuote(stock: StockRow, period: PeriodKey): SessionQuote {
  return stock[period] || emptyQuote();
}

export function sortStocks(stocks: StockRow[], period: PeriodKey, mode: 'change' | 'weight' | 'cap' = 'change'): StockRow[] {
  const copy = [...stocks];
  copy.sort((a, b) => {
    if (mode === 'weight') {
      const av = a.indexWeightPct;
      const bv = b.indexWeightPct;
      if (av == null) return bv == null ? 0 : 1;
      if (bv == null) return -1;
      return bv - av;
    }
    if (mode === 'cap') {
      return (b.marketCap ?? -Infinity) - (a.marketCap ?? -Infinity);
    }
    return (b[period].changePct ?? -Infinity) - (a[period].changePct ?? -Infinity);
  });
  return copy;
}
