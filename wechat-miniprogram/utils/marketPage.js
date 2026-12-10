const { request } = require('./api');
const {
  fetchSharedIndexChart,
  getCachedIndexChart,
  invalidateSharedIndexCharts,
  rememberMarketData,
  startBackgroundPreload
} = require('./marketPreload');

function getGlobalData() {
  const instance = getApp();
  if (!instance) return {};
  if (!instance.globalData) instance.globalData = {};
  return instance.globalData;
}

function shortRequestError(errMsg, fallback = '行情读取失败，请稍后重试') {
  const raw = String(errMsg || '').trim();
  if (!raw) return fallback;
  if (
    /FUNCTIONS_TIME_LIMIT|cloud\.callFunction|errCode|timeout|timed out|超时/i.test(
      raw
    )
  ) {
    return '指数分时读取超时，请稍后重试';
  }
  if (raw.length <= 48 && !/[{}\[\]\r\n]/.test(raw) && !/\b(?:Error|fail)\b/i.test(raw)) {
    return raw;
  }
  return fallback;
}

const PERIOD_TABS = [
  { key: 'pre', label: '盘前' },
  { key: 'regular', label: '盘中' },
  { key: 'post', label: '盘后' },
  { key: 'overnight', label: '夜盘' },
  { key: 'full', label: '全天' },
  { key: 'marketCap', label: '总市值' }
];

const PERIOD_LABELS = {
  pre: '盘前',
  regular: '盘中',
  post: '盘后',
  overnight: '夜盘',
  full: '全天',
  marketCap: '总市值'
};

const SESSION_PERIODS = ['pre', 'regular', 'post', 'overnight'];
const DAY_OPTIONS = [
  { key: '2', days: 2, label: '2日' },
  { key: '3', days: 3, label: '3日' },
  { key: '4', days: 4, label: '4日' },
  { key: '5', days: 5, label: '5日' },
  { key: '10', days: 10, label: '10日' }
];
const AI_SECTOR_COLORS = {
  compute: '#38bdf8',
  storage: '#f5b942',
  optical: '#a78bfa',
  infra: '#fb923c',
  models: '#f472b6'
};

function toFixed(value, digits = 2) {
  return Number.isFinite(value) ? Number(value).toFixed(digits) : '--';
}

function formatPct(value) {
  if (!Number.isFinite(value)) return '--';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function formatSigned(value) {
  if (!Number.isFinite(value)) return '--';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}`;
}

function formatCap(value) {
  if (!Number.isFinite(value)) return '--';
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}万亿`;
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
  return value.toFixed(0);
}

