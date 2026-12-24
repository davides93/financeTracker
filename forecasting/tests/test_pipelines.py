import csv
import hashlib
import io
import json
import math
import sys
import threading
import time
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from forecasting.market_data import (
    DEFAULT_CACHE_DIR as MARKET_DATA_DEFAULT_CACHE_DIR,
)
from forecasting.market_data import (
    DEFAULT_WORKERS as MARKET_DATA_DEFAULT_WORKERS,
)
from forecasting.market_data import (
    download,
)
from forecasting.market_data import (
    main as market_data_main,
)
from forecasting.recover_history import main as recover_main
from forecasting.resolve import (
    DEFAULT_CACHE_DIR as RESOLVE_DEFAULT_CACHE_DIR,
)
from forecasting.resolve import (
    DEFAULT_WORKERS as RESOLVE_DEFAULT_WORKERS,
)
from forecasting.resolve import (
    main as resolve_main,
)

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


def _write_portfolio_csv(path, rows):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(
            stream, fieldnames=["ticker", "quantity", "currency", "calendar"]
        )
        writer.writeheader()
        writer.writerows(rows)


def _normalize_manifest(manifest, root):
    normalized = {**manifest, "assets": []}
    for asset in manifest["assets"]:
        item = dict(asset)
        if "fetched_at_utc" in item:
            item["fetched_at_utc"] = "<timestamp>"
        if "file" in item:
            item["file"] = str(Path(item["file"]).relative_to(root))
        normalized["assets"].append(item)
    return normalized


