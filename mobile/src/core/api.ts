import { normalizeBoardPayload, normalizeIndexKline, normalizeStockKline } from './normalize';
import type { BoardPayload, IndexKey, IndexKlinePayload, PeriodKey, StockKlinePayload, StockMetaPayload } from './types';
import { finite } from './format';
import { preferFreshKline, shouldRetryStale } from './refresh-guard';
import { defaultApiBase, isNativeRuntime } from './runtime';
import { DEFAULT_API_BASE } from './types';

function resolveBase(base: string | null | undefined): string {
  if (base === '') return '';
  return String(base || defaultApiBase()).replace(/\/+$/, '');
}

function joinUrl(base: string, path: string): string {
  const root = resolveBase(base);
  return root ? `${root}${path}` : path;
}

async function requestJson(base: string, path: string, timeoutMs = 20000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(joinUrl(base, path), { cache: 'no-store', signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('行情读取超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(error);
  }
  return payload;
}

async function getJson(base: string, path: string): Promise<unknown> {
  const timeoutMs = path.startsWith('/api/index-kline') || path.startsWith('/api/kline') ? 20000 : 12000;
  const attempt = async (target: string) => {
    try {
      return await requestJson(target, path, timeoutMs);
    } catch (err) {
      if (err instanceof Error && err.message === '行情读取超时') {
        return requestJson(target, path, timeoutMs);
      }
      throw err;
    }
  };
  try {
    return await attempt(base);
  } catch (err) {
    if (base === '' && typeof window !== 'undefined' && !isNativeRuntime()) {
      return attempt(DEFAULT_API_BASE);
    }
    throw err;
  }
}

export async function fetchBoard(base: string, index: IndexKey): Promise<BoardPayload> {
  const payload = await getJson(base, `/api/data?index=${encodeURIComponent(index)}`);
  return normalizeBoardPayload(payload, index);
}

export async function fetchIndexKline(
  base: string,
  index: IndexKey,
  period: PeriodKey,
  days = 1
): Promise<IndexKlinePayload> {
  const payload = await getJson(
    base,
    `/api/index-kline?index=${encodeURIComponent(index)}&period=${encodeURIComponent(period)}&days=${days}&fast=1`
  );
  return normalizeIndexKline(payload, index, period);
}

export async function fetchStockKline(
  base: string,
  index: IndexKey,
  symbol: string,
  period: PeriodKey
): Promise<StockKlinePayload> {
  const path = `/api/kline?index=${encodeURIComponent(index)}&symbol=${encodeURIComponent(symbol)}&period=${encodeURIComponent(period)}`;
  const first = normalizeStockKline(await getJson(base, path), symbol);
  if (!shouldRetryStale(first)) return first;
  await new Promise((resolve) => setTimeout(resolve, 900));
  const second = normalizeStockKline(await getJson(base, path), symbol);
  return preferFreshKline(first, second);
}

export function normalizeStockMeta(raw: unknown, fallbackSymbol = ''): StockMetaPayload {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const high = finite(item.high);
  const low = finite(item.low);
  return {
    ok: item.ok !== false,
    symbol: String(item.symbol || fallbackSymbol).toUpperCase(),
    high: high != null && high > 0 ? high : null,
    low: low != null && low > 0 ? low : null,
    source: item.source == null ? null : String(item.source)
  };
}

export async function fetchStockMeta(base: string, symbol: string): Promise<StockMetaPayload> {
  const payload = await getJson(base, `/api/meta?symbol=${encodeURIComponent(symbol)}`);
  return normalizeStockMeta(payload, symbol);
}

export async function fetchAllBoards(base: string): Promise<Record<IndexKey, BoardPayload>> {
  const keys: IndexKey[] = ['sox', 'ndx', 'ai', 'top10'];
  const entries = await Promise.all(keys.map(async (key) => [key, await fetchBoard(base, key)] as const));
  return Object.fromEntries(entries) as Record<IndexKey, BoardPayload>;
}
