#!/usr/bin/env python3
import argparse
import json
import math
from datetime import datetime, timezone
from pathlib import Path

from futu import OpenQuoteContext, RET_OK, KLType, KL_FIELD, AuType, Session


LISTING_HISTORY = json.loads(Path(__file__).with_name("listing-history.json").read_text(encoding="utf8"))


class HistoryUnavailable(Exception):
    """No usable daily bars or corporate actions. The OpenD connection can be reused."""


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11111)
    parser.add_argument("--symbol", required=True)
    return parser.parse_args()


def split_market_code(symbol):
    raw = str(symbol or "").strip().upper()
    if raw.startswith("HK."):
        market, code = "HK", raw[3:]
    elif raw.endswith(".HK"):
        market, code = "HK", raw[:-3]
    elif raw.isdigit():
        market, code = "HK", raw
    else:
        market, code = "US", raw[3:] if raw.startswith("US.") else raw
    if market == "HK":
        code = "".join(ch for ch in code if ch.isdigit()).zfill(5)
    return market, code


def futu_code(symbol):
    market, code = split_market_code(symbol)
    return f"{market}.{code}"


def _finite_positive(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number) or number <= 0:
        return None
    return number


def _valid_range(high, low):
    high_value = _finite_positive(high)
    low_value = _finite_positive(low)
    if high_value is None or low_value is None or high_value < low_value:
        return None
    return {"high": high_value, "low": low_value}


def request_daily_kline(ctx, symbol, autype):
    market, _ = split_market_code(symbol)
    now = datetime.now(timezone.utc)
    result = ctx.request_history_kline(
        futu_code(symbol),
        start="1970-01-01 00:00:00",
        end=now.strftime("%Y-%m-%d %H:%M:%S"),
        ktype=KLType.K_DAY,
        autype=autype,
        session=Session.RTH if market == "HK" else Session.ALL,
        fields=[KL_FIELD.DATE_TIME, KL_FIELD.HIGH, KL_FIELD.LOW],
        max_count=None,  # The SDK fetches all pages, 1,000 daily bars at a time.
    )
    ret = result[0]
    data = result[1] if len(result) > 1 else None
    if ret != RET_OK or data is None or len(data) == 0:
        if autype == AuType.NONE:
            reason = f"ret={ret}" if ret != RET_OK else "empty"
            raise HistoryUnavailable(f"request_history_kline(NONE): {reason}")
        return None
    return data


def range_from_kline(data):
    if data is None or len(data) == 0:
        return None
    high = None
    low = None
    for raw_high, raw_low in zip(data["high"].tolist(), data["low"].tolist()):
        high_value = _finite_positive(raw_high)
        low_value = _finite_positive(raw_low)
        if high_value is None or low_value is None:
            return None
        high = high_value if high is None else max(high, high_value)
        low = low_value if low is None else min(low, low_value)
    return _valid_range(high, low)


def rehab_split_events(ctx, symbol, archive=None):
    getter = getattr(ctx, "get_rehab", None)
    if getter is None:
        raise HistoryUnavailable("get_rehab: unsupported")
    ret, data = getter(futu_code(symbol))
    if ret != RET_OK:
        raise HistoryUnavailable(f"get_rehab: ret={ret}")
    if data is None or len(data) == 0:
        raise HistoryUnavailable("get_rehab: empty")
    events = []
    # Older OpenD histories may omit a consolidation. Use the verified share
    # counts through the archive date, then apply subsequent OpenD splits once.
    if archive:
        for period in archive["periods"][1:]:
            new, old = period["shares"]
            events.append({"date": period["start"], "factorA": old / new})
    for _, row in data.iterrows():
        date = str(row.get("ex_div_date") or "")[:10]
        if not date or (archive and date <= archive["coverageEnd"]):
            continue
        if archive and "split_ratio" in row:
            ratio = _finite_positive(row.get("split_ratio"))
            if not ratio:  # Cash dividends have no share ratio.
                continue
            factor_a = 1.0 / ratio
        else:  # Keep the existing factor-A basis for other securities.
            factor_a = _finite_positive(row.get("forward_adj_factorA"))
        if factor_a is not None:
            events.append({"date": date, "factorA": factor_a})
    events.sort(key=lambda item: item["date"])
    return events


def split_adjusted_range(data, events):
    if data is None or len(data) == 0:
        return None
    high = None
    low = None
    for time_key, high_value, low_value in zip(data["time_key"], data["high"], data["low"]):
        date = str(time_key or "")[:10]
        raw_high = _finite_positive(high_value)
        raw_low = _finite_positive(low_value)
        if not date or raw_high is None or raw_low is None:
            return None
        factor = 1.0
        for event in events:
            if event["date"] > date:
                factor *= event["factorA"]
        adj_high = raw_high * factor
        adj_low = raw_low * factor
        if not math.isfinite(adj_high) or not math.isfinite(adj_low) or adj_low <= 0:
            return None
        high = adj_high if high is None else max(high, adj_high)
        low = adj_low if low is None else min(low, adj_low)
    return _valid_range(high, low)


def fetch_history_range(ctx, symbol):
    archive = LISTING_HISTORY.get(split_market_code(symbol)[1])
    # Preserve positive QFQ ranges for other stocks. For archived listings use
    # the same split-only basis as the stored periods, even if QFQ is positive.
    data = None if archive else request_daily_kline(ctx, symbol, AuType.QFQ)
    result = range_from_kline(data)
    if not result:
        data = request_daily_kline(ctx, symbol, AuType.NONE)
        result = split_adjusted_range(data, rehab_split_events(ctx, symbol, archive))
    if not result:
        return None
    return {
        **result,
        "coverageStart": str(data["time_key"].min())[:10],
        "coverageEnd": str(data["time_key"].max())[:10],
    }


def main():
    args = parse_args()
    symbol = args.symbol.strip().upper()
    ctx = OpenQuoteContext(host=args.host, port=args.port)
    try:
        meta = fetch_history_range(ctx, symbol)
        if not meta:
            print(json.dumps({"ok": False, "symbol": symbol}, ensure_ascii=False))
            return 0
        print(json.dumps({"ok": True, "symbol": symbol, **meta}, ensure_ascii=False))
        return 0
    except HistoryUnavailable as exc:
        print(json.dumps({"ok": False, "symbol": symbol, "error": str(exc)}))
        return 0
    finally:
        ctx.close()


if __name__ == "__main__":
    raise SystemExit(main())
