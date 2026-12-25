(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const INDEX_KEYS = ['sox', 'ndx', 'ai', 'top10'];
  const PERIOD_KEYS = ['pre', 'regular', 'post', 'overnight', 'full'];
  const PERIOD_NAMES = {
    pre: '盘前',
    regular: '盘中',
    post: '盘后',
    overnight: '夜盘',
    full: '全天',
    closed: '休市'
  };
  const BOARD_META = {
    sox: { key: 'sox', short: 'SOX', title: 'SOX 费城半导体', name: '费城半导体指数' },
    ndx: { key: 'ndx', short: 'NDX', title: 'NDX 纳斯达克 100', name: '纳斯达克100指数' },
    ai: { key: 'ai', short: 'AI', title: 'AI 主线', name: 'AI主线指数' },
    top10: { key: 'top10', short: 'TOP15', title: '市值前十五', name: '全美股总市值前十五' }
  };
  const DEFAULT_API_BASE = 'https://limuxiu.xyz';
  const DEFAULT_SETTINGS = {
    apiBaseUrl: DEFAULT_API_BASE,
    defaultBoard: 'sox',
    colorConvention: 'us',
    closeToTray: true,
    alwaysOnTop: false,
    refreshRateMs: 1500,
    windowBounds: { width: 1520, height: 980 },
    miniMode: false
  };
  const POLL_LIVE_MS = 1500;
  const POLL_IDLE_MS = 10000;
  const POLL_HIDDEN_MS = 15000;
  const REQUEST_TIMEOUT_MS = 12000;
  const CHART_REFRESH_MS = 5000;
  const CLOSED_REPLAY_WARNING = '当前休市，展示最近交易日历史走势';
  const IPC = {
    API_DATA: 'api:data',
    API_INDEX_KLINE: 'api:index-kline',
    API_KLINE: 'api:kline',
    API_QUOTE: 'api:quote',
    API_META: 'api:meta',
    API_REFRESH: 'api:refresh',
    SETTINGS_GET: 'settings:get',
    SETTINGS_SET: 'settings:set',
    WINDOW_MINIMIZE: 'window:minimize',
    WINDOW_MAXIMIZE: 'window:maximize',
    WINDOW_CLOSE: 'window:close',
    WINDOW_ALWAYS_ON_TOP: 'window:always-on-top',
    WINDOW_TOGGLE_MINI: 'window:toggle-mini',
    WINDOW_SHOW_MAIN: 'window:show-main',
    WINDOW_STATE: 'window:state',
    APP_QUIT: 'app:quit',
    MARKET_SNAPSHOT: 'market:snapshot',
    FORCE_REFRESH: 'market:force-refresh',
    SET_BOARD: 'market:set-board',
    SET_VISIBILITY: 'market:set-visibility',
    ALERTS_GET: 'alerts:get',
    ALERTS_SET: 'alerts:set',
    ALERT_FIRED: 'alerts:fired',
    WATCHLIST_GET: 'watchlist:get',
    WATCHLIST_SET: 'watchlist:set',
    CLIPBOARD_TEXT: 'clipboard:text',
    CLIPBOARD_IMAGE: 'clipboard:image',
    SAVE_PNG: 'file:save-png'
  };
  const PRELOAD_API = [
    'getSettings',
    'setSettings',
    'fetchData',
    'fetchIndexKline',
    'fetchKline',
    'fetchQuote',
    'fetchMeta',
    'refresh',
    'windowMinimize',
    'windowMaximize',
    'windowClose',
    'setAlwaysOnTop',
    'toggleMini',
    'showMain',
    'quit',
    'forceRefresh',
    'setBoard',
    'setVisibility',
    'onMarketSnapshot',
    'onWindowState',
    'onSettingsChanged',
    'getAlerts',
    'setAlerts',
    'onAlertFired',
    'getWatchlist',
    'setWatchlist',
    'copyText',
    'copyImage',
    'savePng'
  ];
  return {
    INDEX_KEYS,
    PERIOD_KEYS,
    PERIOD_NAMES,
    BOARD_META,
    DEFAULT_API_BASE,
    DEFAULT_SETTINGS,
    POLL_LIVE_MS,
    POLL_IDLE_MS,
    POLL_HIDDEN_MS,
    REQUEST_TIMEOUT_MS,
    CHART_REFRESH_MS,
    CLOSED_REPLAY_WARNING,
    IPC,
    PRELOAD_API
  };
});
