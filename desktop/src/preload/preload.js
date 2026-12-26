const { contextBridge, ipcRenderer } = require('electron');
const { IPC } = require('../shared/constants');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function subscribe(channel, listener) {
  const wrapped = (_event, data) => listener(data);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const api = {
  getSettings: () => invoke(IPC.SETTINGS_GET),
  setSettings: (patch) => invoke(IPC.SETTINGS_SET, patch),
  fetchData: (index) => invoke(IPC.API_DATA, { index }),
  fetchIndexKline: (query) => invoke(IPC.API_INDEX_KLINE, query),
  fetchKline: (query) => invoke(IPC.API_KLINE, query),
  fetchQuote: (query) => invoke(IPC.API_QUOTE, query),
  fetchMeta: (symbol) => invoke(IPC.API_META, { symbol }),
  refresh: (index) => invoke(IPC.API_REFRESH, { index }),
  windowMinimize: () => invoke(IPC.WINDOW_MINIMIZE),
  windowMaximize: () => invoke(IPC.WINDOW_MAXIMIZE),
  windowClose: () => invoke(IPC.WINDOW_CLOSE),
  setAlwaysOnTop: (value) => invoke(IPC.WINDOW_ALWAYS_ON_TOP, Boolean(value)),
  toggleMini: () => invoke(IPC.WINDOW_TOGGLE_MINI),
  showMain: () => invoke(IPC.WINDOW_SHOW_MAIN),
  quit: () => invoke(IPC.APP_QUIT),
  forceRefresh: () => invoke(IPC.FORCE_REFRESH),
  setBoard: (index) => invoke(IPC.SET_BOARD, { index }),
  setVisibility: (state) => invoke(IPC.SET_VISIBILITY, state),
  getAlerts: () => invoke(IPC.ALERTS_GET),
  setAlerts: (store) => invoke(IPC.ALERTS_SET, store),
  getWatchlist: () => invoke(IPC.WATCHLIST_GET),
  setWatchlist: (items) => invoke(IPC.WATCHLIST_SET, items),
  copyText: (text) => invoke(IPC.CLIPBOARD_TEXT, text),
  copyImage: (dataUrl) => invoke(IPC.CLIPBOARD_IMAGE, dataUrl),
  savePng: (payload) => invoke(IPC.SAVE_PNG, payload),
  onMarketSnapshot: (listener) => subscribe(IPC.MARKET_SNAPSHOT, listener),
  onWindowState: (listener) => subscribe(IPC.WINDOW_STATE, listener),
  onSettingsChanged: (listener) => subscribe(IPC.SETTINGS_SET, listener),
  onAlertFired: (listener) => subscribe(IPC.ALERT_FIRED, listener)
};

contextBridge.exposeInMainWorld('zpw', api);
