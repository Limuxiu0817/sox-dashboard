#!/usr/bin/env python3
import argparse
import json
import sys

from futu import OpenQuoteContext, RET_OK


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11111)
    parser.add_argument("--symbols", default="")
    return parser.parse_args()


def to_float(value):
    if value is None or value == "":
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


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


def display_symbol(code):
    market, value = split_market_code(code)
    return f"{value}.HK" if market == "HK" else value


def main():
    args = parse_args()
    symbols = [futu_code(item) for item in args.symbols.split(",") if item.strip()]
    if not symbols:
        print(json.dumps({"ok": False, "error": "empty symbols"}, ensure_ascii=False))
        return 1

    ctx = OpenQuoteContext(host=args.host, port=args.port)
    try:
        ret, data = ctx.get_market_snapshot(symbols)
        if ret != RET_OK:
            print(json.dumps({"ok": False, "error": str(data)}, ensure_ascii=False))
            return 1

        rows = []
        for _, row in data.iterrows():
            market, _ = split_market_code(str(row.get("code", "")))
            code = display_symbol(str(row.get("code", "")))
            prev_close = to_float(row.get("prev_close_price"))
            last_price = to_float(row.get("last_price"))
            change_rate = to_float(row.get("change_rate"))
            if change_rate is None and prev_close and last_price is not None:
                change_rate = ((last_price - prev_close) / prev_close) * 100
            rows.append(
                {
                    "symbol": code,
                    "market": market,
                    "name": str(row.get("name", "")),
                    "lastPrice": last_price,
                    "prevClose": prev_close,
                    "marketCap": to_float(row.get("market_val") if "market_val" in row else row.get("total_market_val")),
                    "regularChangeRate": change_rate,
                    "prePrice": to_float(row.get("pre_price")),
                    "preChangeRate": to_float(row.get("pre_change_rate")),
                    "afterPrice": to_float(row.get("after_price")),
                    "afterChangeRate": to_float(row.get("after_change_rate")),
                    "overnightPrice": to_float(row.get("overnight_price")),
                    "overnightChangeRate": to_float(row.get("overnight_change_rate")),
                    "highPrice": to_float(row.get("high_price")),
                    "lowPrice": to_float(row.get("low_price")),
                    "preHighPrice": to_float(row.get("pre_high_price")),
                    "preLowPrice": to_float(row.get("pre_low_price")),
                    "afterHighPrice": to_float(row.get("after_high_price")),
                    "afterLowPrice": to_float(row.get("after_low_price")),
                    "overnightHighPrice": to_float(row.get("overnight_high_price")),
                    "overnightLowPrice": to_float(row.get("overnight_low_price")),
                    "historyHighPrice": to_float(row.get("highest_history_price")),
                    "historyLowPrice": to_float(row.get("lowest_history_price")),
                    "listingDate": str(row.get("listing_date") or "")[:10],
                    "updateTime": str(row.get("update_time", "")),
                }
            )
        print(json.dumps({"ok": True, "rows": rows}, ensure_ascii=False))
        return 0
    finally:
        ctx.close()


if __name__ == "__main__":
    sys.exit(main())
