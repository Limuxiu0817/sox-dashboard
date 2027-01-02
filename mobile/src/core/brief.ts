import { formatChange, formatPct, formatPrice } from './format';
import { boardContributionSummary } from './contribution';
import { formatEtStamp, indexQuote, replayBadge, isReplay } from './replay';
import { stockQuote } from './normalize';
import type { BoardPayload, IndexKey, IndexKlinePayload, PeriodKey } from './types';
import { INDEX_NAMES, INDEX_SHORT, PERIOD_NAMES } from './types';

export interface BoardBriefInput {
  indexKey: IndexKey;
  board: BoardPayload | null;
  kline: IndexKlinePayload | null;
}

export interface SessionBrief {
  title: string;
  sessionLabel: string;
  replay: string | null;
  lines: string[];
  text: string;
  generatedAt: number;
}

function breadth(board: BoardPayload | null, period: PeriodKey) {
  const stocks = board?.stocks || [];
  let up = 0;
  let down = 0;
  let flat = 0;
  for (const stock of stocks) {
    const change = stockQuote(stock, period).changePct;
    if (change == null) continue;
    if (change === 0) flat += 1;
    else if (change > 0) up += 1;
    else down += 1;
  }
  return { up, down, flat, total: stocks.length };
}

function breadthLabel(stats: { up: number; down: number; flat: number; total: number }) {
  if (!stats.total || stats.up + stats.down + stats.flat === 0) return '涨 -- · 跌 -- · 平 --';
  return `涨 ${stats.up} · 跌 ${stats.down} · 平 ${stats.flat} / ${stats.total}`;
}

export function generateSessionBrief(
  boards: BoardBriefInput[],
  period: PeriodKey,
  now = Date.now()
): SessionBrief {
  const lines: string[] = [];
  const first = boards[0];
  const session = first?.board?.session || 'closed';
  const closed = isReplay(session, first?.kline);
  const replay = closed ? replayBadge(first?.kline) : null;
  const sessionLabel = closed ? replay || '休市回放' : first?.board?.sessionLabel || PERIOD_NAMES[period];
  lines.push(`【零点波动】${PERIOD_NAMES[period]}盯盘简报`);
  lines.push(`时段：${sessionLabel}${first?.board?.etTime ? ` · 美东 ${first.board.etTime}` : ''}`);

  for (const item of boards) {
    const quote = indexQuote(item.kline, item.board?.session);
    const stats = breadth(item.board, period);
    const ranked = item.board ? boardContributionSummary(item.board.stocks, period, item.kline, item.board.session) : null;
    const leader = ranked?.leaders[0];
    const laggard = ranked?.laggards[0];
    const multiDay = Boolean(item.kline?.multiDay) || Number(item.kline?.days) > 1;
    const klineBreadthMissing = multiDay && (item.kline?.advances == null || item.kline?.declines == null);
    lines.push(
      `${INDEX_SHORT[item.indexKey]} ${INDEX_NAMES[item.indexKey]} ${formatPrice(quote.price)} ${formatChange(quote.changeValue)} / ${formatPct(quote.changePct)}`
    );
    lines.push(
      klineBreadthMissing
        ? '  涨 -- · 跌 --'
        : item.kline?.advances != null && item.kline?.declines != null
          ? `  涨 ${item.kline.advances} · 跌 ${item.kline.declines}`
          : `  ${breadthLabel(stats)}`
    );
    if (leader) lines.push(`  拉升 ${leader.symbol} ${formatPct(leader.changePct)} 贡献 ${leader.contributionPct.toFixed(3)} 百分点`);
    if (laggard) lines.push(`  拖累 ${laggard.symbol} ${formatPct(laggard.changePct)} 贡献 ${laggard.contributionPct.toFixed(3)} 百分点`);
  }

  const stamp = formatEtStamp(first?.board?.etTime, now);
  lines.push(closed ? `行情时间：${replay || '休市回放'} · 采样 ${stamp}` : `行情时间：${stamp}`);
  if (replay) lines.push(`休市口径：${replay}，全天主值对齐官方收盘价。`);
  lines.push('行情仅供观察，不构成投资建议。');

  return {
    title: '零点波动盯盘简报',
    sessionLabel,
    replay,
    lines,
    text: lines.join('\n'),
    generatedAt: now
  };
}

export interface ShareCardModel {
  title: string;
  subtitle: string;
  badge: string;
  stamp: string;
  rows: Array<{ label: string; price: string; change: string; changePct: number | null }>;
  footer: string;
}

export function buildShareCardModel(boards: BoardBriefInput[], period: PeriodKey): ShareCardModel {
  const first = boards[0];
  const closed = isReplay(first?.board?.session, first?.kline);
  const badge = closed ? replayBadge(first?.kline) : first?.board?.sessionLabel || PERIOD_NAMES[period];
  const stamp = formatEtStamp(first?.board?.etTime);
  return {
    title: '零点波动',
    subtitle: `${PERIOD_NAMES[period]}行情速览`,
    badge,
    stamp: closed ? `${badge} · 采样 ${stamp}` : stamp,
    rows: boards.map((item) => {
      const quote = indexQuote(item.kline, item.board?.session);
      return {
        label: `${INDEX_SHORT[item.indexKey]} · ${INDEX_NAMES[item.indexKey]}`,
        price: formatPrice(quote.price),
        change: `${formatChange(quote.changeValue)}  ${formatPct(quote.changePct)}`,
        changePct: quote.changePct
      };
    }),
    footer: 'limuxiu.xyz · 个人数据轨迹观察'
  };
}
