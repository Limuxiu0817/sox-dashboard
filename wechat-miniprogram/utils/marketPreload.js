const { request } = require('./api');

const DATA_INDEXES = ['sox', 'ndx', 'ai', 'top10'];
const CHART_INDEXES = new Set(['sox', 'ndx', 'ai']);
const CORE_PERIODS = ['pre', 'regular', 'post', 'overnight', 'full'];
const MAX_CONCURRENCY = 2;

function getGlobalData() {
  const instance = getApp();
  if (!instance) return {};
  if (!instance.globalData) instance.globalData = {};
  return instance.globalData;
}

function createState() {
  return {
    marketData: {},
    indexCharts: {},
    klines: {},
    indexInflight: {},
    klineInflight: {},
    highQueue: [],
    normalQueue: [],
    seenTasks: {},
    activeTasks: 0,
    started: false,
    currentIndex: 'sox'
  };
}

function getState() {
  const globalData = getGlobalData();
  if (!globalData.marketPreload) globalData.marketPreload = createState();
  return globalData.marketPreload;
}

function indexChartKey(indexKey, period, days = 1) {
  return `${indexKey}:${period}:${days}`;
}

function klineKey(symbol, period) {
  return `${String(symbol || '').toUpperCase()}:${period}`;
}

function requestJson(path, timeout = 20000, structuredError = false) {
  const apiBase = getGlobalData().apiBase || '';
  return new Promise((resolve) => {
    request({
      url: `${apiBase}${path}`,
      timeout,
      success: (res) =>
        resolve(
          (res && res.data) ||
            (structuredError
              ? { ok: false, error: '指数分时读取失败，请稍后重试' }
              : null)
        ),
      fail: (err) => {
        if (!structuredError) {
          resolve(null);
          return;
        }
        const raw = String((err && err.errMsg) || '');
        resolve({
          ok: false,
          error: /timeout|timed out|超时/i.test(raw)
            ? '指数分时读取超时，请稍后重试'
            : '指数分时读取失败，请稍后重试'
        });
      }
    });
  });
}

function rememberMarketData(indexKey, data) {
  if (!indexKey || !data || !Array.isArray(data.stocks)) return;
  const state = getState();
  state.marketData[indexKey] = {
    data,
    timestamp: Date.now()
  };
}

function getCachedMarketData(indexKey) {
  return getState().marketData[indexKey] || null;
}

function getCachedStockSnapshot(symbol) {
  const normalized = String(symbol || '').toUpperCase();
  if (!normalized) return null;
  const state = getState();
  for (const indexKey of DATA_INDEXES) {
    const record = state.marketData[indexKey];
    const stock = record?.data?.stocks?.find((item) => item.symbol === normalized);
    if (stock) return stock;
  }
  return null;
}

function getCachedIndexChart(indexKey, period, days = 1) {
  return getState().indexCharts[indexChartKey(indexKey, period, days)] || null;
}

function invalidateSharedIndexCharts(indexKey) {
  const state = getState();
  const prefix = `${indexKey}:`;
  for (const key of Object.keys(state.indexCharts)) {
    if (key.startsWith(prefix)) delete state.indexCharts[key];
  }
}

function getCachedKline(symbol, period) {
  return getState().klines[klineKey(symbol, period)] || null;
}

function fetchSharedIndexChart(indexKey, period, days = 1, force = false) {
  const state = getState();
  const key = indexChartKey(indexKey, period, days);
  const cached = state.indexCharts[key];
  if (!force && cached?.data) return Promise.resolve(cached.data);
  if (state.indexInflight[key]) return state.indexInflight[key];
  const basePath = `/api/index-kline?index=${encodeURIComponent(
    indexKey
  )}&period=${encodeURIComponent(period)}&days=${encodeURIComponent(days)}`;
  const fastTimeout = Number(days) > 1 ? 15000 : 8000;
  const task = requestJson(`${basePath}&fast=1`, fastTimeout, true)
    .then((fastData) => {
      if (fastData?.ok && Array.isArray(fastData.rows) && fastData.rows.length) {
        return fastData;
      }
      return requestJson(`${basePath}&fast=0`, 25000, true).then((fallbackData) => {
        if (fallbackData?.ok) return fallbackData;
        return fastData || fallbackData;
      });
    })
    .then((data) => {
      if (data && data.ok) {
        state.indexCharts[key] = {
          data,
          timestamp: Date.now()
        };
      }
      return data;
    })
    .finally(() => {
      delete state.indexInflight[key];
    });
  state.indexInflight[key] = task;
  return task;
}

