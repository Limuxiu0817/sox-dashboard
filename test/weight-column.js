'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const vm = require('node:vm');
process.env.SOX_SKIP_LISTEN = '1';
const server = require('../server');

function data(key) {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = status => { if (status !== 200) reject(new Error(String(status))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url: '/api/data?index=' + key }, res);
  });
}

async function testBoards() {
  const boards = {
    sox: require('../constituents.json'),
    ndx: require('../ndx_constituents.json'),
    ai: require('../ai_main_constituents.json'),
    top10: require('../top10_constituents.json')
  };
  const contexts = {};
  for (const [key, constituents] of Object.entries(boards)) {
    contexts[key] = { constituents, store: {} };
  }
  server.__setContexts(contexts);
  for (const key of ['sox', 'ndx', 'ai']) {
    const { stocks, indexWeightMeta } = await data(key);
    assert.equal(indexWeightMeta.constituentCount, boards[key].length);
    assert.ok(Math.abs(stocks.reduce((sum, s) => sum + s.indexWeight, 0) - 1) < 1e-10);
    if (key === 'ai') {
      assert.match(indexWeightMeta.weightSource, /等权/);
      assert.ok(stocks.every(s => s.indexWeight === 1 / stocks.length));
      assert.ok(stocks.every(s => s.indexWeightPct.toFixed(2) === '3.33'));
    } else {
      assert.match(indexWeightMeta.weightSource, /估算/);
      const weights = server.indexWeightsForDate(key);
      for (const stock of stocks) {
        assert.equal(stock.indexWeight, weights[stock.symbol]);
        assert.equal(stock.indexWeightPct, weights[stock.symbol] * 100);
      }
    }
  }
  const { store, constituents } = contexts.top10;
  assert.equal(constituents.length, 15);
  assert.ok((await data('top10')).stocks.every(s => s.indexWeight == null && s.indexWeightPct == null));
  for (const [i, item] of constituents.entries()) {
    store[item.symbol] = { marketCap: i === 0 ? 0 : i === 1 ? null : i * 1000 };
  }
  store.REMOVED = { marketCap: 1e15 };
  const { stocks, indexWeightMeta } = await data('top10');
  assert.equal(indexWeightMeta.weightedCount, 13);
  assert.match(indexWeightMeta.weightSource, /市值/);
  for (const stock of stocks) {
    const share = stock.marketCap ? stock.marketCap / 104000 : null;
    assert.equal(stock.indexWeight, share);
    assert.equal(stock.indexWeightPct, share === null ? null : share * 100);
  }
  store[stocks[0].symbol].marketCap = 90000;
  assert.equal((await data('top10')).stocks[0].indexWeightPct, 50);
}

function testUi() {
  const html = fs.readFileSync(require.resolve('../public/index.html'), 'utf8');
  assert.match(html, /class="weight-col sortable" data-sort="indexWeight"/);
  assert.doesNotMatch(html, /time-col|更新时间/);
  const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
  const state = { sortKey: 'regular', indexKey: 'sox' };
  const empty = { querySelectorAll: () => [] };
  const classList = { toggle() {} };
  const els = {
    segments: empty, table: empty, weightLabel: { closest() { return this; } }, phoneWeightSort: { classList }
  };
  const ui = vm.createContext({
    els, document: { body: { dataset: {}, classList } }, setText(el, text) { el.textContent = text; },
    state, render() {}, indexChartPeriodKey: () => state.sortKey,
    PERIOD_KEYS: ['regular'], SORT_KEYS: ['regular', 'marketCap']
  });
  for (const [start, end] of [
    ['function renderSegments', 'function chooseDefaultSort'],
    ['function formatWeight', 'function formatPct'],
    ['function compareWeight', 'function compareMarketCap'],
    ['function changeSort', 'els.phoneWeightSort.addEventListener']
  ]) {
    vm.runInContext(app.slice(app.indexOf(start), app.indexOf(end)), ui);
  }
  for (const source of ['SOXQ 持仓权重', 'QQQ 持仓权重（新股估算补齐）', '修正市值估算', '跟踪基金持仓估算']) {
    const estimated = source === '修正市值估算' || source === '跟踪基金持仓估算';
    state.data = { indexWeightMeta: { weightSource: source, weightDate: '2026-12-17' } };
    ui.renderSegments();
    assert.equal(els.weightLabel.textContent, estimated ? '指数占比（估）' : '指数占比');
    assert.equal(els.phoneWeightSort.textContent, estimated ? '估算占比 ↕' : '指数占比 ↕');
    assert.equal(els.weightLabel.title, source + ' · 2026-12-17');
    assert.equal(els.phoneWeightSort.title, els.weightLabel.title);
  }
  for (const value of [null, undefined, '', NaN, Infinity]) assert.equal(ui.formatWeight(value), '--');
  assert.equal(ui.formatWeight(12), '12.00%');
  assert.equal(ui.formatWeight(0), '0.00%');
  assert.equal(ui.formatWeight(100 / 30), '3.33%');
  assert.equal(ui.formatWeight(1.238), '1.24%');
  const values = [null, 1.209, 10, 1.211, 0, undefined];
  const sorted = () => values.map(indexWeightPct => ({ indexWeightPct }))
    .sort(ui.compareWeight).map(item => item.indexWeightPct);
  for (const key of ['sox', 'ndx', 'ai', 'top10']) {
    state.indexKey = key;
    const prior = state.sortKey = key === 'top10' ? 'marketCap' : 'regular';
    ui.changeSort('indexWeight');
    assert.deepEqual(sorted(), [10, 1.211, 1.209, 0, null, undefined]);
    ui.changeSort('indexWeight');
    assert.deepEqual(sorted(), [0, 1.209, 1.211, 10, null, undefined]);
    assert.equal(state.sortKey, prior);
    ui.changeSort(prior);
    assert.equal(state.weightSort, null);
  }
}

testBoards().then(() => {
  testUi();
  console.log('weight column API and UI tests passed');
}).catch(err => { console.error(err); process.exitCode = 1; });
