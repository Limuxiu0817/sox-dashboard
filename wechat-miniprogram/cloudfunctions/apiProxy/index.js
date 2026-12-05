const https = require('https');

const BACKEND_HOST = 'limuxiu.xyz';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_PREFIXES = [
  '/api/data',
  '/api/index-kline',
  '/api/index-repair',
  '/api/kline',
  '/api/meta',
  '/api/quote'
];

function normalizePath(input) {
  const path = String(input || '');
  if (!path.startsWith('/api/')) throw new Error('不支持的接口');
  if (!ALLOWED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}?`))) {
    throw new Error('不支持的接口');
  }
  const [pathname, query = ''] = path.split('?');
  if (pathname === '/api/index-kline' && !/(?:^|&)fast=/.test(query)) {
    return `${path}${query ? '&' : '?'}fast=1`;
  }
  return path;
}

function fetchJson(path) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: BACKEND_HOST,
        port: 443,
        path,
        method: 'GET',
        rejectUnauthorized: false,
        timeout: 30000,
        headers: {
          Accept: 'application/json',
          Host: BACKEND_HOST,
          'User-Agent': 'WeChatCloudBase-API-Proxy/1.0'
        }
      },
      (res) => {
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('云端响应过大'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              ok: true,
              statusCode: res.statusCode || 200,
              data: JSON.parse(text)
            });
          } catch (err) {
            reject(new Error(`行情 JSON 解析失败：${err.message}`));
          }
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error('行情请求超时')));
    req.on('error', reject);
    req.end();
  });
}

exports.main = async (event = {}) => {
  try {
    return await fetchJson(normalizePath(event.path));
  } catch (err) {
    return {
      ok: false,
      error: err.message || '云端行情读取失败'
    };
  }
};
