import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const DIST = resolve(ROOT, 'dist');
const UPSTREAM = 'https://limuxiu.xyz';
const PORT = Number(process.env.PORT || 4180);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

export function safeApiTarget(requestUrl) {
  const url = new URL(requestUrl, 'http://127.0.0.1');
  if (!url.pathname.startsWith('/api/')) return null;
  if (url.pathname.includes('..') || url.pathname.includes('\\')) return null;
  return `${UPSTREAM}${url.pathname}${url.search}`;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

async function proxyApi(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, JSON.stringify({ ok: false, error: '预览服务只转发只读 GET 请求' }), {
      'Content-Type': 'application/json; charset=utf-8'
    });
    return;
  }
  const target = safeApiTarget(req.url || '/');
  if (!target) {
    send(res, 400, JSON.stringify({ ok: false, error: '不支持的接口路径' }), {
      'Content-Type': 'application/json; charset=utf-8'
    });
    return;
  }
  try {
    let upstream;
    try {
      upstream = await fetch(target, { method: 'GET', cache: 'no-store' });
    } catch {
      upstream = await fetch(target, { method: 'GET', cache: 'no-store' });
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    send(res, 502, JSON.stringify({ ok: false, error: err instanceof Error ? err.message : '上游行情读取失败' }), {
      'Content-Type': 'application/json; charset=utf-8'
    });
  }
}

function safeDistPath(requestUrl) {
  const url = new URL(requestUrl, 'http://127.0.0.1');
  const decoded = decodeURIComponent(url.pathname);
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = resolve(DIST, normalize(relative));
  if (resolved !== DIST && !resolved.startsWith(DIST + sep)) return null;
  return resolved;
}

function serveStatic(req, res) {
  const filePath = safeDistPath(req.url || '/');
  if (!filePath) {
    send(res, 400, 'Bad request');
    return;
  }
  const candidate = existsSync(filePath) && statSync(filePath).isFile() ? filePath : join(DIST, 'index.html');
  if (!existsSync(candidate)) {
    send(res, 503, 'mobile/dist 尚未构建，请先运行 npm run build');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(candidate)] || 'application/octet-stream',
    'Cache-Control': candidate.endsWith('index.html') ? 'no-store' : 'public, max-age=60'
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(candidate).pipe(res);
}

const server = createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  if (pathname.startsWith('/api/')) {
    void proxyApi(req, res);
    return;
  }
  serveStatic(req, res);
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => {
    console.log(`zero-point-wave preview http://127.0.0.1:${PORT}`);
  });
}

export { server };
