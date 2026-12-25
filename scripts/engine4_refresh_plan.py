"""Public prediction schedule and per-fixture freshness checks."""
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path

from publish_engine4_forecast import BJT, local


def slots_for(now):
    return [
        now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        for hour in (9, *range(11, 23 if now.weekday() >= 5 else 22))
        for minute in ((12, 42) if hour >= 18 else (12,))
    ]


def slot_for(now):
    return max((slot for slot in slots_for(now) if slot <= now), default=None)


def fresh_numbers(doc, slot, now, on_sale=(), sale_day=None):
    if not slot or doc.get("sale_day") != (sale_day or slot.date().isoformat()):
        return set()
    if not slot <= local(doc["generated_at"]) <= now:
        return set()
    fresh = set()
    for row in doc["matches"]:
        number = str(row["match_no"])
        if row.get("sale_day", doc["sale_day"]) != doc["sale_day"]:
            continue
        if not row.get("predicted_at") or (row.get("prediction") or {}).get("status") != "PREDICTED":
            continue
        if number in on_sale and row.get("early_sale_preview"):
            continue
        predicted = local(row["predicted_at"])
        kickoff = local(row["kickoff"])
        checked = row.get("collection_checked_at")
        rechecked = row.get("collection_status") == "REUSED_UNCHANGED" and checked
        if predicted < kickoff and (slot <= predicted <= now or
                                     (rechecked and predicted <= local(checked) < kickoff
                                      and slot <= local(checked) <= now)):
            fresh.add(number)
    return fresh


def probe_checkpoint(payload, now):
    """A :22 or :52 probe is a checkpoint ten minutes after a forecast slot."""
    requested = datetime.fromisoformat(payload["slot_utc"]).astimezone(BJT)
    plan = [slot for slot in slots_for(now) if requested - slot in (timedelta(), timedelta(minutes=10))]
    if len(plan) != 1 or plan[0] > now or now - requested > timedelta(minutes=90):
        return None
    return requested, plan[0]


def pending_numbers(doc, quotes, on_sale):
    return {
        str(row["match_no"]) for row in doc.get("matches", [])
        if str(row["match_no"]) in on_sale and row.get("sale_day", doc["sale_day"]) == doc["sale_day"]
        and row.get("collection_status") == "PENDING_DATA" and not row.get("predicted_at")
        and not any(quotes.get(str(row["match_no"]), {}).get(field) for field in ("spf", "rqspf"))
    }


def missing_qualified_numbers(doc, day, numbers, quotes, on_sale):
    if doc.get("sale_day") != day:
        return set(numbers)
    predicted = {
        str(row["match_no"]) for row in doc.get("matches", [])
        if row.get("predicted_at") and (row.get("prediction") or {}).get("status") == "PREDICTED"
        and (str(row["match_no"]) not in on_sale or not row.get("early_sale_preview"))
    }
    return set(numbers) - predicted - pending_numbers(doc, quotes, numbers)


def future_sales(now, public_data, slot=None):
    """Future days use the existing verified-sale and qualified-preview gates."""
    from ops.engine4_live_sale import eligible
    result = {}
    for offset in (1, 2):
        date = now.date() + timedelta(days=offset)
        day = date.isoformat()
        sources, quotes = {}, {}
        live = eligible(now, day=date, evidence=sources, verified_quotes=quotes, allow_early=True)
        numbers = {str(proof[0]) for proof in live.values()}
        if not numbers:
            continue
        path = public_data / "sales" / f"{day}.json"
        doc = json.loads(path.read_text()) if path.is_file() else {}
        open_numbers = numbers - set(sources.get("early_numbers", []))
        missing = missing_qualified_numbers(doc, day, numbers, quotes, open_numbers)
        stale = open_numbers - fresh_numbers(doc, slot, now, open_numbers, day) - pending_numbers(doc, quotes, open_numbers)
        result[day] = {"live": live, "open": sorted(open_numbers), "early": sorted(numbers-open_numbers),
                       "missing": sorted(missing), "stale": sorted(stale),
                       "generated_at": doc.get("generated_at", "")}
    return result


