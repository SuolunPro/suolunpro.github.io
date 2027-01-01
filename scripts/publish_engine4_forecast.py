"""Publish verified public-runner forecasts using the website's existing merge."""
import copy
import json
import math
import os
import re
import shutil
import sys
import tempfile
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

import sync_engine4
import selection_model_reference
import cold_warning_dynamic as dynamic
import cold_warning_e as group_e
import anti_favorite_double
import seven_goal_radar
import intel_cold_warning as intel_cold

BJT = timezone(timedelta(hours=8))
FROZEN_FIELDS = ("prediction", "predicted_at", "single_pick", "bifa",
                 "spf", "rqspf", "handicap", "sp_evidence", "data_quality", "module_retention")
RESULT_FIELDS = ("settlement", "result_verification")
RESULT_IDENTITY_FIELDS = ("ft", "ht", "fotmob_match_id", "qiulaile_id")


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


def comparable_prediction(value):
    if isinstance(value, dict):
        return {key: comparable_prediction(item) for key, item in value.items()
                if key != "quote_captured_at"}
    if isinstance(value, list):
        return [comparable_prediction(item) for item in value]
    return value


def reuse_unchanged(row, old):
    # A verified early-to-formal transition is a new calculation, even if the
    # numerical quotes and probabilities happen to be identical.
    if old.get("early_sale_preview") and not row.get("early_sale_preview"):
        return
    if (not old.get("predicted_at") or not row.get("predicted_at")
            or row["predicted_at"] == old["predicted_at"]
            or not row.get("collection_checked_at")):
        return
    market, old_market = row.get("market") or {}, old.get("market") or {}
    verified_quote = any((evidence or {}).get("source") for evidence in (row.get("sp_evidence") or {}).values())
    modules = (row.get("prediction") or {}).get("modules") or {}
    verified_ou = (modules.get("总进球") or {}).get("market_calibration_version") == "OU-v2-two-sided-no-vig"
    verified_xg = (modules.get("比分") or {}).get("xg_status") == "AVAILABLE"
    if not (verified_quote or market.get("william") or verified_ou or verified_xg):
        return
    if any(row.get(field) != old.get(field) for field in ("spf", "rqspf", "handicap", "bifa", "fotmob_xg")):
        return
    if any(market.get(field) != old_market.get(field) for field in ("william", "asia", "over_under")):
        return
    if comparable_prediction(row.get("prediction")) != comparable_prediction(old.get("prediction")):
        return
    row["predicted_at"] = old["predicted_at"]
    row["collection_status"] = "REUSED_UNCHANGED"
    if "pair_probability_change" in old:
        row["pair_probability_change"] = old["pair_probability_change"]
    else:
        row.pop("pair_probability_change", None)


PICK_FIELDS = {"胜平负": "top2", "让球": "top2", "比分": "top4", "总进球": "top3", "半全场": "top3"}
SP_FIELDS = {"胜平负": "spf", "让球": "rqspf"}
SP_FAILURES = {"BOTH_QUOTES_UNAVAILABLE", "PRIMARY_UNAVAILABLE_NO_BACKUP"}


def preserve_failed_modules(row, candidates, day, now):
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    market = row.get("market") or {}
    sp = row.get("sp_evidence") or {}
    if any((sp.get(k) or {}).get("reason") == "IDENTITY_CONFLICT" for k in ("spf", "rqspf")):
        return
    odds_failed = market.get("requests_succeeded") == 0 or any(
        "timed out" in str(a.get("reason", "")).lower()
        for a in (market.get("william_audit") or {}).get("attempts", []))
    retained = {}
    for name, field in (*PICK_FIELDS.items(), ("必发", None)):
        current = modules.get(name) or {}
        sp_field = SP_FIELDS.get(name)
        transient = ((sp.get(sp_field) or {}).get("reason") in SP_FAILURES if sp_field else odds_failed)
        if name == "必发":
            transient = (row.get("bifa_collection") or {}).get("status") == "STALE"
        if not transient:
            continue
        if field and (current.get(field) or current.get("status") == "NOT_ON_SALE"):
            continue
        if sp_field == "rqspf" and (sp.get(sp_field) or {}).get("reason") == "HANDICAP_CONFLICT":
            continue
        for old in candidates:
            if sync_engine4.key(old) != sync_engine4.key(row):
                continue
            prior = ((old.get("prediction") or {}).get("modules") or {}).get(name) or {}
            if field and not prior.get(field):
                continue
            old_bifa = old.get("bifa") or {}
            if name == "必发" and old_bifa.get("prematch_verified") is not True:
                continue
            if name == "让球" and (type(row.get("handicap")) is not int or prior.get("handicap") != row["handicap"]):
                continue
            original = (old.get("module_retention") or {}).get(name)
            evidence = ((old.get("sp_evidence") or {}).get(sp_field) or {}) if sp_field else {}
            capture = ((prior.get("quote_captured_at") or prior.get("market_captured_at")
                        or prior.get("asian_handicap_captured_at") or evidence.get("captured_at")
                        or ((old.get("market") or {}).get("captured_at") if name != "必发" else old_bifa.get("captured_at"))))
            if original:
                capture = original.get("captured_at")
            try:
                source_stamp = local((original or {}).get("predicted_at") or old["predicted_at"])
                capture_stamp = local(capture)
                if not capture_stamp <= source_stamp <= now or locked(old, day, source_stamp):
                    continue
            except (TypeError, ValueError, KeyError):
                continue
            expiry = capture_stamp + timedelta(minutes=25 if sp_field else 30)
            retained[name] = {"predicted_at": source_stamp.isoformat(), "captured_at": capture_stamp.isoformat(),
                              "expires_at": expiry.isoformat(),
                              "status": "EXPIRED" if now >= expiry else "RETAINED",
                              "source": (original or {}).get("source") or prior.get("source") or
                                        evidence.get("source_url") or (old.get("market") or {}).get("source"),
                              "evidence": (original or {}).get("evidence") or
                                          (evidence if sp_field else {
                                              "market": old.get("market"),
                                              "bifa": old_bifa if name == "必发" else None})}
            if name == "必发":
                row["bifa"] = old_bifa
            else:
                modules[name] = prior
            break
    if retained:
        prediction.update(status="PREDICTED", modules=modules)
        row["prediction"] = prediction
        row.setdefault("module_retention", {}).update(retained)


def same_identity_alias(row, old, day):
    from ops.engine4_live_sale import same_sale_fixture

    return same_sale_fixture(row, old, day)


def prematch_candidates(row, candidates, day, now):
    matched = []
    for old in candidates:
        try:
            predicted = local(old["predicted_at"])
            if (predicted <= now and not locked(old, day, predicted)
                    and (sync_engine4.key(row) == sync_engine4.key(old)
                         or same_identity_alias(row, old, day))):
                matched.append(old)
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(matched, key=lambda old: local(old["predicted_at"]), reverse=True)


LEGACY_G1_VERSION = "LEGACY_G1_COLD_WARNING_V1"
LEGACY_COLD_MODEL = "SOREN_ABCDE_EVIDENCE_V2_PROFIT_AUDIT"
# Keep the historic set for authentic pre-launch and retained records.
LEGACY_FORMAL_CHANNELS = frozenset(("A", "B", "C", "D", "E2", "E3", "F", "K", "K2"))
LEGACY_OBSERVATION_CHANNELS = frozenset(("D", "K2"))
LEGACY_OBSERVATION_LAUNCH_AT = datetime(2026, 12, 27, 2, 32, 46, tzinfo=BJT)
# I1 standalone text-risk alerts are paused prospectively; keep the audit and I2.
I1_FORMAL_PAUSE_AT = datetime(2026, 12, 31, 13, 39, 33, tzinfo=BJT)



G2_LAUNCH_AT = datetime(2026, 12, 23, 10, 44, 43, tzinfo=BJT)
G2_VERSION = "G2_EU_ASIAN_CONVERGENCE_V1"


