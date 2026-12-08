"""E group, evaluated on the same prematch evidence as the frozen replay."""
import re

from cold_warning_dynamic import DIRECTION, SIDES, conjunction, fresh, numeric, test

VERSION = "E_GROUP_COLD_WARNING_V1_0"
FIRMS = ("澳门", "皇冠", "Bet365")


def quote_pair(quote, market_at, at, parse):
    if (not fresh(quote.get("captured_at") or market_at, at, 30, parse)
            or quote.get("retained")
            or str(quote.get("status", "")).upper() in
            {"STALE", "CONFLICT", "IDENTITY_CONFLICT", "UNAVAILABLE", "TIMEOUT"}):
        return None
    age = str(quote.get("time", ""))
    if age not in {"刚刚", "即时"}:
        units = {"秒": 1, "秒钟": 1, "分": 60, "分钟": 60, "小时": 3600, "天": 86400}
        match = re.fullmatch(r"(\d+)\s*(秒钟?|分钟?|小时|天)前", age)
        if not match or int(match[1]) * units[match[2]] >= 86400:
            return None
    return quote.get("initial"), quote.get("current")


def asian(value):
    try:
        left, line, right = value.split()
        parts = [float(part) for part in line.lstrip("+-").split("/")]
        result = (float(left), sum(parts) / len(parts) * (-1 if line.startswith("-") else 1), float(right))
        if all(map(numeric, result)) and min(result[0], result[2]) > 0:
            return result
    except (AttributeError, ValueError):
        return None


def asian_pair(quote, market_at, at, parse):
    before, after = map(asian, quote_pair(quote, market_at, at, parse) or (None, None))
    return (before, after) if before and after else (None, None)


def fair(quote, side):
    try:
        odds = [float(v) for v in re.findall(r"\d+(?:\.\d+)?", quote)] if isinstance(quote, str) else list(quote)
        if len(odds) == 3 and all(numeric(v) and v > 1 for v in odds):
            return (1 / odds[side]) / sum(1 / v for v in odds)
    except (TypeError, ValueError):
        return None


def evaluate(row, top, at, parse):
    result = dict(g1=None, h1=None, h5=None, market_at=None)
    sp = (row.get("sp_evidence") or {}).get("spf") or {}
    if (top not in SIDES or row.get("identity_retention")
            or any(flag in str(row.get("identity_status") or "").upper() for flag in ("PENDING", "CONFLICT"))
            or "CONFLICT" in str(sp.get("reason") or "").upper()
            or (row.get("data_quality") or {}).get("spf") is False
            or not fresh(sp.get("captured_at"), at, 25, parse)):
        return result
    result["ordinary_top1"] = top
    side = SIDES.index(top)
    betfair = row.get("bifa") or {}
    bf_at = betfair.get("captured_at")
    index, trades = (betfair.get(k) or [] for k in ("index_rows", "transaction_rows"))
    favorite = {}
    if (betfair.get("prematch_verified") is True and fresh(bf_at, at, 30, parse)
            and str((row.get("bifa_collection") or {}).get("status", "")).upper() not in {"STALE", "TIMEOUT", "CONFLICT"}
            and all(len(rows) == 3 and rows[0].get("team") == row["home"]
                    and "平" in str(rows[1].get("team")) and rows[2].get("team") == row["away"]
                    for rows in (index, trades))):
        favorite = index[side]
        result["betfair_at"] = bf_at
    jc = test(favorite.get("jcHotCold"), lambda v: v >= 18)
    result["jc_hot_cold"] = favorite.get("jcHotCold")
    flat_down = william_down = None
    totals = [None] * len(FIRMS)
    market = row.get("market") or {}
    market_at = market.get("captured_at")
    if fresh(market_at, at, 30, parse) and not row.get("market_retention") and market.get("requests_succeeded") != 0:
        result["market_at"] = parse(market_at).isoformat()
        macau = (market.get("asia") or {}).get("澳门") or {}
        before, after = asian_pair(macau, market_at, at, parse)
        if before and top != "平":
            water = after[side] - before[side]
            flat = abs(after[1] - before[1]) <= 1e-8
            result.update(g1=flat and water > 1e-8, macau_quote=macau)
            flat_down = flat and water < -1e-8
        william = market.get("william") or {}
        audit = market.get("william_audit") or {}
        if audit.get("status") in ("VERIFIED", None):
            william = dict(william, captured_at=audit.get("captured_at") or william.get("captured_at"))
            before, after = (fair(v, side) for v in (quote_pair(william, market_at, at, parse) or (None, None)))
            if before is not None and after is not None:
                william_down = after < before
        for i, firm in enumerate(FIRMS):
            before, after = asian_pair((market.get("over_under") or {}).get(firm) or {}, market_at, at, parse)
            if before:
                totals[i] = after[1] < before[1]
    result["h1"] = conjunction(jc, flat_down)
    two_totals = True if totals.count(True) >= 2 else False if totals.count(False) >= 2 else None
    g4 = conjunction(result["g1"], william_down, two_totals)
    result["h5"] = conjunction(jc, test(favorite.get("bfHotCold"), lambda v: v >= 20),
                               test(favorite.get("bfProfitIndex"), lambda v: v < 0),
                               None if g4 is None else not g4)
    return result


