import csv
import io
import json
import math
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import torch

from forecasting.lab import (
    DEFAULT_BATCH_SIZE,
    evaluate,
    predict,
    predict_batch,
)
from forecasting.lab import main as lab_main
from forecasting.portfolio_experiment import main as portfolio_main
from forecasting.weights import fingerprint


class _FakeOutputPatchEmbedding(torch.nn.Module):
    def __init__(self, patch_size=16, num_quantiles=3, hidden=4):
        super().__init__()
        out_dim = patch_size * num_quantiles
        self.output_layer = torch.nn.Linear(hidden, out_dim)
        self.residual_layer = torch.nn.Linear(hidden, out_dim)
        with torch.no_grad():
            for layer in (self.output_layer, self.residual_layer):
                layer.weight.zero_()
                layer.bias.zero_()
                # Place P10 below median and P90 above median so tail spread changes width.
                for step in range(patch_size):
                    layer.bias[step] = -0.01
                    layer.bias[patch_size + step] = 0.0
                    layer.bias[2 * patch_size + step] = 0.01


class _FakeChronosModel(torch.nn.Module):
    def __init__(self, patch_size=16, num_quantiles=3):
        super().__init__()
        self.chronos_config = SimpleNamespace(output_patch_size=patch_size)
        self.config = SimpleNamespace(_commit_hash="fake-commit-hash")
        self.output_patch_embedding = _FakeOutputPatchEmbedding(
            patch_size=patch_size, num_quantiles=num_quantiles
        )
        # Padding ensures small edits stay within weights.py's 1% parameter budget.
        self.padding = torch.nn.Parameter(torch.ones(50000))


class _FakeChronosPipeline:
    def __init__(self, *, wrong_horizon_at=None, drop_last_batch_item=False):
        self.model = _FakeChronosModel()
        self.quantiles = [0.1, 0.5, 0.9]
        self.calls = []
        self.wrong_horizon_at = wrong_horizon_at
        self.drop_last_batch_item = drop_last_batch_item

    def save_pretrained(self, path, safe_serialization=True):
        Path(path).mkdir(parents=True, exist_ok=True)
        (Path(path) / "saved.txt").write_text(
            f"safe={safe_serialization}", encoding="utf-8"
        )

    def predict_quantiles(
        self,
        inputs,
        *,
        prediction_length,
        quantile_levels,
        context_length,
    ):
        assert torch.is_inference_mode_enabled(), "Expected torch.inference_mode()"
        assert isinstance(inputs, list), "Expected list of 1D tensors"
        assert quantile_levels == [0.1, 0.5, 0.9]
        lengths = []
        for tensor in inputs:
            assert isinstance(tensor, torch.Tensor)
            assert tensor.ndim == 1
            assert tensor.dtype == torch.float32
            lengths.append(int(tensor.shape[0]))
        self.calls.append(
            {
                "batch_size": len(inputs),
                "lengths": lengths,
                "prediction_length": prediction_length,
                "context_length": context_length,
            }
        )
        patch_size = self.model.chronos_config.output_patch_size
        bias = self.model.output_patch_embedding.output_layer.bias.detach()
        spread_low = float(bias[0].item())
        spread_high = float(bias[2 * patch_size].item())

        outputs = []
        for idx, tensor in enumerate(inputs):
            window = tensor[-context_length:]
            # Deterministic function of left-padded history preserving variable-length sensitivity.
            mean_val = float(window.mean().item())
            last_val = float(window[-1].item())
            length_factor = float(window.shape[0]) / float(context_length)
            base_median = 0.5 * mean_val + 0.5 * last_val + 0.001 * length_factor
            steps = (
                prediction_length - 1
                if self.wrong_horizon_at is not None and idx == self.wrong_horizon_at
                else prediction_length
            )
            rows = []
            for step in range(steps):
                median = base_median + 0.0005 * (step + 1)
                low = median + spread_low - 0.0002 * step
                high = median + spread_high + 0.0002 * step
                rows.append([low, median, high])
            outputs.append(torch.tensor([rows], dtype=torch.float32))
        if self.drop_last_batch_item and outputs:
            outputs = outputs[:-1]
        return outputs, None


