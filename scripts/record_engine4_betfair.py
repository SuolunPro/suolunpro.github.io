"""Record per-fixture outcomes from the existing directed Betfair collector."""
import json
import os
import sys
from pathlib import Path

from sync_engine4 import read


def classify(number, selected, verified, report, rows, browser, completed):
    if number not in selected:
        return "not_eligible_at_collection"
    if number in verified:
        return "verified" if completed else "publication_unverified"
    records = [row for row in rows if str(row.get("match_no")) == number]
    seen = [entry for entry in browser if str(entry.get("match_no")) == number]
    if any(entry.get("http_status") == 200 and entry.get("final_status") == "parsed_unverified"
           and entry.get("identity_valid") is False for entry in seen):
        return "fixture_mapping_unavailable"
    if any(entry.get("http_status") == 200 and entry.get("identity_valid") is True
           and entry.get("final_status") == "market_data_pending_or_unavailable" for entry in seen):
        return "source_market_missing"
    if any(row.get("status") == "parsed_unverified" for row in records):
        return "identity_or_timestamp_not_verified"
    if report.get("error") or report.get("schedule_http_status") != 200 or any(
        row.get("error") or row.get("status") == "schema_missing" for row in records
    ):
        return "collection_failed"
    if not records:
        return "fixture_mapping_unavailable"
    if all(row.get("status") == "market_data_pending_or_unavailable" for row in records):
        return "source_market_missing"
    return "collection_unverified"


def main(source, after, request, complete):
    day, numbers = request.split(":", 1)
    requested = sorted(set(numbers.split(",")))
    selected = read(Path("/tmp/engine4-betfair-requested.json")) or []
    verified = read(Path("/tmp/engine4-repair.json")) if Path("/tmp/engine4-betfair-checked").exists() else []
    report = read(source / ("data/engine4/okooo_research/" + day + ".json")) or {}
    capture = report.get("retrieved_at", "")
    # The collector retains prior captures. Don't infer a fresh source outage
    # or mapping problem from a snapshot left by an earlier run.
    records = [row for row in report.get("records", [])
               if not row.get("source_captured_at") or row["source_captured_at"] >= capture]
    live = read(after / ("data/engine4/sales/" + day + ".json")) or {}
    recovered = [row["match_no"] for row in live.get("matches", [])
                 if row.get("match_no") in (verified or [])
                 and (row.get("bifa") or {}).get("prematch_verified") is True]
    browser = [doc for file in Path("/tmp/engine4-betfair-diagnostics").glob("[0-9]*.json")
               if (doc := read(file))]
    results = {n: classify(n, selected, verified or [], report, records, browser, complete and n in recovered)
               for n in requested}
    print(json.dumps({"run_id": os.environ["GITHUB_RUN_ID"], "sale_day": day, "requested": request,
                      "selected": selected, "verified": verified or [], "recovered_in_main": sorted(recovered),
                      "schedule_http_status": report.get("schedule_http_status"),
                      "browser_fixture_checks": len(browser),
                      "outcomes": results}, ensure_ascii=False))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4] == "true")