def advance(previous, baseline_active, evidence, at, top):
    """Unknown G1 breaks the streak. Unknown H1 inherits only within the current episode."""
    g1 = evidence["g1"]
    streak = previous.get("streak", 0)
    collection = previous.get("collection")
    quote = previous.get("g1_quote")
    if g1 is not True:
        streak, collection = 0, None
        if g1 is False:
            quote = None
    elif evidence["market_at"] != collection:
        streak += 1
        collection = evidence["market_at"]
        if streak >= 2 or quote:
            quote = dict(predicted_at=at, ordinary_top1=top, inputs=evidence)
    candidate = baseline_active or bool(quote)
    h1 = evidence["h1"]
    veto = candidate and (previous.get("veto", False) if h1 is None else h1)
    return dict(streak=streak, collection=collection, g1_quote=quote,
                candidate=candidate, veto=veto, evidence=evidence)


def transition(previous, baseline, evidence, at, top, launched_at):
    prior = previous.get("e_group") or {}
    state = advance(prior, baseline["triggered"], evidence, at, top)
    candidate_channels = list(baseline["channels"])
    quotes = dict(baseline.get("channel_evidence") or {})
    if state["g1_quote"]:
        candidate_channels.append("G1")
        quotes["G1"] = state["g1_quote"]
    active = state["candidate"] and not state["veto"]
    choice = baseline.get("trigger_top1") if baseline["triggered"] else (state["g1_quote"] or {}).get("ordinary_top1")
    events = list(prior.get("events") or [])
    signature = (active, candidate_channels, state["veto"])
    prior_active = prior.get("candidate", False) and not prior.get("veto", False)
    if signature != (prior_active, prior.get("candidate_channels", []), prior.get("veto", False)):
        events.append(dict(at=at, active=active, candidates=candidate_channels, blocked=state["veto"]))
    status = "TRIGGERED" if active else "NOT_TRIGGERED" if state["veto"] or baseline["status"] == "NOT_TRIGGERED" else "NOT_EVALUATED"
    return dict(model=VERSION, evaluated_at=at, status=status, triggered=active,
                level={"TRIGGERED": "高", "NOT_TRIGGERED": "未触发", "NOT_EVALUATED": "数据不足"}[status],
                channels=candidate_channels if active else [], channel_evidence=quotes if active else {},
                direction=DIRECTION.get(choice) if active else None, trigger_top1=choice if active else None,
                first_trigger_at=(previous.get("first_trigger_at") or at) if active else None,
                evidence=baseline.get("evidence", []) if active and baseline["triggered"] else [],
                e_group=dict(state, launched_at=launched_at, events=events,
                             ordinary_top1=evidence.get("ordinary_top1") or prior.get("ordinary_top1"),
                             candidate_channels=candidate_channels),
                baseline_three=baseline)


def shadow_g1(warning):
    """Publish the baseline channels after H1 while keeping the E-group audit."""
    if warning.get("model") != VERSION:
        return warning
    baseline = warning["baseline_three"]
    veto = baseline["triggered"] and warning["e_group"]["veto"]
    active = baseline["triggered"] and not veto
    status = "TRIGGERED" if active else "NOT_TRIGGERED" if veto else baseline["status"]
    return dict(warning, triggered=active, status=status,
                level={"TRIGGERED": "高", "NOT_TRIGGERED": "未触发", "NOT_EVALUATED": "数据不足"}[status],
                channels=baseline["channels"] if active else [],
                channel_evidence=baseline.get("channel_evidence", {}) if active else {},
                direction=baseline.get("direction") if active else None,
                trigger_top1=baseline.get("trigger_top1") if active else None,
                first_trigger_at=warning.get("first_trigger_at") if active else None,
                evidence=baseline.get("evidence", []) if active else [])
