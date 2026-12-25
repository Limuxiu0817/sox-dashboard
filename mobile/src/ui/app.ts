import { fetchAllBoards, fetchBoard, fetchIndexKline, fetchStockKline } from '../core/api';
import { createRule, evaluateRules, snapshotsFromBoard, type QuoteSnapshot } from '../core/alerts';
import { buildShareCardModel, generateSessionBrief } from '../core/brief';
import { boardContributionSummary } from '../core/contribution';
import { formatChange, formatMarketCap, formatPct, formatPrice, formatWeight, metricClass } from '../core/format';
import { buildHeatmap, groupHeatmap, heatColor } from '../core/heatmap';
import { sortStocks, stockQuote } from '../core/normalize';
import { indexQuote, sessionBadge } from '../core/replay';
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
import { INDEX_KEYS, INDEX_NAMES, INDEX_SHORT, PERIOD_KEYS, PERIOD_NAMES } from '../core/types';
import {
  ensureNotifyPermission,
  haptic,
  lockOrientation,
  pushLocalNotice,
  shareImage,
  shareText
} from '../native/bridge';
import { crosshairLabel, drawMarketChart, hitTestChart } from './chart';
import { renderShareCard } from './share-card';

interface DetailState {
  indexKey: IndexKey;
  stock: StockRow;
  period: PeriodKey;
  kline: StockKlinePayload | null;
}

