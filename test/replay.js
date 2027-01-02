'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
process.env.SOX_SKIP_LISTEN = '1';
const { fullDayClose } = require('../server');

const state = { data: { session: 'closed', lastUpdated: 1, nextRefreshIn: 10 } };
const els = {
  sessionBadge: { classList: { toggle() {} } },
  phoneSession: {},
  phoneRefreshHint: {}
};
const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const ui = vm.createContext({ state, els });
// Run the site's quote and badge functions without starting browser polling.
for (const [start, end] of [
  ['function formatPrice', 'function comparePriceClass'],
  ['function setFigure', 'function compareBy'],
  ['const REPLAY_DAY_FORMATTER', 'function updateIndexOverview']
]) {
  vm.runInContext(app.slice(app.indexOf(start), app.indexOf(end)), ui);
}
for (const field of ['indexChartPrice', 'indexChartChange', 'indexChartChangeValue']) {
  els[field] = { classList: { toggle() {} } };
}
els.indexChartBasis = { hidden: true, textContent: '' };
els.indexChangePeriod = { hidden: true };
for (const [start, end] of [
  ['function inspectIndexQuote', 'function inspectModalQuote']
]) {
  vm.runInContext(app.slice(app.indexOf(start), app.indexOf(end)), ui);
}

const date = '2026-12-18';
const et = time => Date.parse(date + 'T' + time + ':00-05:00');
const rows = [
  { ts: et('15:59'), close: 10194.41, regularClosePoint: true },
  { ts: et('19:59'), close: 10215.48 }
];
const full = {
  period: 'full', days: 1, rows, price: rows[1].close,
  preClose: 10180.03, regularClose: fullDayClose(rows, date)
};
const quote = ui.indexQuote(full);
ui.renderIndexQuote(quote);
assert.equal(els.indexChartPrice.textContent, '10194.41');
assert.equal(els.indexChartChange.textContent, '+0.14%');
assert.equal(els.indexChartChangeValue.textContent, '+14.38');
assert.equal(els.indexChartPrice.className, 'positive');
ui.renderIndexQuote(ui.indexQuote({ ...full, regularClose: 10170 }));
assert.equal(els.indexChartPrice.className, 'negative');
assert.equal(els.indexChartChange.className, 'negative');
assert.equal(els.indexChartChangeValue.className, 'negative');
assert.equal(quote.changeValue.toFixed(2), '14.38');
assert.equal(quote.changePct.toFixed(2), '0.14');
assert.equal(ui.indexQuote(full, rows[1]).price, 10215.48);
assert.equal(ui.indexQuote(full).price, 10194.41);
assert.equal(ui.indexQuote({ ...full, period: 'post' }).price, 10215.48);
assert.equal(ui.indexQuote({ ...full, days: 2 }).price, 10215.48);
assert.equal(fullDayClose(rows, date, { [date]: 27826.76 }), 27826.76);
for (const time of ['15:59', '16:00']) {
  assert.equal(fullDayClose([{ ts: et(time), close: 995 }, rows[1]], date), 995);
}
assert.equal(fullDayClose([rows[1]], date), null);
assert.ok(ui.indexQuote({ ...full, regularClose: 995, preClose: 1000 }).changePct < 0);

function badges(meta, expected) {
  state.indexChartMeta = meta;
  state.indexMultiDay = Boolean(meta?.multiDay);
  ui.renderQuoteMode();
  assert.equal(els.sessionBadge.textContent, expected);
  assert.equal(els.phoneSession.textContent, expected);
  assert.doesNotMatch(els.phoneRefreshHint.textContent, /刷新|实时|回放/);
}
badges(full, '回放 12/18');
badges({ multiDay: true, rows: [{ dayKey: '2026-01-09' }] }, '回放 01/09');
badges({ multiDay: true, rows: [] }, '休市回放');
badges(null, '休市回放');
state.data.session = 'post';
assert.equal(ui.indexQuote(full).price, 10215.48);
assert.equal(ui.indexQuote({ ...full, tradingDay: false }).price, 10194.41);
badges({ ...full, tradingDay: false }, '回放 12/18');

