"""Reconcile active sale-day fixture identities before the engine aggregates its snapshots."""

import json
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

from engine4 import aggregate
from engine4.market_bridge import norm
from ops.engine4_live_sale import TEAM_ALIASES

BJT = timezone(timedelta(hours=8))
IDENTITY = ("source_id", "home", "away", "kickoff")


def team(name):
    return norm(TEAM_ALIASES.get(name, name))


def fixture(row):
    try:
        kickoff = datetime.fromisoformat(row["kickoff"])
        kickoff = kickoff if kickoff.tzinfo else kickoff.replace(tzinfo=BJT)
        home, away = team(row["home"]), team(row["away"])
        return (home, away, kickoff) if home and away else None
    except (KeyError, TypeError, ValueError):
        return None


def describe(row):
    return {key: row.get(key) for key in IDENTITY}


def choose_anchor(published, calculated):
    if published is None:
        return calculated
    if (published.get("collection_status") == "PENDING_DATA"
            and not any(published.get(k) for k in ("predicted_at", "settlement", "frozen", "frozen_at"))
            and aggregate.is_prematch(calculated)
            and fixture(published) and fixture(published) == fixture(calculated)):
        return calculated
    return published


def reconcile(doc, anchors, current_path, report):
    rows = []
    for row in doc.get("matches", []):
        number = str(row.get("match_no") or "")
        anchor = anchors.get(number)
        if anchor is None or describe(anchor) == describe(row):
            rows.append(row)
        elif fixture(anchor) and fixture(anchor) == fixture(row):
            report("source_alias", number, row, anchor)
            rows.append({**row, **describe(anchor)})
        else:
            report("identity_conflict", number, row, anchor)
            if current_path:
                rows.append(anchor.copy())
    return {**doc, "matches": rows}


def checked_rows(doc, label):
    rows = doc.get("matches", [])
    counts = Counter(str(row["match_no"]) for row in rows)
    repeated = {number: [describe(row) for row in rows if str(row["match_no"]) == number]
                for number, count in counts.items() if count > 1}
    if repeated:
        raise ValueError(f"{label} duplicate fixtures: {json.dumps(repeated, ensure_ascii=False)}")
    return {str(row["match_no"]): row for row in rows}


def published_baseline_paths(website, sale_days):
    root = website / "data/engine4"
    # A sales day can first appear in the previous Beijing day's run.
    # That run's UTC date can be two dates before the sales day.
    earliest = (min(sale_days) - timedelta(days=2)).strftime("%Y%m%d")
    history = sorted(path for path in (root / "history").glob("*.json")
                     if path.stem.replace("-", "")[:8] >= earliest)
    return [*history, *(root / "sales" / f"{day}.json" for day in sale_days), root / "latest.json"]


def main(website, now=None):
    now = now or datetime.now(BJT)
    read = aggregate.read
    anchors = {}
    sources = {}
    sale_days = tuple(now.date() + timedelta(days=i) for i in range(3))
    for day in sale_days:
        name = f"{day}.json"
        local_path = aggregate.SALES / name
        published_path = website / "data/engine4/sales" / name
        sources[str(day)] = local_path
        published = checked_rows(read(published_path), str(published_path)) if published_path.exists() else {}
        calculated = checked_rows(read(local_path), str(local_path)) if local_path.exists() else {}
        anchors[str(day)] = {number: choose_anchor(published.get(number), row)
                             for number, row in calculated.items()}
        anchors[str(day)] = {**published, **anchors[str(day)]}

    emitted = set()

    def read_active(path):
        doc = read(path)
        day = doc.get("sale_day")
        if day not in anchors:
            return doc

        def report(kind, number, row, anchor):
            detail = json.dumps({"type": kind, "sale_day": day, "match_no": number,
                                 "input": describe(row), "retained": describe(anchor)}, ensure_ascii=False)
            if detail not in emitted:
                emitted.add(detail)
                prefix = "::warning::" if kind == "identity_conflict" else ""
                print(f"{prefix}{detail}", flush=True)

        return reconcile(doc, anchors[day], path == sources[day], report)

    try:
        aggregate.read = read_active
        latest = aggregate.run(current=now.astimezone(timezone.utc),
                               reference_paths=published_baseline_paths(website, sale_days))
    finally:
        aggregate.read = read
    checked_rows(latest, "Aggregated latest.json")
    for path in sources.values():
        if path.exists():
            checked_rows(read(path), str(path))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
