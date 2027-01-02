import type { DisplayQuote, IndexKlinePayload, KlineRow } from './types';

const REPLAY_DAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'numeric',
  day: 'numeric'
});

export function isReplay(session: string | null | undefined, payload?: Pick<IndexKlinePayload, 'tradingDay'> | null): boolean {
  return session === 'closed' || payload?.tradingDay === false;
}

export function replayAnchor(payload?: Pick<IndexKlinePayload, 'bounds' | 'rows'> | null): number | null {
  const bounds = payload?.bounds;
  if (bounds && Number.isFinite(bounds.end)) return bounds.end - 60000;
  const rows = payload?.rows || [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (Number.isFinite(rows[index]?.ts)) return rows[index].ts;
  }
  if (bounds && Number.isFinite(bounds.start)) return bounds.start;
  return null;
}

function formatReplayDay(timestamp: number): string {
  const parts = REPLAY_DAY_FORMATTER.formatToParts(new Date(timestamp));
  const part = (type: string) => (parts.find((item) => item.type === type)?.value || '').padStart(2, '0');
  return `回放 ${part('month')}/${part('day')}`;
}

export function replayBadge(payload?: Pick<IndexKlinePayload, 'rows' | 'bounds' | 'multiDay'> | null): string {
  const last = payload?.rows?.at(-1);
  const day = last?.dayKey?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (day) return `回放 ${day[1]}/${day[2]}`;
  const timestamp = payload?.multiDay && last?.ts ? last.ts : replayAnchor(payload);
  if (!Number.isFinite(timestamp as number)) return '休市回放';
  return formatReplayDay(timestamp as number);
}

export function sessionBadge(options: {
  session?: string | null;
  sessionLabel?: string | null;
  payload?: IndexKlinePayload | null;
}): string {
  const closed = isReplay(options.session, options.payload);
  if (closed) return replayBadge(options.payload);
  return options.sessionLabel || '实时';
}

export function replayFullDay(payload: Pick<IndexKlinePayload, 'period' | 'multiDay' | 'days' | 'tradingDay'> | null, session?: string | null): boolean {
  if (!payload) return false;
  return isReplay(session, payload) && payload.period === 'full' && !payload.multiDay && !(Number(payload.days) > 1);
}

export function multiDayFullDay(payload: Pick<IndexKlinePayload, 'period' | 'multiDay' | 'days'> | null): boolean {
  return Boolean(payload && payload.period === 'full' && (payload.multiDay || Number(payload.days) > 1));
}

export function indexQuoteBasis(
  payload: Pick<IndexKlinePayload, 'period' | 'multiDay' | 'days' | 'tradingDay'> | null,
  session?: string | null,
  inspecting = false
): string {
  if (inspecting || !payload) return '';
  if (replayFullDay(payload, session)) return '官方收盘';
  if (isReplay(session, payload) && multiDayFullDay(payload)) return '全天结束价';
  return '';
}

export function chooseDefaultPeriod(indexKey: string, session?: string | null): 'pre' | 'regular' | 'post' | 'overnight' | 'full' {
  if (indexKey === 'top10') return 'full';
  if (session === 'pre' || session === 'regular' || session === 'post' || session === 'overnight' || session === 'full') {
    return session;
  }
  return 'full';
}

export function alertsPausedForSession(session?: string | null, marketOpen?: boolean | null): boolean {
  return session === 'closed' || marketOpen === false;
}

export function formatEtStamp(input?: string | number | null, now = Date.now()): string {
  if (typeof input === 'string' && input.trim()) {
    return input.includes('美东') ? input : `美东 ${input}`;
  }
  const ts = typeof input === 'number' && Number.isFinite(input) ? input : now;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date(ts));
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '--';
  return `美东 ${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`;
}

export function indexQuote(
  payload: IndexKlinePayload | null,
  session?: string | null,
  point?: Pick<KlineRow, 'close'> | null
): DisplayQuote {
  if (!payload) {
    return { price: null, preClose: null, changeValue: null, changePct: null };
  }
  if (replayFullDay(payload, session)) {
    const preClose = payload.regularPreClose ?? payload.preClose;
    const closePoint = [...payload.rows].reverse().find((row) => row.regularClosePoint)?.close ?? null;
    const price = point?.close ?? payload.regularClose ?? closePoint ?? null;
    const changeValue = Number.isFinite(price as number) && Number(preClose) > 0 ? Number(price) - Number(preClose) : null;
    const changePct = changeValue === null || !preClose ? null : (changeValue / Number(preClose)) * 100;
    return { price: price ?? null, preClose: preClose ?? null, changeValue, changePct };
  }
  const preClose = Number.isFinite(payload.preClose as number) ? payload.preClose : null;
  const price = point?.close ?? (Number.isFinite(payload.price as number) ? payload.price : null);
  const changeValue =
    Number.isFinite(payload.changeValue as number) && payload.changeValue !== null && !point
      ? payload.changeValue
      : preClose !== null && price !== null
        ? Number(price) - Number(preClose)
        : null;
  const changePct =
    Number.isFinite(payload.changePct as number) && payload.changePct !== null && !point
      ? payload.changePct
      : changeValue === null || !preClose
        ? null
        : (changeValue / Number(preClose)) * 100;
  return { price: price ?? null, preClose, changeValue, changePct };
}
