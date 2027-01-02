import { type ChartMode } from '../core/candles';
import { chartRatioForTs, dayDividerTimestamps, rowIndexForChartRatio } from '../core/chart-axis';
import { formatEtClock, formatPct, formatPrice } from '../core/format';
import { inspectChangePct } from '../core/stock-quote';
import type { ChartBounds, ColorMode, KlineRow } from '../core/types';

export interface ChartHit {
  row: KlineRow;
  x: number;
  y: number;
  changePct: number | null;
}

export function computeVwap(rows: KlineRow[]): Array<number | null> {
  let pv = 0;
  let vol = 0;
  return rows.map((row) => {
    const volume = Number(row.volume);
    if (Number.isFinite(volume) && volume > 0) {
      pv += row.close * volume;
      vol += volume;
    }
    return vol > 0 ? pv / vol : null;
  });
}

export function drawMarketChart(
  canvas: HTMLCanvasElement,
  rows: KlineRow[],
  bounds: ChartBounds | null,
  options: {
    colorMode: ColorMode;
    preClose?: number | null;
    vwap?: boolean;
    crosshairIndex?: number | null;
    dark?: boolean;
    mode?: ChartMode;
    axes?: boolean;
    multiDay?: boolean;
  }
) {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 320;
  const height = canvas.clientHeight || 180;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (!rows.length) {
    ctx.fillStyle = '#8aa0b5';
    ctx.font = '13px sans-serif';
    ctx.fillText('暂无分时数据', 16, height / 2);
    return;
  }

  const pad = options.axes ? { l: 54, r: 12, t: 16, b: 28 } : { l: 8, r: 8, t: 12, b: 18 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const candleMode = options.mode === 'candle';
  const closes = rows.map((row) => row.close);
  const ranges = candleMode
    ? rows.flatMap((row) => [Number(row.high ?? row.close), Number(row.low ?? row.close)])
    : closes;
  const vwap = options.vwap && !candleMode ? computeVwap(rows) : [];
  const extras = vwap.filter((value): value is number => value != null);
  const min = Math.min(...ranges, ...extras, options.preClose ?? Infinity);
  const max = Math.max(...ranges, ...extras, options.preClose ?? -Infinity);
  const span = Math.max(0.0001, max - min);
  const xOf = (ts: number) => pad.l + chartRatioForTs(ts, rows, bounds) * plotW;
  const yOf = (price: number) => pad.t + (1 - (price - min) / span) * plotH;

  ctx.strokeStyle = 'rgba(148, 173, 196, 0.12)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 4; i += 1) {
    const y = pad.t + (plotH / 3) * i;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(width - pad.r, y);
    ctx.stroke();
  }

  if (options.axes) {
    ctx.fillStyle = '#8aa0ad';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    for (let i = 0; i < 4; i += 1) {
      const value = max - (span / 3) * i;
      const y = pad.t + (plotH / 3) * i;
      ctx.fillText(formatPrice(value), pad.l - 6, y + 4);
    }
    ctx.textAlign = 'center';
    const tickCount = options.multiDay ? 4 : 5;
    for (let i = 0; i < tickCount; i += 1) {
      const ratio = i / (tickCount - 1);
      const index = rowIndexForChartRatio(rows, bounds, ratio);
      const row = rows[index];
      if (!row) continue;
      const label = options.multiDay ? formatEtClock(row.ts) : formatEtClock(row.ts).slice(6);
      const x = xOf(row.ts);
      ctx.fillText(label, Math.min(width - 28, Math.max(pad.l + 16, x)), height - 8);
    }
    ctx.textAlign = 'left';
  }

  for (const ts of dayDividerTimestamps(rows)) {
    const x = xOf(ts);
    ctx.save();
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = 'rgba(184, 195, 209, 0.85)';
    ctx.lineWidth = 0.9;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, pad.t);
    ctx.lineTo(x, height - pad.b);
    ctx.stroke();
    ctx.restore();
  }

  if (options.preClose && Number.isFinite(options.preClose)) {
    const y = yOf(options.preClose);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(232, 196, 104, 0.55)';
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(width - pad.r, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const last = rows[rows.length - 1].close;
  const up = options.preClose != null ? last >= options.preClose : last >= rows[0].close;
  const upColor = options.colorMode === 'green-up' ? '#1fc07f' : '#ff5964';
  const downColor = options.colorMode === 'green-up' ? '#ff5964' : '#1fc07f';
  const line = up ? upColor : downColor;

  if (candleMode) {
    const slot = plotW / Math.max(rows.length, 1);
    const bodyW = Math.max(2, Math.min(9, slot * 0.62));
    rows.forEach((row) => {
      const open = Number.isFinite(row.open as number) ? Number(row.open) : row.close;
      const high = Number.isFinite(row.high as number) ? Number(row.high) : Math.max(open, row.close);
      const low = Number.isFinite(row.low as number) ? Number(row.low) : Math.min(open, row.close);
      const rising = row.close >= open;
      const color = rising ? upColor : downColor;
      const x = xOf(row.ts);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yOf(high));
      ctx.lineTo(x, yOf(low));
      ctx.stroke();
      const top = yOf(Math.max(open, row.close));
      const bottom = yOf(Math.min(open, row.close));
      const bodyH = Math.max(1.2, bottom - top);
      ctx.fillRect(x - bodyW / 2, top, bodyW, bodyH);
    });
  } else {
    const gradient = ctx.createLinearGradient(0, pad.t, 0, height - pad.b);
    gradient.addColorStop(0, up ? 'rgba(31,192,127,0.28)' : 'rgba(255,89,100,0.28)');
    gradient.addColorStop(1, 'rgba(7,17,22,0)');
    ctx.beginPath();
    rows.forEach((row, index) => {
      const x = xOf(row.ts);
      const y = yOf(row.close);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(rows[rows.length - 1].ts), height - pad.b);
    ctx.lineTo(xOf(rows[0].ts), height - pad.b);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    rows.forEach((row, index) => {
      const x = xOf(row.ts);
      const y = yOf(row.close);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = line;
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  if (options.vwap) {
    ctx.beginPath();
    let started = false;
    vwap.forEach((value, index) => {
      if (value == null) return;
      const x = xOf(rows[index].ts);
      const y = yOf(value);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#f5b942';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  const cross = options.crosshairIndex;
  if (cross != null && rows[cross]) {
    const row = rows[cross];
    const x = xOf(row.ts);
    const y = yOf(row.close);
    ctx.strokeStyle = 'rgba(223, 248, 241, 0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, pad.t);
    ctx.lineTo(x, height - pad.b);
    ctx.moveTo(pad.l, y);
    ctx.lineTo(width - pad.r, y);
    ctx.stroke();
    ctx.save();
    ctx.shadowColor = 'rgba(55, 223, 160, 0.95)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#e8fff6';
    ctx.beginPath();
    ctx.arc(x, y, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(55, 223, 160, 0.9)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x, y, 6.4, 0, Math.PI * 2);
    ctx.stroke();
  }
}

export function hitTestChart(
  canvas: HTMLCanvasElement,
  rows: KlineRow[],
  bounds: ChartBounds | null,
  clientX: number,
  preClose?: number | null,
  axes = false
): ChartHit | null {
  if (!rows.length) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const padL = axes ? 54 : 8;
  const padR = axes ? 12 : 8;
  const plotW = rect.width - padL - padR;
  const ratio = Math.min(1, Math.max(0, (x - padL) / Math.max(1, plotW)));
  const best = rowIndexForChartRatio(rows, bounds, ratio);
  const row = rows[best];
  const changePct = inspectChangePct(row.close, preClose);
  return {
    row,
    x: padL + chartRatioForTs(row.ts, rows, bounds) * plotW,
    y: 0,
    changePct
  };
}

export function crosshairLabel(hit: ChartHit, mode: ChartMode = 'line'): string {
  if (mode === 'candle') {
    const open = hit.row.open ?? hit.row.close;
    const high = hit.row.high ?? hit.row.close;
    const low = hit.row.low ?? hit.row.close;
    return `${formatEtClock(hit.row.ts)}  开${formatPrice(open)} 高${formatPrice(high)} 低${formatPrice(low)} 收${formatPrice(hit.row.close)}  ${formatPct(hit.changePct)}`;
  }
  return `${formatEtClock(hit.row.ts)}  ${formatPrice(hit.row.close)}  ${formatPct(hit.changePct)}`;
}
