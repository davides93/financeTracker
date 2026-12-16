import csv
import hashlib
import io
import json
import math
import sys
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from forecasting.market_data import download
from forecasting.recover_history import main as recover_main

XNYS_DATES = ["2025-01-03", "2025-01-06", "2025-01-07", "2025-01-08", "2025-01-10"]


class _FakeSeries:
    def __init__(self, pairs):
        self._pairs = list(pairs)
        self.iloc = [value for _, value in self._pairs]

    def items(self):
        return iter(self._pairs)


class _FakeFrame:
    def __init__(self, dates, adj_close, close=None):
        self.empty = not dates
        self.columns = ["Close", "Adj Close"]
        self._dates = [datetime.fromisoformat(d) for d in dates]
        self._adj_close = list(adj_close)
        self._close = list(close if close is not None else adj_close)

    def __getitem__(self, key):
        if key == "Adj Close":
            return _FakeSeries(zip(self._dates, self._adj_close))
        if key == "Close":
            return _FakeSeries(zip(self._dates, self._close))
        raise KeyError(key)

    def to_csv(self, path):
        with open(path, "w", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(["Date", "Close", "Adj Close"])
            for ts, close_val, adj_val in zip(
                self._dates, self._close, self._adj_close
            ):
                writer.writerow([ts.date().isoformat(), close_val, adj_val])


def _fake_yfinance(frame, currency="USD", exchange="NYSE"):
    class FakeTicker:
        def __init__(self, _ticker):
            pass

        def history(self, **_kwargs):
            return frame

        def get_history_metadata(self):
            return {"currency": currency, "exchangeName": exchange}

    return SimpleNamespace(__version__="0.0-test", Ticker=FakeTicker)


def _write_provider_history(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["Date", "Close", "Adj Close"])
        writer.writerows(rows)


class MarketDataDownloadTests(unittest.TestCase):
    def setUp(self):
        self.position = {
            "ticker": "SPY",
            "quantity": 2.0,
            "currency": "USD",
            "calendar": "XNYS",
        }

    def test_download_writes_utf8_csv_hashes_and_leaves_normal_or_boundary_unflagged(
        self,
    ):
        boundary_prices = [
            1.0,
            math.exp(0.5),
            math.exp(0.5),
            math.exp(0.5),
            math.exp(0.5),
        ]
        frame = _FakeFrame(XNYS_DATES, boundary_prices)
        with TemporaryDirectory() as folder:
            out = Path(folder)
            with patch.dict(sys.modules, {"yfinance": _fake_yfinance(frame)}):
                result = download(self.position, "2025-01-03", "2025-01-11", out)
            csv_path = out / "prices.csv"
            self.assertEqual(result["status"], "downloaded_and_calendar_checked")
            self.assertIsNone(result["quality_flag"])
            self.assertEqual(result["max_abs_daily_log_return"], 0.5)
            self.assertEqual(
                result["adjustment_vintage"],
                "latest_provider_snapshot_not_point_in_time",
            )
            self.assertEqual(
                result["csv_sha256"], hashlib.sha256(csv_path.read_bytes()).hexdigest()
            )
            self.assertEqual(
                csv_path.read_text(encoding="utf-8").splitlines()[0], "timestamp,target"
            )

    def test_download_flags_large_jump_without_raising(self):
        prices = [100.0, 101.0, 202.0, 203.0, 204.0]
        frame = _FakeFrame(XNYS_DATES, prices)
        with TemporaryDirectory() as folder:
            out = Path(folder)
            with patch.dict(sys.modules, {"yfinance": _fake_yfinance(frame)}):
                result = download(self.position, "2025-01-03", "2025-01-11", out)
            self.assertEqual(result["quality_flag"], "review_large_price_jump")
            self.assertEqual(
                result["max_abs_daily_log_return"],
                abs(math.log(202.0) - math.log(101.0)),
            )
            self.assertEqual(
                result["csv_sha256"],
                hashlib.sha256((out / "prices.csv").read_bytes()).hexdigest(),
            )

    def test_download_rejects_invalid_adjusted_price_with_expected_prefix(self):
        frame = _FakeFrame(XNYS_DATES, [100.0, 101.0, 0.0, 102.0, 103.0])
        with TemporaryDirectory() as folder:
            with (
                patch.dict(sys.modules, {"yfinance": _fake_yfinance(frame)}),
                self.assertRaises(ValueError) as ctx,
            ):
                download(self.position, "2025-01-03", "2025-01-11", Path(folder))
            self.assertTrue(str(ctx.exception).startswith("Invalid adjusted price"))


class RecoverHistoryTests(unittest.TestCase):
    def _run_recover(self, assets, history_by_index):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "source"
            output = Path(folder) / "recovered"
            source.mkdir()
            (source / "manifest.json").write_text(
                json.dumps({"assets": assets}), encoding="utf-8"
            )
            for idx, rows in history_by_index.items():
                ticker = assets[idx]["ticker"]
                _write_provider_history(
                    source / f"{idx:03d}-{ticker}" / "provider-history.csv", rows
                )
            argv = ["recover_history", "--source", str(source), "--output", str(output)]
            with (
                patch.object(sys, "argv", argv),
                patch("sys.stdout", new=io.StringIO()),
            ):
                recover_main()
            manifest = json.loads(
                (output / "manifest.json").read_text(encoding="utf-8")
            )
            csv_contents = {
                path.name: path.read_bytes() for path in output.glob("*.csv")
            }
            return manifest, csv_contents

    def test_recover_accepts_authorized_error_prefixes_and_hashes_utf8_csv(self):
        assets = [
            {
                "ticker": "SPY",
                "quantity": 1.0,
                "currency": "USD",
                "calendar": "XNYS",
                "error": "Invalid adjusted price for SPY at 2025-01-13",
            },
            {
                "ticker": "QQQ",
                "quantity": 2.0,
                "currency": "USD",
                "calendar": "XNYS",
                "error": "Missing or unexpected exchange sessions; do not forward-fill prices",
            },
        ]
        valid_rows = [(d, 100.0 + i, 100.0 + i) for i, d in enumerate(XNYS_DATES)]
        rows_with_tail = [*valid_rows, ("2025-01-13", "", "")]
        manifest, csv_contents = self._run_recover(
            assets, {0: rows_with_tail, 1: valid_rows}
        )
        self.assertEqual(len(manifest["assets"]), 2)
        self.assertEqual(manifest["excluded_assets"], [])
        for asset in manifest["assets"]:
            raw = csv_contents[f"{asset['ticker']}.csv"]
            self.assertEqual(asset["csv_sha256"], hashlib.sha256(raw).hexdigest())
            self.assertEqual(
                asset["adjustment_vintage"], "latest_snapshot_not_point_in_time"
            )
            self.assertEqual(raw.decode("utf-8").splitlines()[0], "timestamp,target")

    def test_recover_gates_unauthorized_error_prefix_and_rejects_large_jump_or_bad_interior(
        self,
    ):
        assets = [
            {
                "ticker": "BADPREF",
                "quantity": 1.0,
                "currency": "USD",
                "calendar": "XNYS",
                "error": "Currency mismatch for BADPREF: expected USD, received EUR",
            },
            {
                "ticker": "BIGJUMP",
                "quantity": 1.0,
                "currency": "USD",
                "calendar": "XNYS",
                "error": "Invalid adjusted price for BIGJUMP at 2025-01-13",
            },
            {
                "ticker": "BADVAL",
                "quantity": 1.0,
                "currency": "USD",
                "calendar": "XNYS",
                "error": "Invalid adjusted price for BADVAL at 2025-01-13",
            },
        ]
        normal_rows = [(d, 100.0 + i, 100.0 + i) for i, d in enumerate(XNYS_DATES)]
        jump_rows = [
            (XNYS_DATES[0], 100.0, 100.0),
            (XNYS_DATES[1], 101.0, 101.0),
            (XNYS_DATES[2], 202.0, 202.0),
            (XNYS_DATES[3], 203.0, 203.0),
            (XNYS_DATES[4], 204.0, 204.0),
        ]
        bad_interior_rows = [
            (XNYS_DATES[0], 100.0, 100.0),
            (XNYS_DATES[1], 101.0, 0.0),
            (XNYS_DATES[2], 102.0, 102.0),
            (XNYS_DATES[3], 103.0, 103.0),
            (XNYS_DATES[4], 104.0, 104.0),
        ]
        manifest, _ = self._run_recover(
            assets,
            {0: normal_rows, 1: jump_rows, 2: bad_interior_rows},
        )
        self.assertEqual(manifest["assets"], [])
        reasons = {
            item["ticker"]: item["reason"] for item in manifest["excluded_assets"]
        }
        self.assertEqual(
            reasons["BADPREF"],
            "Original failure does not establish prior currency validation",
        )
        self.assertTrue(
            reasons["BIGJUMP"].startswith("Large unexplained adjusted log return:")
        )
        self.assertEqual(
            reasons["BADVAL"], "Invalid interior adjusted close; no imputation allowed"
        )


if __name__ == "__main__":
    unittest.main()
