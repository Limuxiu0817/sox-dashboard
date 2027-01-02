const BOARD_ORDER = ['sox', 'ndx', 'ai', 'top10'];
const KIND_NAMES = {
  price_above: '价格上破',
  price_below: '价格下破',
  change_pct: '涨跌幅阈值',
  surge: '短时急拉',
  plunge: '短时急跌'
};

const state = {
  settings: null,
  snapshot: null,
  board: 'sox',
  view: 'board',
  period: 'full',
  days: 1,
  sortKey: 'changePct',
  sortDir: 'desc',
  query: '',
  selected: null,
  inspectorPeriod: 'full',
  indexKline: null,
  stockKline: null,
  hoverIndexX: null,
  hoverStockX: null,
  indexRequestId: 0,
  stockRequestId: 0,
  periodManual: false,
  watchlist: [],
  alerts: { rules: [], log: [] },
  unreadAlerts: 0,
  heatMetric: 'weight',
  heatmapCells: [],
  contribHits: [],
  immersive: false,
  inspectorManualCollapsed: false,
  metaCache: {},
  stockMeta: null
};

const els = {
  sessionPill: document.getElementById('sessionPill'),
  replayPill: document.getElementById('replayPill'),
  connDot: document.getElementById('connDot'),
  connText: document.getElementById('connText'),
  clocks: document.getElementById('clocks'),
  pinBtn: document.getElementById('pinBtn'),
  alertBadge: document.getElementById('alertBadge'),
  alertBanner: document.getElementById('alertBanner'),
  boardKicker: document.getElementById('boardKicker'),
  boardName: document.getElementById('boardName'),
  kpiPrice: document.getElementById('kpiPrice'),
  kpiBasis: document.getElementById('kpiBasis'),
  kpiChangePct: document.getElementById('kpiChangePct'),
  kpiChangeVal: document.getElementById('kpiChangeVal'),
  kpiSource: document.getElementById('kpiSource'),
  kpiHigh: document.getElementById('kpiHigh'),
  kpiLow: document.getElementById('kpiLow'),
  kpiOpen: document.getElementById('kpiOpen'),
  kpiAvg: document.getElementById('kpiAvg'),
  kpiPrev: document.getElementById('kpiPrev'),
  kpiAmp: document.getElementById('kpiAmp'),
  kpiYearHigh: document.getElementById('kpiYearHigh'),
  kpiYearLow: document.getElementById('kpiYearLow'),
  kpiAdv: document.getElementById('kpiAdv'),
  kpiDec: document.getElementById('kpiDec'),
  kpiUnch: document.getElementById('kpiUnch'),
  kpiCount: document.getElementById('kpiCount'),
  kpiWeight: document.getElementById('kpiWeight'),
  marketNotice: document.getElementById('marketNotice'),
  indexChart: document.getElementById('indexChart'),
  indexTooltip: document.getElementById('indexTooltip'),
  indexChartEmpty: document.getElementById('indexChartEmpty'),
  indexChartNotice: document.getElementById('indexChartNotice'),
  indexVwap: document.getElementById('indexVwap'),
  indexHighMark: document.getElementById('indexHighMark'),
  indexLowMark: document.getElementById('indexLowMark'),
  chartStart: document.getElementById('chartStart'),
  chartEnd: document.getElementById('chartEnd'),
  tableBody: document.getElementById('tableBody'),
  tableTitle: document.getElementById('tableTitle'),
  searchInput: document.getElementById('searchInput'),
  inspector: document.getElementById('inspector'),
  inspSymbol: document.getElementById('inspSymbol'),
  inspName: document.getElementById('inspName'),
  inspPrice: document.getElementById('inspPrice'),
  inspChange: document.getElementById('inspChange'),
  inspChangeVal: document.getElementById('inspChangeVal'),
  inspMeta: document.getElementById('inspMeta'),
  inspVwap: document.getElementById('inspVwap'),
  inspHigh: document.getElementById('inspHigh'),
  inspLow: document.getElementById('inspLow'),
  inspStar: document.getElementById('inspStar'),
  stockChart: document.getElementById('stockChart'),
  stockTooltip: document.getElementById('stockTooltip'),
  stockChartEmpty: document.getElementById('stockChartEmpty'),
  stockChartNotice: document.getElementById('stockChartNotice'),
  stockChartRetry: document.getElementById('stockChartRetry'),
  inspHistory: document.getElementById('inspHistory'),
  alertPauseNotice: document.getElementById('alertPauseNotice'),
  settingsBackdrop: document.getElementById('settingsBackdrop'),
  shell: document.querySelector('.shell'),
  boardView: document.getElementById('boardView'),
  watchView: document.getElementById('watchView'),
  heatmapView: document.getElementById('heatmapView'),
  contribView: document.getElementById('contribView'),
  alertsView: document.getElementById('alertsView'),
  briefView: document.getElementById('briefView'),
  watchBody: document.getElementById('watchBody'),
  heatmapCanvas: document.getElementById('heatmapCanvas'),
  heatmapTooltip: document.getElementById('heatmapTooltip'),
  heatmapTitle: document.getElementById('heatmapTitle'),
  contribCanvas: document.getElementById('contribCanvas'),
  contribTitle: document.getElementById('contribTitle'),
  contribLeaders: document.getElementById('contribLeaders'),
  contribLaggards: document.getElementById('contribLaggards'),
  alertRulesBody: document.getElementById('alertRulesBody'),
  alertLogBody: document.getElementById('alertLogBody'),
  briefText: document.getElementById('briefText'),
  shareCard: document.getElementById('shareCard')
};

function readableError(error) {
  const text = String(error?.message || error || '读取失败');
  if (/fetch failed|Connect Timeout|ECONNRESET|network/i.test(text)) return '行情接口暂时连不上，请稍后重试';
  return text.replace(/^Error invoking remote method '[^']+':\s*/i, '');
}

function applyTheme(settings) {
  document.body.classList.toggle('theme-cn', settings?.colorConvention === 'cn');
  document.body.classList.toggle('theme-us', settings?.colorConvention !== 'cn');
}