def g2_delta_baseline(row, candidates, day, at, previous_at, name):
    """Compare raw JC probabilities on the same verified historical baseline.
    Public 75/25 probabilities must not leak into G2's legacy SP movements.
    """
    try:
        previous = local(previous_at)
        if previous >= at:
            return None
    except (ValueError, TypeError):
        return None
    sp_key = "spf" if name == "胜平负" else "rqspf"
    idx = 0 if name == "胜平负" else 2
    try:
        cur = fusion_fair(row[sp_key])[idx]
    except (KeyError, TypeError, ValueError):
        return None
    valid_baselines = []
    for old in candidates:
        if (not old or sync_engine4.key(row) != sync_engine4.key(old)
                or old.get("sale_day", day) != day
                or old.get("identity_retention") or old.get("handicap_conflict")
                or re.search("CONFLICT|PENDING", str(old.get("identity_status", "")), re.I)
                or name in (old.get("module_retention") or {})):
            continue
        try:
            stamp = local(old["predicted_at"])
            if stamp < previous or stamp >= at or locked(
                    {k:v for k,v in old.items() if k not in ("settlement","frozen","frozen_at")},
                    day, stamp):
                continue
            if name == "让球" and old.get("handicap") != -1:
                continue
            if (old.get("data_quality") or {}).get(sp_key) is not True:
                continue
            ev = (old.get("sp_evidence") or {}).get(sp_key) or {}
            cap = local(ev["captured_at"])
            if ev.get("reason") not in ("PRIMARY", "BACKUP") or not cap <= stamp or stamp-cap > timedelta(minutes=30):
                continue
            base = fusion_fair(old[sp_key])[idx]
            # The original ordinary market stored probabilities at four
            # decimals; handicap market at six decimals. Match that convention.
            prec = 4 if name == "胜平负" else 6
            valid_baselines.append((stamp, round((round(cur,prec)-round(base,prec))*100,2)))
        except (KeyError, TypeError, ValueError):
            continue
    # If the original earliest baseline was pending, use the first verified
    # later raw quote, never a mixed model or an unverified source.
    return min(valid_baselines, key=lambda item:item[0]) if valid_baselines else None


def evaluate_g2(row, day, at, state, candidates):
    """Prospective independent G2 alert; fail closed on unavailable evidence."""
    result = {"version": G2_VERSION, "evaluated_at": row.get("predicted_at"),
              "qualified": False, "reason": "NOT_MATCHED"}
    if at < G2_LAUNCH_AT:
        return None
    if (not row.get("source_id") or not row.get("match_no")
            or row.get("sale_day", day) != day or locked(row, day, at)
            or any(row.get(k) for k in ("early_sale_preview", "handicap_conflict", "identity_retention",
                    "market_retention", "supabase_verified_score"))
            or row.get("collection_status") == "PENDING_DATA"
            or re.search("CONFLICT|PENDING", str(row.get("identity_status", "")), re.I)
            or set(row.get("module_retention") or {}) & {"胜平负","让球","冷门预警"}):
        result["reason"] = "UNVERIFIED_FIXTURE"
        return result
    prediction = row.get("prediction") or {}
    mods = prediction.get("modules") or {}
    wdl, handicap = mods.get("胜平负") or {}, mods.get("让球") or {}
    if (prediction.get("status") != "PREDICTED" or wdl.get("top1") != "胜"
            or type(row.get("handicap")) is not int or row["handicap"] != -1
            or handicap.get("handicap") != -1):
        result["reason"] = "NOT_HOME_FAVORITE_MINUS_ONE"
        return result
    quote = state.get("g1_quote") or {}
    if (state.get("streak", 0) < 2 or (state.get("evidence") or {}).get("g1") is not True
            or quote.get("ordinary_top1") != "胜" or quote.get("predicted_at") != row["predicted_at"]):
        result["reason"] = "G1_NOT_CONFIRMED"
        return result
    try:
        for key in ("spf","rqspf"):
            ev = (row.get("sp_evidence") or {})[key]
            cap = local(ev["captured_at"])
            if ((row.get("data_quality") or {}).get(key) is not True or
                    ev.get("reason") not in ("PRIMARY","BACKUP") or not cap <= at or at-cap > timedelta(minutes=30)):
                raise ValueError("SP")
            fusion_fair(row[key])
        raw = fusion_fair(row["spf"])
        if raw[0] < max(raw[1:]):
            raise ValueError("favorite")
        market = row["market"]
        market_at = local(market["captured_at"])
        if not market_at <= at or at-market_at > timedelta(minutes=30) or market.get("requests_succeeded") == 0:
            raise ValueError("market")
        audit = market.get("william_audit") or {}
        audit_id, fixture_id = str(audit.get("match_id") or ""), str(row["source_id"])
        verified_alias = fixture_id == f"sale-board:{day}:{row['match_no']}" and audit_id.isdigit()
        if audit.get("status") != "VERIFIED" or not (audit_id == fixture_id or verified_alias):
            raise ValueError("identity")
        william = dict(market["william"], captured_at=audit.get("captured_at") or market["captured_at"])
        before, after = group_e.quote_pair(william, market["captured_at"], at, local) or (None,None)
        parse_sp = lambda v: [float(x.strip()) for x in v.split("/")]
        initial, current = parse_sp(before), parse_sp(after)
        fi, fc = fusion_fair(initial), fusion_fair(current)
        if not (current[0] > initial[0] and current[2] < initial[2] and fc[0] < fi[0] and fc[2] > fi[2]):
            result["reason"] = "WILLIAM_NOT_CONVERGENT"
            return result
        retreats = []
        for company, item in (market.get("asia") or {}).items():
            if company == "澳门":
                continue
            opening, closing = group_e.asian_pair(item, market["captured_at"], at, local)
            if opening and closing and opening[1]-closing[1] >= .249999:
                retreats.append(company)
        if not retreats:
            result["reason"] = "NO_OTHER_RETREAT"
            return result
        moves = row.get("pair_probability_change") or {}
        ft = moves["胜平负"]
        rq = moves["让球"]
        w_at = ft["previous_at"]
        h_at = rq.get("market_previous_at") or rq["previous_at"]
        w_base = g2_delta_baseline(row, candidates, day, at, w_at, "胜平负")
        h_base = g2_delta_baseline(row, candidates, day, at, h_at, "让球")
        if w_base is None or h_base is None:
            result["reason"] = "RAW_SP_BASELINE_UNVERIFIED"
            return result
        w_stamp, w_move = w_base
        h_stamp, h_move = h_base
        if not (w_move < 0 and h_move > 0):
            result["reason"] = "SP_MOVEMENT_NOT_CONVERGENT"
            return result
    except (KeyError, TypeError, ValueError, AttributeError, ZeroDivisionError):
        result["reason"] = "MARKET_EVIDENCE_UNAVAILABLE"
        return result
    result.update(qualified=True, reason="MATCHED", direction="主队不胜",
                  g1_streak=state["streak"], market_captured_at=market["captured_at"],
                  william_captured_at=william["captured_at"], retreat_companies=retreats,
                  ordinary_baseline_at=w_stamp.isoformat(), handicap_baseline_at=h_stamp.isoformat(),
                  ordinary_home_delta=w_move, handicap_loss_delta=h_move,
                  william_initial=before, william_current=after)
    return result