function fetchSharedKline(indexKey, symbol, period, force = false) {
  const normalized = String(symbol || '').toUpperCase();
  if (!normalized) return Promise.resolve(null);
  const state = getState();
  const key = klineKey(normalized, period);
  const cached = state.klines[key];
  if (!force && cached?.data) return Promise.resolve(cached.data);
  if (state.klineInflight[key]) return state.klineInflight[key];
  const task = requestJson(
    `/api/kline?index=${encodeURIComponent(indexKey || 'sox')}&symbol=${encodeURIComponent(
      normalized
    )}&period=${encodeURIComponent(period)}`,
    20000
  )
    .then((data) => {
      if (data && data.ok) {
        state.klines[key] = {
          data,
          timestamp: Date.now()
        };
      }
      return data;
    })
    .finally(() => {
      delete state.klineInflight[key];
    });
  state.klineInflight[key] = task;
  return task;
}

function takeTask(state) {
  return state.highQueue.shift() || state.normalQueue.shift() || null;
}

function runTask(task) {
  return Promise.resolve()
    .then(task.run)
    .then((result) => {
      if (result && (result.ok || result.error)) return result;
      return new Promise((resolve) => setTimeout(resolve, 600)).then(task.run);
    })
    .catch(() => new Promise((resolve) => setTimeout(resolve, 600)).then(task.run));
}

function pumpQueue() {
  const state = getState();
  while (state.activeTasks < MAX_CONCURRENCY) {
    const task = takeTask(state);
    if (!task) break;
    state.activeTasks += 1;
    runTask(task)
      .catch(() => null)
      .finally(() => {
        state.activeTasks -= 1;
        setTimeout(pumpQueue, 120);
      });
  }
}

function enqueue(task, highPriority = false) {
  const state = getState();
  if (!task || !task.key || state.seenTasks[task.key]) return;
  state.seenTasks[task.key] = true;
  if (highPriority) state.highQueue.push(task);
  else state.normalQueue.push(task);
  pumpQueue();
}

function orderedPeriods(session) {
  const first = CORE_PERIODS.includes(session) ? session : 'regular';
  return [first, ...CORE_PERIODS.filter((period) => period !== first)];
}

function enqueueIndexCharts(indexKey, data, highPriority) {
  if (!CHART_INDEXES.has(indexKey)) return;
  for (const period of orderedPeriods(data?.session)) {
    enqueue(
      {
        key: `chart:${indexChartKey(indexKey, period, 1)}`,
        run: () => fetchSharedIndexChart(indexKey, period, 1, false)
      },
      highPriority
    );
  }
}

function scheduleIndex(indexKey, data, currentIndex) {
  if (!data) return;
  enqueueIndexCharts(indexKey, data, true);
}

function queueDataLoad(indexKey, highPriority) {
  enqueue(
    {
      key: `data:${indexKey}`,
      run: () =>
        requestJson(`/api/data?index=${encodeURIComponent(indexKey)}`, 15000).then((data) => {
          if (data && data.ok) {
            rememberMarketData(indexKey, data);
            scheduleIndex(indexKey, data, indexKey === getState().currentIndex);
          }
          return data;
        })
    },
    highPriority
  );
}

function startBackgroundPreload(indexKey = 'sox', data = null) {
  const state = getState();
  if (data) rememberMarketData(indexKey, data);
  state.currentIndex = indexKey || state.currentIndex;
  if (state.started) return;
  state.started = true;

  const currentData = getCachedMarketData(state.currentIndex)?.data || data;
  if (currentData) {
    enqueueIndexCharts(state.currentIndex, currentData, true);
  } else {
    queueDataLoad(state.currentIndex, true);
  }
  for (const key of DATA_INDEXES) {
    if (key !== state.currentIndex && !getCachedMarketData(key)) {
      queueDataLoad(key, true);
    }
  }
}

module.exports = {
  fetchSharedIndexChart,
  fetchSharedKline,
  getCachedIndexChart,
  invalidateSharedIndexCharts,
  getCachedKline,
  getCachedMarketData,
  getCachedStockSnapshot,
  rememberMarketData,
  startBackgroundPreload
};