function currentBundle() {
  return state.snapshot?.boards?.[state.board] || {};
}

function currentData() {
  return currentBundle().data || null;
}

function setMetric(el, text, value) {
  el.textContent = text;
  el.className = ZPW.metricClass(value);
}

function setBreadth(el, value, tone) {
  el.textContent = ZPW.formatInteger(value);
  el.className = Number.isFinite(value) ? tone : 'flat';
}

function syncInspectorPanel() {
  const collapsed = !state.selected || state.inspectorManualCollapsed;
  els.shell.classList.toggle('inspector-collapsed', collapsed);
  const expand = document.getElementById('inspExpand');
  if (expand) expand.hidden = !(collapsed && state.selected);
}

function starLabel(symbol) {
  return ZPW.isWatched(state.watchlist, state.board, symbol) ? '★' : '☆';
}

function renderChrome() {
  const data = currentData();
  const kline = state.indexKline;
  const session = data?.session || state.snapshot?.session || 'closed';
  const live = session !== 'closed' && kline?.tradingDay !== false;
  els.sessionPill.textContent = data?.sessionLabel || ZPW.PERIOD_NAMES[session] || '休市';
  els.sessionPill.classList.toggle('live', live);
  const replay = ZPW.isReplay(session, kline);
  els.replayPill.hidden = !replay;
  els.replayPill.textContent = replay ? ZPW.replayBadge(kline) : '';
  els.connDot.className = `conn-dot ${state.snapshot?.connected ? 'ok' : 'err'}`;
  els.connText.textContent = state.snapshot?.connected ? data?.source || '已连接' : state.snapshot?.error || '连接中断';
  els.clocks.textContent = `美东 ${data?.etTime || '--'} · 北京 ${data?.beijingLabel || '--'}`;
  els.pinBtn.classList.toggle('active', Boolean(state.settings?.alwaysOnTop));
  els.alertBadge.hidden = !state.unreadAlerts;
  els.alertBadge.textContent = String(state.unreadAlerts || 0);
}

function breadthFromStocks(stocks, period) {
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  for (const stock of stocks || []) {
    const change = ZPW.displayStockQuote(stock, period).changePct;
    if (!Number.isFinite(change)) continue;
    if (change > 0) advances += 1;
    else if (change < 0) declines += 1;
    else unchanged += 1;
  }
  return { advances, declines, unchanged };
}

function renderKpis() {
  const data = currentData();
  const kline = state.indexKline;
  const meta = ZPW.BOARD_META[state.board];
  const periodName = state.days > 1 ? `${state.days}日` : ZPW.PERIOD_NAMES[state.period] || '全天';
  els.boardKicker.textContent = `${meta.short} · ${periodName}`;
  els.boardName.textContent = data?.indexTitle || meta.name;
  const quote = ZPW.indexQuote(data?.session, kline || { period: state.period, days: state.days, multiDay: state.days > 1 });
  els.kpiPrice.textContent = ZPW.formatPrice(quote.price);
  setMetric(els.kpiChangePct, ZPW.formatPct(quote.changePct), quote.changePct);
  setMetric(els.kpiChangeVal, ZPW.formatChangeValue(quote.changeValue), quote.changeValue);
  els.kpiPrice.className = ZPW.metricClass(quote.changePct);
  const basis = ZPW.indexQuoteBasis(
    data?.session,
    kline || { period: state.period, days: state.days, multiDay: state.days > 1 }
  );
  els.kpiBasis.hidden = !basis;
  els.kpiBasis.textContent = basis;
  const coverage =
    kline?.estimated && Number.isFinite(kline.estimatedCoverage)
      ? ` · 覆盖 ${(kline.estimatedCoverage * 100).toFixed(0)}%`
      : '';
  els.kpiSource.textContent = kline
    ? `${kline.source || '指数分时'}${coverage}${kline.stale ? ' · 数据延迟' : ''}`
    : state.board === 'top10'
      ? '按总市值排序 · 无独立指数曲线'
      : '正在读取指数分时';
  els.kpiHigh.textContent = ZPW.formatPrice(kline?.rangeHigh);
  els.kpiLow.textContent = ZPW.formatPrice(kline?.rangeLow);
  els.kpiOpen.textContent = ZPW.formatPrice(kline?.openPrice);
  els.kpiAvg.textContent = ZPW.formatPrice(kline?.averagePrice);
  els.kpiPrev.textContent = ZPW.formatPrice(quote.preClose);
  els.kpiAmp.textContent = Number.isFinite(kline?.amplitude) ? `${kline.amplitude.toFixed(2)}%` : '--';
  els.kpiYearHigh.textContent = ZPW.formatPrice(kline?.week52High);
  els.kpiYearLow.textContent = ZPW.formatPrice(kline?.week52Low);
  const breadth =
    state.days > 1 || kline?.multiDay
      ? ZPW.resolveIndexBreadth(kline, data?.stocks, state.period, state.days)
      : kline && Number.isFinite(kline.advances)
        ? kline
        : breadthFromStocks(data?.stocks, state.period);
  setBreadth(els.kpiAdv, breadth.advances, 'positive');
  setBreadth(els.kpiDec, breadth.declines, 'negative');
  setBreadth(els.kpiUnch, breadth.unchanged, 'flat');
  els.kpiCount.textContent = ZPW.formatInteger(data?.constituentCount);
  const weight = data?.indexWeightMeta;
  els.kpiWeight.textContent = weight
    ? `权重来源 ${weight.weightSource || '--'} · ${weight.weightDate || '日期未知'} · 名单 ${weight.constituentSource || '--'}`
    : '权重来源 --';
}

function renderNotice() {
  const data = currentData();
  const text = ZPW.formatMarketNotice(state.indexKline, {
    session: data?.session,
    multiDay: state.days > 1
  });
  const flags = [];
  if (state.indexKline?.stale) flags.push('指数分时为延迟数据');
  if (state.indexKline?.partial) flags.push('指数分时不完整');
  if (state.indexKline?.error) flags.push(state.indexKline.error);
  const notice = [text, ...flags].filter(Boolean).join(' · ');
  els.marketNotice.hidden = !notice;
  els.marketNotice.textContent = notice;
}