def apply_legacy_g1_warning(row, old, day, now, g1_formal=True, g2_candidates=(), intel_feed=None):
    """Combine original frozen legacy gates with the original two-quote G1 confirmation.

    A and the precision model's A are never conflated: only the original engine
    result can supply legacy channels. H1/H5 are recorded but cannot veto.
    """
    if old and sync_engine4.key(row) != sync_engine4.key(old):
        return
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    if not modules:
        return
    current = modules.get("冷门预警") or {}
    if current.get("model") != LEGACY_COLD_MODEL:
        raise ValueError("Restored legacy engine output unavailable; refuse mixed cold-warning modes")
    try:
        at = local(row["predicted_at"])
        if at > now or locked(row, day, at):
            return
    except (KeyError, TypeError, ValueError):
        return

    previous = ((old.get("prediction") or {}).get("modules") or {}).get("冷门预警") or {}
    prior_group = ((previous.get("e_group") or {})
                   if previous.get("model") in (LEGACY_G1_VERSION, group_e.VERSION) else {})
    top = (modules.get("胜平负") or {}).get("top1")
    evidence = group_e.evaluate(row, top, at, local)
    # G1 uses its unchanged distinct-market-snapshot confirmation and missing-data
    # behavior. Only the H1 veto is disabled for this explicitly selected mode.
    state = group_e.advance(prior_group, False, dict(evidence, h1=False),
                            row["predicted_at"], top)
    state["evidence"] = evidence
    state["veto"] = False
    g1_quote = state.get("g1_quote")
    raw_legacy_channels = list(dict.fromkeys(
        c for c in (current.get("channels") or [])
        if current.get("triggered") is True and c in LEGACY_FORMAL_CHANNELS))
    paused_channels = [c for c in raw_legacy_channels
                       if at >= LEGACY_OBSERVATION_LAUNCH_AT and c in LEGACY_OBSERVATION_CHANNELS]
    legacy_channels = [c for c in raw_legacy_channels if c not in paused_channels]
    legacy_direction = current.get("direction") if legacy_channels else None
    g1_direction = group_e.DIRECTION.get((g1_quote or {}).get("ordinary_top1"))
    conflict = bool(legacy_direction and g1_direction
                    and legacy_direction != g1_direction)
    channels = list(dict.fromkeys(legacy_channels +
                                  (["G1"] if g1_formal and g1_quote and g1_direction and not conflict else [])))
    g2 = evaluate_g2(row, day, at, state, g2_candidates) if now >= G2_LAUNCH_AT and not locked(row, day, now) else None
    if g2 and g2["qualified"]:
        if legacy_direction and legacy_direction != "主队不胜":
            g2.update(qualified=False, reason="LEGACY_DIRECTION_CONFLICT")
        else:
            channels = list(dict.fromkeys(channels + ["G2"]))
    active = bool(channels)
    direction = (legacy_direction or ("主队不胜" if "G2" in channels else g1_direction)) if active else None
    status = ("TRIGGERED" if active else
              "WATCH" if paused_channels or current.get("status") == "WATCH" else "NOT_TRIGGERED")
    # The intelligence gate operates only on the completed market decision.
    # It cannot bypass an existing formal alert, the historical market veto,
    # or revive D/K2 observations. No other probability/ranking is altered.
    intel_audit = intel_cold.evaluate(row, old, g2_candidates, day, at, status, paused_channels, intel_feed)
    if intel_audit and intel_audit["reason"] == "INTEL_UNAVAILABLE":
        prior_audit = previous.get("intel_audit") or {}
        # A failed transport is not a contrary new report. Preserve a previously
        # verified still-active intelligence alert only for the same favourite.
        if (previous.get("triggered") is True and len(previous.get("channels") or []) == 1
                and previous["channels"][0] in intel_cold.CHANNELS
                and prior_audit.get("version") == intel_cold.VERSION
                and prior_audit.get("qualified") is True
                and prior_audit.get("favorite") == intel_audit.get("favorite")
                and prior_audit.get("direction") == previous.get("direction")
                and prior_audit.get("evidence_sha256") and prior_audit.get("captured_at")):
            intel_audit = dict(prior_audit, reason="RETAINED_INTEL_TRANSPORT_FAILURE")
    i1_observation = bool(intel_audit and intel_audit.get("qualified") is True
                          and intel_audit.get("channel") == "I1"
                          and now >= I1_FORMAL_PAUSE_AT)
    if i1_observation:
        intel_audit = dict(intel_audit, formal_enabled=False,
                           observation_only=True, pause_reason="I1_FORMAL_PAUSED")
    elif intel_audit and intel_audit.get("qualified") is True:
        channels = [intel_audit["channel"]]
        active, status, direction = True, "TRIGGERED", intel_audit["direction"]
    watch_direction = ((current.get("direction") if paused_channels else None)
                       or current.get("watch_direction")) if status == "WATCH" else None
    event_history = list(prior_group.get("events") or []) if previous.get("model") == LEGACY_G1_VERSION else []
    prior_channels = (previous.get("channels") or []) if previous.get("model") == LEGACY_G1_VERSION else []
    if channels != prior_channels:
        event_history.append(dict(at=row["predicted_at"], active=active,
                                  candidates=channels, blocked=False))
    state.update(candidate=active, candidate_channels=channels, events=event_history,
                 direction_conflict=conflict, g1_formal_enabled=g1_formal, launched_at="2026-12-11")
    first = (previous.get("first_trigger_at")
             if previous.get("model") == LEGACY_G1_VERSION and
             previous.get("triggered") is True else None)
    warning = dict(current, model=LEGACY_G1_VERSION, status=status,
                   triggered=active, level="高" if active else "关注" if status == "WATCH" else "未触发",
                   channels=channels, direction=direction, watch_direction=watch_direction,
                   trigger_top1=(intel_audit["favorite"] if intel_audit and intel_audit.get("qualified") else
                                  top if legacy_channels else (g1_quote or {}).get("ordinary_top1")) if active else None,
                   first_trigger_at=(first or row["predicted_at"]) if active else None,
                   evaluated_at=row["predicted_at"],
                   legacy_shadow=dict(model=LEGACY_COLD_MODEL,
                                      channels=raw_legacy_channels,
                                      checked=current.get("checked") or [],
                                      market_captured_at=current.get("market_captured_at")),
                   channel_evidence=({"G1": g1_quote} if "G1" in channels else {}),
                   e_group=state)
    if paused_channels:
        warning["paused_channels"] = paused_channels
        warning["watch_channels"] = list(dict.fromkeys(
            [*(current.get("watch_channels") or []), *paused_channels]))
        warning["legacy_shadow"]["observation_channels"] = paused_channels
        if status == "WATCH":
            warning["watch"] = [*(current.get("watch") or []), "赛前风险信号仅观察，不构成正式预警"]
    if intel_audit is not None:
        warning["intel_audit"] = intel_audit
        if intel_audit.get("qualified") is True and not i1_observation:
            warning["channel_evidence"][intel_audit["channel"]] = intel_audit
            warning["evidence"] = list(current.get("evidence") or []) + ["赛前情报风险信号"]
    if "G1" in channels:
        warning["evidence"] = list(current.get("evidence") or []) + ["G1：连续两次独立盘口快照确认"]
    if g2 is not None:
        warning["g2_audit"] = g2
    if "G2" in channels:
        warning["channel_evidence"]["G2"] = g2
        warning["evidence"] = list(warning.get("evidence") or []) + ["赛前市场风险信号共振"]
    modules["冷门预警"] = warning
    apply_legacy_featured_gate(row, old, active)


def apply_legacy_featured_gate(row, old, active=False, unavailable=False):
    prediction = row["prediction"]
    modules = prediction["modules"]
    excluded = active or (old.get("prediction") or {}).get("cold_cycle_featured_excluded") is True
    if excluded:
        prediction["cold_cycle_featured_excluded"] = True
    else:
        prediction.pop("cold_cycle_featured_excluded", None)
    if excluded or unavailable:
        reason = ("赛前冷门预警已触发，销售日内持续排除" if excluded
                  else "正式冷门预警暂未核验，暂停今日优选")
        prediction["single_pick_risk_gate"] = {"status": "BLOCKED", "reason": reason}
        row.pop("single_pick", None)
        if "今日优选" in modules:
            modules["今日优选"] = dict(modules["今日优选"], status="BLOCKED",
                                       selection=None, candidate=None, top2=[], reason=reason)


def prepare_legacy_warning(row, old, day, now, g1_formal, conflicts, g2_candidates=(), intel_feed=None):
    modules = (row.get("prediction") or {}).get("modules") or {}
    if not modules or locked(row, day, now):
        return
    current = modules.get("冷门预警")
    if isinstance(current, dict) and current.get("model") == LEGACY_COLD_MODEL:
        apply_legacy_g1_warning(row, old, day, now, g1_formal, g2_candidates, intel_feed)
        return

    # The engine can carry a previously published row forward after a failed
    # collection. Only the public baseline can supply a retained formal warning.
    same_fixture = old and sync_engine4.key(row) == sync_engine4.key(old)
    matching = prematch_candidates(row, [old], day, now) if same_fixture else ()
    previous = (((old.get("prediction") or {}).get("modules") or {}).get("冷门预警") or {}
                if matching else {})
    retained = (
        previous.get("model") == LEGACY_G1_VERSION
        and (previous.get("legacy_shadow") or {}).get("model") == LEGACY_COLD_MODEL
        and previous.get("status") in {"TRIGGERED", "WATCH", "NOT_TRIGGERED"}
        and set(previous.get("channels") or ()) <= LEGACY_FORMAL_CHANNELS | ({"G1"} if g1_formal else set()) | {"G2"} | intel_cold.CHANNELS
    )
    conflicts.add((day, str(row["match_no"]), "cold_warning_unverified_engine_output"))
    print("Cold warning isolated: " + json.dumps({
        "sale_day": day, "match_no": row["match_no"],
        "observed_model": current.get("model") if isinstance(current, dict) else None,
        "collection_status": row.get("collection_status"),
        "retained": retained,
    }))
    if retained:
        modules["冷门预警"] = previous
        original = (old.get("module_retention") or {}).get("冷门预警") or {}
        row.setdefault("module_retention", {})["冷门预警"] = {
            "status": "RETAINED",
            "predicted_at": original.get("predicted_at") or previous.get("evaluated_at") or old["predicted_at"],
            "captured_at": previous.get("market_captured_at"),
            "latest_attempt_status": "NOT_EVALUATED",
        }
    else:
        modules["冷门预警"] = {
            "status": "NOT_EVALUATED", "triggered": False, "channels": [],
            "direction": None, "level": "数据不足", "reason": "LEGACY_ENGINE_OUTPUT_UNVERIFIED",
        }
    apply_legacy_featured_gate(row, old if same_fixture else {},
                               retained and previous.get("triggered") is True, unavailable=True)


