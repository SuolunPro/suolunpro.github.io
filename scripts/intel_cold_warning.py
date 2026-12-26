"""Prospective, identity-verified text-intelligence supplement to cold alerts.

Only the existing authorized intelligence read projection is consumed. Text is
never written into the forecast, and no base probability is changed.
"""
import hashlib
import http.client
import json
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from urllib.request import Request, urlopen

BJT = timezone(timedelta(hours=8))
LAUNCHED_AT = datetime(2026, 12, 27, 2, 59, 5, tzinfo=BJT)
VERSION = "INTEL_COLD_COMPLEMENT_V1"
CHANNELS = frozenset(("I1", "I2"))
ENDPOINT = "https://zssourkgabcxibggwhqm.supabase.co/functions/v1/ninety-engine4-vip-intel-v1"

# These fixed predicates reproduce the exploratory replay. A paraphrased
# report adds no extra count within its side/category; severity is a boolean.
BAD = re.compile(r"缺席|缺阵|伤停|受伤|伤势|停赛|空场|重罚|实力受损|未尝胜|不胜|连败|低迷|薄弱|隐患|无心|休战|末席")
GOOD = re.compile(r"连胜|回归|复出|状态回升|状态持续回升|阵容完整|阵容保持完整|优势|压力相对较小")
UNCERTAIN_TONE = re.compile(r"存疑|或许|疑似|未定|不确定|但|而另")
INJURY = re.compile(r"伤停|伤病|受伤|伤员|伤缺|伤势|缺阵|缺席|停赛|禁赛|无法出[场战]|无法参[赛加]|不能出战|未能出战|未能参赛|无法参加|休战|未能归队|阵容受损|阵容短缺|人员短缺|人手短缺|赛季报销|未随队|提前告别赛场|阵容略显不整|球员空缺|球员短缺")
SEVERITY = re.compile(r"核心|关键|主力|主将|大将|首席|首发|队长|门将|主攻手|支柱|领袖|多[位名员人]|多人|[三四五六七八九两]名|[三四五六七八九]位|[3-9]名|严重|重创|重击|伤病潮|大面积|批量|显著|重大|多处|大受影响|巨大压力|阵容深度受限")
LIMITED = re.compile(r"仅[有剩两一三四五]|仅有|只有|整体.{0,8}(完整|稳固|稳定|齐整|坚实|完好)|压力相对较小|未出现严重|其他.{0,8}(正常出战|具备出场能力|均可参加)")
KEY_OUT = re.compile(r"(核心|关键|主力|首席|首发|队长|主将|大将|支柱).{0,15}(缺席|缺阵|受伤|伤病|停赛|无法|休战)")
UNCERTAIN = re.compile(r"存疑|成疑|不明|不确定|待定|可能无法")
ABSENT = re.compile(r"缺席|缺阵|休战|停赛|禁赛|无法出[战场]|受伤|未能出战")


def strong_risk(title):
    return bool(INJURY.search(title)
                and not (LIMITED.search(title) and not KEY_OUT.search(title))
                and SEVERITY.search(title)
                and not (UNCERTAIN.search(title) and not ABSENT.search(title)))


def hazardous_categories(items):
    return {item["category"] for item in items
            if BAD.search(item["title"]) and not GOOD.search(item["title"])
            and not UNCERTAIN_TONE.search(item["title"])}


def signal(items, favorite):
    opposite = "away" if favorite == "home" else "home"
    fav = [x for x in items if x["side"] == favorite]
    opp = [x for x in items if x["side"] == opposite]
    return (any(x["category"] in ("伤停", "阵容") and strong_risk(x["title"]) for x in fav)
            or len(hazardous_categories(fav)) > len(hazardous_categories(opp)))


def stamp(value):
    d = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if d.tzinfo is None:
        raise ValueError("missing timezone")
    return d


def league(value):
    return {"欧罗巴": "欧罗巴杯", "澳洲甲": "澳超"}.get(value, value)


