const PERIOD_KEYS = ['pre', 'regular', 'post', 'overnight', 'full'];
const PERIOD_NAMES = {
  pre: '盘前',
  regular: '盘中',
  post: '盘后',
  overnight: '夜盘',
  full: '全天'
};
const AI_SECTOR_COLORS = {
  compute: '#38bdf8',
  storage: '#f5b942',
  optical: '#a78bfa',
  infra: '#fb923c',
  models: '#f472b6'
};
const SORT_KEYS = [...PERIOD_KEYS, 'marketCap'];
const THEME_KEY = 'sox-theme';
const POLL_LIVE_MS = 1000;
const POLL_IDLE_MS = 10000;
const POLL_HIDDEN_MS = 15000;
const CHART_REFRESH_MS = 5000;
const CHART_RETRY_MS = 3000;
const INDEX_CHART_FAILURE_LIMIT = 3;
const chartFeatures = window.ChartFeatures;

const state = {
  data: null,
  sortKey: null,
  periodSortKey: null,
  marketCapAsc: false,
  periodAsc: false,
  weightSort: null,
  indexKey: 'sox',
  indexMultiDay: false,
  indexDays: 3,
  loading: false,
  dataCache: new Map(),
  modalRows: null,
  modalBounds: null,
  modalCache: new Map(),
  chartInFlight: new Map(),
  metaCache: new Map(),
  modalPeriod: 'regular',
  modalPeriodManual: false,
  modalStockSymbol: null,
  modalMarket: 'US',
  lastChartRefresh: 0,
  indexChartRows: null,
  indexChartBounds: null,
  indexChartMeta: null,
  indexChartCache: new Map(),
  indexChartRequestId: 0,
  indexChartLoading: false,
  indexChartFailureKey: '',
  indexChartFailureCount: 0,
  indexChartFailureText: '',
  repairingIndex: false,
  lastIndexChartRefresh: 0,
  rowMap: new Map(),
  animateNextRender: false,
  chartMode: 'line',
  indexInspect: chartFeatures ? chartFeatures.createInspectState() : { active: false, ratio: 1, tick: 48, rowIndex: -1 },
  modalInspect: chartFeatures ? chartFeatures.createInspectState() : { active: false, ratio: 1, tick: 48, rowIndex: -1 },
  indexInspectLabel: '',
  modalInspectLabel: '',
  indexChartView: null,
  modalChartView: null,
  scrubberMuted: chartFeatures ? chartFeatures.readMute(window.localStorage) : false
};

const els = {
  eyebrow: document.getElementById('eyebrow'),
  pageTitle: document.getElementById('pageTitle'),
  indexTabs: document.getElementById('indexTabs'),
  sourceName: document.getElementById('sourceName'),
  sourceDot: document.getElementById('sourceDot'),
  etTime: document.getElementById('etTime'),
  beijingTime: document.getElementById('beijingTime'),
  sessionBadge: document.getElementById('sessionBadge'),
  segments: document.getElementById('segments'),
  dayTabs: document.getElementById('dayTabs'),
  viewTitle: document.getElementById('viewTitle'),
  tableBody: document.getElementById('tableBody'),
  table: document.getElementById('stockTable'),
  updateMeta: document.getElementById('updateMeta'),
  errorText: document.getElementById('errorText'),
  repairButton: document.getElementById('repairButton'),
  repairButtonText: document.getElementById('repairButtonText'),
  sessionControl: document.getElementById('sessionControl'),
  dayControl: document.getElementById('dayControl'),
  indexModeButton: document.getElementById('indexModeButton'),
  themeButton: document.getElementById('themeButton'),
  stockModal: document.getElementById('stockModal'),
  modalClose: document.getElementById('modalClose'),
  modalSymbol: document.getElementById('modalSymbol'),
  modalName: document.getElementById('modalName'),
  modalPrice: document.getElementById('modalPrice'),
  modalChange: document.getElementById('modalChange'),
  modalChangeValue: document.getElementById('modalChangeValue'),
  chartTabs: document.getElementById('chartTabs'),
  chartSummary: document.getElementById('chartSummary'),
  summaryStart: document.getElementById('summaryStart'),
  summaryEnd: document.getElementById('summaryEnd'),
  summaryRangeHigh: document.getElementById('summaryRangeHigh'),
  summaryRangeLow: document.getElementById('summaryRangeLow'),
  summaryHigh: document.getElementById('summaryHigh'),
  summaryLow: document.getElementById('summaryLow'),
  indexChart: document.getElementById('indexChart'),
  indexOverview: document.querySelector('.index-overview'),
  aiSectorPanel: document.getElementById('aiSectorPanel'),
  aiSectorLegend: document.getElementById('aiSectorLegend'),
  indexChartTitle: document.getElementById('indexChartTitle'),
  indexChartPeriod: document.getElementById('indexChartPeriod'),
  indexChartSource: document.getElementById('indexChartSource'),
  indexChartPrice: document.getElementById('indexChartPrice'),
  indexChartChange: document.getElementById('indexChartChange'),
  indexChartChangeValue: document.getElementById('indexChartChangeValue'),
  indexChartBasis: document.getElementById('indexChartBasis'),
  indexChangePeriod: document.getElementById('indexChangePeriod'),
  indexChartRange: document.getElementById('indexChartRange'),
  indexChartHigh: document.getElementById('indexChartHigh'),
  indexChartLow: document.getElementById('indexChartLow'),
  indexChartYearHigh: document.getElementById('indexChartYearHigh'),
  indexChartYearLow: document.getElementById('indexChartYearLow'),
  indexChartOpen: document.getElementById('indexChartOpen'),
  indexChartAverage: document.getElementById('indexChartAverage'),
  indexChartPreClose: document.getElementById('indexChartPreClose'),
  indexChartAmplitude: document.getElementById('indexChartAmplitude'),
  indexChartAdvances: document.getElementById('indexChartAdvances'),
  indexChartDeclines: document.getElementById('indexChartDeclines'),
  indexChartUnchanged: document.getElementById('indexChartUnchanged'),
  indexChartConstituents: document.getElementById('indexChartConstituents'),
  indexMarketNotice: document.getElementById('indexMarketNotice'),
  indexChartMessage: document.getElementById('indexChartMessage'),
  indexChartStart: document.getElementById('indexChartStart'),
  indexChartEnd: document.getElementById('indexChartEnd'),
  indexChartMode: document.getElementById('indexChartMode'),
  indexScrubMute: document.getElementById('indexScrubMute'),
  indexScrubTrack: document.getElementById('indexScrubTrack'),
  indexScrubFill: document.getElementById('indexScrubFill'),
  indexScrubTicks: document.getElementById('indexScrubTicks'),
  indexScrubCursor: document.getElementById('indexScrubCursor'),
  indexOhlcReadout: document.getElementById('indexOhlcReadout'),
  modalChartMode: document.getElementById('modalChartMode'),
  modalScrubMute: document.getElementById('modalScrubMute'),
  modalScrubTrack: document.getElementById('modalScrubTrack'),
  modalScrubFill: document.getElementById('modalScrubFill'),
  modalScrubTicks: document.getElementById('modalScrubTicks'),
  modalScrubCursor: document.getElementById('modalScrubCursor'),
  modalChartStart: document.getElementById('modalChartStart'),
  modalChartEnd: document.getElementById('modalChartEnd'),
  modalOhlcReadout: document.getElementById('modalOhlcReadout'),
  modalInspectBadge: document.getElementById('modalInspectBadge'),
  phoneKicker: document.getElementById('phoneKicker'),
  phoneTitle: document.getElementById('phoneTitle'),
  phoneSubtitle: document.getElementById('phoneSubtitle'),
  phoneSourceDot: document.getElementById('phoneSourceDot'),
  phoneSourceName: document.getElementById('phoneSourceName'),
  phoneEtTime: document.getElementById('phoneEtTime'),
  phoneRefreshHint: document.getElementById('phoneRefreshHint'),
  phoneSession: document.getElementById('phoneSession'),
  phoneListTitle: document.getElementById('phoneListTitle'),
  phoneListSubtitle: document.getElementById('phoneListSubtitle'),
  phoneStockCount: document.getElementById('phoneStockCount'),
  phoneWeightSort: document.getElementById('phoneWeightSort'),
  weightLabel: document.getElementById('weightLabel'),
  phoneRefreshButton: document.getElementById('phoneRefreshButton'),
  summaryPrevClose: document.getElementById('summaryPrevClose'),
  summaryMarketCap: document.getElementById('summaryMarketCap'),
  minuteChart: document.getElementById('minuteChart'),
  modalVwap: document.getElementById('modalVwap'),
  chartMessage: document.getElementById('chartMessage'),
  chartNote: document.getElementById('chartNote')
};

function formatPrice(value) {
  if (value === null || value === undefined) return '--';
  return Number(value).toFixed(2);
}

function positiveRangePrice(value) {
  if (value === null || value === undefined || value === '') return null;
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function resolvePeriodRange(liveValue, rowValues, pick) {
  const live = positiveRangePrice(liveValue);
  if (live != null) return live;
  const values = (rowValues || [])
    .map((value) => positiveRangePrice(value))
    .filter((value) => value != null);
  if (!values.length) return null;
  return pick === 'low' ? Math.min(...values) : Math.max(...values);
}

function formatWeight(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)}%` : '--';
}

function formatPct(value) {
  if (value === null || value === undefined) return '--';
  const sign = value > 0 ? '+' : '';
  return `${sign}${Number(value).toFixed(2)}%`;
}

function formatChangeValue(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  const sign = value > 0 ? '+' : '';
  return `${sign}${Number(value).toFixed(2)}`;
}

function formatInteger(value) {
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number)) return '--';
  return Math.trunc(number).toString();
}

function formatMarketCap(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--';
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}万亿`;
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
  return value.toFixed(0);
}

function marketCapTier(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'cap-base';
  if (number >= 5e12) return 'cap-ultra';
  if (number >= 3e12) return 'cap-large';
  if (number >= 2e12) return 'cap-medium';
  return 'cap-base';
}

function metricClass(value) {
  if (value === null || value === undefined || value === 0) return 'flat';
  return value > 0 ? 'positive' : 'negative';
}

function comparePriceClass(value, previousClose) {
  const current = Number(value);
  const previous = Number(previousClose);
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return 'flat';
  if (current === previous) return 'flat';
  return current > previous ? 'positive' : 'negative';
}

function usesSessionBase(stock, period) {
  return period === 'post' || period === 'overnight' ||
    (period === 'full' && Object.hasOwn(stock?.full || {}, 'basePrice'));
}

function stockQuote(stock, period) {
  const value = stock?.[period] || {};
  const price = /暂无/.test(value.label) ? null : positiveRangePrice(value.price);
  const reported = Number.isFinite(value.changePct) ? value.changePct : null;
  const sessionBase = usesSessionBase(stock, period);
  const base = sessionBase ? positiveRangePrice(value.basePrice) : null;
  let preClose = base ?? (sessionBase ? null : positiveRangePrice(stock?.prevClose));
  if (!price) return { price, preClose, changeValue: null, changePct: null };

  const percent = close => Math.round(((price - close) / close * 100) * 100) / 100;
  // A retained pre quote normally belongs to the previous day. Prefer its
  // exact prevClose if consistent, then check the latest completed close.
  if (!base && reported !== null && (!preClose || percent(preClose) !== reported)) {
    const latest = period === 'pre' && state.data?.session !== 'regular'
      ? positiveRangePrice(stock?.regular?.price) : null;
    preClose = latest && percent(latest) === reported ? latest : null;
    if (!preClose && reported > -100 && value.label !== '上一交易日收盘') {
      preClose = positiveRangePrice(price / (1 + reported / 100));
    }
  }
  const delta = preClose ? price - preClose : null;
  return {
    price, preClose,
    changeValue: base ? Math.round(delta * 1000) / 1000 : delta,
    changePct: base ? percent(base) : reported ?? (preClose ? percent(preClose) : null)
  };
}

function stockDirection(quote) {
  // A small move can round to 0.00% while the price still differs from the close.
  return metricClass(quote.changeValue || quote.changePct);
}

function traceMonotoneSeries(ctx, points) {
  if (!Array.isArray(points) || !points.length) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  if (points.length === 1) return;
  if (points.length === 2) {
    ctx.lineTo(points[1].x, points[1].y);
    return;
  }
  const slopes = [];
  const widths = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const width = Math.max(0.0001, points[index + 1].x - points[index].x);
    widths.push(width);
    slopes.push((points[index + 1].y - points[index].y) / width);
  }
  const tangents = new Array(points.length).fill(0);
  tangents[0] = slopes[0];
  tangents[points.length - 1] = slopes[slopes.length - 1];
  for (let index = 1; index < points.length - 1; index += 1) {
    const previousSlope = slopes[index - 1];
    const nextSlope = slopes[index];
    if (previousSlope * nextSlope <= 0) {
      tangents[index] = 0;
      continue;
    }
    const previousWidth = widths[index - 1];
    const nextWidth = widths[index];
    const firstWeight = 2 * nextWidth + previousWidth;
    const secondWeight = nextWidth + 2 * previousWidth;
    tangents[index] =
      (firstWeight + secondWeight) /
      (firstWeight / previousSlope + secondWeight / nextSlope);
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    const width = widths[index];
    ctx.bezierCurveTo(
      from.x + width / 3,
      from.y + (tangents[index] * width) / 3,
      to.x - width / 3,
      to.y - (tangents[index + 1] * width) / 3,
      to.x,
      to.y
    );
  }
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

