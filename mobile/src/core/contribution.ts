import type { ContributionRow, IndexKlinePayload, PeriodKey, StockRow } from './types';
import { stockQuote } from './normalize';
import { indexQuote } from './replay';

export function contributionPct(weight: number | null, changePct: number | null): number | null {
  if (!Number.isFinite(weight as number) || !Number.isFinite(changePct as number)) return null;
  return Number(weight) * Number(changePct);
}

export function contributionPoints(indexLevel: number | null, weight: number | null, changePct: number | null): number | null {
  const pct = contributionPct(weight, changePct);
  if (pct == null || !Number.isFinite(indexLevel as number)) return null;
  return (Number(indexLevel) * pct) / 100;
}

export function rankContributions(
  stocks: StockRow[],
  period: PeriodKey,
  indexLevel: number | null = null
): { leaders: ContributionRow[]; laggards: ContributionRow[]; all: ContributionRow[] } {
  const all: ContributionRow[] = [];
  for (const stock of stocks) {
    const quote = stockQuote(stock, period);
    const weight = stock.indexWeight;
    const changePct = quote.changePct;
    const contrib = contributionPct(weight, changePct);
    if (contrib == null || weight == null || changePct == null) continue;
    all.push({
      symbol: stock.symbol,
      name: stock.name,
      category: stock.category,
      weight,
      weightPct: stock.indexWeightPct ?? weight * 100,
      changePct,
      contributionPct: contrib,
      contributionPoints: contributionPoints(indexLevel, weight, changePct)
    });
  }
  all.sort((a, b) => b.contributionPct - a.contributionPct);
  const leaders = all.filter((row) => row.contributionPct > 0).slice(0, 8);
  const laggards = all
    .filter((row) => row.contributionPct < 0)
    .slice()
    .reverse()
    .slice(0, 8);
  return { leaders, laggards, all };
}

export function boardContributionSummary(
  stocks: StockRow[],
  period: PeriodKey,
  kline: IndexKlinePayload | null,
  session?: string | null
) {
  const quote = indexQuote(kline, session);
  const ranked = rankContributions(stocks, period, quote.price);
  const net = ranked.all.reduce((sum, row) => sum + row.contributionPct, 0);
  return { ...ranked, net, quote };
}
