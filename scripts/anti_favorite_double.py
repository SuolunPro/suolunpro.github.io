"""Select and freeze the two-way ordinary-result customer module."""
import json
import math
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

KEY = "anti_favorite_double"
VERSION = 1
HISTORY_FROM = "2026-11-06"
LIVE_FROM = "2026-12-14"
BJT = timezone(timedelta(hours=8))
DIRECTIONS = ("胜", "平", "负")

def stamp(value):
    try:
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=BJT)
    except (TypeError, ValueError):
        return None

def real_number(value):
    return type(value) in (int, float) and math.isfinite(value)

def obj(value):
    return value if isinstance(value, dict) else {}

def fixture(match):
    return tuple(str(match.get(k) or "") for k in ("source_id", "match_no", "home", "away", "kickoff"))

def confirmed_inputs(match, *, require_quote_time):
    match_id, no, home, away, kickoff = fixture(match)
    predicted = stamp(match.get("predicted_at"))
    ko = stamp(kickoff)
    if not (match_id and re.fullmatch(r"\d{3}", no) and home and away and predicted and ko and predicted < ko):
        return None
    prediction = obj(match.get("prediction"))
    modules = obj(prediction.get("modules"))
    ordinary = obj(modules.get("胜平负"))
    ordinary = obj(ordinary.get("ranking_reference")) or ordinary
    top = ordinary.get("top1")
    if prediction.get("status") != "PREDICTED" or top not in DIRECTIONS:
        return None
    probabilities = obj(ordinary.get("probabilities"))
    values = [probabilities.get(side) for side in DIRECTIONS]
    if not all(real_number(p) and 0 <= p <= 1 for p in values) or abs(sum(values)-1) > .02:
        return None
    if probabilities[top] < max(values):
        return None
    prices = match.get("spf")
    if not isinstance(prices, list) or len(prices) != 3 or not all(real_number(v) and v > 1 for v in prices):
        return None
    source = obj(obj(match.get("sp_evidence")).get("spf"))
    quote_time = stamp(source.get("captured_at"))
    if (quote_time and quote_time > predicted) or (require_quote_time and (not quote_time or not source.get("source"))):
        return None
    if require_quote_time and (source.get("reason") in ("MARKET_NOT_ON_SALE", "IDENTITY_CONFLICT") or
                               match.get("early_sale_preview") or match.get("collection_status") == "PENDING_DATA"):
        return None
    return modules, ordinary, top, probabilities, prices, source


def choose(match, *, require_quote_time):
    inputs = confirmed_inputs(match, require_quote_time=require_quote_time)
    if inputs is None:
        return None
    modules, ordinary, top, probabilities, prices, source = inputs
    if top not in ("胜", "负"):
        return None
    top_two = ordinary.get("top2") or []
    weak_favorite = isinstance(top_two, list) and len(top_two) == 2 and top in top_two and "平" in top_two and probabilities[top] < .45
    warning = obj(modules.get("冷门预警"))
    channels = warning.get("channels")
    legacy_a = (warning.get("status") == "TRIGGERED" and warning.get("triggered") is True and
                isinstance(channels, list) and "A" in channels and
                warning.get("direction") == ("主队不胜" if top == "胜" else "主队不败"))
    if not (weak_favorite or legacy_a):
        return None
    other = "负" if top == "胜" else "胜"
    return {"version": VERSION, "picks": ["平", other], "odds": [prices[1], prices[DIRECTIONS.index(other)]],
            "predicted_at": match["predicted_at"], "quote_at": source.get("captured_at")}