def apply_dynamic_warning(row, old, day, now, e_launch=None, g1_formal=True, legacy_g1_mode=False):
    if legacy_g1_mode:
        return apply_legacy_g1_warning(row, old, day, now, g1_formal)
    if old and sync_engine4.key(row) != sync_engine4.key(old):
        return
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    if not modules:
        return
    current = modules.get("冷门预警") or {}
    previous = ((old.get("prediction") or {}).get("modules") or {}).get("冷门预警") or {}
    previous_public = previous
    previous_e = previous if previous.get("model") == group_e.VERSION else {}
    if previous_e:
        previous = previous_e["baseline_three"]
    if previous.get("model") != dynamic.VERSION:
        previous = {}
    try:
        at = local(row["predicted_at"])
        if at > now or locked(row, day, at):
            return
        prior_at = local(previous["evaluated_at"]) if previous.get("dynamic_audit") else None
        if prior_at and at <= prior_at:
            modules["冷门预警"] = (previous_e or previous) if e_launch else previous
            if (old.get("prediction") or {}).get("cold_cycle_featured_excluded"):
                prediction["cold_cycle_featured_excluded"] = True
            return
    except (KeyError, TypeError, ValueError):
        return
    states, inputs = dynamic.evaluate(row, current, at, local)
    top = (modules.get("胜平负") or {}).get("top1")
    warning = dynamic.transition(previous, states, row["predicted_at"], top, inputs,
                                 (row.get("bifa") or {}).get("captured_at"))
    if e_launch and at >= local(e_launch):
        if (previous_e.get("e_group") or {}).get("launched_at") != e_launch:
            previous_e = {}
        evidence = group_e.evaluate(row, top, at, local)
        warning = group_e.transition(previous_e, warning, evidence, row["predicted_at"], top, e_launch)
    if current.get("legacy_shadow"):
        warning["legacy_shadow"] = current["legacy_shadow"]
    if not g1_formal:
        warning = group_e.shadow_g1(warning)
    modules["冷门预警"] = warning
    ever_public = (previous_public.get("triggered") is True
                   or (old.get("prediction") or {}).get("cold_cycle_featured_excluded") is True)
    if warning.get("triggered") or ever_public:
        prediction["cold_cycle_featured_excluded"] = True
    elif warning.get("model") == group_e.VERSION:
        # The engine may mark the raw three-channel candidate before H1 audits it.
        prediction.pop("cold_cycle_featured_excluded", None)


def preserve_market_and_warning(row, candidates, day, now, dynamic_mode=False):
    matching = prematch_candidates(row, candidates, day, now)
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    current = modules.get("冷门预警") or {}
    current_market = row.get("market") or {}
    pending = row.get("identity_status") == "PENDING_VERIFICATION"
    failed = (current_market.get("requests_succeeded") == 0
              or any(attempt.get("reason") == "NO_VERIFIED_ODDS_FIXTURE"
                     for attempt in (current_market.get("william_audit") or {}).get("attempts", [])))
    market_prior = next((old for old in matching if (old.get("market") or {}).get("william")
                         and (old.get("market") or {}).get("asia")
                         and not old.get("market_retention")), None)
    if market_prior and (pending or failed) and not (current_market.get("william") and current_market.get("asia")):
        row["market"] = market_prior["market"]
        row["market_retention"] = {"status": "LAST_VERIFIED", "predicted_at": market_prior["predicted_at"],
                                   "captured_at": market_prior["market"].get("captured_at"),
                                   "latest_attempt": current_market}
    if pending:
        identity = next((old for old in matching if old.get("identity_status") != "PENDING_VERIFICATION"
                         and ((str(old.get("source_id", "")).isdigit())
                              or (old.get("market") or {}).get("william"))), None)
        if identity:
            for field in ("identity_status", "pool_verification"):
                if field in identity:
                    row[field] = identity[field]
                else:
                    row.pop(field, None)
            row["identity_retention"] = {"status": "LAST_VERIFIED", "predicted_at": identity["predicted_at"]}

    if dynamic_mode:
        return

    precision_version = "HIGH_PRECISION_UPSET_V1_1"
    precision = current.get("model") == precision_version
    prior_warning = None
    ever_triggered = current.get("triggered") is True or prediction.get("cold_cycle_featured_excluded") is True
    for old in matching:
        old_prediction = old.get("prediction") or {}
        warning = (old_prediction.get("modules") or {}).get("冷门预警") or {}
        if precision and warning.get("model") != precision_version:
            if warning.get("triggered") is not True or "A" not in warning.get("channels", []):
                continue
            warning = dict(warning, model=precision_version, channels=["A"],
                           direction="主队不胜" if warning.get("funding_direction") == "客胜" else "主队不败")
        ever_triggered |= warning.get("triggered") is True or old_prediction.get("cold_cycle_featured_excluded") is True
        if precision and current.get("triggered") is not True and warning.get("triggered") is True:
            prior_warning = (old, warning)
            break
        if (prior_warning is None and warning.get("status") in {"TRIGGERED", "NOT_TRIGGERED", "WATCH"}
                and not old.get("market_retention")
                and "冷门预警" not in (old.get("module_retention") or {})
                and old.get("identity_status") != "PENDING_VERIFICATION"
                and (old.get("market") or {}).get("william") and (old.get("market") or {}).get("asia")):
            prior_warning = (old, warning)

    if current or (modules and prior_warning):
        coverage_lost = prior_warning and (
            not set(prior_warning[1].get("checked", ())) <= set(current.get("checked", ()))
            or not set(current.get("missing", ())) <= set(prior_warning[1].get("missing", ())))
        insufficient = (not current
                        or (precision and prior_warning and prior_warning[1].get("triggered") is True
                            and current.get("triggered") is not True)
                        or ((not precision or current.get("triggered") is not True) and (pending or failed or bool(coverage_lost)))
                        or current.get("status") in {"NOT_EVALUATED", "INSUFFICIENT_DATA"})
        if insufficient and prior_warning:
            old, warning = prior_warning
            modules["冷门预警"] = warning
            row.setdefault("module_retention", {})["冷门预警"] = {
                "status": "RETAINED", "predicted_at": old["predicted_at"],
                "captured_at": warning.get("market_captured_at") or (old.get("market") or {}).get("captured_at"),
                "latest_attempt_status": "NOT_EVALUATED"}
        elif insufficient:
            modules["冷门预警"] = dict(current, status="NOT_EVALUATED", triggered=False,
                                      level="数据不足", direction=None, channels=[])

    if ever_triggered:
        prediction["cold_cycle_featured_excluded"] = True
        reason = "赛前冷门预警已触发，销售日内持续排除"
        prediction["single_pick_risk_gate"] = {"status": "BLOCKED", "reason": reason}
        row.pop("single_pick", None)
        if "今日优选" in modules:
            modules["今日优选"] = dict(modules["今日优选"], status="BLOCKED",
                                     selection=None, candidate=None, top2=[], reason=reason)


def apply_g1_shadow(row):
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    warning = modules.get("冷门预警") or {}
    if warning.get("model") != group_e.VERSION:
        return
    if warning.get("triggered") and "G1" in warning.get("channels", []):
        prediction["cold_cycle_featured_excluded"] = True
    modules["冷门预警"] = group_e.shadow_g1(warning)


SCORE_TOP4_VERSION = "UNIFIED_TOTAL_DC_TOP4_V1"
SCORE_TOP4_LAUNCH_AT = datetime(2026, 12, 22, 11, 27, tzinfo=BJT)


