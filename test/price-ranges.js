'use strict';

const assert = require('node:assert/strict');
process.env.SOX_SKIP_LISTEN = '1';
const { stockPriceRanges } = require('../server');

const ranges = { historyHigh: 250, historyLow: 1.234, week52High: 180, week52Low: 90 };
assert.deepEqual(stockPriceRanges(ranges), ranges);
for (const key of Object.keys(ranges)) {
  for (const value of [-6.34, -0.513, -0.084, 0, NaN, Infinity, null, undefined]) {
    assert.deepEqual(stockPriceRanges({ ...ranges, [key]: value }), { ...ranges, [key]: null });
  }
}
assert.equal(stockPriceRanges({ historyLow: 0.0001 }).historyLow, null);
