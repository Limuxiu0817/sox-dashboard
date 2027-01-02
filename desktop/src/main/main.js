const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, globalShortcut, screen, Notification, clipboard, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { IPC, INDEX_KEYS, BOARD_META, POLL_LIVE_MS, POLL_IDLE_MS, POLL_HIDDEN_MS } = require('../shared/constants');
const { loadSettings, saveSettings, sanitizeSettings } = require('../shared/settings-store');
const { loadJson, saveJson } = require('../shared/json-store');
const { createApiClient } = require('./api-client');
const { normalizeDataPayload, normalizeIndexKline, normalizeStockKline, normalizeMeta } = require('../shared/normalize');
const { indexQuote, sessionBadgeText, pollIntervalMs, chooseDefaultPeriod } = require('../shared/quote');
const { formatPrice, formatPct } = require('../shared/format');
const { sanitizeStore, evaluateAlerts, recordPrices } = require('../shared/alerts');
const { sanitizeWatchlist } = require('../shared/watchlist');

const PREVIEW_CAPTURE_DIR = process.env.ZPW_PREVIEW_CAPTURE_DIR || '';
const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'assets');

let settingsPath = '';
let settings = null;
let mainWindow = null;
let miniWindow = null;
let tray = null;
let pollTimer = null;
let quitting = false;
let currentBoard = 'sox';
let hiddenByUser = false;
let lastSnapshot = null;
let apiClient = null;
let alertsPath = '';
let watchlistPath = '';
let alertStore = { rules: [], log: [] };
let watchlist = [];
let priceHistory = {};
let unreadAlerts = 0;

function iconImage() {
  const png = path.join(ASSETS, 'zero-point-wave-avatar.png');
  const image = nativeImage.createFromPath(png);
  return image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 32, height: 32 });
}

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function alertsFile() {
  return path.join(app.getPath('userData'), 'alerts.json');
}

function watchlistFile() {
  return path.join(app.getPath('userData'), 'watchlist.json');
}

function persistAlerts(next) {
  alertStore = sanitizeStore(next);
  saveJson(alertsPath, alertStore);
  return alertStore;
}

function persistWatchlist(next) {
  watchlist = sanitizeWatchlist(next);
  saveJson(watchlistPath, watchlist);
  return watchlist;
}

function fireNativeAlerts(events) {
  if (!events.length) return;
  unreadAlerts += events.length;
  for (const event of events) {
    if (Notification.isSupported()) {
      const notice = new Notification({
        title: event.title,
        body: event.body,
        icon: iconImage()
      });
      notice.show();
    }
  }
  broadcast(IPC.ALERT_FIRED, { events, unreadAlerts, store: alertStore });
}

function persistSettings(patch) {
  settings = saveSettings(settingsPath, { ...settings, ...patch });
  broadcast(IPC.SETTINGS_SET, settings);
  applyAlwaysOnTop();
  return settings;
}

function applyAlwaysOnTop() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(Boolean(settings.alwaysOnTop));
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.setAlwaysOnTop(true);
}

function windowState() {
  return {
    maximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
    alwaysOnTop: Boolean(settings?.alwaysOnTop),
    miniMode: Boolean(miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()),
    visible: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
  };
}

function broadcast(channel, payload) {
  for (const win of [mainWindow, miniWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function createMainWindow() {
  const bounds = settings.windowBounds || {};
  mainWindow = new BrowserWindow({
    width: bounds.width || 1520,
    height: bounds.height || 980,
    x: Number.isFinite(bounds.x) ? bounds.x : undefined,
    y: Number.isFinite(bounds.y) ? bounds.y : undefined,
    minWidth: 1100,
    minHeight: 720,
    frame: false,
    backgroundColor: '#070d12',
    show: false,
    icon: iconImage(),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.setAlwaysOnTop(Boolean(settings.alwaysOnTop));
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!settings.miniMode) mainWindow.show();
  });
  mainWindow.on('close', (event) => {
    if (!quitting && settings.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
      hiddenByUser = true;
      schedulePoll();
    }
  });
  mainWindow.on('resize', rememberBounds);
  mainWindow.on('move', rememberBounds);
  mainWindow.on('minimize', schedulePoll);
  mainWindow.on('restore', schedulePoll);
  mainWindow.on('show', () => {
    hiddenByUser = false;
    schedulePoll();
    broadcast(IPC.WINDOW_STATE, windowState());
  });
  mainWindow.on('hide', () => {
    schedulePoll();
    broadcast(IPC.WINDOW_STATE, windowState());
  });
}

function rememberBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized()) return;
  persistSettings({ windowBounds: mainWindow.getBounds() });
}

