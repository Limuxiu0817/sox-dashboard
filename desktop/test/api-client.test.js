const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApiClient, joinUrl } = require('../src/main/api-client');

let server;
let baseUrl;

describe('API client', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api/data') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, index: url.searchParams.get('index'), stocks: [] }));
        return;
      }
      if (url.pathname === '/api/index-kline') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, period: url.searchParams.get('period'), rows: [] }));
        return;
      }
      res.statusCode = 503;
      res.end(JSON.stringify({ ok: false, error: '行情服务繁忙，请稍后重试' }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('joins query parameters onto the configured base URL', () => {
    const url = joinUrl('https://limuxiu.xyz/', '/api/data', { index: 'sox' });
    assert.equal(url.toString(), 'https://limuxiu.xyz/api/data?index=sox');
  });

  it('fetches read-only board data through the main-process client', async () => {
    const client = createApiClient(() => baseUrl, { timeoutMs: 2000 });
    const data = await client.fetchData('ndx');
    const kline = await client.fetchIndexKline({ index: 'sox', period: 'full', days: 1, fast: true });
    assert.equal(data.index, 'ndx');
    assert.equal(kline.period, 'full');
  });

  it('surfaces API errors and timeouts', async () => {
    const client = createApiClient(() => baseUrl, { timeoutMs: 2000 });
    await assert.rejects(() => client.fetchMeta('NVDA'), /行情服务繁忙/);
    const slow = createApiClient(() => baseUrl, {
      timeoutMs: 20,
      fetchImpl: () => new Promise(() => {})
    });
    await assert.rejects(() => slow.fetchData('sox'), /请求超时/);
  });
});
