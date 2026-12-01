"""Check sales, public main and Pages, then reserve bounded public recovery."""
import base64
import json
import math
import re
import os
import subprocess
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen

from publish_engine4_forecast import BJT, local, locked
from sync_engine4 import read

DATA = Path("data/engine4")
AUDIT = "diagnostics/engine4-refresh/latest.json"
PREVIEW = DATA / "fixture-preview.json"
SITE = "https://suolunpro.github.io"
REPO = "SuolunPro/suolunpro.github.io"


def slot_for(now):
    hours = (9, *range(11, 23 if now.weekday() >= 5 else 22))
    slots = [
        now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        for hour in hours for minute in ((12, 42) if hour >= 18 else (12,))
    ]
    return max((slot for slot in slots if slot <= now), default=None)


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True, timeout=35).strip()


def write_public_json(path, payload, message, sha=None):
    endpoint = f"repos/{REPO}/contents/{path}"
    args = ["-f", f"sha={sha}"] if sha else []
    encoded = base64.b64encode(json.dumps(payload, ensure_ascii=False, indent=2).encode()).decode()
    # The global audit concurrency group serializes normal writes. The blob
    # lease rejects any separate writer before recovery is dispatched.
    with NamedTemporaryFile(mode="w", encoding="utf-8") as field:
        field.write(encoded)
        field.flush()
        return gh(
            "api", "--method", "PUT", endpoint, "--jq", ".content.sha",
            "-f", f"message={message}",
            "-F", f"content=@{field.name}", *args,
        )


def receipt_write(receipt):
    payload = {k: v for k, v in receipt.items() if k != "file_sha"}
    receipt["file_sha"] = write_public_json(AUDIT, payload, "ops: record public forecast audit",
                                            receipt.get("file_sha"))


def preview_document(day, fixtures, live_numbers, previous):
    previously_open = {(row["match_no"], row["home"], row["away"], row["kickoff"])
                       for row in previous.get("matches", []) if row.get("sale_open")
                       and previous.get("sale_day") == day}
    matches = []
    for fixture in fixtures:
        identity = tuple(fixture[key] for key in ("match_no", "home", "away", "kickoff"))
        row = dict(zip(("match_no", "home", "away", "kickoff"), identity))
        matches.append({**row, "league": fixture.get("league"),
                        "sale_open": row["match_no"] in live_numbers or identity in previously_open})
    return {"sale_day": day, "matches": matches}


def publish_fixture_preview(day, fixtures, live_numbers):
    if not fixtures:
        return
    previous = read(PREVIEW) or {}
    doc = preview_document(day, fixtures, live_numbers, previous)
    if doc != previous:
        sha = subprocess.check_output(["git", "hash-object", PREVIEW], text=True).strip() if previous else None
        write_public_json(PREVIEW, doc, "data: publish listed fixtures for sale day", sha)


def publication_signature(doc):
    return {
        "sale_day": doc["sale_day"],
        "generated_at": doc["generated_at"],
        "fixtures": [(row.get("match_no"), row.get("source_id"), row.get("predicted_at"),
                      row.get("prediction"), row.get("bifa"), row.get("spf"), row.get("rqspf"),
                      row.get("handicap"), row.get("sp_evidence"), row.get("market"),
                      row.get("fotmob_xg"), row.get("early_sale_preview"),
                      row.get("collection_checked_at"), row.get("collection_attempt_at"))
                     for row in doc["matches"]],
    }


def inventory(doc, day, expected):
    numbers = [
        str(row["match_no"])
        for row in doc["matches"] if row.get("sale_day", doc["sale_day"]) == day
    ]
    return {
        "numbers": sorted(set(numbers)), "ordered": numbers == sorted(numbers),
        "duplicates": sorted({n for n in numbers if numbers.count(n) > 1}),
        "missing": sorted(expected - set(numbers)),
        "pending": sorted(str(row["match_no"]) for row in doc["matches"]
                          if row.get("collection_status") == "PENDING_DATA" and not row.get("predicted_at")),
    }


def market(doc, day, live, now):
    from ops.engine4_live_sale import live_fixture_proof

    missing, eligible = [], []
    for row in doc["matches"]:
        if row.get("sale_day", doc["sale_day"]) != day or (row.get("bifa") or {}).get("prematch_verified") is True:
            continue
        number = str(row["match_no"])
        missing.append(number)
        proof = live_fixture_proof(row, day, live)
        if (proof and row.get("predicted_at")
                and now < local(proof[4]) and not locked(row, day, now)):
            eligible.append(number)
    return {"missing": sorted(missing), "eligible_missing": sorted(eligible)}