function hoverChange(price, preClose) {
  if (!Number.isFinite(price) || !Number.isFinite(preClose) || preClose <= 0) return '';
  return `  ${ZPW.formatPct(((price - preClose) / preClose) * 100)}`;
}

function drawIndex() {
  const kline = state.indexKline;
  const data = currentData();
  const quote = ZPW.indexQuote(data?.session, kline || {});
  const vwap = ZPW.computeVwap(kline?.rows || []);
  els.indexVwap.textContent = ZPW.formatPrice(vwap);
  const result = ZPW.drawChart(els.indexChart, kline?.rows || [], {
    preClose: quote.preClose,
    baselineLabel: '昨收',
    bounds: kline?.bounds,
    vwap,
    hoverX: state.hoverIndexX,
    multiDay: state.days > 1 || Boolean(kline?.multiDay)
  });
  els.indexHighMark.textContent = ZPW.formatPrice(result.high);
  els.indexLowMark.textContent = ZPW.formatPrice(result.low);
  const hasRows = Boolean(kline?.rows?.length);
  els.indexChartEmpty.hidden = hasRows;
  els.indexChartEmpty.textContent = state.board === 'top10' ? '市值前十五不绘制指数分时' : '该时段暂无指数分时';
  if (kline?.bounds) {
    els.chartStart.textContent = ZPW.formatIndexTime(kline.bounds.start, state.days > 1);
    els.chartEnd.textContent = ZPW.formatIndexTime(kline.bounds.end, state.days > 1);
  }
  if (result.nearest) {
    els.indexTooltip.hidden = false;
    els.indexTooltip.style.left = `${Math.min(result.nearest.x + 12, els.indexChart.parentElement.clientWidth - 180)}px`;
    els.indexTooltip.style.top = '16px';
    const hoverQuote = ZPW.replayFullDay(data?.session, kline)
      ? ZPW.indexQuote(data?.session, kline, result.nearest)
      : { price: result.nearest.close, preClose: quote.preClose };
    els.indexTooltip.textContent = `${result.nearest.time || ZPW.formatEtClock(result.nearest.ts)}  ${ZPW.formatPrice(hoverQuote.price)}${hoverChange(hoverQuote.price, quote.preClose)}`;
  } else {
    els.indexTooltip.hidden = true;
  }
}

function displayedStocks() {
  const data = currentData();
  const filtered = ZPW.filterStocks(data?.stocks || [], state.query);
  return ZPW.sortStocks(filtered, { key: state.sortKey, direction: state.sortDir, period: state.period });
}

function renderTable() {
  const stocks = displayedStocks();
  els.tableTitle.textContent = `${ZPW.BOARD_META[state.board].title} · ${stocks.length} 只`;
  document.querySelectorAll('th.sortable').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.sort === state.sortKey);
  });
  if (!stocks.length) {
    els.tableBody.innerHTML = '<tr><td colspan="8" class="empty">没有匹配的成分股</td></tr>';
    return;
  }
  els.tableBody.replaceChildren();
  stocks.forEach((stock, index) => {
    const quote = ZPW.displayStockQuote(stock, state.period);
    const tr = document.createElement('tr');
    tr.dataset.symbol = stock.symbol;
    if (state.selected === stock.symbol) tr.classList.add('active');
    tr.innerHTML = `
      <td><button class="star-btn" data-star="${stock.symbol}" type="button">${starLabel(stock.symbol)}</button></td>
      <td>${index + 1}</td>
      <td><b>${stock.symbol}</b><span class="pos-name">${stock.name}</span></td>
      <td>${ZPW.formatPrice(quote.price)}</td>
      <td class="${ZPW.metricClass(quote.changePct)}">${ZPW.formatPct(quote.changePct)}</td>
      <td>${ZPW.formatWeight(stock.indexWeightPct)}</td>
      <td>${ZPW.formatMarketCap(stock.marketCap)}</td>
      <td>${stock.category || '--'}</td>
    `;
    els.tableBody.appendChild(tr);
  });
}

function selectedStock() {
  const pools = [currentData()?.stocks || []];
  if (state.selected) {
    for (const board of Object.values(state.snapshot?.boards || {})) {
      pools.push(board?.data?.stocks || []);
    }
  }
  for (const stocks of pools) {
    const found = stocks.find((item) => item.symbol === state.selected);
    if (found) return found;
  }
  return null;
}

