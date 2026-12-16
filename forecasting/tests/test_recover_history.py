import csv
import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from forecasting.recover_history import (
    main,
    resolve_output_path,
    resolve_source_path,
    validate_ticker,
)


def _write_provider_history(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["Date", "Close", "Adj Close"])
        writer.writerows(rows)


VALID_ROWS = [
    ("2025-01-01", "100.0", "100.0"),
    ("2025-01-02", "101.0", "101.0"),
    ("2025-01-03", "102.0", "102.0"),
    ("2025-01-04", "", ""),
]


def _asset(ticker, **overrides):
    item = {
        "ticker": ticker,
        "quantity": 1.0,
        "currency": "USD",
        "calendar": None,
        "error": "Invalid adjusted price for asset at tail",
    }
    item.update(overrides)
    return item


class RecoverHistorySecurityTests(unittest.TestCase):
    def test_validate_ticker_accepts_valid_and_rejects_unsafe(self):
        for valid in ("AAPL", "^GSPC", "SWDA.MI", "BRK-B", "EURUSD=X"):
            self.assertEqual(validate_ticker(valid), valid)

        for invalid in (
            "",
            None,
            123,
            ["AAPL"],
            "../canary-escaped",
            "/tmp/canary",
            "A/../B",
            "A..B",
            "AAPL\\evil",
            "AAPL\x00",
            "aapl",
            " AAPL ",
            ".AAPL",
            "A" * 41,
        ):
            with self.assertRaises(
                ValueError, msg=f"Expected rejection for {invalid!r}"
            ):
                validate_ticker(invalid)

    def test_containment_helpers_reject_nested_traversal_and_symlinks(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            src = root / "src"
            out = root / "out"
            src.mkdir()
            out.mkdir()

            with self.assertRaises(ValueError):
                resolve_source_path(src, 0, "A/../../../etc")
            with self.assertRaises(ValueError):
                resolve_output_path(out, "../canary-escaped")
            with self.assertRaises(ValueError):
                resolve_output_path(out, "/tmp/canary")
            with self.assertRaises(ValueError):
                resolve_output_path(out, "nested/AAPL")

            # Symlinked provider-history.csv pointing outside source_root must be rejected.
            outside = root / "secret.csv"
            _write_provider_history(outside, VALID_ROWS)
            link_path = src / "000-AAPL" / "provider-history.csv"
            link_path.parent.mkdir(parents=True)
            link_path.symlink_to(outside)
            with self.assertRaises(ValueError):
                resolve_source_path(src, 0, "AAPL")

    def test_cli_blocks_relative_traversal_canary(self):
        with TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            src_dir = work_dir / "src"
            out_dir = work_dir / "out"
            src_dir.mkdir()

            _write_provider_history(
                src_dir / "000-.." / "canary-escaped" / "provider-history.csv",
                VALID_ROWS,
            )
            (src_dir / "manifest.json").write_text(
                json.dumps({"assets": [_asset("../canary-escaped")]}),
                encoding="utf-8",
            )

            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "forecasting.recover_history",
                    "--source",
                    str(src_dir),
                    "--output",
                    str(out_dir),
                ],
                capture_output=True,
                text=True,
                check=True,
            )
            summary = json.loads(proc.stdout)
            self.assertEqual(summary["accepted"], 0)
            self.assertEqual(len(summary["excluded"]), 1)
            self.assertFalse((work_dir / "canary-escaped.csv").exists())

            report = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(report["assets"], [])
            self.assertEqual(len(report["excluded_assets"]), 1)
            self.assertIn("Invalid ticker", report["excluded_assets"][0]["reason"])

    def test_rejects_absolute_nested_missing_and_non_string_tickers(self):
        with TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            src_dir = work_dir / "src"
            out_dir = work_dir / "out"
            canary_abs = work_dir / "abs-canary"
            src_dir.mkdir()

            assets = [
                _asset(str(canary_abs)),
                _asset("A/../../escape"),
                _asset("A..B"),
                _asset(12345),
                {"quantity": 1.0, "currency": "USD", "calendar": None},
            ]
            (src_dir / "manifest.json").write_text(
                json.dumps({"assets": assets}),
                encoding="utf-8",
            )

            main(["--source", str(src_dir), "--output", str(out_dir)])

            self.assertFalse(Path(f"{canary_abs}.csv").exists())
            report = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(report["assets"], [])
            self.assertEqual(len(report["excluded_assets"]), len(assets))
            self.assertEqual(list(out_dir.iterdir()), [out_dir / "manifest.json"])

    def test_valid_tickers_and_symlinked_roots_recover_normally(self):
        with TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            real_src = work_dir / "real_src"
            real_out_parent = work_dir / "real_out_parent"
            real_src.mkdir()
            real_out_parent.mkdir()

            src_link = work_dir / "src_link"
            out_parent_link = work_dir / "out_parent_link"
            src_link.symlink_to(real_src)
            out_parent_link.symlink_to(real_out_parent)
            out_dir = out_parent_link / "recovered"

            tickers = ["AAPL", "^GSPC", "SWDA.MI"]
            for idx, ticker in enumerate(tickers):
                _write_provider_history(
                    real_src / f"{idx:03d}-{ticker}" / "provider-history.csv",
                    VALID_ROWS,
                )
            (real_src / "manifest.json").write_text(
                json.dumps({"assets": [_asset(t) for t in tickers]}),
                encoding="utf-8",
            )

            main(["--source", str(src_link), "--output", str(out_dir)])

            report = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual([a["ticker"] for a in report["assets"]], tickers)
            self.assertEqual(report["excluded_assets"], [])
            for ticker in tickers:
                self.assertTrue(
                    (real_out_parent / "recovered" / f"{ticker}.csv").exists()
                )

    def test_partial_output_is_cleaned_up_on_validation_failure(self):
        with TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            src_dir = work_dir / "src"
            out_dir = work_dir / "out"
            src_dir.mkdir()

            bad_interior_rows = [
                ("2025-01-01", "100.0", "100.0"),
                ("2025-01-02", "101.0", "-5.0"),
                ("2025-01-03", "102.0", "102.0"),
            ]
            _write_provider_history(
                src_dir / "000-AAPL" / "provider-history.csv",
                bad_interior_rows,
            )
            _write_provider_history(
                src_dir / "001-MSFT" / "provider-history.csv",
                VALID_ROWS,
            )
            (src_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "assets": [
                            _asset("AAPL"),
                            _asset("MSFT", error="Currency mismatch for MSFT"),
                        ]
                    }
                ),
                encoding="utf-8",
            )

            main(["--source", str(src_dir), "--output", str(out_dir)])

            self.assertFalse((out_dir / "AAPL.csv").exists())
            self.assertFalse((out_dir / "MSFT.csv").exists())
            report = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(report["assets"], [])
            self.assertEqual(len(report["excluded_assets"]), 2)


if __name__ == "__main__":
    unittest.main()
