"""Display-only estimates from the exact pre-match prediction that created a lock.

No selection rules or eligibility thresholds are applied here. Missing/conflicting
evidence is omitted; neither a probability nor a result can change a selection.
"""
import math
from datetime import datetime, timezone, timedelta

KEYS = ("btts_selection", "team_goal_selection", "half_goal_selection",
        "full_goal_selection", "total_goal_double", "half_full_double", "score_exclusion_selection")
FIELD = "selection_model_reference"
LOCK_FIELDS = ("version", "direction", "predicted_at", "locked_at")
BJT = timezone(timedelta(hours=8))


def identity(row):
    return tuple(str(row.get(k) or "") for k in ("source_id", "match_no", "home", "away", "kickoff"))


def lock_signature(lock):
    if not isinstance(lock, dict) or any(lock.get(k) is None for k in LOCK_FIELDS):
        return None
    return tuple(lock[k] for k in LOCK_FIELDS)


def number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def valid_probability(v):
    return number(v) and 0 <= v <= 1


def stamp(s):
    try:
        v = datetime.fromisoformat(str(s))
        return v if v.tzinfo else v.replace(tzinfo=BJT)
    except (TypeError, ValueError):
        return None


def estimate(key, direction, source):
    modules = (source.get("prediction") or {}).get("modules") or {}
    total, score = modules.get("总进球") or {}, modules.get("比分") or {}
    if key == "score_exclusion_selection":
        k = {"排除1:1":1, "排除2:2":2, "排除3:3":3}.get(direction)
        h, a = (score.get(n) for n in ("home_expected_goals", "away_expected_goals"))
        rho = score.get("dc_rho", 0)
        if not (k and all(number(v) and 0 < v <= 15 for v in (h, a))
                and number(rho) and abs(rho) < 1):
            return None
        p = math.exp(-h-a) * (h*a)**k / math.factorial(k)**2
        if k == 1:
            p *= 1-rho
        return 1-p if valid_probability(p) else None
    if key == "full_goal_selection":
        p0 = (total.get("probabilities") or {}).get("0")
        return 1-p0 if direction == "全场大0.5球" and valid_probability(p0) else None
    if key == "half_full_double":
        pair = {"胜胜＋平胜": ("胜-胜", "平-胜"), "负负＋平负": ("负-负", "平-负")}.get(direction)
        probs = (modules.get("半全场") or {}).get("probabilities") or {}
        if not pair or not all(valid_probability(probs.get(k)) for k in pair):
            return None
        p = sum(probs[k] for k in pair)
        return p if valid_probability(p) else None
    h, a = [total.get(k) if total.get(k) is not None else score.get(k)
            for k in ("home_expected_goals", "away_expected_goals")]
    if not all(number(v) and v > 0 for v in (h, a)):
        return None
    if key == "btts_selection":
        return (1-math.exp(-h))*(1-math.exp(-a)) if direction == "双方均有进球" else None
    if key == "team_goal_selection":
        mu = {"主队大1.5球":h, "客队大1.5球":a}.get(direction)
        return 1-math.exp(-mu)*(1+mu) if mu is not None else None
    t = total.get("estimated_total_goals")
    if t is None:
        t = score.get("estimated_total_goals")
    if t is None:
        t = h+a
    if not number(t) or not 0 < t <= 25:
        return None
    if key == "half_goal_selection":
        return 1-math.exp(-.45*t) if direction == "上半场大0.5球" else None
    if key == "total_goal_double":
        k = {"1、2球":1, "2、3球":2, "3、4球":3}.get(direction)
        return math.exp(-t)*(t**k/math.factorial(k)+t**(k+1)/math.factorial(k+1)) if k else None
    return None


def valid_ref(ref, lock):
    return (isinstance(ref, dict) and lock_signature(lock) is not None
            and lock_signature(ref) == lock_signature(lock)
            and valid_probability(ref.get("probability")))


def preserve(doc, previous):
    """Transfer already-published references only for the same fixture and lock."""
    if not previous or doc.get("sale_day") != previous.get("sale_day"):
        return
    rows = {identity(row):row for row in previous.get("matches", [])}
    for row in doc.get("matches", []):
        old = rows.get(identity(row), {})
        refs = {}
        for key in KEYS:
            lock = row.get(key)
            for source in (old,row):
                ref = (source.get(FIELD) or {}).get(key)
                if valid_ref(ref,lock):
                    refs[key] = {k:ref[k] for k in (*LOCK_FIELDS, "probability")}
                    break
        if refs:
            row[FIELD] = refs
        else:
            row.pop(FIELD,None)


def apply(docs, previous, archives):
    """Freeze estimates for exact matching lock timestamps, never refreshed data."""
    day = docs["latest.json"]["sale_day"]
    dated = docs[f"sales/{day}.json"]
    olddocs = [d for d in previous.values() if d and d.get("sale_day") == day]
    prior = [r for doc in olddocs for r in doc.get("matches",[])]
    snapshots = {}
    for r in [*prior, *archives, *dated.get("matches",[])]:
        snapshots.setdefault((identity(r),r.get("predicted_at")),[]).append(r)
    for row in dated.get("matches",[]):
        refs = {}
        for name in KEYS:
            p = row.get(name)
            sig = lock_signature(p)
            if not sig:
                continue
            pred, lock, ko = stamp(p["predicted_at"]),stamp(p["locked_at"]),stamp(row.get("kickoff"))
            if not (pred and lock and ko and pred <= lock < ko):
                continue
            oldrefs = [(r.get(FIELD) or {}).get(name) for r in prior if identity(r)==identity(row)]
            ref = next((r for r in oldrefs if valid_ref(r,p)),None)
            if ref:
                refs[name] = {k:ref[k] for k in (*LOCK_FIELDS,"probability")}
                continue
            if row.get("settlement") or row.get("frozen") or row.get("frozen_at"):
                continue
            vals = [estimate(name,p["direction"],r)
                    for r in snapshots.get((identity(row),p["predicted_at"]),[])
                    if (r.get("prediction") or {}).get("status")=="PREDICTED" and not r.get("settlement")
                    and not r.get("frozen") and not r.get("frozen_at")]
            vals = [v for v in vals if valid_probability(v)]
            if vals and max(vals)-min(vals)<1e-9:
                refs[name] = {**{k:p[k] for k in LOCK_FIELDS},"probability":round(vals[0],6)}
        if refs:
            row[FIELD]=refs
        else:
            row.pop(FIELD,None)
    lookup={identity(r):r for r in dated.get("matches",[])}
    for row in docs["latest.json"].get("matches",[]):
        source=lookup.get(identity(row),{})
        refs={name:p for name,p in (source.get(FIELD) or {}).items() if valid_ref(p,row.get(name))}
        if refs:
            row[FIELD]=refs
        else:
            row.pop(FIELD,None)