function createMiniWindow() {
  if (miniWindow && !miniWindow.isDestroyed()) return miniWindow;
  const display = screen.getPrimaryDisplay().workArea;
  miniWindow = new BrowserWindow({
    width: 680,
    height: 84,
    x: display.x + display.width - 580,
    y: display.y + 24,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#070d12',
    show: false,
    icon: iconImage(),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  miniWindow.loadFile(path.join(__dirname, '..', 'renderer', 'mini.html'));
  miniWindow.on('closed', () => {
    miniWindow = null;
  });
  return miniWindow;
}

function showMainWindow() {
  persistSettings({ miniMode: false });
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.hide();
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
  mainWindow.show();
  mainWindow.focus();
  hiddenByUser = false;
  broadcast(IPC.WINDOW_STATE, windowState());
}

function showMiniWindow() {
  persistSettings({ miniMode: true });
  const win = createMiniWindow();
  win.show();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  hiddenByUser = true;
  broadcast(IPC.WINDOW_STATE, windowState());
}

function toggleMiniMode() {
  if (miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) showMainWindow();
  else showMiniWindow();
}

function toggleMainVisibility() {
  if (miniWindow && miniWindow.isVisible()) {
    showMainWindow();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
  if (mainWindow.isVisible()) {
    mainWindow.hide();
    hiddenByUser = true;
  } else {
    mainWindow.show();
    mainWindow.focus();
    hiddenByUser = false;
  }
  schedulePoll();
}

function trayTooltip() {
  const board = lastSnapshot?.boards?.[currentBoard];
  const quote = board?.displayQuote;
  const name = BOARD_META[currentBoard]?.short || 'SOX';
  if (!quote || !Number.isFinite(quote.price)) return `零点波动 · ${name}`;
  return `零点波动 · ${name} ${formatPrice(quote.price)} ${formatPct(quote.changePct)}`;
}

function rebuildTrayMenu() {
  if (!tray) return;
  const boardItems = INDEX_KEYS.map((key) => ({
    label: BOARD_META[key].title,
    type: 'radio',
    checked: currentBoard === key,
    click: () => {
      currentBoard = key;
      persistSettings({ defaultBoard: key });
      broadcast(IPC.SET_BOARD, { index: key });
      refreshMarket(true);
    }
  }));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示/隐藏主窗口', click: toggleMainVisibility },
      { label: '切换迷你盯盘', click: toggleMiniMode },
      {
        label: '窗口置顶',
        type: 'checkbox',
        checked: Boolean(settings.alwaysOnTop),
        click: (item) => persistSettings({ alwaysOnTop: item.checked })
      },
      { label: '切换榜单', submenu: boardItems },
      { label: '立即刷新', click: () => refreshMarket(true) },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        }
      }
    ])
  );
  tray.setToolTip(trayTooltip());
}

function createTray() {
  tray = new Tray(iconImage());
  tray.on('click', toggleMainVisibility);
  rebuildTrayMenu();
}

async function fetchBoardBundle(index, force) {
  const dataRaw = force ? await apiClient.refresh(index) : await apiClient.fetchData(index);
  const data = normalizeDataPayload(dataRaw, index);
  let kline = null;
  if (index !== 'top10') {
    const period = chooseDefaultPeriod(index, data.session);
    try {
      const raw = await apiClient.fetchIndexKline({
        index,
        period,
        days: 1,
        fast: !force
      });
      kline = normalizeIndexKline(raw, { index, period, days: 1 });
    } catch (error) {
      kline = { ok: false, error: error.message, period, rows: [] };
    }
  }
  const displayQuote = kline?.ok === false ? { price: null, changePct: null, changeValue: null, preClose: null } : indexQuote(data.session, kline || {});
  return { data, kline, displayQuote };
}

