'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseHoldings, parseInvescoHoldings, etfWeights } = require('../etf-holdings');
const { GIW_SOURCE, GIW_WEIGHT_SOURCE } = require('../index-constituents');
process.env.SOX_SKIP_LISTEN = '1';
process.env.FUTU_PORT = '0';
process.env.MINUTE_PERSIST_MS = 'Infinity';
const server = require('../server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etf-holdings-'));
const lists = { sox: require('../constituents.json'), ndx: require('../ndx_constituents.json') };
const tradeDate = '2026-12-21';
const weightDate = '2026-12-17';
const realNow = Date.now;
const realFetch = global.fetch;
const realWarn = console.warn;
const warnings = [];
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);
const sum = weights => Object.values(weights).reduce((a, b) => a + b, 0);

function table(members, first, rest) {
  const rows = members.map(({ symbol }, i) => {
    const value = i ? rest : first;
    const progress = i === 1 ? '' : `<div role="progressbar" aria-valuenow="${value.toFixed(6)}"></div>`;
    return `<tr class="holding"><td>${progress}<span>${value.toFixed(2)}%</span></td>
      <td>Company ${symbol}</td><td><a href="/stock/">${symbol}</a></td></tr>`;
  });
  return `<h2>Etf holdings as of <span class="background-ya">December 17, 2026</span></h2>
    <table><thead><tr><th>Weight</th><th>Name</th><th>Symbol</th></tr></thead>
    <tbody>${rows.join('\n')}<tr><td>0.22%</td><td>Cash</td><td>USD</td></tr>
    <tr><td>0.60%</td><td>Removed</td><td>OTHER</td></tr></tbody></table>`;
}

function testParsing() {
  const members = lists.sox;
  const html = table(members, 11.902703, 3.03);
  const { date, percentages } = parseHoldings(html, members);
  assert.equal(date, weightDate);
  assert.equal(percentages.size, 30);
  assert.equal(percentages.get('NVDA'), 11.902703);
  assert.equal(percentages.get('AVGO'), 3.03);
  assert.ok(!percentages.has('USD') && !percentages.has('OTHER'));
  for (const bad of [
    '<html>Access denied</html>', html.replace('December 17', 'February 30'),
    html.slice(0, html.indexOf('</tbody>')), html.replace('</tr>\n', '\n'),
    html.replace('</td>', ''), html.replace('>AVGO</a>', '>NVDA</a>'),
    html.replace('aria-valuenow="11.902703"', 'aria-valuenow="0"'),
    table(members.slice(0, 25), 17, 3), table(members, 7.49, 2.5), table(members, 18.01, 3)
  ]) assert.throws(() => parseHoldings(bad, members), /ETF/);

  // Both total-weight boundaries are inclusive. Keep a small positive share
  // even when rounding has exhausted the residual and no market caps exist.
  near(parseHoldings(table(members, 7.5, 2.5), members).total, 80);
  near(parseHoldings(table(members, 18, 3), members).total, 105);
  const partial = etfWeights('sox', table(members.slice(0, 26), 12.5, 3.5), members, {});
  near(sum(partial.weights), 1);
  assert.ok(partial.weights[members.at(-1).symbol] > 0);
  const withoutCaps = etfWeights('ndx', table(lists.ndx.slice(0, 96), 4.18, 1), lists.ndx, {});
  for (const { symbol } of lists.ndx.slice(96)) near(withoutCaps.weights[symbol], 0.0082 / 5);
}

function data(key, route = 'data') {
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    res.writeHead = status => { if (status !== 200) reject(new Error(String(status))); };
    res.end = body => { res.emit('close'); resolve(JSON.parse(body)); };
    server.__server.emit('request', { url: '/api/' + route + '?index=' + key }, res);
  });
}

