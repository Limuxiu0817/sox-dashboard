import { fetchAllBoards, fetchBoard, fetchIndexKline, fetchStockKline, fetchStockMeta } from '../core/api';
import { createRule, evaluateRules, snapshotsFromBoard, type QuoteSnapshot } from '../core/alerts';
import { buildShareCardModel, generateSessionBrief } from '../core/brief';
import { boardContributionSummary } from '../core/contribution';
import { formatChange, formatInteger, formatMarketCap, formatPct, formatPrice, formatWeight, metricClass } from '../core/format';
import { isMultiDaySeries } from '../core/chart-axis';
import { buildHeatmap, groupHeatmap, heatColor } from '../core/heatmap';
import { sortStocks, stockQuote } from '../core/normalize';
import { displayStockQuote, stockQuoteBasis } from '../core/stock-quote';
import { acceptResponse, defaultAlertThreshold, missingBriefKlineKeys } from '../core/refresh-guard';
import { alertsPausedForSession, chooseDefaultPeriod, indexQuote, indexQuoteBasis, sessionBadge } from '../core/replay';
import {
  DEFAULT_TICK_COUNT,
  beginInspect,
  createInspectState,
  endInspect,
  inspectClockLabel,
  inspectQuote,
  liveQuote,
  moveInspect,
  sessionTimeLabel,
  type InspectState
} from '../core/scrubber';
import {
  loadAlertHistory,
  loadAlerts,
  loadSettings,
  loadWatchlist,
  saveAlertHistory,
  saveAlerts,
  saveSettings,
  saveWatchlist
} from '../core/storage';
import type {
  AlertEvent,
  AlertKind,
  AlertRule,
  AppSettings,
  BoardPayload,
  IndexKey,
  IndexKlinePayload,
  KlineRow,
  PeriodKey,
  StockKlinePayload,
  StockRow,
  TabKey,
  WatchItem
} from '../core/types';
import { displayRows, type ChartMode } from '../core/candles';
import { INDEX_KEYS, INDEX_NAMES, INDEX_SHORT, PERIOD_KEYS, PERIOD_NAMES } from '../core/types';
import {
  ensureNotifyPermission,
  haptic,
  hapticTick,
  lockOrientation,
  pushLocalNotice,
  shareImage,
  shareText
} from '../native/bridge';
import { playRatchetClick, unlockClickAudio } from '../native/click';
import { crosshairLabel, drawMarketChart, hitTestChart } from './chart';
import { renderShareCard } from './share-card';

interface DetailState {
  indexKey: IndexKey;
  stock: StockRow;
  period: PeriodKey;
  kline: StockKlinePayload | null;
  historyHigh: number | null;
  historyLow: number | null;
}