async function refreshMarket(force = false) {
  const started = Date.now();
  const boards = {};
  const errors = [];
  const targets = Array.from(new Set([currentBoard, 'sox', 'ndx', 'ai', 'top10']));
  await Promise.all(
    targets.map(async (index) => {
      try {
        boards[index] = await fetchBoardBundle(index, force && index === currentBoard);
      } catch (error) {
        errors.push(`${index}: ${error.message}`);
        boards[index] = {
          ...(lastSnapshot?.boards?.[index] || {}),
          data: lastSnapshot?.boards?.[index]?.data || null,
          kline: lastSnapshot?.boards?.[index]?.kline || null,
          displayQuote: lastSnapshot?.boards?.[index]?.displayQuote || null,
          stale: true,
          error: error.message
        };
      }
    })
  );
  const active = boards[currentBoard];
  lastSnapshot = {
    ok: errors.length === 0,
    fetchedAt: Date.now(),
    elapsedMs: Date.now() - started,
    currentBoard,
    session: active?.data?.session || lastSnapshot?.session || 'closed',
    sessionLabel: active?.data?.sessionLabel || '休市',
    badge: sessionBadgeText(active?.data?.session, active?.data?.sessionLabel, active?.kline),
    connected: Boolean(active?.data && !active?.error),
    error: errors[0] || active?.data?.error || null,
    boards
  };
  priceHistory = recordPrices(priceHistory, lastSnapshot, lastSnapshot.fetchedAt);
  const evaluated = evaluateAlerts(alertStore, lastSnapshot, {
    history: priceHistory,
    now: lastSnapshot.fetchedAt,
    period: 'full'
  });
  if (evaluated.events.length) {
    persistAlerts(evaluated.store);
    fireNativeAlerts(evaluated.events);
  }
  broadcast(IPC.MARKET_SNAPSHOT, lastSnapshot);
  if (tray) {
    tray.setToolTip(trayTooltip());
    rebuildTrayMenu();
  }
  return lastSnapshot;
}

function currentPollMs() {
  const mainVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
  const miniVisible = Boolean(miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible());
  return pollIntervalMs({
    hidden: hiddenByUser || (!mainVisible && !miniVisible),
    minimized: Boolean(mainWindow && mainWindow.isMinimized() && !miniVisible),
    session: lastSnapshot?.session,
    liveMs: settings?.refreshRateMs || POLL_LIVE_MS,
    idleMs: POLL_IDLE_MS,
    hiddenMs: POLL_HIDDEN_MS
  });
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    try {
      await refreshMarket(false);
    } catch (error) {
      console.error('poll failed', error);
    }
    schedulePoll();
  }, currentPollMs());
}