def choose_future(sales, slot, now):
    missing = [d for d, item in sales.items() if item["missing"]]
    if missing:
        return min(missing)
    due = [d for d, item in sales.items() if item["stale"] and slot
           and timedelta() <= now-slot <= timedelta(minutes=90)]
    return min(due, key=lambda day: (sales[day]["generated_at"], day)) if due else None


def run_gate(public_data, requested_slot, origin):
    from ops.engine4_live_sale import eligible

    now = datetime.now(BJT)
    slot = local(requested_slot).astimezone(BJT) if requested_slot else slot_for(now)
    if requested_slot and (slot not in slots_for(now) or not timedelta() <= now - slot <= timedelta(minutes=90)):
        raise ValueError("Invalid public forecast slot")
    day = now.date().isoformat()
    sources, quotes = {}, {}
    qualified = eligible(now, evidence=sources, verified_quotes=quotes, allow_early=True)
    numbers = {str(proof[0]) for proof in qualified.values()} - set(sources.get("early_numbers", []))
    docs = [json.loads(path.read_text()) if path.is_file() else {} for path in
            (public_data / "latest.json", public_data / "sales" / f"{day}.json")]
    no_today = any(doc.get("sale_day") != day or not doc.get("matches") for doc in docs)
    qualified_numbers = {str(proof[0]) for proof in qualified.values()}
    missing = set().union(*(missing_qualified_numbers(doc, day, qualified_numbers, quotes, numbers)
                            for doc in docs))
    due = bool(missing or (qualified and no_today)) or bool(
        numbers and slot and now - slot <= timedelta(minutes=90) and any(
            numbers - fresh_numbers(doc, slot, now, numbers) - pending_numbers(doc, quotes, numbers)
            for doc in docs
        )
    )
    if numbers and os.getenv("ENGINE4_COLD_WARNING_MODE") == "high_precision_v1_1":
        # The first enabled run needs fresh pre-match evidence from the new
        # evaluator even if an earlier legacy forecast satisfied this slot.
        model = "HIGH_PRECISION_UPSET_V1_1"
        dynamic = os.getenv("ENGINE4_DYNAMIC_COLD_WARNING") == "1"
        cutover_pending = any(not any(
            str(row.get("match_no")) in numbers
            and ((row.get("prediction") or {}).get("modules") or {}).get("冷门预警", {}).get("model") == model
            and (not dynamic or ((row.get("prediction") or {}).get("modules") or {})
                 .get("冷门预警", {}).get("dynamic_audit", {}).get("version") == 1)
            for row in doc.get("matches", [])
        ) for doc in docs)
        due = due or cutover_pending
    if numbers and origin == "manual":
        due = True
    # Current-sale work remains first. Otherwise pick one open future day,
    # so overlapping weekend numbers never share an audited calculation.
    target = day
    if not due:
        future = future_sales(now, public_data, slot)
        chosen = choose_future(future, slot, now)
        if chosen:
            target, qualified, due = chosen, future[chosen]["live"], True
    Path("/tmp/engine4-target-day.json").write_text(json.dumps(target))
    Path("/tmp/live-sale.json").write_text(json.dumps(qualified))
    # A regular refresh must include every eligible fixture. Only the separate
    # SP and Betfair repair entry points may narrow the calculation.
    Path("/tmp/engine4-repair.json").write_text("[]")
    with open(os.environ["GITHUB_OUTPUT"], "a") as handle:
        handle.write(f"predict={str(due).lower()}\n")
        if slot:
            handle.write(f"planned_slot={slot.isoformat()}\n")
        handle.write(f"forecast_origin={origin}\n")
    print(f"Public prediction gate: slot={slot}, live={len(numbers)}, due={due}, missing={sorted(missing)}, origin={origin}, target={target}")


if __name__ == "__main__":
    run_gate(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
