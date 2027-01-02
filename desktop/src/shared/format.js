(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function formatPrice(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '--';
    return Number(value).toFixed(2);
  }

  function formatWeight(value) {
    return Number.isFinite(value) ? `${value.toFixed(2)}%` : '--';
  }

  function formatPct(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '--';
    const number = Number(value);
    const sign = number > 0 ? '+' : '';
    return `${sign}${number.toFixed(2)}%`;
  }

  function formatChangeValue(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '--';
    const sign = value > 0 ? '+' : '';
    return `${sign}${Number(value).toFixed(2)}`;
  }

  function formatInteger(value) {
    const number = Number(value);
    if (value === null || value === undefined || !Number.isFinite(number)) return '--';
    return Math.trunc(number).toString();
  }

  function formatMarketCap(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '--';
    if (value >= 1e12) return `${(value / 1e12).toFixed(2)}万亿`;
    if (value >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
    if (value >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
    return value.toFixed(0);
  }

  function metricClass(value) {
    if (value === null || value === undefined || value === 0) return 'flat';
    return value > 0 ? 'positive' : 'negative';
  }

  function formatBeijingDateTime(timestamp) {
    if (!timestamp) return '--';
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(new Date(timestamp));
  }

  function formatEtClock(timestamp) {
    if (!timestamp) return '--:--';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(timestamp));
  }

  function formatEtDateTime(timestamp) {
    if (!timestamp) return '--';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(timestamp));
  }

  function formatContribution(value) {
    if (!Number.isFinite(value)) return '--';
    return `${value.toFixed(3)} 百分点`;
  }

  function formatIndexTime(timestamp, multiDay) {
    if (!timestamp) return '--';
    if (multiDay) {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'America/New_York',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(new Date(timestamp));
    }
    return formatEtClock(timestamp);
  }

  return {
    isFiniteNumber,
    formatPrice,
    formatWeight,
    formatPct,
    formatChangeValue,
    formatInteger,
    formatMarketCap,
    metricClass,
    formatEtClock,
    formatEtDateTime,
    formatContribution,
    formatBeijingDateTime,
    formatIndexTime
  };
});