async function testSync(key) {
  const members = lists[key];
  const def = {
    key, expectedLength: members.length, snapshotFile: path.join(dir, key + '.json'),
    constituentsFile: require.resolve(key === 'sox' ? '../constituents.json' : '../ndx_constituents.json')
  };
  const ctx = server.buildContext(def, dir);
  const contexts = { [key]: ctx };
  server.__setContexts(contexts);
  const additions = key === 'sox' ? ['NEWA'] : ['NEWA', 'NEWB', 'NEWC', 'NEWD', 'NEWE'];
  const symbols = members.slice(0, -additions.length).map(m => m.symbol).concat(additions);
  const aaData = symbols.map(Symbol => ({ Symbol, Name: 'Company ' + Symbol }));
  const html = key === 'sox' ? table(symbols.map(symbol => ({ symbol })), 11.902703, 3.03)
    : table(members.slice(0, 96), 4.18, 1);
  let response = new Response(html);
  let release, requested;
  const waiting = new Promise(resolve => { requested = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  let giw = { aaData, iTotalRecords: symbols.length };
  const calls = [];
  global.fetch = async (url, options) => {
    if (url.startsWith('https://hq.sinajs.cn/')) return new Response('');
    if (options.method === 'POST') return Response.json(giw);
    if (url.includes('dng-api.invesco.com')) return new Response('', { status: 503 });
    calls.push({ url, options });
    requested();
    await blocked;
    return response;
  };

  const refreshed = [];
  const start = Date.now();
  const sync = server.syncIndexConstituent(key, (index, added) => refreshed.push({ index, added }));
  await Promise.race([waiting, sync.then(() => assert.fail('Missing ETF request'))]);
  const during = await data(key);
  assert.equal(during.constituentsSource, GIW_SOURCE);
  assert.equal(during.constituentsTradeDate, tradeDate);
  assert.equal(during.constituentsSyncError, null);
  assert.match(during.indexWeightMeta.weightSource, /估算/);
  assert.deepEqual(refreshed, [{ index: key, added: additions }]);
  assert.deepEqual(ctx.constituents.map(m => m.symbol), symbols);
  assert.deepEqual(server.buildContext(def, dir).constituents, ctx.constituents);
  assert.equal(ctx.store[members.at(-1).symbol], undefined);
  assert.deepEqual([...ctx.pendingQuotes], additions);
  const slug = key === 'sox' ? 'invesco-phlx-semiconductor-etf' : 'invesco-qqq-trust';
  assert.equal(calls[0].url, `https://companiesmarketcap.com/${slug}/holdings/`);
  assert.match(calls[0].options.headers['User-Agent'], /^Mozilla\/5\.0/);
  assert.ok(calls[0].options.signal instanceof AbortSignal);

  // Quotes and a provisional basket can arrive before the ETF response.
  additions.forEach((symbol, i) => { ctx.store[symbol].marketCap = (i + 1) * 100; });
  const provisional = { date: tradeDate, weights: server.indexWeightsForDate(key) };
  ctx.indexDays = new Map([[tradeDate, provisional]]);
  server.__historyCache.set(key + ':provisional', {});
  Date.now = () => start + 1000;
  release();
  const result = await sync;
  assert.equal(result.changed, true);
  assert.equal(result.weightsChanged, true);
  assert.equal(ctx.indexDays.size, 0);
  assert.ok(!server.__historyCache.has(key + ':provisional'));
  const payload = await data(key);
  const source = key === 'sox' ? 'SOXQ 持仓权重' : 'QQQ 持仓权重（新股估算补齐）';
  assert.equal(payload.indexWeightMeta.weightSource, source);
  assert.equal(payload.indexWeightMeta.weightDate, weightDate);
  assert.equal(payload.indexWeightMeta.constituentSource, GIW_SOURCE);
  assert.equal(payload.indexWeightMeta.constituentsUpdatedAt, during.constituentsUpdatedAt);
  const weights = server.indexWeightsForDate(key);
  assert.equal(Object.keys(weights).length, symbols.length);
  near(sum(weights), 1);
  for (const stock of payload.stocks) {
    assert.ok(stock.indexWeight > 0);
    assert.equal(stock.indexWeight, weights[stock.symbol]);
    assert.equal(stock.indexWeightPct, stock.indexWeight * 100);
  }
  if (key === 'sox') {
    near(weights.NVDA, 11.902703 / (11.902703 + 29 * 3.03));
  } else {
    near(weights[symbols[0]], 0.0418);
    for (const symbol of symbols.slice(1, 96)) near(weights[symbol], 0.01);
    additions.forEach((symbol, i) => near(weights[symbol], 0.0082 * (i + 1) / 15));
  }

  const restarted = contexts[key] = server.buildContext(def, dir);
  server.restoreDailyBaskets({ [key]: [provisional] });
  assert.deepEqual(server.indexWeightsForDate(key), weights);
  assert.deepEqual((await data(key)).indexWeightMeta, payload.indexWeightMeta);
  const refreshedData = await data(key, 'refresh');
  assert.deepEqual(refreshedData.indexWeightMeta, payload.indexWeightMeta);
  for (const stock of refreshedData.stocks) {
    assert.equal(stock.indexWeight, weights[stock.symbol]);
    assert.equal(stock.indexWeightPct, stock.indexWeight * 100);
  }
  const count = warnings.length;
  for (response of [new Response(html, { status: 206 }), new Response(html.slice(0, -10)),
    new Response('<html>blocked</html>'), new Response(html.replace('December 17', 'December 22')),
    new Response(table(members.slice(0, 15), 10, 6))]) {
    const failure = await server.syncIndexConstituent(key);
    assert.ok(failure.weightError);
    assert.equal(failure.error, undefined);
    assert.equal((await data(key)).constituentsSyncError, null);
    assert.deepEqual(server.buildContext(def, dir).weightHistory.get(tradeDate).weights, weights);
  }
  assert.equal(warnings.length, count + 1);
  assert.deepEqual(server.indexWeightsForDate(key), weights);
  assert.deepEqual(restarted.constituents, ctx.constituents);

  // The next session's GIW weights take priority, while yesterday's basket
  // keeps the actual holdings date and ETF source even after another restart.
  Date.now = () => start + 86400000;
  const requests = calls.length;
  giw = { aaData: aaData.map((row, i) => ({ ...row, Weight: key === 'sox' ? (i ? 3 : 13) : (i ? 0.95 : 5) })) };
  assert.ok((await server.syncIndexConstituent(key)).weightsChanged);
  assert.equal(calls.length, requests);
  assert.equal((await data(key)).indexWeightMeta.weightSource, GIW_WEIGHT_SOURCE);
  assert.equal((await data(key)).indexWeightMeta.weightDate, '2026-12-22');
  contexts[key] = server.buildContext(def, dir);
  const earlier = contexts[key].weightHistory.get(tradeDate);
  assert.equal(earlier.weightDate, weightDate);
  assert.equal(earlier.weightSource, source);
  assert.deepEqual(server.indexWeightsForDate(key, tradeDate), weights);
  assert.equal((await data(key)).indexWeightMeta.weightSource, GIW_WEIGHT_SOURCE);
  Date.now = () => start;
}

function invesco(members, asOf = '2026-12-18') {
  return {
    effectiveBusinessDate: asOf,
    effectiveDate: '2026-12-17T00:00:00Z',
    holdings: members.map(({ symbol }, i) => ({
      ticker: ' ' + symbol.toLowerCase() + ' ', securityTypeName: i ? 'Common Stock' : 'ADR',
      percentageOfTotalNetAssets: String(i ? 90 / (members.length - 1) : 10)
    }))
  };
}

function testInvescoParsing() {
  const members = [{ symbol: 'BRK-B' }, { symbol: 'NVDA' }];
  const payload = invesco(members);
  payload.holdings[0].ticker = 'brk.b';
  for (const type of ['Cash', 'Money Market Fund', 'Equity Swap', 'Stock Option', 'Bond']) {
    payload.holdings.push({ ticker: 'NVDA', securityTypeName: type, percentageOfTotalNetAssets: 5 });
  }
  for (const ticker of [null, '', 'USD', 'UNKNOWN']) {
    payload.holdings.push({ ticker, percentageOfTotalNetAssets: 5 });
  }
  for (const value of [0, -2, 'NaN']) {
    payload.holdings.push({ ticker: 'NVDA', percentageOfTotalNetAssets: value });
  }
  const parsed = parseInvescoHoldings(payload, members);
  assert.equal(parsed.date, '2026-12-18');
  assert.equal(parsed.percentages.get('BRK-B'), 10);
  assert.equal(parsed.total, 100);
  delete payload.effectiveBusinessDate;
  assert.equal(parseInvescoHoldings(payload, members).date, weightDate);
  for (const bad of [
    {}, { ...payload, effectiveBusinessDate: '2026-02-30' },
    { ...payload, holdings: payload.holdings.slice(1) },
    { ...payload, holdings: payload.holdings.concat(payload.holdings[0]) }
  ]) assert.throws(() => parseInvescoHoldings(bad, members), /ETF/);
}

async function testInvescoPriority(key) {
  const start = Date.now();
  const localDir = fs.mkdtempSync(path.join(dir, 'daily-'));
  const members = lists[key];
  const def = {
    key, expectedLength: members.length, snapshotFile: path.join(localDir, 'quotes.json'),
    constituentsFile: require.resolve(key === 'sox' ? '../constituents.json' : '../ndx_constituents.json')
  };
  const contexts = { [key]: server.buildContext(def, localDir) };
  server.__setContexts(contexts);
  const cusip = key === 'sox' ? '46138G615' : '46090E103';
  const url = 'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/' + cusip +
    '/holdings/fund?idType=cusip&productType=ETF';
  const calls = [];
  let asOf = '2026-12-18';
  let backupDate = 'December 17';
  global.fetch = async (address, options) => {
    calls.push(address);
    if (options.method === 'POST') return Response.json({
      aaData: members.map(({ symbol }) => ({ Symbol: symbol, Name: symbol }))
    });
    if (address === url) return Response.json({ cusip, ...invesco(members, asOf) });
    const html = key === 'sox' ? table(members, 13, 3) : table(members, 5, 0.95);
    return new Response(html.replace('December 17', backupDate));
  };
  await server.syncIndexConstituent(key);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], url);
  const meta = (await data(key)).indexWeightMeta;
  assert.match(meta.weightSource, /^Invesco /);
  assert.equal(meta.weightDate, asOf);
  const weights = server.indexWeightsForDate(key);
  near(weights[members[0].symbol], 0.1);
  // 较旧、同日低优先级或未来持仓都不能替换快照。
  for (const date of ['2026-12-17', '2026-12-22']) {
    asOf = date;
    backupDate = 'December 18';
    await server.syncIndexConstituent(key);
    assert.match(calls.at(-1), /companiesmarketcap/);
    assert.equal((await data(key)).indexWeightMeta.weightSource, meta.weightSource);
    assert.deepEqual(server.indexWeightsForDate(key), weights);
  }
  Date.now = () => start + 14 * 86400000;
  asOf = '2026-12-21';
  backupDate = 'December 22';
  assert.ok((await server.syncIndexConstituent(key)).weightError);
  for (const restart of [false, true]) {
    if (restart) contexts[key] = server.buildContext(def, localDir);
    for (const [i, { symbol }] of members.entries()) contexts[key].store[symbol].marketCap = 1e9 * (i + 1);
    assert.deepEqual(server.indexWeightsForDate(key), weights);
    const restored = (await data(key)).indexWeightMeta;
    assert.equal(restored.weightDate, meta.weightDate);
    assert.equal(restored.weightSource, meta.weightSource);
  }
  const replacement = members.map(({ symbol }, i) => ({ Symbol: i ? symbol : 'NEXT', Name: symbol }));
  global.fetch = async (address, options) => {
    if (options.method === 'POST') return Response.json({ aaData: replacement });
    throw new Error('offline');
  };
  assert.ok((await server.syncIndexConstituent(key)).changed);
  contexts[key] = server.buildContext(def, localDir);
  const carried = server.indexWeightsForDate(key);
  near(carried.NEXT, weights[members[0].symbol]);
  near(carried[members[1].symbol], weights[members[1].symbol]);
  assert.match((await data(key)).indexWeightMeta.weightSource, /名单调整估算/);
  Date.now = () => start;
}

