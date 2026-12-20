"""Resolve broker identifiers through public ISIN searches, never ticker guessing."""

import argparse
import csv
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DEFAULT_WORKERS = 5
DEFAULT_CACHE_DIR = Path(__file__).resolve().parent / ".cache" / "yfinance-tz"


def _search_isin(yf_module, isin):
    try:
        quotes = yf_module.Search(
            isin,
            max_results=20,
            news_count=0,
            lists_count=0,
            recommended=0,
        ).quotes
        return quotes, None
    except (OSError, ValueError, LookupError, TypeError, RuntimeError) as error:
        return None, str(error)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", required=True)
    parser.add_argument(
        "--identities",
        help="Optional verified ISIN additions: symbol -> isin, name, source",
    )
    parser.add_argument("--output", required=True)
    parser.add_argument(
        "--workers",
        type=int,
        default=DEFAULT_WORKERS,
        help="Maximum concurrent Yahoo Finance ISIN searches (default: 5)",
    )
    parser.add_argument(
        "--cache-dir",
        default=str(DEFAULT_CACHE_DIR),
        help="Persistent yfinance timezone cache directory",
    )
    args = parser.parse_args()
    if args.workers < 1:
        parser.error("--workers must be at least 1")

    import yfinance as yf

    snapshot = json.loads(Path(args.snapshot).read_text())
    additions = json.loads(Path(args.identities).read_text()) if args.identities else {}
    root = Path(args.output)
    root.mkdir(parents=True, exist_ok=False)
    cache_dir = Path(args.cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    yf.set_tz_cache_location(str(cache_dir))

    open_positions = [
        {**position, **additions.get(position["broker_ticker"], {})}
        for position in snapshot["positions"]
        if position["open"]
    ]
    unique_isins = list(
        dict.fromkeys(
            position["isin"] for position in open_positions if position.get("isin")
        )
    )
    isin_results = {}
    if unique_isins:
        with ThreadPoolExecutor(
            max_workers=min(args.workers, len(unique_isins))
        ) as executor:
            futures = {
                isin: executor.submit(_search_isin, yf, isin) for isin in unique_isins
            }
            for isin, future in futures.items():
                isin_results[isin] = future.result()

    results = []
    for position in open_positions:
        result = {**position, "provider_mapping_status": "unresolved"}
        isin = position.get("isin")
        if isin:
            quotes, error = isin_results[isin]
            if error is not None:
                result["error"] = error
            else:
                try:
                    result["isin_search_results"] = quotes
                    matches = [
                        q
                        for q in quotes
                        if q.get("symbol") == position["broker_ticker"] + ".DE"
                    ]
                    if len(matches) == 1:
                        result.update(
                            ticker=matches[0]["symbol"],
                            calendar="XETR",
                            provider_mapping_status="matched_by_isin_search",
                        )
                except (
                    OSError,
                    ValueError,
                    LookupError,
                    TypeError,
                    RuntimeError,
                ) as match_error:
                    result["error"] = str(match_error)
        results.append(result)
        print(position["broker_ticker"], result["provider_mapping_status"], flush=True)

    (root / "mapping.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    with (root / "portfolio.csv").open("x", newline="") as stream:
        writer = csv.DictWriter(
            stream, fieldnames=["ticker", "quantity", "currency", "calendar"]
        )
        writer.writeheader()
        for result in results:
            if result["provider_mapping_status"] == "matched_by_isin_search":
                writer.writerow({key: result[key] for key in writer.fieldnames})
    if any(r["provider_mapping_status"] == "unresolved" for r in results):
        raise SystemExit(
            "Unresolved instruments remain; the generated CSV is a partial portfolio"
        )


if __name__ == "__main__":
    main()