function renderInspector() {
  const stock = selectedStock();
  els.inspStar.textContent = stock ? starLabel(stock.symbol) : '☆';
  if (!stock) {
    els.inspSymbol.textContent = '选择成分股';
    els.inspName.textContent = '点击左侧表格查看走势';
    els.inspPrice.textContent = '--';
    els.stockChartEmpty.hidden = false;
    els.stockChartNotice.hidden = true;
    els.stockChartRetry.hidden = true;
    els.inspHistory.textContent = '历史最高 -- · 历史最低 --';
    syncInspectorPanel();
    return;
  }
  const quote = ZPW.displayStockQuote(stock, state.inspectorPeriod);
  els.inspSymbol.textContent = stock.symbol;
  els.inspName.textContent = stock.name;
  els.inspPrice.textContent = ZPW.formatPrice(quote.price);
  els.inspPrice.className = ZPW.metricClass(quote.changePct);
  setMetric(els.inspChange, ZPW.formatPct(quote.changePct), quote.changePct);
  setMetric(els.inspChangeVal, ZPW.formatChangeValue(quote.changeValue), quote.changeValue);
  els.inspMeta.textContent = `${quote.basisLabel} ${ZPW.formatPrice(quote.basis)} · 市值 ${ZPW.formatMarketCap(stock.marketCap)} · 权重 ${ZPW.formatWeight(stock.indexWeightPct)}`;
  const meta = state.stockMeta?.symbol === stock.symbol ? state.stockMeta : state.metaCache[stock.symbol];
  els.inspHistory.textContent = `历史最高 ${ZPW.formatPrice(meta?.high)} · 历史最低 ${ZPW.formatPrice(meta?.low)}`;
  const vwap = ZPW.computeVwap(state.stockKline?.rows || []);
  els.inspVwap.textContent = ZPW.formatPrice(vwap);
  const result = ZPW.drawChart(els.stockChart, state.stockKline?.rows || [], {
    preClose: quote.basis,
    baselineLabel: quote.basisLabel,
    bounds: state.stockKline?.bounds,
    vwap,
    hoverX: state.hoverStockX
  });
  els.inspHigh.textContent = ZPW.formatPrice(result.high ?? quote.high);
  els.inspLow.textContent = ZPW.formatPrice(result.low ?? quote.low);
  const hasStockRows = Boolean(state.stockKline?.rows?.length);
  const stockFailed = Boolean(state.stockKline && (state.stockKline.ok === false || state.stockKline.error) && !hasStockRows);
  els.stockChartEmpty.hidden = hasStockRows;
  els.stockChartEmpty.classList.toggle('has-retry', stockFailed);
  els.stockChartNotice.hidden = true;
  els.stockChartNotice.textContent = '';
  els.stockChartRetry.hidden = !stockFailed;
  if (!hasStockRows) {
    els.stockChartEmpty.textContent = state.stockKline?.error || state.stockKline?.warning || '该时段暂无个股分时';
  } else if (state.stockKline?.stale || state.stockKline?.partial) {
    els.stockChartNotice.hidden = false;
    els.stockChartNotice.textContent = state.stockKline.partial ? '个股分时不完整，显示已有数据' : '个股分时为延迟数据';
  }
  syncInspectorPanel();
  if (result.nearest) {
    els.stockTooltip.hidden = false;
    els.stockTooltip.style.left = `${Math.min(result.nearest.x + 8, 180)}px`;
    els.stockTooltip.style.top = '12px';
    els.stockTooltip.textContent = `${result.nearest.time || ''}  ${ZPW.formatPrice(result.nearest.close)}${hoverChange(result.nearest.close, quote.basis)}`;
  } else {
    els.stockTooltip.hidden = true;
  }
}

function renderWatchlist() {
  const rows = ZPW.resolveWatchQuotes(state.watchlist, state.snapshot, state.period);
  if (!rows.length) {
    els.watchBody.innerHTML = '<tr><td colspan="7" class="empty">还没有自选，可在成分股表点星标</td></tr>';
    return;
  }
  els.watchBody.replaceChildren();
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.dataset.symbol = row.symbol;
    tr.dataset.index = row.index;
    tr.innerHTML = `
      <td><button class="star-btn" data-star="${row.symbol}" data-index="${row.index}" type="button">★</button></td>
      <td>${ZPW.BOARD_META[row.index].short}</td>
      <td><b>${row.symbol}</b><span class="pos-name">${row.name}</span></td>
      <td>${ZPW.formatPrice(row.price)}</td>
      <td class="${ZPW.metricClass(row.changePct)}">${ZPW.formatPct(row.changePct)}</td>
      <td>${ZPW.formatWeight(row.indexWeightPct)}</td>
      <td>${row.category || '--'}</td>
    `;
    els.watchBody.appendChild(tr);
  }
}

function drawHeatmap() {
  const canvas = els.heatmapCanvas;
  const shell = canvas.parentElement;
  const rect = shell.getBoundingClientRect();
  const width = Math.max(rect.width, shell.clientWidth, 640);
  const height = Math.max(rect.height, shell.clientHeight, 560);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const stocks = currentData()?.stocks || [];
  els.heatmapTitle.textContent = `${ZPW.BOARD_META[state.board].title} · 板块热力图`;
  state.heatmapCells = ZPW.layoutHeatmap(stocks, width, height, state.heatMetric);
  ctx.font = '11px "Microsoft YaHei", sans-serif';
  for (const cell of state.heatmapCells) {
    if (cell.type === 'sector') {
      ctx.strokeStyle = '#243140';
      ctx.strokeRect(cell.x + 0.5, cell.y + 0.5, cell.w - 1, cell.h - 1);
      ctx.fillStyle = '#8ea0b3';
      if (cell.w > 48) ctx.fillText(cell.sector, cell.x + 4, cell.y + 12);
      continue;
    }
    const change = ZPW.displayStockQuote(cell, state.period).changePct;
    ctx.fillStyle = ZPW.heatColor(change, state.settings?.colorConvention);
    ctx.fillRect(cell.x, cell.y, Math.max(0, cell.w - 1), Math.max(0, cell.h - 1));
    if (cell.w > 42 && cell.h > 22) {
      ctx.fillStyle = '#edf2f7';
      ctx.fillText(cell.symbol, cell.x + 4, cell.y + 14);
      if (cell.h > 34) ctx.fillText(ZPW.formatPct(change), cell.x + 4, cell.y + 28);
    }
  }
}

function drawContribution() {
  const canvas = els.contribCanvas;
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
  const ranked = ZPW.rankContributions(currentData()?.stocks || [], state.period);
  els.contribTitle.textContent = `${ZPW.BOARD_META[state.board].title} · 权重贡献（百分点）`;
  const rows = [...ranked.topLeaders, ...ranked.topLaggards];
  const maxAbs = Math.max(0.0001, ...rows.map((row) => Math.abs(row.contribution)));
  const mid = width / 2;
  const rowH = Math.max(18, (height - 16) / Math.max(rows.length, 1));
  state.contribHits = [];
  ctx.font = '12px "Microsoft YaHei", sans-serif';
  rows.forEach((row, index) => {
    const y = 8 + index * rowH;
    const barW = (Math.abs(row.contribution) / maxAbs) * (width * 0.32);
    const positive = row.contribution >= 0;
    ctx.fillStyle = positive ? '#1fc07f' : '#ff5964';
    if (positive) ctx.fillRect(mid, y + 4, barW, rowH - 8);
    else ctx.fillRect(mid - barW, y + 4, barW, rowH - 8);
    ctx.fillStyle = '#edf2f7';
    const label = `${row.symbol}  ${ZPW.formatPct(row.changePct)}  ${ZPW.formatContribution(row.contribution)}`;
    if (positive) ctx.fillText(label, Math.min(width - 140, mid + barW + 8), y + rowH / 2 + 4);
    else ctx.fillText(label, Math.max(8, mid - barW - 130), y + rowH / 2 + 4);
    state.contribHits.push({ ...row, y, h: rowH });
  });
  const fillList = (el, list) => {
    el.replaceChildren();
    for (const row of list) {
      const li = document.createElement('li');
      li.dataset.symbol = row.symbol;
      li.textContent = `${row.symbol} ${row.name}  ${ZPW.formatPct(row.changePct)}  贡献 ${ZPW.formatContribution(row.contribution)}`;
      el.appendChild(li);
    }
  };
  fillList(els.contribLeaders, ranked.topLeaders);
  fillList(els.contribLaggards, ranked.topLaggards);
}