def fresh_numbers(doc, slot, now):
    if not slot or doc.get("sale_day") != slot.date().isoformat():
        return set()
    if not slot <= local(doc["generated_at"]) <= now:
        return set()
    return {
        str(row["match_no"]) for row in doc["matches"]
        if row.get("predicted_at") and (row.get("prediction") or {}).get("status") == "PREDICTED"
        and (slot <= local(row["predicted_at"]) <= now
             or (row.get("collection_status") == "REUSED_UNCHANGED" and row.get("collection_checked_at")
                 and slot <= local(row["collection_checked_at"]) <= now
                 and local(row["collection_checked_at"]) < local(row["kickoff"])))
        and local(row["predicted_at"]) < local(row["kickoff"])
    }


def recovery_evidence(actions, main_file, site_file, day):
    for action in actions:
        if action["kind"] != "betfair" or action.get("accepted") is not True:
            continue
        match = re.search(r"/actions/runs/([0-9]+)", action.get("receipt", ""))
        if not match:
            continue
        detail = read(Path(f"diagnostics/engine4-betfair/{match[1]}-1.json"))
        if not detail or detail.get("requested") != action.get("requested"):
            continue
        root_verified = set(detail["verified"])
        main_verified = {str(row["match_no"]) for row in (main_file or {}).get("matches", [])
                         if (row.get("bifa") or {}).get("prematch_verified") is True}
        site_verified = {str(row["match_no"]) for row in (site_file or {}).get("matches", [])
                         if (row.get("bifa") or {}).get("prematch_verified") is True}
        action["result"] = detail
        action["recovered_in_pages"] = sorted(root_verified & main_verified & site_verified)
        if (site_file or {}).get("sale_day") == day:
            action["lost_between_main_and_pages"] = sorted((root_verified & main_verified) - site_verified)


def module_evidence(doc, fresh):
    modules = {key: [] for key in ("胜平负", "让球", "比分", "总进球", "半全场", "冷门预警", "单选参考")}
    withheld = {"胜平负": [], "让球": []}
    for row in doc.get("matches", []):
        n = str(row["match_no"])
        if n not in fresh:
            continue
        predictions = (row.get("prediction") or {}).get("modules") or {}
        for name, amount, field in (
            ("胜平负", 2, "top2"), ("让球", 2, "top2"), ("比分", 4, "top4"),
            ("总进球", 3, "top3"), ("半全场", 3, "top3"),
        ):
            data = predictions.get(name) or {}
            if data.get("status") == "NOT_ON_SALE" or (
                name == "让球" and data.get("status") in {"PENDING_OFFICIAL_SP", "本模块暂无预测"}
            ):
                if name in withheld:
                    withheld[name].append(n)
                continue
            probs = data.get("probabilities") or {}
            picks = data.get(field) or []
            if (isinstance(picks, list) and len(set(picks)) == amount and set(map(str, picks)) <= probs.keys()
                    and all(isinstance(p, (int, float)) and math.isfinite(p) and 0 <= p <= 1 for p in probs.values())):
                modules[name].append(n)
        if isinstance((predictions.get("冷门预警") or {}).get("triggered"), bool):
            modules["冷门预警"].append(n)
        if (row.get("single_pick_audit") or {}).get("status") in {"SELECTED", "REJECTED"}:
            modules["单选参考"].append(n)
    return {name: sorted(numbers) for name, numbers in modules.items()}, {name: sorted(numbers) for name, numbers in withheld.items()}


def sp_health(doc, day, live, quotes, now):
    rows = {str(row["match_no"]): row for row in (doc or {}).get("matches", [])
            if row.get("sale_day", (doc or {}).get("sale_day")) == day}
    gaps = {}
    retry = set()
    for proof in live.values():
        number = proof[0]
        row = rows.get(number)
        if now >= local(proof[4]) or (row and locked(row, day, now)):
            continue
        quote = quotes.get(number, {})
        modules = ((row or {}).get("prediction") or {}).get("modules") or {}
        for field, name in (("spf", "胜平负"), ("rqspf", "让球")):
            evidence = quote.get("sp_evidence", {}).get(field, {})
            saved = ((row or {}).get("sp_evidence") or {}).get(field, {})
            formal = modules.get(name) or {}
            source = evidence.get("source")
            reason = evidence.get("reason")
            if source and (not formal.get("top2") or not formal.get("quote_source")):
                reason = "VALID_SP_WITHOUT_FORMAL_PREDICTION" if not formal.get("top2") else "SP_SOURCE_UNRECORDED"
            elif (row or {}).get(field) and not formal.get("top2") and not saved and reason not in {
                "IDENTITY_CONFLICT", "HANDICAP_CONFLICT", "MARKET_NOT_ON_SALE"
            }:
                reason = "SNAPSHOT_SP_WITHOUT_FORMAL_PREDICTION"
            if reason and reason not in {"PRIMARY", "FALLBACK", "MARKET_NOT_ON_SALE"}:
                gaps.setdefault(number, {})[field] = reason
                if reason not in {"IDENTITY_CONFLICT", "HANDICAP_CONFLICT"}:
                    retry.add(number)
    return {"gaps": gaps, "repair_candidates": sorted(retry)}


