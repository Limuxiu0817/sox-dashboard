"""Run with the website futu virtualenv: python -m unittest test.futu_history_range"""
import unittest
from unittest.mock import Mock

from futu import AuType, KLType
from pandas import DataFrame

from futu_meta import HistoryUnavailable, fetch_history_range, range_from_kline, split_adjusted_range
from futu_service import fetch_meta


class HistoryRangeTests(unittest.TestCase):
    def test_worker_uses_daily_bars_and_split_only_asml_history(self):
        ctx = Mock()
        raw = DataFrame({
            "time_key": ["1995-03-15", "2008-11-20", "2026-12-24"],
            "high": [22.875, 13.87, 1999.96],
            "low": [19.5, 12.64, 1300.0],
        })
        # Missing early corporate actions, one overlapping consolidation,
        # and a dividend which must not lower the split-adjusted price.
        ctx.get_rehab.return_value = 0, DataFrame({
            "ex_div_date": ["2012-11-29", "2026-04-27"],
            "split_ratio": [0.77, None],
            "forward_adj_factorA": [1 / 0.77, 0.99],
        })
        ctx.request_history_kline.return_value = 0, raw, None
        result = fetch_meta(ctx, "ASML")
        ctx.get_rehab.assert_called_once_with("US.ASML")
        request = ctx.request_history_kline.call_args
        self.assertEqual(request.args, ("US.ASML",))
        self.assertEqual(request.kwargs["ktype"], KLType.K_DAY)
        self.assertEqual(request.kwargs["autype"], AuType.NONE)
        self.assertIsNone(request.kwargs["max_count"])
        self.assertAlmostEqual(result["low"], 19.5 / (2 * 2 * 3 * (8 / 9) * 0.77))
        self.assertEqual(round(result["low"], 3), 2.374)
        self.assertEqual(result["high"], 1999.96)
        self.assertEqual(result["coverageStart"], "1995-03-15")
        self.assertEqual(result["coverageEnd"], "2026-12-24")

        ctx.request_history_kline.return_value = 0, raw.iloc[1:], None
        truncated = fetch_meta(ctx, "ASML")
        self.assertEqual(round(truncated["low"], 3), 16.416)
        self.assertEqual(truncated["coverageStart"], "2008-11-20")

    def test_missing_rehab_does_not_return_unadjusted_prices(self):
        ctx = Mock()
        ctx.request_history_kline.return_value = 0, DataFrame({
            "time_key": ["1995-03-15"], "high": [22.875], "low": [19.5],
        }), None
        for response, reason in [((-1, "unavailable"), "ret=-1"), ((0, DataFrame()), "empty")]:
            with self.subTest(reason=reason):
                ctx.get_rehab.return_value = response
                with self.assertRaisesRegex(HistoryUnavailable, "get_rehab: " + reason):
                    fetch_meta(ctx, "ASML")

    def test_positive_qfq_keeps_existing_adjustment_basis(self):
        ctx = Mock()
        ctx.request_history_kline.return_value = 0, DataFrame({
            "time_key": ["1999-01-22"], "high": [0.05], "low": [0.03],
        }), None
        self.assertEqual(fetch_meta(ctx, "NVDA")["low"], 0.03)
        self.assertEqual(ctx.request_history_kline.call_args.kwargs["autype"], AuType.QFQ)
        ctx.get_rehab.assert_not_called()

    def test_qfq_negative_low_is_rejected(self):
        data = DataFrame(
            {
                "time_key": ["1990-08-23 00:00:00", "2026-06-30 00:00:00"],
                "high": [0.05, 437.337],
                "low": [-0.084, 170.0],
            }
        )
        self.assertIsNone(range_from_kline(data))

    def test_split_adjusted_repair_stays_positive(self):
        raw = DataFrame(
            {
                "time_key": ["1990-08-23 00:00:00", "2026-06-30 00:00:00"],
                "high": [3.0, 437.337],
                "low": [2.0, 170.0],
            }
        )
        repaired = split_adjusted_range(
            raw,
            [{"date": "2024-10-03", "factorA": 0.1}],
        )
        self.assertAlmostEqual(repaired["low"], 0.2)
        self.assertAlmostEqual(repaired["high"], 437.337)

    def test_fetch_history_range_repairs_negative_qfq(self):
        ctx = Mock()
        qfq = DataFrame(
            {
                "time_key": ["1990-08-23 00:00:00", "2026-06-30 00:00:00"],
                "high": [0.04, 437.337],
                "low": [-0.084, 180.0],
            }
        )
        raw = DataFrame(
            {
                "time_key": ["1990-08-23 00:00:00", "2026-06-30 00:00:00"],
                "high": [3.0, 437.337],
                "low": [2.0, 180.0],
            }
        )
        rehab = DataFrame(
            {
                "ex_div_date": ["2024-10-03"],
                "forward_adj_factorA": [0.1],
            }
        )

        def request_history_kline(*_args, **kwargs):
            autype = kwargs.get("autype")
            data = qfq if str(autype).lower() in ("qfq", "autype.qfq") or autype == "qfq" else raw
            # AuType.QFQ is typically the string "qfq".
            if autype == "None" or str(autype).endswith("NONE") or autype in (None, "None", "none"):
                data = raw
            elif str(getattr(autype, "value", autype)).lower() == "none" or autype == "None":
                data = raw
            from futu import AuType

            data = qfq if autype == AuType.QFQ else raw
            return 0, data, None

        ctx.request_history_kline.side_effect = request_history_kline
        ctx.get_rehab.return_value = (0, rehab)
        meta = fetch_history_range(ctx, "LRCX")
        self.assertEqual(ctx.request_history_kline.call_args.kwargs["autype"], AuType.NONE)
        self.assertGreater(meta["low"], 0)
        self.assertAlmostEqual(meta["low"], 2.0 / (1.5 * 3 * 10))
        self.assertAlmostEqual(meta["high"], 437.337)


if __name__ == "__main__":
    unittest.main()