function registerIpc() {
  ipcMain.handle(IPC.SETTINGS_GET, () => settings);
  ipcMain.handle(IPC.SETTINGS_SET, (_event, patch) => persistSettings(sanitizeSettings({ ...settings, ...patch })));
  ipcMain.handle(IPC.API_DATA, async (_event, { index }) => normalizeDataPayload(await apiClient.fetchData(index), index));
  ipcMain.handle(IPC.API_INDEX_KLINE, async (_event, query) =>
    normalizeIndexKline(await apiClient.fetchIndexKline(query || {}), query || {})
  );
  ipcMain.handle(IPC.API_KLINE, async (_event, query) => normalizeStockKline(await apiClient.fetchKline(query || {})));
  ipcMain.handle(IPC.API_QUOTE, async (_event, query) => apiClient.fetchQuote(query || {}));
  ipcMain.handle(IPC.API_META, async (_event, { symbol }) => normalizeMeta(await apiClient.fetchMeta(symbol)));
  ipcMain.handle(IPC.API_REFRESH, async (_event, { index }) => normalizeDataPayload(await apiClient.refresh(index), index));
  ipcMain.handle(IPC.WINDOW_MINIMIZE, () => mainWindow?.minimize());
  ipcMain.handle(IPC.WINDOW_MAXIMIZE, () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    broadcast(IPC.WINDOW_STATE, windowState());
    return mainWindow.isMaximized();
  });
  ipcMain.handle(IPC.WINDOW_CLOSE, () => {
    if (!mainWindow) return;
    if (settings.closeToTray) {
      mainWindow.hide();
      hiddenByUser = true;
      schedulePoll();
    } else {
      quitting = true;
      app.quit();
    }
  });
  ipcMain.handle(IPC.WINDOW_ALWAYS_ON_TOP, (_event, value) => persistSettings({ alwaysOnTop: Boolean(value) }).alwaysOnTop);
  ipcMain.handle(IPC.WINDOW_TOGGLE_MINI, () => {
    toggleMiniMode();
    return windowState();
  });
  ipcMain.handle(IPC.WINDOW_SHOW_MAIN, () => {
    showMainWindow();
    return windowState();
  });
  ipcMain.handle(IPC.APP_QUIT, () => {
    quitting = true;
    app.quit();
  });
  ipcMain.handle(IPC.FORCE_REFRESH, () => refreshMarket(true));
  ipcMain.handle(IPC.SET_BOARD, (_event, { index }) => {
    if (INDEX_KEYS.includes(index)) {
      currentBoard = index;
      persistSettings({ defaultBoard: index });
    }
    return refreshMarket(false);
  });
  ipcMain.handle(IPC.SET_VISIBILITY, (_event, state) => {
    hiddenByUser = Boolean(state?.hidden);
    schedulePoll();
    return currentPollMs();
  });
  ipcMain.handle(IPC.ALERTS_GET, () => ({ ...alertStore, unreadAlerts }));
  ipcMain.handle(IPC.ALERTS_SET, (_event, store) => {
    unreadAlerts = 0;
    return persistAlerts(store);
  });
  ipcMain.handle(IPC.WATCHLIST_GET, () => watchlist);
  ipcMain.handle(IPC.WATCHLIST_SET, (_event, items) => persistWatchlist(items));
  ipcMain.handle(IPC.CLIPBOARD_TEXT, (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle(IPC.CLIPBOARD_IMAGE, (_event, dataUrl) => {
    const image = nativeImage.createFromDataURL(String(dataUrl || ''));
    clipboard.writeImage(image);
    return true;
  });
  ipcMain.handle(IPC.SAVE_PNG, async (_event, payload) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '保存行情分享卡片',
      defaultPath: payload?.defaultPath || '零点波动-行情卡片.png',
      filters: [{ name: 'PNG', extensions: ['png'] }]
    });
    if (result.canceled || !result.filePath) return { ok: false };
    const base64 = String(payload?.dataUrl || '').replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'));
    return { ok: true, filePath: result.filePath };
  });
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+Z', toggleMainVisibility);
  globalShortcut.register('CommandOrControl+Shift+M', toggleMiniMode);
  globalShortcut.register('CommandOrControl+R', () => refreshMarket(true));
}