function applyTheme(theme) {
  document.body.classList.toggle('dark', theme === 'dark');
  localStorage.setItem(THEME_KEY, theme);
  if (state.modalRows) drawMinuteChart(state.modalRows, state.modalBounds);
  if (state.indexChartRows) {
    drawIndexChart(
      state.indexChartRows,
      state.indexChartBounds,
      state.indexChartMeta || {}
    );
  }
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setFigure(el, text) {
  if (!el) return;
  const value = text == null || text === '' ? '--' : String(text);
  if (el.textContent !== value) el.textContent = value;
  el.classList.toggle('is-empty', value === '--');
}

function compareBy(key) {
  return (a, b) => {
    const av = stockQuote(a, key).changePct;
    const bv = stockQuote(b, key).changePct;
    const an = av === null || av === undefined ? -Infinity : av;
    const bn = bv === null || bv === undefined ? -Infinity : bv;
    return state.periodAsc ? an - bn : bn - an;
  };
}

function compareWeight(a, b) {
  const x = a.indexWeightPct;
  const y = b.indexWeightPct;
  if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
  if (!Number.isFinite(y)) return -1;
  return state.weightSort === 'asc' ? x - y : y - x;
}

function compareMarketCap(a, b) {
  const av = a.marketCap;
  const bv = b.marketCap;
  const an = av === null || av === undefined ? -Infinity : av;
  const bn = bv === null || bv === undefined ? -Infinity : bv;
  return state.marketCapAsc ? an - bn : bn - an;
}

function createRow(symbol) {
  const tr = document.createElement('tr');
  tr.dataset.symbol = symbol;
  const makeCell = (className) => {
    const td = document.createElement('td');
    if (className) td.className = className;
    tr.appendChild(td);
    return td;
  };
  const cells = {
    rank: makeCell('rank-col'),
    symbol: makeCell('symbol-col'),
    name: makeCell('name-col'),
    category: makeCell('category-col'),
    mcap: makeCell('mcap-col'),
    periods: {}
  };
  PERIOD_KEYS.forEach((key) => {
    const td = makeCell(`period-${key}`);
    const metric = document.createElement('div');
    metric.className = 'metric flat';
    const chg = document.createElement('div');
    chg.className = 'chg';
    chg.textContent = '--';
    const px = document.createElement('div');
    px.className = 'px';
    metric.append(chg, px);
    td.appendChild(metric);
    cells.periods[key] = { td, metric, chg, px, signature: '' };
  });
  cells.price = makeCell('price-col');
  const liveLabel = document.createElement('span');
  liveLabel.className = 'live-label';
  liveLabel.textContent = '最新价';
  const liveValue = document.createElement('span');
  liveValue.className = 'live-value';
  cells.price.append(liveLabel, liveValue);
  cells.liveValue = liveValue;
  cells.weight = makeCell('weight-col');
  return { tr, cells };
}

function updateMetric(cell, quote, sorted) {
  const price = quote.price ?? null;
  const changePct = quote.changePct;
  const cls = price === null ? 'flat' : stockDirection(quote);
  const signature = `${cls}|${changePct}|${price}|${sorted ? 1 : 0}`;
  if (cell.signature === signature) return;
  cell.signature = signature;
  cell.td.classList.toggle('sorted', Boolean(sorted));
  cell.metric.className = `metric ${cls}`;
  setFigure(cell.chg, price === null ? '--' : formatPct(changePct));
  cell.px.textContent = price === null ? '' : formatPrice(price);
}

function reorderRows(entries, animate) {
  const tbody = els.tableBody;
  const current = Array.from(tbody.children);
  let changed = current.length !== entries.length;
  if (!changed) {
    for (let i = 0; i < entries.length; i += 1) {
      if (current[i] !== entries[i].entry.tr) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return;

  const before = animate ? entries.map(({ entry }) => entry.tr.getBoundingClientRect().top) : null;
  if (animate) {
    entries.forEach(({ entry }) => {
      entry.tr.style.transition = 'none';
      entry.tr.style.transform = '';
    });
  }
  const fragment = document.createDocumentFragment();
  entries.forEach(({ entry }) => fragment.appendChild(entry.tr));
  tbody.appendChild(fragment);
  if (!animate) return;

  const after = entries.map(({ entry }) => entry.tr.getBoundingClientRect().top);
  entries.forEach(({ entry }, index) => {
    const delta = before[index] - after[index];
    if (Math.abs(delta) < 1) return;
    entry.tr.style.transform = `translateY(${delta}px)`;
  });
  requestAnimationFrame(() => {
    entries.forEach(({ entry }) => {
      entry.tr.style.transition = 'transform 260ms ease';
      entry.tr.style.transform = '';
    });
  });
}

function renderTable() {
  const stocks = state.data?.stocks || [];
  const animate = state.animateNextRender;
  state.animateNextRender = false;
  els.tableBody.querySelectorAll('tr:not([data-symbol])').forEach((node) => node.remove());

  const compare = state.sortKey === 'marketCap' ? compareMarketCap : compareBy(state.sortKey);
  const sorted = [...stocks].sort(state.weightSort ? compareWeight : compare);

  const entries = sorted.map((stock, index) => {
    let entry = state.rowMap.get(stock.symbol);
    if (!entry) {
      entry = createRow(stock.symbol);
      state.rowMap.set(stock.symbol, entry);
    }
    const rankClass = index < 3 ? `top-${index + 1}` : '';
    if (entry.tr.className !== rankClass) entry.tr.className = rankClass;
    entry.tr.dataset.public = stock.public === false ? 'false' : 'true';
    entry.tr.classList.toggle('private-company', stock.public === false);
    setText(entry.cells.rank, String(index + 1));
    setText(entry.cells.symbol, stock.symbol);
    setText(entry.cells.name, stock.name);
    if (entry.cells.name.title !== stock.name) entry.cells.name.title = stock.name;
    setText(entry.cells.category, stock.category || '其他');
    setText(entry.cells.mcap, formatMarketCap(stock.marketCap));
    entry.cells.mcap.className = `mcap-col ${marketCapTier(stock.marketCap)}`;
    entry.cells.mcap.title =
      stock.marketCapCurrency === 'HKD' ? '港元市值' : stock.marketCapCurrency === 'USD' ? '美元市值' : '';
    PERIOD_KEYS.forEach((key) => {
      updateMetric(entry.cells.periods[key], stockQuote(stock, key), !state.weightSort && key === state.sortKey);
    });
    const period = indexChartPeriodKey();
    const quote = stockQuote(stock, period);
    const price = [quote?.price, stock.full?.price, stock.regular?.price]
      .find(value => Number.isFinite(value) && value > 0);
    setFigure(entry.cells.liveValue, formatPrice(price));
    entry.cells.price.className = `price-col live-${stockDirection(quote)}`;
    setFigure(entry.cells.weight, formatWeight(stock.indexWeightPct));
    entry.cells.weight.classList.toggle('sorted', Boolean(state.weightSort));
    return { entry, symbol: stock.symbol };
  });

  const keep = new Set(sorted.map((stock) => stock.symbol));
  for (const [symbol, entry] of state.rowMap) {
    if (!keep.has(symbol)) {
      entry.tr.remove();
      state.rowMap.delete(symbol);
    }
  }

  reorderRows(entries, animate);
}

const ET_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});
const HK_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function formatEtTime(timestamp) {
  if (!timestamp) return '--:--';
  return ET_TIME_FORMATTER.format(new Date(timestamp));
}

const INDEX_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'America/New_York',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function formatIndexTime(timestamp) {
  if (!timestamp) return '--';
  return state.indexMultiDay
    ? INDEX_DATE_TIME_FORMATTER.format(new Date(timestamp))
    : formatEtTime(timestamp);
}

function formatHkTime(timestamp) {
  if (!timestamp) return '--:--';
  return HK_TIME_FORMATTER.format(new Date(timestamp));
}

function indexChartPeriodKey() {
  if (state.sortKey === 'marketCap') return 'full';
  if (PERIOD_KEYS.includes(state.sortKey)) return state.sortKey;
  return chooseDefaultSort();
}

const INDEX_CODES = {
  sox: 'SOX',
  ndx: 'NDX',
  top10: 'TOP15',
  ai: 'AI'
};
const CLOSED_REPLAY_WARNING = '当前休市，展示最近交易日历史走势';
const REPLAY_DAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'numeric',
  day: 'numeric'
});

function viewTitleText() {
  const code = INDEX_CODES[state.indexKey] || 'SOX';
  if (state.indexMultiDay) return `${code} · ${PERIOD_NAMES[indexChartPeriodKey()]} · ${state.indexDays}日`;
  const sessionName =
    state.sortKey === 'marketCap' ? '总市值' : PERIOD_NAMES[indexChartPeriodKey()] || '全天';
  return `${code} · ${sessionName}`;
}

function syncViewTitle() {
  const title = viewTitleText();
  if (els.viewTitle) els.viewTitle.textContent = title;
  document.getElementById('phoneMultiDayTitle').textContent = title;
  if (els.indexChartPeriod) {
    els.indexChartPeriod.textContent = state.indexMultiDay
      ? `${state.indexDays}日`
      : PERIOD_NAMES[indexChartPeriodKey()] || '--';
  }
}

function replayAnchor(payload) {
  const bounds = payload?.bounds;
  if (bounds && Number.isFinite(bounds.end)) return bounds.end - 60000;
  const rows = payload?.rows || [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (Number.isFinite(rows[index]?.ts)) return rows[index].ts;
  }
  if (bounds && Number.isFinite(bounds.start)) return bounds.start;
  return null;
}

function replayDateLabel(payload) {
  const timestamp = replayAnchor(payload);
  if (!timestamp) return '';
  const parts = REPLAY_DAY_FORMATTER.formatToParts(new Date(timestamp));
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!month || !day) return '';
  return `${Number(month)}月${Number(day)}日`;
}

function formatMarketNotice(payload) {
  if (state.indexMultiDay && state.data?.session === 'closed') {
    return CLOSED_REPLAY_WARNING;
  }
  const warning = payload?.warning || '';
  if (!warning) return '';
  if (warning === CLOSED_REPLAY_WARNING || warning.startsWith('当前休市，展示最近交易日')) {
    const date = replayDateLabel(payload);
    return date ? `当前休市，展示 ${date} 走势` : CLOSED_REPLAY_WARNING;
  }
  return warning;
}

function applyMarketNotice(payload) {
  const text = formatMarketNotice(payload);
  els.indexMarketNotice.textContent = text;
  els.indexMarketNotice.hidden = !text;
}

function viewIsLive() {
  if (state.indexMultiDay || state.data?.session === 'closed') return false;
  if (state.indexKey === 'top10') return Boolean(state.data?.marketOpen);
  if (state.indexChartMeta && typeof state.indexChartMeta.tradingDay === 'boolean') {
    return state.indexChartMeta.tradingDay;
  }
  return Boolean(state.data?.marketOpen);
}

function isReplay(payload) {
  return state.data?.session === 'closed' || payload?.tradingDay === false;
}

function replayBadge(payload) {
  const last = payload?.rows?.at(-1);
  const day = last?.dayKey?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (day) return `回放 ${day[1]}/${day[2]}`;
  const timestamp = payload?.multiDay && last?.ts ? last.ts : replayAnchor(payload);
  if (!Number.isFinite(timestamp)) return '休市回放';
  const parts = REPLAY_DAY_FORMATTER.formatToParts(new Date(timestamp));
  const part = type => parts.find(item => item.type === type).value.padStart(2, '0');
  return `回放 ${part('month')}/${part('day')}`;
}

function renderQuoteMode() {
  if (state.indexInspect?.active && state.indexInspectLabel) {
    if (els.phoneSession) els.phoneSession.textContent = state.indexInspectLabel;
    els.sessionBadge.textContent = state.indexInspectLabel;
    els.sessionBadge.classList.toggle('open', false);
    els.sessionBadge.classList.toggle('inspect', true);
    return;
  }
  const history = loadedFullHistory(state.indexChartMeta);
  const replay = history || isReplay(state.indexChartMeta);
  const badge = replay ? replayBadge(state.indexChartMeta) : '历史回放';
  if (els.phoneSession) els.phoneSession.textContent = replay ? badge : state.data?.sessionLabel || '--';
  if (els.phoneRefreshHint) {
    els.phoneRefreshHint.textContent = replay
      ? (history && state.data?.session !== 'closed' ? '历史走势' : '非交易时段')
      : state.data?.lastUpdated
        ? `${Math.max(1, Number(state.data.nextRefreshIn) || 1)} 秒刷新`
        : '等待数据';
  }

  const live = !replay && viewIsLive();
  els.sessionBadge.textContent = live ? '实时更新' : badge;
  els.sessionBadge.classList.toggle('open', live);
  els.sessionBadge.classList.toggle('inspect', false);
}

function indexDisplayName() {
  if (state.indexKey === 'ndx') return '纳斯达克100指数';
  if (state.indexKey === 'ai') return 'AI主线指数';
  return '费城半导体指数';
}

