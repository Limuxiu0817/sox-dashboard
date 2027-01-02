'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
process.env.SOX_SKIP_LISTEN = '1';
global.fetch = async () => { throw new Error('offline'); };
const server = require('../server');
const constituents = [{ symbol: 'NVDA', weight: 1 }];
const et = time => new Date(time + ':00-05:00');
const now = et('2026-12-30T01:33');
Date.now = () => now.getTime();

function request(path, params = '') {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = code => { if (code !== 200) reject(new Error(String(code))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url: '/api/' + path + '?index=sox&symbol=NVDA' + params }, res);
  });
}

async function read(stock, session, date = now) {
  const status = { session, lastUpdated: date.toISOString() };
  server.__setContexts({ sox: { constituents, status, store: { NVDA: stock } } });
  const before = structuredClone(stock);
  const data = (await request('data')).stocks[0];
  const quote = (await request('quote')).stock;
  for (const key of ['post', 'overnight', 'prevClose', 'pre', 'regular', 'full']) {
    assert.deepEqual(data[key], quote[key], key);
    if (!['post', 'overnight', 'full'].includes(key) && stock[key] != null) {
      assert.deepEqual(data[key], stock[key], key);
    }
  }
  assert.deepEqual(stock, before);
  return data;
}

const row = {
  prevClose: 141.85, lastPrice: 140.11, afterPrice: 139.84, overnightPrice: 140.781,
  updateTime: '2026-12-29 15:59:59'
};
function futu(overrides = {}, session = 'overnight', date = now, stock = { symbol: 'NVDA' }) {
  server.mergeFutu(stock, { ...row, ...overrides }, session, '12/30 01:33:00', constituents, date);
  return stock;
}

function check(value, base, change, pct) {
  assert.deepEqual([value.basePrice, value.change, value.changePct], [base, change, pct]);
}

async function sessions() {
  const raw = futu();
  // No afterChangeRate/overnightChangeRate. Internal fallback uses prevClose.
  assert.equal(raw.overnight.changePct, -0.75);
  assert.equal(raw.minutes.overnight[0].changePct, -0.75);
  for (const [session, date] of [
    ['post', et('2026-12-29T17:10')], ['overnight', now],
    ['pre', et('2026-12-30T07:00')]
  ]) {
    const result = await read(raw, session, date);
    check(result.overnight, 140.11, 0.671, 0.48);
    check(result.post, 140.11, -0.27, -0.19);
  }
  const early = futu({ updateTime: '2026-12-24 13:00:00', afterTime: '2026-12-24 16:55:00' });
  const holiday = await read(early, 'closed', et('2026-12-27T19:00'));
  check(holiday.overnight, 140.11, 0.671, 0.48);
  check(holiday.post, 140.11, -0.27, -0.19);
  early.overnight.time = '2026-12-27 21:00:00';
  const monday = await read(early, 'pre', et('2026-12-28T06:00'));
  check(monday.overnight, 140.11, 0.671, 0.48);

  const open = et('2026-12-30T10:00');
  const trading = { ...raw, prevClose: 140.11, regular: { price: 155, time: '2026-12-30 10:00:00' } };
  const live = await read(trading, 'regular', open);
  check(live.overnight, 140.11, 0.671, 0.48);
  check(live.post, 140.11, -0.27, -0.19);

  const older = await read(futu({ afterTime: '2026-12-28 19:50:00',
    overnightTime: '2026-12-30 01:30:00' }), 'overnight');
  check(older.post, 141.85, -2.01, -1.42);
  check(older.overnight, 140.11, 0.671, 0.48);
  const retained = await read(futu({ afterChangeRate: -1.42 }), 'overnight');
  assert.equal(retained.post.basePrice, 141.85);
  assert.equal(retained.overnight.basePrice, 140.11);
  const next = await read({ ...trading, post: { price: 156, time: '2026-12-30 16:10:00' } },
    'post', et('2026-12-30T16:10'));
  assert.equal(next.post.basePrice, 155);
  assert.equal(next.overnight.basePrice, 140.11);

  const missing = await read({ ...raw, regular: { price: null } }, 'overnight');
  check(missing.overnight, null, null, -0.75);
  const stale = await read(futu({ afterTime: '2026-12-24 14:00:00' }), 'overnight');
  check(stale.post, null, null, raw.post.changePct);
  const noPrior = futu({ prevClose: null, afterChangeRate: 1, updateTime: '2026-12-30 10:00:00' },
    'regular', open);
  check((await read(noPrior, 'regular', open)).post, null, null, 1);

  // A changed prevClose clears the quotes. Rollover archives the original minute series.
  futu({ prevClose: 140.11, lastPrice: 155, updateTime: '2026-12-30 10:00:00' }, 'regular', open, raw);
  const rolled = await read(raw, 'regular', open);
  check(rolled.post, 140.11, -0.27, -0.19);
  check(rolled.overnight, 140.11, 0, 0);
  assert.equal(server.collectStockMinutePoints(raw, 'overnight')[0].changePct, -0.75);

  const sina = { symbol: 'NVDA' };
  const after = et('2026-12-29T17:10');
  server.mergeSina(sina, { prevClose: 141.85, regularPrice: 140.11, extPrice: 139.84 },
    'post', after.toISOString(), '12/29 17:10:00', constituents, after);
  check((await read(sina, 'post', after)).post, 140.11, -0.27, -0.19);
  server.mergeSina(sina, { prevClose: 141.85, regularPrice: null, extPrice: 139.84, extChangePct: -0.19 },
    'post', after.toISOString(), '12/29 17:10:00', constituents, after);
  check((await read(sina, 'post', after)).post, null, null, -0.19);
}

