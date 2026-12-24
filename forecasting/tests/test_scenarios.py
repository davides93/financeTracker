import csv
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from typing import Any
from unittest import mock

import forecasting.monitor as monitor_module
import forecasting.scenarios as scenarios_module
from forecasting.directa import parse
from forecasting.directa_app import load_config
from forecasting.monitor import refresh, report
from forecasting.scenarios import (
    add_months,
    build_timeline,
    project,
    project_scenarios,
    schedule,
)


class ScenarioTests(unittest.TestCase):
    def config(self):
        return {
            "start_date": "2026-11-06",
            "years": 5,
            "accounts": {
                "directa": {"initial_eur": 10000, "monthly_eur": 200},
                "revolut": {"initial_eur": 2000, "weekly_eur": 50},
            },
        }

    def test_contribution_counts_and_zero_return(self):
        result = project(self.config(), {"directa": 0, "revolut": 0})
        self.assertEqual(
            result["contributions_by_account_eur"], {"directa": 12000, "revolut": 13000}
        )
        self.assertEqual(result["final"]["total_eur"], 37000)
        self.assertEqual(result["final"]["growth_eur"], 0)

    def test_growth_without_flows(self):
        config = {
            "start_date": "2027-01-01",
            "years": 4,
            "accounts": {"a": {"initial_eur": 100}},
        }
        result = project(config, {"a": 0.1})
        self.assertAlmostEqual(result["final"]["total_eur"], 100 * 1.1**4)
        self.assertLess(project(config, {"a": -0.1})["final"]["total_eur"], 100)

    def test_end_month_and_no_initial_payment(self):
        self.assertEqual(add_months(date(2028, 1, 31), 1), date(2028, 2, 29))
        self.assertEqual(
            schedule(date(2028, 1, 31), date(2028, 3, 31), monthly=100),
            {date(2028, 2, 29): 100, date(2028, 3, 31): 100},
        )

    def test_invalid_inputs(self):
        for rate in (-1, float("nan")):
            with self.assertRaises(ValueError):
                project(self.config(), {"directa": rate, "revolut": 0})

    def test_shared_timeline_exact_parity(self):
        config: dict[str, Any] = {
            "start_date": "2028-01-31",
            "years": 5,
            "inflation_assumption": 0.025,
            "accounts": {
                "directa": {"initial_eur": 10000, "monthly_eur": 200, "weekly_eur": 25},
                "revolut": {"initial_eur": 2000, "weekly_eur": 50},
            },
            "scenarios": {
                "avverso": {"directa": -0.04, "revolut": -0.02},
                "invariato": {"directa": 0.0, "revolut": 0.0},
                "esempio": {"directa": 0.05, "revolut": 0.04},
                "favorevole": {"directa": 0.08, "revolut": 0.07},
            },
        }
        timeline = build_timeline(config)
        batch = project_scenarios(config, timeline=timeline)
        for name, rates in config["scenarios"].items():
            standalone = project(config, rates)
            shared = project(config, rates, timeline=timeline)
            self.assertEqual(shared, standalone)
            self.assertEqual(batch[name], standalone)


