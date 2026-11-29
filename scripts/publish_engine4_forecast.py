"""Publish verified public-runner forecasts using the website's existing merge."""
import json
import os
import re
import shutil
import sys
import tempfile
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

import sync_engine4

BJT = timezone(timedelta(hours=8))
FROZEN_FIELDS = ("prediction", "predicted_at", "single_pick", "bifa",
                 "spf", "rqspf", "handicap", "sp_evidence", "data_quality")


def local(value):
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=BJT)


def locked(row, day, now):
    if any(row.get(field) for field in ("frozen", "frozen_at", "settlement")):
        return True
    day = datetime.fromisoformat(day).date()
    cutoff = datetime.combine(day, time(22 if day.weekday() < 5 else 23), BJT)
    try:
        return now >= min([cutoff, local(row["kickoff"])] + [
            local(row[field]) for field in ("sale_end", "sale_end_at", "stop_sale_at")
            if row.get(field)
        ])
    except (KeyError, TypeError, ValueError):
        return True


def index(doc):
    rows = doc["matches"]
    numbers = [str(row["match_no"]) for row in rows]
    if (numbers != sorted(set(numbers))
            or any(not re.fullmatch(r"[0-9]{3}", number) for number in numbers)):
        raise ValueError(f"Invalid, repeated or unsorted fixture numbers in {doc['sale_day']}")
    return dict(zip(numbers, rows))


def verify(incoming, previous, now):
    day = incoming["sale_day"]
    current = index(incoming)
    if previous and previous["sale_day"] == day:
        for old in previous["matches"]:
            number = str(old["match_no"])
            row = current.get(number)
            if row is None:
                raise ValueError(f"Publication omitted {day} {number}")
            if locked(old, day, now):
                if sync_engine4.key(row) != sync_engine4.key(old):
                    raise ValueError(f"Frozen identity changed for {day} {number}")
                for field in FROZEN_FIELDS:
                    if field in old:
                        row[field] = old[field]
                    else:
                        row.pop(field, None)
            if old.get("settlement") and row.get("settlement") != old["settlement"]:
                raise ValueError(f"Verified settlement changed for {day} {number}")
    return current


def fresh_predictions(doc, previous, now):
    prior = {str(row["match_no"]): row.get("predicted_at")
             for row in (previous or {}).get("matches", [])
             if previous["sale_day"] == doc["sale_day"]}
    fresh = []
    for number, row in index(doc).items():
        value = row.get("predicted_at")
        if value is None or value == prior.get(number):
            continue
        stamp = local(value)
        if not stamp <= now or not stamp < local(row["kickoff"]):
            raise ValueError(f"Invalid prematch prediction time for {number}: {value}")
        if (row.get("prediction") or {}).get("status") != "PREDICTED":
            raise ValueError(f"Missing prediction payload for {number}")
        fresh.append(number)
    return fresh


def publish(raw_root, site_root, expected, run, repair, repair_kind="betfair"):
    now = datetime.now(BJT)
    day = now.date().isoformat()
    newest = sync_engine4.read(raw_root / "latest.json")
    site = site_root / "data/engine4"
    prior = sync_engine4.read(site / "latest.json")
    if newest["sale_day"] != day or not local(newest["generated_at"]) <= now:
        raise ValueError("Wrong sale day or future generation timestamp")
    if prior and sync_engine4.stamp(prior.get("generated_at")) >= sync_engine4.stamp(newest["generated_at"]):
        raise ValueError("Calculated snapshot is not newer than public main")
    names = ["latest.json", f"sales/{day}.json"]
    tomorrow = f"sales/{(now.date() + timedelta(days=1)).isoformat()}.json"
    if (raw_root / tomorrow).is_file():
        names.append(tomorrow)
    previous = {name: sync_engine4.read(site / name) for name in names}
    with tempfile.TemporaryDirectory() as temporary:
        staged = Path(temporary)
        (staged / "sales").mkdir()
        for name in names:
            shutil.copy2(raw_root / name, staged / name)
        sync_engine4.main(staged, site)
    docs = {name: sync_engine4.read(site / name) for name in names}
    rows = {name: verify(doc, previous[name], now) for name, doc in docs.items()}
    dated = rows[names[1]]
    latest = rows["latest.json"]
    if latest.keys() != dated.keys() or set(expected) - latest.keys():
        raise ValueError("Officially verified on-sale fixtures missing or latest and sales disagree")
    if any((latest[n].get("predicted_at"), latest[n].get("bifa")) !=
           (dated[n].get("predicted_at"), dated[n].get("bifa")) for n in latest):
        raise ValueError("Latest and sales prediction or Betfair evidence differs")
    fresh = fresh_predictions(docs["latest.json"], prior, now)
    if not fresh:
        raise ValueError("No fresh prematch forecasts survived publication checks")
    if repair and set(fresh) - set(repair):
        raise ValueError("Forecast changed outside the targeted repair")
    verified = [n for n, row in latest.items() if (row.get("bifa") or {}).get("prematch_verified") is True]
    for name, doc in docs.items():
        (site / name).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    receipt = {
        "run_id": run, "sale_day": day, "generated_at": newest["generated_at"],
        "event": os.environ.get("GITHUB_EVENT_NAME"),
        "fresh": {n: latest[n]["predicted_at"] for n in fresh},
        "numbers": sorted(latest), "betfair_verified": verified,
        "betfair_recovered": sorted(set(verified) & set(repair)) if repair and repair_kind == "betfair" else [],
        "published_at": now.isoformat(), "mode": repair_kind if repair else "forecast",
    }
    out = site_root / "diagnostics/engine4-build/latest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    if repair:
        previous_receipt = sync_engine4.read(out) or {}
        forecast = previous_receipt.get("forecast") if previous_receipt.get("mode") in {"betfair", "sp"} else previous_receipt
        if forecast and forecast.get("sale_day") == day:
            receipt["forecast"] = {key: forecast[key] for key in ("run_id", "sale_day", "generated_at", "event")}
    out.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    history = site / "history" / (local(newest["generated_at"]).astimezone(timezone.utc).strftime(
        "%Y%m%dT%H%M%SZ") + ".json")
    if history.exists():
        raise ValueError("History already contains this generation timestamp")
    history.parent.mkdir(exist_ok=True)
    shutil.copy2(site / "latest.json", history)
    research = f"okooo_research/{day}.json"
    if (report := sync_engine4.read(raw_root / research)) and report.get("sale_day") == day:
        # This is the same published collector cache loaded by the previous sync.
        target = site / research
        target.parent.mkdir(exist_ok=True)
        shutil.copy2(raw_root / research, target)
    print(json.dumps(receipt, ensure_ascii=False))


if __name__ == "__main__":
    raw, website, expected, run, repair, *repair_kind = sys.argv[1:]
    publish(Path(raw), Path(website), json.loads(Path(expected).read_text()), run,
            json.loads(Path(repair).read_text()) if repair else [], *repair_kind)
