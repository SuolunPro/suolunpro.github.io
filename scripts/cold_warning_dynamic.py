"""Resolve the three formal channels at the public forecast boundary."""
from datetime import timedelta
from math import isfinite

VERSION = "HIGH_PRECISION_UPSET_V1_1"
CHANNELS = ("A", "4822", "5938")
SIDES = ("胜", "平", "负")
DIRECTION = dict(zip(SIDES, ("主队不胜", "分胜负", "主队不败")))


def conjunction(*values):
    return False if False in values else None if None in values else True


def disjunction(*values):
    return True if True in values else None if None in values else False


def numeric(value):
    return type(value) in (int, float) and isfinite(value)


def test(value, condition):
    return condition(value) if numeric(value) else None


def qualified_channels(top, inputs, a):
    """Use three-valued branch logic so an unchecked OR branch cannot clear a warning."""
    gap = test(inputs.get("ordinary_gap"), lambda x: x < .20)
    handicap_gap = test(inputs.get("handicap_fair_gap"), lambda x: x < .30)
    handicap_sp = test(inputs.get("handicap_top_sp"), lambda x: x >= 1.60)
    no_retreat = False if top == "平" else inputs.get("asian_no_retreat")
    shared = conjunction(
        test(inputs.get("macau_total"), lambda x: x < 3),
        test(inputs.get("william_move"), lambda x: x < .03),
        no_retreat,
    )
    return {
        "A": a,
        "4822": disjunction(shared, conjunction(handicap_gap, gap, handicap_sp)),
        "5938": disjunction(shared, conjunction(handicap_sp, gap, no_retreat)),
    }


def fresh(value, at, minutes, parse):
    try:
        return timedelta(0) <= at - parse(value) <= timedelta(minutes=minutes)
    except (ValueError, TypeError):
        return False


def evaluate(row, current, at, parse):
    """Read the engine's current rule inputs, never inherited channel names."""
    empty = dict.fromkeys(CHANNELS)
    modules = (row.get("prediction") or {}).get("modules") or {}
    ordinary = modules.get("胜平负") or {}
    top = ordinary.get("top1")
    identity = str(row.get("identity_status") or "").upper()
    evidence = row.get("sp_evidence") or {}
    sp, rq = (evidence.get(k) or {} for k in ("spf", "rqspf"))
    quality = row.get("data_quality") or {}
    if (current.get("model") != VERSION or top not in SIDES
            or not all(row.get(k) for k in ("source_id", "home", "away"))
            or "PENDING" in identity or "CONFLICT" in identity
            or any("IDENTITY_CONFLICT" in str(e.get("reason")) for e in (sp, rq))
            or quality.get("spf") is False or not fresh(sp.get("captured_at"), at, 25, parse)):
        return empty, {}
    try:
        if parse(current.get("evaluated_at")) != at:
            return empty, {}
    except (TypeError, ValueError):
        return empty, {}

    raw = (current.get("current_rule_inputs") if current.get("locked_from_prior")
           else current.get("rule_inputs"))
    inputs = dict(raw or {}) if not raw or raw.get("ordinary_top1") == top else {}
    market = row.get("market") or {}
    market_at = market.get("captured_at")
    if (not fresh(market_at, at, 30, parse) or inputs.get("market_captured_at") != market_at
            or market.get("requests_succeeded") == 0 or row.get("market_retention")):
        for k in ("asian_no_retreat", "macau_total", "william_move"):
            inputs.pop(k, None)
    if (quality.get("rqspf") is False or row.get("handicap_conflict")
            or not fresh(rq.get("captured_at"), at, 25, parse)
            or inputs.get("handicap_sp_captured_at") != rq.get("captured_at")):
        for k in ("handicap_fair_gap", "handicap_top_sp"):
            inputs.pop(k, None)
    if inputs.get("sp_captured_at") != sp.get("captured_at"):
        inputs.pop("ordinary_gap", None)
    bifa = row.get("bifa") or {}
    shares = [x.get("bfShare") for x in bifa.get("index_rows", [])]
    volume = [x.get("bfVolume") for x in bifa.get("transaction_rows", [])]
    a = False if top == "平" else None
    if (top != "平" and bifa.get("prematch_verified") is True
            and (row.get("bifa_collection") or {}).get("status") != "STALE"
            and fresh(bifa.get("captured_at"), at, 30, parse)
            and len(shares) == len(volume) == 3
            and all(numeric(v) and 0 <= v <= 100 for v in shares)
            and abs(sum(shares) - 100) <= 1.5
            and all(numeric(v) and v >= 0 for v in volume)):
        leader = max(range(3), key=shares.__getitem__)
        a = leader != 1 and leader != SIDES.index(top)
    return qualified_channels(top, inputs, a), inputs


def transition(previous, states, at, top, inputs, capture=None):
    """Keep one active episode and append its state changes."""
    audit = previous.get("dynamic_audit") or {}
    events = list(audit.get("events") or [])
    prior_active = previous.get("triggered") is True and bool(set(previous.get("channels", [])) & set(CHANNELS))
    active = [c for c in CHANNELS if states[c] is True]
    known_clear = all(value is False for value in states.values())
    since = previous.get("first_trigger_at")
    if prior_active and not events:
        events.append(dict(event="FIRST_TRIGGER", at=since or previous.get("evaluated_at"),
                           channels=[c for c in CHANNELS if c in previous.get("channels", [])]))
    if active and not prior_active:
        events.append(dict(event="RETRIGGERED" if events else "FIRST_TRIGGER", at=at, channels=active,
                           evaluated=states, inputs=inputs, betfair_captured_at=capture))
        since = at
    elif known_clear and prior_active:
        events.append(dict(event="WITHDRAWN", at=at, channels=[], evaluated=states,
                           inputs=inputs, betfair_captured_at=capture))
    retain = prior_active and not active and not known_clear
    last_valid = audit.get("last_valid")
    if active or known_clear:
        last_valid = dict(at=at, channels=active, triggered=bool(active), evaluated=states)
    if retain and not last_valid:
        last_valid = dict(at=previous.get("evaluated_at"), channels=previous.get("channels", []), triggered=True)
    if retain:
        warning = {k: previous[k] for k in ("direction", "channels", "evidence", "channel_evidence",
                                             "first_trigger_at", "trigger_top1") if k in previous}
        warning.update(status="TRIGGERED", level="高", triggered=True, retained_from_prior=True)
    else:
        warning = dict(status="TRIGGERED" if active else "NOT_TRIGGERED" if known_clear else "NOT_EVALUATED",
                       level="高" if active else "未触发" if known_clear else "数据不足",
                       triggered=bool(active), direction=DIRECTION.get(top) if active else None,
                       channels=active, evidence=[])
        if active:
            warning.update(first_trigger_at=since or at, trigger_top1=top,
                           channel_evidence={c: dict(predicted_at=at, ordinary_top1=top,
                                                     inputs=inputs, bifa_captured_at=capture) for c in active})
    warning.update(model=VERSION, evaluated_at=at, rule_inputs=inputs,
                   checked=[c for c in CHANNELS if states[c] is not None],
                   missing=[c for c in CHANNELS if states[c] is None],
                   dynamic_audit=dict(version=1, events=events, last_valid=last_valid, channel_states=states))
    return warning
