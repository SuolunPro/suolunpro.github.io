"""Public merge guard for already published comprehensive-selection journals."""
from datetime import datetime, time, timedelta, timezone
import copy
BJT=timezone(timedelta(hours=8))
START=datetime(2027,1,2,tzinfo=BJT)
KEY="comprehensive_selection"
def ts(s):
    try:
        t=datetime.fromisoformat(s)
        return t if t.tzinfo else t.replace(tzinfo=BJT)
    except (TypeError,ValueError):return None

def identity(m,day):
    return [day,*[str(m.get(k) or "") for k in ("source_id","match_no","home","away","kickoff")]]

def cutoff(m,day):
    try:
        d=datetime.fromisoformat(day).date();ko=ts(m["kickoff"])
        return min([datetime.combine(d,time(22 if d.weekday()<5 else 23),BJT),ko-timedelta(minutes=10)]+[ts(m[k]) for k in ("sale_end","sale_end_at","stop_sale_at") if m.get(k)])
    except (ValueError,TypeError,KeyError):return None

def valid_pick(e):
    k,p,l=e.get("play"),e.get("picks"),e.get("handicap")
    if not isinstance(p,list) or not all(isinstance(x,str) for x in p) or len(p)!=len(set(p)):return False
    if k=="让球单选": return type(l) is int and l in (-2,-1,1) and p==(["让胜"] if l==1 else ["让负"])
    if k=="胜平负双选":return l is None and len(p)==2 and "平" in p and all(x in ("胜","平","负") for x in p)
    if k=="让球双选":return type(l) is int and l!=0 and len(p)==2 and all(x in ("让胜","让平","让负") for x in p)
    if k=="总进球双选":return l is None and p in (["1","2"],["2","3"],["3","4"])
    if k=="半全场双选":return l is None and p in (["胜胜","平胜"],["负负","平负"])
    if k=="比分三选":return l is None and p in (["1:1","2:1","1:2"],["0:1","1:0","1:1"])
    return False

def valid(m,p,day):
    if not isinstance(p,dict) or p.get("version")!=1 or p.get("identity")!=identity(m,day):return False
    end=cutoff(m,day);events=p.get("events")
    if not end or not isinstance(events,list) or not events or len(events)>64:return False
    active=None;last=None;last_pred=None;revoked=set()
    for i,e in enumerate(events,1):
        if not isinstance(e,dict) or e.get("seq")!=i:return False
        t=ts(e.get("at"));pred=ts(e.get("predicted_at"))
        if not t or not pred or not START<=pred<=t<end or t.astimezone(BJT).date().isoformat()!=day or last and t<last or last_pred and pred<last_pred:return False
        if e.get("action")=="PUBLISH":
            if active or not valid_pick(e):return False
            token=(e["play"],tuple(e["picks"]),e.get("handicap"))
            if token in revoked:return False
            active=(i,token)
        elif e.get("action")=="WITHDRAW":
            if not active or e.get("target_seq")!=active[0] or e.get("reason") not in ("RISK_REVIEW","SOURCE_REVIEW"):return False
            revoked.add(active[1]);active=None
        else:return False
        last,last_pred=t,pred
    return True

def retain(doc,existing):
    """The published prefix is immutable. A conflict preserves it but hides active advice."""
    if not isinstance(doc,dict):return
    day=doc.get("sale_day")
    if not day:return
    prior={tuple(identity(m,day)):m.get(KEY) for m in (existing or {}).get("matches",[]) } if isinstance(existing,dict) and existing.get("sale_day")==day else {}
    for m in doc.get("matches",[]):
        old=prior.get(tuple(identity(m,day))); new=m.get(KEY)
        ov,nv=valid(m,old,day),valid(m,new,day)
        if ov and nv:
            if old["events"]==new["events"][:len(old["events"])]:
                chosen=new
            elif new["events"]==old["events"][:len(new["events"])]:
                chosen=old
            else:
                chosen={**old,"quarantined":True}
            if old.get("quarantined") or new.get("quarantined"):chosen={**chosen,"quarantined":True}
        elif ov:chosen=old
        elif nv:chosen=new
        else:
            m.pop(KEY,None);continue
        m[KEY]=copy.deepcopy(chosen)