export function mountApp(root: HTMLElement) {
  const params = new URLSearchParams(location.search);
  const state = {
    tab: (params.get('tab') as TabKey) || 'market',
    indexKey: (INDEX_KEYS.includes(params.get('index') as IndexKey) ? params.get('index') : 'sox') as IndexKey,
    period: (PERIOD_KEYS.includes(params.get('period') as PeriodKey) ? params.get('period') : 'full') as PeriodKey,
    periodPinned: params.has('period') || Number(params.get('days') || 1) > 1,
    days: Number(params.get('days') || 1) || 1,
    landscape: params.get('landscape') === '1',
    settingsOpen: params.get('settings') === '1',
    boards: {} as Partial<Record<IndexKey, BoardPayload>>,
    klines: {} as Record<string, IndexKlinePayload>,
    settings: loadSettings(),
    watchlist: loadWatchlist(),
    alerts: loadAlerts(),
    history: loadAlertHistory(),
    detail: null as DetailState | null,
    banner: '',
    error: '',
    loading: true,
    crosshair: null as number | null,
    inspect: createInspectState(),
    chartMode: (params.get('chart') === 'kline' ? 'candle' : 'line') as ChartMode,
    heatSize: 'weight' as 'weight' | 'cap',
    sharePng: '',
    briefText: '',
    sortMode: 'change' as 'change' | 'weight' | 'cap'
  };

  const previousQuotes = new Map<string, QuoteSnapshot>();
  let pollTimer = 0;
  let touchX = 0;
  let viewSeq = 0;
  let swipeLocked = false;
  let springFrame = 0;
  const previewScrub = params.get('scrub');

  function klineKey(index = state.indexKey, period = state.period, days = state.days) {
    return `${index}:${period}:${days}`;
  }

  function currentBoard() {
    return state.boards[state.indexKey] || null;
  }

  function currentKline() {
    return state.klines[klineKey()] || null;
  }

  function currentDisplayRows() {
    if (state.detail?.kline) return displayRows(state.detail.kline.rows, state.chartMode);
    return displayRows(currentKline()?.rows || [], state.chartMode);
  }

  function currentDisplayBounds() {
    return state.detail?.kline?.bounds || currentKline()?.bounds || null;
  }

  function currentMultiDay() {
    const payload = state.detail?.kline || currentKline();
    const days = payload && 'days' in payload ? payload.days : state.days;
    const multiDay = payload && 'multiDay' in payload ? payload.multiDay : state.days > 1;
    return isMultiDaySeries(currentDisplayRows(), days, multiDay);
  }

  function chartModeToggle() {
    return `
      <div class="mode-switch" data-no-swipe>
        <button class="${state.chartMode === 'line' ? 'active' : ''}" data-chart-mode="line">走线</button>
        <button class="${state.chartMode === 'candle' ? 'active' : ''}" data-chart-mode="candle">K线</button>
      </div>
    `;
  }

  function applyColorMode() {
    document.body.classList.toggle('red-up', state.settings.colorMode === 'red-up');
  }

  async function refreshAll(silent = false) {
    const seq = ++viewSeq;
    const days = state.days;
    if (!silent) state.loading = true;
    try {
      const boards = await fetchAllBoards(state.settings.apiBase);
      if (!acceptResponse(seq, viewSeq, {}, {})) return;
      state.boards = boards;
      if (!state.periodPinned && state.days === 1) {
        state.period = chooseDefaultPeriod(state.indexKey, boards[state.indexKey]?.session);
      }
      const period = state.period;
      const klineJobs = INDEX_KEYS.filter((key) => key !== 'top10').map(async (key) => {
        try {
          const payload = await fetchIndexKline(state.settings.apiBase, key, period, days);
          if (!acceptResponse(seq, viewSeq, { period, days }, { period: state.period, days: state.days })) return;
          state.klines[klineKey(key, period, days)] = payload;
        } catch (err) {
          if (key === state.indexKey) throw err;
        }
      });
      await Promise.all(klineJobs);
      if (seq !== viewSeq) return;
      state.error = '';
      await evaluateLiveAlerts();
    } catch (err) {
      if (seq !== viewSeq) return;
      state.error = err instanceof Error ? err.message : '行情读取失败';
    } finally {
      if (seq === viewSeq) {
        state.loading = false;
        if (!state.inspect.active) render();
        else paintInspect();
        applyPreviewScrub();
      }
    }
  }

  async function refreshVisible() {
    const seq = ++viewSeq;
    const indexKey = state.indexKey;
    const period = state.period;
    const days = state.days;
    const detailSymbol = state.detail?.stock.symbol;
    const detailPeriod = state.detail?.period;
    try {
      const board = await fetchBoard(state.settings.apiBase, indexKey);
      if (!acceptResponse(seq, viewSeq, { indexKey }, { indexKey: state.indexKey })) return;
      state.boards[indexKey] = board;
      if (indexKey !== 'top10') {
        const payload = await fetchIndexKline(state.settings.apiBase, indexKey, period, days);
        if (!acceptResponse(seq, viewSeq, { indexKey, period, days }, { indexKey: state.indexKey, period: state.period, days: state.days })) return;
        state.klines[klineKey(indexKey, period, days)] = payload;
      }
      if (state.detail && detailSymbol && state.detail.stock.symbol === detailSymbol && state.detail.period === detailPeriod) {
        const kline = await fetchStockKline(
          state.settings.apiBase,
          state.detail.indexKey,
          detailSymbol,
          detailPeriod!
        );
        if (seq !== viewSeq || state.detail?.stock.symbol !== detailSymbol || state.detail.period !== detailPeriod) return;
        state.detail.kline = kline;
        const latest = state.boards[state.detail.indexKey]?.stocks.find((item) => item.symbol === detailSymbol);
        if (latest) state.detail.stock = latest;
      }
      if (state.tab === 'brief') {
        await refreshBriefKlines(seq, period, days);
        if (seq !== viewSeq) return;
      }
      await evaluateLiveAlerts();
      state.error = '';
    } catch (err) {
      if (seq !== viewSeq) return;
      state.error = err instanceof Error ? err.message : '刷新失败';
    }
    if (seq !== viewSeq) return;
    if (state.inspect.active) {
      const rows = currentDisplayRows();
      if (rows.length) state.inspect = beginInspect(rows, currentDisplayBounds(), state.inspect.ratio);
      paintInspect();
    } else render();
  }

  function alertsPaused() {
    const board = currentBoard() || state.boards.sox;
    return alertsPausedForSession(board?.session, board?.marketOpen);
  }

  async function evaluateLiveAlerts() {
    if (!state.settings.alertsEnabled || alertsPaused()) return;
    const snapshots: QuoteSnapshot[] = [];
    for (const key of INDEX_KEYS) {
      const board = state.boards[key];
      if (!board) continue;
      const kline = state.klines[klineKey(key)] || null;
      const quote = indexQuote(kline, board.session);
      snapshots.push(...snapshotsFromBoard(key, board.stocks, 'full', quote.price, quote.changePct));
    }
    const result = evaluateRules(state.alerts, snapshots, previousQuotes);
    for (const snap of snapshots) previousQuotes.set(snap.key, snap);
    if (!result.events.length) return;
    state.alerts = result.rules;
    saveAlerts(state.alerts);
    state.history = [...result.events, ...state.history];
    saveAlertHistory(state.history);
    const first = result.events[0];
    state.banner = first.message;
    await haptic('medium');
    if (state.settings.notifyEnabled) {
      await ensureNotifyPermission();
      await pushLocalNotice('零点波动提醒', first.message);
    }
  }

  function schedulePoll() {
    window.clearTimeout(pollTimer);
    const board = currentBoard();
    const idle = !board?.marketOpen || document.hidden;
    const wait = idle ? state.settings.idleRefreshMs : state.settings.refreshMs;
    pollTimer = window.setTimeout(async () => {
      await refreshVisible();
      schedulePoll();
    }, wait);
  }

  async function refreshBriefKlines(seq: number, period: PeriodKey, days: number) {
    const missing = missingBriefKlineKeys(Object.keys(state.klines), INDEX_KEYS, period, days);
    const keys = missing.length
      ? missing.map((key) => key.split(':')[0] as IndexKey)
      : INDEX_KEYS.filter((key) => key !== 'top10');
    await Promise.all(keys.map(async (key) => {
      try {
        const payload = await fetchIndexKline(state.settings.apiBase, key, period, days);
        if (!acceptResponse(seq, viewSeq, { period, days }, { period: state.period, days: state.days })) return;
        state.klines[klineKey(key, period, days)] = payload;
      } catch {
        // Keep the last brief curve if one index fails.
      }
    }));
  }

  function setTab(tab: TabKey) {
    state.tab = tab;
    haptic();
    render();
    if (tab === 'brief') refreshVisible();
  }

  function setIndex(indexKey: IndexKey) {
    state.indexKey = indexKey;
    if (!state.periodPinned && state.days === 1) {
      state.period = chooseDefaultPeriod(indexKey, state.boards[indexKey]?.session);
    }
    state.crosshair = null;
    haptic();
    render();
    refreshVisible();
  }

  async function openDetail(indexKey: IndexKey, stock: StockRow) {
    const period = state.period;
    state.detail = { indexKey, stock, period, kline: null, historyHigh: stock.historyHigh, historyLow: stock.historyLow };
    render();
    try {
      const [kline, meta] = await Promise.all([
        fetchStockKline(state.settings.apiBase, indexKey, stock.symbol, period),
        fetchStockMeta(state.settings.apiBase, stock.symbol).catch(() => null)
      ]);
      if (state.detail?.stock.symbol !== stock.symbol || state.detail.period !== period) return;
      state.detail.kline = kline;
      if (meta) {
        state.detail.historyHigh = meta.high;
        state.detail.historyLow = meta.low;
      }
    } catch (err) {
      if (state.detail?.stock.symbol !== stock.symbol) return;
      state.error = err instanceof Error ? err.message : '个股分时读取失败';
    }
    render();
  }

  function toggleWatch(stock: StockRow, indexKey: IndexKey) {
    const exists = state.watchlist.find((item) => item.symbol === stock.symbol && item.indexKey === indexKey);
    if (exists) state.watchlist = state.watchlist.filter((item) => item !== exists);
    else {
      const item: WatchItem = {
        symbol: stock.symbol,
        indexKey,
        name: stock.name,
        group: '默认',
        pinned: false,
        addedAt: Date.now()
      };
      state.watchlist = [item, ...state.watchlist];
    }
    saveWatchlist(state.watchlist);
    haptic();
    render();
  }

  function addAlert(kind: AlertKind, indexKey: IndexKey, stock: StockRow | null, threshold: number) {
    const rule = createRule({
      kind,
      indexKey,
      symbol: stock?.symbol ?? null,
      label: stock ? `${stock.symbol} ${stock.name}` : INDEX_SHORT[indexKey],
      threshold
    });
    state.alerts = [rule, ...state.alerts];
    saveAlerts(state.alerts);
    haptic('medium');
    state.banner = `已添加提醒：${rule.label}`;
    render();
  }

  function currentInspectRow() {
    const rows = currentDisplayRows();
    if (!state.inspect.active || state.inspect.rowIndex < 0) return null;
    return rows[state.inspect.rowIndex] || null;
  }

  function heroQuote() {
    const board = currentBoard();
    const kline = currentKline();
    if (state.indexKey === 'top10') return { price: null, changePct: null, changeValue: null, preClose: null };
    if (state.inspect.active) return inspectQuote(kline, board?.session, currentInspectRow());
    return liveQuote(kline, board?.session);
  }

  function heroBadge() {
    const board = currentBoard();
    const kline = currentKline();
    if (state.inspect.active) {
      const row = currentInspectRow();
      return inspectClockLabel(row?.ts, { multiDay: currentMultiDay(), dayKey: row?.dayKey });
    }
    return sessionBadge({ session: board?.session, sessionLabel: board?.sessionLabel, payload: kline });
  }

  function renderHero() {
    const board = currentBoard();
    const kline = currentKline();
    const quote = heroQuote();
    const badge = heroBadge();
    const live = Boolean(board?.marketOpen) && board?.session !== 'closed' && !state.inspect.active;
    return `
      <section class="hero" data-view="hero">
        <div class="hero-row">
          <div>
            <div class="kicker">${INDEX_SHORT[state.indexKey]} · ${PERIOD_NAMES[state.period]}${state.days > 1 ? ` · ${state.days}日` : ''}</div>
            <h1>${INDEX_NAMES[state.indexKey]}</h1>
          </div>
          <span class="badge ${live ? 'live' : ''} ${state.inspect.active ? 'inspect' : ''}" data-badge="session" id="sessionBadge">${badge}</span>
        </div>
        <div class="quote">
          <div class="price ${metricClass(quote.changePct)}" id="heroPrice">${state.indexKey === 'top10' ? `${board?.constituentCount ?? 15} 只` : formatPrice(quote.price)}</div>
          <div class="chg ${metricClass(quote.changePct)}" id="heroChange">${state.indexKey === 'top10' ? '按总市值排序' : `${formatChange(quote.changeValue)}  ${formatPct(quote.changePct)}`}</div>
          ${state.indexKey === 'top10' ? '' : `<div class="quote-basis" id="quoteBasis">${indexQuoteBasis(kline, board?.session, state.inspect.active)}</div>`}
        </div>
        <div class="meta-grid">
          <div><b>上涨</b><strong>${formatInteger(kline?.advances)}</strong></div>
          <div><b>下跌</b><strong>${formatInteger(kline?.declines)}</strong></div>
          <div><b>昨收</b><strong>${formatPrice(quote.preClose)}</strong></div>
          <div><b>权重</b><strong>${(board?.indexWeightMeta?.weightDate || '--').slice(5)}</strong></div>
        </div>
      </section>
    `;
  }

  function renderScrubber() {
    const rows = state.detail?.kline?.rows || currentKline()?.rows || [];
    const bounds = currentDisplayBounds();
    const multiDay = currentMultiDay();
    const start = sessionTimeLabel(rows[0]?.ts ?? bounds?.start, multiDay);
    const end = sessionTimeLabel(rows.at(-1)?.ts ?? bounds?.end, multiDay);
    const ticks = Array.from({ length: DEFAULT_TICK_COUNT }, (_, index) => {
      const major = index % 6 === 0;
      return `<i class="${major ? 'major' : 'minor'}" style="left:${(index / (DEFAULT_TICK_COUNT - 1)) * 100}%"></i>`;
    }).join('');
    const ratio = state.inspect.active ? state.inspect.ratio : 1;
    return `
      <div class="scrubber ${multiDay ? 'multi' : ''}" id="timeScrubber" data-no-swipe data-view="scrubber">
        <span class="scrub-time" id="scrubStart">${start}</span>
        <div class="scrub-track">
          <div class="scrub-rail"></div>
          <div class="scrub-fill" style="width:${ratio * 100}%"></div>
          ${ticks}
          <div class="scrub-cursor ${state.inspect.active ? 'active' : ''}" style="left:${ratio * 100}%"></div>
        </div>
        <span class="scrub-time" id="scrubEnd">${end}</span>
      </div>
    `;
  }

  function paintInspect() {
    const quote = heroQuote();
    const badge = root.querySelector<HTMLElement>('#sessionBadge');
    const price = root.querySelector<HTMLElement>('#heroPrice');
    const change = root.querySelector<HTMLElement>('#heroChange');
    const cursors = [...root.querySelectorAll<HTMLElement>('.scrub-cursor')];
    const fills = [...root.querySelectorAll<HTMLElement>('.scrub-fill')];
    if (badge) {
      badge.textContent = heroBadge();
      badge.classList.toggle('inspect', state.inspect.active);
      badge.classList.toggle('live', Boolean(currentBoard()?.marketOpen) && currentBoard()?.session !== 'closed' && !state.inspect.active);
    }
    if (price && state.indexKey !== 'top10') {
      price.textContent = formatPrice(quote.price);
      price.className = `price ${metricClass(quote.changePct)}`;
    }
    if (change && state.indexKey !== 'top10') {
      change.textContent = `${formatChange(quote.changeValue)}  ${formatPct(quote.changePct)}`;
      change.className = `chg ${metricClass(quote.changePct)}`;
    }
    const basis = root.querySelector<HTMLElement>('#quoteBasis');
    if (basis) basis.textContent = indexQuoteBasis(currentKline(), currentBoard()?.session, state.inspect.active);
    const ratio = state.inspect.active ? state.inspect.ratio : 1;
    cursors.forEach((node) => {
      node.style.left = `${ratio * 100}%`;
      node.classList.toggle('active', state.inspect.active);
    });
    fills.forEach((node) => {
      node.style.width = `${ratio * 100}%`;
    });
    state.crosshair = state.inspect.active ? state.inspect.rowIndex : null;
    paintCharts();
  }

  function ratioFromPointer(track: HTMLElement, clientX: number) {
    const rect = track.getBoundingClientRect();
    return (clientX - rect.left) / Math.max(1, rect.width);
  }

  async function onDetentCross() {
    await hapticTick();
    if (state.settings.scrubberSound) playRatchetClick();
  }

  function applyInspectRatio(ratio: number, withFeedback: boolean) {
    const rows = currentDisplayRows();
    if (!rows.length) return;
    const moved = moveInspect(state.inspect, rows, currentDisplayBounds(), ratio);
    state.inspect = moved.state;
    paintInspect();
    if (withFeedback && moved.crossed) void onDetentCross();
  }

  function releaseInspect() {
    if (!state.inspect.active && state.crosshair == null) return;
    const from = state.inspect.ratio;
    state.inspect = endInspect();
    state.crosshair = null;
    paintInspect();
    const cursors = [...root.querySelectorAll<HTMLElement>('.scrub-cursor')];
    const fills = [...root.querySelectorAll<HTMLElement>('.scrub-fill')];
    if (!cursors.length) return;
    window.cancelAnimationFrame(springFrame);
    const started = performance.now();
    const duration = 280;
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const ratio = from + (1 - from) * eased;
      cursors.forEach((node) => {
        node.style.left = `${ratio * 100}%`;
      });
      fills.forEach((node) => {
        node.style.width = `${ratio * 100}%`;
      });
      if (t < 1) springFrame = window.requestAnimationFrame(step);
      else {
        cursors.forEach((node) => {
          node.style.left = '100%';
        });
        fills.forEach((node) => {
          node.style.width = '100%';
        });
      }
    };
    springFrame = window.requestAnimationFrame(step);
  }

  function applyPreviewScrub() {
    if (previewScrub == null || state.tab !== 'market') return;
    const ratio = Number(previewScrub);
    if (!Number.isFinite(ratio)) return;
    const rows = currentDisplayRows();
    if (!rows.length) return;
    state.inspect = beginInspect(rows, currentDisplayBounds(), ratio);
    paintInspect();
  }

  function bindScrubber() {
    root.querySelectorAll<HTMLElement>('.scrub-track').forEach((track) => {
      const start = async (clientX: number) => {
        swipeLocked = true;
        window.cancelAnimationFrame(springFrame);
        await unlockClickAudio();
        applyInspectRatio(ratioFromPointer(track, clientX), false);
      };
      const move = (clientX: number) => {
        if (!state.inspect.active) return;
        applyInspectRatio(ratioFromPointer(track, clientX), true);
      };
      const end = () => {
        swipeLocked = false;
        releaseInspect();
      };
      track.onpointerdown = (event) => {
        track.setPointerCapture(event.pointerId);
        void start(event.clientX);
      };
      track.onpointermove = (event) => {
        if (event.buttons || state.inspect.active) move(event.clientX);
      };
      track.onpointerup = end;
      track.onpointercancel = end;
      track.ontouchstart = (event) => {
        event.stopPropagation();
        void start(event.touches[0].clientX);
      };
      track.ontouchmove = (event) => {
        event.stopPropagation();
        move(event.touches[0].clientX);
      };
      track.ontouchend = (event) => {
        event.stopPropagation();
        end();
      };
    });
  }

  function renderMarket() {
    const board = currentBoard();
    const stocks = board ? sortStocks(board.stocks, state.period, state.indexKey === 'top10' ? 'cap' : state.sortMode) : [];
    return `
      <div class="board-pills" data-view="boards">
        ${INDEX_KEYS.map((key) => `<button class="pill ${key === state.indexKey ? 'active' : ''}" data-index="${key}">${INDEX_SHORT[key]}</button>`).join('')}
      </div>
      ${renderHero()}
      <div class="chip-row">
        ${PERIOD_KEYS.map((key) => `<button class="chip ${state.days === 1 && key === state.period ? 'active' : ''}" data-period="${key}">${PERIOD_NAMES[key]}</button>`).join('')}
        ${[2, 3, 5, 10].map((days) => `<button class="chip ${state.days === days ? 'active' : ''}" data-days="${days}">${days}日</button>`).join('')}
      </div>
      <section class="chart-card" data-no-swipe>
        <div class="chart-toolbar">
          <span>${state.indexKey === 'top10' ? '市值前十五无独立指数分时，点成分股看走势' : '拖动下方刻度条回看分时'}</span>
          <div class="toolbar-right">
            ${state.indexKey === 'top10' ? '' : chartModeToggle()}
            <button class="chip" data-action="landscape">横屏</button>
          </div>
        </div>
        <div class="chart-wrap" data-no-swipe>
          <canvas id="marketChart"></canvas>
          <div class="crosshair-tip" id="crosshairTip" hidden></div>
        </div>
        ${state.indexKey === 'top10' ? '' : renderScrubber()}
      </section>
      <div class="chip-row">
        <button class="chip ${state.sortMode === 'change' ? 'active' : ''}" data-sort="change">涨跌幅</button>
        <button class="chip ${state.sortMode === 'weight' ? 'active' : ''}" data-sort="weight">指数占比</button>
        <button class="chip ${state.sortMode === 'cap' ? 'active' : ''}" data-sort="cap">总市值</button>
      </div>
      <div class="stock-list" data-view="stocks">
        ${stocks.map((stock) => stockRowHtml(stock, state.indexKey)).join('') || `<div class="empty">${state.loading ? '正在读取行情…' : '暂无成分股'}</div>`}
      </div>
    `;
  }

  function stockRowHtml(stock: StockRow, indexKey: IndexKey) {
    const quote = stockQuote(stock, state.period);
    const watched = state.watchlist.some((item) => item.symbol === stock.symbol && item.indexKey === indexKey);
    return `
      <button class="stock-row" data-stock="${stock.symbol}" data-index="${indexKey}">
        <div>
          <div class="sym">${stock.symbol} ${watched ? '★' : ''}</div>
          <div class="name">${stock.name} · ${stock.category}</div>
          <div class="tiny">权重 ${formatWeight(stock.indexWeightPct)} · 市值 ${formatMarketCap(stock.marketCap)}</div>
        </div>
        <div class="right">
          <div class="px ${metricClass(quote.changePct)}">${formatPrice(quote.price)}</div>
          <div class="${metricClass(quote.changePct)}">${formatPct(quote.changePct)}</div>
        </div>
      </button>
    `;
  }

  function renderHeat() {
    const board = currentBoard();
    const stocks = board?.stocks || [];
    const groups = groupHeatmap(stocks, state.period);
    const watched = [...state.watchlist].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.addedAt - a.addedAt);
    return `
      <div class="panel" data-view="heat">
        <div class="board-pills" style="padding-left:0;padding-right:0">
          ${INDEX_KEYS.map((key) => `<button class="pill ${key === state.indexKey ? 'active' : ''}" data-index="${key}">${INDEX_SHORT[key]}</button>`).join('')}
        </div>
        <div class="section-title"><h2>板块热力图</h2><span class="tiny">${state.heatSize === 'weight' ? '按权重' : '按市值'}</span></div>
        <div class="chip-row" style="padding-left:0">
          <button class="chip ${state.heatSize === 'weight' ? 'active' : ''}" data-heat="weight">权重面积</button>
          <button class="chip ${state.heatSize === 'cap' ? 'active' : ''}" data-heat="cap">市值面积</button>
        </div>
        <div class="heat-board" id="heatBoard"></div>
        <div class="chip-row" style="padding:10px 0 0">
          ${groups.slice(0, 8).map((group) => `<span class="chip">${group.group} ${formatPct(group.changePct)}</span>`).join('')}
        </div>
        <div class="section-title"><h2>自选盯盘</h2><span class="tiny">${watched.length} 只</span></div>
        <div class="stock-list" style="padding:0">
          ${watched.map((item) => {
            const stock = state.boards[item.indexKey]?.stocks.find((row) => row.symbol === item.symbol);
            return stock ? stockRowHtml(stock, item.indexKey) : `<div class="watch-row"><div><div class="sym">${item.symbol}</div><div class="name">${item.name}</div></div></div>`;
          }).join('') || '<div class="empty">在个股详情里点「加自选」，即可跨榜单盯盘。</div>'}
        </div>
      </div>
    `;
  }

  function renderContrib() {
    const board = currentBoard();
    const kline = currentKline();
    const ranked = board ? boardContributionSummary(board.stocks, state.period, kline, board.session) : null;
    const maxAbs = Math.max(0.0001, ...(ranked?.all.map((row) => Math.abs(row.contributionPct)) || [0.0001]));
    const bar = (row: { symbol: string; contributionPct: number; changePct: number }, side: 'up' | 'down') => `
      <div class="bar-line">
        <b>${row.symbol}</b>
        <div class="bar-track"><div class="bar-fill ${side}" style="width:${Math.max(8, Math.abs(row.contributionPct) / maxAbs * 100)}%"></div></div>
        <span class="${metricClass(row.contributionPct)}">${row.contributionPct.toFixed(3)} 百分点</span>
      </div>
    `;
    return `
      <div class="panel" data-view="contrib">
        <div class="board-pills" style="padding-left:0">
          ${INDEX_KEYS.map((key) => `<button class="pill ${key === state.indexKey ? 'active' : ''}" data-index="${key}">${INDEX_SHORT[key]}</button>`).join('')}
        </div>
        ${renderHero()}
        <div class="section-title"><h2>拉升榜</h2><span class="tiny">正贡献 百分点</span></div>
        <div class="bars">${ranked?.leaders.map((row) => bar(row, 'up')).join('') || '<div class="empty">暂无正贡献</div>'}</div>
        <div class="section-title"><h2>拖累榜</h2><span class="tiny">负贡献 百分点</span></div>
        <div class="bars">${ranked?.laggards.map((row) => bar(row, 'down')).join('') || '<div class="empty">暂无负贡献</div>'}</div>
        <p class="tiny">贡献 = 指数权重 × 个股涨跌幅，单位为百分点。</p>
      </div>
    `;
  }

  function alertFormPrice(indexKey: IndexKey, symbol: string | null) {
    if (symbol) {
      const stock = state.boards[indexKey]?.stocks.find((item) => item.symbol === symbol);
      return stock ? stockQuote(stock, state.period).price : null;
    }
    const quote = indexQuote(state.klines[klineKey(indexKey)] || null, state.boards[indexKey]?.session);
    return quote.price;
  }

  function renderAlerts() {
    const defaultThreshold = defaultAlertThreshold('price_above', alertFormPrice(state.indexKey, null));
    return `
      <div class="panel" data-view="alerts">
        <div class="section-title"><h2>到价 / 异动提醒</h2><span class="tiny">${state.alerts.length} 条规则</span></div>
        ${alertsPaused() ? '<p class="tiny">休市回放中，提醒已暂停。</p>' : ''}
        <form class="form-card" id="alertForm">
          <label>标的</label>
          <select name="target">
            ${INDEX_KEYS.map((key) => `<option value="${key}:">${INDEX_SHORT[key]} 指数/榜单</option>`).join('')}
            ${(currentBoard()?.stocks || []).slice(0, 40).map((stock) => `<option value="${state.indexKey}:${stock.symbol}">${stock.symbol} ${stock.name}</option>`).join('')}
          </select>
          <label>类型</label>
          <select name="kind">
            <option value="price_above">价格上破</option>
            <option value="price_below">价格下破</option>
            <option value="change_pct">单日涨跌幅阈值</option>
            <option value="spike">短时急拉/急跌</option>
          </select>
          <label>阈值（价格或百分数）</label>
          <input name="threshold" type="number" step="0.01" value="${defaultThreshold || ''}" />
          <button class="primary" type="submit">保存规则</button>
        </form>
        ${state.alerts.map((rule) => `
          <div class="alert-row">
            <div>
              <div class="sym">${rule.label}</div>
              <div class="name">${kindLabel(rule.kind)} ${rule.threshold} · 冷却 ${Math.round(rule.cooldownMs / 60000)} 分钟</div>
            </div>
            <button class="chip" data-del-alert="${rule.id}">删除</button>
          </div>
        `).join('') || '<div class="empty">还没有提醒规则。可为任意指数或个股设置上破、下破、涨跌幅或急拉急跌。</div>'}
        <div class="section-title"><h2>触发历史</h2></div>
        ${state.history.map((event) => `<div class="alert-row"><div><div class="sym">${event.label}</div><div class="name">${event.message}</div></div></div>`).join('') || '<div class="empty">暂无触发记录</div>'}
      </div>
    `;
  }

  function kindLabel(kind: AlertKind) {
    return { price_above: '上破', price_below: '下破', change_pct: '涨跌幅', spike: '异动' }[kind];
  }

  function collectBriefInputs() {
    return INDEX_KEYS.filter((key) => key !== 'top10').map((indexKey) => ({
      indexKey,
      board: state.boards[indexKey] || null,
      kline: state.klines[klineKey(indexKey)] || null
    }));
  }

  function renderBrief() {
    const brief = generateSessionBrief(collectBriefInputs(), state.period);
    state.briefText = brief.text;
    return `
      <div class="panel" data-view="brief">
        <div class="section-title"><h2>盯盘简报</h2><span class="badge">${brief.sessionLabel}</span></div>
        <div class="brief-card"><pre style="white-space:pre-wrap;margin:0;font:inherit">${brief.text}</pre></div>
        <div class="row-actions">
          <button class="primary" data-action="copy-brief">复制简报</button>
          <button class="ghost" data-action="make-card">生成分享卡片</button>
        </div>
        ${state.sharePng ? `<img class="share-preview" alt="行情分享卡片" src="${state.sharePng}" />` : ''}
        <div class="row-actions">
          <button class="ghost" data-action="save-card">保存图片</button>
          <button class="primary" data-action="share-card">系统分享</button>
        </div>
        <div class="settings-card">
          <div class="section-title"><h2>本地设置</h2></div>
          <label>数据源地址</label>
          <input id="apiBase" value="${state.settings.apiBase}" placeholder="浏览器预览默认同源 /api，APK 默认 https://limuxiu.xyz" />
          <label>涨跌颜色</label>
          <select id="colorMode">
            <option value="green-up" ${state.settings.colorMode === 'green-up' ? 'selected' : ''}>绿涨红跌（网站默认）</option>
            <option value="red-up" ${state.settings.colorMode === 'red-up' ? 'selected' : ''}>红涨绿跌</option>
          </select>
          <label>刷新间隔（毫秒）</label>
          <input id="refreshMs" type="number" value="${state.settings.refreshMs}" />
          <div class="switch"><span>启用提醒</span><button class="toggle ${state.settings.alertsEnabled ? 'on' : ''}" data-toggle="alertsEnabled"><i></i></button></div>
          <div class="switch"><span>原生通知</span><button class="toggle ${state.settings.notifyEnabled ? 'on' : ''}" data-toggle="notifyEnabled"><i></i></button></div>
          <div class="switch"><span>机械滑条音效</span><button class="toggle ${state.settings.scrubberSound ? 'on' : ''}" data-toggle="scrubberSound"><i></i></button></div>
          <button class="primary" data-action="save-settings">保存设置</button>
        </div>
      </div>
    `;
  }

  function renderDetail() {
    if (!state.detail) return '';
    const { stock, indexKey, period, kline } = state.detail;
    const quote = displayStockQuote(stock, period);
    const watched = state.watchlist.some((item) => item.symbol === stock.symbol && item.indexKey === indexKey);
    return `
      <div class="detail-page" data-view="detail">
        <div class="topbar">
          <button class="icon-btn" data-action="close-detail">←</button>
          <div class="brand"><div><strong>${stock.symbol}</strong><span>${stock.name}</span></div></div>
          <button class="icon-btn" data-action="landscape">⛶</button>
        </div>
        <section class="hero">
          <div class="quote">
            <div class="price ${metricClass(quote.changePct)}">${formatPrice(quote.price)}</div>
            <div class="chg ${metricClass(quote.changePct)}">${formatChange(quote.changeValue)}  ${formatPct(quote.changePct)}</div>
          </div>
          <div class="meta-grid">
            <div><b>最高</b><strong>${formatPrice(quote.high)}</strong></div>
            <div><b>最低</b><strong>${formatPrice(quote.low)}</strong></div>
            <div><b>${quote.basisLabel}</b><strong>${formatPrice(quote.basis)}</strong></div>
            <div><b>权重</b><strong>${formatWeight(stock.indexWeightPct)}</strong></div>
            <div><b>历史最高</b><strong>${formatPrice(state.detail.historyHigh)}</strong></div>
            <div><b>历史最低</b><strong>${formatPrice(state.detail.historyLow)}</strong></div>
          </div>
        </section>
        <div class="chip-row">
          ${PERIOD_KEYS.map((key) => `<button class="chip ${key === period ? 'active' : ''}" data-detail-period="${key}">${PERIOD_NAMES[key]}</button>`).join('')}
        </div>
        <section class="chart-card">
          <div class="chart-toolbar"><span>${kline?.stale ? '数据延迟 · ' : ''}${kline?.warning ? `${kline.warning} · ` : ''}VWAP · 长按查价</span>${chartModeToggle()}</div>
          <div class="chart-wrap"><canvas id="detailChart"></canvas><div class="crosshair-tip" id="detailTip" hidden></div></div>
        </section>
        <div class="panel">
          <div class="row-actions">
            <button class="primary" data-action="toggle-watch">${watched ? '移出自选' : '加自选'}</button>
            <button class="ghost" data-action="quick-alert">到价提醒</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderLandscape() {
    if (!state.landscape) return '';
    const title = state.detail ? `${state.detail.stock.symbol} 横屏分时` : `${INDEX_SHORT[state.indexKey]} 横屏看盘`;
    return `
      <div class="land-page" data-view="landscape">
        <div class="chart-toolbar">
          <b>${title}</b>
          <div class="toolbar-right">
            ${chartModeToggle()}
            <button class="chip" data-action="exit-landscape">退出横屏</button>
          </div>
        </div>
        <div class="land-chart"><canvas id="landChart"></canvas><div class="crosshair-tip" id="landTip" hidden></div></div>
        ${state.indexKey === 'top10' && !state.detail ? '' : renderScrubber()}
      </div>
    `;
  }

  function paintHeatmap() {
    const boardEl = root.querySelector<HTMLElement>('#heatBoard');
    const board = currentBoard();
    if (!boardEl || !board) return;
    const width = boardEl.clientWidth || 360;
    const height = boardEl.clientHeight || 340;
    const cells = buildHeatmap(board.stocks, state.period, width, height, state.heatSize);
    boardEl.innerHTML = cells.map((cell) => `
      <button class="heat-cell" data-stock="${cell.id}" data-index="${state.indexKey}"
        style="left:${cell.x}px;top:${cell.y}px;width:${cell.w}px;height:${cell.h}px;background:${heatColor(cell.changePct, state.settings.colorMode)}">
        ${cell.w > 46 && cell.h > 28 ? `<b>${cell.label}</b><span>${formatPct(cell.changePct)}</span>` : ''}
      </button>
    `).join('');
  }

  function paintCharts() {
    const kline = currentKline();
    const quote = indexQuote(kline, currentBoard()?.session);
    const marketCanvas = root.querySelector<HTMLCanvasElement>('#marketChart');
    if (marketCanvas && kline) {
      drawMarketChart(marketCanvas, currentDisplayRows(), kline.bounds, {
        colorMode: state.settings.colorMode,
        preClose: quote.preClose,
        mode: state.chartMode,
        crosshairIndex: state.inspect.active ? state.inspect.rowIndex : state.crosshair
      });
    }
    const detailCanvas = root.querySelector<HTMLCanvasElement>('#detailChart');
    if (detailCanvas && state.detail?.kline) {
      drawMarketChart(detailCanvas, displayRows(state.detail.kline.rows, state.chartMode), state.detail.kline.bounds, {
        colorMode: state.settings.colorMode,
        preClose: stockQuoteBasis(state.detail.stock, state.detail.period),
        vwap: state.chartMode === 'line',
        mode: state.chartMode,
        crosshairIndex: state.crosshair
      });
    }
    const landCanvas = root.querySelector<HTMLCanvasElement>('#landChart');
    if (landCanvas) {
      const rows = displayRows(state.detail?.kline?.rows || kline?.rows || [], state.chartMode);
      const bounds = state.detail?.kline?.bounds || kline?.bounds || null;
      const pre = state.detail ? stockQuoteBasis(state.detail.stock, state.detail.period) : quote.preClose;
      drawMarketChart(landCanvas, rows, bounds, {
        colorMode: state.settings.colorMode,
        preClose: pre,
        vwap: Boolean(state.detail) && state.chartMode === 'line',
        mode: state.chartMode,
        axes: true,
        multiDay: currentMultiDay(),
        crosshairIndex: state.inspect.active ? state.inspect.rowIndex : state.crosshair
      });
    }
  }

  function bindChart(canvas: HTMLCanvasElement | null, tip: HTMLElement | null, rows: KlineRow[], bounds: IndexKlinePayload['bounds'], preClose: number | null, axes = false) {
    if (!canvas) return;
    let timer = 0;
    const show = (clientX: number) => {
      const hit = hitTestChart(canvas, rows, bounds, clientX, preClose, axes);
      if (!hit) return;
      const index = rows.findIndex((row) => row.ts === hit.row.ts);
      state.crosshair = index;
      if (tip) {
        tip.hidden = false;
        tip.textContent = crosshairLabel(hit, state.chartMode);
      }
      paintCharts();
    };
    canvas.ontouchstart = (event) => {
      swipeLocked = true;
      event.stopPropagation();
      const touch = event.touches[0];
      timer = window.setTimeout(() => {
        haptic();
        show(touch.clientX);
      }, 280);
    };
    canvas.ontouchmove = (event) => {
      event.stopPropagation();
      if (state.crosshair == null) return;
      show(event.touches[0].clientX);
    };
    canvas.ontouchend = (event) => {
      event.stopPropagation();
      window.clearTimeout(timer);
      swipeLocked = false;
    };
    canvas.onmousedown = (event) => show(event.clientX);
    canvas.onmousemove = (event) => {
      if (event.buttons) show(event.clientX);
    };
  }

  function render() {
    applyColorMode();
    const body =
      state.tab === 'heat' ? renderHeat() :
      state.tab === 'contrib' ? renderContrib() :
      state.tab === 'alerts' ? renderAlerts() :
      state.tab === 'brief' ? renderBrief() :
      renderMarket();

    root.innerHTML = `
      <div class="app-shell">
        ${state.banner ? `<div class="banner" data-banner>${state.banner}</div>` : ''}
        <header class="topbar">
          <div class="brand">
            <img src="./assets/zero-point-wave-avatar.png" alt="零点波动" />
            <div><strong>零点波动</strong><span>Android 盯盘预览 · ${currentBoard()?.etTime || '--'}</span></div>
          </div>
          <div class="top-actions">
            <button class="icon-btn" data-action="refresh">↻</button>
            <button class="icon-btn" data-action="settings">⚙</button>
          </div>
        </header>
        ${state.error ? `<div class="panel"><div class="empty">${state.error}</div></div>` : ''}
        <main>${body}</main>
        <nav class="tabbar">
          <button class="${state.tab === 'market' ? 'active' : ''}" data-tab="market"><span class="ico">◈</span>行情</button>
          <button class="${state.tab === 'heat' ? 'active' : ''}" data-tab="heat"><span class="ico">▦</span>热力</button>
          <button class="${state.tab === 'contrib' ? 'active' : ''}" data-tab="contrib"><span class="ico">↕</span>贡献</button>
          <button class="${state.tab === 'alerts' ? 'active' : ''}" data-tab="alerts"><span class="ico">◉</span>提醒</button>
          <button class="${state.tab === 'brief' ? 'active' : ''}" data-tab="brief"><span class="ico">▣</span>简报</button>
        </nav>
        ${renderDetail()}
        ${renderLandscape()}
      </div>
    `;

    bind();
    bindScrubber();
    paintHeatmap();
    paintCharts();
    if (state.inspect.active) paintInspect();
    const kline = currentKline();
    const quote = indexQuote(kline, currentBoard()?.session);
    bindChart(root.querySelector('#marketChart'), root.querySelector('#crosshairTip'), currentDisplayRows(), kline?.bounds || null, quote.preClose);
    if (state.detail?.kline) {
      bindChart(root.querySelector('#detailChart'), root.querySelector('#detailTip'), displayRows(state.detail.kline.rows, state.chartMode), state.detail.kline.bounds, stockQuoteBasis(state.detail.stock, state.detail.period));
    }
    if (state.landscape) {
      const rows = displayRows(state.detail?.kline?.rows || kline?.rows || [], state.chartMode);
      const bounds = state.detail?.kline?.bounds || kline?.bounds || null;
      bindChart(root.querySelector('#landChart'), root.querySelector('#landTip'), rows, bounds, state.detail ? stockQuoteBasis(state.detail.stock, state.detail.period) : quote.preClose, true);
    }
    root.querySelectorAll<HTMLElement>('[data-chart-mode]').forEach((el) => {
      el.onclick = () => {
        state.chartMode = el.dataset.chartMode as ChartMode;
        state.inspect = createInspectState();
        state.crosshair = null;
        render();
      };
    });
  }

  function bind() {
    root.querySelectorAll<HTMLElement>('[data-tab]').forEach((el) => {
      el.onclick = () => setTab(el.dataset.tab as TabKey);
    });
    root.querySelectorAll<HTMLElement>('[data-index]').forEach((el) => {
      if (el.dataset.stock) return;
      el.onclick = () => setIndex(el.dataset.index as IndexKey);
    });
    root.querySelectorAll<HTMLElement>('[data-period]').forEach((el) => {
      el.onclick = () => {
        state.period = el.dataset.period as PeriodKey;
        state.periodPinned = true;
        state.days = 1;
        state.inspect = createInspectState();
        refreshAll(true);
      };
    });
    root.querySelectorAll<HTMLElement>('[data-days]').forEach((el) => {
      el.onclick = () => {
        state.days = Number(el.dataset.days);
        state.period = 'full';
        state.inspect = createInspectState();
        refreshAll(true);
      };
    });
    root.querySelectorAll<HTMLElement>('[data-sort]').forEach((el) => {
      el.onclick = () => {
        state.sortMode = el.dataset.sort as typeof state.sortMode;
        render();
      };
    });
    root.querySelectorAll<HTMLElement>('[data-heat]').forEach((el) => {
      el.onclick = () => {
        state.heatSize = el.dataset.heat as 'weight' | 'cap';
        render();
      };
    });
    root.querySelectorAll<HTMLElement>('[data-stock]').forEach((el) => {
      el.onclick = () => {
        const indexKey = (el.dataset.index as IndexKey) || state.indexKey;
        const stock = state.boards[indexKey]?.stocks.find((item) => item.symbol === el.dataset.stock);
        if (stock) openDetail(indexKey, stock);
      };
    });
    root.querySelectorAll<HTMLElement>('[data-del-alert]').forEach((el) => {
      el.onclick = () => {
        state.alerts = state.alerts.filter((rule) => rule.id !== el.dataset.delAlert);
        saveAlerts(state.alerts);
        render();
      };
    });
    const form = root.querySelector<HTMLFormElement>('#alertForm');
    if (form) {
      const syncThreshold = () => {
        const kind = String((form.elements.namedItem('kind') as HTMLSelectElement | null)?.value || 'price_above');
        const [indexKey, symbol] = String((form.elements.namedItem('target') as HTMLSelectElement | null)?.value || `${state.indexKey}:`).split(':');
        const input = form.elements.namedItem('threshold') as HTMLInputElement | null;
        if (!input) return;
        const next = defaultAlertThreshold(kind, alertFormPrice(indexKey as IndexKey, symbol || null));
        input.value = next ? String(next) : '';
      };
      (form.elements.namedItem('kind') as HTMLSelectElement | null)?.addEventListener('change', syncThreshold);
      (form.elements.namedItem('target') as HTMLSelectElement | null)?.addEventListener('change', syncThreshold);
      form.onsubmit = (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const [indexKey, symbol] = String(data.get('target') || 'sox:').split(':');
        const stock = symbol ? currentBoard()?.stocks.find((item) => item.symbol === symbol) || null : null;
        const threshold = Number(data.get('threshold'));
        if (!Number.isFinite(threshold) || threshold <= 0) {
          state.banner = '请填写有效阈值';
          render();
          return;
        }
        addAlert(String(data.get('kind')) as AlertKind, indexKey as IndexKey, stock, threshold);
      };
    }
    root.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      el.onclick = async () => {
        const action = el.dataset.action;
        if (action === 'refresh') refreshAll();
        if (action === 'settings') {
          state.tab = 'brief';
          render();
        }
        if (action === 'landscape') {
          state.landscape = true;
          await lockOrientation('landscape');
          render();
        }
        if (action === 'exit-landscape') {
          state.landscape = false;
          await lockOrientation('portrait');
          render();
        }
        if (action === 'close-detail') {
          state.detail = null;
          render();
        }
        if (action === 'toggle-watch' && state.detail) toggleWatch(state.detail.stock, state.detail.indexKey);
        if (action === 'quick-alert' && state.detail) {
          const price = stockQuote(state.detail.stock, state.detail.period).price;
          addAlert('price_above', state.detail.indexKey, state.detail.stock, Number(((price || 0) * 1.03).toFixed(2)));
        }
        if (action === 'copy-brief') {
          await navigator.clipboard.writeText(state.briefText);
          state.banner = '简报已复制';
          render();
        }
        if (action === 'make-card') {
          state.sharePng = renderShareCard(buildShareCardModel(collectBriefInputs(), state.period), state.settings.colorMode);
          render();
        }
        if (action === 'save-card' && state.sharePng) {
          const link = document.createElement('a');
          link.href = state.sharePng;
          link.download = 'zero-point-wave-brief.png';
          link.click();
        }
        if (action === 'share-card') {
          if (!state.sharePng) state.sharePng = renderShareCard(buildShareCardModel(collectBriefInputs(), state.period), state.settings.colorMode);
          await shareImage('零点波动行情卡片', state.sharePng, state.briefText);
        }
        if (action === 'save-settings') {
          const apiBase = root.querySelector<HTMLInputElement>('#apiBase')?.value.trim() || state.settings.apiBase;
          const colorMode = (root.querySelector<HTMLSelectElement>('#colorMode')?.value || 'green-up') as AppSettings['colorMode'];
          const refreshMs = Number(root.querySelector<HTMLInputElement>('#refreshMs')?.value || state.settings.refreshMs);
          state.settings = { ...state.settings, apiBase, colorMode, refreshMs };
          saveSettings(state.settings);
          state.banner = '设置已保存';
          refreshAll();
        }
      };
    });
    root.querySelectorAll<HTMLElement>('[data-toggle]').forEach((el) => {
      el.onclick = () => {
        const key = el.dataset.toggle as 'alertsEnabled' | 'notifyEnabled' | 'scrubberSound';
        state.settings = { ...state.settings, [key]: !state.settings[key] };
        saveSettings(state.settings);
        render();
      };
    });
    root.querySelectorAll<HTMLElement>('[data-detail-period]').forEach((el) => {
      el.onclick = async () => {
        if (!state.detail) return;
        const symbol = state.detail.stock.symbol;
        const period = el.dataset.detailPeriod as PeriodKey;
        state.detail.period = period;
        render();
        const kline = await fetchStockKline(state.settings.apiBase, state.detail.indexKey, symbol, period);
        if (state.detail?.stock.symbol !== symbol || state.detail.period !== period) return;
        state.detail.kline = kline;
        render();
      };
    });

    const market = root.querySelector('main');
    if (market) {
      market.ontouchstart = (event) => {
        const target = event.target as HTMLElement | null;
        swipeLocked = Boolean(target?.closest('[data-no-swipe]'));
        touchX = event.touches[0].clientX;
      };
      market.ontouchend = (event) => {
        const target = event.target as HTMLElement | null;
        const blocked = swipeLocked || Boolean(target?.closest('[data-no-swipe]')) || state.inspect.active;
        swipeLocked = false;
        const dx = event.changedTouches[0].clientX - touchX;
        if (blocked || Math.abs(dx) < 70 || state.tab !== 'market' || state.detail) return;
        const index = INDEX_KEYS.indexOf(state.indexKey);
        if (dx < 0 && index < INDEX_KEYS.length - 1) setIndex(INDEX_KEYS[index + 1]);
        if (dx > 0 && index > 0) setIndex(INDEX_KEYS[index - 1]);
      };
    }
  }

  if (state.landscape) lockOrientation('landscape');
  render();
  refreshAll().then(schedulePoll);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshVisible();
  });
  window.addEventListener('resize', () => {
    paintHeatmap();
    paintCharts();
  });
}