function colorOf(value) {
  if (!Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'positive' : 'negative';
}

function presentIndexChartData(data, days) {
  return {
    rows: data.rows || [],
    bounds: data.bounds || null,
    preClose: data.previousRegularClose ?? data.preClose,
    price: data.price,
    changePct: data.changePct,
    changeValue: data.changeValue,
    source: data.source || '',
    warning: data.warning || '',
    partial: Boolean(data.partial),
    tradingDay: data.tradingDay !== false,
    multiDay: Boolean(data.multiDay),
    days: Number(data.days) || days,
    week52High: data.week52High ?? null,
    week52Low: data.week52Low ?? null,
    aiSectorSeries: (data.aiSectorSeries || []).map((sector) => ({
      ...sector,
      color: AI_SECTOR_COLORS[sector.key] || '#94a3b8',
      changeText: Number.isFinite(sector.changePct) ? formatPct(sector.changePct) : '--',
      changeClass: Number.isFinite(sector.changePct) ? colorOf(sector.changePct) : 'flat'
    })),
    timestamp: Date.now()
  };
}

function marketCapClass(value) {
  if (!Number.isFinite(value)) return 'flat';
  if (value >= 5e12) return 'cap-ultra';
  if (value >= 3e12) return 'cap-large';
  if (value >= 2e12) return 'cap-medium';
  return 'cap-base';
}

function presentAiOverview(overview) {
  if (!overview || !Array.isArray(overview.sectors)) return null;
  return {
    ...overview,
    sectors: overview.sectors.map((sector) => ({
      ...sector,
      changeText: Number.isFinite(sector.changePct) ? formatPct(sector.changePct) : '暂无行情',
      changeClass: Number.isFinite(sector.changePct) ? colorOf(sector.changePct) : 'flat',
      levelText: Number.isFinite(sector.level) ? sector.level.toFixed(2) : '--',
      members: (sector.members || []).map((member) => ({
        ...member,
        changeText: Number.isFinite(member.changePct) ? formatPct(member.changePct) : '--',
        changeClass: Number.isFinite(member.changePct) ? colorOf(member.changePct) : 'flat'
      }))
    }))
  };
}

function parseTime(value) {
  const raw = String(value || '');
  if (!raw) return 0;
  if (/Z|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (match) {
    return Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5])
    );
  }
  const parsed = Date.parse(raw.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function mergeChartRows(previousRows, nextRows, bounds) {
  const byMinute = new Map();
  const consider = (row, overwrite) => {
    if (!row || !Number.isFinite(row.close) || !Number.isFinite(row.ts)) return;
    if (
      bounds &&
      Number.isFinite(bounds.start) &&
      Number.isFinite(bounds.end) &&
      (row.ts < bounds.start || row.ts > bounds.end)
    ) {
      return;
    }
    const key = Math.floor(row.ts / 60000);
    if (!overwrite && byMinute.has(key)) return;
    byMinute.set(key, { ...row, ts: row.ts });
  };
  (previousRows || []).forEach((row) => consider(row, false));
  (nextRows || []).forEach((row) => consider(row, true));
  return [...byMinute.values()].sort((a, b) => a.ts - b.ts);
}

function chartSeriesStartsLate(rows, bounds) {
  const real = (rows || []).filter(
    (row) => row && !row.syntheticBaseline && Number.isFinite(row.ts) && Number.isFinite(row.close)
  );
  if (!real.length || !bounds || !(bounds.end > bounds.start)) return false;
  return real[0].ts - bounds.start > (bounds.end - bounds.start) * 0.18;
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

function nthSundayUtc(year, monthIndex, nth, utcHour) {
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const firstSunday = 1 + ((7 - first.getUTCDay()) % 7);
  return Date.UTC(year, monthIndex, firstSunday + (nth - 1) * 7, utcHour);
}

function etOffsetHours(timestamp) {
  const year = new Date(timestamp).getUTCFullYear();
  const dstStart = nthSundayUtc(year, 2, 2, 7);
  const dstEnd = nthSundayUtc(year, 10, 1, 6);
  return timestamp >= dstStart && timestamp < dstEnd ? -4 : -5;
}

function formatEtClock(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--';
  const shifted = new Date(timestamp + etOffsetHours(timestamp) * 3600000);
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hour}:${minute}`;
}

function formatChartClock(timestamp, days = 1) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--';
  if (days <= 1) return formatEtClock(timestamp);
  const shifted = new Date(timestamp + etOffsetHours(timestamp) * 3600000);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${month}/${day} ${formatEtClock(timestamp)}`;
}

function getPixelRatio() {
  try {
    if (wx.getWindowInfo) return wx.getWindowInfo().pixelRatio || 1;
  } catch (err) {}
  try {
    return wx.getSystemInfoSync().pixelRatio || 1;
  } catch (err) {
    return 1;
  }
}

function createMarketPage(indexKey) {
  const top10Mode = indexKey === 'top10';
  const aiMode = indexKey === 'ai';
  return {
    data: {
      indexKey,
      top10Mode,
      aiMode,
      indexMultiDay: false,
      themeClass: 'theme-dark',
      themeIcon: '☀',
      refreshIconSrc: '/assets/refresh-white.png',
      repairIconSrc: '/assets/repair-white.svg',
      refreshing: false,
      repairing: false,
      headerKicker: top10Mode
        ? 'ZERO POINT WAVE · MARKET CAP'
        : aiMode
          ? 'ZERO POINT WAVE · AI MAINLINE'
          : 'ZERO POINT WAVE · DATA TRACE',
      indexTitle:
        indexKey === 'sox'
          ? '费城半导体指数'
          : indexKey === 'ndx'
            ? '纳斯达克100指数'
            : aiMode
              ? 'AI主线指数'
              : '全美股实时总市值前十五',
      listTitle: top10Mode ? '美股市值前十五' : aiMode ? 'AI板块与成分股' : '成分股排序',
      listSubtitle: top10Mode
        ? '按实时总市值从高到低'
        : aiMode
          ? '自建等权合成 · 基点 1000'
          : '盘中涨跌幅',
      source: '连接中',
      session: '--',
      sessionLabel: '--',
      etTime: '--',
      lastUpdatedHint: '等待数据',
      periodSort: top10Mode ? 'marketCap' : 'regular',
      periodLabel: top10Mode ? '总市值' : '盘中',
      sortAsc: false,
      loading: true,
      error: '',
      periodTabs: PERIOD_TABS,
      stocks: [],
      stockCount: 0,
      indexPrice: '--',
      indexChange: '--',
      indexChangeValue: '--',
      indexColor: 'flat',
      indexSource: '',
      indexChartRows: [],
      aiSectorSeries: [],
      indexDays: 2,
      dayOptions: DAY_OPTIONS,
      activeTabKey: 'regular',
      indexChartLoading: true,
      indexChartError: '',
      chartNotice: '',
      chartHighValue: '--',
      chartLowValue: '--',
      chartPreCloseValue: '--',
      chartAmplitudeValue: '--',
      chartYearHighValue: '--',
      chartYearLowValue: '--',
      panelPriceValue: '--',
      chartStartLabel: '--:--',
      chartEndLabel: '--:--',
      chartEndCaption: '时段结束',
      aiSectorOverview: null
    },

    applyTheme(theme, callback) {
      const light = theme === 'light';
      getGlobalData().theme = light ? 'light' : 'dark';
      this.setData({
        themeClass: light ? 'theme-light' : 'theme-dark',
        themeIcon: light ? '☾' : '☀',
        refreshIconSrc: light ? '/assets/refresh-dark.png' : '/assets/refresh-white.png',
        repairIconSrc: light ? '/assets/repair-dark.svg' : '/assets/repair-white.svg'
      }, () => {
        this.updateTabBar(light);
        if (callback) callback();
      });
      wx.setNavigationBarColor({
        frontColor: light ? '#000000' : '#ffffff',
        backgroundColor: light ? '#f4f6f8' : '#0f1115',
        animation: { duration: 180, timingFunc: 'easeIn' },
        fail: () => {}
      });
    },

    updateTabBar(light = this.data.themeClass === 'theme-light') {
      if (typeof this.getTabBar !== 'function') return;
      const tabBar = this.getTabBar();
      if (!tabBar) return;
      const selected =
        this.data.indexKey === 'top10'
          ? 2
          : this.data.indexKey === 'ai'
            ? 3
            : this.data.indexKey === 'ndx'
              ? 1
              : 0;
      tabBar.setData({
        selected,
        themeClass: light ? 'theme-light' : 'theme-dark'
      });
    },

    toggleTheme() {
      const next = this.data.themeClass === 'theme-light' ? 'dark' : 'light';
      wx.setStorageSync('zero-point-wave-theme', next);
      this.applyTheme(next, () => {
        if (!top10Mode && this.data.indexChartRows.length) {
          this.drawIndexChart(this.data.indexChartRows);
        }
      });
    },

    refreshPage() {
      if (this.data.refreshing) return;
      this.setData({ refreshing: true });
      const work = top10Mode
        ? this.loadData()
        : Promise.all([this.loadData(), this.loadIndexChart(true, true)]);
      const safety = setTimeout(() => this.setData({ refreshing: false }), 11000);
      work.finally(() => {
        clearTimeout(safety);
        this.setData({ refreshing: false });
      });
    },

    repairMarket() {
      if (top10Mode || this.data.repairing) return;
      const period = this.data.indexMultiDay
        ? 'full'
        : this.data.periodSort === 'marketCap'
          ? 'full'
          : this.data.periodSort;
      this.indexChartCache = {};
      invalidateSharedIndexCharts(this.data.indexKey);
      this.setData({ repairing: true, sortAsc: false });
      const repairRequest = new Promise((resolve) => {
        request({
          url: `${getGlobalData().apiBase}/api/index-repair?index=${this.data.indexKey}&period=${period}`,
          timeout: 6000,
          success: () => resolve(),
          fail: () => resolve()
        });
      });
      const repairDeadline = new Promise((resolve) => setTimeout(resolve, 6000));
      const safety = setTimeout(() => this.setData({ repairing: false }), 12000);
      Promise.all([
        Promise.race([repairRequest, repairDeadline]),
        this.loadData(),
        this.loadIndexChart(true, true)
      ]).finally(() => {
        clearTimeout(safety);
        this.setData(
          {
            sortAsc: false,
            repairing: false
          },
          () => this.refreshPresentation()
        );
      });
    },

    onLoad() {
      const savedTheme = wx.getStorageSync('zero-point-wave-theme');
      const savedDays = Number(wx.getStorageSync('zero-point-wave-index-days') || 2);
      const savedMultiDay = wx.getStorageSync('zero-point-wave-index-multi-day') === true;
      if (savedDays >= 2 && savedDays <= 10) {
        this.setData({
          indexDays: savedDays,
          indexMultiDay: savedMultiDay,
          periodTabs: savedMultiDay ? DAY_OPTIONS : PERIOD_TABS,
          activeTabKey: savedMultiDay ? String(savedDays) : this.data.periodSort
        });
        getGlobalData().indexDays = savedDays;
        getGlobalData().indexMultiDay = savedMultiDay;
      }
      this.applyTheme(savedTheme === 'light' ? 'light' : 'dark');
      if (top10Mode) {
        this.periodInitialized = true;
        this.indexChartCache = {};
        this.indexRequestSeq = 0;
        this.chartTick = 0;
        return;
      }
      // 页面首次进入时先交给服务端 session 决定时段，避免沿用上次页面的旧时段。
      this.periodInitialized = false;
      this.indexChartCache = {};
      this.indexRequestSeq = 0;
      this.chartTick = 0;
    },

    onShow() {
      const savedTheme = wx.getStorageSync('zero-point-wave-theme');
      const theme = savedTheme === 'light' ? 'light' : 'dark';
      if (theme !== getGlobalData().theme ||
          (theme === 'light') !== (this.data.themeClass === 'theme-light')) {
        this.applyTheme(theme);
      } else {
        this.updateTabBar(theme === 'light');
      }
      const savedDays = Number(wx.getStorageSync('zero-point-wave-index-days') || 2);
      const savedMultiDay = wx.getStorageSync('zero-point-wave-index-multi-day') === true;
      if (
        !top10Mode &&
        savedDays >= 2 &&
        savedDays <= 10 &&
        (savedDays !== this.data.indexDays || savedMultiDay !== this.data.indexMultiDay)
      ) {
        this.setData({
          indexDays: savedDays,
          indexMultiDay: savedMultiDay,
          periodTabs: savedMultiDay ? DAY_OPTIONS : PERIOD_TABS,
          activeTabKey: savedMultiDay ? String(savedDays) : this.data.periodSort
        });
        this.indexChartCache = {};
      }
      if (!this.pageHasShown) {
        this.pageHasShown = true;
        this.loadData();
        this.startTimer();
        return;
      }
      if (Date.now() - (this.lastDataLoad || 0) > 1000) {
        this.loadData(true);
      }
      if (!top10Mode) this.loadIndexChart(true);
      this.startTimer();
    },

    onHide() {
      this.stopTimer();
    },

    onUnload() {
      this.stopTimer();
    },

    onPullDownRefresh() {
      Promise.all([this.loadData(), this.loadIndexChart(true, true)]).finally(() => {
        wx.stopPullDownRefresh();
      });
    },

    startTimer() {
      this.stopTimer();
      this.timer = setInterval(() => {
        this.loadData(true);
        this.chartTick = (this.chartTick || 0) + 1;
        if (!top10Mode && this.chartTick % 5 === 0) this.loadIndexChart(true);
      }, getGlobalData().refreshInterval || 1000);
    },

    stopTimer() {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    },

    loadData(silent = false) {
      if (!silent) this.setData({ loading: true, error: '' });
      return new Promise((resolve) => {
        request({
          url: `${getGlobalData().apiBase}/api/data?index=${this.data.indexKey}`,
          timeout: 8000,
          success: (res) => {
            const data = res.data || {};
            if (data.ok === false && data.error) {
              this.setData({
                error: shortRequestError(data.error),
                loading: false
              });
              resolve();
              return;
            }
            this.rawStocks = data.stocks || [];
            this.aiSectorsByPeriod = data.aiSectors || {};
            const actualPeriod = SESSION_PERIODS.indexOf(data.session) >= 0 ? data.session : 'full';
            let presentationPeriod = top10Mode ? 'marketCap' : this.data.periodSort;
            if (top10Mode) {
              this.setData({
                periodSort: 'marketCap',
                periodLabel: '总市值',
                sortAsc: false
              });
            } else if (!this.periodInitialized) {
              const initialPeriod = PERIOD_LABELS[actualPeriod] ? actualPeriod : 'regular';
              presentationPeriod = initialPeriod;
              this.periodInitialized = true;
              getGlobalData().marketPeriod = initialPeriod;
              this.setData({
                periodSort: initialPeriod,
                periodLabel: PERIOD_LABELS[initialPeriod],
                activeTabKey: initialPeriod
              });
            }
            const presentedStocks = this.rawStocks.map((stock) =>
              this.presentStock(stock, presentationPeriod)
            );
            const refreshSeconds = Math.max(
              1,
              Math.round((getGlobalData().refreshInterval || 1000) / 1000)
            );
            this.sessionKey = data.session || '';
            this.lastDataLoad = Date.now();
            this.setData(
              {
                source: data.source || '富途 OpenD',
                session: data.session || 'closed',
                sessionLabel: data.sessionLabel || '--',
                etTime: data.etTime || '--',
                lastUpdatedHint: data.lastUpdated ? `${refreshSeconds} 秒刷新` : '等待数据',
                indexTitle:
                  data.indexTitle ||
                  (this.data.indexKey === 'sox'
                    ? '费城半导体指数'
                    : this.data.indexKey === 'ndx'
                      ? '纳斯达克100指数'
                      : this.data.indexKey === 'ai'
                        ? 'AI主线指数'
                        : '全美股实时总市值前十五'),
                listSubtitle: top10Mode
                  ? '按实时总市值从高到低'
                  : aiMode
                    ? '自建等权合成 · 基点 1000 · 板块等权'
                    : `${PERIOD_LABELS[presentationPeriod] || '--'}涨跌幅`,
                aiSectorOverview: aiMode
                  ? presentAiOverview(this.aiSectorsByPeriod[presentationPeriod])
                  : null,
                stockCount: this.rawStocks.length,
                stocks: this.sortStocks(presentedStocks, presentationPeriod),
                error: data.error ? shortRequestError(data.error) : '',
                loading: false
              },
              () => {
                if (!top10Mode && !this.chartStarted) {
                  this.chartStarted = true;
                  this.loadIndexChart(true);
                }
              }
            );
            rememberMarketData(this.data.indexKey, data);
            startBackgroundPreload(this.data.indexKey, data);
            try {
              wx.setStorageSync('currentSession', data.session || '');
            } catch (err) {}
            resolve();
          },
          fail: (err) => {
            this.setData({
              error: shortRequestError(err && err.errMsg),
              loading: false
            });
            resolve();
          }
        });
      });
    },

    loadIndexChart(silent = false, force = false) {
      if (top10Mode) return Promise.resolve();
      return new Promise((resolve) => {
        const period = this.data.indexMultiDay
          ? 'full'
          : this.data.periodSort === 'marketCap'
            ? 'full'
            : this.data.periodSort;
        const days = this.data.indexMultiDay ? this.data.indexDays || 2 : 1;
        const key = `${this.data.indexKey}:${period}:${days}`;
        const sharedRecord = getCachedIndexChart(this.data.indexKey, period, days);
        let cached = this.indexChartCache && this.indexChartCache[key];
        if (!cached && sharedRecord?.data) {
          cached = presentIndexChartData(sharedRecord.data, days);
          this.indexChartCache[key] = cached;
        }
        const ttl =
          cached?.partial || chartSeriesStartsLate(cached?.rows, cached?.bounds) ? 4000 : period === this.data.session ? 7000 : 60000;
        const sharedFresh =
          sharedRecord &&
          Array.isArray(sharedRecord.data?.rows) &&
          sharedRecord.data.rows.length > 0 &&
          Date.now() - (sharedRecord.timestamp || 0) < ttl;
        if (cached && cached.rows && cached.rows.length) {
          this.applyIndexChart(cached);
          if (!force && Date.now() - (cached.timestamp || 0) < ttl) {
            resolve();
            return;
          }
        } else if (!silent) {
          this.setData({ indexChartLoading: true, indexChartError: '' });
        }
        const requestId = ++this.indexRequestSeq;
        const mustRefresh = force || !sharedFresh;
        fetchSharedIndexChart(
          this.data.indexKey,
          period,
          days,
          mustRefresh
        ).then((data) => {
          if (requestId !== this.indexRequestSeq) {
            resolve();
            return;
          }
          if (!data || !data.ok) {
            if (cached && cached.rows && cached.rows.length) {
              this.applyIndexChart({ ...cached, partial: true });
            } else if (!silent) {
              this.setData({ indexChartLoading: true, indexChartError: '' });
            }
            resolve();
            return;
          }
          const payload = presentIndexChartData(data, days);
          const sameSession = !payload.multiDay;
          if (cached && cached.rows && cached.rows.length) {
            payload.rows = sameSession
              ? mergeChartRows(cached.rows, payload.rows, payload.bounds)
              : cached.rows.length > payload.rows.length
                ? mergeChartRows(cached.rows, payload.rows, payload.bounds)
                : payload.rows;
            if (!payload.rows.length) {
              const previousWindow = cached.bounds;
              const nextWindow = payload.bounds;
              const sameWindow =
                !nextWindow ||
                (previousWindow &&
                  previousWindow.start === nextWindow.start &&
                  previousWindow.end === nextWindow.end);
              if (sameWindow) payload.rows = cached.rows;
            }
          }
          payload.partial = payload.multiDay
            ? Boolean(data.partial)
            : Boolean(data.partial) ||
              chartSeriesStartsLate(payload.rows, payload.bounds);
          this.indexChartCache[key] = payload;
          this.applyIndexChart(payload);
          resolve();
        });
      });
    },

    applyIndexChart(payload) {
      const rows = payload.rows || [];
      const bounds = payload.bounds || null;
      const last = rows[rows.length - 1] || {};
      const preClose = Number.isFinite(payload.preClose) ? payload.preClose : null;
      const price = Number.isFinite(payload.price) ? payload.price : last.close;
      const changePct =
        Number.isFinite(payload.changePct) && payload.changePct !== null
          ? payload.changePct
          : preClose && Number.isFinite(price)
            ? ((price - preClose) / preClose) * 100
            : null;
      const changeValue =
        Number.isFinite(payload.changeValue) && payload.changeValue !== null
          ? payload.changeValue
          : preClose && Number.isFinite(price)
            ? price - preClose
            : null;
      const startLabel =
        bounds && Number.isFinite(bounds.start)
          ? formatChartClock(bounds.start, payload.days || this.data.indexDays)
          : '--:--';
      const endLabel =
        bounds && Number.isFinite(bounds.end)
          ? formatChartClock(bounds.end, payload.days || this.data.indexDays)
          : '--:--';
      const chartValues = rows.map((row) => row.close).filter(Number.isFinite);
      const chartHighValue = chartValues.length ? Math.max(...chartValues) : null;
      const chartLowValue = chartValues.length ? Math.min(...chartValues) : null;
      const chartAmplitude =
        Number.isFinite(chartHighValue) &&
        Number.isFinite(chartLowValue) &&
        Number.isFinite(preClose) &&
        preClose !== 0
          ? ((chartHighValue - chartLowValue) / preClose) * 100
          : null;
      this.chartBounds = bounds;
      this.chartPreClose = preClose;
      this.setData(
        {
          indexPrice: toFixed(price),
          indexChange: formatPct(changePct),
          indexChangeValue: formatSigned(changeValue),
          indexColor: colorOf(changePct),
          indexSource: payload.source || '指数分时',
          indexChartRows: rows,
          aiSectorSeries: aiMode ? payload.aiSectorSeries || [] : [],
          indexChartLoading: !rows.length && Boolean(payload.partial),
          indexChartError:
            rows.length || payload.partial ? '' : payload.warning || '该时段暂无指数分时数据',
          chartNotice: payload.warning || '',
          chartHighValue: Number.isFinite(chartHighValue) ? chartHighValue.toFixed(2) : '--',
          chartLowValue: Number.isFinite(chartLowValue) ? chartLowValue.toFixed(2) : '--',
          chartPreCloseValue: Number.isFinite(preClose) ? toFixed(preClose) : '--',
          chartAmplitudeValue: Number.isFinite(chartAmplitude)
            ? `${chartAmplitude.toFixed(2)}%`
            : '--',
          chartYearHighValue: Number.isFinite(payload.week52High)
            ? toFixed(payload.week52High)
            : '--',
          chartYearLowValue: Number.isFinite(payload.week52Low)
            ? toFixed(payload.week52Low)
            : '--',
          panelPriceValue: Number.isFinite(price) ? toFixed(price) : '--',
          chartStartLabel: startLabel,
          chartEndLabel: endLabel,
          chartEndCaption: '时段结束'
        },
        () => this.drawIndexChart(rows)
      );
    },

    drawIndexChart(rows) {
      const chartRows = Array.isArray(rows) ? rows : [];
      setTimeout(() => {
        wx.createSelectorQuery()
          .in(this)
          .select('#indexChart')
          .fields({ node: true, size: true })
          .exec((res) => {
            const info = res && res[0];
            if (!info || !info.node || !info.width) return;
            const canvas = info.node;
            const width = info.width;
            const height = info.height;
            const dpr = getPixelRatio();
            canvas.width = width * dpr;
            canvas.height = height * dpr;
            const ctx = canvas.getContext('2d');
            ctx.scale(dpr, dpr);
            this.paintIndexChart(ctx, width, height, chartRows);
          });
      }, 60);
    },

    paintIndexChart(ctx, width, height, rows) {
      ctx.clearRect(0, 0, width, height);
      const light = this.data.themeClass === 'theme-light';
      const gridColor = light ? '#e2e8ee' : '#2a2d35';
      const textColor = light ? '#647282' : '#8d96a4';
      const preCloseColor = light ? '#98a4b0' : '#6b6f78';
      const markerStroke = light ? '#ffffff' : '#1a1d24';
      const values = (rows || []).map((row) => row.close).filter(Number.isFinite);
      const sectorSeries = aiMode
        ? (this.data.aiSectorSeries || [])
            .map((sector) => ({
              ...sector,
              rows: (sector.rows || []).filter(
                (row) => Number.isFinite(row.close) && Number.isFinite(row.ts)
              )
            }))
            .filter((sector) => sector.rows.length)
        : [];
      if (!values.length) {
        ctx.fillStyle = textColor;
        ctx.font = '12px sans-serif';
        ctx.fillText('暂无指数分时数据', 18, height / 2);
        return;
      }
      const rawTimes = rows.map((row) => (Number.isFinite(row.ts) ? row.ts : parseTime(row.time)));
      const bounds = this.chartBounds;
      let start = bounds && Number.isFinite(bounds.start) ? bounds.start : rawTimes[0];
      let end =
        bounds && Number.isFinite(bounds.end) ? bounds.end : rawTimes[rawTimes.length - 1];
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        start = rawTimes[0] || Date.now();
        end = rawTimes[rawTimes.length - 1] || start + 3600000;
      }
      if (end <= start) end = start + 3600000;
      const preClose = Number.isFinite(this.chartPreClose) ? this.chartPreClose : null;
      const sectorValues = sectorSeries.flatMap((sector) =>
        sector.rows.map((row) => row.close)
      );
        const dataValues = [...values, ...sectorValues].filter(Number.isFinite);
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
      const pad = { left: 48, right: 14, top: 18, bottom: 30 };
      const chartW = width - pad.left - pad.right;
      const chartH = height - pad.top - pad.bottom;
      const equalDayRanges = [];
      if (this.data.indexMultiDay) {
        const rangeMap = new Map();
        for (const row of rows) {
          const key = row.dayKey || '';
          if (!key) continue;
          const dayRange = rangeMap.get(key) || { key, start: row.ts, end: row.ts };
          dayRange.start = Math.min(dayRange.start, row.ts);
          dayRange.end = Math.max(dayRange.end, row.ts);
          rangeMap.set(key, dayRange);
        }
        equalDayRanges.push(
          ...[...rangeMap.values()]
            .sort((a, b) => a.start - b.start)
            .map((dayRange, index) => ({ ...dayRange, index }))
        );
      }
      const xAt = (time) => {
        if (equalDayRanges.length > 1) {
          const dayRange =
            equalDayRanges.find((item) => time >= item.start && time <= item.end) ||
            (time < equalDayRanges[0].start
              ? equalDayRanges[0]
              : equalDayRanges[equalDayRanges.length - 1]);
          const localSpan = dayRange.end - dayRange.start || 1;
          const localRatio = Math.min(
            1,
            Math.max(0, (time - dayRange.start) / localSpan)
          );
          return (
            pad.left +
            ((dayRange.index + localRatio) / equalDayRanges.length) * chartW
          );
        }
        return pad.left + Math.min(1, Math.max(0, (time - start) / (end - start))) * chartW;
      };
      const yAt = (value) => pad.top + ((max - value) / range) * chartH;
      const lineColor =
        Number.isFinite(preClose) && values[values.length - 1] < preClose
          ? '#f53f3f'
          : '#00b42a';

      ctx.font = '10px sans-serif';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i += 1) {
        const y = pad.top + (i / 4) * chartH;
        const value = max - (i / 4) * range;
        ctx.strokeStyle = gridColor;
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(width - pad.right, y);
        ctx.stroke();
        ctx.fillStyle = textColor;
        ctx.fillText(value.toFixed(2), 3, y + 4);
      }

      if (this.data.indexMultiDay) {
        const dayDividerColor = light ? '#8190a0' : '#b8c3d1';
        const seenDays = new Set();
        const dayStarts = [];
        for (const row of rows) {
          const day = row.dayKey || '';
          if (!day || seenDays.has(day)) continue;
          seenDays.add(day);
          dayStarts.push(row.ts);
        }
        for (const timestamp of dayStarts.slice(1)) {
          ctx.save();
          ctx.globalAlpha = 0.72;
          ctx.strokeStyle = dayDividerColor;
          ctx.lineWidth = 0.9;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(xAt(timestamp), pad.top);
          ctx.lineTo(xAt(timestamp), height - pad.bottom);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (Number.isFinite(preClose)) {
        const baselineY = yAt(preClose);
        if (baselineY >= pad.top && baselineY <= height - pad.bottom) {
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = preCloseColor;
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
          const time = Number.isFinite(row.ts) ? row.ts : parseTime(row.time);
          const x = xAt(time);
          const y = yAt(row.close);
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
      };

      for (const segment of splitRowsByDay(rows)) {
        if (segment.length <= 1) continue;
        const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
        gradient.addColorStop(0, `${lineColor}38`);
        gradient.addColorStop(1, `${lineColor}00`);
        traceRows(segment);
        ctx.lineTo(xAt(segment[segment.length - 1].ts), height - pad.bottom);
        ctx.lineTo(xAt(segment[0].ts), height - pad.bottom);
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();
        traceRows(segment);
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 1.45;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      for (const sector of sectorSeries) {
        ctx.save();
        ctx.globalAlpha = 0.94;
        ctx.strokeStyle = sector.color || AI_SECTOR_COLORS[sector.key] || '#94a3b8';
        ctx.lineWidth = 1.1;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        for (const segment of splitRowsByDay(sector.rows)) {
          if (segment.length > 1) {
            traceRows(segment);
            ctx.strokeStyle = sector.color || AI_SECTOR_COLORS[sector.key] || '#94a3b8';
            ctx.stroke();
          } else {
            const row = segment[0];
            ctx.beginPath();
            ctx.arc(xAt(row.ts), yAt(row.close), 2, 0, Math.PI * 2);
            ctx.fillStyle = sector.color || AI_SECTOR_COLORS[sector.key] || '#94a3b8';
            ctx.fill();
          }
        }
        ctx.restore();
      }

      const lastIndex = rows.length - 1;
      const lastX = xAt(rawTimes[lastIndex]);
      const lastY = yAt(rows[lastIndex].close);
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3.0, 0, Math.PI * 2);
      ctx.fillStyle = lineColor;
      ctx.fill();

      const maximum = Math.max(...values);
      const minimum = Math.min(...values);
      const maxIndex = values.indexOf(maximum);
      const minIndex = values.indexOf(minimum);
      const marker = (index, value, markerColor) => {
        const x = xAt(rawTimes[index]);
        const y = yAt(value);
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = markerColor;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = markerStroke;
        ctx.stroke();
      };
      marker(maxIndex, maximum, '#ffbf4a');
      if (minIndex !== maxIndex || maximum !== minimum) {
        marker(minIndex, minimum, '#ffbf4a');
      }

      ctx.fillStyle = textColor;
      ctx.textAlign = 'left';
      ctx.fillText(
        formatChartClock(start, this.data.indexDays),
        pad.left,
        height - 8
      );
      ctx.textAlign = 'right';
      ctx.fillText(
        formatChartClock(end, this.data.indexDays),
        width - pad.right,
        height - 8
      );
      ctx.textAlign = 'left';
    },

    presentStock(stock, periodOverride) {
      const period = top10Mode ? 'marketCap' : periodOverride || this.data.periodSort;
      const value = period === 'marketCap' ? null : stock[period] || {};
      const fallbackPrice = stock.full && Number.isFinite(stock.full.price) ? stock.full.price : null;
      const periodPrice = value && Number.isFinite(value.price) ? value.price : fallbackPrice;
      const displayPrice = period === 'marketCap' ? fallbackPrice : periodPrice;
      const changePct = value && Number.isFinite(value.changePct) ? value.changePct : null;
      const liveValue = stock.full || value || {};
      const livePrice = Number.isFinite(liveValue.price) ? liveValue.price : displayPrice;
      const liveChangePct = Number.isFinite(liveValue.changePct) ? liveValue.changePct : changePct;
      return {
        ...stock,
        color: period === 'marketCap' ? marketCapClass(stock.marketCap) : colorOf(changePct),
        liveColor: colorOf(liveChangePct),
        displayValue:
          period === 'marketCap' ? formatCap(stock.marketCap) : formatPct(changePct),
        livePrice: toFixed(livePrice)
      };
    },

    sortStocks(stocks, periodOverride) {
      const key = top10Mode ? 'marketCap' : periodOverride || this.data.periodSort;
      const asc = top10Mode ? false : this.data.sortAsc;
      return stocks.sort((a, b) => {
        const av = key === 'marketCap' ? a.marketCap : a[key] && a[key].changePct;
        const bv = key === 'marketCap' ? b.marketCap : b[key] && b[key].changePct;
        const aOk = Number.isFinite(av);
        const bOk = Number.isFinite(bv);
        if (!aOk && !bOk) return 0;
        if (!aOk) return 1;
        if (!bOk) return -1;
        return asc ? av - bv : bv - av;
      });
    },

    refreshPresentation(periodOverride) {
      const period = top10Mode ? 'marketCap' : periodOverride || this.data.periodSort;
      const stocks = (this.rawStocks || []).map((stock) => this.presentStock(stock, period));
      this.setData({ stocks: this.sortStocks(stocks, period) });
    },

    changeSort(e) {
      if (top10Mode) return;
      const key = e.currentTarget.dataset.key;
      if (this.data.indexMultiDay) {
        const option = DAY_OPTIONS.find((item) => item.key === String(key));
        if (!option || option.days === this.data.indexDays) return;
        wx.setStorageSync('zero-point-wave-index-days', option.days);
        this.indexChartCache = {};
        this.setData(
          {
            indexDays: option.days,
            activeTabKey: option.key
          },
          () => this.loadIndexChart(true)
        );
        return;
      }
      if (!PERIOD_LABELS[key]) return;
      const same = key === this.data.periodSort;
      const nextAsc = same ? !this.data.sortAsc : false;
      this.periodInitialized = true;
      getGlobalData().marketPeriod = key;
      this.setData(
        {
          periodSort: key,
          periodLabel: PERIOD_LABELS[key],
          activeTabKey: key,
          sortAsc: nextAsc,
          listSubtitle:
            key === 'marketCap'
              ? '按实时总市值从高到低'
              : aiMode
                ? `自建等权 · ${PERIOD_LABELS[key]}涨跌幅`
                : `${PERIOD_LABELS[key]}涨跌幅`,
          aiSectorOverview: aiMode
            ? presentAiOverview(
                (this.aiSectorsByPeriod || {})[key === 'marketCap' ? 'full' : key]
              )
            : null
        },
        () => {
          this.refreshPresentation();
          if (!same) this.loadIndexChart(true);
        }
      );
    },

    changeMode() {
      if (top10Mode) return;
      const nextMultiDay = !this.data.indexMultiDay;
      wx.setStorageSync('zero-point-wave-index-multi-day', nextMultiDay);
      wx.setStorageSync('zero-point-wave-index-days', this.data.indexDays || 2);
      this.indexChartCache = {};
      this.setData(
        {
          indexMultiDay: nextMultiDay,
          periodTabs: nextMultiDay ? DAY_OPTIONS : PERIOD_TABS,
          activeTabKey: nextMultiDay
            ? String(this.data.indexDays || 2)
            : this.data.periodSort
        },
        () => this.loadIndexChart(true)
      );
    },

    openDetail(e) {
      wx.navigateTo({
        url: `/pages/detail/index?symbol=${encodeURIComponent(
          e.currentTarget.dataset.symbol
        )}&index=${this.data.indexKey}`
      });
    }
  };
}

module.exports = createMarketPage;
