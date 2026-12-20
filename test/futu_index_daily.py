"""Run with the website's futu-api virtualenv using python -m unittest test.futu_index_daily."""
import unittest
from unittest.mock import Mock

from futu import AuType, KLType, RET_OK, Session
from pandas import DataFrame

from futu_service import fetch_index_daily


class DailyIndexTests(unittest.TestCase):
    def test_unadjusted_regular_index_bars(self):
        for symbol in (".SOX", ".NDX"):
            with self.subTest(symbol=symbol):
                ctx = Mock()
                code = "US." + symbol
                data = DataFrame([
                    ("2026-12-17 00:00:00", code, 27355.98),
                    ("2026-12-18 00:00:00", code, float("inf")),
                    ("2026-12-19 00:00:00", code, 12345),
                    ("2026-12-18 00:00:00", "US.NVDA", 124),
                ], columns=["time_key", "code", "close"])
                ctx.request_history_kline.return_value = RET_OK, data, None
                rows = fetch_index_daily(ctx, symbol, "2026-11-11", "2026-12-18")
                self.assertEqual(rows, [{"date": "2026-12-17", "close": 27355.98}])
                ctx.request_history_kline.assert_called_once_with(
                    code, start="2026-11-11", end="2026-12-18", ktype=KLType.K_DAY,
                    autype=AuType.NONE, session=Session.RTH, extended_time=False, max_count=100,
                )

    def test_unsupported_symbol_or_missing_permission(self):
        ctx = Mock()
        with self.assertRaises(ValueError):
            fetch_index_daily(ctx, "NDX", "2026-11-11", "2026-12-18")
        ctx.request_history_kline.return_value = -1, "unavailable", None
        self.assertEqual(fetch_index_daily(ctx, ".NDX", "2026-11-11", "2026-12-18"), [])