function basis(payload, inspecting = false) {
  ui.renderIndexQuoteBasis(payload, inspecting);
  return els.indexChartBasis.hidden ? '' : els.indexChartBasis.textContent;
}

state.data.session = 'closed';
assert.equal(ui.indexQuoteBasis(full), '官方收盘');
assert.equal(basis(full), '官方收盘');
assert.equal(ui.indexQuote(full).price, 10194.41);

const multi = {
  ...full,
  multiDay: true,
  days: 2,
  price: rows[1].close,
  changeValue: rows[1].close - full.preClose,
  changePct: ((rows[1].close - full.preClose) / full.preClose) * 100
};
assert.equal(ui.indexQuote(multi).price, 10215.48);
assert.equal(ui.indexQuoteBasis(multi), '全天结束价');
assert.equal(basis(multi), '全天结束价');
assert.equal(ui.indexQuoteBasis({ ...multi, days: 5, multiDay: true }), '全天结束价');
assert.equal(ui.indexQuoteBasis({ ...multi, period: 'post' }), '');
assert.equal(ui.indexQuoteBasis({ ...full, period: 'regular' }), '');
assert.equal(ui.indexQuoteBasis({ ...full, period: 'post' }), '');

assert.equal(ui.indexQuoteBasis(full, true), '');
assert.equal(basis(full, true), '');
assert.equal(ui.inspectIndexQuote(full, rows[1]).price, 10215.48);
assert.equal(ui.indexQuoteBasis(full, false), '官方收盘');
assert.equal(basis(full, false), '官方收盘');
assert.equal(ui.indexQuote(full).price, 10194.41);

assert.equal(ui.indexQuoteBasis(multi, true), '');
assert.equal(basis(multi, true), '');
assert.equal(ui.inspectIndexQuote(multi, rows[0]).price, 10194.41);
assert.equal(ui.indexQuoteBasis(multi, false), '全天结束价');
assert.equal(basis(multi, false), '全天结束价');
assert.equal(ui.indexQuote(multi).price, 10215.48);

state.data.session = 'post';
assert.equal(ui.indexQuoteBasis(full), '');
assert.equal(basis(full), '');
assert.equal(ui.indexQuoteBasis(multi), '全天结束价');
assert.equal(ui.indexQuoteBasis({ ...full, period: 'regular' }), '');
assert.equal(ui.indexQuoteBasis({ ...full, tradingDay: false }), '官方收盘');
assert.equal(ui.indexQuoteBasis({ ...multi, tradingDay: false }), '全天结束价');
assert.equal(ui.indexQuoteBasis(null), '');
ui.renderIndexQuoteBasis(null, false);
assert.equal(els.indexChartBasis.hidden, true);

const history = { ...multi, tradingDay: true, rows: [{ ...rows[1], dayKey: date }] };
for (const session of ['overnight', 'pre', 'regular', 'post', 'closed']) {
  state.data.session = session;
  for (const tradingDay of [true, false]) {
    const payload = { ...history, tradingDay };
    badges(payload, '回放 12/18');
    assert.equal(els.phoneRefreshHint.textContent, session === 'closed' ? '非交易时段' : '历史走势');
    assert.equal(ui.indexQuote(payload), payload);
    assert.equal(basis(payload), '全天结束价');
    assert.equal(els.indexChangePeriod.hidden, false);
    assert.equal(basis(payload, true), '');
    assert.equal(els.indexChangePeriod.hidden, true);
  }
}
state.data.session = 'overnight';
assert.equal(basis({ ...history, rows: [] }), '');
assert.equal(basis({ ...history, period: 'post' }), '');
assert.equal(els.indexChangePeriod.hidden, true);
state.indexChartMeta = { ...history, period: 'regular' };
ui.renderQuoteMode();
assert.equal(els.sessionBadge.textContent, '历史回放');
assert.equal(els.phoneRefreshHint.textContent, '10 秒刷新');
const html = fs.readFileSync(require.resolve('../public/index.html'), 'utf8');
assert.match(html, /id="indexChartChangeValue"[^>]*>--<\/span>\s*<span id="indexChangePeriod" hidden>最近一日<\/span>\s*<\/div>/);
