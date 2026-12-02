"""Verify a bounded set of public frozen fixtures without Supabase."""

import argparse
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

from engine4.fotmob_results import result_for


def verify(match):
    if os.getenv("SETTLEMENT_FOTMOB_ENABLED") != "true":
        return {"match_no": match["match_no"], "status": "PENDING", "reason": "FOTMOB_DISABLED"}
    result, error = result_for(match)
    if error:
        return {"match_no": match["match_no"], "status": "PENDING", "reason": error}
    return {
        "match_no": match["match_no"],
        "status": "VERIFIED",
        "independent_verified": True,
        "calculated_at": result["verified_at"],
        "fixture": {key: match.get(key) for key in ("source_id", "home", "away", "kickoff")},
        **result,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sale_day", type=date.fromisoformat)
    parser.add_argument("match_numbers", help="Comma-separated three-digit fixture numbers")
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    numbers = args.match_numbers.split(",")
    if not 1 <= len(numbers) <= 8 or len(set(numbers)) != len(numbers) or any(
        not re.fullmatch(r"[0-9]{3}", number) for number in numbers
    ):
        parser.error("Provide one to eight distinct three-digit fixture numbers")

    day = args.sale_day.isoformat()
    doc = json.loads(Path(f"data/engine4/sales/{day}.json").read_text(encoding="utf-8"))
    if doc["sale_day"] != day:
        raise SystemExit("Frozen archive sale day mismatch")
    matches = [match for match in doc["matches"] if match["match_no"] in numbers]
    if sorted(match["match_no"] for match in matches) != sorted(numbers):
        raise SystemExit("Frozen archive fixture missing or duplicated")

    with ThreadPoolExecutor(max_workers=3) as executor:
        rows = list(executor.map(verify, matches))
    args.receipt.write_text(
        json.dumps({"sale_day": day, "results": rows}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