def apply_unified_score_top4(row, old, day, now):
    """Re-rank only new, verified SP/O/U score forecasts; never touch a locked row.

    The score model supplies the team-rate ratio, the existing O/U module
    supplies the combined rate. Use the existing DC rho and 0..10 grid,
    without the legacy fourth-place outcome bonus. Keep the base inputs for
    existing margin/admin radar rules without modifying those modules.
    """
    if (locked(row, day, now) or row.get("early_sale_preview")
            or row.get("identity_status") in {"PENDING_VERIFICATION", "IDENTITY_CONFLICT", "CONFLICT"}
            or row.get("identity_retention") or row.get("market_retention")
            or row.get("predicted_at") == old.get("predicted_at")
            or {"比分", "总进球"} & set(row.get("module_retention") or {})):
        return
    prediction = row.get("prediction") or {}
    modules = prediction.get("modules") or {}
    score, goals = modules.get("比分") or {}, modules.get("总进球") or {}
    if (prediction.get("status") != "PREDICTED" or score.get("legacy_method") != "HJ38_SCORE_TOP4_COMPAT_V1"
            or score.get("source") != "SP" or score.get("xg_status") == "AVAILABLE"
            or score.get("selection_rule") or goals.get("source") != "O/U"
            or goals.get("market_calibration_version") != "OU-v2-two-sided-no-vig"
            or (row.get("data_quality") or {}).get("spf") is not True):
        return
    sp = row.get("spf")
    if not isinstance(sp, list) or len(sp) != 3 or not all(
            type(v) in (int, float) and math.isfinite(v) and v > 1 for v in sp):
        return
    try:
        predicted = local(row["predicted_at"])
        if predicted < SCORE_TOP4_LAUNCH_AT or predicted > now or locked(row, day, predicted):
            return
        for timestamp in (goals.get("quote_captured_at"),
                          ((row.get("sp_evidence") or {}).get("spf") or {}).get("captured_at")):
            if timestamp and local(timestamp) > predicted:
                return
    except (KeyError, TypeError, ValueError):
        return
    h0, a0, total = (score.get("home_expected_goals"), score.get("away_expected_goals"),
                     goals.get("estimated_total_goals"))
    if not all(type(v) in (int, float) and math.isfinite(v) and 0 < v <= 9 for v in (h0, a0, total)):
        return
    if not isinstance(score.get("top4"), list) or len(score["top4"]) != 4:
        return
    h, a = total * h0 / (h0 + a0), total * a0 / (h0 + a0)
    rho = -0.08
    matrix = []
    for i in range(11):
        for j in range(11):
            p = math.exp(-h) * h**i / math.factorial(i)
            p *= math.exp(-a) * a**j / math.factorial(j)
            weight = (1 - h*a*rho if (i,j) == (0,0) else 1 + h*rho if (i,j) == (0,1)
                      else 1 + a*rho if (i,j) == (1,0) else 1 - rho if (i,j) == (1,1) else 1)
            matrix.append((i, j, p * weight))
    mass = sum(p for _, _, p in matrix)
    if not math.isfinite(mass) or mass <= 0:
        return
    selected = sorted(matrix, key=lambda z: (-z[2], z[0]+z[1], z[0], z[1]))[:4]
    picks = [f"{i}:{j}" for i,j,_ in selected]
    base = {"home_expected_goals": h0, "away_expected_goals": a0, "top4": score["top4"][:]}
    display_h = round(h, 3)
    score.update(top4=picks, top3=picks[:3], selection_rule=SCORE_TOP4_VERSION,
                 legacy_score_reference=base, dc_rho=rho,
                 method="赛前总进球统一；主客比例保持；比分概率排序",
                 home_expected_goals=display_h, away_expected_goals=round(total-display_h, 3),
                 estimated_total_goals=total,
                 probabilities={f"{i}:{j}": round(p/mass, 6) for i,j,p in selected})
    score.pop("legacy_method", None)
    score.pop("legacy_input", None)



HANDICAP_OU_SCORE_VERSION = "HANDICAP_OU_SCORE_V1"
HANDICAP_OU_SCORE_LAUNCH_AT = datetime(2026, 12, 22, 14, 24, tzinfo=BJT)


def handicap_ou_score_inputs(row, day, now):
    """Only official ordinary-market closure, fresh verified handicap and O/U."""
    if (locked(row, day, now) or row.get("early_sale_preview")
            or row.get("identity_status") in {"PENDING_VERIFICATION", "IDENTITY_CONFLICT", "CONFLICT"}
            or row.get("identity_retention") or row.get("market_retention")
            or row.get("handicap_conflict")
            or {"比分", "总进球", "让球"} & set(row.get("module_retention") or {})):
        return None
    pred = row.get("prediction") or {}
    mods = pred.get("modules") or {}
    goals, hand = mods.get("总进球") or {}, mods.get("让球") or {}
    sp = row.get("sp_evidence") or {}
    evidence = sp.get("rqspf") or {}
    quality = row.get("data_quality") or {}
    market = row.get("market") or {}
    audit = market.get("william_audit") or {}
    prices, line = row.get("rqspf"), row.get("handicap")
    if (pred.get("status") != "PREDICTED" or row.get("spf") is not None
            or (sp.get("spf") or {}).get("reason") != "MARKET_NOT_ON_SALE"
            or (mods.get("胜平负") or {}).get("status") != "NOT_ON_SALE"
            or quality.get("rqspf") is not True or evidence.get("reason") != "PRIMARY"
            or type(line) is not int or not 1 <= abs(line) <= 6
            or hand.get("handicap") != line
            or not isinstance(prices, list) or len(prices) != 3
            or not all(type(p) in (int, float) and math.isfinite(p) and p > 1 for p in prices)
            or goals.get("source") != "O/U"
            or goals.get("market_calibration_version") != "OU-v2-two-sided-no-vig"
            or market.get("source") != "qiulaile.vip/match/odds"
            or audit.get("status") != "VERIFIED"
            or not row.get("source_id") or str(audit.get("match_id")) != str(row["source_id"])):
        return None
    total = goals.get("estimated_total_goals")
    if type(total) not in (int, float) or not math.isfinite(total) or not .1 <= total <= 9:
        return None
    try:
        predicted = local(row["predicted_at"])
        if predicted < HANDICAP_OU_SCORE_LAUNCH_AT or predicted > now or locked(row, day, predicted):
            return None
        captures = [local(evidence["captured_at"]), local(market["captured_at"]), local(audit["captured_at"])]
        if not all(timedelta(0) <= predicted - t <= timedelta(minutes=30) for t in captures):
            return None
    except (KeyError, TypeError, ValueError):
        return None
    # The O/U estimator must have actual current provider quotes, not only a stale snapshot.
    fresh = 0
    for name in goals.get("market_companies") or []:
        quote = (market.get("over_under") or {}).get(name) or {}
        age = str(quote.get("time") or "").strip()
        if quote.get("current") and (age == "刚刚"
                or re.fullmatch(r"\d+\s*分钟前", age)
                or re.fullmatch(r"(?:[0-9]|1[0-9]|2[0-3])\s*小时前", age)):
            fresh += 1
    if fresh < 2:
        return None
    return total, line, prices


def handicap_ou_score_matrix(total, home):
    away = total - home
    rho = -.08
    hp = [math.exp(-home)]
    ap = [math.exp(-away)]
    for n in range(1, 11):
        hp.append(hp[-1] * home / n)
        ap.append(ap[-1] * away / n)
    cells = []
    for i in range(11):
        for j in range(11):
            weight = (1-home*away*rho if (i,j)==(0,0) else 1+home*rho if (i,j)==(0,1)
                      else 1+away*rho if (i,j)==(1,0) else 1-rho if (i,j)==(1,1) else 1)
            cells.append((i, j, hp[i]*ap[j]*weight))
    mass = sum(p for _, _, p in cells)
    return [(i, j, p/mass) for i, j, p in cells]


def apply_handicap_ou_score_fallback(row, old, day, now):
    """Last-resort score only: normal SP or a valid William score always wins."""
    if row.get("predicted_at") == old.get("predicted_at"):
        return
    modules = (row.get("prediction") or {}).get("modules") or {}
    score = modules.get("比分") or {}
    if score.get("status") != "INSUFFICIENT_DATA" or score.get("top4"):
        return
    inputs = handicap_ou_score_inputs(row, day, now)
    if inputs is None:
        return
    total, line, prices = inputs
    raw = [1/p for p in prices]
    target = [p/sum(raw) for p in raw]

    def loss(home):
        buckets = [0., 0., 0.]
        for i, j, p in handicap_ou_score_matrix(total, home):
            delta = i-j+line
            buckets[0 if delta>0 else 1 if delta==0 else 2] += p
        return -sum(t*math.log(max(p, 1e-15)) for t,p in zip(target, buckets))

    lo, hi = .001, total-.001
    for _ in range(48):
        a, b = (2*lo+hi)/3, (lo+2*hi)/3
        if loss(a) <= loss(b):
            hi = b
        else:
            lo = a
    home = (lo+hi)/2
    cells = handicap_ou_score_matrix(total, home)
    top = sorted(cells, key=lambda z: (-z[2], z[0]+z[1], z[0], z[1]))[:4]
    picks = [f"{i}:{j}" for i,j,_ in top]
    display_h = round(home, 3)
    modules["比分"] = {"status":"PREDICTED", "source":"HANDICAP_SP+O/U",
        "method":"让球与大小球市场推算", "selection_rule":HANDICAP_OU_SCORE_VERSION,
        "top4":picks, "top3":picks[:3],
        "probabilities":{f"{i}:{j}":round(p,6) for i,j,p in top},
        "home_expected_goals":display_h, "away_expected_goals":round(total-display_h,3),
        "estimated_total_goals":total, "dc_rho":-.08,
        "market_captured_at":row["market"]["captured_at"],
        "handicap_captured_at":row["sp_evidence"]["rqspf"]["captured_at"],
        "handicap":line, "xg_status":"UNAVAILABLE"}



# Prospective formal ranking: retain the original input for independently
# calibrated alert modules. Never modify settled or pre-launch predictions.
FUSION_LAUNCH = datetime(2026, 12, 22, 21, 37, tzinfo=BJT)
FUSION_VERSION = "ASIAN_FUSION_25_V1"
NATURAL_VERSION = "JC_SP_NATURAL_V1"

def fusion_fair(sp):
    if not isinstance(sp, list) or len(sp) != 3 or not all(type(x) in (int,float) and math.isfinite(x) and x > 1 for x in sp):
        raise ValueError("invalid SP")
    odds = [1/x for x in sp]
    return [v/sum(odds) for v in odds]