export function mountApp(root: HTMLElement) {
  const params = new URLSearchParams(location.search);
  const state = {
    tab: (params.get('tab') as TabKey) || 'market',
    indexKey: (INDEX_KEYS.includes(params.get('index') as IndexKey) ? params.get('index') : 'sox') as IndexKey,
    period: (PERIOD_KEYS.includes(params.get('period') as PeriodKey) ? params.get('period') : 'full') as PeriodKey,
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
    heatSize: 'weight' as 'weight' | 'cap',
    sharePng: '',
    briefText: '',
    sortMode: 'change' as 'change' | 'weight' | 'cap'
  };

  const previousQuotes = new Map<string, QuoteSnapshot>();
  let pollTimer = 0;
  let touchX = 0;

  function klineKey(index = state.indexKey, period = state.period, days = state.days) {
    return `${index}:${period}:${days}`;
  }

  function currentBoard() {
    return state.boards[state.indexKey] || null;
  }

  function currentKline() {
    return state.klines[klineKey()] || null;
  }

  function applyColorMode() {
    document.body.classList.toggle('red-up', state.settings.colorMode === 'red-up');
  }

  async function refreshAll(silent = false) {
    if (!silent) state.loading = true;
    try {
      const boards = await fetchAllBoards(state.settings.apiBase);
      state.boards = boards;
      const klineJobs = INDEX_KEYS.filter((key) => key !== 'top10').map(async (key) => {
        const payload = await fetchIndexKline(state.settings.apiBase, key, state.period, state.days);
        state.klines[klineKey(key)] = payload;
      });
      if (state.indexKey !== 'top10') await Promise.all(klineJobs);
      else await Promise.all(klineJobs);
      state.error = '';
      await evaluateLiveAlerts();
    } catch (err) {
      state.error = err instanceof Error ? err.message : '行情读取失败';
    } finally {
      state.loading = false;
      render();
    }
  }

  async function refreshVisible() {
    try {
      state.boards[state.indexKey] = await fetchBoard(state.settings.apiBase, state.indexKey);
      if (state.indexKey !== 'top10') {
        state.klines[klineKey()] = await fetchIndexKline(
          state.settings.apiBase,
          state.indexKey,
          state.period,
          state.days
        );
      }
      if (state.detail) {
        state.detail.kline = await fetchStockKline(
          state.settings.apiBase,
          state.detail.indexKey,
          state.detail.stock.symbol,
          state.detail.period
        );
        const latest = state.boards[state.detail.indexKey]?.stocks.find((item) => item.symbol === state.detail?.stock.symbol);
        if (latest) state.detail.stock = latest;
      }
      await evaluateLiveAlerts();
      state.error = '';
    } catch (err) {
      state.error = err instanceof Error ? err.message : '刷新失败';
    }
    render();
  }

  async function evaluateLiveAlerts() {
    if (!state.settings.alertsEnabled) return;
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

  function setTab(tab: TabKey) {
    state.tab = tab;
    haptic();
    render();
  }

  function setIndex(indexKey: IndexKey) {
    state.indexKey = indexKey;
    state.crosshair = null;
    haptic();
    render();
    refreshVisible();
  }

  async function openDetail(indexKey: IndexKey, stock: StockRow) {
    state.detail = { indexKey, stock, period: state.period, kline: null };
    render();
    try {
      state.detail.kline = await fetchStockKline(state.settings.apiBase, indexKey, stock.symbol, state.detail.period);
    } catch (err) {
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

  function renderHero() {
    const board = currentBoard();
    const kline = currentKline();
    const quote = state.indexKey === 'top10'
      ? { price: null, changePct: null, changeValue: null, preClose: null }
      : indexQuote(kline, board?.session);
    const badge = sessionBadge({ session: board?.session, sessionLabel: board?.sessionLabel, payload: kline });
    const live = Boolean(board?.marketOpen) && board?.session !== 'closed';
    return `
      <section class="hero" data-view="hero">
        <div class="hero-row">
          <div>
            <div class="kicker">${INDEX_SHORT[state.indexKey]} · ${PERIOD_NAMES[state.period]}${state.days > 1 ? ` · ${state.days}日` : ''}</div>
            <h1>${INDEX_NAMES[state.indexKey]}</h1>
          </div>
          <span class="badge ${live ? 'live' : ''}" data-badge="session">${badge}</span>
        </div>
        <div class="quote">
          <div class="price ${metricClass(quote.changePct)}">${state.indexKey === 'top10' ? `${board?.constituentCount ?? 15} 只` : formatPrice(quote.price)}</div>
          <div class="chg ${metricClass(quote.changePct)}">${state.indexKey === 'top10' ? '按总市值排序' : `${formatChange(quote.changeValue)}  ${formatPct(quote.changePct)}`}</div>
        </div>
        <div class="meta-grid">
          <div><b>上涨</b><strong>${kline?.advances ?? '--'}</strong></div>
          <div><b>下跌</b><strong>${kline?.declines ?? '--'}</strong></div>
          <div><b>昨收</b><strong>${formatPrice(quote.preClose)}</strong></div>
          <div><b>权重</b><strong>${(board?.indexWeightMeta?.weightDate || '--').slice(5)}</strong></div>
        </div>
      </section>
    `;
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
      <section class="chart-card">
        <div class="chart-toolbar">
          <span>${state.indexKey === 'top10' ? '市值前十五无独立指数分时，点成分股看走势' : '长按十字准星查价'}</span>
          <button class="chip" data-action="landscape">横屏</button>
        </div>
        <div class="chart-wrap">
          <canvas id="marketChart"></canvas>
          <div class="crosshair-tip" id="crosshairTip" hidden></div>
        </div>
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
        <span class="${metricClass(row.contributionPct)}">${row.contributionPct.toFixed(3)}</span>
      </div>
    `;
    return `
      <div class="panel" data-view="contrib">
        <div class="board-pills" style="padding-left:0">
          ${INDEX_KEYS.map((key) => `<button class="pill ${key === state.indexKey ? 'active' : ''}" data-index="${key}">${INDEX_SHORT[key]}</button>`).join('')}
        </div>
        ${renderHero()}
        <div class="section-title"><h2>拉升榜</h2><span class="tiny">正贡献 pct</span></div>
        <div class="bars">${ranked?.leaders.map((row) => bar(row, 'up')).join('') || '<div class="empty">暂无正贡献</div>'}</div>
        <div class="section-title"><h2>拖累榜</h2><span class="tiny">负贡献 pct</span></div>
        <div class="bars">${ranked?.laggards.map((row) => bar(row, 'down')).join('') || '<div class="empty">暂无负贡献</div>'}</div>
        <p class="tiny">贡献 = 指数权重 × 个股涨跌幅。点数贡献按当前指数点位折算。</p>
      </div>
    `;
  }

  function renderAlerts() {
    return `
      <div class="panel" data-view="alerts">
        <div class="section-title"><h2>到价 / 异动提醒</h2><span class="tiny">${state.alerts.length} 条规则</span></div>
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
          <input name="threshold" type="number" step="0.01" value="3" />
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
          <input id="apiBase" value="${state.settings.apiBase}" />
          <label>涨跌颜色</label>
          <select id="colorMode">
            <option value="green-up" ${state.settings.colorMode === 'green-up' ? 'selected' : ''}>绿涨红跌（网站默认）</option>
            <option value="red-up" ${state.settings.colorMode === 'red-up' ? 'selected' : ''}>红涨绿跌</option>
          </select>
          <label>刷新间隔（毫秒）</label>
          <input id="refreshMs" type="number" value="${state.settings.refreshMs}" />
          <div class="switch"><span>启用提醒</span><button class="toggle ${state.settings.alertsEnabled ? 'on' : ''}" data-toggle="alertsEnabled"><i></i></button></div>
          <div class="switch"><span>原生通知</span><button class="toggle ${state.settings.notifyEnabled ? 'on' : ''}" data-toggle="notifyEnabled"><i></i></button></div>
          <button class="primary" data-action="save-settings">保存设置</button>
        </div>
      </div>
    `;
  }

  function renderDetail() {
    if (!state.detail) return '';
    const { stock, indexKey, period, kline } = state.detail;
    const quote = stockQuote(stock, period);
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
            <div class="chg ${metricClass(quote.changePct)}">${formatPct(quote.changePct)}</div>
          </div>
          <div class="meta-grid">
            <div><b>最高</b><strong>${formatPrice(quote.high)}</strong></div>
            <div><b>最低</b><strong>${formatPrice(quote.low)}</strong></div>
            <div><b>市值</b><strong>${formatMarketCap(stock.marketCap)}</strong></div>
            <div><b>权重</b><strong>${formatWeight(stock.indexWeightPct)}</strong></div>
          </div>
        </section>
        <div class="chip-row">
          ${PERIOD_KEYS.map((key) => `<button class="chip ${key === period ? 'active' : ''}" data-detail-period="${key}">${PERIOD_NAMES[key]}</button>`).join('')}
        </div>
        <section class="chart-card">
          <div class="chart-toolbar"><span>VWAP · 长按查价</span><span class="tiny">${kline?.rows.length || 0} 点</span></div>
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
          <button class="chip" data-action="exit-landscape">退出横屏</button>
        </div>
        <div class="land-chart"><canvas id="landChart"></canvas><div class="crosshair-tip" id="landTip" hidden></div></div>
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
      drawMarketChart(marketCanvas, kline.rows, kline.bounds, {
        colorMode: state.settings.colorMode,
        preClose: quote.preClose,
        crosshairIndex: state.crosshair
      });
    }
    const detailCanvas = root.querySelector<HTMLCanvasElement>('#detailChart');
    if (detailCanvas && state.detail?.kline) {
      drawMarketChart(detailCanvas, state.detail.kline.rows, state.detail.kline.bounds, {
        colorMode: state.settings.colorMode,
        preClose: state.detail.stock.prevClose,
        vwap: true,
        crosshairIndex: state.crosshair
      });
    }
    const landCanvas = root.querySelector<HTMLCanvasElement>('#landChart');
    if (landCanvas) {
      const rows = state.detail?.kline?.rows || kline?.rows || [];
      const bounds = state.detail?.kline?.bounds || kline?.bounds || null;
      const pre = state.detail ? state.detail.stock.prevClose : quote.preClose;
      drawMarketChart(landCanvas, rows, bounds, {
        colorMode: state.settings.colorMode,
        preClose: pre,
        vwap: Boolean(state.detail),
        crosshairIndex: state.crosshair
      });
    }
  }

  function bindChart(canvas: HTMLCanvasElement | null, tip: HTMLElement | null, rows: KlineRow[], bounds: IndexKlinePayload['bounds'], preClose: number | null) {
    if (!canvas) return;
    let timer = 0;
    const show = (clientX: number) => {
      const hit = hitTestChart(canvas, rows, bounds, clientX, preClose);
      if (!hit) return;
      const index = rows.findIndex((row) => row.ts === hit.row.ts);
      state.crosshair = index;
      if (tip) {
        tip.hidden = false;
        tip.textContent = crosshairLabel(hit);
      }
      paintCharts();
    };
    canvas.ontouchstart = (event) => {
      const touch = event.touches[0];
      timer = window.setTimeout(() => {
        haptic();
        show(touch.clientX);
      }, 280);
    };
    canvas.ontouchmove = (event) => {
      if (state.crosshair == null) return;
      show(event.touches[0].clientX);
    };
    canvas.ontouchend = () => {
      window.clearTimeout(timer);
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
    paintHeatmap();
    paintCharts();
    const kline = currentKline();
    const quote = indexQuote(kline, currentBoard()?.session);
    bindChart(root.querySelector('#marketChart'), root.querySelector('#crosshairTip'), kline?.rows || [], kline?.bounds || null, quote.preClose);
    if (state.detail?.kline) {
      bindChart(root.querySelector('#detailChart'), root.querySelector('#detailTip'), state.detail.kline.rows, state.detail.kline.bounds, state.detail.stock.prevClose);
    }
    if (state.landscape) {
      const rows = state.detail?.kline?.rows || kline?.rows || [];
      const bounds = state.detail?.kline?.bounds || kline?.bounds || null;
      bindChart(root.querySelector('#landChart'), root.querySelector('#landTip'), rows, bounds, state.detail ? state.detail.stock.prevClose : quote.preClose);
    }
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
        state.days = 1;
        refreshVisible();
      };
    });
    root.querySelectorAll<HTMLElement>('[data-days]').forEach((el) => {
      el.onclick = () => {
        state.days = Number(el.dataset.days);
        state.period = 'full';
        refreshVisible();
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
      form.onsubmit = (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const [indexKey, symbol] = String(data.get('target') || 'sox:').split(':');
        const stock = symbol ? currentBoard()?.stocks.find((item) => item.symbol === symbol) || null : null;
        addAlert(String(data.get('kind')) as AlertKind, indexKey as IndexKey, stock, Number(data.get('threshold')));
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
        const key = el.dataset.toggle as 'alertsEnabled' | 'notifyEnabled';
        state.settings = { ...state.settings, [key]: !state.settings[key] };
        saveSettings(state.settings);
        render();
      };
    });
    root.querySelectorAll<HTMLElement>('[data-detail-period]').forEach((el) => {
      el.onclick = async () => {
        if (!state.detail) return;
        state.detail.period = el.dataset.detailPeriod as PeriodKey;
        render();
        state.detail.kline = await fetchStockKline(state.settings.apiBase, state.detail.indexKey, state.detail.stock.symbol, state.detail.period);
        render();
      };
    });

    const market = root.querySelector('main');
    if (market) {
      market.ontouchstart = (event) => {
        touchX = event.touches[0].clientX;
      };
      market.ontouchend = (event) => {
        const dx = event.changedTouches[0].clientX - touchX;
        if (Math.abs(dx) < 70 || state.tab !== 'market' || state.detail) return;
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
