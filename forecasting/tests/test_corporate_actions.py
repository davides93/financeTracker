import hashlib
import io
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from forecasting.corporate_actions import main, repair_split


class CorporateActionTests(unittest.TestCase):
    def test_partial_split_repair_preserves_moves_and_rejects_double_adjustment(self):
        rows = [
            {"timestamp": "2026-10-23", "target": "500"},
            {"timestamp": "2026-10-26", "target": "5.05"},
            {"timestamp": "2026-10-27", "target": "5.10"},
        ]
        fixed, count = repair_split(rows, 100, "2026-10-26", "2026-10-27")
        self.assertEqual(count, 1)
        self.assertEqual([r["target"] for r in fixed], [5.0, 5.05, 5.10])
        self.assertEqual(rows[0]["target"], "500")
        with self.assertRaisesRegex(ValueError, "double-adjust"):
            repair_split(fixed, 100, "2026-10-26", "2026-10-27")

    def test_repair_split_rejects_remaining_large_discontinuity(self):
        rows = [
            {"timestamp": "2026-10-23", "target": "500"},
            {"timestamp": "2026-10-26", "target": "5.0"},
            {"timestamp": "2026-10-27", "target": "10.0"},
        ]
        with self.assertRaisesRegex(
            ValueError, "Large discontinuities remain after the adjustment"
        ):
            repair_split(rows, 100, "2026-10-26", "2026-10-27")

    def test_main_writes_repaired_utf8_csv_and_audit_hashes(self):
        with TemporaryDirectory() as folder:
            src = Path(folder) / "input.csv"
            out = Path(folder) / "repaired.csv"
            src.write_text(
                "timestamp,target\n2026-10-23,500\n2026-10-26,5.05\n2026-10-27,5.10\n",
                encoding="utf-8",
            )
            argv = [
                "corporate_actions",
                "--csv",
                str(src),
                "--factor",
                "100",
                "--first-adjusted-date",
                "2026-10-26",
                "--official-ex-date",
                "2026-10-27",
                "--source-url",
                "https://example.com/split",
                "--output",
                str(out),
            ]
            with (
                patch.object(sys, "argv", argv),
                patch("sys.stdout", new=io.StringIO()),
            ):
                main()
            self.assertEqual(
                out.read_text(encoding="utf-8").splitlines(),
                [
                    "timestamp,target",
                    "2026-10-23,5.0",
                    "2026-10-26,5.05",
                    "2026-10-27,5.1",
                ],
            )
            audit = json.loads(
                out.with_suffix(".audit.json").read_text(encoding="utf-8")
            )
            self.assertEqual(audit["rows_rescaled"], 1)
            self.assertEqual(
                audit["source_sha256"], hashlib.sha256(src.read_bytes()).hexdigest()
            )
            self.assertEqual(
                audit["output_sha256"], hashlib.sha256(out.read_bytes()).hexdigest()
            )


if __name__ == "__main__":
    unittest.main()
