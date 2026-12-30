(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function finitePositive(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function usesRegularCloseBasis(period) {
    return period === 'overnight' || period === 'post';
  }

  function stockQuoteBasis(stock, period) {
    if (usesRegularCloseBasis(period)) {
      const regularClose = finitePositive(stock?.regular?.price);
      if (regularClose) return regularClose;
    }
    return finitePositive(stock?.prevClose);
  }

  function displayStockQuote(stock, period) {
    const quote = stock?.[period] || stock?.full || {};
    const price = Number.isFinite(Number(quote.price)) ? Number(quote.price) : null;
    const basis = stockQuoteBasis(stock, period);
    const changeValue = price !== null && basis ? price - basis : null;
    const changePct =
      changeValue !== null && basis
        ? (changeValue / basis) * 100
        : Number.isFinite(Number(quote.changePct))
          ? Number(quote.changePct)
          : null;
    return {
      price,
      basis,
      basisLabel: usesRegularCloseBasis(period) && finitePositive(stock?.regular?.price) ? '常规盘收盘' : '昨收',
      changeValue,
      changePct,
      high: quote.high ?? null,
      low: quote.low ?? null
    };
  }

  return { usesRegularCloseBasis, stockQuoteBasis, displayStockQuote };
});