function renderAlerts() {
  const paused = ZPW.alertsPaused
    ? ZPW.alertsPaused(state.snapshot)
    : state.snapshot?.session === 'closed' || state.snapshot?.tradingDay === false;
  if (els.alertPauseNotice) els.alertPauseNotice.hidden = !paused;
  els.alertRulesBody.replaceChildren();
  if (!state.alerts.rules.length) {
    els.alertRulesBody.innerHTML = '<tr><td colspan="5" class="empty">还没有提醒规则</td></tr>';
  } else {
    for (const rule of state.alerts.rules) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${rule.targetType === 'index' ? rule.index.toUpperCase() : `${rule.index.toUpperCase()} ${rule.symbol}`}</td>
        <td>${KIND_NAMES[rule.kind] || rule.kind}</td>
        <td>${rule.threshold}</td>
        <td>${Math.round(rule.cooldownMs / 1000)} 秒</td>
        <td><button class="ghost-btn" type="button" data-del="${rule.id}">删除</button></td>
      `;
      els.alertRulesBody.appendChild(tr);
    }
  }
  els.alertLogBody.replaceChildren();
  if (!state.alerts.log.length) {
    els.alertLogBody.innerHTML = paused
      ? '<tr><td class="empty">休市回放期间已暂停提醒，开市后恢复检查。</td></tr>'
      : '<tr><td class="empty">暂无触发记录。</td></tr>';
  } else {
    for (const item of state.alerts.log.slice(0, 30)) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${ZPW.formatBeijingDateTime(item.ts)} 北京时间 · ${item.title} · ${item.body}</td>`;
      els.alertLogBody.appendChild(tr);
    }
  }
}

function currentBrief() {
  return ZPW.buildSessionBrief(state.snapshot, ZPW);
}

function renderBrief() {
  const brief = currentBrief();
  els.briefText.textContent = brief.text;
  ZPW.drawShareCard(els.shareCard, brief, state.snapshot);
}

function showView(view) {
  state.view = view;
  const map = {
    board: els.boardView,
    watchlist: els.watchView,
    heatmap: els.heatmapView,
    contribution: els.contribView,
    alerts: els.alertsView,
    brief: els.briefView
  };
  for (const [key, node] of Object.entries(map)) node.hidden = key !== view;
  document.querySelectorAll('.rail-btn[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  if (view === 'board') {
    document.querySelectorAll('.rail-btn[data-board]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.board === state.board);
    });
  } else {
    document.querySelectorAll('.rail-btn[data-board]').forEach((btn) => btn.classList.remove('active'));
  }
  renderAll();
}

function renderAll() {
  renderChrome();
  if (state.view === 'board') {
    renderKpis();
    renderNotice();
    drawIndex();
    renderTable();
  }
  if (state.view === 'watchlist') renderWatchlist();
  if (state.view === 'heatmap') {
    drawHeatmap();
    requestAnimationFrame(() => drawHeatmap());
  }
  if (state.view === 'contribution') drawContribution();
  if (state.view === 'alerts') renderAlerts();
  if (state.view === 'brief') renderBrief();
  renderInspector();
  syncInspectorPanel();
}

async function loadIndexKline() {
  if (state.board === 'top10') {
    state.indexKline = null;
    return;
  }
  const requestId = ++state.indexRequestId;
  const board = state.board;
  const period = state.period;
  const days = state.days;
  try {
    const payload = await window.zpw.fetchIndexKline({
      index: board,
      period,
      days,
      fast: true
    });
    if (requestId !== state.indexRequestId || board !== state.board || period !== state.period || days !== state.days) return;
    state.indexKline = payload;
  } catch (error) {
    if (requestId !== state.indexRequestId) return;
    state.indexKline = { ok: false, error: readableError(error), rows: [], period, days };
  }
}

async function loadStockKline() {
  if (!state.selected) {
    state.stockKline = null;
    return;
  }
  const requestId = ++state.stockRequestId;
  const symbol = state.selected;
  const period = state.inspectorPeriod;
  const board = state.board;
  try {
    const payload = await window.zpw.fetchKline({
      index: board,
      symbol,
      period
    });
    if (requestId !== state.stockRequestId || symbol !== state.selected || period !== state.inspectorPeriod) return;
    state.stockKline = payload;
  } catch (error) {
    if (requestId !== state.stockRequestId) return;
    state.stockKline = { ok: false, error: readableError(error), rows: [] };
  }
}

async function loadStockMeta(symbol) {
  if (!symbol) {
    state.stockMeta = null;
    return;
  }
  if (state.metaCache[symbol]) {
    state.stockMeta = state.metaCache[symbol];
    return;
  }
  try {
    const payload = await window.zpw.fetchMeta(symbol);
    const meta = {
      symbol,
      high: Number.isFinite(payload?.high) ? payload.high : null,
      low: Number.isFinite(payload?.low) ? payload.low : null
    };
    state.metaCache[symbol] = meta;
    if (state.selected === symbol) state.stockMeta = meta;
  } catch {
    const meta = { symbol, high: null, low: null };
    if (state.selected === symbol) state.stockMeta = meta;
  }
}

