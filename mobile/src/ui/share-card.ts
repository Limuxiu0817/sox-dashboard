import type { ColorMode } from '../core/types';
import type { ShareCardModel } from '../core/brief';

export function renderShareCard(model: ShareCardModel, colorMode: ColorMode): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const gradient = ctx.createLinearGradient(0, 0, 1080, 1440);
  gradient.addColorStop(0, '#0a141a');
  gradient.addColorStop(0.55, '#101c21');
  gradient.addColorStop(1, '#071116');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1080, 1440);

  ctx.strokeStyle = 'rgba(55, 223, 160, 0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(120, 78);
  ctx.bezierCurveTo(280, 28, 420, 28, 540, 78);
  ctx.bezierCurveTo(660, 128, 800, 128, 960, 78);
  ctx.stroke();

  ctx.fillStyle = '#e8fff6';
  ctx.font = '700 72px sans-serif';
  ctx.fillText(model.title, 80, 214);
  ctx.fillStyle = '#8fb8ad';
  ctx.font = '32px sans-serif';
  ctx.fillText(model.subtitle, 80, 300);
  ctx.fillStyle = '#d7e6ef';
  ctx.font = '28px sans-serif';
  ctx.fillText(model.stamp, 80, 348);

  ctx.fillStyle = '#12352b';
  roundRect(ctx, 80, 372, 280, 64, 32);
  ctx.fill();
  ctx.fillStyle = '#37dfa0';
  ctx.font = '600 28px sans-serif';
  ctx.fillText(model.badge, 108, 414);

  model.rows.forEach((row, index) => {
    const y = 500 + index * 180;
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    roundRect(ctx, 80, y, 920, 150, 28);
    ctx.fill();
    ctx.fillStyle = '#d7e6ef';
    ctx.font = '600 34px sans-serif';
    ctx.fillText(row.label, 112, y + 58);
    ctx.fillStyle = '#f4fbff';
    ctx.font = '700 48px sans-serif';
    ctx.fillText(row.price, 112, y + 118);
    const up = (row.changePct ?? 0) > 0;
    const down = (row.changePct ?? 0) < 0;
    const upColor = colorMode === 'green-up' ? '#1fc07f' : '#ff5964';
    const downColor = colorMode === 'green-up' ? '#ff5964' : '#1fc07f';
    ctx.fillStyle = up ? upColor : down ? downColor : '#98a6b5';
    ctx.font = '600 36px sans-serif';
    ctx.fillText(row.change, 560, y + 96);
  });

  ctx.fillStyle = '#6f8796';
  ctx.font = '26px sans-serif';
  ctx.fillText(model.footer, 80, 1360);
  return canvas.toDataURL('image/png');
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