class MarketDataConcurrencyTests(unittest.TestCase):
    def _make_fake_yf(self, delay_s=0.0, fail_tickers=None, currency_by_ticker=None):
        fail_tickers = set(fail_tickers or ())
        currency_by_ticker = dict(currency_by_ticker or {})
        lock = threading.Lock()
        in_flight = 0
        max_in_flight = 0
        cache_locations = []
        frame = _FakeFrame(XNYS_DATES, [100.0, 101.0, 102.0, 103.0, 104.0])

        class FakeTicker:
            def __init__(self, ticker):
                self._ticker = ticker

            def history(self, **_kwargs):
                nonlocal in_flight, max_in_flight
                with lock:
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                try:
                    if delay_s:
                        time.sleep(delay_s)
                    if self._ticker in fail_tickers:
                        raise RuntimeError(f"synthetic failure for {self._ticker}")
                    return frame
                finally:
                    with lock:
                        in_flight -= 1

            def get_history_metadata(self):
                return {
                    "currency": currency_by_ticker.get(self._ticker, "USD"),
                    "exchangeName": "NYSE",
                }

        def set_tz_cache_location(location):
            cache_locations.append(location)

        module = SimpleNamespace(
            __version__="0.0-test",
            Ticker=FakeTicker,
            set_tz_cache_location=set_tz_cache_location,
        )
        return module, lambda: max_in_flight, cache_locations

    def test_market_data_bounded_concurrency_latency_and_ordering(self):
        import exchange_calendars as xcals

        xcals.get_calendar("XNYS", start=XNYS_DATES[0], end=XNYS_DATES[-1])
        positions = [
            {
                "ticker": f"T{i:02d}",
                "quantity": float(i + 1),
                "currency": "USD",
                "calendar": "XNYS",
            }
            for i in range(30)
        ]
        with TemporaryDirectory() as folder:
            base = Path(folder)
            portfolio_csv = base / "portfolio.csv"
            _write_portfolio_csv(portfolio_csv, positions)
            out_dir = base / "out"
            cache_dir = base / "tz-cache"
            fake_yf, get_max_in_flight, cache_locations = self._make_fake_yf(
                delay_s=0.1
            )
            argv = [
                "market_data",
                "--portfolio",
                str(portfolio_csv),
                "--start",
                "2025-01-03",
                "--end",
                "2025-01-11",
                "--output",
                str(out_dir),
                "--workers",
                "5",
                "--cache-dir",
                str(cache_dir),
            ]
            stdout = io.StringIO()
            t0 = time.perf_counter()
            with (
                patch.dict(sys.modules, {"yfinance": fake_yf}),
                patch.object(sys, "argv", argv),
                patch("sys.stdout", new=stdout),
            ):
                market_data_main()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0

            self.assertEqual(get_max_in_flight(), 5)
            self.assertLess(elapsed_ms, 750.0)
            self.assertEqual(cache_locations, [str(cache_dir)])
            manifest = json.loads(
                (out_dir / "manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                [asset["ticker"] for asset in manifest["assets"]],
                [p["ticker"] for p in positions],
            )
            self.assertEqual(
                stdout.getvalue().splitlines(),
                [f"{p['ticker']}: downloaded_and_calendar_checked" for p in positions],
            )

    def test_market_data_matches_single_worker_output_and_isolates_failures(self):
        positions = [
            {
                "ticker": f"A{i:02d}",
                "quantity": float(i + 1),
                "currency": "USD",
                "calendar": "XNYS",
            }
            for i in range(8)
        ]
        with TemporaryDirectory() as folder:
            base = Path(folder)
            portfolio_csv = base / "portfolio.csv"
            _write_portfolio_csv(portfolio_csv, positions)
            cache_dir = base / "tz-cache"
            runs = {}
            for workers in (1, 5):
                out_dir = base / f"out-{workers}"
                fake_yf, _, _ = self._make_fake_yf(
                    delay_s=0.01,
                    fail_tickers={"A02"},
                    currency_by_ticker={"A05": "EUR"},
                )
                argv = [
                    "market_data",
                    "--portfolio",
                    str(portfolio_csv),
                    "--start",
                    "2025-01-03",
                    "--end",
                    "2025-01-11",
                    "--output",
                    str(out_dir),
                    "--workers",
                    str(workers),
                    "--cache-dir",
                    str(cache_dir),
                ]
                stdout = io.StringIO()
                with (
                    patch.dict(sys.modules, {"yfinance": fake_yf}),
                    patch.object(sys, "argv", argv),
                    patch("sys.stdout", new=stdout),
                    self.assertRaises(SystemExit) as ctx,
                ):
                    market_data_main()
                self.assertEqual(
                    str(ctx.exception),
                    "Some downloads failed; inspect manifest.json before using any data",
                )
                manifest = json.loads(
                    (out_dir / "manifest.json").read_text(encoding="utf-8")
                )
                runs[workers] = (
                    _normalize_manifest(manifest, out_dir),
                    stdout.getvalue(),
                )

            self.assertEqual(runs[5][0], runs[1][0])
            self.assertEqual(runs[5][1], runs[1][1])
            statuses = {a["ticker"]: a["status"] for a in runs[5][0]["assets"]}
            self.assertEqual(statuses["A02"], "failed")
            self.assertEqual(statuses["A05"], "failed")
            self.assertEqual(statuses["A00"], "downloaded_and_calendar_checked")
            self.assertEqual(statuses["A07"], "downloaded_and_calendar_checked")

    def test_market_data_reuses_persistent_cache_dir_and_validates_workers(self):
        self.assertEqual(
            MARKET_DATA_DEFAULT_CACHE_DIR,
            Path(__file__).resolve().parent.parent / ".cache" / "yfinance-tz",
        )
        positions = [
            {"ticker": "SPY", "quantity": 1.0, "currency": "USD", "calendar": "XNYS"}
        ]
        with TemporaryDirectory() as folder:
            base = Path(folder)
            portfolio_csv = base / "portfolio.csv"
            _write_portfolio_csv(portfolio_csv, positions)
            cache_dir = base / "shared-cache"
            cache_locations = []
            for idx in range(2):
                out_dir = base / f"run-{idx}"
                fake_yf, _, locations = self._make_fake_yf()
                argv = [
                    "market_data",
                    "--portfolio",
                    str(portfolio_csv),
                    "--start",
                    "2025-01-03",
                    "--end",
                    "2025-01-11",
                    "--output",
                    str(out_dir),
                    "--cache-dir",
                    str(cache_dir),
                ]
                with (
                    patch.dict(sys.modules, {"yfinance": fake_yf}),
                    patch.object(sys, "argv", argv),
                    patch("sys.stdout", new=io.StringIO()),
                ):
                    market_data_main()
                cache_locations.extend(locations)
                self.assertFalse((out_dir / ".provider-cache").exists())

            self.assertTrue(cache_dir.is_dir())
            self.assertEqual(cache_locations, [str(cache_dir), str(cache_dir)])

            bad_out = base / "bad-workers-out"
            bad_argv = [
                "market_data",
                "--portfolio",
                str(portfolio_csv),
                "--start",
                "2025-01-03",
                "--end",
                "2025-01-11",
                "--output",
                str(bad_out),
                "--workers",
                "0",
            ]
            with (
                patch.object(sys, "argv", bad_argv),
                patch("sys.stderr", new=io.StringIO()),
                self.assertRaises(SystemExit) as ctx,
            ):
                market_data_main()
            self.assertNotEqual(ctx.exception.code, 0)
            self.assertFalse(bad_out.exists())

    def test_market_data_exports_default_workers_and_help_text(self):
        self.assertEqual(MARKET_DATA_DEFAULT_WORKERS, 5)
        stdout = io.StringIO()
        with (
            patch.object(sys, "argv", ["market_data", "--help"]),
            patch("sys.stdout", new=stdout),
            self.assertRaises(SystemExit) as ctx,
        ):
            market_data_main()
        self.assertEqual(ctx.exception.code, 0)
        normalized_help = " ".join(stdout.getvalue().split())
        self.assertIn(
            "Maximum concurrent Yahoo Finance downloads (default: 5)",
            normalized_help,
        )


class ResolveConcurrencyTests(unittest.TestCase):
    def _make_fake_yf(self, quotes_by_isin, delay_s=0.0, fail_isins=None):
        fail_isins = set(fail_isins or ())
        lock = threading.Lock()
        in_flight = 0
        max_in_flight = 0
        calls = []
        cache_locations = []

        class FakeSearch:
            def __init__(self, isin, **_kwargs):
                nonlocal in_flight, max_in_flight
                with lock:
                    calls.append(isin)
                    in_flight += 1
                    max_in_flight = max(max_in_flight, in_flight)
                try:
                    if delay_s:
                        time.sleep(delay_s)
                    if isin in fail_isins:
                        raise RuntimeError(f"search failed for {isin}")
                    self.quotes = list(quotes_by_isin.get(isin, []))
                finally:
                    with lock:
                        in_flight -= 1

        def set_tz_cache_location(location):
            cache_locations.append(location)

        module = SimpleNamespace(
            Search=FakeSearch,
            set_tz_cache_location=set_tz_cache_location,
        )
        return module, lambda: max_in_flight, calls, cache_locations

    def test_resolve_bounded_concurrency_latency_and_single_worker_parity(self):
        positions = [
            {
                "broker_ticker": f"ETF{i:02d}",
                "isin": f"IE00SYNTH{i:04d}",
                "quantity": float(i + 1),
                "currency": "EUR",
                "open": True,
            }
            for i in range(30)
        ]
        quotes_by_isin = {
            p["isin"]: [{"symbol": f"{p['broker_ticker']}.DE"}] for p in positions
        }
        with TemporaryDirectory() as folder:
            base = Path(folder)
            snapshot_path = base / "snapshot.json"
            snapshot_path.write_text(
                json.dumps({"positions": positions}), encoding="utf-8"
            )
            cache_dir = base / "tz-cache"

            out_5 = base / "out-5"
            fake_yf_5, get_max_5, calls_5, locations_5 = self._make_fake_yf(
                quotes_by_isin, delay_s=0.1
            )
            argv_5 = [
                "resolve",
                "--snapshot",
                str(snapshot_path),
                "--output",
                str(out_5),
                "--workers",
                "5",
                "--cache-dir",
                str(cache_dir),
            ]
            stdout_5 = io.StringIO()
            t0 = time.perf_counter()
            with (
                patch.dict(sys.modules, {"yfinance": fake_yf_5}),
                patch.object(sys, "argv", argv_5),
                patch("sys.stdout", new=stdout_5),
            ):
                resolve_main()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0

            self.assertEqual(get_max_5(), 5)
            self.assertLess(elapsed_ms, 750.0)
            self.assertEqual(len(calls_5), 30)
            self.assertEqual(locations_5, [str(cache_dir)])

            out_1 = base / "out-1"
            fake_yf_1, get_max_1, _, _ = self._make_fake_yf(quotes_by_isin, delay_s=0.0)
            argv_1 = [
                "resolve",
                "--snapshot",
                str(snapshot_path),
                "--output",
                str(out_1),
                "--workers",
                "1",
                "--cache-dir",
                str(cache_dir),
            ]
            stdout_1 = io.StringIO()
            with (
                patch.dict(sys.modules, {"yfinance": fake_yf_1}),
                patch.object(sys, "argv", argv_1),
                patch("sys.stdout", new=stdout_1),
            ):
                resolve_main()

            self.assertEqual(get_max_1(), 1)
            self.assertEqual(
                (out_5 / "mapping.json").read_text(encoding="utf-8"),
                (out_1 / "mapping.json").read_text(encoding="utf-8"),
            )
            self.assertEqual(
                (out_5 / "portfolio.csv").read_text(encoding="utf-8"),
                (out_1 / "portfolio.csv").read_text(encoding="utf-8"),
            )
            self.assertEqual(stdout_5.getvalue(), stdout_1.getvalue())

    def test_resolve_deduplicates_isins_and_preserves_order(self):
        snapshot = {
            "positions": [
                {
                    "broker_ticker": "DUP1",
                    "isin": "IE00SHARED001",
                    "quantity": 1.0,
                    "currency": "EUR",
                    "open": True,
                },
                {
                    "broker_ticker": "CLOSED",
                    "isin": "IE00CLOSED001",
                    "quantity": 0.0,
                    "currency": "EUR",
                    "open": False,
                },
                {
                    "broker_ticker": "UNIQ",
                    "isin": "IE00UNIQUE002",
                    "quantity": 2.0,
                    "currency": "EUR",
                    "open": True,
                },
                {
                    "broker_ticker": "DUP2",
                    "quantity": 3.0,
                    "currency": "EUR",
                    "open": True,
                },
            ]
        }
        identities = {
            "DUP2": {"isin": "IE00SHARED001", "name": "Shared Fund", "source": "test"}
        }
        quotes_by_isin = {
            "IE00SHARED001": [{"symbol": "DUP1.DE"}, {"symbol": "DUP2.DE"}],
            "IE00UNIQUE002": [{"symbol": "UNIQ.DE"}],
        }
        with TemporaryDirectory() as folder:
            base = Path(folder)
            snapshot_path = base / "snapshot.json"
            identities_path = base / "identities.json"
            snapshot_path.write_text(json.dumps(snapshot), encoding="utf-8")
            identities_path.write_text(json.dumps(identities), encoding="utf-8")
            out_dir = base / "out"
            cache_dir = base / "tz-cache"
            fake_yf, _, calls, _ = self._make_fake_yf(quotes_by_isin)
            argv = [
                "resolve",
                "--snapshot",
                str(snapshot_path),
                "--identities",
                str(identities_path),
                "--output",
                str(out_dir),
                "--cache-dir",
                str(cache_dir),
            ]
            with (
                patch.dict(sys.modules, {"yfinance": fake_yf}),
                patch.object(sys, "argv", argv),
                patch("sys.stdout", new=io.StringIO()),
            ):
                resolve_main()

            self.assertEqual(sorted(calls), ["IE00SHARED001", "IE00UNIQUE002"])
            mapping = json.loads((out_dir / "mapping.json").read_text(encoding="utf-8"))
            self.assertEqual(
                [item["broker_ticker"] for item in mapping], ["DUP1", "UNIQ", "DUP2"]
            )
            self.assertEqual(mapping[0]["ticker"], "DUP1.DE")
            self.assertEqual(mapping[2]["ticker"], "DUP2.DE")
            self.assertEqual(
                mapping[0]["isin_search_results"], quotes_by_isin["IE00SHARED001"]
            )
            self.assertEqual(
                mapping[2]["isin_search_results"], quotes_by_isin["IE00SHARED001"]
            )

    def test_resolve_isolates_search_errors_and_exits_with_partial_portfolio(self):
        snapshot = {
            "positions": [
                {
                    "broker_ticker": "OK1",
                    "isin": "IE00OK000001",
                    "quantity": 1.0,
                    "currency": "EUR",
                    "open": True,
                },
                {
                    "broker_ticker": "BAD1",
                    "isin": "IE00FAIL0001",
                    "quantity": 2.0,
                    "currency": "EUR",
                    "open": True,
                },
                {
                    "broker_ticker": "BAD2",
                    "isin": "IE00FAIL0001",
                    "quantity": 3.0,
                    "currency": "EUR",
                    "open": True,
                },
                {
                    "broker_ticker": "NOISIN",
                    "quantity": 4.0,
                    "currency": "EUR",
                    "open": True,
                },
            ]
        }
        with TemporaryDirectory() as folder:
            base = Path(folder)
            snapshot_path = base / "snapshot.json"
            snapshot_path.write_text(json.dumps(snapshot), encoding="utf-8")
            out_dir = base / "out"
            cache_dir = base / "tz-cache"
            fake_yf, _, calls, _ = self._make_fake_yf(
                {"IE00OK000001": [{"symbol": "OK1.DE"}]},
                fail_isins={"IE00FAIL0001"},
            )
            argv = [
                "resolve",
                "--snapshot",
                str(snapshot_path),
                "--output",
                str(out_dir),
                "--cache-dir",
                str(cache_dir),
            ]
            with (
                patch.dict(sys.modules, {"yfinance": fake_yf}),
                patch.object(sys, "argv", argv),
                patch("sys.stdout", new=io.StringIO()),
                self.assertRaises(SystemExit) as ctx,
            ):
                resolve_main()

            self.assertEqual(
                str(ctx.exception),
                "Unresolved instruments remain; the generated CSV is a partial portfolio",
            )
            self.assertEqual(sorted(calls), ["IE00FAIL0001", "IE00OK000001"])
            mapping = json.loads((out_dir / "mapping.json").read_text(encoding="utf-8"))
            self.assertEqual(
                [m["broker_ticker"] for m in mapping], ["OK1", "BAD1", "BAD2", "NOISIN"]
            )
            self.assertEqual(
                mapping[0]["provider_mapping_status"], "matched_by_isin_search"
            )
            self.assertEqual(mapping[1]["error"], "search failed for IE00FAIL0001")
            self.assertEqual(mapping[2]["error"], "search failed for IE00FAIL0001")
            self.assertNotIn("error", mapping[3])
            with (out_dir / "portfolio.csv").open(
                newline="", encoding="utf-8"
            ) as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(
                rows,
                [
                    {
                        "ticker": "OK1.DE",
                        "quantity": "1.0",
                        "currency": "EUR",
                        "calendar": "XETR",
                    }
                ],
            )

    def test_resolve_reuses_persistent_cache_dir_and_validates_workers(self):
        self.assertEqual(
            RESOLVE_DEFAULT_CACHE_DIR,
            Path(__file__).resolve().parent.parent / ".cache" / "yfinance-tz",
        )
        snapshot = {
            "positions": [
                {
                    "broker_ticker": "OK1",
                    "isin": "IE00OK000001",
                    "quantity": 1.0,
                    "currency": "EUR",
                    "open": True,
                }
            ]
        }
        with TemporaryDirectory() as folder:
            base = Path(folder)
            snapshot_path = base / "snapshot.json"
            snapshot_path.write_text(json.dumps(snapshot), encoding="utf-8")
            cache_dir = base / "shared-cache"
            cache_locations = []
            for idx in range(2):
                out_dir = base / f"run-{idx}"
                fake_yf, _, _, locations = self._make_fake_yf(
                    {"IE00OK000001": [{"symbol": "OK1.DE"}]}
                )
                argv = [
                    "resolve",
                    "--snapshot",
                    str(snapshot_path),
                    "--output",
                    str(out_dir),
                    "--cache-dir",
                    str(cache_dir),
                ]
                with (
                    patch.dict(sys.modules, {"yfinance": fake_yf}),
                    patch.object(sys, "argv", argv),
                    patch("sys.stdout", new=io.StringIO()),
                ):
                    resolve_main()
                cache_locations.extend(locations)
                self.assertFalse((out_dir / ".provider-cache").exists())

            self.assertTrue(cache_dir.is_dir())
            self.assertEqual(cache_locations, [str(cache_dir), str(cache_dir)])

            bad_out = base / "bad-workers-out"
            bad_argv = [
                "resolve",
                "--snapshot",
                str(snapshot_path),
                "--output",
                str(bad_out),
                "--workers",
                "0",
            ]
            with (
                patch.object(sys, "argv", bad_argv),
                patch("sys.stderr", new=io.StringIO()),
                self.assertRaises(SystemExit) as ctx,
            ):
                resolve_main()
            self.assertNotEqual(ctx.exception.code, 0)
            self.assertFalse(bad_out.exists())

    def test_resolve_exports_default_workers_and_help_text(self):
        self.assertEqual(RESOLVE_DEFAULT_WORKERS, 5)
        stdout = io.StringIO()
        with (
            patch.object(sys, "argv", ["resolve", "--help"]),
            patch("sys.stdout", new=stdout),
            self.assertRaises(SystemExit) as ctx,
        ):
            resolve_main()
        self.assertEqual(ctx.exception.code, 0)
        normalized_help = " ".join(stdout.getvalue().split())
        self.assertIn(
            "Maximum concurrent Yahoo Finance ISIN searches (default: 5)",
            normalized_help,
        )


if __name__ == "__main__":
    unittest.main()