def sale_status(now, live, source):
    cutoff = now.replace(hour=23 if now.weekday() >= 5 else 22, minute=0, second=0, microsecond=0)
    if now >= cutoff:
        return "sale_closed"
    if live:
        return "sale_open"
    if any(source.get(key) for key in ("official_open", "board_open", "mirror_open")):
        return "sale_evidence_conflict"
    if not any(source.get(key) for key in ("official_confirmed", "mirror_available", "board_available")):
        return "sale_sources_unavailable"
    opening = now.replace(hour=11, minute=0, second=0, microsecond=0)
    if now < opening:
        return "waiting_for_sale"
    return "sale_unconfirmed"


def choose_action(*, slot, now, live, busy, prediction_covered, candidates, pages_pending, actions,
                  sp_candidates=(), new_sale_missing=False, day_actions=()):
    if not live or busy:
        return None
    if new_sale_missing:
        recent = any(item["kind"] in {"forecast", "sp", "betfair"}
                     and now - local(item["checked_at"]) < timedelta(minutes=20)
                     for item in day_actions)
        return None if recent else "forecast"
    if slot is None or not timedelta(minutes=10) <= now - slot <= timedelta(minutes=90):
        return None
    engine_recovery_requested = any(item["kind"] in {"forecast", "sp", "betfair"} for item in actions)
    if not engine_recovery_requested:
        if not prediction_covered:
            return "forecast"
        if sp_candidates:
            return "sp"
        if candidates:
            return "betfair"
    if prediction_covered and pages_pending and not any(item["kind"] == "pages" for item in actions):
        return "pages"
    # The forecast reservation protects the initial dispatch. Once that run is
    # finished, allow one independently reserved Betfair attempt for this slot.
    if candidates and not any(item["kind"] == "betfair" for item in actions):
        return "betfair"
    return None


def active_build_runs():
    endpoint = f"repos/{REPO}/actions/workflows/build-engine4.yml/runs"
    active = []
    for status in ("queued", "in_progress", "requested", "waiting", "pending"):
        active.extend(json.loads(gh(
            "api", f"{endpoint}?branch=main&per_page=30&status={status}",
        ))["workflow_runs"])
    return active


def failing_code_test_run():
    endpoint = f"repos/{REPO}/actions/workflows/build-engine4.yml/runs"
    runs = json.loads(gh("api", f"{endpoint}?branch=main&per_page=10&status=completed"))["workflow_runs"]
    for run in runs:
        if run["conclusion"] not in {"success", "failure"}:
            continue
        jobs = json.loads(gh("api", f"repos/{REPO}/actions/runs/{run['id']}/jobs"))["jobs"]
        for job in jobs:
            for step in job.get("steps", []):
                if step["name"] == "Check code and tests":
                    if step["conclusion"] == "success":
                        return None
                    if step["conclusion"] == "failure":
                        return run["id"]
    return None


