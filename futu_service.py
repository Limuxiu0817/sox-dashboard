#!/usr/bin/env python3
"""富途 OpenD 常驻服务：用 NDJSON 通过 stdin/stdout 收发请求，避免每次请求都启动 Python 进程。

请求（每行一个 JSON）：
  {"id": 1, "op": "snapshot", "symbols": ["NVDA", "AMD"]}
  {"id": 2, "op": "kline", "symbol": "NVDA", "period": "regular", "current": true, "tzOffset": -240}
  {"id": 3, "op": "meta", "symbol": "NVDA"}
  {"id": 4, "op": "ping"}
响应（每行一个 JSON）：
  {"id": 1, "ok": true, "rows": [...]} / {"id": 1, "ok": false, "error": "..."}
"""
import argparse
import json
import sys
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone

# 富途库会往 stdout 打印日志，协议必须占用干净的标准输出，先把真实 stdout 留存下来。
REAL_STDOUT = sys.stdout
sys.stdout = sys.stderr

from futu import (  # noqa: E402
    OpenQuoteContext,
    RET_OK,
    KLType,
    AuType,
    Session,
    Market,
    StockField,
    SortDir,
    SimpleFilter,
    SubType,
)


SESSION_MAP = {
    "pre": Session.ETH,
    "post": Session.ETH,
    "regular": Session.RTH,
    # 历史 K 线不支持 Session.OVERNIGHT（会报“仅支持 RTH/ETH/ALL”），夜盘改用 ALL 并靠 20:00~04:00 窗口限定。
    "overnight": Session.ALL,
}
SUBSCRIBED_MINUTE_SYMBOLS = OrderedDict()
MAX_MINUTE_SUBSCRIPTIONS = 60


def emit(payload):
    REAL_STDOUT.write(json.dumps(payload, ensure_ascii=False) + "\n")
    REAL_STDOUT.flush()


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


def display_symbol(code):
    market, value = split_market_code(code)
    return f"{value}.HK" if market == "HK" else value


def build_windows(period, current, now, market="US"):
    if market == "HK":
        if period != "regular":
            return []
        if current:
            day = now.date()
            return [(day, 9, 30, day, 16, 0)]
        windows = []
        for offset in range(6):
            day = now.date() - timedelta(days=offset)
            windows.append((day, 9, 30, day, 16, 0))
        return windows

    windows = []
    if current:
        day = now.date()
        yesterday = day - timedelta(days=1)
        early = is_us_early_close(day)
        regular_end = (day, 13, 0) if early else (day, 16, 0)
        post_start = regular_end
        post_end = (day, 17, 0) if early else (day, 20, 0)
        overnight_start = (day, post_end[1], post_end[2])
        if period == "pre":
            windows.append((day, 4, 0, day, 9, 30))
        elif period == "regular":
            windows.append((day, 9, 30, *regular_end))
        elif period == "post":
            windows.append((*post_start, *post_end))
        elif period == "overnight":
            start_day = yesterday if now.hour < 4 else day
            start_hour = post_end[1]
            windows.append((start_day, start_hour, 0, start_day + timedelta(days=1), 4, 0))
        return windows

    for offset in range(6):
        day = now.date() - timedelta(days=offset)
        early = is_us_early_close(day)
        regular_end = (day, 13, 0) if early else (day, 16, 0)
        post_start = regular_end
        post_end = (day, 17, 0) if early else (day, 20, 0)
        if period == "pre":
            windows.append((day, 4, 0, day, 9, 30))
        elif period == "regular":
            windows.append((day, 9, 30, *regular_end))
        elif period == "post":
            windows.append((*post_start, *post_end))
        elif period == "overnight":
            windows.append((day, post_end[1], 0, day + timedelta(days=1), 4, 0))
    return windows


def fetch_snapshot(ctx, symbols):
    requested = [str(item).strip().upper() for item in symbols if str(item).strip()]
    codes = [futu_code(item) for item in requested]
    if not codes:
        return []
    ret, data = ctx.get_market_snapshot(codes)
    if ret != RET_OK:
        raise RuntimeError(str(data))
    rows = []
    for _, row in data.iterrows():
        market, native_code = split_market_code(str(row.get("code", "")))
        code = display_symbol(str(row.get("code", "")))
        prev_close = to_float(row.get("prev_close_price"))
        last_price = to_float(row.get("last_price"))
        regular_change = to_float(row.get("change_rate"))
        if regular_change is None and prev_close and last_price is not None:
            regular_change = ((last_price - prev_close) / prev_close) * 100
        rows.append(
            {
                "symbol": code,
                "market": market,
                "nativeCode": native_code,
                "name": str(row.get("name", "")),
                "lastPrice": last_price,
                "prevClose": prev_close,
                "marketCap": to_float(
                    row.get("market_val") if "market_val" in row else row.get("total_market_val")
                ),
                "regularChangeRate": regular_change,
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
                "updateTime": str(row.get("update_time", "")),
            }
        )
    return rows


