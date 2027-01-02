import { chartRatioForTs, rowIndexForChartRatio } from './chart-axis';
import { formatPrice } from './format';
import { indexQuote } from './replay';
import type { ChartBounds, DisplayQuote, IndexKlinePayload, KlineRow } from './types';

export const DEFAULT_TICK_COUNT = 49;

export interface InspectState {
  active: boolean;
  ratio: number;
  tick: number;
  rowIndex: number;
}

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function tickIndexForRatio(ratio: number, tickCount = DEFAULT_TICK_COUNT): number {
  const count = Math.max(2, Math.floor(tickCount));
  return Math.round(clampRatio(ratio) * (count - 1));
}

export function ratioForTick(tick: number, tickCount = DEFAULT_TICK_COUNT): number {
  const count = Math.max(2, Math.floor(tickCount));
  const index = Math.min(count - 1, Math.max(0, Math.round(tick)));
  return index / (count - 1);
}

export function crossedDetent(previousTick: number | null, nextTick: number): boolean {
  return previousTick != null && previousTick !== nextTick;
}

export function sessionDateLabel(ts: number | null | undefined, dayKey?: string | null): string {
  if (dayKey && /^\d{4}-(\d{2})-(\d{2})$/.test(dayKey)) return `${dayKey.slice(5, 7)}/${dayKey.slice(8, 10)}`;
  if (!Number.isFinite(ts as number)) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(ts as number));
  const month = parts.find((part) => part.type === 'month')?.value || '';
  const day = parts.find((part) => part.type === 'day')?.value || '';
  return month && day ? `${month}/${day}` : '';
}

export function sessionTimeLabel(ts: number | null | undefined, multiDay = false, dayKey?: string | null): string {
  if (!Number.isFinite(ts as number)) return multiDay ? '--/-- --:--' : '--:--';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date(ts as number));
  const hour = parts.find((part) => part.type === 'hour')?.value || '--';
  const minute = parts.find((part) => part.type === 'minute')?.value || '--';
  const clock = `${hour}:${minute}`;
  if (!multiDay) return clock;
  const date = sessionDateLabel(ts, dayKey);
  return date ? `${date} ${clock}` : clock;
}

export function inspectClockLabel(
  ts: number | null | undefined,
  options: { multiDay?: boolean; dayKey?: string | null } = {}
): string {
  return `回看 ${sessionTimeLabel(ts, Boolean(options.multiDay), options.dayKey)} 美东`;
}

export function rowIndexForRatio(rows: KlineRow[], bounds: ChartBounds | null, ratio: number): number {
  return rowIndexForChartRatio(rows, bounds, ratio);
}

export function ratioForRow(rows: KlineRow[], bounds: ChartBounds | null, rowIndex: number): number {
  if (!rows.length || rowIndex < 0) return 1;
  const ts = rows[Math.min(rows.length - 1, rowIndex)]?.ts;
  if (!Number.isFinite(ts)) return 1;
  return chartRatioForTs(ts, rows, bounds);
}

export function inspectQuote(
  payload: IndexKlinePayload | null,
  session: string | null | undefined,
  row: KlineRow | null | undefined
): DisplayQuote {
  return indexQuote(payload, session, row ?? null);
}

export function liveQuote(payload: IndexKlinePayload | null, session: string | null | undefined): DisplayQuote {
  return indexQuote(payload, session);
}

export function createInspectState(): InspectState {
  return { active: false, ratio: 1, tick: DEFAULT_TICK_COUNT - 1, rowIndex: -1 };
}

export function beginInspect(
  rows: KlineRow[],
  bounds: ChartBounds | null,
  ratio: number,
  tickCount = DEFAULT_TICK_COUNT
): InspectState {
  const nextRatio = clampRatio(ratio);
  const rowIndex = rowIndexForRatio(rows, bounds, nextRatio);
  return {
    active: true,
    ratio: nextRatio,
    tick: tickIndexForRatio(nextRatio, tickCount),
    rowIndex
  };
}

export function moveInspect(
  previous: InspectState,
  rows: KlineRow[],
  bounds: ChartBounds | null,
  ratio: number,
  tickCount = DEFAULT_TICK_COUNT
): { state: InspectState; crossed: boolean } {
  const next = beginInspect(rows, bounds, ratio, tickCount);
  return { state: next, crossed: crossedDetent(previous.active ? previous.tick : null, next.tick) };
}

export function endInspect(tickCount = DEFAULT_TICK_COUNT): InspectState {
  return {
    active: false,
    ratio: 1,
    tick: Math.max(2, tickCount) - 1,
    rowIndex: -1
  };
}

export function quoteChanged(before: DisplayQuote, after: DisplayQuote): boolean {
  return formatPrice(before.price) !== formatPrice(after.price) || before.changePct !== after.changePct;
}