def run_audit():
    # Only the sale evidence adapter is imported from the read-only engine checkout.
    from ops.engine4_live_sale import eligible

    if os.environ.get("GITHUB_REPOSITORY") != REPO:
        raise RuntimeError("Public production repository required")
    now = datetime.now(BJT)
    day = now.date().isoformat()
    run = os.environ["GITHUB_RUN_ID"]
    slot = slot_for(now)
    slot_id = slot.isoformat() if slot else None
    old = read(Path(AUDIT)) or {}
    actions = [item for item in old.get("actions", []) if item.get("checked_at", "").startswith(day)]
    source, fallback, quotes = {}, {}, {}
    qualified = eligible(now, official_fallback=fallback, evidence=source, verified_quotes=quotes, allow_early=True)
    early_numbers = set(source.get("early_numbers", []))
    live = {key: proof for key, proof in qualified.items() if proof[0] not in early_numbers}
    sales_status = sale_status(now, live, source)
    live_numbers = {proof[0] for proof in live.values()}
    try:
        publish_fixture_preview(day, source.pop("listed_fixtures", []), live_numbers)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f"::warning::Fixture preview publication failed: {type(exc).__name__}")
    expected = live_numbers | set(source.get("official_open", [])) | set(source.get("board_open", []))
    names = ("latest", f"sales/{day}")
    main = {name: read(DATA / (name + ".json")) for name in names}
    has_today = all(doc and doc.get("sale_day") == day and doc.get("matches") for doc in main.values())
    early_missing = bool(early_numbers and not has_today)
    new_sale_missing = bool(live and not has_today) or early_missing
    source_run = read(Path("diagnostics/engine4-build/latest.json")) or {}
    active = active_build_runs()
    slots = [a for a in actions if a["slot"] == slot_id]
    latest_fresh = fresh_numbers(main["latest"] or {}, slot, now)
    pending = {str(row["match_no"]) for row in (main["latest"] or {}).get("matches", [])
               if row.get("collection_status") == "PENDING_DATA" and not row.get("predicted_at")
               and not any(fallback.get(str(row["match_no"]), {}).get(field) for field in ("spf", "rqspf"))}
    prediction_covered = bool(latest_fresh and live_numbers <= latest_fresh | pending)
    inventories, market_checks = {}, {}
    pages = {}
    errors = {}
    divergent = set()
    for name in names:
        before = main[name]
        try:
            with urlopen(Request(f"{SITE}/{DATA}/{name}.json?audit={run}-{now.timestamp()}",
                                 headers={"Cache-Control": "no-cache"}), timeout=10) as response:
                after = pages[name] = json.load(response)
        except (ValueError, OSError) as exc:
            after = None
            errors[name] = str(exc)
        for prefix, doc in (("main/", before), ("pages/", after)):
            if doc and doc.get("sale_day") == day:
                inventories[prefix + name] = inventory(doc, day, expected)
                market_checks[prefix + name] = market(doc, day, live, now)
        if not before or not after or publication_signature(before) != publication_signature(after):
            divergent.add(name)
        elif any(
            (a.get("settlement"), a.get("result_verification")) !=
            (b.get("settlement"), b.get("result_verification"))
            for a, b in zip(before["matches"], after["matches"])
        ):
            divergent.add(name)
    snapshot_issues = {}
    for name, info in inventories.items():
        market_loss = (sorted(set(market_checks[name]["missing"]) -
                              set(market_checks.get("main/" + name.removeprefix("pages/"), {}).get("missing", [])))
                       if name.startswith("pages/") and "main/" + name.removeprefix("pages/") in market_checks
                       else [])
        if info["duplicates"] or info["missing"] or not info["ordered"] or market_loss:
            snapshot_issues[name] = {**info, "betfair_lost_after_prediction": market_loss}
    repository_current = all(
        main[name] and main[name].get("sale_day") == day
        and ("main/" + name) not in snapshot_issues for name in names
    ) and bool(main["latest"] and main[names[1]] and
               publication_signature(main["latest"])["fixtures"] ==
               publication_signature(main[names[1]])["fixtures"])
    publication_status = ("early_forecast_pending" if early_missing and not live else
                          sales_status if not live else
                          "new_sale_snapshot_missing" if new_sale_missing else
                          "prediction_pending" if not prediction_covered else
                          "repository_pending" if not repository_current else
                          "pages_pending" if divergent else "verified")
    recently_requested = {
        number for action in actions if action["kind"] == "betfair"
        and now - local(action["checked_at"]) < timedelta(minutes=30)
        for number in action.get("requested", "").partition(":")[2].split(",")
    }
    candidates = [n for n in market_checks.get("main/" + names[1], {}).get("eligible_missing", [])
                  if n not in recently_requested]
    sp = sp_health(main[names[1]], day, live, quotes, now)
    kind = choose_action(slot=slot, now=now, live=live or early_missing, busy=bool(active),
                         prediction_covered=prediction_covered, candidates=candidates,
                         pages_pending=bool(divergent), actions=slots, sp_candidates=sp["repair_candidates"],
                         new_sale_missing=new_sale_missing, day_actions=actions)
    blocked_test_run = failing_code_test_run() if kind in {"forecast", "sp", "betfair"} else None
    if blocked_test_run:
        kind = None
    recovery_evidence(actions, main[names[1]], pages.get(names[1]), day)
    cycles = {key: value for key, value in old.get("cycles", {}).items()
              if slot and 0 <= (slot - local(key)).total_seconds() <= 3 * 86400}
    if slot and live and publication_status == "verified":
        forecast = (source_run.get("forecast") if source_run.get("mode") in {"betfair", "sp"} else source_run) or {}
        recovered_run = any(item["kind"] == "forecast" and item.get("accepted") is True
                            and item.get("source_event") in {"schedule", "workflow_run", "external_tick"}
                            and f"/actions/runs/{forecast.get('run_id')}" in item.get("receipt", "")
                            for item in slots)
        if (forecast and local(forecast["generated_at"]) >= slot
                and source_run.get("generated_at") == main["latest"]["generated_at"]):
            automatic = forecast.get("event") == "schedule" or recovered_run
            modules, withheld = module_evidence(main["latest"], latest_fresh)
            cycles[slot_id] = {
                "automatic": automatic, "run_id": forecast["run_id"], "audit_run_id": run,
                "snapshot_run_id": source_run["run_id"],
                "checked_at": now.isoformat(), "generated_at": main["latest"]["generated_at"],
                "numbers": sorted(latest_fresh), "official_confirmed": source.get("official_confirmed") is True,
                "betfair_verified": sorted(set(inventories["main/latest"]["numbers"]) -
                                           set(market_checks["main/latest"]["missing"])),
                "modules": modules, "markets_withheld": withheld,
            }
    receipt = {
        "run_id": run, "checked_at": now.isoformat(), "slot": slot_id,
        "verified_live": live, "source_event": os.environ.get("AUDIT_ORIGIN") or os.environ["GITHUB_EVENT_NAME"],
        "integrity": {"sale_day": day, "source": source, **inventories},
        "sale_status": sales_status, "new_sale_snapshot_missing": new_sale_missing,
        "prediction_covered": prediction_covered, "covered": publication_status == "verified",
        "publication_status": publication_status, "snapshot_issues": snapshot_issues,
        "busy": bool(active), "active_runs": [r["id"] for r in active],
        "sp": sp, "betfair": market_checks, "public_repository": {n: d["generated_at"] if d else None for n, d in main.items()},
        "pages": {n: d["generated_at"] for n, d in pages.items()}, "pages_errors": errors,
        "fresh_forecasts": sorted(latest_fresh), "build": source_run,
        "actions": actions, "cycles": cycles, "decision": "held",
        "blocked_code_test_run": blocked_test_run,
    }
    if Path(AUDIT).exists():
        receipt["file_sha"] = subprocess.check_output(["git", "hash-object", AUDIT], text=True).strip()
    if kind in {"forecast", "sp", "betfair"}:
        active = active_build_runs()
        if active:
            receipt.update(busy=True, active_runs=[item["id"] for item in active])
            kind = None
    if kind:
        action = {"kind": kind, "slot": slot_id, "checked_at": receipt["checked_at"],
                  "run_id": run, "accepted": None, "source_event": receipt["source_event"]}
        if kind == "forecast" and new_sale_missing:
            action["reason"] = "early_forecast_pending" if early_missing and not live else "new_sale_snapshot_missing"
        actions.append(action)
        # Persist the attempt before making the remote call, even when the response times out.
        if kind == "betfair":
            action["requested"] = day + ":" + ",".join(candidates[:40])
            receipt["betfair_repair"] = action
        if kind == "sp":
            action["requested"] = day + ":" + ",".join(sp["repair_candidates"][:40])
        receipt_write(receipt)
        try:
            if kind == "pages":
                action["receipt"] = gh("api", "--method", "POST", f"repos/{REPO}/pages/builds", "--jq", ".status")
            else:
                args = ["-f", f"betfair_repair={action['requested']}"] if kind == "betfair" else []
                if kind == "sp":
                    args = ["-f", f"sp_repair={action['requested']}"]
                action["receipt"] = gh("workflow", "run", "build-engine4.yml", "--repo", REPO, "--ref", "main", *args)
            action["accepted"] = True
        except (subprocess.SubprocessError, OSError) as exc:
            action["accepted"] = False
            action["error"] = type(exc).__name__
        if kind == "forecast" and action["accepted"]:
            receipt["decision"] = "dispatched"
            receipt["dispatch_receipt"] = action["receipt"]
    receipt_write(receipt)
    print(json.dumps({k: receipt[k] for k in ("run_id", "slot", "decision", "publication_status", "snapshot_issues", "build")}, ensure_ascii=False))
    if kind and not actions[-1]["accepted"]:
        raise RuntimeError(f"Public {kind} recovery dispatch failed")


if __name__ == "__main__":
    run_audit()
