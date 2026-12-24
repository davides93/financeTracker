import csv
import hashlib
import json
import math
import tempfile
import unittest
from datetime import datetime, timedelta
from itertools import pairwise
from pathlib import Path

from forecasting.core import (
    boundaries,
    max_abs_log_return,
    metrics,
    read_series,
    save_json,
    seasonal,
    windows,
    write_price_series_csv,
)


class EvaluationTests(unittest.TestCase):
    def test_no_target_leakage_and_disjoint_splits(self):
        data = list(range(100))
        train_end, validation_end = boundaries(len(data), 7, 14)
        validation = list(windows(data, train_end, validation_end, 7, 28))
        test = list(windows(data, validation_end, len(data), 7, 28))
        for origin, history, target in validation + test:
            self.assertLess(max(history), min(target))
            self.assertEqual(history[-1], origin - 1)
            self.assertEqual(len(target), 7)
        self.assertLess(
            max(y for _, _, ys in validation for y in ys),
            min(y for _, _, ys in test for y in ys),
        )

    def test_known_errors_and_interval_coverage(self):
        result = metrics([2, 4], [1, 5], [[0, 1, 2], [3, 5, 6]])
        self.assertEqual(result["mae"], 1)
        self.assertEqual(result["rmse"], 1)
        self.assertEqual(result["bias"], 0)
        self.assertEqual(result["coverage_80"], 1)
        self.assertAlmostEqual(result["pinball"], 0.25)

    def test_invalid_predictions_rejected(self):
        for prediction in ([1], [1, float("nan")]):
            with self.assertRaises(ValueError):
                metrics([1, 2], prediction)
        with self.assertRaises(ValueError):
            metrics([1], [1], [[2, 1, 0]])

    def test_multi_season_baseline(self):
        self.assertEqual(seasonal([8, 1, 2, 3], 7, 3), [1, 2, 3, 1, 2, 3, 1])

    def test_csv_rejects_gap_duplicate_and_nan(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "series.csv"
            cases: list[tuple[list[int], list[int | str]]] = [
                ([0, 1, 2], [1, 2, 3]),
                ([0, 1, 3], [1, 2, 3]),
                ([0, 1, 1], [1, 2, 3]),
                ([0, 1, 2], [1, 2, "nan"]),
            ]
            for offsets, values in cases:
                with path.open("w", newline="") as stream:
                    writer = csv.writer(stream)
                    writer.writerow(["timestamp", "target"])
                    for offset, value in zip(offsets, values):
                        writer.writerow(
                            [
                                (
                                    datetime(2025, 1, 1) + timedelta(days=offset)
                                ).isoformat(),
                                value,
                            ]
                        )
                if offsets == [0, 1, 2] and values == [1, 2, 3]:
                    self.assertEqual(read_series(path)[1], [1, 2, 3])
                else:
                    with self.assertRaises(ValueError):
                        read_series(path)

    def test_max_abs_log_return_matches_inline_formula_and_boundaries(self):
        cases = [
            [100.0, 105.0, 95.0, 102.0],
            [1.0, math.exp(0.5), math.exp(0.5)],
            [math.exp(0.5), 1.0],
            [100.0, 100.0 * math.exp(0.5001), 101.0],
            [100.0, 100.0 * math.exp(-0.6)],
        ]
        for prices in cases:
            expected = max(abs(math.log(b) - math.log(a)) for a, b in pairwise(prices))
            self.assertEqual(max_abs_log_return(prices), expected)
        self.assertEqual(max_abs_log_return([1.0, math.exp(0.5)]), 0.5)
        self.assertGreater(max_abs_log_return([100.0, 100.0 * math.exp(0.5001)]), 0.5)

    def test_max_abs_log_return_rejects_short_or_invalid_prices(self):
        for bad in (
            [],
            [100.0],
            [100.0, 0.0],
            [100.0, -5.0],
            [100.0, float("nan")],
            [100.0, float("inf")],
            [100.0, float("-inf")],
        ):
            with self.assertRaises(ValueError):
                max_abs_log_return(bad)

    def test_write_price_series_csv_writes_utf8_hash_and_rejects_collision(self):
        with tempfile.TemporaryDirectory() as folder:
            tuple_path = Path(folder) / "tuples.csv"
            dict_path = Path(folder) / "dicts.csv"
            rows = [
                ("2025-01-01", 100.0),
                ("2025-01-02", 101.5),
                ("2025-01-03", 102.25),
            ]
            digest = write_price_series_csv(tuple_path, rows)
            raw_bytes = tuple_path.read_bytes()
            self.assertEqual(digest, hashlib.sha256(raw_bytes).hexdigest())
            self.assertEqual(
                raw_bytes.decode("utf-8").splitlines()[0], "timestamp,target"
            )
            self.assertEqual(read_series(tuple_path)[1], [100.0, 101.5, 102.25])

            dict_rows = [{"timestamp": ts, "target": val} for ts, val in rows]
            dict_digest = write_price_series_csv(dict_path, dict_rows)
            self.assertEqual(dict_digest, digest)
            self.assertEqual(dict_path.read_bytes(), raw_bytes)

            with self.assertRaises(FileExistsError):
                write_price_series_csv(tuple_path, rows)

    def test_save_json_creates_parents_writes_utf8_and_rejects_existing(self):
        with tempfile.TemporaryDirectory() as folder:
            nested_path = Path(folder) / "nested" / "dir" / "report.json"
            payload = {"status": "ok", "currency": "€", "items": [1, 2]}
            save_json(nested_path, payload)

            raw_bytes = nested_path.read_bytes()
            text = raw_bytes.decode("utf-8")
            self.assertTrue(text.endswith("\n"))
            self.assertEqual(text, json.dumps(payload, indent=2) + "\n")
            self.assertEqual(json.loads(text), payload)

            str_path = str(Path(folder) / "from-str" / "report.json")
            save_json(str_path, payload)
            self.assertEqual(Path(str_path).read_bytes(), raw_bytes)

            with self.assertRaises(FileExistsError):
                save_json(nested_path, {"status": "overwrite"})
            self.assertEqual(nested_path.read_bytes(), raw_bytes)

    def test_save_json_rejects_nan_and_infinity(self):
        with tempfile.TemporaryDirectory() as folder:
            for index, bad_value in enumerate(
                [float("nan"), float("inf"), float("-inf")]
            ):
                target = Path(folder) / f"bad-{index}.json"
                with self.assertRaises(ValueError):
                    save_json(target, {"value": bad_value})


if __name__ == "__main__":
    unittest.main()
