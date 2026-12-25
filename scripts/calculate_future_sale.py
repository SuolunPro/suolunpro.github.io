"""Calculate a single verified or qualified-preview future sale day using the canonical engine."""
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from engine4 import engine
from ops.engine4_live_sale import eligible

def main(day):
    now = datetime.now(engine.BJT)
    target = datetime.fromisoformat(day).date()
    if not now.date() < target <= now.date() + timedelta(days=2):
        raise ValueError("Invalid future sale day")
    fallback, quotes = {}, {}
    live = eligible(now, day=target, official_fallback=fallback,
                    verified_quotes=quotes, allow_early=True)
    if not live:
        raise RuntimeError("Future sale evidence expired")
    original = engine.sale_open
    def verified_sale_open(match, sale_day, at, prior=None):
        proof = live.get(str(match.get("source_id")))
        return bool(proof and sale_day == day
                    and proof[:4] == [match.get("match_no"), match.get("home"),
                                      match.get("away"), match.get("kickoff", "")[:16]]
                    and at < datetime.fromisoformat(proof[4])
                    and original(match, sale_day, at, prior))
    engine.sale_open = verified_sale_open
    try:
        dest = Path("data/engine4/sales") / (day + ".json")
        expected = {p[0] for p in live.values() if now < datetime.fromisoformat(p[4])}
        Path("/tmp/engine4-expected.json").write_text(json.dumps(sorted(expected)))
        report = engine.run(day, str(dest), fallback, quotes)
        if report.get("sale_day") != day or report.get("status") == "ERROR":
            raise RuntimeError("Future fixture discovery failed")
        if expected - {m["match_no"] for m in report["matches"]}:
            raise RuntimeError("Missing future sale fixtures")
        if not any(m.get("predicted_at") for m in report["matches"]):
            raise RuntimeError("No verified future predictions")
    finally:
        engine.sale_open = original

if __name__ == "__main__":
    main(sys.argv[1])