async function waitFor(predicate, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function capturePreview() {
  fs.mkdirSync(PREVIEW_CAPTURE_DIR, { recursive: true });
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  showMainWindow();
  mainWindow.setSize(1520, 980);
  await waitFor(() => lastSnapshot?.boards?.sox?.kline?.rows?.length, 25000);
  await waitFor(async () => {
    try {
      return await mainWindow.webContents.executeJavaScript(
        'document.querySelectorAll("#tableBody tr[data-symbol]").length > 0 && document.getElementById("settingsBackdrop").hidden'
      );
    } catch {
      return false;
    }
  }, 20000);
  await mainWindow.webContents.executeJavaScript(`
    window.dispatchEvent(new Event('resize'));
    const chart = document.getElementById('indexChart');
    if (chart) chart.dispatchEvent(new MouseEvent('mouseleave'));
  `);
  await new Promise((resolve) => setTimeout(resolve, 800));
  const shot = async (name) => {
    const image = await mainWindow.webContents.capturePage();
    fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, name), image.toPNG());
  };
  if (process.env.ZPW_AUDIT_ONLY === 'audit5') {
    await shot('audit5_main_collapsed.png');
    await mainWindow.webContents.executeJavaScript('window.__zpwSelectStock && window.__zpwSelectStock("NVDA")');
    await waitFor(async () => {
      try {
        return await mainWindow.webContents.executeJavaScript(
          'Boolean(window.__zpwInspectorReady && window.__zpwInspectorReady()) && /历史最高/.test(window.__zpwHistoryText ? window.__zpwHistoryText() : "")'
        );
      } catch {
        return false;
      }
    }, 20000);
    await new Promise((resolve) => setTimeout(resolve, 800));
    await shot('audit5_stock_detail.png');
    await mainWindow.webContents.executeJavaScript('window.__zpwOpenView && window.__zpwOpenView("contribution")');
    await new Promise((resolve) => setTimeout(resolve, 800));
    await shot('audit5_contribution.png');
    await mainWindow.webContents.executeJavaScript('window.__zpwOpenView && window.__zpwOpenView("brief")');
    await waitFor(async () => {
      try {
        return await mainWindow.webContents.executeJavaScript('Boolean(window.__zpwBriefReady && window.__zpwBriefReady())');
      } catch {
        return false;
      }
    }, 8000);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await shot('audit5_brief.png');
    try {
      const dataUrl = await mainWindow.webContents.executeJavaScript(
        'window.__zpwShareCardDataUrl ? window.__zpwShareCardDataUrl() : ""'
      );
      const base64 = String(dataUrl || '').replace(/^data:image\/png;base64,/, '');
      if (base64) fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, 'audit5_share_card.png'), Buffer.from(base64, 'base64'));
    } catch (error) {
      console.error(error);
    }
    const report = {
      version: '2.0.0-preview',
      commit: process.env.ZPW_AUDIT_COMMIT || '',
      capturedAtUtc: new Date().toISOString(),
      dataMode: process.env.ZPW_DATA_MODE || 'live',
      apiBaseUrl: process.env.ZPW_API_BASE_URL || settings.apiBaseUrl,
      session: lastSnapshot?.session,
      sessionLabel: lastSnapshot?.sessionLabel,
      badge: lastSnapshot?.badge
    };
    fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, 'audit5_report.json'), `${JSON.stringify(report, null, 2)}\n`);
    quitting = true;
    app.quit();
    return;
  }
  if (process.env.ZPW_AUDIT_ONLY === 'full3d') {
    await mainWindow.webContents.executeJavaScript('window.__zpwSetPeriod && window.__zpwSetPeriod("full", 3)');
    await new Promise((resolve) => setTimeout(resolve, 1800));
    await shot('audit4_full_3d.png');
    const report = {
      version: '2.0.0-preview',
      commit: process.env.ZPW_AUDIT_COMMIT || '',
      capturedAtUtc: new Date().toISOString(),
      dataMode: process.env.ZPW_DATA_MODE || 'live',
      apiBaseUrl: process.env.ZPW_API_BASE_URL || settings.apiBaseUrl,
      session: lastSnapshot?.session,
      days: 3,
      period: 'full'
    };
    fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, 'audit4_report.json'), `${JSON.stringify(report, null, 2)}\n`);
    quitting = true;
    app.quit();
    return;
  }
  await shot('audit3_main_default.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwSetPeriod && window.__zpwSetPeriod("full", 1)');
  await new Promise((resolve) => setTimeout(resolve, 1200));
  await shot('audit3_full_1d.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwSetPeriod && window.__zpwSetPeriod("full", 3)');
  await new Promise((resolve) => setTimeout(resolve, 1800));
  await shot('audit3_full_3d.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwSetPeriod && window.__zpwSetPeriod("overnight", 1)');
  await mainWindow.webContents.executeJavaScript('window.__zpwSelectStock && window.__zpwSelectStock("NVDA")');
  await waitFor(async () => {
    try {
      return await mainWindow.webContents.executeJavaScript(
        'Boolean(window.__zpwInspectorReady && window.__zpwInspectorReady()) && document.querySelectorAll("#tableBody tr[data-symbol]").length > 0'
      );
    } catch {
      return false;
    }
  }, 15000);
  await new Promise((resolve) => setTimeout(resolve, 800));
  await shot('audit3_stock_detail.png');
  let inspectorQuote = null;
  try {
    inspectorQuote = await mainWindow.webContents.executeJavaScript(
      'window.__zpwInspectorQuote ? window.__zpwInspectorQuote() : null'
    );
  } catch {
    inspectorQuote = null;
  }

  await mainWindow.webContents.executeJavaScript('window.__zpwSeedWatchlist && window.__zpwSeedWatchlist()');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await shot('audit3_watchlist.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwOpenView && window.__zpwOpenView("heatmap")');
  await waitFor(async () => {
    try {
      return await mainWindow.webContents.executeJavaScript('Boolean(window.__zpwHeatmapReady && window.__zpwHeatmapReady())');
    } catch {
      return false;
    }
  }, 10000);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await shot('audit3_heatmap.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwOpenView && window.__zpwOpenView("contribution")');
  await new Promise((resolve) => setTimeout(resolve, 600));
  await shot('audit3_contribution.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwSeedPreviewAlert && window.__zpwSeedPreviewAlert()');
  await new Promise((resolve) => setTimeout(resolve, 500));
  await shot('audit3_alerts.png');

  await mainWindow.webContents.executeJavaScript('window.__zpwOpenView && window.__zpwOpenView("brief")');
  await waitFor(async () => {
    try {
      return await mainWindow.webContents.executeJavaScript('Boolean(window.__zpwBriefReady && window.__zpwBriefReady())');
    } catch {
      return false;
    }
  }, 8000);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await shot('audit3_brief.png');

  await mainWindow.webContents.executeJavaScript(`
    window.__zpwOpenSettings && window.__zpwOpenSettings();
    const banner = document.getElementById('alertBanner');
    if (banner) banner.hidden = true;
  `);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await shot('audit3_settings.png');

  showMiniWindow();
  await waitFor(() => miniWindow && miniWindow.isVisible(), 5000);
  await new Promise((resolve) => setTimeout(resolve, 800));
  const miniShot = await miniWindow.webContents.capturePage();
  fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, 'audit3_mini.png'), miniShot.toPNG());

  const nvda = lastSnapshot?.boards?.sox?.data?.stocks?.find((item) => item.symbol === 'NVDA') || null;
  const report = {
    version: '2.0.0-preview',
    commit: process.env.ZPW_AUDIT_COMMIT || '',
    capturedAtUtc: new Date().toISOString(),
    usedLiveApi: Boolean(lastSnapshot?.connected),
    dataMode: process.env.ZPW_DATA_MODE || 'live',
    apiBaseUrl: process.env.ZPW_API_BASE_URL || settings.apiBaseUrl,
    configuredApiBaseUrl: settings.apiBaseUrl,
    session: lastSnapshot?.session,
    sessionLabel: lastSnapshot?.sessionLabel,
    badge: lastSnapshot?.badge,
    soxQuote: lastSnapshot?.boards?.sox?.displayQuote || null,
    soxApiPrice: lastSnapshot?.boards?.sox?.kline?.price ?? null,
    inspectorQuote,
    nvda: nvda
      ? {
          prevClose: nvda.prevClose,
          regularPrice: nvda.regular?.price ?? null,
          overnightPrice: nvda.overnight?.price ?? null,
          overnightChangePct: nvda.overnight?.changePct ?? null,
          postPrice: nvda.post?.price ?? null,
          postChangePct: nvda.post?.changePct ?? null
        }
      : null
  };
  fs.writeFileSync(path.join(PREVIEW_CAPTURE_DIR, 'audit3_report.json'), `${JSON.stringify(report, null, 2)}\n`);
  quitting = true;
  app.quit();
}