def fusion_asian(quote):
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?(?:/\d+(?:\.\d+)?)?)\s+(\d+(?:\.\d+)?)", quote.strip())
    if not m:
        raise ValueError("invalid Asian line")
    a, b = float(m[1]), float(m[3])
    sign = -1 if m[2].startswith("-") else 1
    lines = [sign*float(v) for v in m[2].lstrip("+-").split("/")]
    if not (0 < a < 10 and 0 < b < 10 and all(math.isfinite(x) and abs(x)<=8 and x*2 == int(x*2) for x in lines)):
        raise ValueError("invalid water or line")
    return a,b,lines

def fusion_fresh_age(value):
    return isinstance(value,str) and bool(re.fullmatch(r"(?:刚刚|\d{1,2}分钟前|(?:[0-9]|1[0-9]|2[0-3])小时前)",value))

def fusion_margin_dist(total, home):
    aa, bb = [math.exp(-home)], [math.exp(-(total-home))]
    for i in range(1,19):
        aa.append(aa[-1]*home/i)
        bb.append(bb[-1]*(total-home)/i)
    d = [0.0]*37
    for i,a in enumerate(aa):
        for j,b in enumerate(bb):
            d[18+i-j] += a*b
    return d

def fusion_win_share(d, lines):
    win = loss = 0.0
    for i,p in enumerate(d):
        for line in lines:
            margin = i-18-line
            if margin>0: win+=p
            elif margin<0: loss+=p
    return win/(win+loss)

def fusion_market_marginals(total, quote, handicap):
    a,b,lines = fusion_asian(quote)
    target = (1+b)/(2+a+b)
    lo,hi = .00001,total-.00001
    if not fusion_win_share(fusion_margin_dist(total,lo),lines)<=target<=fusion_win_share(fusion_margin_dist(total,hi),lines):
        raise ValueError("no feasible Asian fit")
    for _ in range(36):
        mid=(lo+hi)/2
        if fusion_win_share(fusion_margin_dist(total,mid),lines)<target:
            lo=mid
        else:
            hi=mid
    marg=fusion_margin_dist(total,(lo+hi)/2)
    wp,hp=[0.0]*3,[0.0]*3
    for i,p in enumerate(marg):
        g=i-18; h=g+handicap
        wp[0 if g>0 else 1 if g==0 else 2]+=p
        hp[0 if h>0 else 1 if h==0 else 2]+=p
    return wp,hp



def apply_formal_market_ranking(row, day, now):
    if now < FUSION_LAUNCH or locked(row, day, now):
        return
    if (not row.get("source_id") or not row.get("match_no") or
            row.get("sale_day", day) != day or
            any(row.get(k) for k in ("early_sale_preview", "handicap_conflict",
                "identity_retention", "market_retention", "supabase_verified_score")) or
            re.search("CONFLICT|PENDING", str(row.get("identity_status", "")), re.I) or
            row.get("collection_status") == "PENDING_DATA"):
        return
    try:
        pred = local(row["predicted_at"])
        if not FUSION_LAUNCH <= pred <= now or now-pred > timedelta(minutes=95):
            return
    except (KeyError, TypeError, ValueError):
        return
    prediction = row.get("prediction") or {}
    if prediction.get("status") != "PREDICTED":
        return
    modules = prediction.get("modules") or {}
    retained = row.get("module_retention") or {}
    specs = (("胜平负", "spf", ("胜","平","负")),
             ("让球", "rqspf", ("让胜","让平","让负")))
    bases = {}
    for name, key, labels in specs:
        module = modules.get(name) or {}
        if name in retained or (row.get("data_quality") or {}).get(key) is not True:
            continue
        if module.get("ranking_rule") in (FUSION_VERSION, NATURAL_VERSION):
            continue
        if not module.get("top2") or module.get("status") in ("NOT_ON_SALE", "INSUFFICIENT_DATA"):
            continue
        if name == "让球" and (type(row.get("handicap")) is not int or
                module.get("handicap") != row["handicap"]):
            continue
        evidence = (row.get("sp_evidence") or {}).get(key) or {}
        try:
            capture = local(evidence["captured_at"])
            if evidence.get("reason") not in ("PRIMARY","BACKUP") or not capture <= pred or pred-capture > timedelta(minutes=30):
                continue
            bases[name] = fusion_fair(row[key])
        except (KeyError, TypeError, ValueError):
            continue
    projected = {}
    if len(bases) == 2 and "总进球" not in retained and row["handicap"] != 0:
        try:
            market = row["market"]
            capture = local(market["captured_at"])
            quote = market["asia"]["澳门"]
            total = modules["总进球"]
            t = total["estimated_total_goals"]
            if (capture<=pred and pred-capture<=timedelta(minutes=30) and
                    fusion_fresh_age(quote.get("time")) and
                    total.get("source") in ("O/U","FotMob+O/U") and
                    total.get("market_calibration_version")=="OU-v2-two-sided-no-vig" and
                    type(t) in (int,float) and 0<t<8):
                w,h = fusion_market_marginals(t, quote["current"], row["handicap"])
                projected = {"胜平负":w,"让球":h}
        except (KeyError, TypeError, ValueError, AttributeError, ZeroDivisionError):
            pass
    for name, key, labels in specs:
        if name not in bases:
            continue
        module=modules[name]
        base=bases[name]
        # Fallback is the natural JC ranking, not a forced handicap draw.
        # No overseas quote is used for an unopened market.
        probabilities=([.75*x+.25*y for x,y in zip(base,projected[name])]
                       if name in projected else base)
        probabilities=[v/sum(probabilities) for v in probabilities]
        values={k:round(v,6) for k,v in zip(labels,probabilities)}
        ranked=sorted(labels,key=lambda k:-values[k])
        module["ranking_reference"]={k:module[k] for k in ("top1","top2","probabilities") if k in module}
        module.update(top1=ranked[0],top2=ranked[:2],probabilities=values,
                      ranking_rule=FUSION_VERSION if name in projected else NATURAL_VERSION)
        # Preserve the existing source/market-probability fields as input evidence.

def suppress_retained_paused_i1(row, day, now):
    """Do not let failed collection or an unchanged open row resurrect paused I1.

    Preserve the actual original snapshot, its event history and the prior
    risk latch. Record a prospective policy withdrawal, never a revised
    historical prediction or settlement.
    """
    if now < I1_FORMAL_PAUSE_AT or locked(row, day, now):
        return row
    warning = ((row.get("prediction") or {}).get("modules") or {}).get("冷门预警") or {}
    if warning.get("triggered") is not True or warning.get("channels") != ["I1"]:
        return row
    row = copy.deepcopy(row)
    warning = row["prediction"]["modules"]["冷门预警"]
    audit = dict(warning.get("intel_audit") or {}, formal_enabled=False,
                 observation_only=True, pause_reason="I1_FORMAL_PAUSED",
                 paused_at=now.isoformat(), prior_first_trigger_at=warning.get("first_trigger_at"),
                 prior_direction=warning.get("direction"))
    warning["intel_audit"] = audit
    group = warning.setdefault("e_group", {})
    group.setdefault("events", []).append(dict(at=now.isoformat(), active=False,
                                                candidates=[], blocked=False,
                                                reason="I1_FORMAL_PAUSED"))
    group.update(candidate=False, candidate_channels=[])
    warning.update(status="NOT_TRIGGERED", triggered=False, level="未触发",
                   channels=[], direction=None, watch_direction=None, trigger_top1=None,
                   first_trigger_at=None, reason="I1_FORMAL_PAUSED")
    warning.get("channel_evidence", {}).pop("I1", None)
    warning["evidence"] = [e for e in warning.get("evidence", [])
                           if e != "赛前情报风险信号"]
    return row


