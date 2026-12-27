(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ChartFeatures = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DEFAULT_TICK_COUNT = 49;
  const MUTE_KEY = 'sox-scrubber-muted';
  const CLICK_THROTTLE_MS = 20;
  const NICE_BUCKETS = [60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 60 * 60_000];
  const ET_CLOCK = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const ET_DAY = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: '2-digit',
    day: '2-digit'
  });
  const HK_CLOCK = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  function clampRatio(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }

  function tickIndexForRatio(ratio, tickCount = DEFAULT_TICK_COUNT) {
    const count = Math.max(2, Math.floor(tickCount));
    return Math.round(clampRatio(ratio) * (count - 1));
  }

  function ratioForTick(tick, tickCount = DEFAULT_TICK_COUNT) {
    const count = Math.max(2, Math.floor(tickCount));
    const index = Math.min(count - 1, Math.max(0, Math.round(tick)));
    return index / (count - 1);
  }

  function crossedDetent(previousTick, nextTick) {
    return previousTick != null && previousTick !== nextTick;
  }

  function sessionTimeLabel(ts, market = 'US') {
    if (!Number.isFinite(ts)) return '--:--';
    const formatter = market === 'HK' ? HK_CLOCK : ET_CLOCK;
    return formatter.format(new Date(ts));
  }

  function sessionDateLabel(ts) {
    if (!Number.isFinite(ts)) return '';
    const parts = ET_DAY.formatToParts(new Date(ts));
    const month = parts.find((part) => part.type === 'month')?.value || '';
    const day = parts.find((part) => part.type === 'day')?.value || '';
    if (!month || !day) return '';
    return `${month}/${day}`;
  }

  function inspectClockLabel(ts, options = {}) {
    const time = sessionTimeLabel(ts, options.market);
    const zone = options.market === 'HK' ? '香港' : '美东';
    if (options.multiDay) {
      const date = options.dayKey && /^\d{4}-(\d{2})-(\d{2})$/.test(options.dayKey)
        ? `${options.dayKey.slice(5, 7)}/${options.dayKey.slice(8, 10)}`
        : sessionDateLabel(ts);
      return date ? `回看 ${date} ${time} ${zone}` : `回看 ${time} ${zone}`;
    }
    return `回看 ${time} ${zone}`;
  }

  function rowIndexForRatio(rows, bounds, ratio) {
    if (!rows || !rows.length) return -1;
    const start = bounds?.start ?? rows[0].ts;
    const end = bounds?.end ?? rows[rows.length - 1].ts;
    const target = start + clampRatio(ratio) * Math.max(1, end - start);
    let best = 0;
    let bestDist = Infinity;
    rows.forEach((row, index) => {
      const dist = Math.abs(row.ts - target);
      if (dist < bestDist) {
        best = index;
        bestDist = dist;
      }
    });
    return best;
  }

  function rowIndexForX(rows, xAt, x) {
    if (!rows || !rows.length || typeof xAt !== 'function') return -1;
    let best = 0;
    let bestDist = Infinity;
    rows.forEach((row, index) => {
      const dist = Math.abs(xAt(row.ts) - x);
      if (dist < bestDist) {
        best = index;
        bestDist = dist;
      }
    });
    return best;
  }

  function ratioForRow(rows, bounds, rowIndex) {
    if (!rows || !rows.length || rowIndex < 0) return 1;
    const start = bounds?.start ?? rows[0].ts;
    const end = bounds?.end ?? rows[rows.length - 1].ts;
    const ts = rows[Math.min(rows.length - 1, rowIndex)]?.ts ?? end;
    return clampRatio((ts - start) / Math.max(1, end - start));
  }

  function createInspectState(tickCount = DEFAULT_TICK_COUNT) {
    return { active: false, ratio: 1, tick: Math.max(2, tickCount) - 1, rowIndex: -1 };
  }

  function beginInspect(rows, bounds, ratio, tickCount = DEFAULT_TICK_COUNT, xAt = null, x = null) {
    const nextRatio = clampRatio(ratio);
    const rowIndex =
      typeof xAt === 'function' && Number.isFinite(x)
        ? rowIndexForX(rows, xAt, x)
        : rowIndexForRatio(rows, bounds, nextRatio);
    return {
      active: true,
      ratio: nextRatio,
      tick: tickIndexForRatio(nextRatio, tickCount),
      rowIndex
    };
  }

  function moveInspect(previous, rows, bounds, ratio, tickCount = DEFAULT_TICK_COUNT, xAt = null, x = null) {
    const next = beginInspect(rows, bounds, ratio, tickCount, xAt, x);
    return { state: next, crossed: crossedDetent(previous?.active ? previous.tick : null, next.tick) };
  }

  function endInspect(tickCount = DEFAULT_TICK_COUNT) {
    return createInspectState(tickCount);
  }

  function springRatio(from, t) {
    const start = clampRatio(from);
    const progress = Math.min(1, Math.max(0, Number(t) || 0));
    const eased = 1 - Math.pow(1 - progress, 3);
    return start + (1 - start) * eased;
  }

  function finiteNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function rowHasRange(row) {
    const high = finiteNumber(row?.high);
    const low = finiteNumber(row?.low);
    return high !== null && low !== null && high > low;
  }

  function hasNativeOhlc(rows) {
    if (!rows || !rows.length) return false;
    const ranged = rows.filter(rowHasRange).length;
    return ranged / rows.length >= 0.35;
  }

  function chooseBucketMs(rows, targetBars = 56) {
    if (!rows || rows.length < 2) return 5 * 60_000;
    const span = Math.max(60_000, rows[rows.length - 1].ts - rows[0].ts);
    const raw = span / Math.max(8, targetBars);
    return NICE_BUCKETS.find((bucket) => bucket >= raw) ?? NICE_BUCKETS[NICE_BUCKETS.length - 1];
  }

  function dayKeyOf(row) {
    if (row?.dayKey) return String(row.dayKey);
    if (!Number.isFinite(row?.ts)) return '';
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date(row.ts));
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    return year && month && day ? `${year}-${month}-${day}` : '';
  }

  function candleFromGroup(group, bucketStart) {
    const first = group[0];
    const last = group[group.length - 1];
    const open = finiteNumber(first.open) ?? first.close;
    const highs = group.map((row) => finiteNumber(row.high) ?? row.close).filter((value) => value !== null);
    const lows = group.map((row) => finiteNumber(row.low) ?? row.close).filter((value) => value !== null);
    return {
      time: last.time,
      ts: last.ts,
      open,
      high: Math.max(...highs, open, last.close),
      low: Math.min(...lows, open, last.close),
      close: last.close,
      volume: group.reduce((sum, row) => sum + (Number(row.volume) || 0), 0) || null,
      dayKey: last.dayKey || dayKeyOf(last),
      regularClosePoint: group.some((row) => row.regularClosePoint),
      sessionBase: last.sessionBase ?? first.sessionBase ?? null,
      bucketStart
    };
  }

  function aggregateCandles(rows, bucketMs = chooseBucketMs(rows)) {
    if (!rows || !rows.length) return [];
    const candles = [];
    let group = [];
    let currentDay = null;
    let currentBucket = null;
    const flush = () => {
      if (!group.length) return;
      candles.push(candleFromGroup(group, currentBucket));
      group = [];
    };
    for (const row of rows) {
      if (!Number.isFinite(row?.ts) || !Number.isFinite(row?.close)) continue;
      const day = dayKeyOf(row);
      const bucket = Math.floor(row.ts / bucketMs) * bucketMs;
      if (group.length && (day !== currentDay || bucket !== currentBucket)) flush();
      currentDay = day;
      currentBucket = bucket;
      group.push(row);
    }
    flush();
    return candles;
  }

  function normalizeNativeCandle(row) {
    const close = row.close;
    const open = finiteNumber(row.open) ?? close;
    const high = finiteNumber(row.high) ?? Math.max(open, close);
    const low = finiteNumber(row.low) ?? Math.min(open, close);
    return {
      ...row,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close
    };
  }

  function toCandleRows(rows, targetBars = 56) {
    if (!rows || !rows.length) return [];
    const days = new Set(rows.map(dayKeyOf).filter(Boolean));
    if (hasNativeOhlc(rows) && rows.length <= targetBars + 8) {
      return rows.map(normalizeNativeCandle);
    }
    if (days.size > 1) {
      const perDay = Math.max(8, Math.round(targetBars / days.size));
      const candles = [];
      let current = [];
      let currentDay = null;
      const flushDay = () => {
        if (!current.length) return;
        candles.push(...aggregateCandles(current, chooseBucketMs(current, perDay)));
        current = [];
      };
      for (const row of rows) {
        const day = dayKeyOf(row);
        if (current.length && day !== currentDay) flushDay();
        currentDay = day;
        current.push(row);
      }
      flushDay();
      return candles;
    }
    return aggregateCandles(rows, chooseBucketMs(rows, targetBars));
  }

  function displayRows(rows, mode, targetBars = 56) {
    return mode === 'candle' ? toCandleRows(rows, targetBars) : rows || [];
  }

  function candleOhlc(row) {
    if (!row) return null;
    const close = finiteNumber(row.close);
    if (close === null) return null;
    const open = finiteNumber(row.open) ?? close;
    const high = finiteNumber(row.high) ?? Math.max(open, close);
    const low = finiteNumber(row.low) ?? Math.min(open, close);
    return { open, high, low, close };
  }

  function formatPrice(value) {
    return Number.isFinite(value) ? Number(value).toFixed(2) : '--';
  }

  function formatOhlcLabel(row) {
    const ohlc = candleOhlc(row);
    if (!ohlc) return '';
    return `开 ${formatPrice(ohlc.open)}  高 ${formatPrice(ohlc.high)}  低 ${formatPrice(ohlc.low)}  收 ${formatPrice(ohlc.close)}`;
  }

  function readMute(storage) {
    try {
      return storage?.getItem?.(MUTE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writeMute(storage, muted) {
    try {
      storage?.setItem?.(MUTE_KEY, muted ? '1' : '0');
    } catch {
      /* ignore quota / private mode */
    }
    return Boolean(muted);
  }

  function createClickGate(minIntervalMs = CLICK_THROTTLE_MS) {
    let last = -Infinity;
    return {
      shouldPlay(now) {
        const stamp = Number.isFinite(now) ? now : Date.now();
        if (stamp - last < minIntervalMs) return false;
        last = stamp;
        return true;
      }
    };
  }

  function inspectQuoteFromPoint(price, preClose) {
    const nextPrice = finiteNumber(price);
    const base = finiteNumber(preClose);
    const changeValue = nextPrice !== null && base !== null && base > 0 ? nextPrice - base : null;
    const changePct = changeValue === null ? null : (changeValue / base) * 100;
    return { price: nextPrice, preClose: base, changeValue, changePct };
  }

  function restoreHeadline(liveQuote) {
    return {
      price: liveQuote?.price ?? null,
      preClose: liveQuote?.preClose ?? null,
      changeValue: liveQuote?.changeValue ?? null,
      changePct: liveQuote?.changePct ?? null,
      inspecting: false
    };
  }

  function inspectPointerIntent(source, type, options = {}) {
    if (source !== 'scrubber') return 'ignore';
    const dragging = Boolean(options.dragging);
    if (type === 'pointerdown') {
      const pointerType = options.pointerType || 'mouse';
      if (pointerType === 'mouse' && Number(options.button) !== 0) return 'ignore';
      return 'start';
    }
    if (type === 'pointermove') return dragging ? 'move' : 'ignore';
    if (type === 'pointerup' || type === 'pointercancel' || type === 'lostpointercapture') {
      return dragging ? 'end' : 'ignore';
    }
    return 'ignore';
  }

  return {
    DEFAULT_TICK_COUNT,
    MUTE_KEY,
    CLICK_THROTTLE_MS,
    clampRatio,
    tickIndexForRatio,
    ratioForTick,
    crossedDetent,
    sessionTimeLabel,
    sessionDateLabel,
    inspectClockLabel,
    rowIndexForRatio,
    rowIndexForX,
    ratioForRow,
    createInspectState,
    beginInspect,
    moveInspect,
    endInspect,
    springRatio,
    rowHasRange,
    hasNativeOhlc,
    chooseBucketMs,
    dayKeyOf,
    aggregateCandles,
    toCandleRows,
    displayRows,
    candleOhlc,
    formatOhlcLabel,
    readMute,
    writeMute,
    createClickGate,
    inspectQuoteFromPoint,
    restoreHeadline,
    inspectPointerIntent
  };
});
