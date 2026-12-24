"""Shared CLI defaults, validation, and lazy cache setup for Yahoo Finance scripts."""

import argparse
from pathlib import Path
from typing import Any

DEFAULT_WORKERS = 5
DEFAULT_CACHE_DIR = Path(__file__).resolve().parent / ".cache" / "yfinance-tz"


def add_yfinance_cli_args(parser: argparse.ArgumentParser, workers_help: str) -> None:
    parser.add_argument(
        "--workers",
        type=int,
        default=DEFAULT_WORKERS,
        help=workers_help,
    )
    parser.add_argument(
        "--cache-dir",
        default=str(DEFAULT_CACHE_DIR),
        help="Persistent yfinance timezone cache directory",
    )


def validate_workers(parser: argparse.ArgumentParser, workers: int) -> None:
    if workers < 1:
        parser.error("--workers must be at least 1")


def configure_yfinance_cache(cache_dir: str | Path) -> Any:
    cache_path = Path(cache_dir)
    cache_path.mkdir(parents=True, exist_ok=True)
    import yfinance as yf

    yf.set_tz_cache_location(str(cache_path))
    return yf
