import type { ChartBounds, KlineRow } from './types';

export interface DayRange {
  key: string;
  start: number;
  end: number;
  index: number;
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function equalDayRanges(rows: KlineRow[]): DayRange[] {
  const rangeMap = new Map<string, { key: string; start: number; end: number }>();
  for (const row of rows) {
    const key = row.dayKey || '';
    if (!key || !Number.isFinite(row.ts)) continue;
    const range = rangeMap.get(key) || { key, start: row.ts, end: row.ts };
    range.start = Math.min(range.start, row.ts);
    range.end = Math.max(range.end, row.ts);
    rangeMap.set(key, range);
  }
  return [...rangeMap.values()]
    .sort((a, b) => a.start - b.start)
    .map((range, index) => ({ ...range, index }));
}

export function isMultiDaySeries(rows: KlineRow[], days?: number | null, multiDay?: boolean | null): boolean {
  if (multiDay || Number(days) > 1) return true;
  return equalDayRanges(rows).length > 1;
}

export function chartRatioForTs(
  ts: number,
  rows: KlineRow[],
  bounds: ChartBounds | null
): number {
  const ranges = equalDayRanges(rows);
  if (ranges.length > 1) {
    const range =
      ranges.find((item) => ts >= item.start && ts <= item.end) ||
      (ts < ranges[0].start ? ranges[0] : ranges[ranges.length - 1]);
    const localSpan = range.end - range.start || 1;
    const localRatio = clampRatio((ts - range.start) / localSpan);
    return (range.index + localRatio) / ranges.length;
  }
  const start = bounds?.start ?? rows[0]?.ts ?? ts;
  const end = bounds?.end ?? rows[rows.length - 1]?.ts ?? ts;
  return clampRatio((ts - start) / Math.max(1, end - start));
}

export function rowIndexForChartRatio(
  rows: KlineRow[],
  bounds: ChartBounds | null,
  ratio: number
): number {
  if (!rows.length) return -1;
  const target = clampRatio(ratio);
  let best = 0;
  let bestDist = Infinity;
  rows.forEach((row, index) => {
    const dist = Math.abs(chartRatioForTs(row.ts, rows, bounds) - target);
    if (dist < bestDist) {
      best = index;
      bestDist = dist;
    }
  });
  return best;
}

export function dayDividerTimestamps(rows: KlineRow[]): number[] {
  const seen = new Set<string>();
  const starts: number[] = [];
  for (const row of rows) {
    const day = row.dayKey || '';
    if (!day || seen.has(day)) continue;
    seen.add(day);
    starts.push(row.ts);
  }
  return starts.slice(1);
}
