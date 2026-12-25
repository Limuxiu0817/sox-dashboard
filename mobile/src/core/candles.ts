import type { KlineRow } from './types';

export type ChartMode = 'line' | 'candle';

const NICE_BUCKETS = [60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000];

export function rowHasRange(row: KlineRow): boolean {
  const high = Number(row.high);
  const low = Number(row.low);
  return Number.isFinite(high) && Number.isFinite(low) && high > low;
}

export function hasNativeOhlc(rows: KlineRow[]): boolean {
  if (!rows.length) return false;
  const ranged = rows.filter(rowHasRange).length;
  return ranged / rows.length >= 0.35;
}

export function chooseBucketMs(rows: KlineRow[], targetBars = 56): number {
  if (rows.length < 2) return 5 * 60_000;
  const span = Math.max(60_000, rows[rows.length - 1].ts - rows[0].ts);
  const raw = span / Math.max(8, targetBars);
  return NICE_BUCKETS.find((bucket) => bucket >= raw) ?? NICE_BUCKETS[NICE_BUCKETS.length - 1];
}

export function aggregateCandles(rows: KlineRow[], bucketMs = chooseBucketMs(rows)): KlineRow[] {
  if (!rows.length) return [];
  const buckets = new Map<number, KlineRow[]>();
  for (const row of rows) {
    const key = Math.floor(row.ts / bucketMs) * bucketMs;
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, group]) => {
      const first = group[0];
      const last = group[group.length - 1];
      const highs = group.map((row) => Number(row.high ?? row.close)).filter(Number.isFinite);
      const lows = group.map((row) => Number(row.low ?? row.close)).filter(Number.isFinite);
      const open = Number.isFinite(first.open as number) ? Number(first.open) : first.close;
      return {
        time: last.time,
        ts: last.ts,
        open,
        high: Math.max(...highs, open, last.close),
        low: Math.min(...lows, open, last.close),
        close: last.close,
        volume: group.reduce((sum, row) => sum + (Number(row.volume) || 0), 0) || null,
        dayKey: last.dayKey,
        regularClosePoint: group.some((row) => row.regularClosePoint),
        sessionBase: last.sessionBase ?? first.sessionBase ?? null,
        bucketStart: start
      } as KlineRow;
    });
}

export function toCandleRows(rows: KlineRow[], targetBars = 56): KlineRow[] {
  if (!rows.length) return [];
  if (hasNativeOhlc(rows) && rows.length <= targetBars + 8) return rows;
  return aggregateCandles(rows, chooseBucketMs(rows, targetBars));
}

export function displayRows(rows: KlineRow[], mode: ChartMode): KlineRow[] {
  return mode === 'candle' ? toCandleRows(rows) : rows;
}

export function candleChangePct(row: KlineRow, preClose?: number | null): number | null {
  const base = Number.isFinite(row.open as number) ? Number(row.open) : preClose;
  if (!Number.isFinite(base as number) || !base) return null;
  return ((row.close - Number(base)) / Number(base)) * 100;
}