async function selectStock(symbol, index) {
  if (index && index !== state.board) {
    state.board = index;
    await window.zpw.setBoard(index);
    await loadIndexKline();
  }
  state.selected = symbol;
  if (['pre', 'regular', 'post', 'overnight', 'full'].includes(state.period)) {
    state.inspectorPeriod = state.period;
    document.querySelectorAll('#inspPeriodSeg button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.period === state.inspectorPeriod);
    });
  }
  state.inspectorManualCollapsed = false;
  syncInspectorPanel();
  await Promise.all([loadStockKline(), loadStockMeta(symbol)]);
  renderAll();
}

async function toggleStar(symbol, index = state.board) {
  state.watchlist = ZPW.toggleWatch(state.watchlist, index, symbol);
  await window.zpw.setWatchlist(state.watchlist);
  renderAll();
}

async function switchBoard(board) {
  state.board = board;
  state.view = 'board';
  state.periodManual = false;
  const data = currentData();
  state.period = ZPW.chooseDefaultPeriod(board, data?.session || state.snapshot?.session);
  document.querySelectorAll('#periodSeg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.period === state.period);
  });
  state.selected = null;
  state.stockKline = null;
  state.stockMeta = null;
  state.inspectorManualCollapsed = false;
  syncInspectorPanel();
  await window.zpw.setBoard(board);
  await loadIndexKline();
  showView('board');
}

function fillSettingsForm() {
  const settings = state.settings;
  document.getElementById('setApi').value = settings.apiBaseUrl;
  document.getElementById('setBoard').value = settings.defaultBoard;
  document.getElementById('setColor').value = settings.colorConvention;
  document.getElementById('setRefresh').value = settings.refreshRateMs;
  document.getElementById('setTray').checked = settings.closeToTray;
  document.getElementById('setPin').checked = settings.alwaysOnTop;
}

function setImmersive(on) {
  state.immersive = Boolean(on);
  document.body.classList.toggle('chart-immersive', state.immersive);
  requestAnimationFrame(() => {
    drawIndex();
    renderInspector();
  });
}