def prepare_forecast(incoming, previous, now, eligible, conflicts, archive=(), dynamic_mode=False, e_launch=None, g1_formal=True, legacy_g1_mode=False, intel_feed=None):
    """Apply forecast changes without accepting settlement data from the engine."""
    day = incoming["sale_day"]
    current = index(incoming)
    prior = (index(previous) if previous and previous["sale_day"] == day else {})
    for number, old in prior.items():
        row = current.get(number)
        if row is None:
            current[number] = old
            continue
        changed_identity = sync_engine4.key(row) != sync_engine4.key(old)
        pending_promotion = (old.get("collection_status") == "PENDING_DATA"
                             and not old.get("predicted_at")
                             and (row.get("prediction") or {}).get("status") == "PREDICTED")
        if changed_identity and not locked(old, day, now):
            from ops.engine4_live_sale import same_sale_fixture

            if same_sale_fixture(row, old, day) and not pending_promotion:
                row.update({field: old[field] for field in ("source_id", "home", "away", "kickoff")})
                row["source_url"] = old.get("source_url", row.get("source_url"))
                changed_identity = False
        if changed_identity and (locked(old, day, now) or not pending_promotion):
            conflicts.add((day, number, "fixture_identity"))
            current[number] = old
            continue
        existing_result, proposed_result = old.get("settlement"), row.get("settlement")
        if existing_result and proposed_result and any(
            existing_result.get(field) is not None and proposed_result.get(field) is not None
            and existing_result[field] != proposed_result[field] for field in RESULT_IDENTITY_FIELDS
        ):
            conflicts.add((day, number, "settlement"))
        if locked(old, day, now) or (eligible is not None and number not in eligible):
            current[number] = old
        elif eligible is None or number in eligible:
            candidates = [old, *(m for m in archive if m.get("match_no") == number)]
            if dynamic_mode and legacy_g1_mode:
                prepare_legacy_warning(row, old, day, now, g1_formal, conflicts, candidates, intel_feed)
            elif dynamic_mode:
                apply_dynamic_warning(row, old, day, now, e_launch, g1_formal)
            preserve_failed_modules(row, candidates, day, now)
            preserve_market_and_warning(row, candidates, day, now, dynamic_mode)
            apply_unified_score_top4(row, old, day, now)
            apply_handicap_ou_score_fallback(row, old, day, now)
            apply_formal_market_ranking(row, day, now)
            reuse_unchanged(row, old)
    for number, row in current.items():
        old = prior.get(number, {})
        if row is old:
            continue
        if dynamic_mode and number not in prior and not locked(row, day, now):
            if legacy_g1_mode:
                prepare_legacy_warning(row, {}, day, now, g1_formal, conflicts, tuple(m for m in archive if m.get("match_no")==number), intel_feed)
            else:
                apply_dynamic_warning(row, {}, day, now, e_launch, g1_formal)
        if number not in prior and (eligible is None or number in eligible):
            apply_unified_score_top4(row, {}, day, now)
            apply_handicap_ou_score_fallback(row, {}, day, now)
            apply_formal_market_ranking(row, day, now)
        for field in RESULT_FIELDS:
            if field in old:
                row[field] = old[field]
            else:
                row.pop(field, None)
    if dynamic_mode and e_launch and not g1_formal:
        for row in current.values():
            if not locked(row, day, now):
                apply_g1_shadow(row)
    if dynamic_mode and legacy_g1_mode:
        current = {number: suppress_retained_paused_i1(row, day, now)
                   for number, row in current.items()}
    incoming["matches"] = [current[number] for number in sorted(current)]
    return sync_engine4.reconcile_metrics(incoming)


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
                for field in (*FROZEN_FIELDS, *RESULT_FIELDS):
                    if field in old:
                        row[field] = old[field]
                    else:
                        row.pop(field, None)
            if old.get("settlement") and any(row.get(field) != old.get(field) for field in RESULT_FIELDS):
                raise ValueError(f"Verified settlement changed for {day} {number}")
    return current


def valid_fixed_htft(row, module):
    line = module.get("asian_handicap")
    if type(line) not in (int, float) or not math.isfinite(line) or abs(line) < 1.5:
        return False
    expected = ["胜-胜", "平-胜", "平-平"] if line < 0 else ["负-负", "平-负", "平-平"]
    if module.get("top3") != expected:
        return False
    market = row.get("market") or {}
    captured = module.get("asian_handicap_captured_at")
    try:
        if (market.get("source") != "qiulaile.vip/match/odds" or captured != market.get("captured_at")
                or not local(captured) <= local(row["predicted_at"]) < local(row["kickoff"])):
            return False
    except (KeyError, ValueError, TypeError):
        return False
    probs = module.get("probabilities")
    if module.get("probability_status") == "UNAVAILABLE":
        return probs is None
    return (module.get("probability_status") == "AVAILABLE" and isinstance(probs, dict)
            and set(probs) == {f"{half}-{full}" for half in "胜平负" for full in "胜平负"}
            and all(type(p) in (int, float) and 0 <= p <= 1 for p in probs.values())
            and abs(sum(probs.values()) - 1) < .002)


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
        module = (((row.get("prediction") or {}).get("modules") or {}).get("半全场") or {})
        if (module.get("selection_rule") == "ASIAN_DEEP_FIXED_V1"
                and "半全场" not in (row.get("module_retention") or {}) and not valid_fixed_htft(row, module)):
            raise ValueError(f"Invalid fixed half/full-time selection or market evidence for {number}")
        score = (row['prediction'].get('modules') or {}).get('比分') or {}
        if score.get('selection_rule') == 'WILLIAM_OU_SCORE_B_V1' and '比分' not in (row.get('module_retention') or {}):
            market = row.get('market') or {}
            audit = market.get('william_audit') or {}
            picks = score.get('top4') or []
            probs = score.get('probabilities') or {}
            if (len(picks) != 4 or len(set(picks)) != 4 or set(picks) != set(probs)
                    or not all(type(p) in (int, float) and 0 < p <= 1 for p in probs.values())
                    or audit.get('status') != 'VERIFIED'
                    or market.get('captured_at') != score.get('market_captured_at')
                    or audit.get('captured_at') != score.get('william_captured_at')
                    or not local(score['market_captured_at']) <= stamp
                    or not local(score['william_captured_at']) <= stamp):
                raise ValueError(f"Invalid William O/U score forecast for {number}")
        if score.get('selection_rule') == HANDICAP_OU_SCORE_VERSION:
            if handicap_ou_score_inputs(row, doc['sale_day'], now) is None:
                raise ValueError(f'Invalid handicap/O/U score evidence for {number}')
            picks, probs = score.get('top4') or [], score.get('probabilities') or {}
            if (len(picks) != 4 or len(set(picks)) != 4 or set(picks) != set(probs)
                    or score.get('top3') != picks[:3] or not all(0 < p <= 1 for p in probs.values())
                    or score.get('market_captured_at') != row['market']['captured_at']
                    or score.get('handicap_captured_at') != row['sp_evidence']['rqspf']['captured_at']):
                raise ValueError(f'Invalid handicap/O/U score payload for {number}')
        fresh.append(number)
    return fresh