def _write_daily_csv(path, start_date, values):
    with Path(path).open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["timestamp", "target"])
        for offset, value in enumerate(values):
            ts = (start_date + timedelta(days=offset)).date().isoformat()
            writer.writerow([ts, f"{value:.6f}"])


class BatchingUnitTests(unittest.TestCase):
    def test_predict_batch_chunks_preserves_order_and_uses_inference_mode(self):
        pipeline = _FakeChronosPipeline()
        histories = [[0.01 * (i + j) for j in range(4 + i)] for i in range(7)]
        batched = predict_batch(
            pipeline, histories, horizon=3, context=16, batch_size=3
        )

        self.assertEqual([c["batch_size"] for c in pipeline.calls], [3, 3, 1])
        self.assertEqual(
            [c["lengths"] for c in pipeline.calls],
            [[4, 5, 6], [7, 8, 9], [10]],
        )
        self.assertEqual(len(batched), len(histories))

        # Single-series predict() delegates and matches each element in order.
        single_pipeline = _FakeChronosPipeline()
        for history, (batched_median, batched_qs) in zip(
            histories, batched, strict=True
        ):
            single_median, single_qs = predict(single_pipeline, history, 3, 16)
            self.assertEqual(batched_median, single_median)
            self.assertEqual(batched_qs, single_qs)
        self.assertEqual(len(single_pipeline.calls), len(histories))

    def test_predict_batch_handles_empty_and_rejects_invalid_inputs(self):
        pipeline = _FakeChronosPipeline()
        self.assertEqual(predict_batch(pipeline, [], horizon=5, context=16), [])
        self.assertEqual(pipeline.calls, [])

        for bad_batch_size in (0, -1, -32, False, True, 2.5):
            with self.assertRaises(ValueError):
                predict_batch(
                    pipeline,
                    [[0.1, 0.2]],
                    horizon=2,
                    context=8,
                    batch_size=bad_batch_size,
                )

        mismatched = _FakeChronosPipeline(drop_last_batch_item=True)
        with self.assertRaisesRegex(ValueError, "batch size"):
            predict_batch(
                mismatched, [[0.1, 0.2], [0.2, 0.3]], horizon=2, context=8, batch_size=2
            )

    def test_batched_and_unbatched_numerical_equivalence(self):
        # Include variable-length histories (start=12 < context=32) and full-context histories.
        values = [math.sin(i / 5.0) * 0.02 + 0.001 * (i % 7 - 3) for i in range(90)]
        for target in ("log-return", "level"):
            unbatched_pipeline = _FakeChronosPipeline()
            batched_full_pipeline = _FakeChronosPipeline()
            batched_chunked_pipeline = _FakeChronosPipeline()

            base_args = {
                "horizon": 4,
                "context": 32,
                "period": 4,
                "target": target,
            }
            unbatched = evaluate(
                values,
                SimpleNamespace(**base_args, batch_size=1),
                unbatched_pipeline,
                start=12,
                end=76,
            )
            batched_full = evaluate(
                values,
                SimpleNamespace(**base_args, batch_size=DEFAULT_BATCH_SIZE),
                batched_full_pipeline,
                start=12,
                end=76,
            )
            batched_chunked = evaluate(
                values,
                SimpleNamespace(**base_args, batch_size=5),
                batched_chunked_pipeline,
                start=12,
                end=76,
            )

            # Confirm early windows were shorter than context and later windows reached context.
            lengths = batched_full_pipeline.calls[0]["lengths"]
            self.assertLess(lengths[0], 32)
            self.assertEqual(lengths[-1], 32)
            self.assertEqual(len(batched_full_pipeline.calls), 1)
            self.assertEqual(
                [c["batch_size"] for c in batched_chunked_pipeline.calls],
                [5, 5, 5, 1],
            )

            for candidate in (batched_full, batched_chunked):
                self.assertEqual(candidate["origins"], unbatched["origins"])
                self.assertEqual(candidate["observations"], unbatched["observations"])
                for key in (
                    "pinball",
                    "coverage_80",
                    "mae",
                    "rmse",
                    "bias",
                    "interval_width",
                ):
                    self.assertAlmostEqual(
                        candidate["model"][key], unbatched["model"][key], places=7
                    )
                if target == "log-return":
                    for key in (
                        "mae",
                        "rmse",
                        "bias",
                        "directional_accuracy_active",
                        "directional_coverage",
                    ):
                        self.assertAlmostEqual(
                            candidate["horizon_sum_of_medians_proxy"][key],
                            unbatched["horizon_sum_of_medians_proxy"][key],
                            places=7,
                        )

    def test_evaluate_raises_on_wrong_horizon_and_batches_multi_window_inputs(self):
        values = [0.005 * ((i % 5) - 2) for i in range(60)]
        # Args without batch_size attribute must still work using DEFAULT_BATCH_SIZE.
        args_no_batch = SimpleNamespace(
            horizon=4, context=16, period=4, target="log-return"
        )
        pipeline = _FakeChronosPipeline()
        result = evaluate(values, args_no_batch, pipeline, start=16, end=48)
        self.assertEqual(len(result["origins"]), 8)
        self.assertEqual(len(pipeline.calls), 1)
        self.assertEqual(pipeline.calls[0]["batch_size"], 8)
        self.assertTrue(all(c["batch_size"] > 1 for c in pipeline.calls))

        # Wrong horizon on a non-first element of the batch must raise ValueError.
        bad_pipeline = _FakeChronosPipeline(wrong_horizon_at=3)
        with self.assertRaisesRegex(ValueError, "wrong forecast horizon"):
            evaluate(values, args_no_batch, bad_pipeline, start=16, end=48)

    def test_standalone_lab_cli_batches_base_and_patch(self):
        # 490 rows -> 60/20/20 splits: train_end=294, validation_end=392 -> 98 rows -> 14 windows at horizon=7.
        values = [100.0 + 0.2 * i + math.sin(i / 4.0) for i in range(490)]
        with TemporaryDirectory() as folder:
            root = Path(folder)
            csv_path = root / "series.csv"
            _write_daily_csv(csv_path, datetime(2024, 1, 1), values)

            # Base evaluation: 14 windows -> 1 predict_quantiles call.
            base_pipeline = _FakeChronosPipeline()
            base_out = root / "base.json"
            argv = [
                "lab",
                "evaluate",
                "--csv",
                str(csv_path),
                "--output",
                str(base_out),
            ]
            with (
                patch.object(sys, "argv", argv),
                patch("forecasting.lab.load_pipeline", return_value=base_pipeline),
                patch(
                    "forecasting.lab.importlib.metadata.version",
                    return_value="0.0-test",
                ),
                patch("sys.stdout", new=io.StringIO()),
            ):
                lab_main()
            self.assertEqual(len(base_pipeline.calls), 1)
            self.assertEqual(base_pipeline.calls[0]["batch_size"], 14)

            # Evaluation with --patch: 14 base + 14 edited windows -> 2 predict_quantiles calls.
            patch_pipeline = _FakeChronosPipeline()
            weight = patch_pipeline.model.output_patch_embedding.output_layer.bias
            manifest_path = root / "patch.json"
            manifest_path.write_text(
                json.dumps(
                    {
                        "hypothesis": "Test batched patch evaluation",
                        "tensors": [
                            {
                                "name": "output_patch_embedding.output_layer.bias",
                                "shape": list(weight.shape),
                                "sha256": fingerprint(weight),
                                "entries": [{"index": [0], "value": -0.011}],
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            patch_out = root / "edited.json"
            argv_patch = [
                "lab",
                "evaluate",
                "--csv",
                str(csv_path),
                "--patch",
                str(manifest_path),
                "--output",
                str(patch_out),
            ]
            with (
                patch.object(sys, "argv", argv_patch),
                patch("forecasting.lab.load_pipeline", return_value=patch_pipeline),
                patch(
                    "forecasting.lab.importlib.metadata.version",
                    return_value="0.0-test",
                ),
                patch("sys.stdout", new=io.StringIO()),
            ):
                lab_main()
            self.assertEqual(len(patch_pipeline.calls), 2)
            self.assertEqual([c["batch_size"] for c in patch_pipeline.calls], [14, 14])

    def test_portfolio_experiment_batches_rolling_windows_and_final_forecasts(self):
        # 5 assets x 501 price rows (500 returns): 300 train, 100 validation (20 windows), 100 test (20 windows).
        start_date = datetime(2024, 1, 1)
        train_end = (start_date + timedelta(days=300)).date().isoformat()
        validation_end = (start_date + timedelta(days=400)).date().isoformat()

        with TemporaryDirectory() as folder:
            root = Path(folder)
            assets = []
            for idx in range(5):
                ticker = f"AST{idx}"
                csv_path = root / f"{ticker}.csv"
                prices = [
                    100.0 * math.exp(0.0005 * day + 0.015 * math.sin((day + idx) / 6.0))
                    for day in range(501)
                ]
                _write_daily_csv(csv_path, start_date, prices)
                assets.append(
                    {
                        "ticker": ticker,
                        "file": str(csv_path),
                        "calendar": None,
                        "status": "downloaded_and_calendar_checked",
                    }
                )
            manifest_path = root / "manifest.json"
            manifest_path.write_text(json.dumps({"assets": assets}), encoding="utf-8")

            pipeline = _FakeChronosPipeline()
            out_dir = root / "exp"
            argv = [
                "portfolio_experiment",
                "--manifest",
                str(manifest_path),
                "--model",
                "fake-model",
                "--output",
                str(out_dir),
                "--train-end",
                train_end,
                "--validation-end",
                validation_end,
                "--horizon",
                "5",
                "--context",
                "128",
            ]
            with (
                patch.object(sys, "argv", argv),
                patch(
                    "forecasting.portfolio_experiment.load_pipeline",
                    return_value=pipeline,
                ),
                patch("sys.stdout", new=io.StringIO()),
            ):
                portfolio_main()

            # At most 31 predict_quantiles calls (down from 605): <= 20 val + <= 10 test + 1 final batch.
            self.assertLessEqual(len(pipeline.calls), 31)
            self.assertTrue(all(c["batch_size"] > 1 for c in pipeline.calls))
            # Final forecast stage batches all 5 assets in one call.
            self.assertEqual(pipeline.calls[-1]["batch_size"], 5)

            forecasts = json.loads(
                (out_dir / "forecasts.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(forecasts["assets"]), 5)
            self.assertEqual(
                [item["ticker"] for item in forecasts["assets"]],
                [f"AST{idx}" for idx in range(5)],
            )
            for item in forecasts["assets"]:
                self.assertEqual(len(item["median_log_return_by_step"]), 5)
                self.assertEqual(len(item["p10_p50_p90_log_return_by_step"]), 5)

            report = json.loads((out_dir / "report.json").read_text(encoding="utf-8"))
            self.assertEqual(report["config"]["batch_size"], DEFAULT_BATCH_SIZE)
            self.assertEqual(report["validation_original"]["macro"]["asset_count"], 5)
            self.assertEqual(report["test_original"]["macro"]["asset_count"], 5)

    def test_cli_rejects_non_positive_batch_size(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for bad in ("0", "-4"):
                with (
                    patch.object(
                        sys,
                        "argv",
                        [
                            "lab",
                            "baseline",
                            "--csv",
                            str(root / "missing.csv"),
                            "--output",
                            str(root / f"lab-{bad}.json"),
                            "--batch-size",
                            bad,
                        ],
                    ),
                    patch("sys.stderr", new=io.StringIO()),
                    self.assertRaises(SystemExit) as lab_ctx,
                ):
                    lab_main()
                self.assertEqual(lab_ctx.exception.code, 2)

                with (
                    patch.object(
                        sys,
                        "argv",
                        [
                            "portfolio_experiment",
                            "--manifest",
                            str(root / "missing.json"),
                            "--model",
                            "fake-model",
                            "--output",
                            str(root / f"port-{bad}"),
                            "--batch-size",
                            bad,
                        ],
                    ),
                    patch("sys.stderr", new=io.StringIO()),
                    self.assertRaises(SystemExit) as port_ctx,
                ):
                    portfolio_main()
                self.assertEqual(port_ctx.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