app.whenReady().then(async () => {
  settingsPath = settingsFile();
  alertsPath = alertsFile();
  watchlistPath = watchlistFile();
  settings = loadSettings(settingsPath);
  const currentApiBaseUrl = () =>
    process.env.ZPW_API_BASE_URL
      ? sanitizeSettings({ apiBaseUrl: process.env.ZPW_API_BASE_URL }).apiBaseUrl
      : settings.apiBaseUrl;
  alertStore = sanitizeStore(loadJson(alertsPath, { rules: [], log: [] }));
  watchlist = sanitizeWatchlist(loadJson(watchlistPath, []));
  currentBoard = settings.defaultBoard || 'sox';
  apiClient = createApiClient(currentApiBaseUrl);
  registerIpc();
  createMainWindow();
  createMiniWindow();
  createTray();
  registerShortcuts();
  try {
    await refreshMarket(false);
  } catch (error) {
    console.error(error);
  }
  schedulePoll();
  if (settings.miniMode && !PREVIEW_CAPTURE_DIR) showMiniWindow();
  if (PREVIEW_CAPTURE_DIR) {
    capturePreview().catch((error) => {
      console.error(error);
      quitting = true;
      app.exit(1);
    });
  }
});

app.on('before-quit', () => {
  quitting = true;
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !settings?.closeToTray) app.quit();
});

app.on('activate', () => {
  showMainWindow();
});