def valid_payload(payload, day):
    if (not isinstance(payload, dict) or payload.get("ok") is not True
            or payload.get("sale_day") != day or payload.get("used_in_model") is not False):
        return None
    fixtures = payload.get("matches")
    if (not isinstance(fixtures, list) or len(fixtures) > 100
            or type(payload.get("match_count")) is not int or payload["match_count"] != len(fixtures)):
        return None
    by_id = {}
    seen_numbers = set()
    total = 0
    for f in fixtures:
        if not isinstance(f, dict) or not isinstance(f.get("items"), list):
            return None
        fid = str(f.get("match_id") or "")
        number = str(f.get("match_no") or "")
        if (not fid or fid in by_id or not re.fullmatch(r"[0-9]{3}", number)
                or number in seen_numbers or f.get("sale_day") != day
                or type(f.get("count")) is not int or f["count"] != len(f["items"])):
            return None
        total += f["count"]
        by_id[fid] = f
        seen_numbers.add(number)
    if type(payload.get("count")) is not int or payload["count"] != total:
        return None
    return by_id


def fetch_day(day, transport=urlopen):
    """One bounded read per sale day; no retries or access broadening."""
    try:
        request = Request(ENDPOINT + "?" + urlencode({"sale_day": day}),
                          headers={"Accept": "application/json", "Cache-Control": "no-cache",
                                   "User-Agent": "90scale-verified-intelligence/1"})
        with transport(request, timeout=8) as response:
            raw = response.read(8_000_001)
        if len(raw) > 8_000_000:
            return None
        return valid_payload(json.loads(raw), day)
    except (OSError, TypeError, ValueError, UnicodeError, http.client.HTTPException):
        return None


def historical_market_alert(old, history, row, day, at):
    """A previously published market alert must not be revived via intelligence."""
    current = (old.get("prediction") or {}).get("modules", {}).get("冷门预警") or {}
    prior_active = current.get("triggered") is True and bool(set(current.get("channels") or ()) & CHANNELS)
    for candidate in (old, *history):
        if not candidate or any(candidate.get(k) != row.get(k) for k in ("source_id", "match_no", "home", "away", "kickoff")):
            continue
        if candidate.get("sale_day", day) != day:
            continue
        try:
            if stamp(candidate["predicted_at"]) > at:
                continue
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
        prediction = candidate.get("prediction") or {}
        warning = prediction.get("modules", {}).get("冷门预警") or {}
        channels = set(warning.get("channels") or ())
        events = [e for e in (warning.get("e_group") or {}).get("events", []) if e.get("active") is True]
        if (warning.get("triggered") is True and (not channels or channels - CHANNELS)
                or any(set(e.get("candidates") or ()) - CHANNELS for e in events)
                or candidate.get("manual_cold_warning")):
            return True
        intel_history = bool(channels & CHANNELS) or any(set(e.get("candidates") or ()) & CHANNELS for e in events)
        if prediction.get("cold_cycle_featured_excluded") is True and not intel_history:
            return True
        if intel_history and not prior_active:
            # Do not reissue a previously cancelled intelligence alert.
            return True
    return False