def fetch_top_market_cap(ctx, limit):
    stock_filter = SimpleFilter()
    stock_filter.stock_field = StockField.MARKET_VAL
    stock_filter.is_no_filter = True
    stock_filter.sort = SortDir.DESCEND
    ret, data = ctx.get_stock_filter(
        market=Market.US,
        filter_list=[stock_filter],
        begin=0,
        num=max(limit, 20),
    )
    if ret != RET_OK:
        raise RuntimeError(str(data))
    _, _, rows = data
    result = []
    for item in rows[:limit]:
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
    return result


def fetch_kline(ctx, symbol, period, current, tz_offset):
    market, _ = split_market_code(symbol)
    if market == "HK" and period != "regular":
        return []
    now = (
        datetime.now(timezone(timedelta(hours=8)))
        if market == "HK"
        else datetime.now(timezone(timedelta(minutes=tz_offset)))
    )
    session = Session.RTH if market == "HK" else SESSION_MAP.get(period, Session.RTH)
    fallback_rows = None
    windows = build_windows(period, current, now, market)
    code = futu_code(symbol)
    if current and windows:
        try:
            if code not in SUBSCRIBED_MINUTE_SYMBOLS:
                ret, message = ctx.subscribe(
                    [code],
                    [SubType.K_1M],
                    is_first_push=True,
                    extended_time=True,
                )
                if ret != RET_OK:
                    raise RuntimeError(str(message))
                SUBSCRIBED_MINUTE_SYMBOLS[code] = time.time()
                time.sleep(0.5)
                while len(SUBSCRIBED_MINUTE_SYMBOLS) > MAX_MINUTE_SUBSCRIPTIONS:
                    oldest_code, _ = SUBSCRIBED_MINUTE_SYMBOLS.popitem(last=False)
                    ctx.unsubscribe([oldest_code], [SubType.K_1M])
            else:
                SUBSCRIBED_MINUTE_SYMBOLS.move_to_end(code)
            ret, data = ctx.get_cur_kline(code, 1000, KLType.K_1M, AuType.QFQ)
            if ret == RET_OK and data is not None and len(data):
                start_day, start_hour, start_minute, end_day, end_hour, end_minute = windows[0]
                start_text = datetime.combine(start_day, datetime.min.time()).replace(
                    hour=start_hour, minute=start_minute
                ).strftime("%Y-%m-%d %H:%M:%S")
                end_text = datetime.combine(end_day, datetime.min.time()).replace(
                    hour=end_hour, minute=end_minute
                ).strftime("%Y-%m-%d %H:%M:%S")
                current_rows = [
                    {
                        "time": str(row.get("time_key", "")),
                        "open": to_float(row.get("open")),
                        "high": to_float(row.get("high")),
                        "low": to_float(row.get("low")),
                        "close": to_float(row.get("close")),
                        "volume": to_float(row.get("volume")),
                    }
                    for _, row in data.iterrows()
                    if start_text <= str(row.get("time_key", "")) <= end_text
                ]
                if len(current_rows) > 1:
                    return current_rows
        except Exception:
            pass
    for start_day, start_hour, start_minute, end_day, end_hour, end_minute in windows:
        start_value = datetime.combine(start_day, datetime.min.time()).replace(
            hour=start_hour, minute=start_minute, tzinfo=now.tzinfo
        )
        end_value = datetime.combine(end_day, datetime.min.time()).replace(
            hour=end_hour, minute=end_minute, tzinfo=now.tzinfo
        )
        result = ctx.request_history_kline(
            code,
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
            rows = [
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
            if len(rows) > 1:
                return rows
            if fallback_rows is None:
                fallback_rows = rows
    return fallback_rows or []


def fetch_index_kline(ctx, symbol, start, end):
    """官方指数 1 分钟 K 线。价格原样返回，不做复权、补点或时段重基准。"""
    code = futu_code(symbol)
    rows = []
    page_key = None
    for _ in range(8):
        kwargs = {
            "start": start,
            "end": end,
            "ktype": KLType.K_1M,
            "autype": AuType.NONE,
            "session": Session.ALL,
            "extended_time": True,
            "max_count": 1000,
        }
        if page_key:
            kwargs["page_req_key"] = page_key
        result = ctx.request_history_kline(code, **kwargs)
        ret = result[0]
        data = result[1] if len(result) > 1 else None
        next_key = result[2] if len(result) > 2 else None
        if ret != RET_OK or data is None or len(data) == 0:
            break
        for _, row in data.iterrows():
            rows.append(
                {
                    "time": str(row.get("time_key", "")),
                    "open": to_float(row.get("open")),
                    "high": to_float(row.get("high")),
                    "low": to_float(row.get("low")),
                    "close": to_float(row.get("close")),
                    "volume": to_float(row.get("volume")),
                }
            )
        if not next_key or next_key == page_key:
            break
        page_key = next_key
    deduped = {}
    for row in rows:
        if row["time"]:
            deduped[row["time"]] = row
    return [deduped[key] for key in sorted(deduped)]


def fetch_history_range(ctx, symbol, days):
    market, _ = split_market_code(symbol)
    now = datetime.now(
        timezone(timedelta(hours=8))
        if market == "HK"
        else timezone(timedelta(minutes=-300))
    )
    start = now - timedelta(days=max(2, int(days) + 1))
    result = ctx.request_history_kline(
        futu_code(symbol),
        start=start.strftime("%Y-%m-%d %H:%M:%S"),
        end=now.strftime("%Y-%m-%d %H:%M:%S"),
        ktype=KLType.K_1M,
        autype=AuType.QFQ,
        session=Session.ALL,
        extended_time=True,
        max_count=20000,
    )
    ret = result[0]
    data = result[1] if len(result) > 1 else None
    if ret != RET_OK or data is None or len(data) == 0:
        return []
    return [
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


def fetch_meta(ctx, symbol):
    now = datetime.now(timezone.utc)
    market, _ = split_market_code(symbol)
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
        return {"high": None, "low": None}
    return {"high": float(data["high"].max()), "low": float(data["low"].min())}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=11111)
    parser.add_argument("--role", default="quote")
    args = parser.parse_args()

    ctx = None

    def get_ctx():
        nonlocal ctx
        if ctx is None:
            ctx = OpenQuoteContext(host=args.host, port=args.port)
        return ctx

    def drop_ctx():
        nonlocal ctx
        SUBSCRIBED_MINUTE_SYMBOLS.clear()
        if ctx is not None:
            try:
                ctx.close()
            except Exception:
                pass
        ctx = None

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except Exception:
            emit({"id": None, "ok": False, "error": "invalid json"})
            continue

        request_id = request.get("id")
        op = request.get("op")
        try:
            if op == "ping":
                emit({"id": request_id, "ok": True})
                continue
            if op == "snapshot":
                rows = fetch_snapshot(get_ctx(), request.get("symbols") or [])
                emit({"id": request_id, "ok": True, "rows": rows})
            elif op == "top_market_cap":
                rows = fetch_top_market_cap(
                    get_ctx(), int(request.get("limit", 10))
                )
                emit({"id": request_id, "ok": True, "rows": rows})
            elif op == "kline":
                rows = fetch_kline(
                    get_ctx(),
                    str(request.get("symbol", "")).strip().upper(),
                    str(request.get("period", "regular")).strip().lower(),
                    bool(request.get("current")),
                    int(request.get("tzOffset", -240)),
                )
                emit({"id": request_id, "ok": True, "rows": rows})
            elif op == "index_kline":
                rows = fetch_index_kline(
                    get_ctx(),
                    str(request.get("symbol", "")).strip().upper(),
                    str(request.get("start", "")),
                    str(request.get("end", "")),
                )
                emit({"id": request_id, "ok": True, "rows": rows})
            elif op == "history":
                rows = fetch_history_range(
                    get_ctx(),
                    str(request.get("symbol", "")).strip().upper(),
                    int(request.get("days", 5)),
                )
                emit({"id": request_id, "ok": True, "rows": rows})
            elif op == "meta":
                meta = fetch_meta(get_ctx(), str(request.get("symbol", "")).strip().upper())
                emit({"id": request_id, "ok": True, "high": meta["high"], "low": meta["low"]})
            else:
                emit({"id": request_id, "ok": False, "error": f"unknown op: {op}"})
        except Exception as exc:  # 连接异常时丢弃上下文，下次请求自动重连
            drop_ctx()
            emit({"id": request_id, "ok": False, "error": str(exc)})

    drop_ctx()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