class DirectaTests(unittest.TestCase):
    def fixture(self, extra=None):
        rows = [
            [
                "Data",
                "Liquidità",
                "Finanziamento long",
                "Garanzia short",
                "Portafoglio",
                "Patrimonio",
                "Note",
                "",
                "Data",
                "Descrizione",
                "Valore",
                "Descrizione titolo",
                "Isin",
                "Ticker",
            ],
            [
                "1/1/26",
                "10,00",
                "0",
                "0",
                "1.000,00",
                "1.010,00",
                "",
                "",
                "1/13/26",
                "Bonifico",
                "200,00",
                "",
                "",
                "",
            ],
            [
                "1/13/26",
                "10,00",
                "0",
                "0",
                "1.210,00",
                "1.220,00",
                "",
                "",
                "1/13/26",
                "Bollo portafoglio titoli*",
                "-4,00",
                "",
                "",
                "",
            ],
            [
                "1/14/26",
                "10,00",
                "0",
                "0",
                "1.220,00",
                "1.230,00",
                "Valori provvisori della giornata in corso",
                "",
                "",
                "",
                "",
                "",
                "",
                "",
            ],
        ]
        if extra:
            rows.append(extra)
        return rows

    def run_parse(self, rows):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "export.csv"
            with path.open("w", encoding="utf-8-sig", newline="") as f:
                csv.writer(f, delimiter=";").writerows(rows)
            return parse(path)

    def test_independent_dates_provisional_and_costs(self):
        result = self.run_parse(self.fixture())
        self.assertEqual(result["movements"][0]["date"], "2026-01-13")
        self.assertEqual(result["latest_confirmed"]["date"], "2026-01-13")
        self.assertEqual(
            result["performance"]["value_change_less_external_flows_eur"], "10.00"
        )

    def test_unknown_flow_blocks_performance(self):
        rows = self.fixture()
        rows[1][9] = "Rettifica"
        self.assertIsNone(self.run_parse(rows)["performance"])

    def test_offset_headers_preserve_first_deposit(self):
        rows = self.fixture()
        header = rows[0]
        right_header = [""] * 8 + header[8:]
        left_header = header[:8] + rows[1][8:]
        rows[1][8:] = [""] * 6
        result = self.run_parse([right_header, left_header] + rows[1:])
        self.assertEqual(result["performance"]["external_flows_eur"], "200.00")

    def test_bad_total_and_duplicates_fail(self):
        rows = self.fixture()
        rows[1][5] = "1.011,00"
        with self.assertRaises(ValueError):
            self.run_parse(rows)
        rows = self.fixture()
        with self.assertRaises(ValueError):
            self.run_parse(rows + [rows[1]])

    def test_monitor_refresh_and_future_dates(self):
        imported = self.run_parse(self.fixture())
        config: dict[str, Any] = {
            "start_date": "2026-01-14",
            "years": 5,
            "accounts": {
                "directa": {"initial_eur": 1, "monthly_eur": 200},
                "revolut": {"initial_eur": 1, "weekly_eur": 50},
            },
            "scenarios": {"invariato": {"directa": 0, "revolut": 0}},
        }
        rev = {"as_of": "2026-01-13", "estimated_total_value_eur": 200}
        snapshot = {"as_of": "2026-01-13", "cash_eur": 5, "securities_eur": 1210}
        result = refresh(config, imported, rev, snapshot)
        self.assertEqual(result["audit"]["latest_known_total_eur"], 1420)
        self.assertEqual(result["audit"]["snapshot_cash_difference_eur"], 5)
        self.assertEqual(result["results"]["invariato"]["final"]["total_eur"], 26420)
        self.assertEqual(config["accounts"]["directa"]["initial_eur"], 1)
        config["start_date"] = "2026-01-12"
        with self.assertRaises(ValueError):
            refresh(config, imported, rev, snapshot)

    def test_monitor_refresh_calls_schedule_once_per_account_across_scenarios(self):
        imported = self.run_parse(self.fixture())
        config: dict[str, Any] = {
            "start_date": "2026-01-14",
            "years": 5,
            "accounts": {
                "directa": {"initial_eur": 1, "monthly_eur": 200},
                "revolut": {"initial_eur": 1, "weekly_eur": 50},
            },
            "scenarios": {
                "avverso": {"directa": -0.04, "revolut": -0.02},
                "invariato": {"directa": 0.0, "revolut": 0.0},
                "esempio": {"directa": 0.05, "revolut": 0.04},
                "favorevole": {"directa": 0.08, "revolut": 0.07},
            },
        }
        rev = {"as_of": "2026-01-13", "estimated_total_value_eur": 200}
        snapshot = {"as_of": "2026-01-13", "cash_eur": 5, "securities_eur": 1210}
        with mock.patch.object(
            scenarios_module, "schedule", wraps=schedule
        ) as schedule_spy:
            bundle = refresh(config, imported, rev, snapshot)
        self.assertEqual(schedule_spy.call_count, 2)
        for name, rates in config["scenarios"].items():
            self.assertEqual(
                bundle["results"][name],
                project(bundle["config"], rates),
            )

    def test_monitor_report_and_main_sidecar_config_and_installment_edges(self):
        imported = self.run_parse(self.fixture())
        rev = {
            "as_of": "2026-01-13",
            "estimated_total_value_eur": 200,
            "historical_test_mae_relative_to_zero_return_percent": 1.5,
            "validation_patch_pinball_change_percent": 0.8,
        }
        snapshot = {"as_of": "2026-01-13", "cash_eur": 5, "securities_eur": 1210}
        cases = [
            (
                {"initial_eur": 1, "monthly_eur": 0},
                {"initial_eur": 1, "weekly_eur": 0},
                0,
                0,
            ),
            (
                {"initial_eur": 1, "monthly_eur": 200, "weekly_eur": 25},
                {"initial_eur": 1, "monthly_eur": 100, "weekly_eur": 50},
                60,
                260,
            ),
        ]
        for directa_acc, revolut_acc, exp_monthly, exp_weekly in cases:
            config = {
                "start_date": "2026-01-14",
                "years": 5,
                "accounts": {"directa": directa_acc, "revolut": revolut_acc},
                "scenarios": {
                    "avverso": {"directa": -0.04, "revolut": -0.02},
                    "invariato": {"directa": 0.0, "revolut": 0.0},
                    "esempio": {"directa": 0.05, "revolut": 0.04},
                    "favorevole": {"directa": 0.08, "revolut": 0.07},
                },
            }
            bundle = refresh(config, imported, rev, snapshot)
            timeline = build_timeline(bundle["config"])
            counts = {
                "monthly": timeline["installment_counts"]["directa"]["monthly"],
                "weekly": timeline["installment_counts"]["revolut"]["weekly"],
            }
            self.assertEqual(counts, {"monthly": exp_monthly, "weekly": exp_weekly})
            standalone_md = report(bundle, imported, rev, snapshot)
            precomputed_md = report(
                bundle, imported, rev, snapshot, installment_counts=counts
            )
            self.assertEqual(precomputed_md, standalone_md)
            self.assertIn(
                f"{exp_monthly} rate mensili Directa e {exp_weekly} rate settimanali Revolut",
                precomputed_md,
            )

        config = {
            "start_date": "2026-01-14",
            "years": 5,
            "accounts": {
                "directa": {"initial_eur": 1, "monthly_eur": 200},
                "revolut": {"initial_eur": 1, "weekly_eur": 50},
            },
            "scenarios": {
                "avverso": {"directa": -0.04, "revolut": -0.02},
                "invariato": {"directa": 0.0, "revolut": 0.0},
                "esempio": {"directa": 0.05, "revolut": 0.04},
                "favorevole": {"directa": 0.08, "revolut": 0.07},
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cfg_path = root / "config.json"
            dir_path = root / "directa.json"
            rev_path = root / "revolut.json"
            snap_path = root / "snapshot.json"
            out_dir = root / "out"
            cfg_path.write_text(json.dumps(config))
            dir_path.write_text(json.dumps(imported))
            rev_path.write_text(json.dumps(rev))
            snap_path.write_text(json.dumps(snapshot))
            argv = [
                "monitor",
                "--config",
                str(cfg_path),
                "--directa",
                str(dir_path),
                "--revolut",
                str(rev_path),
                "--snapshot",
                str(snap_path),
                "--output",
                str(out_dir),
            ]
            with (
                mock.patch.object(sys, "argv", argv),
                mock.patch.object(
                    scenarios_module, "schedule", wraps=schedule
                ) as scenarios_spy,
                mock.patch.object(
                    monitor_module, "schedule", wraps=schedule
                ) as monitor_spy,
                mock.patch("builtins.print"),
            ):
                monitor_module.main()
            self.assertEqual(scenarios_spy.call_count, 2)
            self.assertEqual(monitor_spy.call_count, 0)
            scenarios_data = json.loads((out_dir / "scenarios.json").read_text())
            sidecar_data = json.loads((out_dir / "config.json").read_text())
            self.assertEqual(sidecar_data, scenarios_data["config"])

    def test_directa_app_load_config_sidecar_and_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            out_dir = Path(directory)
            scenarios_path = out_dir / "scenarios.json"
            config_path = out_dir / "config.json"
            scenarios_cfg = {"start_date": "2026-02-01", "source": "scenarios"}
            sidecar_cfg = {"start_date": "2026-02-02", "source": "sidecar"}

            # Absent config.json -> fallback to scenarios.json["config"]
            scenarios_path.write_text(json.dumps({"config": scenarios_cfg}))
            self.assertEqual(load_config(out_dir), scenarios_cfg)

            # Fresh config.json (>= mtime) -> reads config.json without parsing scenarios.json
            scenarios_path.write_text("{not valid json")
            config_path.write_text(json.dumps(sidecar_cfg))
            now = scenarios_path.stat().st_mtime + 10
            os.utime(config_path, (now, now))
            self.assertEqual(load_config(out_dir), sidecar_cfg)

            # Stale config.json (< mtime) -> fallback to scenarios.json["config"]
            scenarios_path.write_text(json.dumps({"config": scenarios_cfg}))
            older = scenarios_path.stat().st_mtime - 10
            os.utime(config_path, (older, older))
            self.assertEqual(load_config(out_dir), scenarios_cfg)


if __name__ == "__main__":
    unittest.main()