async function newTradingDay() {
  const raw = futu({ lowPrice: 130, highPrice: 155, overnightHighPrice: 141, overnightLowPrice: 140 });
  const night = await read(raw, 'overnight');
  check(night.full, 140.11, 0.671, 0.48);
  assert.deepEqual([night.full.high, night.full.low], [141, 140]);
  assert.deepEqual([raw.full.high, raw.full.low], [155, 130]);
  const pre = et('2026-12-30T07:00');
  server.mergeFutu(raw, { ...row, prePrice: 141.2, preHighPrice: 142, preLowPrice: 140.4 },
    'pre', '12/30 07:00:00', constituents, pre);
  const morning = await read(raw, 'pre', pre);
  check(morning.full, 140.11, 1.09, 0.78);
  assert.deepEqual([morning.full.high, morning.full.low], [142, 140]);
  const oldPre = { ...raw, pre: { ...raw.pre, label: '12/29 09:29:59', low: 125 } };
  assert.equal((await read(oldPre, 'pre', pre)).full.low, 140);
  const switched = { ...raw, prevClose: 140.11 };
  for (const [stock, session] of [[switched, 'pre'], [raw, 'post'], [raw, 'closed'],
    [raw, 'regular'], [{ ...raw, market: 'HK' }, 'overnight']]) {
    const result = await read(stock, session);
    assert.deepEqual(result.full, stock.full);
    for (const key of ['basePrice', 'change']) assert.ok(!Object.hasOwn(result.full, key));
  }
  check((await read(switched, 'overnight')).full, 140.11, 1.09, 0.78);
  const empty = futu({ afterPrice: null, overnightPrice: null });
  const output = await read(empty, 'overnight');
  for (const key of ['post', 'overnight']) {
    assert.equal(empty[key].price, 141.85);
    assert.equal(output[key].price, 140.11);
    check(output[key], 140.11, 0, 0);
  }
  check(output.full, 140.11, 0, 0);
  assert.equal(output.full.low, null);
  const unknown = await read({ ...empty, regular: {} }, 'overnight');
  check(unknown.overnight, null, null, 0);
  assert.equal(unknown.overnight.price, empty.overnight.price);
}

