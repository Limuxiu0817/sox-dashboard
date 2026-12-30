import type { PeriodKey, SessionQuote, StockRow } from './types';

export interface DisplayStockQuote extends SessionQuote {
  basis: number | null;
  basisLabel: '常规盘收盘' | '昨收';
  changeValue: number | null;
}

function finitePositive(value: number | null | undefined): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export function usesRegularCloseBasis(period: PeriodKey): boolean {
  return period === 'overnight' || period === 'post';
}

export function stockQuoteBasis(stock: Pick<StockRow, 'prevClose' | 'regular'> | null | undefined, period: PeriodKey): number | null {
  if (usesRegularCloseBasis(period)) {
    const regularClose = finitePositive(stock?.regular?.price);
    if (regularClose) return regularClose;
  }
  return finitePositive(stock?.prevClose);
}

export function displayStockQuote(stock: StockRow, period: PeriodKey): DisplayStockQuote {
  const quote = stock[period] || stock.full;
  const price = Number.isFinite(Number(quote?.price)) ? Number(quote.price) : null;
  const basis = stockQuoteBasis(stock, period);
  const changeValue = price !== null && basis ? price - basis : null;
  const changePct =
    changeValue !== null && basis
      ? (changeValue / basis) * 100
      : Number.isFinite(Number(quote?.changePct))
        ? Number(quote.changePct)
        : null;
  return {
    price,
    changePct,
    changeValue,
    high: quote?.high ?? null,
    low: quote?.low ?? null,
    time: quote?.time ?? null,
    label: quote?.label ?? null,
    basis,
    basisLabel: usesRegularCloseBasis(period) && finitePositive(stock.regular?.price) ? '常规盘收盘' : '昨收'
  };
}

export function inspectChangePct(price: number | null | undefined, basis: number | null | undefined): number | null {
  if (!Number.isFinite(price as number) || !Number.isFinite(basis as number) || Number(basis) <= 0) return null;
  return ((Number(price) - Number(basis)) / Number(basis)) * 100;
}