function bindUi() {
  document.getElementById('minBtn').addEventListener('click', () => window.zpw.windowMinimize());
  document.getElementById('maxBtn').addEventListener('click', () => window.zpw.windowMaximize());
  document.getElementById('closeBtn').addEventListener('click', () => window.zpw.windowClose());
  document.getElementById('miniBtn').addEventListener('click', () => window.zpw.toggleMini());
  document.getElementById('railMini').addEventListener('click', () => window.zpw.toggleMini());
  document.getElementById('alertBtn').addEventListener('click', () => {
    state.unreadAlerts = 0;
    showView('alerts');
  });
  document.getElementById('briefBtn').addEventListener('click', () => showView('brief'));
  document.getElementById('immersiveBtn').addEventListener('click', () => setImmersive(!state.immersive));
  document.getElementById('pinBtn').addEventListener('click', async () => {
    const next = !state.settings.alwaysOnTop;
    state.settings = await window.zpw.setSettings({ alwaysOnTop: next });
    renderChrome();
  });
  const openSettings = () => {
    fillSettingsForm();
    els.settingsBackdrop.hidden = false;
  };
  document.getElementById('settingsBtn').addEventListener('click', openSettings);
  document.getElementById('railSettings').addEventListener('click', openSettings);
  document.getElementById('settingsCancel').addEventListener('click', () => {
    els.settingsBackdrop.hidden = true;
  });
  document.getElementById('settingsForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    state.settings = await window.zpw.setSettings({
      apiBaseUrl: document.getElementById('setApi').value,
      defaultBoard: document.getElementById('setBoard').value,
      colorConvention: document.getElementById('setColor').value,
      refreshRateMs: Number(document.getElementById('setRefresh').value),
      closeToTray: document.getElementById('setTray').checked,
      alwaysOnTop: document.getElementById('setPin').checked
    });
    applyTheme(state.settings);
    els.settingsBackdrop.hidden = true;
    await window.zpw.forceRefresh();
  });
  document.querySelectorAll('.rail-btn[data-board]').forEach((btn) => {
    btn.addEventListener('click', () => switchBoard(btn.dataset.board));
  });
  document.querySelectorAll('.rail-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
  document.getElementById('periodSeg').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-period]');
    if (!button) return;
    state.period = button.dataset.period;
    state.periodManual = true;
    document.querySelectorAll('#periodSeg button').forEach((btn) => btn.classList.toggle('active', btn === button));
    await loadIndexKline();
    renderAll();
  });
  document.getElementById('daySeg').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-days]');
    if (!button) return;
    state.days = Number(button.dataset.days);
    document.querySelectorAll('#daySeg button').forEach((btn) => btn.classList.toggle('active', btn === button));
    await loadIndexKline();
    renderAll();
  });
  document.getElementById('inspPeriodSeg').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-period]');
    if (!button) return;
    state.inspectorPeriod = button.dataset.period;
    document.querySelectorAll('#inspPeriodSeg button').forEach((btn) => btn.classList.toggle('active', btn === button));
    await loadStockKline();
    renderInspector();
  });
  document.querySelector('#boardView thead').addEventListener('click', (event) => {
    const th = event.target.closest('th.sortable');
    if (!th) return;
    if (state.sortKey === th.dataset.sort) state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
    else {
      state.sortKey = th.dataset.sort;
      state.sortDir = 'desc';
    }
    renderTable();
  });
  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    renderTable();
  });
  els.tableBody.addEventListener('click', (event) => {
    const star = event.target.closest('[data-star]');
    if (star) {
      event.stopPropagation();
      toggleStar(star.dataset.star);
      return;
    }
    const row = event.target.closest('tr[data-symbol]');
    if (row) selectStock(row.dataset.symbol);
  });
  els.watchBody.addEventListener('click', (event) => {
    const star = event.target.closest('[data-star]');
    if (star) {
      toggleStar(star.dataset.star, star.dataset.index);
      return;
    }
    const row = event.target.closest('tr[data-symbol]');
    if (row) selectStock(row.dataset.symbol, row.dataset.index);
  });
  document.getElementById('inspClose').addEventListener('click', () => {
    state.inspectorManualCollapsed = true;
    syncInspectorPanel();
  });
  document.getElementById('inspExpand').addEventListener('click', () => {
    if (!state.selected) return;
    state.inspectorManualCollapsed = false;
    syncInspectorPanel();
    renderInspector();
  });
  els.stockChartRetry.addEventListener('click', async () => {
    if (!state.selected) return;
    await loadStockKline();
    renderInspector();
  });
  els.inspStar.addEventListener('click', () => {
    if (state.selected) toggleStar(state.selected);
  });
  document.getElementById('heatMetricSeg').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-metric]');
    if (!button) return;
    state.heatMetric = button.dataset.metric;
    document.querySelectorAll('#heatMetricSeg button').forEach((btn) => btn.classList.toggle('active', btn === button));
    drawHeatmap();
  });
  els.heatmapCanvas.addEventListener('mousemove', (event) => {
    const rect = els.heatmapCanvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = [...state.heatmapCells].reverse().find((cell) => cell.type === 'stock' && x >= cell.x && x <= cell.x + cell.w && y >= cell.y && y <= cell.y + cell.h);
    if (!hit) {
      els.heatmapTooltip.hidden = true;
      return;
    }
    const quote = ZPW.displayStockQuote(hit, state.period);
    els.heatmapTooltip.hidden = false;
    els.heatmapTooltip.style.left = `${Math.min(x + 12, rect.width - 180)}px`;
    els.heatmapTooltip.style.top = `${Math.min(y + 12, rect.height - 60)}px`;
    els.heatmapTooltip.textContent = `${hit.symbol} ${hit.name}  ${ZPW.formatPrice(quote.price)}  ${ZPW.formatPct(quote.changePct)}  权重 ${ZPW.formatWeight(hit.indexWeightPct)}`;
  });
  els.heatmapCanvas.addEventListener('mouseleave', () => {
    els.heatmapTooltip.hidden = true;
  });
  els.heatmapCanvas.addEventListener('click', (event) => {
    const rect = els.heatmapCanvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const hit = [...state.heatmapCells].reverse().find((cell) => cell.type === 'stock' && x >= cell.x && x <= cell.x + cell.w && y >= cell.y && y <= cell.y + cell.h);
    if (hit) selectStock(hit.symbol);
  });
  els.contribCanvas.addEventListener('click', (event) => {
    const rect = els.contribCanvas.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const hit = state.contribHits.find((row) => y >= row.y && y <= row.y + row.h);
    if (hit) selectStock(hit.symbol);
  });
  els.contribLeaders.addEventListener('click', (event) => {
    const item = event.target.closest('li[data-symbol]');
    if (item) selectStock(item.dataset.symbol);
  });
  els.contribLaggards.addEventListener('click', (event) => {
    const item = event.target.closest('li[data-symbol]');
    if (item) selectStock(item.dataset.symbol);
  });
  document.getElementById('alertKind').addEventListener('change', () => {
    const kind = document.getElementById('alertKind').value;
    const targetType = document.getElementById('alertTargetType').value;
    document.getElementById('alertThreshold').value = String(ZPW.defaultThreshold(kind, targetType));
  });
  document.getElementById('alertTargetType').addEventListener('change', () => {
    const kind = document.getElementById('alertKind').value;
    const targetType = document.getElementById('alertTargetType').value;
    if (kind === 'price_above' || kind === 'price_below') {
      document.getElementById('alertThreshold').value = String(ZPW.defaultThreshold(kind, targetType));
    }
  });
  document.getElementById('alertForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const rule = ZPW.sanitizeRule({
      targetType: document.getElementById('alertTargetType').value,
      index: document.getElementById('alertIndex').value,
      symbol: document.getElementById('alertSymbol').value,
      kind: document.getElementById('alertKind').value,
      threshold: Number(document.getElementById('alertThreshold').value)
    });
    state.alerts.rules = [rule, ...state.alerts.rules];
    state.alerts = await window.zpw.setAlerts(state.alerts);
    renderAlerts();
  });
  els.alertRulesBody.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-del]');
    if (!button) return;
    state.alerts.rules = state.alerts.rules.filter((rule) => rule.id !== button.dataset.del);
    state.alerts = await window.zpw.setAlerts(state.alerts);
    renderAlerts();
  });
  document.getElementById('copyBriefBtn').addEventListener('click', () => window.zpw.copyText(els.briefText.textContent));
  document.getElementById('copyCardBtn').addEventListener('click', () => window.zpw.copyImage(els.shareCard.toDataURL('image/png')));
  document.getElementById('saveCardBtn').addEventListener('click', () =>
    window.zpw.savePng({ dataUrl: els.shareCard.toDataURL('image/png'), defaultPath: '零点波动-行情卡片.png' })
  );
  els.indexChart.addEventListener('mousemove', (event) => {
    const rect = els.indexChart.getBoundingClientRect();
    state.hoverIndexX = event.clientX - rect.left;
    drawIndex();
    const data = currentData();
    if (ZPW.replayFullDay(data?.session, state.indexKline) && state.hoverIndexX != null) renderKpis();
  });
  els.indexChart.addEventListener('mouseleave', () => {
    state.hoverIndexX = null;
    drawIndex();
    renderKpis();
  });
  els.stockChart.addEventListener('mousemove', (event) => {
    const rect = els.stockChart.getBoundingClientRect();
    state.hoverStockX = event.clientX - rect.left;
    renderInspector();
  });
  els.stockChart.addEventListener('mouseleave', () => {
    state.hoverStockX = null;
    renderInspector();
  });
  window.addEventListener('resize', () => renderAll());
  window.addEventListener('keydown', (event) => {
    if (event.target.matches('input, select, textarea')) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const index = BOARD_ORDER.indexOf(state.board);
      const next = event.key === 'ArrowRight' ? (index + 1) % BOARD_ORDER.length : (index - 1 + BOARD_ORDER.length) % BOARD_ORDER.length;
      switchBoard(BOARD_ORDER[next]);
    }
    if (event.key === 'f' || event.key === 'F') setImmersive(!state.immersive);
    if (event.key === 'Escape' && state.immersive) setImmersive(false);
  });
}