def reassess_locked_pick(match, original, now):
    """Withdraw only on newer, verified pre-sale evidence; keep the original for scoring."""
    if original.get("status") == "WITHDRAWN":
        return original
    predicted = stamp(match.get("predicted_at"))
    original_at = stamp(original.get("predicted_at"))
    issued_at = stamp(original.get("locked_at"))
    if not (predicted and original_at and issued_at and original_at < predicted and issued_at < predicted <= now):
        return original
    inputs = confirmed_inputs(match, require_quote_time=True)
    if inputs is None:
        return original
    quote_at, issued_quote_at = stamp(inputs[-1].get("captured_at")), stamp(original.get("quote_at"))
    if issued_quote_at and (not quote_at or quote_at < issued_quote_at):
        return original
    candidate = choose(match, require_quote_time=True)
    if candidate and candidate["picks"] == original.get("picks"):
        return original
    return {**original, "status": "WITHDRAWN", "withdrawn_at": now.isoformat(),
            "withdrawn_prediction_at": match["predicted_at"]}


def lock_picks(docs, previous, expected, now, is_closed):
    """Choose from the publisher's accepted snapshot, not raw/preview feeds."""
    latest = docs["latest.json"]
    day = latest["sale_day"]
    sale_path = f"sales/{day}.json"
    forecast = docs[sale_path]
    older = (previous.get(sale_path) or {})
    if older.get("sale_day") != day:
        older = previous.get("latest.json") or {}
    prior = {fixture(x): x[KEY] for x in older.get("matches", [])
             if older.get("sale_day") == day and isinstance(x.get(KEY), dict)}
    frozen = {}
    day_now = now.astimezone(BJT).date().isoformat()
    for match in forecast["matches"]:
        ident = fixture(match)
        if ident in prior:
            original = prior[ident]
            frozen[ident] = (reassess_locked_pick(match, original, now)
                             if day == day_now and str(match["match_no"]) in expected
                             and not is_closed(match, day, now) else original)
        elif (day >= LIVE_FROM and day == day_now and str(match["match_no"]) in expected
              and not is_closed(match, day, now)):
            pick = choose(match, require_quote_time=True)
            if pick:
                # Admission and quote must exist before this forecast is exposed to customers.
                frozen[ident] = {**pick, "locked_at": now.isoformat()}
    for doc in (forecast, latest):
        for match in doc["matches"]:
            pick = frozen.get(fixture(match))
            if pick:
                match[KEY] = pick
            else:
                match.pop(KEY, None)

def verified_ft(match):
    if (match.get("result_verification") or {}).get("status") != "VERIFIED":
        return None
    settlement = match.get("settlement") or {}
    ko, verified = stamp(match.get("kickoff")), stamp(settlement.get("verified_at"))
    ft = settlement.get("ft")
    return ft if (settlement.get("scope") == "90min_regular_ft" and ko and verified and verified > ko
                  and isinstance(ft, str) and re.fullmatch(r"\d+:\d+", ft)) else None

def backfill(path):
    rows = []
    for filename in sorted(path.glob("20??-??-??.json")):
        if not HISTORY_FROM <= filename.stem < LIVE_FROM:
            continue
        document = json.loads(filename.read_text(encoding="utf-8"))
        if document["sale_day"] != filename.stem:
            raise ValueError(f"Archive date mismatch: {filename}")
        seen = set()
        for match in document["matches"]:
            pick = choose(match, require_quote_time=False)
            if not pick:
                continue
            no = str(match["match_no"])
            if no in seen:
                raise ValueError(f"Duplicate historical fixture: {filename.stem}/{no}")
            seen.add(no)
            rows.append({"sale_day": filename.stem, "match_no": no, "source_id": str(match["source_id"]),
                         "home": match["home"], "away": match["away"], "league": match.get("league"), "kickoff": match["kickoff"],
                         "predicted_at": pick["predicted_at"], "picks": pick["picks"], "odds": pick["odds"],
                         "ft": verified_ft(match)})
    return {"version": VERSION, "from": HISTORY_FROM, "before": LIVE_FROM, "matches": rows}

if __name__ == "__main__":
    print(json.dumps(backfill(Path(sys.argv[1])), ensure_ascii=False, separators=(",", ":")))