async function indexIsolation() {
  const raw = futu();
  raw.minutes.overnight.unshift({ timestamp: +now - 120000, price: 140, changePct: -1.3 });
  const status = { session: 'overnight', lastUpdated: now.toISOString() };
  server.__setContexts({ sox: { constituents, status, store: { NVDA: raw } } });
  server.__indexFeeds.quote = server.__indexFeeds.trend = async () => null;
  server.__dailyCache.set('sox', {
    day: '2026-12-29', expires: +now + 60000, closes: { '2026-12-29': 10000 }
  });
  const payload = () => request('index-kline', '&period=overnight&fast=1');
  const original = await payload();
  assert.ok(original.rows.length >= 2);
  assert.deepEqual([original.advances, original.declines, original.unchanged], [1, 0, 0]);
  const full = await request('index-kline', '&period=full&fast=1');
  assert.deepEqual([full.advances, full.declines, full.unchanged], [1, 0, 0]);
  assert.equal(raw.full.changePct, -0.75);
  const curve = () => server.buildSyntheticIndexSeries('sox', 'overnight', 10000,
    false, null, server.sessionBounds('overnight', +now));
  const before = curve();
  assert.ok(before.length >= 2);
  assert.equal((await request('data')).stocks[0].overnight.changePct, 0.48);
  assert.equal((await request('quote')).stock.overnight.changePct, 0.48);
  assert.deepEqual(curve(), before);
  assert.deepEqual(await payload(), original);
  assert.deepEqual(await request('index-kline', '&period=full&fast=1'), full);

  const aiStock = futu({ afterPrice: 140.6 });
  const flat = futu({ afterPrice: null, overnightPrice: null });
  const store = { NVDA: aiStock, AMD: flat };
  const frozen = structuredClone(store);
  server.__setContexts({ ai: { status, store, constituents: [{ symbol: 'NVDA' }, { symbol: 'AMD' }] } });
  for (const period of ['post', 'overnight', 'full']) {
    const ai = server.buildAiIndexPayload(period);
    assert.deepEqual([ai.advances, ai.declines, ai.unchanged], [1, 0, 1]);
    assert.equal(ai.flat, 1);
    assert.equal(ai.aiSectors[0].advances, 1);
    assert.equal(ai.aiSectors[0].flat, 1);
    assert.ok(aiStock[period].changePct < 0);
    assert.equal(ai.price, ai.rows.at(-1)?.close ?? null);
  }
  assert.deepEqual(store, frozen);
}

function frontend() {
  const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const stock = { symbol: 'NVDA', prevClose: 141.85 };
  const state = { modalStockSymbol: 'NVDA', data: { stocks: [stock] } };
  const els = {};
  for (const key of ['modalPrice', 'modalChange', 'modalChangeValue', 'summaryPrevClose']) {
    els[key] = { classList: { toggle() {}, remove() {} } };
  }
  const strokes = [];
  const canvas = new Proxy({
    measureText: () => ({ width: 30 }),
    moveTo(x, y) { this.startY = y; },
    stroke() { strokes.push([this.strokeStyle, this.startY]); }
  }, { get: (object, key) => object[key] ?? (() => {}) });
  els.minuteChart = { parentElement: { clientWidth: 390, clientHeight: 300 }, style: {}, getContext: () => canvas };
  for (const key of ['summaryStart', 'summaryEnd', 'summaryRangeHigh', 'summaryRangeLow',
    'chartMessage', 'chartNote', 'stockModal', 'summaryMarketCap']) {
    els[key] = { classList: { toggle() {} } };
  }
  const ui = vm.createContext({
    state, els, document: { body: {} }, window: {}, chartFeatures: null,
    getComputedStyle: () => ({ getPropertyValue: key => key }),
    paintScrubber() {}, formatEtTime: () => '', traceMonotoneSeries() {}
  });
  for (const [from, to] of [
    ['formatPrice', 'traceMonotoneSeries'], ['setFigure', 'compareBy'],
    ['inspectModalQuote', 'unlockClickAudio'], ['isLiveModalPeriod', 'renderChartTabs'],
    ['updateModalHeader', 'renderStatus'], ['updateMetric', 'reorderRows'],
    ['plotRowsFor', 'inspectIndexQuote'], ['resolveChartBounds', 'clearChartCanvas']
  ]) {
    vm.runInContext(app.slice(app.indexOf('function ' + from), app.indexOf('function ' + to)), ui);
  }
  for (const period of ['overnight', 'post', 'full']) {
    state.modalPeriod = state.data.session = period;
    const show = value => {
      stock[period] = value;
      ui.updateModalHeader();
      return [els.modalChangeValue.textContent, els.modalChange.textContent];
    };
    assert.deepEqual(show({ price: 140.781, basePrice: 140.11, changePct: -0.75 }), ['+0.67', '+0.48%']);
    assert.equal(els.summaryPrevClose.textContent, '140.11');
    assert.match(els.modalPrice.className, /positive/);
    const metric = { metric: {}, td: { classList: { toggle() {} } },
      chg: { classList: { toggle() {} } }, px: {} };
    ui.updateMetric(metric, ui.stockQuote(stock, period), true);
    assert.equal(metric.chg.textContent, '+0.48%');
    assert.match(metric.metric.className, /positive/);
    for (const width of [390, 900]) {
      els.minuteChart.parentElement.clientWidth = width;
      strokes.length = 0;
      // 曲线向下，但仍高于该时段基准，颜色必须和列表一致。
      ui.drawMinuteChart([{ ts: 1, close: 140.9 }, { ts: 60001, close: 140.781 }]);
      assert.ok(strokes.some(([color]) => color === '--up'));
      assert.ok(strokes.some(([color, y]) => color === '--muted' && y === state.modalChartView.yAt(140.11)));
      assert.equal(els.summaryStart.className, 'positive');
      assert.equal(els.summaryRangeLow.className, 'positive');
    }
    assert.deepEqual(show({ price: 140.781, basePrice: null, changePct: 0.48 }), ['+0.67', '+0.48%']);
    const point = ui.inspectModalQuote({ close: 140.5 });
    assert.ok(point.changeValue > 0 && point.changePct > 0);
    assert.deepEqual(show({ price: 150, changePct: -1 }), ['-1.52', '-1.00%']);
    assert.match(els.modalPrice.className, /negative/);
    assert.deepEqual(show({ price: 150, basePrice: null, changePct: null }), ['--', '--']);
    assert.equal(ui.inspectModalQuote({ close: 140 }).changeValue, null);
    state.data.session = 'regular';
    assert.deepEqual(show({ price: 150, basePrice: 148 }), ['+2.00', '+1.35%']);
  }
  state.data.session = 'overnight';
  stock.regular = { price: 140.11, changePct: -1.23 };
  stock.pre = { price: 141.5, changePct: -0.25 };
  for (const period of ['pre', 'regular']) {
    state.modalPeriod = period;
    const quote = ui.stockQuote(stock, period);
    ui.renderModalQuote(quote);
    assert.equal(quote.preClose, 141.85);
    assert.equal(els.modalChange.textContent, ui.formatPct(stock[period].changePct));
    assert.match(els.modalChangeValue.textContent, /^-/);
  }
  stock.pre = { price: 140.781, changePct: 0.48 };
  assert.equal(ui.stockQuote(stock, 'pre').preClose, 140.11);
  stock.pre = { price: 141.85, changePct: 0, label: '暂无盘前价' };
  ui.renderModalQuote(ui.stockQuote(stock, 'pre'));
  assert.equal(els.modalChangeValue.textContent, '--');
  assert.equal(els.modalChange.textContent, '--');
}