def publish(raw_root, site_root, expected, run, repair, repair_kind="betfair"):
    now = datetime.now(BJT)
    today = now.date().isoformat()
    newest = sync_engine4.read(raw_root / "latest.json")
    day = newest["sale_day"]
    site = site_root / "data/engine4"
    prior = sync_engine4.read(site / "latest.json")
    warning_config = sync_engine4.read(site / "cold-warning-v1-1.json") or {}
    dynamic_mode = warning_config.get("dynamicRecovery") is True
    e_launch = warning_config.get("eGroupLaunchedAt") if warning_config.get("eGroupEnabled") is True else None
    g1_formal = warning_config.get("g1FormalEnabled", True) is True
    legacy_g1_mode = warning_config.get("mode") == "legacy_g1"
    # Future dates are accepted only for regular verified-sale builds.
    if not today <= day <= (now.date() + timedelta(days=2)).isoformat() or (repair and day != today) or not local(newest["generated_at"]) <= now:
        raise ValueError("Wrong sale day or future generation timestamp")
    dated_prior = sync_engine4.read(site / f"sales/{day}.json")
    keep_earlier = bool(day > today and prior and today <= prior.get("sale_day", "") < day
                        and any(not locked(row, prior["sale_day"], now) for row in prior.get("matches", [])))
    comparable = [doc for doc in (dated_prior, prior) if doc and doc.get("sale_day") == day]
    if any(sync_engine4.stamp(doc.get("generated_at")) >= sync_engine4.stamp(newest["generated_at"]) for doc in comparable):
        raise ValueError("Calculated snapshot is not newer than public main")
    names = ["latest.json", f"sales/{day}.json"]
    tomorrow = f"sales/{(now.date() + timedelta(days=1)).isoformat()}.json"
    if day == today and (raw_root / tomorrow).is_file():
        names.append(tomorrow)
    previous = {name: sync_engine4.read(site / name) for name in names}
    if day != today:
        previous["latest.json"] = dated_prior
    conflicts = set()
    archives = []
    for history_file in sorted((site / "history").glob("*.json"), reverse=True):
        if history_file.name[:8] < (now.date() - timedelta(days=2)).strftime("%Y%m%d"):
            continue
        snapshot = sync_engine4.read(history_file)
        if snapshot and snapshot.get("sale_day") == day:
            archives.extend(snapshot.get("matches", []))
    intel_feeds = {}
    with tempfile.TemporaryDirectory() as temporary:
        staged = Path(temporary)
        (staged / "sales").mkdir()
        for name in names:
            fixture_day = day if name in names[:2] else None
            baseline = previous[name]
            if name == "latest.json" and (dynamic_mode or not baseline or baseline.get("sale_day") != day):
                baseline = previous[names[1]]
            incoming = sync_engine4.read(raw_root / name)
            intel_day = incoming["sale_day"]
            if (dynamic_mode and legacy_g1_mode and now >= intel_cold.LAUNCHED_AT
                    and intel_day not in intel_feeds):
                intel_feeds[intel_day] = intel_cold.fetch_day(intel_day)
            prepared = prepare_forecast(incoming, baseline,
                                        now, set(expected) if fixture_day else None, conflicts, archives if fixture_day else (), dynamic_mode, e_launch, g1_formal, legacy_g1_mode, intel_feeds.get(intel_day))
            if name != "latest.json" or not keep_earlier:
                (staged / name).write_text(json.dumps(prepared, ensure_ascii=False), encoding="utf-8")
        sync_engine4.main(staged, site)
    docs = {name: sync_engine4.read(site / name) for name in names}
    if keep_earlier:
        # Virtual latest is the target report for validation. Never overwrite
        # an earlier active sale day simply because a later one was refreshed.
        docs["latest.json"] = json.loads(json.dumps(docs[names[1]]))
    rows = {name: verify(doc, previous[name], now) for name, doc in docs.items()}
    dated = rows[names[1]]
    latest = rows["latest.json"]
    if latest.keys() != dated.keys() or set(expected) - latest.keys():
        raise ValueError("Officially verified on-sale fixtures missing or latest and sales disagree")
    if any((latest[n].get("predicted_at"), latest[n].get("bifa")) !=
           (dated[n].get("predicted_at"), dated[n].get("bifa")) for n in latest):
        raise ValueError("Latest and sales prediction or Betfair evidence differs")
    if any((latest[n].get("prediction") or {}).get("modules",{}).get(name) !=
           (dated[n].get("prediction") or {}).get("modules",{}).get(name)
           for n in latest for name in ("胜平负","让球")):
        raise ValueError("Latest and sales market ranking differs")
    if dynamic_mode and any(((latest[n].get("prediction") or {}).get("modules") or {}).get("冷门预警") !=
                            ((dated[n].get("prediction") or {}).get("modules") or {}).get("冷门预警") for n in latest):
        raise ValueError("Latest and sales dynamic cold-warning state differs")
    if any(latest[n].get(field) != dated[n].get(field) for n in latest for field in RESULT_FIELDS):
        raise ValueError("Latest and sales settlement evidence differs")
    fresh = fresh_predictions(docs["latest.json"], previous["latest.json"], now)
    old_latest = index(previous["latest.json"]) if previous["latest.json"] and previous["latest.json"].get("sale_day") == day else {}
    rechecked = {
        n: row["collection_checked_at"] for n, row in latest.items()
        if row.get("collection_status") == "REUSED_UNCHANGED" and row.get("collection_checked_at")
        and row["collection_checked_at"] != old_latest.get(n, {}).get("collection_checked_at")
    }
    if not fresh and not rechecked:
        raise ValueError("No fresh or reverified prematch forecasts survived publication checks")
    if repair and set(fresh) - set(repair):
        raise ValueError("Forecast changed outside the targeted repair")
    verified = [n for n, row in latest.items() if (row.get("bifa") or {}).get("prematch_verified") is True and "必发" not in (row.get("module_retention") or {})]
    anti_favorite_double.lock_picks(docs, previous, set(expected), now, locked)
    seven_goal_radar.lock_picks(docs, previous, set(expected), now, locked)
    # Selection is computed in the authorized private engine checkout only.
    # A missing private adapter never fabricates or backfills a selection.
    try:
        from engine4 import goal_line_selection
    except ImportError:
        goal_line_selection = None
    if goal_line_selection is not None:
        goal_line_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import btts_selection
    except ImportError:
        btts_selection = None
    if btts_selection is not None:
        btts_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import team_goal_selection
    except ImportError:
        team_goal_selection = None
    if team_goal_selection is not None:
        team_goal_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import half_goal_selection
    except ImportError:
        half_goal_selection = None
    if half_goal_selection is not None:
        half_goal_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import full_goal_selection
    except ImportError:
        full_goal_selection = None
    if full_goal_selection is not None:
        full_goal_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import total_goal_double
    except ImportError:
        total_goal_double = None
    if total_goal_double is not None:
        total_goal_double.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)
    try:
        from engine4 import half_full_double
    except ImportError:
        half_full_double = None
    if half_full_double is not None:
        half_full_double.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)

    try:
        from engine4 import score_exclusion_selection
    except ImportError:
        score_exclusion_selection = None
    if score_exclusion_selection is not None:
        score_exclusion_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked)


    # The composite selector runs only after source module locks/withdrawals are resolved.
    # Preserve historical event journals even if the private adapter is absent.
    try:
        from engine4 import comprehensive_selection
    except ImportError:
        comprehensive_selection = None
    if comprehensive_selection is not None:
        manual = sync_engine4.read(site / "manual-cold-warnings" / f"{day}.json")
        comprehensive_selection.lock_picks(docs, previous, set(expected), datetime.now(BJT), locked, manual=manual)

    selection_model_reference.apply(docs, previous, archives)

    for name, doc in docs.items():
        sync_engine4.reconcile_metrics(doc)
        if name != "latest.json" or not keep_earlier:
            (site / name).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for fixture_day, number, issue in sorted(conflicts):
        print(f"::warning::Preserved published fixture {fixture_day} {number}: {issue} conflict")
    receipt = {
        "run_id": run, "sale_day": day, "generated_at": newest["generated_at"],
        "event": os.environ.get("GITHUB_EVENT_NAME"),
        "planned_slot": os.environ.get("ENGINE4_PLANNED_SLOT") or None,
        "forecast_origin": os.environ.get("ENGINE4_FORECAST_ORIGIN") or None,
        "fresh": {n: latest[n]["predicted_at"] for n in fresh}, "rechecked": rechecked,
        "retained_modules": {n: list(row["module_retention"]) for n, row in latest.items() if row.get("module_retention")},
        "fresh_modules": {n: [name for name, module in latest[n]["prediction"]["modules"].items()
                             if name not in (latest[n].get("module_retention") or {})
                             and (module.get("top2") or module.get("top3") or module.get("top4")
                                  or module.get("triggered") is True)] for n in fresh},
        "numbers": sorted(latest), "betfair_verified": verified,
        "betfair_recovered": sorted(set(verified) & set(repair)) if repair and repair_kind == "betfair" else [],
        "published_at": now.isoformat(), "mode": repair_kind if repair else "forecast",
        "cold_warning_mode": "legacy_g1" if legacy_g1_mode else "e_group" if e_launch and dynamic_mode else "dynamic" if dynamic_mode else "latch",
        "g1_formal_enabled": bool(e_launch and dynamic_mode and g1_formal),
        "quarantined": [{"sale_day": date, "match_no": number, "reason": issue}
                        for date, number, issue in sorted(conflicts)],
    }
    out = site_root / "diagnostics/engine4-build/latest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    if repair:
        previous_receipt = sync_engine4.read(out) or {}
        forecast = previous_receipt.get("forecast") if previous_receipt.get("mode") in {"betfair", "sp"} else previous_receipt
        if forecast and forecast.get("sale_day") == day:
            receipt["forecast"] = {key: forecast.get(key) for key in (
                "run_id", "sale_day", "generated_at", "event", "planned_slot", "forecast_origin",
                "fresh", "rechecked", "published_at",
            )}
    out.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    history = site / "history"
    history.mkdir(exist_ok=True)
    stamp = local(newest["generated_at"]).astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    archives = {names[1] if keep_earlier else "latest.json":
                history / (f"{stamp}-sales-{day}.json" if keep_earlier else f"{stamp}.json")}
    if tomorrow in docs and fresh_predictions(docs[tomorrow], previous[tomorrow], now):
        # Preserve the next sales day's first valid forecasts before it becomes today's latest.
        archives[tomorrow] = history / f"{stamp}-sales-{Path(tomorrow).name}"
    for name, archive in archives.items():
        if archive.exists():
            raise ValueError("History already contains this generation timestamp")
        shutil.copy2(site / name, archive)
    research = f"okooo_research/{day}.json"
    if (report := sync_engine4.read(raw_root / research)) and report.get("sale_day") == day:
        # This is the same published collector cache loaded by the previous sync.
        target = site / research
        target.parent.mkdir(exist_ok=True)
        shutil.copy2(raw_root / research, target)
    print(json.dumps(receipt, ensure_ascii=False))


if __name__ == "__main__":
    raw, website, expected, run, repair, *repair_kind = sys.argv[1:]
    # The public runner checks out the private source next to the website.
    sys.path.insert(0, str(Path(raw).resolve().parents[1]))
    publish(Path(raw), Path(website), json.loads(Path(expected).read_text()), run,
            json.loads(Path(repair).read_text()) if repair else [], *repair_kind)



