export type IndexKey = 'sox' | 'ndx' | 'ai' | 'top10';
export type PeriodKey = 'pre' | 'regular' | 'post' | 'overnight' | 'full';
export type ColorMode = 'green-up' | 'red-up';
export type TabKey = 'market' | 'heat' | 'contrib' | 'alerts' | 'brief';

export interface SessionQuote {
  price: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
  time: string | null;
  label: string | null;
}

export interface StockRow {
  symbol: string;
  code: string;
  name: string;
  cnName?: string | null;
  enName?: string | null;
  category: string;
  sector?: string | null;
  sectorKey?: string | null;
  prevClose: number | null;
  marketCap: number | null;
  marketCapCurrency: string | null;
  market: string | null;
  indexWeight: number | null;
  indexWeightPct: number | null;
  historyHigh: number | null;
  historyLow: number | null;
  week52High: number | null;
  week52Low: number | null;
  regular: SessionQuote;
  pre: SessionQuote;
  post: SessionQuote;
  overnight: SessionQuote;
  full: SessionQuote;
  tradeDate: string | null;
}

export interface IndexWeightMeta {
  weightSource: string | null;
  weightDate: string | null;
  weightedCount: number | null;
  constituentSource: string | null;
  constituentsUpdatedAt: string | null;
  constituentCount: number | null;
  lastCheckedAt: string | null;
}

export interface BoardPayload {
  ok: boolean;
  index: IndexKey;
  indexLabel?: string;
  indexTitle?: string;
  source?: string;
  lastUpdated?: string | null;
  etTime?: string | null;
  session: string;
  sessionLabel: string;
  marketOpen: boolean;
  nextRefreshIn?: number | null;
  constituentCount: number;
  indexWeightMeta: IndexWeightMeta | null;
  stocks: StockRow[];
  aiSectors?: Record<string, unknown> | null;
}

export interface KlineRow {
  time?: string;
  ts: number;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close: number;
  volume?: number | null;
  dayKey?: string;
  regularClosePoint?: boolean;
  sessionBase?: number | null;
}

export interface ChartBounds {
  start: number;
  end: number;
}

export interface IndexKlinePayload {
  ok: boolean;
  index: IndexKey;
  period: PeriodKey;
  days?: number;
  multiDay?: boolean;
  rows: KlineRow[];
  bounds: ChartBounds | null;
  preClose: number | null;
  previousRegularClose: number | null;
  regularClose: number | null;
  regularPreClose: number | null;
  openPrice: number | null;
  averagePrice: number | null;
  rangeHigh: number | null;
  rangeLow: number | null;
  amplitude: number | null;
  advances: number | null;
  declines: number | null;
  unchanged: number | null;
  constituentCount: number | null;
  week52High: number | null;
  week52Low: number | null;
  price: number | null;
  changePct: number | null;
  changeValue: number | null;
  source: string | null;
  estimated: boolean;
  estimatedCoverage: number | null;
  tradingDay: boolean | null;
  stale: boolean;
  partial: boolean;
  warning: string | null;
}

export interface StockMetaPayload {
  ok: boolean;
  symbol: string;
  high: number | null;
  low: number | null;
  source: string | null;
}

export interface StockKlinePayload {
  ok: boolean;
  symbol: string;
  market?: string;
  timezone?: string;
  rows: KlineRow[];
  bounds: ChartBounds | null;
  warning?: string | null;
  stale?: boolean;
  partial?: boolean;
}

export interface DisplayQuote {
  price: number | null;
  preClose: number | null;
  changeValue: number | null;
  changePct: number | null;
}

export interface ContributionRow {
  symbol: string;
  name: string;
  category: string;
  weight: number;
  weightPct: number;
  changePct: number;
  contributionPct: number;
  contributionPoints: number | null;
}

export type AlertKind = 'price_above' | 'price_below' | 'change_pct' | 'spike';

export interface AlertRule {
  id: string;
  enabled: boolean;
  kind: AlertKind;
  indexKey: IndexKey;
  symbol: string | null;
  label: string;
  threshold: number;
  cooldownMs: number;
  lastTriggeredAt: number | null;
  createdAt: number;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  kind: AlertKind;
  indexKey: IndexKey;
  symbol: string | null;
  label: string;
  message: string;
  price: number | null;
  changePct: number | null;
  triggeredAt: number;
}

export interface HeatCell {
  id: string;
  label: string;
  sublabel: string;
  value: number;
  changePct: number | null;
  group: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WatchItem {
  symbol: string;
  indexKey: IndexKey;
  name: string;
  group: string;
  pinned: boolean;
  addedAt: number;
}

export interface AppSettings {
  apiBase: string;
  colorMode: ColorMode;
  refreshMs: number;
  idleRefreshMs: number;
  alertsEnabled: boolean;
  notifyEnabled: boolean;
  scrubberSound: boolean;
}

export const INDEX_KEYS: IndexKey[] = ['sox', 'ndx', 'ai', 'top10'];
export const PERIOD_KEYS: PeriodKey[] = ['pre', 'regular', 'post', 'overnight', 'full'];
export const PERIOD_NAMES: Record<PeriodKey, string> = {
  pre: '盘前',
  regular: '盘中',
  post: '盘后',
  overnight: '夜盘',
  full: '全天'
};
export const INDEX_NAMES: Record<IndexKey, string> = {
  sox: '费城半导体',
  ndx: '纳斯达克100',
  ai: 'AI主线',
  top10: '市值前十五'
};
export const INDEX_SHORT: Record<IndexKey, string> = {
  sox: 'SOX',
  ndx: 'NDX',
  ai: 'AI',
  top10: 'TOP15'
};
export const DEFAULT_API_BASE = 'https://limuxiu.xyz';
export const DEFAULT_SETTINGS: AppSettings = {
  apiBase: DEFAULT_API_BASE,
  colorMode: 'green-up',
  refreshMs: 3000,
  idleRefreshMs: 15000,
  alertsEnabled: true,
  notifyEnabled: true,
  scrubberSound: true
};