def evaluate(row, old, history, day, at, base_status, paused_channels, feed):
    """Return an audit-only decision. The caller is the only formal publisher."""
    audit = {"version": VERSION, "qualified": False, "reason": "NOT_QUALIFIED"}
    if at < LAUNCHED_AT:
        return None
    if base_status not in ("WATCH", "NOT_TRIGGERED"):
        audit["reason"] = "EXISTING_FORMAL"
        return audit
    if paused_channels:
        audit["reason"] = "PAUSED_CHANNEL_NOT_REVIVED"
        return audit
    if historical_market_alert(old, history, row, day, at) or row.get("manual_cold_warning"):
        audit["reason"] = "PREVIOUS_FORMAL"
        return audit
    if (not row.get("source_id") or not row.get("match_no") or row.get("sale_day", day) != day
            or row.get("early_sale_preview") or row.get("identity_retention")
            or row.get("collection_status") == "PENDING_DATA"
            or re.search("CONFLICT|PENDING", str(row.get("identity_status", "")), re.I)
            or set(row.get("module_retention") or {}) & {"胜平负", "冷门预警"}):
        audit["reason"] = "UNVERIFIED_FIXTURE"
        return audit
    try:
        p = row["prediction"]
        if p["modules"]["冷门预警"].get("status") not in ("NOT_TRIGGERED", "WATCH", "TRIGGERED"):
            raise ValueError("no market assessment")
        wdl = p["modules"]["胜平负"]
        top = (wdl.get("ranking_reference") or wdl)["top1"]
        sp = row["spf"]
        evidence = row["sp_evidence"]["spf"]
        captured = stamp(evidence["captured_at"])
        if (p.get("status") != "PREDICTED" or top not in ("胜", "负")
                or (row.get("data_quality") or {}).get("spf") is not True
                or not (evidence.get("reason") in ("PRIMARY", "BACKUP")
                        or (evidence.get("reason") == "FALLBACK" and evidence.get("source") == "500"
                            and row.get("identity_status") == "VERIFIED_ODDS_FIXTURE"
                            and evidence.get("price_difference") is False))
                or not captured <= at or at - captured > timedelta(minutes=30)
                or len(sp) != 3 or not all(type(v) in (int,float) and 1 < v < 1000 for v in sp)
                or not sp[0 if top == "胜" else 2] < min(sp[1], sp[2 if top == "胜" else 0])):
            raise ValueError("invalid favorite")
        favorite = "home" if top == "胜" else "away"
        kickoff = datetime.strptime(row["kickoff"], "%Y-%m-%d %H:%M").replace(tzinfo=BJT)
    except (KeyError, TypeError, ValueError, AttributeError):
        audit["reason"] = "UNVERIFIED_FAVORITE"
        return audit
    audit["favorite"] = top
    prior = ((old.get("prediction") or {}).get("modules") or {}).get("冷门预警") or {}
    if (prior.get("triggered") is True and set(prior.get("channels") or ()) & CHANNELS
            and (prior.get("intel_audit") or {}).get("favorite") != top):
        audit["reason"] = "FAVORITE_CHANGED"
        return audit
    if feed is None:
        audit["reason"] = "INTEL_UNAVAILABLE"
        return audit
    f = feed.get(str(row["source_id"]))
    if not f:
        audit["reason"] = "NO_INTEL"
        return audit
    try:
        if (f["sale_day"] != day or str(f["match_no"]) != str(row["match_no"])
                or f["home_team"] != row["home"] or f["away_team"] != row["away"]
                or not f.get("league") or league(f["league"]) != league(row["league"])
                or stamp(f["kickoff_at"]) != kickoff or f.get("used_in_model") is not False):
            raise ValueError("fixture identity")
        items = f["items"]
        if not items:
            audit["reason"] = "NO_INTEL"
            return audit
        stamps = []
        for item in items:
            if (not isinstance(item, dict) or item.get("side") not in ("home", "away", "unknown")
                    or not all(isinstance(item.get(k), str) and item[k].strip()
                               for k in ("category", "title", "body"))):
                raise ValueError("invalid item")
            t = stamp(item["captured_at"])
            if t > at or t >= kickoff:
                audit["reason"] = "INTEL_NOT_AVAILABLE_AT_PREDICTION"
                return audit
            stamps.append(t)
    except (KeyError, TypeError, ValueError, AttributeError):
        audit["reason"] = "INTEL_IDENTITY_OR_SCHEMA"
        return audit
    audit["captured_at"] = max(stamps).isoformat()
    # Hash the evidence identity only. No raw texts or internal scores are published.
    identity = sorted({(item["side"], item["category"], item["title"], item["captured_at"]) for item in items})
    audit["evidence_sha256"] = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
    if not signal(items, favorite):
        audit["reason"] = "NO_RISK_SIGNAL"
        return audit
    audit.update(qualified=True, reason="MATCHED",
                 channel="I2" if base_status == "WATCH" else "I1",
                 direction="主队不胜" if favorite == "home" else "主队不败")
    return audit