async function boot() {
  bindUi();
  state.settings = await window.zpw.getSettings();
  applyTheme(state.settings);
  state.board = state.settings.defaultBoard || 'sox';
  state.watchlist = await window.zpw.getWatchlist();
  const alerts = await window.zpw.getAlerts();
  state.alerts = { rules: alerts.rules || [], log: alerts.log || [] };
  state.unreadAlerts = alerts.unreadAlerts || 0;
  window.zpw.onSettingsChanged((settings) => {
    state.settings = settings;
    applyTheme(settings);
    renderChrome();
  });
  window.zpw.onAlertFired((payload) => {
    state.alerts = payload.store || state.alerts;
    state.unreadAlerts = payload.unreadAlerts || state.unreadAlerts;
    const latest = payload.events?.[0];
    if (latest) {
      els.alertBanner.hidden = false;
      els.alertBanner.textContent = `${latest.title} · ${latest.body}`;
    }
    renderChrome();
    if (state.view === 'alerts') renderAlerts();
  });
  window.zpw.onMarketSnapshot(async (snapshot) => {
    const previous = state.snapshot;
    state.snapshot = snapshot;
    if (previous?.boards) {
      for (const key of Object.keys(previous.boards)) {
        if (!state.snapshot.boards[key]?.data && previous.boards[key]?.data) {
          state.snapshot.boards[key] = previous.boards[key];
        }
      }
    }
    if (snapshot.currentBoard && snapshot.currentBoard !== state.board && state.view === 'board') {
      state.board = snapshot.currentBoard;
    }
    if (!state.periodManual) {
      const nextPeriod = ZPW.chooseDefaultPeriod(state.board, snapshot.session || currentData()?.session);
      if (nextPeriod !== state.period) {
        state.period = nextPeriod;
        document.querySelectorAll('#periodSeg button').forEach((btn) => {
          btn.classList.toggle('active', btn.dataset.period === state.period);
        });
      }
    }
    const bundle = currentBundle();
    if (state.board !== 'top10' && state.days === 1 && bundle.kline && state.period === (bundle.kline.period || state.period)) {
      if (!state.indexKline || state.indexKline.period === bundle.kline.period) state.indexKline = bundle.kline;
    }
    if (state.board !== 'top10' && (!state.indexKline || state.days > 1 || state.period !== bundle.kline?.period)) {
      await loadIndexKline();
    }
    if (state.selected) await loadStockKline();
    renderAll();
  });
  document.addEventListener('visibilitychange', () => {
    window.zpw.setVisibility({ hidden: document.hidden });
  });
  await window.zpw.setBoard(state.board);
  await loadIndexKline();
  showView('board');
}

window.__zpwSelectFirstStock = async () => {
  const first = displayedStocks()[0];
  if (first) await selectStock(first.symbol);
};
window.__zpwSelectStock = async (symbol) => {
  if (symbol) await selectStock(symbol);
};
window.__zpwInspectorQuote = () => ({
  symbol: els.inspSymbol.textContent,
  price: els.inspPrice.textContent,
  changePct: els.inspChange.textContent,
  changeValue: els.inspChangeVal.textContent,
  meta: els.inspMeta.textContent,
  priceClass: els.inspPrice.className,
  changeClass: els.inspChange.className,
  changeValueClass: els.inspChangeVal.className
});
window.__zpwInspectorReady = () => Boolean(state.selected && state.stockKline?.rows?.length);
window.__zpwInspectorCollapsed = () => els.shell.classList.contains('inspector-collapsed');
window.__zpwShareCardDataUrl = () => els.shareCard.toDataURL('image/png');
window.__zpwHistoryText = () => els.inspHistory?.textContent || '';
window.__zpwBasisText = () => els.kpiBasis?.textContent || '';
window.__zpwOpenView = (view) => showView(view);
window.__zpwSetPeriod = async (period, days = 1) => {
  state.period = period;
  state.days = days;
  state.periodManual = true;
  document.querySelectorAll('#periodSeg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.period === period);
  });
  document.querySelectorAll('#daySeg button').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.days) === days);
  });
  showView('board');
  await loadIndexKline();
  renderAll();
};
window.__zpwOpenSettings = () => {
  fillSettingsForm();
  els.settingsBackdrop.hidden = false;
};
window.__zpwSeedWatchlist = async () => {
  const symbols = displayedStocks().map((item) => item.symbol);
  const first = symbols.includes('NVDA') ? 'NVDA' : symbols[0] || 'NVDA';
  const second = symbols.includes('TSM') && first !== 'TSM' ? 'TSM' : symbols.find((symbol) => symbol !== first) || 'AVGO';
  state.watchlist = [];
  state.watchlist = ZPW.toggleWatch(state.watchlist, 'sox', first);
  state.watchlist = ZPW.toggleWatch(state.watchlist, 'sox', second);
  await window.zpw.setWatchlist(state.watchlist);
  showView('watchlist');
};
window.__zpwSeedPreviewAlert = async () => {
  state.alerts.rules = [
    ZPW.sanitizeRule({
      id: 'preview_sox_change',
      targetType: 'index',
      index: 'sox',
      kind: 'change_pct',
      threshold: 0.5
    }),
    ZPW.sanitizeRule({
      id: 'preview_nvda_price',
      targetType: 'stock',
      index: 'sox',
      symbol: 'NVDA',
      kind: 'price_above',
      threshold: 100
    })
  ];
  state.alerts = await window.zpw.setAlerts(state.alerts);
  showView('alerts');
  return state.alerts.rules.length;
};
window.__zpwHeatmapReady = () => state.view === 'heatmap' && state.heatmapCells.some((cell) => cell.type === 'stock');
window.__zpwBriefReady = () => state.view === 'brief' && Boolean(els.briefText.textContent && els.shareCard.width > 0);

boot();
