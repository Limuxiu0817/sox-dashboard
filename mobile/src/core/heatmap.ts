import type { HeatCell, PeriodKey, StockRow } from './types';
import { stockQuote } from './normalize';

interface TreemapItem {
  id: string;
  label: string;
  sublabel: string;
  value: number;
  changePct: number | null;
  group: string;
}

function worstRatio(row: TreemapItem[], length: number): number {
  const sum = row.reduce((acc, item) => acc + item.value, 0);
  if (!sum || !length) return Infinity;
  let max = 0;
  let min = Infinity;
  for (const item of row) {
    max = Math.max(max, item.value);
    min = Math.min(min, item.value);
  }
  const lengthSq = length * length;
  const sumSq = sum * sum;
  return Math.max((lengthSq * max) / sumSq, sumSq / (lengthSq * min));
}

function layoutRow(
  row: TreemapItem[],
  x: number,
  y: number,
  w: number,
  h: number,
  vertical: boolean,
  cells: HeatCell[]
) {
  const sum = row.reduce((acc, item) => acc + item.value, 0);
  if (vertical) {
    const rowWidth = h === 0 ? 0 : sum / h;
    let offset = y;
    for (const item of row) {
      const cellH = sum === 0 ? 0 : (item.value / sum) * h;
      cells.push({ ...item, x, y: offset, w: rowWidth, h: cellH });
      offset += cellH;
    }
    return { x: x + rowWidth, y, w: w - rowWidth, h };
  }
  const rowHeight = w === 0 ? 0 : sum / w;
  let offset = x;
  for (const item of row) {
    const cellW = sum === 0 ? 0 : (item.value / sum) * w;
    cells.push({ ...item, x: offset, y, w: cellW, h: rowHeight });
    offset += cellW;
  }
  return { x, y: y + rowHeight, w, h: h - rowHeight };
}

export function layoutTreemap(items: TreemapItem[], x: number, y: number, w: number, h: number): HeatCell[] {
  const cells: HeatCell[] = [];
  const usable = items.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  if (!usable.length || w <= 0 || h <= 0) return cells;
  const total = usable.reduce((sum, item) => sum + item.value, 0);
  const scaled = usable.map((item) => ({ ...item, value: (item.value / total) * w * h }));
  let box = { x, y, w, h };
  let row: TreemapItem[] = [];
  const remaining = [...scaled];
  while (remaining.length) {
    const next = remaining[0];
    const vertical = box.w >= box.h;
    const length = vertical ? box.h : box.w;
    if (!row.length || worstRatio([...row, next], length) <= worstRatio(row, length)) {
      row.push(next);
      remaining.shift();
    } else {
      box = layoutRow(row, box.x, box.y, box.w, box.h, vertical, cells);
      row = [];
    }
  }
  if (row.length) layoutRow(row, box.x, box.y, box.w, box.h, box.w >= box.h, cells);
  return cells;
}

export function heatmapItems(
  stocks: StockRow[],
  period: PeriodKey,
  sizeBy: 'weight' | 'cap' = 'weight'
): TreemapItem[] {
  return stocks
    .map((stock) => {
      const quote = stockQuote(stock, period);
      const value = sizeBy === 'cap' ? stock.marketCap ?? 0 : (stock.indexWeight ?? 0) * 10000;
      return {
        id: stock.symbol,
        label: stock.symbol,
        sublabel: stock.name,
        value: value > 0 ? value : 0.0001,
        changePct: quote.changePct,
        group: stock.category || '其他'
      };
    })
    .filter((item) => item.value > 0);
}

export function buildHeatmap(
  stocks: StockRow[],
  period: PeriodKey,
  width: number,
  height: number,
  sizeBy: 'weight' | 'cap' = 'weight'
): HeatCell[] {
  return layoutTreemap(heatmapItems(stocks, period, sizeBy), 0, 0, width, height);
}

export function heatColor(changePct: number | null, colorMode: 'green-up' | 'red-up' = 'green-up'): string {
  if (changePct == null || !Number.isFinite(changePct) || changePct === 0) return '#243140';
  const magnitude = Math.min(1, Math.abs(changePct) / 5);
  const up = colorMode === 'green-up' ? [18, 140, 92] : [176, 42, 54];
  const down = colorMode === 'green-up' ? [176, 42, 54] : [18, 140, 92];
  const tone = changePct > 0 ? up : down;
  const mix = (channel: number, base: number) => Math.round(base + (channel - base) * (0.35 + magnitude * 0.65));
  return `rgb(${mix(tone[0], 28)}, ${mix(tone[1], 40)}, ${mix(tone[2], 52)})`;
}

export function groupHeatmap(stocks: StockRow[], period: PeriodKey): Array<{ group: string; changePct: number | null; weight: number; count: number }> {
  const groups = new Map<string, { weight: number; weightedChange: number; count: number }>();
  for (const stock of stocks) {
    const quote = stockQuote(stock, period);
    const group = stock.category || '其他';
    const weight = stock.indexWeight ?? 0;
    const current = groups.get(group) || { weight: 0, weightedChange: 0, count: 0 };
    current.weight += weight;
    current.count += 1;
    if (quote.changePct != null) current.weightedChange += weight * quote.changePct;
    groups.set(group, current);
  }
  return [...groups.entries()]
    .map(([group, item]) => ({
      group,
      count: item.count,
      weight: item.weight,
      changePct: item.weight > 0 ? item.weightedChange / item.weight : null
    }))
    .sort((a, b) => b.weight - a.weight);
}
