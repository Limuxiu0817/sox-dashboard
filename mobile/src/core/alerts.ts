import { formatPct, formatPrice, uid } from './format';
import type { AlertEvent, AlertKind, AlertRule, IndexKey, PeriodKey, StockRow } from './types';
import { stockQuote } from './normalize';

export interface QuoteSnapshot {
  key: string;
  indexKey: IndexKey;
  symbol: string | null;
  label: string;
  price: number | null;
  changePct: number | null;
  ts: number;
}

export function ruleKey(rule: Pick<AlertRule, 'indexKey' | 'symbol'>): string {
  return rule.symbol ? `${rule.indexKey}:${rule.symbol}` : `${rule.indexKey}:INDEX`;
}

export function createRule(input: {
  kind: AlertKind;
  indexKey: IndexKey;
  symbol?: string | null;
  label: string;
  threshold: number;
  cooldownMs?: number;
}): AlertRule {
  return {
    id: uid('alert'),
    enabled: true,
    kind: input.kind,
    indexKey: input.indexKey,
    symbol: input.symbol ?? null,
    label: input.label,
    threshold: input.threshold,
    cooldownMs: input.cooldownMs ?? 5 * 60 * 1000,
    lastTriggeredAt: null,
    createdAt: Date.now()
  };
}

export function inCooldown(rule: AlertRule, now: number): boolean {
  if (!rule.lastTriggeredAt) return false;
  return now - rule.lastTriggeredAt < rule.cooldownMs;
}

function crossedAbove(previous: number | null, current: number | null, threshold: number): boolean {
  if (!Number.isFinite(current as number) || !Number.isFinite(previous as number)) return false;
  return Number(previous) < threshold && Number(current) >= threshold;
}

function crossedBelow(previous: number | null, current: number | null, threshold: number): boolean {
  if (!Number.isFinite(current as number) || !Number.isFinite(previous as number)) return false;
  return Number(previous) > threshold && Number(current) <= threshold;
}

export function detectSpike(previous: QuoteSnapshot | null, current: QuoteSnapshot, windowMs = 90_000, thresholdPct = 1.2): number | null {
  if (!previous || previous.price == null || current.price == null || previous.price <= 0) return null;
  if (current.ts - previous.ts > windowMs || current.ts <= previous.ts) return null;
  const move = ((current.price - previous.price) / previous.price) * 100;
  return Math.abs(move) >= thresholdPct ? move : null;
}

export function evaluateRule(
  rule: AlertRule,
  current: QuoteSnapshot,
  previous: QuoteSnapshot | null,
  now = Date.now()
): AlertEvent | null {
  if (!rule.enabled) return null;
  if (ruleKey(rule) !== current.key) return null;
  if (inCooldown(rule, now)) return null;

  let hit = false;
  let message = '';
  if (rule.kind === 'price_above') {
    hit = crossedAbove(previous?.price ?? null, current.price, rule.threshold);
    message = `${rule.label} 上破 ${formatPrice(rule.threshold)}，现价 ${formatPrice(current.price)}`;
  } else if (rule.kind === 'price_below') {
    hit = crossedBelow(previous?.price ?? null, current.price, rule.threshold);
    message = `${rule.label} 下破 ${formatPrice(rule.threshold)}，现价 ${formatPrice(current.price)}`;
  } else if (rule.kind === 'change_pct') {
    const change = current.changePct;
    hit = Number.isFinite(change as number) && Math.abs(Number(change)) >= Math.abs(rule.threshold);
    message = `${rule.label} 涨跌幅 ${formatPct(current.changePct)}，触及阈值 ±${Math.abs(rule.threshold).toFixed(2)}%`;
  } else if (rule.kind === 'spike') {
    const move = detectSpike(previous, current, 90_000, Math.abs(rule.threshold) || 1.2);
    hit = move != null;
    message = `${rule.label} 短时异动 ${formatPct(move)}，现价 ${formatPrice(current.price)}`;
  }

  if (!hit) return null;
  return {
    id: uid('evt'),
    ruleId: rule.id,
    kind: rule.kind,
    indexKey: rule.indexKey,
    symbol: rule.symbol,
    label: rule.label,
    message,
    price: current.price,
    changePct: current.changePct,
    triggeredAt: now
  };
}

export function evaluateRules(
  rules: AlertRule[],
  snapshots: QuoteSnapshot[],
  previousByKey: Map<string, QuoteSnapshot>,
  now = Date.now()
): { events: AlertEvent[]; rules: AlertRule[] } {
  const byKey = new Map(snapshots.map((item) => [item.key, item]));
  const events: AlertEvent[] = [];
  const nextRules = rules.map((rule) => {
    const current = byKey.get(ruleKey(rule));
    if (!current) return rule;
    const event = evaluateRule(rule, current, previousByKey.get(current.key) ?? null, now);
    if (!event) return rule;
    events.push(event);
    return { ...rule, lastTriggeredAt: now };
  });
  return { events, rules: nextRules };
}

export function snapshotsFromBoard(
  indexKey: IndexKey,
  stocks: StockRow[],
  period: PeriodKey,
  indexPrice: number | null,
  indexChangePct: number | null,
  ts = Date.now()
): QuoteSnapshot[] {
  const rows: QuoteSnapshot[] = [
    {
      key: `${indexKey}:INDEX`,
      indexKey,
      symbol: null,
      label: indexKey.toUpperCase(),
      price: indexPrice,
      changePct: indexChangePct,
      ts
    }
  ];
  for (const stock of stocks) {
    const quote = stockQuote(stock, period);
    rows.push({
      key: `${indexKey}:${stock.symbol}`,
      indexKey,
      symbol: stock.symbol,
      label: `${stock.symbol} ${stock.name}`,
      price: quote.price,
      changePct: quote.changePct,
      ts
    });
  }
  return rows;
}
