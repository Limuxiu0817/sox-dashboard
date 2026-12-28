"""Run with the website futu virtualenv: python -m unittest test.futu_history_range"""
import unittest
from unittest.mock import Mock

from pandas import DataFrame

from futu_meta import fetch_history_range, range_from_kline, split_adjusted_range


class HistoryRangeTests(unittest.TestCase):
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
        self.assertGreater(meta["low"], 0)
        self.assertAlmostEqual(meta["low"], 0.2)
        self.assertAlmostEqual(meta["high"], 437.337)


if __name__ == "__main__":
    unittest.main()