async function modalHistory() {
  const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const state = {
    data: { session: 'overnight', stocks: [{ symbol: 'NVDA' }, { symbol: 'LSCC' }] },
    metaCache: new Map([['NVDA', { high: 242.982, low: 0.03 }]])
  };
  const els = {};
  for (const key of ['modalName', 'modalSymbol', 'stockModal', 'chartNote', 'chartMessage',
    'summaryStart', 'summaryEnd', 'summaryRangeHigh', 'summaryRangeLow', 'summaryHigh', 'summaryLow']) {
    els[key] = { classList: { toggle() {} } };
  }
  let finish;
  const ui = vm.createContext({
    state, els, chartFeatures: null, clearChartCanvas() {}, setOhlcReadout() {},
    updateModalHeader() {}, renderChartTabs() {}, normalizeSession: session => session,
    loadStockChart() { ui.resetChartView(); },
    fetch: () => new Promise(resolve => { finish = resolve; })
  });
  for (const [from, to] of [['setFigure', 'compareBy'], ['resetChartView', 'closeStockModal'],
    ['formatHistoryPrice', 'syncModalPeriod']]) {
    vm.runInContext(app.slice(app.indexOf('function ' + from), app.indexOf('function ' + to)), ui);
  }
  const range = () => [els.summaryHigh.textContent, els.summaryLow.textContent];
  await ui.openStockModal('NVDA');
  ui.resetChartView('post');
  assert.deepEqual(range(), ['242.98', '0.03']);
  await ui.openStockModal('LSCC');
  assert.deepEqual(range(), ['--', '--']);
  await ui.openStockModal('NVDA');
  finish({ ok: true, json: async () => ({ ok: true, high: 191, low: 10 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(range(), ['242.98', '0.03']);
}

sessions().then(newTradingDay).then(indexIsolation).then(frontend).then(modalHistory).then(() => {
  console.log('extended session API, index isolation and UI tests passed');
}).catch(error => { console.error(error); process.exitCode = 1; });
