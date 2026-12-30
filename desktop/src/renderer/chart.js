(function (root) {
  function cssVar(name, fallback) {
    return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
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
    const range = max - min || 1;
    const bounds = options.bounds;
    const start = bounds && Number.isFinite(bounds.start) ? bounds.start : valid[0].ts;
    const end = bounds && Number.isFinite(bounds.end) ? bounds.end : valid[valid.length - 1].ts;
    const span = end - start || 1;
    const pad = { left: 58, right: 12, top: 14, bottom: 12 };
    const chartW = width - pad.left - pad.right;
    const chartH = height - pad.top - pad.bottom;
    const xAt = (ts) => pad.left + Math.min(1, Math.max(0, (ts - start) / span)) * chartW;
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
      ctx.fillStyle = muted;
      ctx.fillText('昨收', pad.left + 4, Math.max(12, y - 6));
    }

    ctx.beginPath();
    valid.forEach((row, index) => {
      const x = xAt(row.ts);
      const y = yAt(row.close);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = line;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(xAt(valid[valid.length - 1].ts), height - pad.bottom);
    ctx.lineTo(xAt(valid[0].ts), height - pad.bottom);
    ctx.closePath();
    ctx.fillStyle = `${line}33`;
    ctx.fill();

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
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText('VWAP', pad.left + 4, Math.min(height - 4, y + 12));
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

  root.ZPW = Object.assign(root.ZPW || {}, { drawChart });
})(typeof globalThis !== 'undefined' ? globalThis : this);
