#!/usr/bin/env python3
import argparse
import json

import futu as ft


def to_float(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11111)
    parser.add_argument("--limit", type=int, default=15)
    args = parser.parse_args()

    ctx = ft.OpenQuoteContext(host=args.host, port=args.port)
    try:
        stock_filter = ft.SimpleFilter()
        stock_filter.stock_field = ft.StockField.MARKET_VAL
        stock_filter.is_no_filter = True
        stock_filter.sort = ft.SortDir.DESCEND
        ret, data = ctx.get_stock_filter(
            market=ft.Market.US,
            filter_list=[stock_filter],
            begin=0,
            num=max(args.limit, 20),
        )
        if ret != ft.RET_OK:
            raise RuntimeError(str(data))
        _, _, rows = data
        result = []
        for item in rows[: args.limit]:
            code = str(item.stock_code or "")
            if code.startswith("US."):
                code = code[3:]
            result.append(
                {
                    "symbol": code,
                    "name": item.stock_name,
                    "marketCap": to_float(item[stock_filter]),
                }
            )
        print(json.dumps({"ok": True, "rows": result}, ensure_ascii=False))
    finally:
        ctx.close()


if __name__ == "__main__":
    raise SystemExit(main())
