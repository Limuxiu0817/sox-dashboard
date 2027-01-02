(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZPW = Object.assign(root.ZPW || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const CLOSED_REPLAY_WARNING = '当前休市，展示最近交易日历史走势';
  const REPLAY_DAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'numeric',
    day: 'numeric'
  });

  function replayAnchor(payload) {
    const bounds = payload?.bounds;
    if (bounds && Number.isFinite(bounds.end)) return bounds.end - 60000;
    const rows = payload?.rows || [];
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (Number.isFinite(rows[index]?.ts)) return rows[index].ts;
    }
    if (bounds && Number.isFinite(bounds.start)) return bounds.start;
    return null;
  }

  function replayDateLabel(payload) {
    const timestamp = replayAnchor(payload);
    if (!timestamp) return '';
    const parts = REPLAY_DAY_FORMATTER.formatToParts(new Date(timestamp));
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    if (!month || !day) return '';
    return `${Number(month)}月${Number(day)}日`;
  }

  function resolveIndexBreadth(kline, stocks, period, days) {
    if (days > 1 || kline?.multiDay) {
      return {
        advances: Number.isFinite(kline?.advances) ? kline.advances : null,
        declines: Number.isFinite(kline?.declines) ? kline.declines : null,
        unchanged: Number.isFinite(kline?.unchanged) ? kline.unchanged : null
      };
    }
    if (kline && Number.isFinite(kline.advances)) {
      return {
        advances: kline.advances,
        declines: kline.declines,
        unchanged: kline.unchanged
      };
    }
    let advances = 0;
    let declines = 0;
    let unchanged = 0;
    for (const stock of stocks || []) {
      const change = stock?.[period]?.changePct ?? stock?.full?.changePct;
      if (!Number.isFinite(change)) continue;
      if (change > 0) advances += 1;
      else if (change < 0) declines += 1;
      else unchanged += 1;
    }
    return { advances, declines, unchanged };
  }

  function formatMarketNotice(payload, options = {}) {
    if (options.multiDay && options.session === 'closed') {
      return CLOSED_REPLAY_WARNING;
    }
    const warning = payload?.warning || '';
    if (!warning) return '';
    if (warning === CLOSED_REPLAY_WARNING || warning.startsWith('当前休市，展示最近交易日')) {
      const date = replayDateLabel(payload);
      return date ? `当前休市，展示 ${date} 走势` : CLOSED_REPLAY_WARNING;
    }
    return warning;
  }

  function isReplay(session, payload) {
    return session === 'closed' || payload?.tradingDay === false;
  }

  function replayBadge(payload) {
    const last = payload?.rows?.at(-1);
    const day = last?.dayKey?.match(/^\d{4}-(\d{2})-(\d{2})$/);
    if (day) return `回放 ${day[1]}/${day[2]}`;
    const timestamp = payload?.multiDay && last?.ts ? last.ts : replayAnchor(payload);
    if (!Number.isFinite(timestamp)) return '休市回放';
    const parts = REPLAY_DAY_FORMATTER.formatToParts(new Date(timestamp));
    const part = (type) => parts.find((item) => item.type === type).value.padStart(2, '0');
    return `回放 ${part('month')}/${part('day')}`;
  }

  function sessionBadgeText(session, sessionLabel, payload) {
    if (isReplay(session, payload)) return replayBadge(payload);
    return sessionLabel || '休市';
  }

  function replayFullDay(session, payload) {
    return (
      isReplay(session, payload) &&
      payload?.period === 'full' &&
      !payload?.multiDay &&
      !(payload?.days > 1)
    );
  }

  function multiDayFullDay(payload) {
    return payload?.period === 'full' && (Boolean(payload.multiDay) || Number(payload.days) > 1);
  }

  function indexQuoteBasis(session, payload, inspecting = false) {
    if (inspecting || !payload) return '';
    if (replayFullDay(session, payload)) return '官方收盘';
    if (isReplay(session, payload) && multiDayFullDay(payload)) return '全天结束价';
    return '';
  }

  function indexQuote(session, payload, point) {
    if (!replayFullDay(session, payload)) {
      const preClose = Number.isFinite(payload?.preClose) ? payload.preClose : null;
      const price = Number.isFinite(payload?.price) ? payload.price : null;
      const changePct = Number.isFinite(payload?.changePct) ? payload.changePct : null;
      const changeValue =
        Number.isFinite(payload?.changeValue) && payload.changeValue !== null
          ? payload.changeValue
          : preClose !== null && price !== null
            ? price - preClose
            : null;
      return { price, preClose, changeValue, changePct };
    }
    const preClose = payload.regularPreClose ?? payload.preClose;
    const price =
      point?.close ??
      payload.regularClose ??
      payload.rows?.findLast?.((row) => row.regularClosePoint)?.close ??
      (Array.isArray(payload.rows)
        ? [...payload.rows].reverse().find((row) => row.regularClosePoint)?.close
        : null) ??
      null;
    const changeValue = Number.isFinite(price) && preClose > 0 ? price - preClose : null;
    const changePct = changeValue === null ? null : (changeValue / preClose) * 100;
    return { price, preClose, changeValue, changePct };
  }

  function chooseDefaultPeriod(indexKey, session) {
    if (indexKey === 'top10') return 'full';
    if (session && ['pre', 'regular', 'post', 'overnight', 'full'].includes(session)) return session;
    return 'full';
  }

  function pollIntervalMs(options = {}) {
    const hidden = Boolean(options.hidden || options.minimized);
    if (hidden) return options.hiddenMs || 15000;
    const session = options.session;
    if (session && session !== 'closed') return options.liveMs || 1500;
    return options.idleMs || 10000;
  }

  return {
    CLOSED_REPLAY_WARNING,
    replayAnchor,
    replayDateLabel,
    formatMarketNotice,
    resolveIndexBreadth,
    isReplay,
    replayBadge,
    sessionBadgeText,
    replayFullDay,
    multiDayFullDay,
    indexQuoteBasis,
    indexQuote,
    chooseDefaultPeriod,
    pollIntervalMs
  };
});
