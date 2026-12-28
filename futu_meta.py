#!/usr/bin/env python3
import argparse
import json
import math
from datetime import datetime, timezone

from futu import OpenQuoteContext, RET_OK, KLType, AuType, Session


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
        max_count=100000,
    )
    ret = result[0]
    data = result[1] if len(result) > 1 else None
    if ret != RET_OK or data is None or len(data) == 0:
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


def rehab_split_events(ctx, symbol):
    getter = getattr(ctx, "get_rehab", None)
    if getter is None:
        return []
    ret, data = getter(futu_code(symbol))
    if ret != RET_OK or data is None or len(data) == 0:
        return []
    events = []
    for _, row in data.iterrows():
        date = str(row.get("ex_div_date") or "")[:10]
        factor_a = _finite_positive(row.get("forward_adj_factorA"))
        if not date or factor_a is None:
            continue
        events.append({"date": date, "factorA": factor_a})
    events.sort(key=lambda item: item["date"])
    return events


def split_adjusted_range(data, events):
    if data is None or len(data) == 0:
        return None
    high = None
    low = None
    for _, row in data.iterrows():
        date = str(row.get("time_key") or "")[:10]
        raw_high = _finite_positive(row.get("high"))
        raw_low = _finite_positive(row.get("low"))
        if not date or raw_high is None or raw_low is None:
            continue
        factor = 1.0
        for event in events:
            if event["date"] > date:
                factor *= event["factorA"]
        adj_high = raw_high * factor
        adj_low = raw_low * factor
        if not math.isfinite(adj_high) or not math.isfinite(adj_low) or adj_low <= 0:
            continue
        high = adj_high if high is None else max(high, adj_high)
        low = adj_low if low is None else min(low, adj_low)
    return _valid_range(high, low)


def fetch_history_range(ctx, symbol):
    qfq = range_from_kline(request_daily_kline(ctx, symbol, AuType.QFQ))
    if qfq:
        return qfq
    raw = request_daily_kline(ctx, symbol, AuType.NONE)
    repaired = split_adjusted_range(raw, rehab_split_events(ctx, symbol))
    if repaired:
        return repaired
    return range_from_kline(raw)


def main():
    args = parse_args()
    symbol = args.symbol.strip().upper()
    ctx = OpenQuoteContext(host=args.host, port=args.port)
    try:
        meta = fetch_history_range(ctx, symbol)
        if not meta:
            print(json.dumps({"ok": False, "symbol": symbol}, ensure_ascii=False))
            return 0
        print(
            json.dumps(
                {"ok": True, "symbol": symbol, "high": meta["high"], "low": meta["low"]},
                ensure_ascii=False,
            )
        )
        return 0
    finally:
        ctx.close()


if __name__ == "__main__":
    raise SystemExit(main())
