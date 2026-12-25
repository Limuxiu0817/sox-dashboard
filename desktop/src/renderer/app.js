const state = {
  settings: null,
  snapshot: null,
  board: 'sox',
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
  hoverStockX: null
};

const els = {
  sessionPill: document.getElementById('sessionPill'),
  replayPill: document.getElementById('replayPill'),
  connDot: document.getElementById('connDot'),
  connText: document.getElementById('connText'),
  clocks: document.getElementById('clocks'),
  pinBtn: document.getElementById('pinBtn'),
  boardKicker: document.getElementById('boardKicker'),
  boardName: document.getElementById('boardName'),
  kpiPrice: document.getElementById('kpiPrice'),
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
  stockChart: document.getElementById('stockChart'),
  stockTooltip: document.getElementById('stockTooltip'),
  stockChartEmpty: document.getElementById('stockChartEmpty'),
  settingsBackdrop: document.getElementById('settingsBackdrop'),
  shell: document.querySelector('.shell')
};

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
}

function breadthFromStocks(stocks, period) {
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  for (const stock of stocks || []) {
    const change = stock[period]?.changePct ?? stock.full?.changePct;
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
  const breadth = kline && Number.isFinite(kline.advances)
    ? kline
    : breadthFromStocks(data?.stocks, state.period);
  els.kpiAdv.textContent = ZPW.formatInteger(breadth.advances);
  els.kpiDec.textContent = ZPW.formatInteger(breadth.declines);
  els.kpiUnch.textContent = ZPW.formatInteger(breadth.unchanged);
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
  els.marketNotice.hidden = !text;
  els.marketNotice.textContent = text;
}

function drawIndex() {
  const kline = state.indexKline;
  const data = currentData();
  const quote = ZPW.indexQuote(data?.session, kline || {});
  const vwap = ZPW.computeVwap(kline?.rows || []);
  els.indexVwap.textContent = ZPW.formatPrice(vwap);
  const result = ZPW.drawChart(els.indexChart, kline?.rows || [], {
    preClose: quote.preClose,
    bounds: kline?.bounds,
    vwap,
    hoverX: state.hoverIndexX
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
    els.indexTooltip.style.left = `${Math.min(result.nearest.x + 12, els.indexChart.parentElement.clientWidth - 140)}px`;
    els.indexTooltip.style.top = '16px';
    const hoverQuote = ZPW.replayFullDay(data?.session, kline)
      ? ZPW.indexQuote(data?.session, kline, result.nearest)
      : { price: result.nearest.close };
    els.indexTooltip.textContent = `${result.nearest.time || ZPW.formatEtClock(result.nearest.ts)}  ${ZPW.formatPrice(hoverQuote.price)}`;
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
    els.tableBody.innerHTML = '<tr><td colspan="7" class="empty">没有匹配的成分股</td></tr>';
    return;
  }
  els.tableBody.replaceChildren();
  stocks.forEach((stock, index) => {
    const quote = stock[state.period] || stock.full || {};
    const tr = document.createElement('tr');
    tr.dataset.symbol = stock.symbol;
    if (state.selected === stock.symbol) tr.classList.add('active');
    tr.innerHTML = `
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
  return currentData()?.stocks?.find((item) => item.symbol === state.selected) || null;
}

function renderInspector() {
  const stock = selectedStock();
  if (!stock) {
    els.inspSymbol.textContent = '选择成分股';
    els.inspName.textContent = '点击左侧表格查看走势';
    els.inspPrice.textContent = '--';
    els.stockChartEmpty.hidden = false;
    return;
  }
  const quote = stock[state.inspectorPeriod] || stock.full || {};
  els.inspSymbol.textContent = stock.symbol;
  els.inspName.textContent = stock.name;
  els.inspPrice.textContent = ZPW.formatPrice(quote.price);
  els.inspPrice.className = ZPW.metricClass(quote.changePct);
  setMetric(els.inspChange, ZPW.formatPct(quote.changePct), quote.changePct);
  const changeValue =
    Number.isFinite(quote.price) && Number.isFinite(stock.prevClose) ? quote.price - stock.prevClose : null;
  setMetric(els.inspChangeVal, ZPW.formatChangeValue(changeValue), changeValue);
  els.inspMeta.textContent = `昨收 ${ZPW.formatPrice(stock.prevClose)} · 市值 ${ZPW.formatMarketCap(stock.marketCap)} · 权重 ${ZPW.formatWeight(stock.indexWeightPct)}`;
  const vwap = ZPW.computeVwap(state.stockKline?.rows || []);
  els.inspVwap.textContent = ZPW.formatPrice(vwap);
  const result = ZPW.drawChart(els.stockChart, state.stockKline?.rows || [], {
    preClose: stock.prevClose,
    bounds: state.stockKline?.bounds,
    vwap,
    hoverX: state.hoverStockX
  });
  els.inspHigh.textContent = ZPW.formatPrice(result.high ?? quote.high);
  els.inspLow.textContent = ZPW.formatPrice(result.low ?? quote.low);
  els.stockChartEmpty.hidden = Boolean(state.stockKline?.rows?.length);
  if (result.nearest) {
    els.stockTooltip.hidden = false;
    els.stockTooltip.style.left = `${Math.min(result.nearest.x + 8, 180)}px`;
    els.stockTooltip.style.top = '12px';
    els.stockTooltip.textContent = `${result.nearest.time || ''}  ${ZPW.formatPrice(result.nearest.close)}`;
  } else {
    els.stockTooltip.hidden = true;
  }
}

function renderAll() {
  renderChrome();
  renderKpis();
  renderNotice();
  drawIndex();
  renderTable();
  renderInspector();
}

async function loadIndexKline() {
  if (state.board === 'top10') {
    state.indexKline = null;
    return;
  }
  try {
    state.indexKline = await window.zpw.fetchIndexKline({
      index: state.board,
      period: state.period,
      days: state.days,
      fast: true
    });
  } catch (error) {
    state.indexKline = { ok: false, error: error.message, rows: [], period: state.period, days: state.days };
  }
}

async function loadStockKline() {
  if (!state.selected) {
    state.stockKline = null;
    return;
  }
  try {
    state.stockKline = await window.zpw.fetchKline({
      index: state.board,
      symbol: state.selected,
      period: state.inspectorPeriod
    });
  } catch (error) {
    state.stockKline = { ok: false, error: error.message, rows: [] };
  }
}

async function selectStock(symbol) {
  state.selected = symbol;
  els.shell.classList.remove('inspector-collapsed');
  await loadStockKline();
  renderAll();
}

async function switchBoard(board) {
  state.board = board;
  document.querySelectorAll('.rail-btn[data-board]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.board === board);
  });
  const data = currentData();
  state.period = ZPW.chooseDefaultPeriod(board, data?.session);
  document.querySelectorAll('#periodSeg button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.period === state.period);
  });
  state.selected = null;
  state.stockKline = null;
  await window.zpw.setBoard(board);
  await loadIndexKline();
  renderAll();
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

function bindUi() {
  document.getElementById('minBtn').addEventListener('click', () => window.zpw.windowMinimize());
  document.getElementById('maxBtn').addEventListener('click', () => window.zpw.windowMaximize());
  document.getElementById('closeBtn').addEventListener('click', () => window.zpw.windowClose());
  document.getElementById('miniBtn').addEventListener('click', () => window.zpw.toggleMini());
  document.getElementById('railMini').addEventListener('click', () => window.zpw.toggleMini());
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
  document.getElementById('periodSeg').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-period]');
    if (!button) return;
    state.period = button.dataset.period;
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
  document.querySelector('thead').addEventListener('click', (event) => {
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
    const row = event.target.closest('tr[data-symbol]');
    if (row) selectStock(row.dataset.symbol);
  });
  document.getElementById('inspClose').addEventListener('click', () => {
    els.shell.classList.toggle('inspector-collapsed');
  });
  els.indexChart.addEventListener('mousemove', (event) => {
    const rect = els.indexChart.getBoundingClientRect();
    state.hoverIndexX = event.clientX - rect.left;
    drawIndex();
    const data = currentData();
    if (ZPW.replayFullDay(data?.session, state.indexKline) && state.hoverIndexX != null) {
      renderKpis();
    }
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
  window.addEventListener('resize', () => {
    drawIndex();
    renderInspector();
  });
}

async function boot() {
  bindUi();
  state.settings = await window.zpw.getSettings();
  applyTheme(state.settings);
  state.board = state.settings.defaultBoard || 'sox';
  document.querySelectorAll('.rail-btn[data-board]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.board === state.board);
  });
  window.zpw.onSettingsChanged((settings) => {
    state.settings = settings;
    applyTheme(settings);
    renderChrome();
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
    if (snapshot.currentBoard && snapshot.currentBoard !== state.board) {
      state.board = snapshot.currentBoard;
    }
    const bundle = currentBundle();
    if (state.board !== 'top10' && state.days === 1 && bundle.kline && state.period === (bundle.kline.period || state.period)) {
      if (!state.indexKline || state.indexKline.period === bundle.kline.period) {
        state.indexKline = bundle.kline;
      }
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
  renderAll();
}

window.__zpwSelectFirstStock = async () => {
  const first = displayedStocks()[0];
  if (first) await selectStock(first.symbol);
};
window.__zpwInspectorReady = () => Boolean(state.selected && state.stockKline?.rows?.length);

boot();
