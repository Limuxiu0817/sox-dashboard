export function acceptResponse(
  requestSeq: number,
  currentSeq: number,
  expected: Record<string, string | number | null | undefined>,
  actual: Record<string, string | number | null | undefined>
): boolean {
  if (requestSeq !== currentSeq) return false;
  return Object.keys(expected).every((key) => expected[key] === actual[key]);
}

export function shouldRetryStale(payload: { stale?: boolean; rows?: unknown[] } | null | undefined): boolean {
  return Boolean(payload?.stale);
}

export function preferFreshKline<T extends { stale?: boolean; rows?: unknown[] }>(first: T, second: T | null): T {
  if (!shouldRetryStale(first)) return first;
  if (second && Array.isArray(second.rows) && second.rows.length) return second;
  return first;
}

export function missingBriefKlineKeys(
  cachedKeys: Iterable<string>,
  indexes: string[],
  period: string,
  days: number
): string[] {
  const have = new Set(cachedKeys);
  return indexes
    .filter((index) => index !== 'top10')
    .map((index) => `${index}:${period}:${days}`)
    .filter((key) => !have.has(key));
}

export function defaultAlertThreshold(kind: string, price: number | null | undefined): number {
  if (kind === 'change_pct') return 3;
  if (kind === 'spike') return 1.2;
  const base = Number(price);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const factor = kind === 'price_below' ? 0.97 : 1.03;
  return Number((base * factor).toFixed(base >= 100 ? 2 : 3));
}

export function alertReferencePrice(
  kind: string,
  indexPrice: number | null | undefined,
  stockPrice: number | null | undefined
): number | null {
  if (kind === 'change_pct' || kind === 'spike') return null;
  const price = Number(stockPrice ?? indexPrice);
  return Number.isFinite(price) && price > 0 ? price : null;
}
