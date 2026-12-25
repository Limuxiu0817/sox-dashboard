import { normalizeBoardPayload, normalizeIndexKline, normalizeStockKline } from './normalize';
import type { BoardPayload, IndexKey, IndexKlinePayload, PeriodKey, StockKlinePayload } from './types';
import { DEFAULT_API_BASE } from './types';

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

async function getJson(base: string, path: string): Promise<unknown> {
  const response = await fetch(joinUrl(base || DEFAULT_API_BASE, path), { cache: 'no-store' });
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
  const payload = await getJson(
    base,
    `/api/kline?index=${encodeURIComponent(index)}&symbol=${encodeURIComponent(symbol)}&period=${encodeURIComponent(period)}`
  );
  return normalizeStockKline(payload, symbol);
}

export async function fetchAllBoards(base: string): Promise<Record<IndexKey, BoardPayload>> {
  const keys: IndexKey[] = ['sox', 'ndx', 'ai', 'top10'];
  const entries = await Promise.all(keys.map(async (key) => [key, await fetchBoard(base, key)] as const));
  return Object.fromEntries(entries) as Record<IndexKey, BoardPayload>;
}
