(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function cssVar(name, fallback) {
    if (typeof document === 'undefined') return fallback;
    return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
  }

  function placeChartLabels(items, options = {}) {
    const minGap = Number.isFinite(options.minGap) ? options.minGap : 13;
    const top = Number.isFinite(options.top) ? options.top : 12;
    const bottom = Number.isFinite(options.bottom) ? options.bottom : 200;
    const placed = (items || [])
      .filter((item) => item && Number.isFinite(item.y))
      .map((item) => ({
        ...item,
        labelY: item.prefer === 'below' ? item.y + 12 : item.y - 6
      }))
      .sort((a, b) => a.labelY - b.labelY || a.y - b.y);

    for (let i = 1; i < placed.length; i += 1) {
      if (placed[i].labelY - placed[i - 1].labelY < minGap) {
        placed[i].labelY = placed[i - 1].labelY + minGap;
      }
    }
    if (placed.length) {
      const overflow = placed[placed.length - 1].labelY - (bottom - 2);
      if (overflow > 0) {
        for (const item of placed) item.labelY -= overflow;
      }
      const underflow = top - placed[0].labelY;
      if (underflow > 0) {
        for (const item of placed) item.labelY += underflow;
      }
    }
    return placed;
  }

  function splitRowsByDay(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const sorted = [...rows].sort((a, b) => a.ts - b.ts);
    const segments = [];
    let segment = [];
    let previous = null;
    for (const row of sorted) {
      if (previous && row.ts - previous.ts > 10 * 60 * 1000) {
        if (segment.length) segments.push(segment);
        segment = [];
      }
      segment.push(row);
      previous = row;
    }
    if (segment.length) segments.push(segment);
    return segments;
  }

  function buildEqualDayRanges(rows, multiDay) {
    if (!multiDay) return [];
    const rangeMap = new Map();
    for (const row of rows || []) {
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

  function chartXAt(time, options = {}) {
    const padLeft = Number.isFinite(options.padLeft) ? options.padLeft : 0;
    const chartWidth = Number.isFinite(options.chartWidth) ? options.chartWidth : 1;
    const equalDayRanges = options.equalDayRanges || [];
    if (equalDayRanges.length > 1) {
      const range =
        equalDayRanges.find((item) => time >= item.start && time <= item.end) ||
        (time < equalDayRanges[0].start ? equalDayRanges[0] : equalDayRanges[equalDayRanges.length - 1]);
      const localSpan = range.end - range.start || 1;
      const localRatio = Math.min(1, Math.max(0, (time - range.start) / localSpan));
      return padLeft + ((range.index + localRatio) / equalDayRanges.length) * chartWidth;
    }
    const start = Number.isFinite(options.start) ? options.start : 0;
    const span = Number.isFinite(options.span) && options.span ? options.span : 1;
    return padLeft + Math.min(1, Math.max(0, (time - start) / span)) * chartWidth;
  }

  function drawLabel(ctx, text, x, y, color) {
    const width = Math.ceil(ctx.measureText(text).width) + 8;
    const height = 14;
    const top = y - 11;
    ctx.fillStyle = 'rgba(7, 13, 18, 0.88)';
    ctx.fillRect(x - 2, top, width, height);
    ctx.fillStyle = color;
    ctx.fillText(text, x + 2, y);
  }

  function drawChart(canvas, rows, options = {}) {
    const shell = canvas.parentElement;
    const width = Math.max(1, shell.clientWidth);
    const height = Math.max(1, shell.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const valid = (rows || []).filter((row) => Number.isFinite(row.close) && Number.isFinite(row.ts));
    if (!valid.length) return { points: [], valid: [] };

    const preClose = Number.isFinite(options.preClose) ? options.preClose : null;
    const values = valid.map((row) => row.close);
    let min = Math.min(...values);
    let max = Math.max(...values);
    const padValue = Math.max(max - min, Math.max(Math.abs(min), Math.abs(max), 1) * 0.0015) * 0.12;
    min -= padValue;
    max += padValue;
    if (preClose !== null) {
      min = Math.min(min, preClose);
      max = Math.max(max, preClose);
    }
    if (Number.isFinite(options.vwap)) {
      min = Math.min(min, options.vwap);
      max = Math.max(max, options.vwap);
    }
    const range = max - min || 1;
    const bounds = options.bounds;
    const start = bounds && Number.isFinite(bounds.start) ? bounds.start : valid[0].ts;
    const end = bounds && Number.isFinite(bounds.end) ? bounds.end : valid[valid.length - 1].ts;
    const span = end - start || 1;
    const pad = { left: 58, right: 12, top: 14, bottom: 12 };
    const chartW = width - pad.left - pad.right;
    const chartH = height - pad.top - pad.bottom;
    const equalDayRanges = buildEqualDayRanges(valid, Boolean(options.multiDay));
    const xAt = (ts) =>
      chartXAt(ts, {
        padLeft: pad.left,
        chartWidth: chartW,
        equalDayRanges,
        start,
        span
      });
    const yAt = (value) => pad.top + ((max - value) / range) * chartH;
    const up = cssVar('--up', '#1fc07f');
    const down = cssVar('--down', '#ff5964');
    const muted = cssVar('--muted', '#8ea0b3');
    const grid = cssVar('--border', '#243140');
    const last = values[values.length - 1];
    const line = preClose !== null && last < preClose ? down : up;

    ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = muted;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const y = pad.top + (i / 4) * chartH;
      const value = max - (i / 4) * range;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.fillText(value.toFixed(2), 6, y + 4);
    }

    if (preClose !== null) {
      const y = yAt(preClose);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = muted;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.restore();
    }

    if (equalDayRanges.length > 1) {
      const seenDays = new Set();
      const dayStarts = [];
      for (const row of valid) {
        const day = row.dayKey || '';
        if (!day || seenDays.has(day)) continue;
        seenDays.add(day);
        dayStarts.push(row.ts);
      }
      for (const timestamp of dayStarts.slice(1)) {
        const x = xAt(timestamp);
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.strokeStyle = '#b8c3d1';
        ctx.lineWidth = 0.9;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, pad.top);
        ctx.lineTo(x, height - pad.bottom);
        ctx.stroke();
        ctx.restore();
      }
    }

    const segments = options.multiDay ? splitRowsByDay(valid) : [valid];
    for (const segment of segments) {
      if (segment.length <= 1) continue;
      ctx.beginPath();
      segment.forEach((row, index) => {
        const x = xAt(row.ts);
        const y = yAt(row.close);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = line;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineTo(xAt(segment[segment.length - 1].ts), height - pad.bottom);
      ctx.lineTo(xAt(segment[0].ts), height - pad.bottom);
      ctx.closePath();
      ctx.fillStyle = `${line}33`;
      ctx.fill();
    }

    const high = Math.max(...values);
    const low = Math.min(...values);
    const highRow = valid.find((row) => row.close === high);
    const lowRow = valid.find((row) => row.close === low);
    ctx.fillStyle = cssVar('--marker', '#ffbf4a');
    if (highRow) {
      ctx.beginPath();
      ctx.arc(xAt(highRow.ts), yAt(highRow.close), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (lowRow) {
      ctx.beginPath();
      ctx.arc(xAt(lowRow.ts), yAt(lowRow.close), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (Number.isFinite(options.vwap)) {
      const y = yAt(options.vwap);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.restore();
    }

    const labels = [];
    if (preClose !== null) {
      labels.push({
        text: options.baselineLabel || '昨收',
        y: yAt(preClose),
        color: muted,
        prefer: Number.isFinite(options.vwap) && yAt(options.vwap) <= yAt(preClose) ? 'below' : 'above'
      });
    }
    if (Number.isFinite(options.vwap)) {
      labels.push({
        text: 'VWAP',
        y: yAt(options.vwap),
        color: '#7dd3fc',
        prefer: preClose !== null && yAt(options.vwap) <= yAt(preClose) ? 'above' : 'below'
      });
    }
    for (const label of placeChartLabels(labels, { top: pad.top + 10, bottom: height - pad.bottom })) {
      drawLabel(ctx, label.text, pad.left + 4, label.labelY, label.color);
    }

    const points = valid.map((row) => ({ ...row, x: xAt(row.ts), y: yAt(row.close) }));
    if (options.hoverX != null) {
      const nearest = points.reduce((best, point) =>
        Math.abs(point.x - options.hoverX) < Math.abs(best.x - options.hoverX) ? point : best
      );
      ctx.strokeStyle = muted;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(nearest.x, pad.top);
      ctx.lineTo(nearest.x, height - pad.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = line;
      ctx.beginPath();
      ctx.arc(nearest.x, nearest.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      return { points, valid, nearest, high, low };
    }
    return { points, valid, high, low };
  }

  return { drawChart, placeChartLabels, splitRowsByDay, buildEqualDayRanges, chartXAt };
});
