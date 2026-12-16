"""Audit cached downloads, removing only explicitly recorded unfinished tail rows."""

import argparse
import csv
import hashlib
import json
import math
import re
from datetime import datetime
from pathlib import Path

from .core import max_abs_log_return, read_series, write_price_series_csv

TICKER_PATTERN = re.compile(r"[A-Z0-9^][A-Z0-9.^=\-]{0,39}")


def validate_ticker(ticker):
    if not isinstance(ticker, str) or not ticker:
        raise ValueError(f"Invalid ticker: {ticker!r}")
    if "/" in ticker or "\\" in ticker or ".." in ticker or "\x00" in ticker:
        raise ValueError(f"Invalid ticker: {ticker!r}")
    if not TICKER_PATTERN.fullmatch(ticker):
        raise ValueError(f"Invalid ticker: {ticker!r}")
    return ticker


def resolve_source_path(source_root, index, ticker):
    raw = (source_root / f"{index:03d}-{ticker}" / "provider-history.csv").resolve()
    if not raw.is_relative_to(source_root) or raw == source_root:
        raise ValueError(f"Source path escapes source directory: {ticker!r}")
    return raw


def resolve_output_path(output_root, ticker):
    path = (output_root / f"{ticker}.csv").resolve()
    if not path.is_relative_to(output_root) or path.parent != output_root:
        raise ValueError(f"Output path escapes output directory: {ticker!r}")
    return path


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument(
        "--recent-contiguous",
        action="store_true",
        help="Trim history through the last calendar gap, recording all exclusions",
    )
    args = parser.parse_args(argv)
    source_root, output_root = Path(args.source).resolve(), Path(args.output).resolve()
    output_root.mkdir(parents=True, exist_ok=False)
    original = json.loads((source_root / "manifest.json").read_text())
    results, excluded = [], []
    for index, item in enumerate(original["assets"]):
        try:
            ticker = validate_ticker(item.get("ticker"))
            raw = resolve_source_path(source_root, index, ticker)
        except ValueError as error:
            excluded.append({**item, "reason": str(error)})
            continue
        if not raw.exists():
            excluded.append({**item, "reason": "No cached daily history"})
            continue
        with raw.open() as stream:
            rows = list(csv.DictReader(stream))
        removed = []
        while rows and (
            not math.isfinite(float(rows[-1]["Adj Close"] or "nan"))
            or not math.isfinite(float(rows[-1]["Close"] or "nan"))
        ):
            removed.append(rows.pop()["Date"])
        if not rows or len(removed) > 2:
            excluded.append(
                {**item, "reason": "No data or more than two incomplete tail sessions"}
            )
            continue
        gap_audit = None
        if args.recent_contiguous:
            import exchange_calendars as xcals

            dates = [datetime.fromisoformat(row["Date"]).date() for row in rows]
            exchange = xcals.get_calendar(
                item["calendar"], start=dates[0], end=dates[-1]
            )
            expected = {
                d.date() for d in exchange.sessions_in_range(dates[0], dates[-1])
            }
            missing, unexpected = expected - set(dates), set(dates) - expected
            if missing or unexpected:
                cutoff = max(missing | unexpected)
                retained = [row for row, day in zip(rows, dates) if day > cutoff]
                gap_audit = {
                    "last_gap_or_unexpected_session": cutoff.isoformat(),
                    "missing_sessions": len(missing),
                    "unexpected_sessions": len(unexpected),
                    "discarded_earlier_rows": len(rows) - len(retained),
                    "policy": "Keep only the final complete session segment; no interpolation",
                }
                rows = retained
        created_path = None
        try:
            path = resolve_output_path(output_root, ticker)
            prepared = []
            for row in rows:
                value = float(row["Adj Close"] or "nan")
                if not math.isfinite(value) or value <= 0:
                    raise ValueError(
                        "Invalid interior adjusted close; no imputation allowed"
                    )
                prepared.append(
                    (datetime.fromisoformat(row["Date"]).date().isoformat(), value)
                )
            csv_sha256 = write_price_series_csv(path, prepared)
            created_path = path
            times, prices = read_series(path, calendar=item["calendar"])
            jump = max_abs_log_return(prices)
            if jump > 0.5:
                raise ValueError(f"Large unexplained adjusted log return: {jump}")
            # Only recover row-validation failures: these occur after currency validation.
            if not (
                str(item.get("error", "")).startswith("Invalid adjusted price")
                or str(item.get("error", "")).startswith(
                    "Missing or unexpected exchange sessions"
                )
            ):
                raise ValueError(
                    "Original failure does not establish prior currency validation"
                )
            results.append(
                {
                    **{
                        k: item[k]
                        for k in ["ticker", "quantity", "currency", "calendar"]
                    },
                    "status": "downloaded_and_calendar_checked",
                    "file": str(path),
                    "source": "Yahoo Finance via cached yfinance download",
                    "raw_file": str(raw),
                    "csv_sha256": csv_sha256,
                    "raw_sha256": hashlib.sha256(raw.read_bytes()).hexdigest(),
                    "rows": len(prices),
                    "first_session": times[0].date().isoformat(),
                    "last_session": times[-1].date().isoformat(),
                    "last_close": float(rows[-1]["Close"]),
                    "max_abs_daily_log_return": jump,
                    "excluded_unfinished_tail": removed,
                    "calendar_trim": gap_audit,
                    "currency_verified": item["currency"],
                    "adjustment_vintage": "latest_snapshot_not_point_in_time",
                }
            )
        except (ValueError, KeyError) as error:
            if (
                created_path is not None
                and created_path.is_relative_to(output_root)
                and created_path.parent == output_root
            ):
                created_path.unlink(missing_ok=True)
            excluded.append({**item, "reason": str(error)})
    report = {
        "assets": results,
        "excluded_assets": excluded,
        "original_asset_count": len(original["assets"]),
        "partial_portfolio": bool(excluded),
        "policy": "Drop at most two unfinished tail rows; never fill missing interior sessions",
    }
    (output_root / "manifest.json").write_text(
        json.dumps(report, indent=2, allow_nan=False)
    )
    print(
        json.dumps(
            {
                "accepted": len(results),
                "excluded": [(x.get("ticker"), x["reason"]) for x in excluded],
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
