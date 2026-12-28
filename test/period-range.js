'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const ui = vm.createContext({});
vm.runInContext(
  app.slice(app.indexOf('function positiveRangePrice'), app.indexOf('function formatWeight')),
  ui
);

assert.equal(ui.positiveRangePrice(null), null);
assert.equal(ui.positiveRangePrice(undefined), null);
assert.equal(ui.positiveRangePrice(0), null);
assert.equal(ui.positiveRangePrice('0'), null);
assert.equal(ui.positiveRangePrice(-1), null);
assert.equal(ui.positiveRangePrice(183.54), 183.54);

const rowHighs = [177.61, 183.54, 181.2];
const rowLows = [177.61, 176.87, 180.1];

for (const live of [null, undefined, 0, '0', -0.01]) {
  assert.equal(ui.resolvePeriodRange(live, rowHighs, 'high'), 183.54);
  assert.equal(ui.resolvePeriodRange(live, rowLows, 'low'), 176.87);
}

assert.equal(ui.resolvePeriodRange(184.1, rowHighs, 'high'), 184.1);
assert.equal(ui.resolvePeriodRange(176.5, rowLows, 'low'), 176.5);
assert.equal(ui.resolvePeriodRange(null, [null, 0, 181.4], 'high'), 181.4);
assert.equal(ui.resolvePeriodRange(null, [null, 0], 'low'), null);

assert.match(app, /const liveRangeHigh = positiveRangePrice\(liveStock\?\.\[state\.modalPeriod\]\?\.high\)/);
assert.match(app, /const liveRangeLow = positiveRangePrice\(liveStock\?\.\[state\.modalPeriod\]\?\.low\)/);
assert.doesNotMatch(app, /Number\(liveStock\?\.\[state\.modalPeriod\]\?\.high\)/);
assert.doesNotMatch(app, /Number\(liveStock\?\.\[state\.modalPeriod\]\?\.low\)/);

console.log('period range tests passed');