function resetIndexChart(message) {
  state.indexChartRows = null;
  state.indexChartBounds = null;
  state.indexChartMeta = null;
  state.indexChartView = null;
  if (chartFeatures) state.indexInspect = chartFeatures.createInspectState();
  state.indexInspectLabel = '';
  if (els.indexOhlcReadout) els.indexOhlcReadout.hidden = true;
  renderQuoteMode();
  els.indexChartPrice.className = 'placeholder';
  els.indexChartChange.className = 'flat';
  els.indexChartChangeValue.className = 'flat';
  setFigure(els.indexChartPrice, '--');
  setFigure(els.indexChartChange, '--');
  setFigure(els.indexChartChangeValue, '--');
  renderIndexQuoteBasis(null, false);
  els.indexChartRange.hidden = true;
  setFigure(els.indexChartHigh, '--');
  setFigure(els.indexChartLow, '--');
  setFigure(els.indexChartYearHigh, '--');
  setFigure(els.indexChartYearLow, '--');
  setFigure(els.indexChartOpen, '--');
  setFigure(els.indexChartAverage, '--');
  setFigure(els.indexChartPreClose, '--');
  setFigure(els.indexChartAmplitude, '--');
  setFigure(els.indexChartAdvances, '--');
  setFigure(els.indexChartDeclines, '--');
  setFigure(els.indexChartUnchanged, '--');
  setFigure(els.indexChartConstituents, formatInteger(state.data?.constituentCount));
  els.indexChartSource.textContent = message || '正在读取指数分时';
  els.indexChartStart.textContent = '--:--';
  els.indexChartEnd.textContent = '--:--';
  els.indexChartMessage.textContent = message || '正在读取指数分时…';
  els.indexChartMessage.hidden = !message;
  applyMarketNotice(null);
  els.aiSectorLegend.hidden = true;
  els.aiSectorLegend.replaceChildren();
  const ctx = els.indexChart.getContext('2d');
  ctx.clearRect(0, 0, els.indexChart.width, els.indexChart.height);
}

function renderAiSectorLegend(payload) {
  const series =
    state.indexKey === 'ai' && Array.isArray(payload?.aiSectorSeries)
      ? payload.aiSectorSeries.filter((item) => item?.rows?.length)
      : [];
  els.aiSectorLegend.hidden = series.length === 0;
  els.aiSectorLegend.replaceChildren();
  for (const sector of series) {
    const item = document.createElement('span');
    item.className = 'ai-sector-legend-item';
    const swatch = document.createElement('i');
    swatch.style.backgroundColor = AI_SECTOR_COLORS[sector.key] || '#94a3b8';
    const label = document.createElement('b');
    label.textContent = sector.name;
    const value = document.createElement('em');
    value.className = Number.isFinite(sector.changePct)
      ? metricClass(sector.changePct)
      : 'flat is-empty';
    value.textContent = Number.isFinite(sector.changePct)
      ? formatPct(sector.changePct)
      : '--';
    item.append(swatch, label, value);
    els.aiSectorLegend.appendChild(item);
  }
}

function replayFullDay(payload) {
  return isReplay(payload) && payload.period === 'full' && !payload.multiDay && !(payload.days > 1);
}

function multiDayFullDay(payload) {
  return payload?.period === 'full' && (Boolean(payload.multiDay) || Number(payload.days) > 1);
}

function loadedFullHistory(payload) {
  return multiDayFullDay(payload) && payload.rows?.length > 0;
}

function indexQuote(payload, point) {
  if (!replayFullDay(payload)) return payload;
  const preClose = payload.regularPreClose ?? payload.preClose;
  const price = point?.close ?? payload.regularClose ??
    payload.rows.findLast(row => row.regularClosePoint)?.close ?? null;
  const changeValue = Number.isFinite(price) && preClose > 0 ? price - preClose : null;
  const changePct = changeValue === null ? null : changeValue / preClose * 100;
  return { price, preClose, changeValue, changePct };
}

function indexQuoteBasis(payload, inspecting = false) {
  if (inspecting || !payload) return '';
  if (replayFullDay(payload)) return '官方收盘';
  if (loadedFullHistory(payload)) return '全天结束价';
  return '';
}

function renderIndexQuoteBasis(payload, inspecting = Boolean(state.indexInspect?.active)) {
  const history = loadedFullHistory(payload);
  if (els.indexChangePeriod) els.indexChangePeriod.hidden = inspecting || !history;
  els.indexChartRange?.classList.toggle('full-history', history);
  const el = els.indexChartBasis;
  if (!el) return;
  const label = indexQuoteBasis(payload, inspecting);
  if (el.textContent !== label) el.textContent = label;
  el.hidden = !label;
}

function renderIndexQuote(payload) {
  const preClose = Number.isFinite(payload.preClose) ? payload.preClose : null;
  const price = Number.isFinite(payload.price) ? payload.price : null;
  const changePct = Number.isFinite(payload.changePct) ? payload.changePct : null;
  const changeValue =
    Number.isFinite(payload.changeValue) && payload.changeValue !== null
      ? payload.changeValue
      : preClose !== null && price !== null
        ? price - preClose
        : null;
  const cls = metricClass(changePct);
  els.indexChartChange.className = cls;
  els.indexChartChangeValue.className = cls;
  els.indexChartPrice.className = cls;
  setFigure(els.indexChartPrice, formatPrice(price));
  setFigure(els.indexChartChange, formatPct(changePct));
  setFigure(els.indexChartChangeValue, formatChangeValue(changeValue));
}

function updateIndexOverview(payload) {
  const inspecting = Boolean(state.indexInspect?.active && state.indexChartView?.rows?.[state.indexInspect.rowIndex]);
  const quote = inspecting
    ? inspectIndexQuote(payload, state.indexChartView.rows[state.indexInspect.rowIndex])
    : indexQuote(payload);
  const preClose = quote.preClose;
  renderIndexQuote(quote);
  renderIndexQuoteBasis(payload, inspecting);
  els.indexChartTitle.textContent = indexDisplayName();
  syncViewTitle();
  renderQuoteMode();
  const coverage =
    payload.estimated && Number.isFinite(payload.estimatedCoverage)
      ? ` · 覆盖 ${(payload.estimatedCoverage * 100).toFixed(0)}%`
      : '';
  els.indexChartSource.textContent = `${payload.source || '指数分时'}${coverage}${
    payload.stale ? ' · 数据延迟' : ''
  }`;
  setFigure(els.indexChartHigh, formatPrice(payload.rangeHigh));
  setFigure(els.indexChartLow, formatPrice(payload.rangeLow));
  setFigure(els.indexChartYearHigh, formatPrice(payload.week52High));
  setFigure(els.indexChartYearLow, formatPrice(payload.week52Low));
  setFigure(els.indexChartOpen, formatPrice(payload.openPrice));
  setFigure(els.indexChartAverage, formatPrice(payload.averagePrice));
  setFigure(els.indexChartPreClose, formatPrice(preClose));
  setFigure(
    els.indexChartAmplitude,
    Number.isFinite(payload.amplitude) ? `${Number(payload.amplitude).toFixed(2)}%` : '--'
  );
  setFigure(els.indexChartAdvances, formatInteger(payload.advances));
  setFigure(els.indexChartDeclines, formatInteger(payload.declines));
  setFigure(els.indexChartUnchanged, formatInteger(payload.unchanged));
  setFigure(els.indexChartConstituents, formatInteger(state.data?.constituentCount ?? payload.constituentCount));
  renderAiSectorLegend(payload);
  if (payload.bounds) {
    els.indexChartStart.textContent = formatIndexTime(payload.bounds.start);
    els.indexChartEnd.textContent = formatIndexTime(payload.bounds.end);
  }
}

let clickAudioCtx = null;
const clickGate = chartFeatures ? chartFeatures.createClickGate(chartFeatures.CLICK_THROTTLE_MS) : { shouldPlay: () => true };
const springFrames = { index: 0, modal: 0 };

function plotRowsFor(rows) {
  const valid = (rows || []).filter((row) => Number.isFinite(row.close));
  if (!chartFeatures) return valid;
  if (state.chartMode === 'candle') {
    return chartFeatures.displayRows(
      valid.filter((row) => Number.isFinite(row.ts)),
      'candle'
    );
  }
  return valid;
}

function inspectIndexQuote(payload, row) {
  if (!row) return indexQuote(payload);
  if (replayFullDay(payload)) return indexQuote(payload, row);
  const preClose = Number.isFinite(payload?.preClose) ? payload.preClose : indexQuote(payload).preClose;
  const price = Number(row.close);
  const changeValue = Number.isFinite(price) && preClose > 0 ? price - preClose : null;
  const changePct = changeValue === null ? null : (changeValue / preClose) * 100;
  return { price, preClose, changeValue, changePct };
}

function inspectModalQuote(row) {
  const stock = state.data?.stocks?.find((item) => item.symbol === state.modalStockSymbol);
  const { preClose } = stockQuote(stock, state.modalPeriod);
  const price = positiveRangePrice(row?.close);
  const changeValue = Number.isFinite(price) && preClose > 0 ? price - preClose : null;
  const changePct = Number.isFinite(price) && preClose > 0 ? ((price - preClose) / preClose) * 100 : null;
  return { price, preClose, changeValue, changePct };
}

function unlockClickAudio() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    if (!clickAudioCtx) clickAudioCtx = new Ctor();
    if (clickAudioCtx.state === 'suspended') clickAudioCtx.resume();
  } catch {
    /* audio may be blocked */
  }
}

function playRatchetClick() {
  try {
    unlockClickAudio();
    const ctx = clickAudioCtx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const duration = 0.018;
    const buffer = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * duration)), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const env = Math.exp(-i / (data.length * 0.22));
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 2400;
    noiseFilter.Q.value = 1.8;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.22, now + 0.002);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + duration);

    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1860, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.014);
    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.exponentialRampToValueAtTime(0.08, now + 0.0015);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.016);
    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.018);
  } catch {
    /* ignore synthesis failures */
  }
}

function detentFeedback() {
  if (state.scrubberMuted) return;
  if (!clickGate.shouldPlay(performance.now())) return;
  playRatchetClick();
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(8);
  } catch {
    /* ignore unsupported haptics */
  }
}

function renderMuteButtons() {
  for (const button of [els.indexScrubMute, els.modalScrubMute]) {
    if (!button) continue;
    button.setAttribute('aria-pressed', state.scrubberMuted ? 'true' : 'false');
    button.title = state.scrubberMuted ? '开启机械刻度音效' : '静音机械刻度音效';
  }
}

function setScrubberMuted(muted) {
  state.scrubberMuted = Boolean(muted);
  if (chartFeatures) chartFeatures.writeMute(window.localStorage, state.scrubberMuted);
  renderMuteButtons();
}

