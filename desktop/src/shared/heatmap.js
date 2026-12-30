(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function stockSize(stock, metric) {
    if (metric === 'marketCap') return Math.max(0, Number(stock.marketCap) || 0);
    const weight = Number(stock.indexWeightPct);
    if (Number.isFinite(weight) && weight > 0) return weight;
    return Math.max(0, Number(stock.marketCap) || 0);
  }

  function groupBySector(stocks, metric = 'weight') {
    const groups = new Map();
    for (const stock of stocks || []) {
      const sector = stock.category || stock.sector || '其他';
      const size = stockSize(stock, metric);
      if (!(size > 0)) continue;
      const group = groups.get(sector) || { sector, size: 0, stocks: [] };
      group.size += size;
      group.stocks.push({ ...stock, size });
      groups.set(sector, group);
    }
    return [...groups.values()].sort((a, b) => b.size - a.size);
  }

  function worstRatio(row, length) {
    const sum = row.reduce((total, item) => total + item.size, 0);
    if (!sum || !length) return Infinity;
    const max = Math.max(...row.map((item) => item.size));
    const min = Math.min(...row.map((item) => item.size));
    return Math.max((length * length * max) / (sum * sum), (sum * sum) / (length * length * min));
  }

  function layoutRow(row, rect, horizontal) {
    const placed = [];
    const sum = row.reduce((total, item) => total + item.size, 0) || 1;
    if (horizontal) {
      const rowHeight = (sum / rect.area) * rect.h;
      let x = rect.x;
      for (const item of row) {
        const w = (item.size / sum) * rect.w;
        placed.push({ ...item, x, y: rect.y, w, h: rowHeight });
        x += w;
      }
      const nextH = Math.max(0, rect.h - rowHeight);
      return { placed, next: { x: rect.x, y: rect.y + rowHeight, w: rect.w, h: nextH, area: rect.w * nextH } };
    }
    const rowWidth = (sum / rect.area) * rect.w;
    let y = rect.y;
    for (const item of row) {
      const h = (item.size / sum) * rect.h;
      placed.push({ ...item, x: rect.x, y, w: rowWidth, h });
      y += h;
    }
    const nextW = Math.max(0, rect.w - rowWidth);
    return { placed, next: { x: rect.x + rowWidth, y: rect.y, w: nextW, h: rect.h, area: nextW * rect.h } };
  }

  function squarify(items, x, y, w, h) {
    const nodes = (items || [])
      .filter((item) => item.size > 0)
      .sort((a, b) => b.size - a.size)
      .map((item) => ({ ...item }));
    const total = nodes.reduce((sum, item) => sum + item.size, 0) || 1;
    const scale = (w * h) / total;
    for (const item of nodes) item.size *= scale;
    const placed = [];
    let rect = { x, y, w, h, area: w * h };
    let row = [];
    while (nodes.length) {
      const next = nodes[0];
      const horizontal = rect.w >= rect.h;
      const length = horizontal ? rect.w : rect.h;
      if (!row.length || worstRatio([...row, next], length) <= worstRatio(row, length)) {
        row.push(nodes.shift());
      } else {
        const laid = layoutRow(row, rect, horizontal);
        placed.push(...laid.placed);
        rect = laid.next;
        row = [];
      }
    }
    if (row.length) placed.push(...layoutRow(row, rect, rect.w >= rect.h).placed);
    return placed;
  }

  function layoutHeatmap(stocks, width, height, metric = 'weight') {
    const sectors = groupBySector(stocks, metric);
    const sectorRects = squarify(
      sectors.map((group) => ({ ...group, size: group.size })),
      0,
      0,
      width,
      height
    );
    const cells = [];
    for (const sector of sectorRects) {
      const labelH = sector.h >= 18 && sector.w >= 36 ? 14 : 0;
      const inner = squarify(
        sector.stocks.map((stock) => ({ ...stock, size: stock.size })),
        sector.x + 1,
        sector.y + labelH,
        Math.max(1, sector.w - 2),
        Math.max(1, sector.h - labelH - 1)
      );
      cells.push({ type: 'sector', sector: sector.sector, x: sector.x, y: sector.y, w: sector.w, h: sector.h });
      for (const cell of inner) {
        cells.push({ type: 'stock', ...cell });
      }
    }
    return cells;
  }

  function heatColor(changePct, convention = 'us') {
    if (!Number.isFinite(changePct) || changePct === 0) return '#243140';
    const up = convention === 'cn' ? changePct < 0 : changePct > 0;
    const intensity = Math.min(1, Math.abs(changePct) / 5);
    if (up) return `rgba(31, 192, 127, ${0.28 + intensity * 0.62})`;
    return `rgba(255, 89, 100, ${0.28 + intensity * 0.62})`;
  }

  return { stockSize, groupBySector, squarify, layoutHeatmap, heatColor };
});
