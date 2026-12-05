#!/usr/bin/env python3
import argparse
import json
from datetime import datetime, timedelta, timezone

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


def main():
    args = parse_args()
    symbol = args.symbol.strip().upper()
    market, _ = split_market_code(symbol)
    now = datetime.now(timezone.utc)
    ctx = OpenQuoteContext(host=args.host, port=args.port)
    try:
        result = ctx.request_history_kline(
            futu_code(symbol),
            start="1970-01-01 00:00:00",
            end=now.strftime("%Y-%m-%d %H:%M:%S"),
            ktype=KLType.K_DAY,
            autype=AuType.QFQ,
            session=Session.RTH if market == "HK" else Session.ALL,
            max_count=100000,
        )
        ret = result[0]
        data = result[1] if len(result) > 1 else None
        if ret != RET_OK or data is None or len(data) == 0:
            print(json.dumps({"ok": False, "symbol": symbol}, ensure_ascii=False))
            return 0
        high = float(data["high"].max())
        low = float(data["low"].min())
        print(json.dumps({"ok": True, "symbol": symbol, "high": high, "low": low}, ensure_ascii=False))
        return 0
    finally:
        ctx.close()


if __name__ == "__main__":
    raise SystemExit(main())