function renderChartModeButtons() {
  for (const group of [els.indexChartMode, els.modalChartMode]) {
    if (!group) continue;
    group.querySelectorAll('.chart-mode-button').forEach((button) => {
      const active = button.dataset.mode === state.chartMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
}

function fillScrubTicks(container) {
  if (!container || !chartFeatures || container.childElementCount) return;
  const count = chartFeatures.DEFAULT_TICK_COUNT;
  const frag = document.createDocumentFragment();
  for (let index = 0; index < count; index += 1) {
    const tick = document.createElement('i');
    tick.className = index % 6 === 0 ? 'major' : 'minor';
    tick.style.left = `${(index / (count - 1)) * 100}%`;
    frag.appendChild(tick);
  }
  container.appendChild(frag);
}

function paintScrubber(kind, ratio, active) {
  const fill = kind === 'modal' ? els.modalScrubFill : els.indexScrubFill;
  const cursor = kind === 'modal' ? els.modalScrubCursor : els.indexScrubCursor;
  const track = kind === 'modal' ? els.modalScrubTrack : els.indexScrubTrack;
  const next = Math.min(1, Math.max(0, Number(ratio) || 0));
  if (fill) fill.style.width = `${next * 100}%`;
  if (cursor) {
    cursor.style.left = `${next * 100}%`;
    cursor.classList.toggle('active', Boolean(active));
  }
  if (track) track.setAttribute('aria-valuenow', String(Math.round(next * 100)));
}

function setOhlcReadout(el, row, visible) {
  if (!el) return;
  if (!visible || !row || !chartFeatures) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = chartFeatures.formatOhlcLabel(row);
  el.hidden = !el.textContent;
}

function inspectLabelFor(row, options = {}) {
  if (!chartFeatures || !row) return '';
  return chartFeatures.inspectClockLabel(row.ts, {
    multiDay: Boolean(options.multiDay),
    dayKey: row.dayKey,
    market: options.market || 'US'
  });
}

function applyIndexInspectQuote() {
  const payload = state.indexChartMeta || {};
  const row = state.indexChartView?.rows?.[state.indexInspect.rowIndex];
  if (!state.indexInspect.active || !row) return;
  state.indexInspectLabel = inspectLabelFor(row, { multiDay: Boolean(payload.multiDay || state.indexMultiDay) });
  renderIndexQuote(inspectIndexQuote(payload, row));
  renderIndexQuoteBasis(payload, true);
  renderQuoteMode();
  setOhlcReadout(els.indexOhlcReadout, row, state.chartMode === 'candle');
}

function restoreIndexInspectQuote() {
  state.indexInspectLabel = '';
  setOhlcReadout(els.indexOhlcReadout, null, false);
  if (state.indexChartMeta) {
    renderIndexQuote(indexQuote(state.indexChartMeta));
    renderIndexQuoteBasis(state.indexChartMeta, false);
  } else {
    renderIndexQuoteBasis(null, false);
  }
  renderQuoteMode();
}

function applyModalInspectQuote() {
  const row = state.modalChartView?.rows?.[state.modalInspect.rowIndex];
  if (!state.modalInspect.active || !row) return;
  const quote = inspectModalQuote(row);
  state.modalInspectLabel = inspectLabelFor(row, { market: state.modalMarket });
  renderModalQuote(quote);
  if (els.modalInspectBadge) {
    els.modalInspectBadge.hidden = false;
    els.modalInspectBadge.textContent = state.modalInspectLabel;
    els.modalInspectBadge.classList.add('inspect');
  }
  setOhlcReadout(els.modalOhlcReadout, row, state.chartMode === 'candle');
}

function restoreModalInspectQuote() {
  state.modalInspectLabel = '';
  setOhlcReadout(els.modalOhlcReadout, null, false);
  if (els.modalInspectBadge) {
    els.modalInspectBadge.hidden = true;
    els.modalInspectBadge.textContent = '';
    els.modalInspectBadge.classList.remove('inspect');
  }
  updateModalHeader();
}

function currentInspect(kind) {
  return kind === 'modal' ? state.modalInspect : state.indexInspect;
}

function setInspect(kind, next) {
  if (kind === 'modal') state.modalInspect = next;
  else state.indexInspect = next;
}

function currentView(kind) {
  return kind === 'modal' ? state.modalChartView : state.indexChartView;
}

function redrawInspectChart(kind) {
  if (kind === 'modal') {
    if (state.modalRows) drawMinuteChart(state.modalRows, state.modalBounds);
    return;
  }
  if (state.indexChartRows) {
    drawIndexChart(state.indexChartRows, state.indexChartBounds, state.indexChartMeta || {});
  }
}

function applyInspectRatio(kind, ratio, withFeedback, x = null) {
  if (!chartFeatures) return;
  const view = currentView(kind);
  if (!view?.rows?.length) return;
  const previous = currentInspect(kind);
  const moved = chartFeatures.moveInspect(
    previous,
    view.rows,
    view.bounds,
    ratio,
    chartFeatures.DEFAULT_TICK_COUNT,
    view.xAt,
    x
  );
  setInspect(kind, moved.state);
  paintScrubber(kind, moved.state.ratio, true);
  if (kind === 'modal') applyModalInspectQuote();
  else applyIndexInspectQuote();
  redrawInspectChart(kind);
  if (withFeedback && moved.crossed) detentFeedback();
}

function springScrubber(kind, from) {
  const cursor = kind === 'modal' ? els.modalScrubCursor : els.indexScrubCursor;
  const fill = kind === 'modal' ? els.modalScrubFill : els.indexScrubFill;
  if (!cursor || !chartFeatures) return;
  window.cancelAnimationFrame(springFrames[kind]);
  const started = performance.now();
  const duration = 280;
  const step = (now) => {
    const t = Math.min(1, (now - started) / duration);
    const ratio = chartFeatures.springRatio(from, t);
    if (fill) fill.style.width = `${ratio * 100}%`;
    cursor.style.left = `${ratio * 100}%`;
    if (t < 1) springFrames[kind] = window.requestAnimationFrame(step);
  };
  springFrames[kind] = window.requestAnimationFrame(step);
}

function releaseInspect(kind) {
  if (!chartFeatures) return;
  const previous = currentInspect(kind);
  if (!previous.active) return;
  const from = previous.ratio;
  setInspect(kind, chartFeatures.endInspect());
  paintScrubber(kind, 1, false);
  if (kind === 'modal') restoreModalInspectQuote();
  else restoreIndexInspectQuote();
  redrawInspectChart(kind);
  springScrubber(kind, from);
}

function ratioFromTrack(track, clientX) {
  const rect = track.getBoundingClientRect();
  return (clientX - rect.left) / Math.max(1, rect.width);
}

function inspectIntentFor(source, event, dragging) {
  if (!chartFeatures?.inspectPointerIntent) return 'ignore';
  return chartFeatures.inspectPointerIntent(source, event.type, {
    dragging,
    pointerType: event.pointerType,
    button: event.button
  });
}

function bindScrubber(kind, track) {
  if (!track) return;
  let dragging = false;
  let activePointerId = null;
  const start = (clientX) => {
    unlockClickAudio();
    window.cancelAnimationFrame(springFrames[kind]);
    applyInspectRatio(kind, ratioFromTrack(track, clientX), false);
    detentFeedback();
  };
  const move = (clientX) => {
    if (!dragging || !currentInspect(kind).active) return;
    applyInspectRatio(kind, ratioFromTrack(track, clientX), true);
  };
  const end = (event) => {
    const intent = inspectIntentFor('scrubber', event || { type: 'pointerup' }, dragging);
    if (intent !== 'end') return;
    if (event && activePointerId != null && event.pointerId !== activePointerId) return;
    dragging = false;
    activePointerId = null;
    releaseInspect(kind);
  };
  track.addEventListener('pointerdown', (event) => {
    if (inspectIntentFor('scrubber', event, dragging) !== 'start') return;
    event.preventDefault();
    dragging = true;
    activePointerId = event.pointerId;
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      /* capture is best-effort */
    }
    start(event.clientX);
  });
  track.addEventListener('pointermove', (event) => {
    if (inspectIntentFor('scrubber', event, dragging) !== 'move') return;
    if (activePointerId != null && event.pointerId !== activePointerId) return;
    move(event.clientX);
  });
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('lostpointercapture', end);
  track.addEventListener('touchmove', (event) => {
    event.preventDefault();
  }, { passive: false });
}

function drawCandles(ctx, rows, xAt, yAt, upColor, downColor, chartWidth) {
  const slot = chartWidth / Math.max(rows.length, 1);
  const bodyW = Math.max(2, Math.min(9, slot * 0.62));
  rows.forEach((row) => {
    const open = Number.isFinite(Number(row.open)) ? Number(row.open) : row.close;
    const high = Number.isFinite(Number(row.high)) ? Number(row.high) : Math.max(open, row.close);
    const low = Number.isFinite(Number(row.low)) ? Number(row.low) : Math.min(open, row.close);
    const rising = row.close >= open;
    const color = rising ? upColor : downColor;
    const x = xAt(row.ts);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yAt(high));
    ctx.lineTo(x, yAt(low));
    ctx.stroke();
    const top = yAt(Math.max(open, row.close));
    const bottom = yAt(Math.min(open, row.close));
    ctx.fillRect(x - bodyW / 2, top, bodyW, Math.max(1.2, bottom - top));
  });
}

function drawInspectCrosshair(ctx, row, xAt, yAt, padTop, padBottom, padLeft, right, height, dark) {
  if (!row) return;
  const x = xAt(row.ts);
  const y = yAt(row.close);
  ctx.save();
  ctx.strokeStyle = dark ? 'rgba(223, 248, 241, 0.7)' : 'rgba(23, 32, 42, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, padTop);
  ctx.lineTo(x, height - padBottom);
  ctx.moveTo(padLeft, y);
  ctx.lineTo(right, y);
  ctx.stroke();
  ctx.shadowColor = 'rgba(55, 223, 160, 0.95)';
  ctx.shadowBlur = 12;
  ctx.fillStyle = dark ? '#e8fff6' : '#0b6b45';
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

function setChartMode(mode) {
  const next = mode === 'candle' ? 'candle' : 'line';
  if (state.chartMode === next) return;
  state.chartMode = next;
  if (chartFeatures) {
    state.indexInspect = chartFeatures.createInspectState();
    state.modalInspect = chartFeatures.createInspectState();
  }
  state.indexInspectLabel = '';
  state.modalInspectLabel = '';
  renderChartModeButtons();
  restoreIndexInspectQuote();
  restoreModalInspectQuote();
  paintScrubber('index', 1, false);
  paintScrubber('modal', 1, false);
  redrawInspectChart('index');
  if (!els.stockModal.hidden) redrawInspectChart('modal');
}

function drawIndexChart(rows, bounds, payload = {}) {
  const canvas = els.indexChart;
  canvas.style.touchAction = 'pan-y';
  const shell = canvas.parentElement;
  const width = shell.clientWidth;
  const height = shell.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.floor(width * dpr));
  const pixelHeight = Math.max(1, Math.floor(height * dpr));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  if (canvas.style.width !== '100%') canvas.style.width = '100%';
  if (canvas.style.height !== '100%') canvas.style.height = '100%';

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  applyMarketNotice(payload);

  const validRows = (rows || []).filter(
    (row) => Number.isFinite(row.close) && Number.isFinite(row.ts)
  );
  const plotRows = plotRowsFor(validRows);
  const candleMode = state.chartMode === 'candle';
  const sectorSeries =
    state.indexKey === 'ai' && !candleMode && Array.isArray(payload.aiSectorSeries)
      ? payload.aiSectorSeries
          .map((sector) => ({
            ...sector,
            rows: (sector.rows || []).filter(
              (row) => Number.isFinite(row.close) && Number.isFinite(row.ts)
            )
          }))
          .filter((sector) => sector.rows.length)
      : [];
  if (!validRows.length) {
    els.indexChartRange.hidden = true;
    els.indexChartMessage.hidden = false;
    els.indexChartMessage.textContent = payload.partial
      ? '正在读取指数分时…'
      : formatMarketNotice(payload) || '该时段暂无指数分时，稍后自动更新';
    state.indexChartView = null;
    return;
  }
  els.indexChartMessage.hidden = true;

  const values = validRows.map((row) => row.close);
  const times = validRows.map((row) => row.ts);
  const preClose = indexQuote(payload).preClose;
  const sectorValues = sectorSeries.flatMap((sector) =>
    sector.rows.map((row) => row.close)
  );
  const candleValues = candleMode
    ? plotRows.flatMap((row) => [row.high, row.low, row.close, row.open]).filter(Number.isFinite)
    : [];
  const dataValues = [...values, ...sectorValues, ...candleValues].filter(Number.isFinite);
  let min = Math.min(...dataValues);
  let max = Math.max(...dataValues);
  const priceReference = Math.max(Math.abs(min), Math.abs(max), 1);
  const rawRange = Math.max(max - min, priceReference * 0.0015);
  const padding = rawRange * 0.12;
  min -= padding;
  max += padding;
  if (Number.isFinite(preClose)) {
    const tolerance = Math.max((max - min) * 0.2, priceReference * 0.001);
    if (preClose >= min - tolerance && preClose <= max + tolerance) {
      min = Math.min(min, preClose - padding * 0.2);
      max = Math.max(max, preClose + padding * 0.2);
    }
  }
  const range = max - min || 1;
  const startTime =
    bounds && Number.isFinite(bounds.start) && Number.isFinite(bounds.end)
      ? bounds.start
      : times[0];
  const endTime =
    bounds && Number.isFinite(bounds.start) && Number.isFinite(bounds.end)
      ? bounds.end
      : times[times.length - 1];
  const span = endTime - startTime || 1;
  const equalDayRanges = [];
  if (state.indexMultiDay && payload.multiDay) {
    const rangeMap = new Map();
    for (const row of validRows) {
      const key = row.dayKey || '';
      if (!key) continue;
      const range = rangeMap.get(key) || {
        key,
        start: row.ts,
        end: row.ts
      };
      range.start = Math.min(range.start, row.ts);
      range.end = Math.max(range.end, row.ts);
      rangeMap.set(key, range);
    }
    equalDayRanges.push(
      ...[...rangeMap.values()]
        .sort((a, b) => a.start - b.start)
        .map((range, index) => ({ ...range, index }))
    );
  }
  const style = getComputedStyle(document.body);
  const textColor = style.getPropertyValue('--muted').trim() || '#9aa3ae';
  const surfaceColor =
    style.getPropertyValue('--plot').trim() ||
    style.getPropertyValue('--surface').trim() ||
    '#0c1218';
  const borderColor = style.getPropertyValue('--border-soft').trim() || 'rgba(236, 230, 216, 0.07)';
  const upColor = style.getPropertyValue('--up').trim() || '#3ee0a4';
  const downColor = style.getPropertyValue('--down').trim() || '#ff6d6d';
  const markerHighColor = style.getPropertyValue('--marker-high').trim() || '#f0b429';
  const markerLowColor = style.getPropertyValue('--marker-low').trim() || '#8eb6ff';
  const lineColor =
    preClose !== null && values[values.length - 1] < preClose ? downColor : upColor;
  const pad = { left: 64, right: 16, top: 18, bottom: 14 };
  const chartWidth = width - pad.left - pad.right;
  const chartHeight = height - pad.top - pad.bottom;
  const xAt = (time) => {
    if (equalDayRanges.length > 1) {
      const range =
        equalDayRanges.find((item) => time >= item.start && time <= item.end) ||
        (time < equalDayRanges[0].start
          ? equalDayRanges[0]
          : equalDayRanges[equalDayRanges.length - 1]);
      const localSpan = range.end - range.start || 1;
      const localRatio = Math.min(1, Math.max(0, (time - range.start) / localSpan));
      return (
        pad.left +
        ((range.index + localRatio) / equalDayRanges.length) * chartWidth
      );
    }
    return pad.left + Math.min(1, Math.max(0, (time - startTime) / span)) * chartWidth;
  };
  const yAt = (value) => pad.top + ((max - value) / range) * chartHeight;
  state.indexChartView = {
    rows: plotRows,
    bounds: { start: startTime, end: endTime },
    xAt,
    yAt,
    padLeft: pad.left,
    chartWidth,
    payload
  };

  ctx.font = '12px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = pad.top + (i / 4) * chartHeight;
    const value = max - (i / 4) * range;
    const label = value.toFixed(2);
    const labelWidth = ctx.measureText(label).width;
    ctx.fillStyle = surfaceColor;
    ctx.fillRect(2, y - 8, labelWidth + 8, 16);
    ctx.strokeStyle = borderColor;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.fillText(label, 6, y + 4);
  }

  if (state.indexMultiDay && payload.multiDay) {
    const dayDividerColor =
      getComputedStyle(document.body).getPropertyValue('--day-line').trim() || '#b8c3d1';
    const seenDays = new Set();
    const dayStarts = [];
    for (const row of validRows) {
      const day = row.dayKey || '';
      if (!day || seenDays.has(day)) continue;
      seenDays.add(day);
      dayStarts.push(row.ts);
    }
    for (const timestamp of dayStarts.slice(1)) {
      const x = xAt(timestamp);
      ctx.save();
      ctx.globalAlpha = 0.72;
      ctx.strokeStyle = dayDividerColor;
      ctx.lineWidth = 0.9;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, height - pad.bottom);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (preClose !== null) {
    const baselineY = yAt(preClose);
    if (baselineY >= pad.top && baselineY <= height - pad.bottom) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = textColor;
      ctx.globalAlpha = 0.65;
      ctx.beginPath();
      ctx.moveTo(pad.left, baselineY);
      ctx.lineTo(width - pad.right, baselineY);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = textColor;
      ctx.textAlign = 'right';
      ctx.fillText('昨收', width - pad.right, Math.max(12, baselineY - 4));
      ctx.textAlign = 'left';
    }
  }

  const traceRows = (segmentRows) => {
    ctx.beginPath();
    segmentRows.forEach((row, index) => {
      const x = xAt(row.ts);
      const y = yAt(row.close);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
  };

  if (candleMode) {
    drawCandles(ctx, plotRows, xAt, yAt, upColor, downColor, chartWidth);
  } else {
    for (const segment of splitRowsByDay(validRows)) {
      if (segment.length <= 1) continue;
      const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
      gradient.addColorStop(0, `${lineColor}35`);
      gradient.addColorStop(1, `${lineColor}00`);
      traceRows(segment);
      ctx.lineTo(xAt(segment[segment.length - 1].ts), height - pad.bottom);
      ctx.lineTo(xAt(segment[0].ts), height - pad.bottom);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
      traceRows(segment);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 2.15;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }
  }

  for (const sector of sectorSeries) {
    const color = AI_SECTOR_COLORS[sector.key] || '#94a3b8';
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const segment of splitRowsByDay(sector.rows)) {
      if (segment.length > 1) {
        traceRows(segment);
        ctx.strokeStyle = color;
        ctx.stroke();
      } else {
        const row = segment[0];
        ctx.beginPath();
        ctx.arc(xAt(row.ts), yAt(row.close), 2.2, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
    ctx.restore();
  }

  const lastIndex = validRows.length - 1;
  const lastX = xAt(times[lastIndex]);
  const lastY = yAt(values[lastIndex]);
  if (!candleMode) {
    ctx.beginPath();
    ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
  }

  const maximum = Math.max(...values);
  const minimum = Math.min(...values);
  const maxIndex = values.indexOf(maximum);
  const minIndex = values.indexOf(minimum);
  const rangeHigh = Number.isFinite(payload.rangeHigh) ? payload.rangeHigh : maximum;
  const rangeLow = Number.isFinite(payload.rangeLow) ? payload.rangeLow : minimum;
  setFigure(els.indexChartHigh, rangeHigh.toFixed(2));
  setFigure(els.indexChartLow, rangeLow.toFixed(2));
  setFigure(
    els.indexChartAmplitude,
    Number.isFinite(payload.amplitude)
      ? `${payload.amplitude.toFixed(2)}%`
      : preClose !== null && preClose !== 0
        ? `${(((rangeHigh - rangeLow) / preClose) * 100).toFixed(2)}%`
        : '--'
  );
  els.indexChartRange.hidden = false;
  const marker = (index, value, markerColor) => {
    const x = xAt(times[index]);
    const y = yAt(value);
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = markerColor;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = surfaceColor;
    ctx.stroke();
  };
  if (!candleMode) {
    marker(maxIndex, maximum, markerHighColor);
    if (maxIndex !== minIndex || maximum !== minimum) {
      marker(minIndex, minimum, markerLowColor);
    }
  }

  const inspectRow = state.indexInspect?.active ? plotRows[state.indexInspect.rowIndex] : null;
  if (inspectRow) {
    drawInspectCrosshair(
      ctx,
      inspectRow,
      xAt,
      yAt,
      pad.top,
      pad.bottom,
      pad.left,
      width - pad.right,
      height,
      document.body.classList.contains('dark')
    );
  }

  els.indexChartStart.textContent = formatIndexTime(startTime);
  els.indexChartEnd.textContent = formatIndexTime(endTime);
  if (state.indexInspect?.active) applyIndexInspectQuote();
  else paintScrubber('index', 1, false);
}

function clearIndexChartFailure() {
  if (
    state.indexChartFailureText &&
    els.errorText.textContent === state.indexChartFailureText
  ) {
    els.errorText.textContent = state.data?.error || '';
  }
  state.indexChartFailureText = '';
  state.indexChartFailureCount = 0;
}

async function loadIndexChart(force = false) {
  if (state.indexKey === 'top10') return;
  const indexKey = state.indexKey;
  const period = indexChartPeriodKey();
  const days = state.indexMultiDay ? state.indexDays : 1;
  const cacheKey = `${indexKey}:${period}:${days}`;
  if (state.indexChartFailureKey !== cacheKey) {
    clearIndexChartFailure();
    state.indexChartFailureKey = cacheKey;
  }
  const cached = state.indexChartCache.get(cacheKey);
  const ttl = period === state.data?.session || period === 'full' ? 5000 : 60000;
  if (cached) {
    state.indexChartRows = cached.rows;
    state.indexChartBounds = cached.bounds;
    state.indexChartMeta = cached;
    updateIndexOverview(cached);
    drawIndexChart(cached.rows, cached.bounds, cached);
  } else if (!state.indexChartFailureText) {
    resetIndexChart('正在读取指数分时…');
  }
  if (cached && !force && Date.now() - cached.timestamp < ttl) return;

  const requestId = ++state.indexChartRequestId;
  state.indexChartLoading = true;
  state.lastIndexChartRefresh = Date.now();
  try {
    const response = await fetch(
      `/api/index-kline?index=${encodeURIComponent(indexKey)}&period=${encodeURIComponent(period)}&days=${days}&fast=${force ? '0' : '1'}`,
      { cache: 'no-store' }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || `HTTP ${response.status}`);
    }
    if (requestId !== state.indexChartRequestId || state.indexKey !== indexKey) return;
    clearIndexChartFailure();
    const previous = state.indexChartCache.get(cacheKey);
    const incomingRows = payload.rows || [];
    let bounds = payload.bounds || null;
    let rows = incomingRows;
    if (!rows.length && previous?.rows?.length) {
      const previousWindow = previous.bounds;
      const sameWindow =
        bounds &&
        previousWindow &&
        previousWindow.start === bounds.start &&
        previousWindow.end === bounds.end;
      if (sameWindow) {
        rows = previous.rows;
        bounds = previousWindow;
      }
    }
    const partial = Boolean(payload.partial);
    const next = {
      period,
      regularClose: payload.regularClose ?? null,
      regularPreClose: payload.regularPreClose ?? null,
      rows,
      bounds,
      preClose: payload.previousRegularClose ?? payload.preClose ?? null,
      price: payload.price ?? null,
      changePct: payload.changePct ?? null,
      changeValue: payload.changeValue ?? null,
      source: payload.source || '指数分时',
      openPrice: payload.openPrice ?? null,
      averagePrice: payload.averagePrice ?? null,
      rangeHigh: payload.rangeHigh ?? null,
      rangeLow: payload.rangeLow ?? null,
      amplitude: payload.amplitude ?? null,
      advances: payload.advances ?? null,
      declines: payload.declines ?? null,
      unchanged: payload.unchanged ?? null,
      constituentCount: payload.constituentCount ?? null,
      week52High: payload.week52High ?? null,
      week52Low: payload.week52Low ?? null,
      estimated: Boolean(payload.estimated),
      estimatedCoverage: payload.estimatedCoverage ?? null,
      yearRangeSource: payload.yearRangeSource || null,
      yearRangeUpdatedAt: payload.yearRangeUpdatedAt || null,
      stale: Boolean(payload.stale),
      warning: payload.warning || '',
      tradingDay: typeof payload.tradingDay === 'boolean' ? payload.tradingDay : null,
      aiSectorSeries: payload.aiSectorSeries || [],
      multiDay: Boolean(payload.multiDay),
      days: Number(payload.days) || days,
      partial,
      timestamp: Date.now()
    };
    state.indexChartCache.set(cacheKey, next);
    state.indexChartRows = next.rows;
    state.indexChartBounds = next.bounds;
    state.indexChartMeta = next;
    updateIndexOverview(next);
    drawIndexChart(next.rows, next.bounds, next);
  } catch (err) {
    if (requestId !== state.indexChartRequestId) return;
    if (state.indexChartRows?.length) {
      els.indexChartSource.textContent = `${
        state.indexChartMeta?.source || '指数分时'
      } · 数据延迟`;
      els.indexChartMessage.hidden = true;
      const cached = state.indexChartCache.get(cacheKey);
      if (cached) {
        cached.partial = true;
        cached.timestamp = Date.now();
      }
      state.lastIndexChartRefresh = Date.now() - CHART_REFRESH_MS + CHART_RETRY_MS;
      return;
    }
    state.indexChartFailureCount += 1;
    if (state.indexChartFailureCount < INDEX_CHART_FAILURE_LIMIT) {
      els.indexChartMessage.textContent = '正在读取指数分时…';
      els.indexChartMessage.hidden = false;
      els.indexChartSource.textContent = '正在读取指数分时';
      state.lastIndexChartRefresh = Date.now() - CHART_REFRESH_MS + CHART_RETRY_MS;
      return;
    }
    const message = `指数分时读取失败：${err.message}`;
    state.indexChartFailureText = message;
    els.errorText.classList.remove('repair-ok');
    els.errorText.textContent = message;
    els.indexChartMessage.textContent = message;
    els.indexChartMessage.hidden = false;
    els.indexChartSource.textContent = '指数分时读取失败';
  } finally {
    if (requestId === state.indexChartRequestId) state.indexChartLoading = false;
  }
}

function resolveChartBounds(times) {
  const bounds = state.modalBounds;
  const known = times.filter((value) => value !== null);
  if (!known.length) return [Date.now() - 1800000, Date.now()];
  if (bounds && Number.isFinite(bounds.start) && Number.isFinite(bounds.end) && bounds.end > bounds.start) {
    return [bounds.start, bounds.end];
  }
  let start = known[0];
  let end = known[known.length - 1];
  if (end - start < 60000) {
    start -= 30000;
    end += 30000;
  }
  return [start, end];
}

function buildModalTimeTicks(startTime, endTime, period) {
  const minute = 60000;
  const offsets =
    period === 'regular'
      ? [0, 90, 180, 270, 360, 390]
      : period === 'pre'
        ? [0, 60, 120, 180, 240, 300, 330]
        : period === 'post'
          ? [0, 60, 120, 180, 240]
          : period === 'overnight'
            ? [0, 120, 240, 360, 480]
            : period === 'full'
              ? [0, 240, 480, 810, 1200, 1440]
              : null;
  const duration = Math.max(0, endTime - startTime);
  if (offsets) {
    return offsets
      .map((offset) => offset * minute)
      .filter((offset) => offset <= duration)
      .map((offset) => startTime + offset);
  }
  return Array.from({ length: 5 }, (_, index) =>
    startTime + (duration * index) / 4
  );
}

function drawMinuteChart(rows, bounds) {
  const canvas = els.minuteChart;
  const shell = canvas.parentElement;
  const message = els.chartMessage;
  const width = shell.clientWidth;
  const height = shell.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.floor(width * dpr));
  const pixelHeight = Math.max(1, Math.floor(height * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  if (canvas.style.width !== '100%') canvas.style.width = '100%';
  if (canvas.style.height !== '100%') canvas.style.height = '100%';

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const validRows = (rows || []).filter((row) => Number.isFinite(row.close));
  const plotRows = plotRowsFor(validRows);
  const candleMode = state.chartMode === 'candle';
  if (!validRows.length) {
    message.textContent = '暂无分时数据';
    message.hidden = false;
    els.chartNote.hidden = true;
    state.modalChartView = null;
    return;
  }
  message.hidden = true;
  const values = validRows.map((row) => row.close);
  const distinctPrices = new Set(values.map((value) => value.toFixed(4))).size;
  els.chartNote.hidden = distinctPrices > 1;
  if (distinctPrices <= 1) {
    els.chartNote.textContent = '该时段成交稀少，价格暂无波动';
  }

  const times = validRows.map((row) => (Number.isFinite(row.ts) ? row.ts : null));
  if (bounds) state.modalBounds = bounds;
  const [startTime, endTime] = resolveChartBounds(times);
  const span = endTime - startTime || 1;

  const style = getComputedStyle(document.body);
  const textColor = style.getPropertyValue('--muted').trim() || '#647282';
  const surfaceColor = style.getPropertyValue('--surface').trim() || '#ffffff';
  const borderColor = style.getPropertyValue('--border-soft').trim() || '#edf1f5';
  const liveStock = state.data?.stocks?.find((item) => item.symbol === state.modalStockSymbol);
  const { preClose: previousClose } = stockQuote(liveStock, state.modalPeriod);
  const extended = usesSessionBase(liveStock, state.modalPeriod);
  const lineBase = extended ? previousClose : values[0];
  const lastPrice = validRows[validRows.length - 1].close;
  const lineColor = extended && (!lineBase || lastPrice === lineBase) ? textColor :
    lastPrice >= lineBase
      ? style.getPropertyValue('--up').trim() || '#07865b'
      : style.getPropertyValue('--down').trim() || '#d0342c';
  const markerHighColor = style.getPropertyValue('--marker-high').trim() || '#c88700';
  const markerLowColor = style.getPropertyValue('--marker-low').trim() || '#0b9f91';
  const vwapColor = style.getPropertyValue('--marker-high').trim() || '#e5a11d';
  let cumulativePriceVolume = 0;
  let cumulativeVolume = 0;
  const vwapValues = validRows.map((row) => {
    const high = Number.isFinite(Number(row.high)) ? Number(row.high) : row.close;
    const low = Number.isFinite(Number(row.low)) ? Number(row.low) : row.close;
    const volume = Number(row.volume) || 0;
    if (volume > 0) {
      cumulativePriceVolume += ((high + low + row.close) / 3) * volume;
      cumulativeVolume += volume;
    }
    return cumulativeVolume > 0 ? cumulativePriceVolume / cumulativeVolume : null;
  });
  const latestVwap = [...vwapValues].reverse().find((value) => Number.isFinite(value));
  setFigure(els.modalVwap, formatPrice(latestVwap));
  const livePrice = liveStock?.[state.modalPeriod]?.price;
  const liveRangeHigh = positiveRangePrice(liveStock?.[state.modalPeriod]?.high);
  const liveRangeLow = positiveRangePrice(liveStock?.[state.modalPeriod]?.low);
  const livePeriod = isLiveModalPeriod();
  const scaleValues = [...values, ...vwapValues.filter((value) => Number.isFinite(value))];
  if (extended && previousClose > 0) scaleValues.push(previousClose);
  if (candleMode) {
    scaleValues.push(
      ...plotRows.flatMap((row) => [row.high, row.low, row.open, row.close]).filter(Number.isFinite)
    );
  }
  if (livePeriod && Number.isFinite(livePrice)) {
    scaleValues.push(livePrice);
  }
  const min = Math.min(...scaleValues);
  const max = Math.max(...scaleValues);
  const firstPrice = validRows[0].close;
  const periodHigh = resolvePeriodRange(
    liveRangeHigh,
    validRows.map((row) => positiveRangePrice(row.high) ?? row.close),
    'high'
  );
  const periodLow = resolvePeriodRange(
    liveRangeLow,
    validRows.map((row) => positiveRangePrice(row.low) ?? row.close),
    'low'
  );
  const endText = livePeriod ? '--' : lastPrice.toFixed(2);
  els.summaryStart.className = comparePriceClass(firstPrice, previousClose);
  els.summaryEnd.className = comparePriceClass(livePeriod ? '--' : lastPrice, previousClose);
  els.summaryRangeHigh.className = comparePriceClass(periodHigh, previousClose);
  els.summaryRangeLow.className = comparePriceClass(periodLow, previousClose);
  setFigure(els.summaryStart, firstPrice.toFixed(2));
  setFigure(els.summaryEnd, endText);
  setFigure(els.summaryRangeHigh, periodHigh == null ? '--' : periodHigh.toFixed(2));
  setFigure(els.summaryRangeLow, periodLow == null ? '--' : periodLow.toFixed(2));
  const rawRange = max - min || Math.abs(max) * 0.01 || 1;
  const paddedMin = min - rawRange * 0.06;
  const paddedMax = max + rawRange * 0.06;
  const range = paddedMax - paddedMin || 1;
  const padX = 54;
  const padTop = 32;
  const padBottom = 30;
  const rightX = width - 12;
  const chartWidth = rightX - padX;
  const chartHeight = height - padTop - padBottom;
  const xAtTime = (time) =>
    padX + Math.min(1, Math.max(0, (time - startTime) / span)) * chartWidth;
  const xAt = (index) => {
    if (times[index] === null) {
      return padX + (index / Math.max(1, validRows.length - 1)) * chartWidth;
    }
    const value = Math.min(endTime, Math.max(startTime, times[index]));
    return xAtTime(value);
  };
  const yAt = (value) => padTop + ((paddedMax - value) / range) * chartHeight;
  state.modalChartView = {
    rows: plotRows,
    bounds: { start: startTime, end: endTime },
    xAt: (time) => xAtTime(time),
    yAt,
    padLeft: padX,
    chartWidth
  };

  ctx.font = '12px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = padTop + (i / 4) * chartHeight;
    const value = paddedMax - (i / 4) * range;
    const label = value.toFixed(2);
    ctx.font = '12px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
    const labelWidth = ctx.measureText(label).width;
    ctx.fillStyle = surfaceColor;
    ctx.fillRect(2, y - 8, labelWidth + 8, 16);
    ctx.strokeStyle = borderColor;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(rightX, y);
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.fillText(label, 6, y + 4);
  }

  const timeTicks = buildModalTimeTicks(startTime, endTime, state.modalPeriod);
  ctx.save();
  ctx.strokeStyle = borderColor;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 0.7;
  timeTicks.forEach((timestamp) => {
    const x = xAtTime(timestamp);
    ctx.beginPath();
    ctx.moveTo(x, padTop);
    ctx.lineTo(x, height - padBottom);
    ctx.stroke();
  });
  ctx.restore();

  if (extended && previousClose >= paddedMin && previousClose <= paddedMax && previousClose > 0) {
    ctx.save();
    ctx.strokeStyle = textColor;
    ctx.globalAlpha = 0.6;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padX, yAt(previousClose));
    ctx.lineTo(rightX, yAt(previousClose));
    ctx.stroke();
    ctx.restore();
  }

  const linePoints = validRows.map((row, index) => ({
    x: xAt(index),
    y: yAt(row.close)
  }));
  const traceLine = () => traceMonotoneSeries(ctx, linePoints);

  const hasLine = validRows.length > 1;

  if (candleMode) {
    drawCandles(ctx, plotRows, (time) => xAtTime(time), yAt, 
      style.getPropertyValue('--up').trim() || '#07865b',
      style.getPropertyValue('--down').trim() || '#d0342c',
      chartWidth);
  } else if (hasLine) {
    traceLine();
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 4.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
    traceLine();
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.15;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  const vwapPoints = vwapValues
    .map((value, index) => ({ value, index }))
    .filter((point) => point.value !== null);
  if (els.modalVwap?.parentElement) {
    els.modalVwap.parentElement.hidden = candleMode || vwapPoints.length < 2;
  }
  if (!candleMode) {
    ctx.beginPath();
    vwapPoints.forEach((point, pointIndex) => {
      const x = xAt(point.index);
      const y = yAt(point.value);
      if (pointIndex === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = vwapColor;
    ctx.lineWidth = 1.05;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (!candleMode) {
    ctx.beginPath();
    ctx.arc(xAt(validRows.length - 1), yAt(validRows[validRows.length - 1].close), 3.5, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
  }

  const closeMaximum = Math.max(...values);
  const closeMinimum = Math.min(...values);
  const maxIndex = values.indexOf(closeMaximum);
  const minIndex = values.indexOf(closeMinimum);
  const drawMarker = (index, value, markerColor) => {
    const x = xAt(index);
    const y = yAt(value);
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = markerColor;
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = style.getPropertyValue('--surface').trim() || '#ffffff';
    ctx.stroke();
  };
  if (!candleMode) {
    drawMarker(maxIndex, closeMaximum, markerHighColor);
    if (maxIndex !== minIndex || closeMaximum !== closeMinimum) {
      drawMarker(minIndex, closeMinimum, markerLowColor);
    }
  }

  const inspectRow = state.modalInspect?.active ? plotRows[state.modalInspect.rowIndex] : null;
  if (inspectRow) {
    drawInspectCrosshair(
      ctx,
      inspectRow,
      (time) => xAtTime(time),
      yAt,
      padTop,
      padBottom,
      padX,
      rightX,
      height,
      document.body.classList.contains('dark')
    );
  }

  ctx.fillStyle = textColor;
  ctx.font = '12px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  const visibleTicks =
    width >= 620
      ? timeTicks
      : [timeTicks[0], timeTicks[timeTicks.length - 1]].filter(Number.isFinite);
  visibleTicks.forEach((timestamp) => {
    const label =
      state.modalMarket === 'HK' ? formatHkTime(timestamp) : formatEtTime(timestamp);
    const textWidth = ctx.measureText(label).width;
    const textX = Math.min(
      width - textWidth / 2 - 3,
      Math.max(textWidth / 2 + 3, xAtTime(timestamp))
    );
    ctx.textAlign = 'center';
    ctx.fillText(label, textX, height - 9);
  });
  ctx.textAlign = 'left';
  if (els.modalChartStart) {
    els.modalChartStart.textContent =
      state.modalMarket === 'HK' ? formatHkTime(startTime) : formatEtTime(startTime);
  }
  if (els.modalChartEnd) {
    els.modalChartEnd.textContent =
      state.modalMarket === 'HK' ? formatHkTime(endTime) : formatEtTime(endTime);
  }
  if (state.modalInspect?.active) applyModalInspectQuote();
  else paintScrubber('modal', 1, false);
}

function clearChartCanvas() {
  const canvas = els.minuteChart;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function resetChartView(message) {
  state.modalRows = null;
  state.modalBounds = null;
  state.modalChartView = null;
  if (chartFeatures) state.modalInspect = chartFeatures.createInspectState();
  state.modalInspectLabel = '';
  setOhlcReadout(els.modalOhlcReadout, null, false);
  if (els.modalInspectBadge) els.modalInspectBadge.hidden = true;
  clearChartCanvas();
  els.chartNote.hidden = true;
  if (els.modalVwap?.parentElement) els.modalVwap.parentElement.hidden = true;
  els.summaryStart.className = 'flat';
  els.summaryEnd.className = 'flat';
  els.summaryRangeHigh.className = 'flat';
  els.summaryRangeLow.className = 'flat';
  setFigure(els.modalVwap, '--');
  setFigure(els.summaryStart, '--');
  setFigure(els.summaryEnd, '--');
  setFigure(els.summaryRangeHigh, '--');
  setFigure(els.summaryRangeLow, '--');
  if (message) {
    els.chartMessage.textContent = message;
    els.chartMessage.hidden = false;
  }
}

function closeStockModal() {
  els.stockModal.hidden = true;
  state.modalRows = null;
  state.modalBounds = null;
  state.modalStockSymbol = null;
  state.modalMarket = 'US';
  state.modalPeriodManual = false;
  if (chartFeatures) state.modalInspect = chartFeatures.createInspectState();
  state.modalInspectLabel = '';
  restoreModalInspectQuote();
}

function normalizeSession(session) {
  return ['pre', 'regular', 'post', 'overnight', 'full'].includes(session) ? session : 'full';
}

function isLiveModalPeriod(period = state.modalPeriod) {
  return period === 'full' || period === state.data?.session;
}

function renderChartTabs() {
  els.chartTabs.querySelectorAll('.chart-tab').forEach((button) => {
    button.classList.toggle('active', button.dataset.period === state.modalPeriod);
  });
}

function chartCacheKey(symbol, period) {
  return `${symbol}:${period}`;
}

function chartCacheTtl(period) {
  return isLiveModalPeriod(period) ? 10000 : 60000;
}

function drawActiveChart(symbol, period, rows, bounds) {
  if (state.modalStockSymbol !== symbol || state.modalPeriod !== period) return;
  state.modalRows = rows;
  state.modalBounds = bounds;
  drawMinuteChart(rows, bounds);
}

async function loadStockChart(symbol, period, options = {}) {
  if (!symbol) return null;
  const silent = Boolean(options.silent);
  const key = chartCacheKey(symbol, period);
  const active = state.modalStockSymbol === symbol && state.modalPeriod === period;
  const cached = state.modalCache.get(key);
  const fresh = Boolean(cached && Date.now() - cached.timestamp < chartCacheTtl(period));

  if (fresh && !options.retry && (silent || active)) {
    if (active) drawActiveChart(symbol, period, cached.rows, cached.bounds);
    return cached.rows;
  }
  if (active && !silent) {
    if (cached) {
      drawActiveChart(symbol, period, cached.rows, cached.bounds);
    } else {
      resetChartView('正在读取分时…');
    }
  }
  if (state.chartInFlight.has(key)) return state.chartInFlight.get(key);

  const request = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(
        `/api/kline?index=${encodeURIComponent(state.indexKey)}&symbol=${encodeURIComponent(
          symbol
        )}&period=${encodeURIComponent(period)}`,
        { cache: 'no-store', signal: controller.signal }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || '读取失败');
      const rows = data.rows || [];
      const bounds = data.bounds || null;
      if (rows.length) {
        const timestamp = data.stale || data.partial ? 0 : Date.now();
        state.modalCache.set(key, { rows, bounds, timestamp });
      } else {
        state.modalCache.delete(key);
      }
      drawActiveChart(symbol, period, rows, bounds);
      return rows;
    } catch (err) {
      if (state.modalStockSymbol === symbol && state.modalPeriod === period) {
        const timedOut = err?.name === 'AbortError' || err?.name === 'TimeoutError' ||
          /timeout|timed out|超时/i.test(err?.message);
        const error = document.createElement('div');
        error.className = 'chart-error';
        error.textContent = timedOut
          ? '分时读取超时，请检查网络后重试'
          : '分时读取失败，请检查网络后重试';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'chart-retry';
        retry.textContent = '重试';
        retry.addEventListener('click', () => {
          els.chartMessage.textContent = '正在读取分时…';
          loadStockChart(state.modalStockSymbol, state.modalPeriod, { retry: true });
        });
        error.append(retry);
        els.chartMessage.replaceChildren(error);
        els.chartMessage.hidden = false;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  state.chartInFlight.set(key, request);
  try {
    return await request;
  } finally {
    state.chartInFlight.delete(key);
  }
}

function formatHistoryPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price.toFixed(2) : '--';
}

async function loadStockMeta(symbol) {
  if (!symbol) return;
  const cached = state.metaCache.get(symbol);
  if (cached) {
    setFigure(els.summaryHigh, formatHistoryPrice(cached.high));
    setFigure(els.summaryLow, formatHistoryPrice(cached.low));
    return cached;
  }
  try {
    const response = await fetch(`/api/meta?symbol=${encodeURIComponent(symbol)}`, {
      cache: 'no-store'
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || '读取失败');
    const meta = { high: data.high, low: data.low };
    state.metaCache.set(symbol, meta);
    if (state.modalStockSymbol === symbol) {
      setFigure(els.summaryHigh, formatHistoryPrice(meta.high));
      setFigure(els.summaryLow, formatHistoryPrice(meta.low));
    }
    return meta;
  } catch {
    // 打开弹窗时已清空。较早的失败请求不能擦掉后来命中的缓存。
    return null;
  }
}

async function openStockModal(symbol) {
  const stock = state.data?.stocks?.find((item) => item.symbol === symbol);
  if (!stock) return;
  els.modalSymbol.textContent = stock.symbol;
  els.modalName.textContent = stock.name;
  els.stockModal.hidden = false;
  state.modalStockSymbol = symbol;
  state.modalMarket = stock.market || 'US';
  state.modalPeriod = normalizeSession(state.data?.session);
  state.modalPeriodManual = false;
  renderChartTabs();
  setFigure(els.summaryHigh, '--');
  setFigure(els.summaryLow, '--');
  resetChartView('正在读取分时…');
  updateModalHeader();
  loadStockMeta(symbol);
  await loadStockChart(symbol, state.modalPeriod);
}

function syncModalPeriod() {
  if (
    !state.modalStockSymbol ||
    els.stockModal.hidden ||
    state.modalPeriodManual ||
    !state.data
  ) {
    return;
  }
  const nextPeriod = normalizeSession(state.data.session);
  if (nextPeriod === state.modalPeriod) return;
  state.modalPeriod = nextPeriod;
  renderChartTabs();
  updateModalHeader();
  loadStockChart(state.modalStockSymbol, state.modalPeriod);
}

function updateModalHeader() {
  if (!state.modalStockSymbol || els.stockModal.hidden || !state.data) return;
  if (state.modalInspect?.active) {
    applyModalInspectQuote();
    return;
  }
  const stock = state.data.stocks.find((item) => item.symbol === state.modalStockSymbol);
  if (!stock) return;
  renderModalQuote(stockQuote(stock, state.modalPeriod));
  setFigure(els.summaryMarketCap, formatMarketCap(stock.marketCap));
}

function renderModalQuote(quote) {
  const direction = stockDirection(quote);
  els.modalPrice.className = `modal-price ${direction}`;
  setFigure(els.modalPrice, formatPrice(quote.price));
  setFigure(els.summaryPrevClose, formatPrice(quote.preClose));
  els.modalChange.className = `modal-change ${direction}`;
  els.modalChangeValue.className = `modal-change-value ${direction}`;
  setFigure(els.modalChange, formatPct(quote.changePct));
  setFigure(els.modalChangeValue, formatChangeValue(quote.changeValue));
}

function renderStatus() {
  const { data } = state;
  if (!data) return;
  els.eyebrow.textContent = data.indexEyebrow || '--';
  setFigure(els.indexChartConstituents, formatInteger(data.constituentCount));
  if (els.pageTitle) els.pageTitle.textContent = data.indexTitle || '--';
  els.sourceName.textContent = data.source || '--';
  els.sourceDot.className = 'source-dot';
  if (data.futuConnected && data.session !== 'closed') els.sourceDot.classList.add('connected');
  if (data.error) els.sourceDot.classList.add('error');

  els.etTime.textContent = data.etTime || '--';
  els.beijingTime.textContent = data.beijingLabel || '--';
  renderQuoteMode();
  els.errorText.textContent = data.error || state.indexChartFailureText || '';
  if (state.indexChartFailureText && !data.error) els.errorText.classList.remove('repair-ok');
  updateModalHeader();
  if (
    state.modalStockSymbol &&
    !els.stockModal.hidden &&
    !document.hidden &&
    isLiveModalPeriod() &&
    Date.now() - state.lastChartRefresh > CHART_REFRESH_MS
  ) {
    state.lastChartRefresh = Date.now();
    loadStockChart(state.modalStockSymbol, state.modalPeriod, { silent: true });
  }

  const updated = data.lastUpdated ? new Date(data.lastUpdated) : null;
  const pollSeconds = (data.session && data.session !== 'closed' ? POLL_LIVE_MS : POLL_IDLE_MS) / 1000;
  const quoteState = data.marketOpen ? '行情实时' : '行情休市';
  els.updateMeta.textContent = updated
    ? `最后更新 ${updated.toLocaleTimeString('zh-CN', { hour12: false })} · ${quoteState} · 每 ${pollSeconds} 秒`
    : '最后更新 --';
}

function renderIndexTabs() {
  els.indexTabs.querySelectorAll('.index-tab').forEach((button) => {
    button.classList.toggle('active', button.dataset.index === state.indexKey);
  });
}

function renderDayTabs() {
  if (!els.dayTabs) return;
  els.dayTabs.querySelectorAll('.day-tab').forEach((button) => {
    const days = Number(button.dataset.days);
    const active = state.indexMultiDay && days === state.indexDays;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function renderIndexModeButton() {
  if (!els.indexModeButton) return;
  els.indexModeButton.classList.toggle('active', state.indexMultiDay);
  els.indexModeButton.setAttribute('aria-pressed', state.indexMultiDay ? 'true' : 'false');
}

function renderIndexOverviewStatus() {
  const top10Mode = state.indexKey === 'top10';
  const hideSessions = top10Mode || state.indexMultiDay;
  els.indexOverview.hidden = top10Mode;
  els.segments.hidden = hideSessions;
  if (els.sessionControl) els.sessionControl.hidden = hideSessions;
  if (els.dayControl) els.dayControl.hidden = top10Mode || !state.indexMultiDay;
  renderIndexModeButton();
  document.body.classList.toggle('page-top10', top10Mode);
  document.body.classList.toggle('multi-day', state.indexMultiDay && !top10Mode);
  syncViewTitle();
  if (top10Mode) return;
  els.indexChartTitle.textContent = indexDisplayName();
}

function renderSegments() {
  const top10Mode = state.indexKey === 'top10';
  els.segments.querySelectorAll('.segment').forEach((button) => {
    button.classList.toggle('active', button.dataset.sort === state.sortKey);
  });
  document.body.dataset.sort = state.sortKey || '';
  document.body.classList.toggle(
    'sort-asc',
    state.sortKey === 'marketCap' ? Boolean(state.marketCapAsc) : Boolean(state.periodAsc)
  );
  const meta = state.data?.indexWeightMeta;
  const estimated = meta?.weightSource?.endsWith('估算');
  const label = top10Mode ? '市值占比' : estimated ? '指数占比（估）' : '指数占比';
  const source = top10Mode
    ? '按前十五中已知市值之和计算，缺失不计入'
    : [meta?.weightSource, meta?.weightDate].filter(Boolean).join(' · ');
  setText(els.weightLabel, label);
  els.weightLabel.closest('th').title = source;
  const arrow = state.weightSort === 'asc' ? '↑' : state.weightSort ? '↓' : '↕';
  setText(els.phoneWeightSort, `${estimated ? '估算占比' : label} ${arrow}`);
  els.phoneWeightSort.title = source;
  els.phoneWeightSort.classList.toggle('active', Boolean(state.weightSort));
  const activeKey = state.weightSort ? 'indexWeight' : state.sortKey;
  els.table.querySelectorAll('th.sortable').forEach((th) => {
    const key = th.dataset.sort;
    const active = key === activeKey;
    th.classList.toggle('locked', top10Mode && !['marketCap', 'indexWeight'].includes(key));
    th.classList.toggle('active', active);
    const asc = key === 'marketCap' ? state.marketCapAsc : state.periodAsc;
    th.dataset.dir = key === 'indexWeight' ? state.weightSort || 'desc' : asc ? 'asc' : 'desc';
    th.setAttribute('aria-sort', !active ? 'none' : th.dataset.dir === 'asc' ? 'ascending' : 'descending');
  });
}

function chooseDefaultSort() {
  if (state.indexKey === 'top10') return 'marketCap';
  const session = state.data?.session;
  if (session && PERIOD_KEYS.includes(session)) return session;
  return 'full';
}

function renderAiSectorPanel() {
  const visible = state.indexKey === 'ai';
  els.aiSectorPanel.hidden = !visible;
  if (!visible) return;
  const period = state.sortKey === 'marketCap' ? 'full' : state.sortKey || 'full';
  const overview = state.data?.aiSectors?.[period];
  els.aiSectorPanel.replaceChildren();
  if (!overview?.sectors?.length) {
    const empty = document.createElement('div');
    empty.className = 'ai-sector-empty';
    empty.textContent = '正在读取AI板块数据…';
    els.aiSectorPanel.appendChild(empty);
    return;
  }
  const heading = document.createElement('div');
  heading.className = 'ai-sector-heading';
  const title = document.createElement('strong');
  title.textContent = 'AI五大板块';
  const note = document.createElement('span');
  note.textContent = `${overview.liveSectorCount}/${overview.totalSectorCount} 个板块有效 · 自建等权合成 · 基点 1000`;
  heading.append(title, note);
  els.aiSectorPanel.appendChild(heading);
  const grid = document.createElement('div');
  grid.className = 'ai-sector-grid';
  for (const sector of overview.sectors) {
    const card = document.createElement('article');
    card.className = 'ai-sector-card';
    const top = document.createElement('div');
    top.className = 'ai-sector-top';
    const name = document.createElement('strong');
    name.textContent = sector.name;
    const change = document.createElement('span');
    const available = Number.isFinite(sector.changePct);
    change.className = available ? metricClass(sector.changePct) : 'flat';
    change.textContent = available ? formatPct(sector.changePct) : '暂无行情';
    top.append(name, change);
    const level = document.createElement('div');
    level.className = available ? 'ai-sector-level' : 'ai-sector-level is-empty';
    level.textContent = available ? formatPrice(sector.level) : '--';
    const meta = document.createElement('div');
    meta.className = 'ai-sector-meta';
    meta.textContent = `${sector.available}/${sector.publicCount} 只有效 · 涨 ${sector.advances} 跌 ${sector.declines}`;
    card.append(top, level, meta);
    const members = document.createElement('div');
    members.className = 'ai-sector-members';
    for (const member of sector.members || []) {
      const chip = document.createElement('span');
      chip.className = 'ai-sector-member';
      const symbol = document.createElement('b');
      symbol.textContent = member.symbol;
      const memberChange = document.createElement('i');
      const stock = state.data.stocks.find(item => item.symbol === member.symbol);
      const quote = stock ? stockQuote(stock, period) : member;
      const memberAvailable = Number.isFinite(quote.changePct);
      memberChange.className = memberAvailable ? stockDirection(quote) : 'flat is-empty';
      memberChange.textContent = memberAvailable ? formatPct(quote.changePct) : '--';
      chip.title = member.name || member.symbol;
      chip.append(symbol, memberChange);
      members.appendChild(chip);
    }
    card.appendChild(members);
    grid.appendChild(card);
  }
  els.aiSectorPanel.appendChild(grid);
}

const PHONE_PAGES = {
  sox: {
    kicker: 'ZERO POINT WAVE · DATA TRACE',
    title: '费城半导体',
    subtitle: '分时轨迹 · 成分股变化记录',
    listTitle: '成分股排序'
  },
  ndx: {
    kicker: 'ZERO POINT WAVE · DATA TRACE',
    title: '纳斯达克100',
    subtitle: '分时轨迹 · 成分股变化记录',
    listTitle: '成分股排序'
  },
  ai: {
    kicker: 'ZERO POINT WAVE · AI MAINLINE',
    title: 'AI主线 · 五大板块与核心公司',
    subtitle: '分时轨迹 · 成分股变化记录',
    listTitle: 'AI板块与成分股'
  },
  top10: {
    kicker: 'ZERO POINT WAVE · MARKET CAP',
    title: '全美股 · 总市值前十五',
    subtitle: '总市值排名 · 个人数据观察',
    listTitle: '美股市值前十五'
  }
};

function phoneListSubtitle() {
  if (state.weightSort) {
    const direction = state.weightSort === 'asc' ? '从低到高' : '从高到低';
    return `${state.indexKey === 'top10' ? '市值占比' : '指数占比'}${direction}`;
  }
  if (state.indexKey === 'top10' || state.sortKey === 'marketCap') return '按总市值从高到低';
  const period = PERIOD_NAMES[state.sortKey] || '盘中';
  if (state.indexKey === 'ai') return `自建等权 · ${period}涨跌幅`;
  return `${period}涨跌幅`;
}

function renderPhoneChrome() {
  const page = PHONE_PAGES[state.indexKey] || PHONE_PAGES.sox;
  if (els.phoneKicker) els.phoneKicker.textContent = page.kicker;
  if (els.phoneTitle) els.phoneTitle.textContent = state.data?.indexTitle || page.title;
  if (els.phoneSubtitle) els.phoneSubtitle.textContent = page.subtitle;
  if (els.phoneListTitle) els.phoneListTitle.textContent = page.listTitle;
  if (els.phoneListSubtitle) {
    const meta = state.data?.indexWeightMeta;
    const partial = state.indexKey === 'top10' && meta?.weightedCount < meta?.constituentCount;
    els.phoneListSubtitle.textContent = partial
      ? `按已知市值计算（${meta.weightedCount} 只）` : phoneListSubtitle();
  }
  const count = state.data?.stocks?.length;
  if (els.phoneStockCount) els.phoneStockCount.textContent = Number.isFinite(count) ? `${count} 只` : '';
  if (!state.data) return;
  if (els.phoneSourceName) els.phoneSourceName.textContent = state.data.source || '--';
  if (els.phoneSourceDot) els.phoneSourceDot.className = els.sourceDot.className;
  if (els.phoneEtTime) els.phoneEtTime.textContent = state.data.etTime || '--:--';
}

function render() {
  renderIndexTabs();
  renderDayTabs();
  renderIndexModeButton();
  renderIndexOverviewStatus();
  renderStatus();
  renderSegments();
  renderTable();
  renderAiSectorPanel();
  renderPhoneChrome();
}

async function load(force = false) {
  if (state.loading) return;
  state.loading = true;
  if (!state.repairingIndex) els.repairButton.classList.add('loading');
  if (els.phoneRefreshButton && !state.repairingIndex) els.phoneRefreshButton.classList.add('loading');
  try {
    const requestedIndex = state.indexKey;
    const suffix = `index=${encodeURIComponent(requestedIndex)}`;
    const url = force ? `/api/refresh?${suffix}` : `/api/data?${suffix}`;
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (state.indexKey !== requestedIndex) return;
    const previous = state.data?.indexWeightMeta;
    const next = data.indexWeightMeta;
    const revised = previous && next && (previous.constituentsUpdatedAt !== next.constituentsUpdatedAt ||
      previous.weightSource !== next.weightSource || previous.weightDate !== next.weightDate);
    if (revised) {
      for (const key of state.indexChartCache.keys()) {
        if (key.startsWith(`${requestedIndex}:`)) state.indexChartCache.delete(key);
      }
    }
    if (state.modalStockSymbol && !data.stocks.some(stock => stock.symbol === state.modalStockSymbol)) {
      closeStockModal();
    }
    state.data = data;
    state.dataCache.set(requestedIndex, data);
    if (state.indexKey === 'top10') {
      state.sortKey = 'marketCap';
      state.marketCapAsc = false;
    } else if (!SORT_KEYS.includes(state.sortKey)) {
      state.sortKey = state.periodSortKey || chooseDefaultSort();
    }
    if (PERIOD_KEYS.includes(state.sortKey)) state.periodSortKey = state.sortKey;
    syncModalPeriod();
    render();
    if (
      state.indexKey !== 'top10' &&
      (revised || Date.now() - state.lastIndexChartRefresh > CHART_REFRESH_MS || force)
    ) {
      loadIndexChart(force);
    }
  } catch (err) {
    els.errorText.classList.remove('repair-ok');
    els.errorText.textContent = `读取失败：${err.message}`;
  } finally {
    state.loading = false;
    if (!state.repairingIndex) els.repairButton.classList.remove('loading');
    if (els.phoneRefreshButton && !state.repairingIndex) els.phoneRefreshButton.classList.remove('loading');
  }
}

async function repairIndexChart() {
  if (state.repairingIndex || state.indexKey === 'top10') return;
  const indexKey = state.indexKey;
  const period = indexChartPeriodKey();
  state.repairingIndex = true;
  els.repairButton.disabled = true;
  els.repairButton.classList.add('loading', 'repairing');
  els.repairButtonText.textContent = '检测中';
  els.errorText.textContent = '';
  try {
    const response = await fetch(
      `/api/index-repair?index=${encodeURIComponent(indexKey)}&period=${encodeURIComponent(period)}`,
      { method: 'POST', cache: 'no-store' }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || `HTTP ${response.status}`);
    }
    for (const key of [...state.indexChartCache.keys()]) {
      if (key.startsWith(`${indexKey}:`)) state.indexChartCache.delete(key);
    }
    state.dataCache.delete(indexKey);
    state.indexChartRows = null;
    state.indexChartMeta = null;
    state.indexChartRequestId += 1;
    await Promise.all([load(false), loadIndexChart(true)]);
    els.errorText.textContent = payload.summary || '检测修复完成';
    els.errorText.classList.add('repair-ok');
  } catch (err) {
    els.errorText.classList.remove('repair-ok');
    els.errorText.textContent = `检测修复失败：${err.message}`;
  } finally {
    state.repairingIndex = false;
    els.repairButton.disabled = false;
    els.repairButton.classList.remove('loading', 'repairing');
    els.repairButtonText.textContent = '补线';
  }
}

els.indexTabs.addEventListener('click', async (event) => {
  const button = event.target.closest('.index-tab');
  if (!button || button.dataset.index === state.indexKey) return;
  if (PERIOD_KEYS.includes(state.sortKey)) state.periodSortKey = state.sortKey;
  state.indexKey = button.dataset.index;
  state.weightSort = null;
  if (state.indexKey === 'top10') {
    state.sortKey = 'marketCap';
    state.marketCapAsc = false;
    state.periodAsc = false;
  } else {
    state.sortKey = state.periodSortKey || null;
    state.marketCapAsc = false;
    state.periodAsc = false;
  }
  const cachedData = state.dataCache.get(state.indexKey);
  state.data = cachedData || null;
  if (state.data) {
    if (state.indexKey === 'top10') {
      state.sortKey = 'marketCap';
    } else if (!SORT_KEYS.includes(state.sortKey)) {
      state.sortKey = state.periodSortKey || chooseDefaultSort();
    }
  }
  state.indexChartRequestId += 1;
  if (state.indexKey !== 'top10') {
    loadIndexChart(false);
  } else {
    resetIndexChart('');
  }
  render();
  await load(false);
});

function selectDaySpan(days) {
  if (state.indexKey === 'top10') return;
  const nextDays = Math.min(10, Math.max(1, Number(days) || 1));
  if (nextDays <= 1) {
    if (!state.indexMultiDay) return;
    state.indexMultiDay = false;
    state.weightSort = null;
    state.sortKey =
      state.periodSortKey && PERIOD_KEYS.includes(state.periodSortKey)
        ? state.periodSortKey
        : chooseDefaultSort();
    state.indexChartCache.clear();
    state.animateNextRender = true;
    render();
    loadIndexChart(true);
    return;
  }
  if (state.indexMultiDay && nextDays === state.indexDays) return;
  if (!state.indexMultiDay) {
    if (PERIOD_KEYS.includes(state.sortKey)) state.periodSortKey = state.sortKey;
    state.indexMultiDay = true;
    state.weightSort = null;
    state.sortKey = indexChartPeriodKey();
    state.periodAsc = false;
    state.marketCapAsc = false;
  }
  state.indexDays = nextDays;
  state.indexChartCache.clear();
  state.animateNextRender = true;
  render();
  loadIndexChart(true);
}

function toggleMultiDay() {
  if (state.indexKey === 'top10') return;
  if (state.indexMultiDay) {
    selectDaySpan(1);
    return;
  }
  selectDaySpan(state.indexDays >= 2 ? state.indexDays : 3);
}

els.indexModeButton.addEventListener('click', toggleMultiDay);

els.dayTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.day-tab');
  if (!button) return;
  selectDaySpan(button.dataset.days);
});

// Weight changes the row order only. Keep the selected chart period and the
// phone's price/change (or market cap) visible while sorting.
function changeSort(key) {
  if (key === 'indexWeight') {
    state.weightSort = state.weightSort === 'desc' ? 'asc' : 'desc';
  } else {
    if (!SORT_KEYS.includes(key) || (state.indexKey === 'top10' && key !== 'marketCap')) return;
    const previousChartPeriod = indexChartPeriodKey();
    const toggle = !state.weightSort && state.sortKey === key && state.indexKey !== 'top10';
    state.weightSort = null;
    state.marketCapAsc = toggle && key === 'marketCap' && !state.marketCapAsc;
    state.periodAsc = toggle && key !== 'marketCap' && !state.periodAsc;
    state.sortKey = key;
    if (PERIOD_KEYS.includes(key)) state.periodSortKey = key;
    if (indexChartPeriodKey() !== previousChartPeriod) loadIndexChart();
  }
  state.animateNextRender = true;
  render();
}

els.phoneWeightSort.addEventListener('click', () => changeSort('indexWeight'));
els.segments.addEventListener('click', (event) => {
  const button = event.target.closest('.segment');
  if (button) changeSort(button.dataset.sort);
});
els.table.addEventListener('click', (event) => {
  const th = event.target.closest('th.sortable');
  if (th) changeSort(th.dataset.sort);
});

if (els.phoneRefreshButton) {
  els.phoneRefreshButton.addEventListener('click', () => {
    if (state.loading || state.repairingIndex) return;
    load(true);
  });
}

els.repairButton.addEventListener('click', () => {
  if (state.repairingIndex) return;
  if (state.indexKey === 'top10') {
    load(true);
    return;
  }
  repairIndexChart();
});

applyTheme(localStorage.getItem(THEME_KEY) || 'dark');

els.themeButton.addEventListener('click', () => {
  applyTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
});

fillScrubTicks(els.indexScrubTicks);
fillScrubTicks(els.modalScrubTicks);
renderMuteButtons();
renderChartModeButtons();
paintScrubber('index', 1, false);
paintScrubber('modal', 1, false);
bindScrubber('index', els.indexScrubTrack);
bindScrubber('modal', els.modalScrubTrack);

function bindChartModeGroup(group) {
  if (!group) return;
  group.addEventListener('click', (event) => {
    const button = event.target.closest('.chart-mode-button');
    if (!button) return;
    setChartMode(button.dataset.mode);
  });
}
bindChartModeGroup(els.indexChartMode);
bindChartModeGroup(els.modalChartMode);

function bindMuteButton(button) {
  if (!button) return;
  button.addEventListener('click', () => {
    unlockClickAudio();
    setScrubberMuted(!state.scrubberMuted);
  });
}
bindMuteButton(els.indexScrubMute);
bindMuteButton(els.modalScrubMute);

els.tableBody.addEventListener('click', (event) => {
  const row = event.target.closest('tr[data-symbol]');
  if (!row) return;
  openStockModal(row.dataset.symbol);
});

els.modalClose.addEventListener('click', closeStockModal);
els.chartTabs.addEventListener('click', (event) => {
  const button = event.target.closest('.chart-tab');
  if (!button || !state.modalStockSymbol) return;
  state.modalPeriod = button.dataset.period;
  state.modalPeriodManual = true;
  renderChartTabs();
  updateModalHeader();
  resetChartView('正在读取分时…');
  loadStockChart(state.modalStockSymbol, state.modalPeriod);
});
els.stockModal.addEventListener('click', (event) => {
  if (event.target === els.stockModal) closeStockModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.stockModal.hidden) closeStockModal();
});
window.addEventListener('resize', () => {
  if (!els.stockModal.hidden && state.modalRows) {
    drawMinuteChart(state.modalRows, state.modalBounds);
  }
  if (state.indexChartRows) {
    drawIndexChart(
      state.indexChartRows,
      state.indexChartBounds,
      state.indexChartMeta || {}
    );
  }
});

if (typeof ResizeObserver === 'function') {
  const redrawVisibleCharts = () => {
    if (state.indexChartRows?.length) {
      drawIndexChart(state.indexChartRows, state.indexChartBounds, state.indexChartMeta || {});
    }
    if (!els.stockModal.hidden && state.modalRows?.length) {
      drawMinuteChart(state.modalRows, state.modalBounds);
    }
  };
  const observer = new ResizeObserver(redrawVisibleCharts);
  const indexShell = document.querySelector('.index-chart-shell');
  const modalShell = document.querySelector('.chart-shell');
  if (indexShell) observer.observe(indexShell);
  if (modalShell) observer.observe(modalShell);
}

let pollTimer = null;

function scheduleNextPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  const session = state.data?.session;
  const interval = document.hidden
    ? POLL_HIDDEN_MS
    : session && session !== 'closed'
      ? POLL_LIVE_MS
      : POLL_IDLE_MS;
  pollTimer = setTimeout(async () => {
    await load();
    scheduleNextPoll();
  }, interval);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) load();
  scheduleNextPoll();
});

load().then(scheduleNextPoll);
