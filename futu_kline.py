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
    parser.add_argument("--period", default="regular")
    parser.add_argument("--tz-offset", type=int, default=-240)
    parser.add_argument("--current", action="store_true")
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


def nth_weekday(year, month, weekday, nth):
    first = datetime(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + (nth - 1) * 7)


def is_us_early_close(day):
    if day.weekday() >= 5:
        return False
    if day.month == 12 and day.day == 24:
        return True
    if day.month == 7 and day.day == 3:
        return True
    thanksgiving = nth_weekday(day.year, 11, 3, 4).date()
    return day == thanksgiving + timedelta(days=1)


def futu_code(symbol):
    market, code = split_market_code(symbol)
    return f"{market}.{code}"


def main():
    args = parse_args()
    symbol = args.symbol.strip().upper()
    period = args.period.strip().lower()
    market, _ = split_market_code(symbol)
    if market == "HK" and period != "regular":
        print(json.dumps({"ok": True, "symbol": symbol, "rows": []}, ensure_ascii=False))
        return 0
    session_map = {
        "pre": Session.ETH,
        "post": Session.ETH,
        "regular": Session.RTH,
        # 历史 K 线不支持 Session.OVERNIGHT，夜盘用 ALL 并靠 20:00~04:00 窗口限定。
        "overnight": Session.ALL,
    }
    session = Session.RTH if market == "HK" else session_map.get(period, Session.RTH)

    now = datetime.now(
        timezone(timedelta(hours=8))
        if market == "HK"
        else timezone(timedelta(minutes=args.tz_offset))
    )
    ctx = OpenQuoteContext(host=args.host, port=args.port)
    try:
        windows = []
        if args.current:
            day = now.date()
            yesterday = day - timedelta(days=1)
            early = is_us_early_close(day)
            regular_end = (day, 13, 0) if early else (day, 16, 0)
            post_start = regular_end
            post_end = (day, 17, 0) if early else (day, 20, 0)
            if market == "HK":
                windows.append((day, 9, 30, day, 16, 0))
            elif period == "pre":
                windows.append((day, 4, 0, day, 9, 30))
            elif period == "regular":
                windows.append((day, 9, 30, *regular_end))
            elif period == "post":
                windows.append((*post_start, *post_end))
            elif period == "overnight":
                start_day = yesterday if now.hour < 4 else day
                windows.append(
                    (start_day, post_end[1], 0, start_day + timedelta(days=1), 4, 0)
                )
        else:
            for offset in range(6):
                day = now.date() - timedelta(days=offset)
                early = is_us_early_close(day)
                regular_end = (day, 13, 0) if early else (day, 16, 0)
                post_start = regular_end
                post_end = (day, 17, 0) if early else (day, 20, 0)
                if market == "HK":
                    windows.append((day, 9, 30, day, 16, 0))
                elif period == "pre":
                    windows.append((day, 4, 0, day, 9, 30))
                elif period == "regular":
                    windows.append((day, 9, 30, *regular_end))
                elif period == "post":
                    windows.append((*post_start, *post_end))
                elif period == "overnight":
                    windows.append((day, post_end[1], 0, day + timedelta(days=1), 4, 0))

        rows = []
        fallback_rows = None
        for window in windows:
            start_day, start_hour, start_minute, end_day, end_hour, end_minute = window
            start_value = datetime.combine(start_day, datetime.min.time()).replace(
                hour=start_hour, minute=start_minute, tzinfo=now.tzinfo
            )
            end_value = datetime.combine(end_day, datetime.min.time()).replace(
                hour=end_hour, minute=end_minute, tzinfo=now.tzinfo
            )
            result = ctx.request_history_kline(
                futu_code(symbol),
                start=start_value.strftime("%Y-%m-%d %H:%M:%S"),
                end=end_value.strftime("%Y-%m-%d %H:%M:%S"),
                ktype=KLType.K_1M,
                autype=AuType.QFQ,
                session=session,
                extended_time=True,
                max_count=1000,
            )
            ret = result[0]
            data = result[1] if len(result) > 1 else None
            if ret == RET_OK and data is not None and len(data):
                window_rows = [
                    {
                        "time": str(row.get("time_key", "")),
                        "open": to_float(row.get("open")),
                        "high": to_float(row.get("high")),
                        "low": to_float(row.get("low")),
                        "close": to_float(row.get("close")),
                        "volume": to_float(row.get("volume")),
                    }
                    for _, row in data.iterrows()
                ]
                # 无行情的夜晚（如周五夜盘）只会返回一根 20:00 的孤立 K 线，跳过它继续找有数据的窗口。
                if len(window_rows) > 1:
                    rows = window_rows
                    break
                if fallback_rows is None:
                    fallback_rows = window_rows
        if not rows and fallback_rows:
            rows = fallback_rows
        print(json.dumps({"ok": True, "symbol": symbol, "rows": rows}, ensure_ascii=False))
        return 0
    finally:
        ctx.close()


if __name__ == "__main__":
    raise SystemExit(main())
