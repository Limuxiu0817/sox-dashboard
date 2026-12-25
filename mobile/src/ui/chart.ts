import { formatEtClock, formatPct, formatPrice } from '../core/format';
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

  const pad = { l: 8, r: 8, t: 12, b: 18 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const closes = rows.map((row) => row.close);
  const vwap = options.vwap ? computeVwap(rows) : [];
  const extras = vwap.filter((value): value is number => value != null);
  const min = Math.min(...closes, ...extras, options.preClose ?? Infinity);
  const max = Math.max(...closes, ...extras, options.preClose ?? -Infinity);
  const span = Math.max(0.0001, max - min);
  const start = bounds?.start ?? rows[0].ts;
  const end = bounds?.end ?? rows[rows.length - 1].ts;
  const xOf = (ts: number) => pad.l + ((ts - start) / Math.max(1, end - start)) * plotW;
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
    ctx.fillStyle = '#e8fff6';
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function hitTestChart(
  canvas: HTMLCanvasElement,
  rows: KlineRow[],
  bounds: ChartBounds | null,
  clientX: number,
  preClose?: number | null
): ChartHit | null {
  if (!rows.length) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const padL = 8;
  const padR = 8;
  const plotW = rect.width - padL - padR;
  const start = bounds?.start ?? rows[0].ts;
  const end = bounds?.end ?? rows[rows.length - 1].ts;
  const ratio = Math.min(1, Math.max(0, (x - padL) / Math.max(1, plotW)));
  const target = start + ratio * (end - start);
  let best = 0;
  let bestDist = Infinity;
  rows.forEach((row, index) => {
    const dist = Math.abs(row.ts - target);
    if (dist < bestDist) {
      best = index;
      bestDist = dist;
    }
  });
  const row = rows[best];
  const changePct = preClose && preClose > 0 ? ((row.close - preClose) / preClose) * 100 : null;
  return {
    row,
    x: padL + ((row.ts - start) / Math.max(1, end - start)) * plotW,
    y: 0,
    changePct
  };
}

export function crosshairLabel(hit: ChartHit): string {
  return `${formatEtClock(hit.row.ts)}  ${formatPrice(hit.row.close)}  ${formatPct(hit.changePct)}`;
}
