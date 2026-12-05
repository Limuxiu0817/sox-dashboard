const { request } = require('../../utils/api');
const {
  fetchSharedKline,
  getCachedKline,
  getCachedStockSnapshot
} = require('../../utils/marketPreload');

function getGlobalData() {
  const instance = getApp();
  if (!instance) return {};
  if (!instance.globalData) instance.globalData = {};
  return instance.globalData;
}

const PERIODS = [
  { key: 'pre', label: '盘前' },
  { key: 'regular', label: '盘中' },
  { key: 'post', label: '盘后' },
  { key: 'overnight', label: '夜盘' },
  { key: 'full', label: '全天' }
];

function colorOf(value) {
  if (!Number.isFinite(value) || value === 0) return 'flat';
  return value > 0 ? 'positive' : 'negative';
}

function pct(value) {
  if (!Number.isFinite(value)) return '--';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function signed(value) {
  if (!Number.isFinite(value)) return '--';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}`;
}

function price(value) {
  return Number.isFinite(value) ? Number(value).toFixed(2) : '--';
}

function marketCap(value) {
  if (!Number.isFinite(value) || value <= 0) return '--';
  if (value >= 1e12) return `${(value / 1e12).toFixed(2)}万亿`;
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
  return value.toFixed(0);
}

function compareColor(value, prevClose) {
  const current = Number(value);
  const previous = Number(prevClose);
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return 'flat';
  if (current === previous) return 'flat';
  return current > previous ? 'positive' : 'negative';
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

function formatClock(timestamp, market = 'US') {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--';
  const offset = market === 'HK' ? 8 : etOffsetHours(timestamp);
  const d = new Date(timestamp + offset * 3600000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(
    2,
    '0'
  )}`;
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

function buildVwap(rows) {
  let amount = 0;
  let volume = 0;
  return rows.map((row) => {
    const close = Number(row.close);
    const high = Number.isFinite(Number(row.high)) ? Number(row.high) : close;
    const low = Number.isFinite(Number(row.low)) ? Number(row.low) : close;
    const currentVolume = Number(row.volume);
    if (Number.isFinite(close) && Number.isFinite(currentVolume) && currentVolume > 0) {
      amount += ((high + low + close) / 3) * currentVolume;
      volume += currentVolume;
    }
    return volume > 0 ? amount / volume : close;
  });
}

Page({
  data: {
    symbol: '',
    name: '',
    index: 'sox',
    stockMarket: 'US',
    period: 'pre',
    periods: PERIODS,
    rows: [],
    loading: true,
    error: '',
    displayPrice: '--',
    displayChange: '--',
    displayChangeValue: '--',
    color: 'flat',
    priceColor: 'flat',
    startPrice: '--',
    endPrice: '--',
    startPriceColor: 'flat',
    endPriceColor: 'flat',
    high: '--',
    low: '--',
    prevClose: '--',
    marketCap: '--',
    vwap: '--',
    periodHighValue: '--',
    periodLowValue: '--',
    periodHighColor: 'flat',
    periodLowColor: 'flat',
    isLivePeriod: false,
    themeClass: 'theme-dark'
  },

  applyThemeFromStorage() {
    const light = wx.getStorageSync('zero-point-wave-theme') === 'light';
    const themeClass = light ? 'theme-light' : 'theme-dark';
    getGlobalData().theme = light ? 'light' : 'dark';
    wx.setNavigationBarColor({
      frontColor: light ? '#000000' : '#ffffff',
      backgroundColor: light ? '#f4f6f8' : '#0f1115',
      animation: { duration: 180, timingFunc: 'easeIn' },
      fail: () => {}
    });
    if (this.data.themeClass !== themeClass) {
      this.setData({ themeClass }, () => {
        if (this.data.rows.length) this.drawChart();
      });
    }
  },

  onLoad(options) {
    const session = wx.getStorageSync('currentSession') || '';
    const period = PERIODS.some((item) => item.key === session) ? session : 'pre';
    this.sessionKey = session;
    this.quoteRequestSeq = 0;
    this.klineRequestSeq = 0;
    this.setData({
      symbol: decodeURIComponent(options.symbol || ''),
      name: decodeURIComponent(options.symbol || ''),
      index: options.index || 'sox',
      period
    }, () => {
      const snapshot = getCachedStockSnapshot(this.data.symbol);
      if (snapshot) this.applyQuote(snapshot);
      this.applyThemeFromStorage();
      this.loadAll();
    });
  },

  onShow() {
    this.applyThemeFromStorage();
    if (!this.pageLoaded) {
      this.pageLoaded = true;
      return;
    }
    this.refreshLive();
    this.startTimer();
  },

  onHide() {
    this.stopTimer();
  },

  onUnload() {
    this.stopTimer();
    if (this.quoteRequest) this.quoteRequest.abort();
  },

  onPullDownRefresh() {
    Promise.all([this.loadQuote(), this.loadKline(false, true)]).finally(() =>
      wx.stopPullDownRefresh()
    );
  },

  startTimer() {
    this.stopTimer();
    const interval = Math.max(1000, getGlobalData().refreshInterval || 1000);
    this.timer = setInterval(() => this.refreshLive(), interval);
  },

  stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  refreshLive() {
    this.loadQuote(true);
    const now = Date.now();
    if (this.data.isLivePeriod && now - (this.lastKlineRefresh || 0) >= 3000) {
      this.lastKlineRefresh = now;
      this.loadKline(true);
    }
  },

  changePeriod(e) {
    const period = e.currentTarget.dataset.key;
    if (period === this.data.period) return;
    const live = period === this.sessionKey || period === 'full';
    const cached = getCachedKline(this.data.symbol, period);
    this.setData(
      {
        period,
        isLivePeriod: live,
        rows: cached?.data?.rows || [],
        startPrice: '--',
        endPrice: '--',
        startPriceColor: 'flat',
        endPriceColor: 'flat',
        periodHighValue: '--',
        periodLowValue: '--',
        periodHighColor: 'flat',
        periodLowColor: 'flat',
        vwap: '--',
        loading: !cached?.data,
        error: ''
      },
      () => {
        if (cached?.data) this.applyKlineData(cached.data);
        this.loadQuote(true);
        this.loadKline(Boolean(cached?.data));
      }
    );
  },

  loadAll() {
    this.loadQuote();
    this.lastKlineRefresh = Date.now();
    this.loadKline();
    this.loadMeta();
    this.preloadStockPeriods();
    this.startTimer();
  },

  preloadStockPeriods() {
    const { symbol, index, period } = this.data;
    const remaining = PERIODS.filter((item) => item.key !== period);
    let chain = Promise.resolve();
    for (const item of remaining) {
      chain = chain.then(() => fetchSharedKline(index, symbol, item.key, false));
    }
  },

  loadQuote(silent = false) {
    const { symbol, index } = this.data;
    if (!symbol) return Promise.resolve();
    const requestId = ++this.quoteRequestSeq;
    if (this.quoteRequest) this.quoteRequest.abort();
    return new Promise((resolve) => {
      this.quoteRequest = request({
        url: `${getGlobalData().apiBase}/api/quote?index=${index}&symbol=${encodeURIComponent(symbol)}`,
        timeout: 8000,
        success: (res) => {
          if (requestId !== this.quoteRequestSeq) {
            resolve();
            return;
          }
          const data = res.data || {};
          this.sessionKey = data.session || this.sessionKey;
          const stock = data.stock;
          if (stock) this.applyQuote(stock);
          if (!silent && data.error) this.setData({ error: data.error });
          resolve();
        },
        fail: (err) => {
          if (requestId === this.quoteRequestSeq && !silent) {
            this.setData({ error: err.errMsg || '行情读取失败' });
          }
          resolve();
        }
      });
    });
  },

  applyQuote(stock) {
    const period = this.data.period;
    const current = stock[period] || {};
    const prevClose = Number(stock.prevClose);
    const stockMarketCap = Number(stock.marketCap);
    const currentPrice = Number(current.price);
    const rawPeriodHigh = Number(current.high);
    const rawPeriodLow = Number(current.low);
    const periodHigh = rawPeriodHigh > 0 ? rawPeriodHigh : null;
    const periodLow = rawPeriodLow > 0 ? rawPeriodLow : null;
    const changeValue =
      Number.isFinite(currentPrice) && Number.isFinite(prevClose)
        ? currentPrice - prevClose
        : null;
    const live = period === this.sessionKey || period === 'full';
    this.rawPrevClose = Number.isFinite(prevClose) ? prevClose : null;
    this.snapshotRanges = this.snapshotRanges || {};
    this.snapshotRanges[period] = {
      high: periodHigh,
      low: periodLow
    };
    const nextEndPrice = live ? '--' : this.data.endPrice;
    this.setData({
      name: stock.name || this.data.symbol,
      stockMarket: stock.market || this.data.stockMarket,
      displayPrice:
        live && Number.isFinite(currentPrice)
          ? price(currentPrice)
          : this.data.displayPrice,
      displayChange:
        live && Number.isFinite(current.changePct)
          ? pct(current.changePct)
          : this.data.displayChange,
      displayChangeValue:
        live && Number.isFinite(changeValue)
          ? signed(changeValue)
          : this.data.displayChangeValue,
      color: live ? colorOf(current.changePct) : this.data.color,
      priceColor:
        live && Number.isFinite(currentPrice)
          ? compareColor(currentPrice, prevClose)
          : this.data.priceColor,
      isLivePeriod: live,
      prevClose: price(prevClose),
      marketCap: marketCap(stockMarketCap),
      endPrice: nextEndPrice,
      endPriceColor: compareColor(nextEndPrice, prevClose),
      periodHighColor: compareColor(
        periodHigh ?? this.data.periodHighValue,
        prevClose
      ),
      periodLowColor: compareColor(
        periodLow ?? this.data.periodLowValue,
        prevClose
      ),
      periodHighValue: periodHigh !== null ? price(periodHigh) : this.data.periodHighValue,
      periodLowValue: periodLow !== null ? price(periodLow) : this.data.periodLowValue
    });
  },

  loadKline(silent = false, force = false) {
    const { symbol, index, period } = this.data;
    if (!symbol) return Promise.resolve();
    const cached = getCachedKline(symbol, period);
    const live = period === this.sessionKey || period === 'full';
    const ttl = live ? 2500 : 10 * 60000;
    const fresh =
      cached &&
      Array.isArray(cached.data?.rows) &&
      cached.data.rows.length > 0 &&
      Date.now() - (cached.timestamp || 0) < ttl;
    if (cached?.data) this.applyKlineData(cached.data);
    if (fresh && !force) return Promise.resolve();
    if (!silent) this.setData({ loading: true, error: '' });
    const requestId = ++this.klineRequestSeq;
    return fetchSharedKline(index, symbol, period, force || !fresh).then((data) => {
      if (requestId !== this.klineRequestSeq) return;
      if (!data || !data.ok) {
        this.setData({
          error: (data && data.error) || '读取失败',
          loading: false
        });
        return;
      }
      this.applyKlineData(data);
    });
  },

  applyKlineData(data) {
    const period = this.data.period;
    const rows = (data.rows || []).filter((row) => Number.isFinite(Number(row.close)));
    const first = rows[0] || {};
    const last = rows[rows.length - 1] || {};
    const live = period === this.sessionKey || period === 'full';
    const vwapSeries = buildVwap(rows);
    const latestVwap = vwapSeries[vwapSeries.length - 1];
    const numericCloses = rows.map((row) => Number(row.close)).filter(Number.isFinite);
    const snapshotRange = this.snapshotRanges?.[period] || {};
    const periodHigh = Number.isFinite(snapshotRange.high)
      ? snapshotRange.high
      : numericCloses.length
        ? Math.max(...numericCloses)
        : null;
    const periodLow = Number.isFinite(snapshotRange.low)
      ? snapshotRange.low
      : numericCloses.length
        ? Math.min(...numericCloses)
        : null;
    const lastClose = Number(last.close);
    const completedChangeValue =
      Number.isFinite(lastClose) && Number.isFinite(this.rawPrevClose)
        ? lastClose - this.rawPrevClose
        : null;
    const completedChangePct =
      Number.isFinite(completedChangeValue) && this.rawPrevClose
        ? (completedChangeValue / this.rawPrevClose) * 100
        : null;
    this.chartBounds = data.bounds || null;
    this.setData(
      {
        stockMarket: data.market || this.data.stockMarket,
        rows,
        loading: false,
        startPrice: price(first.close),
        endPrice: live ? '--' : price(last.close),
        displayPrice: live ? this.data.displayPrice : price(lastClose),
        displayChange: live ? this.data.displayChange : pct(completedChangePct),
        displayChangeValue: live
          ? this.data.displayChangeValue
          : signed(completedChangeValue),
        color: live ? this.data.color : colorOf(completedChangePct),
        priceColor: live
          ? this.data.priceColor
          : compareColor(lastClose, this.rawPrevClose),
        vwap: price(latestVwap),
        periodHighValue: Number.isFinite(periodHigh) ? price(periodHigh) : '--',
        periodLowValue: Number.isFinite(periodLow) ? price(periodLow) : '--',
        startPriceColor: compareColor(first.close, this.rawPrevClose),
        endPriceColor: live ? 'flat' : compareColor(last.close, this.rawPrevClose),
        periodHighColor: compareColor(periodHigh, this.rawPrevClose),
        periodLowColor: compareColor(periodLow, this.rawPrevClose),
        isLivePeriod: live
      },
      () => this.drawChart()
    );
  },

  loadMeta() {
    if (this.metaSymbolLoaded === this.data.symbol) return;
    const snapshot = getCachedStockSnapshot(this.data.symbol);
    const cachedHigh = Number(snapshot?.historyHigh);
    const cachedLow = Number(snapshot?.historyLow);
    if (
      Number.isFinite(cachedHigh) &&
      cachedHigh > 0 &&
      Number.isFinite(cachedLow) &&
      cachedLow > 0
    ) {
      this.metaSymbolLoaded = this.data.symbol;
      this.setData({
        high: price(cachedHigh),
        low: price(cachedLow)
      });
      return;
    }
    this.metaAttempts = (this.metaAttempts || 0) + 1;
    request({
      url: `${getGlobalData().apiBase}/api/meta?symbol=${encodeURIComponent(this.data.symbol)}`,
      timeout: 20000,
      success: (res) => {
        const data = res.data || {};
        if (data.ok && Number.isFinite(Number(data.high)) && Number.isFinite(Number(data.low))) {
          this.metaSymbolLoaded = this.data.symbol;
          this.setData({
            high: price(data.high),
            low: price(data.low)
          });
        } else if (this.metaAttempts < 2) {
          setTimeout(() => this.loadMeta(), 1200);
        }
      }
    });
  },

  drawChart() {
    const rows = this.data.rows;
    if (!rows.length) return;
    setTimeout(() => {
      wx.createSelectorQuery()
        .in(this)
        .select('#detailChart')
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
          this.paint(ctx, width, height, rows);
        });
    }, 60);
  },

  paint(ctx, width, height, rows) {
    ctx.clearRect(0, 0, width, height);
    const light = this.data.themeClass === 'theme-light';
    const gridColor = light ? '#e2e8ee' : '#2a2d35';
    const labelColor = light ? '#647282' : '#7d8491';
    const markerStroke = light ? '#ffffff' : '#171a21';
    const vwapColor = light ? '#d97706' : '#ff9f0a';
    const pad = { left: 50, right: 16, top: 28, bottom: 32 };
    const chartW = width - pad.left - pad.right;
    const chartH = height - pad.top - pad.bottom;
    const values = rows.map((row) => Number(row.close)).filter(Number.isFinite);
    const vwapValues = buildVwap(rows).filter(Number.isFinite);
    if (!values.length) return;

    const times = rows.map((row) =>
      Number.isFinite(Number(row.ts)) ? Number(row.ts) : parseTime(row.time)
    );
    const bounds = this.chartBounds || {};
    let start = Number.isFinite(bounds.start) ? bounds.start : times[0];
    let end =
      Number.isFinite(bounds.end) ? bounds.end : times[times.length - 1] || start + 3600000;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      start = times[0] || Date.now();
      end = times[times.length - 1] || start + 3600000;
    }
    if (end <= start) end = start + 3600000;

    const scaleValues = vwapValues.length ? values.concat(vwapValues) : values;
    let min = Math.min.apply(null, scaleValues);
    let max = Math.max.apply(null, scaleValues);
    const rawRange = max - min || Math.abs(max) * 0.01 || 1;
    min -= rawRange * 0.08;
    max += rawRange * 0.08;
    const range = max - min || 1;
    const xAt = (time) =>
      pad.left + Math.min(1, Math.max(0, (time - start) / (end - start))) * chartW;
    const yAt = (value) =>
      pad.top + Math.min(1, Math.max(0, (max - value) / range)) * chartH;

    ctx.font = '10px sans-serif';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const y = pad.top + (i / 4) * chartH;
      const label = (max - (i / 4) * range).toFixed(2);
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText(label, 3, y + 4);
    }

    const first = values[0];
    const last = values[values.length - 1];
    const lineColor = last >= first ? '#00b42a' : '#f53f3f';
    const linePoints = rows.map((row, index) => ({
      x: xAt(times[index] || start),
      y: yAt(Number(row.close))
    }));

    const trace = (points) => {
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
    };

    if (linePoints.length > 1) {
      const gradient = ctx.createLinearGradient(0, pad.top, 0, height - pad.bottom);
      gradient.addColorStop(0, `${lineColor}30`);
      gradient.addColorStop(1, `${lineColor}00`);
      trace(linePoints);
      ctx.lineTo(linePoints[linePoints.length - 1].x, height - pad.bottom);
      ctx.lineTo(linePoints[0].x, height - pad.bottom);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }

    if (vwapValues.length > 1) {
      const vwapPoints = vwapValues.map((value, index) => ({
        x: xAt(times[index] || start),
        y: yAt(value)
      }));
      trace(vwapPoints);
      ctx.strokeStyle = vwapColor;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    traceMonotoneSeries(ctx, linePoints);
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
    traceMonotoneSeries(ctx, linePoints);
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.15;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    const lastPoint = linePoints[linePoints.length - 1];
    ctx.beginPath();
    ctx.arc(lastPoint.x, lastPoint.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();

    const maxValue = Math.max.apply(null, values);
    const minValue = Math.min.apply(null, values);
    const maxIndex = values.indexOf(maxValue);
    const minIndex = values.indexOf(minValue);
    const marker = (index, value, markerColor) => {
      const x = xAt(times[index] || start);
      const y = yAt(value);
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = markerColor;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = markerStroke;
      ctx.stroke();

    };
    marker(maxIndex, maxValue, '#ffbf4a');
    if (minIndex !== maxIndex || maxValue !== minValue) {
      marker(minIndex, minValue, '#ffbf4a');
    }

    ctx.fillStyle = labelColor;
    ctx.font = '10px sans-serif';
    const startX = xAt(times[0] || start);
    const endX = xAt(times[times.length - 1] || end);
    const startLabel = formatClock(times[0] || start, this.data.stockMarket);
    const endLabel = formatClock(
      times[times.length - 1] || end,
      this.data.stockMarket
    );
    const startWidth = ctx.measureText(startLabel).width;
    const endWidth = ctx.measureText(endLabel).width;
    if (endX - startX >= (startWidth + endWidth) / 2 + 8) {
      ctx.textAlign = 'center';
      const startTextX = Math.min(width - startWidth / 2 - 3, Math.max(startWidth / 2 + 3, startX));
      const endTextX = Math.min(width - endWidth / 2 - 3, Math.max(endWidth / 2 + 3, endX));
      ctx.fillText(startLabel, startTextX, height - 8);
      ctx.fillText(endLabel, endTextX, height - 8);
    } else {
      ctx.textAlign = 'right';
      ctx.fillText(startLabel, Math.max(startWidth + 3, startX - 3), height - 8);
      ctx.textAlign = 'left';
      ctx.fillText(endLabel, Math.min(width - endWidth - 3, endX + 3), height - 8);
    }
    ctx.textAlign = 'left';
  }
});
