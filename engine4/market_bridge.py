"""Strict prematch bridge for the legacy Okooo Betfair research collector.

Never identify a fixture by lottery number alone: Okooo listings can contain
duplicates, and numbers repeat across dates. Historical downloads are NOT
retroactive prematch evidence.
"""
import json
import re
from datetime import datetime, timezone, timedelta
from pathlib import Path

def norm(name):
    value=re.sub(r"[\s·•.（）()\-]","",str(name or "")).lower()
    # Explicit, reviewed names only; generic fuzzy similarity risks cross-match.
    aliases={'町田泽维亚':'町田泽维', '维迪斯':'维特斯',
             '阿德莱德':'阿德莱德联', '珀斯':'珀斯光荣','纽喷气机':'纽卡斯托','紐卡斯托':'纽卡斯托',
             '莱红牛':'莱比锡','莱比锡红牛':'莱比锡',
             '托特纳姆热刺':'热刺','尤文':'尤文图斯',
             '弗洛西诺尼':'弗洛西诺内','弗洛西诺':'弗洛西诺内','沙尔克04':'沙尔克',
             '鹿斯巴达':'鹿特丹斯巴达','帕梅拉斯':'帕尔梅拉斯',
             '拉普大学':'拉普拉塔大学生',
             '埃尔沃斯贝格':'埃沃斯堡','拉科鲁尼亚':'拉科',
             '马姆洛迪':'马梅洛迪日落','马梅洛迪夕阳':'马梅洛迪日落',
             '桑坦德':'桑坦德竞技',
             '诺丁汉':'诺丁汉森林','不莱梅':'不来梅','卡沙比亚':'卡萨皮亚',
             '拉查布里府':'叻武里','伊普斯':'伊普斯维奇'}
    return aliases.get(value,value)

# Reviewed cross-provider fixture bindings: source match detail independently confirms
# the full local kickoff and both teams. Never authorize an alias by race number alone.
OKOOO_FIXTURE_BINDINGS = {
    ("001", "2026-12-17T20:00:00+00:00", "贝红星", "特拉布宗"): ("1347691", "贝尔格莱德红星", "特拉布宗"),
    ("002", "2026-12-17T20:00:00+00:00", "特温特", "阿拉木图"): ("1347689", "特温特", "阿拉木图凯拉特"),
    ("008", "2026-12-17T20:00:00+00:00", "阿贾克斯", "赫塔菲"): ("1347683", "阿贾克斯", "赫塔费"),
}

BJT = timezone(timedelta(hours=8))

def fixture_binding(match, kickoff):
    return OKOOO_FIXTURE_BINDINGS.get((str(match.get("match_no")), kickoff.isoformat(),
                                     norm(match.get("home")), norm(match.get("away"))))

VERIFIED_OKOOO_ALIASES = {"贝红星":"贝尔格莱德红星", "阿拉木图":"阿拉木图凯拉特", "赫塔菲":"赫塔费"}

def market_team_name(name, kickoff_verified=False):
    n = norm(name)
    return VERIFIED_OKOOO_ALIASES.get(n,n) if kickoff_verified else n

def visible_detail_text(html):
    from html import unescape
    text = re.sub(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>"," ",html,flags=re.I|re.S)
    return unescape(re.sub(r"<[^>]+>"," ",text))

def extract_detail_kickoff(body):
    """Verify exact Beijing kickoff in the event header, never the stats/history tables."""
    head = re.split(r"必发成交数据|积分大势|赛前积分榜|交战历史", str(body or ""), maxsplit=1)[0]
    # Details publish the date immediately followed by the time, often on a new line.
    stamps = set()
    for hit in re.finditer(r"(?<![0-9])((?:20)?[0-9]{2}-[0-9]{2}-[0-9]{2})\s+([0-9]{2}[:：][0-9]{2})(?![0-9])", head):
        day, hhmm = hit.groups()
        if len(day) == 8:
            day = "20" + day
        try:
            stamps.add(datetime.fromisoformat(day + "T" + hhmm.replace("：", ":")).replace(tzinfo=BJT).astimezone(timezone.utc))
        except ValueError:
            return None
    return next(iter(stamps)).isoformat() if len(stamps) == 1 else None

def verified_detail_kickoff(body, expected):
    stamp = extract_detail_kickoff(body)
    return stamp if stamp == expected.isoformat() else None

def load(sale_day, root="data/engine4/okooo_research"):
    p=Path(root)/(sale_day+".json")
    try:
        doc=json.loads(p.read_text(encoding="utf-8"))
        if doc.get("sale_day")!=sale_day:return []
        return doc.get("records",[])
    except (OSError,ValueError,TypeError):
        return []

def attach(match, records):
    """Return verified, frozen-prematch market evidence or None."""
    kickoff_text=str(match.get("kickoff") or "").replace(" ","T")
    try:
        dt=datetime.fromisoformat(kickoff_text)
        if dt.tzinfo is None:
            dt=dt.replace(tzinfo=timezone.utc) if match.get("kickoff_is_utc") else dt.replace(tzinfo=__import__("datetime").timezone(__import__("datetime").timedelta(hours=8)))
        kickoff=dt.astimezone(timezone.utc)
    except (ValueError, TypeError):
        return None
    binding=fixture_binding(match, kickoff)
    choices=[]
    for rec in records:
        if rec.get("match_no")!=match.get("match_no") or rec.get("status")!="parsed_unverified":
            continue
        if binding and str(rec.get("okooo_id")) != binding[0]:
            continue
        if ("source_fixture_kickoff" in rec or kickoff >= datetime(2026,12,18,16,tzinfo=timezone.utc)) and rec.get("source_fixture_kickoff") != kickoff.isoformat():
            continue
        if not rec.get("source_timestamp_verified"):
            continue
        stamp=rec.get("source_captured_at")
        if not stamp:continue
        try:
            at=datetime.fromisoformat(stamp.replace("Z","+00:00"))
            if at.tzinfo is None or at.astimezone(timezone.utc)>=kickoff:continue
        except (ValueError, TypeError):continue
        date_verified=rec.get("source_fixture_kickoff") == kickoff.isoformat()
        team=lambda name:market_team_name(name,date_verified)
        tx=rec.get("transaction_rows") or []
        idx=rec.get("index_rows") or []
        if len(tx)!=3 or len(idx)!=3:continue
        if team(tx[0].get("team"))!=team(binding[1] if binding else match.get("home")):continue
        if team(tx[2].get("team"))!=team(binding[2] if binding else match.get("away")):continue
        if team(idx[0].get("team"))!=team(binding[1] if binding else match.get("home")):continue
        if team(idx[2].get("team"))!=team(binding[2] if binding else match.get("away")):continue
        choices.append((at,rec))
    if len({x[1].get("okooo_id") for x in choices})>1:return None
    if not choices:return None
    at,rec=max(choices,key=lambda x:x[0])
    return {"source":"澳客必发交易所","source_url":rec.get("source_url"),"okooo_id":rec.get("okooo_id"),
            "captured_at":at.isoformat(),"transaction_rows":rec["transaction_rows"],
            "index_rows":rec["index_rows"],"exchange_scale":rec.get("exchange_scale"),"prematch_verified":True}

