const { REQUEST_TIMEOUT_MS } = require('../shared/constants');
const { sanitizeBaseUrl } = require('../shared/settings-store');

function joinUrl(baseUrl, pathname, query) {
  const url = new URL(pathname, `${sanitizeBaseUrl(baseUrl)}/`);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function requestJson(baseUrl, pathname, query, options = {}) {
  const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const timeoutError = new Error(`请求超时（${timeoutMs}ms）`);
      timeoutError.code = 'TIMEOUT';
      reject(timeoutError);
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([
      fetchImpl(joinUrl(baseUrl, pathname, query), {
        method: options.method || 'GET',
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      }),
      timeoutPromise
    ]);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  } catch (error) {
    if (error.name === 'AbortError' || error.code === 'TIMEOUT') {
      const timeoutError = new Error(`请求超时（${timeoutMs}ms）`);
      timeoutError.code = 'TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function createApiClient(getBaseUrl, options = {}) {
  const fetchImpl = options.fetchImpl;
  const timeoutMs = options.timeoutMs;
  const call = (pathname, query, extra) =>
    requestJson(getBaseUrl(), pathname, query, { fetchImpl, timeoutMs, ...extra });

  return {
    fetchData(index) {
      return call('/api/data', { index });
    },
    fetchIndexKline({ index, period, days, fast }) {
      return call('/api/index-kline', {
        index,
        period,
        days: days || 1,
        fast: fast ? '1' : '0'
      });
    },
    fetchKline({ index, symbol, period }) {
      return call('/api/kline', { index, symbol, period });
    },
    fetchQuote({ index, symbol }) {
      return call('/api/quote', { index, symbol });
    },
    fetchMeta(symbol) {
      return call('/api/meta', { symbol });
    },
    refresh(index) {
      return call('/api/refresh', { index });
    }
  };
}

module.exports = { joinUrl, requestJson, createApiClient };