async function testLocalFallback() {
  const localDir = fs.mkdtempSync(path.join(dir, 'local-'));
  const def = {
    key: 'sox', expectedLength: 30, snapshotFile: path.join(localDir, 'quotes.json'),
    constituentsFile: require.resolve('../constituents.json')
  };
  const contexts = { sox: server.buildContext(def, localDir) };
  server.__setContexts(contexts);
  global.fetch = async (url, options) => {
    if (options.method === 'POST') throw new Error('GIW unavailable');
    return new Response(table(lists.sox, 3.33, 3.33));
  };
  await server.syncIndexConstituent('sox');
  const local = await data('sox');
  assert.match(local.constituentsSyncError, /GIW unavailable/);
  assert.equal(local.indexWeightMeta.weightSource, 'SOXQ 持仓权重');
  contexts.sox = server.buildContext(def, localDir);
  const restored = await data('sox');
  assert.equal(restored.constituentsSource, '本地名单');
  assert.equal(restored.constituentsTradeDate, null);
  assert.equal(restored.indexWeightMeta.weightSource, 'SOXQ 持仓权重');
  assert.equal(restored.indexWeightMeta.weightDate, weightDate);
}

async function main() {
  Date.now = () => Date.parse(tradeDate + 'T09:45:00-05:00');
  console.warn = message => warnings.push(message);
  testParsing();
  testInvescoParsing();
  for (const key of ['sox', 'ndx']) await testInvescoPriority(key);
  await testLocalFallback();
  for (const key of ['sox', 'ndx']) await testSync(key);
  console.log('ETF parsing, GIW names-only sync, 30/30 and 96/101 holdings, restart and fallback tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  console.warn = realWarn;
  Date.now = realNow;
  global.fetch = realFetch;
  fs.rmSync(dir, { recursive: true, force: true });
});
