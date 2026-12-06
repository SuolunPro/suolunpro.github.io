"""Build private insert payload and audit from v1.1 bundle and a local public archive."""
import argparse
import csv
import hashlib
import importlib
import io
import json
import sys
import zipfile
from collections import Counter
from datetime import timedelta
from pathlib import Path

def csv_zip(z, name):
    return list(csv.DictReader(io.StringIO(z.read(name).decode('utf-8-sig'))))

def main(bundle, archive, v1_code, output):
    sys.path.insert(0, str(v1_code))
    replay = importlib.import_module('replay')
    tz, stamp = replay.stamp('2026-12-06').tzinfo, replay.stamp
    start = stamp('2026-12-06T11:00:00Z')
    channels = ('4822','5938')
    with zipfile.ZipFile(bundle) as z:
        base = [r for r in csv_zip(z,'results/detail.csv') if r['policy']=='B' and r['picks']]
        with zipfile.ZipFile(io.BytesIO(z.read('90Scale_Challenge_Direction_v1_Reproducible.zip'))) as nested:
            evidence = {(r['day'],r['no'],r['channel']):r for r in csv_zip(nested,'results/match_detail.csv')
                        if r['group']=='F'}
    cache,selected,audit = {},{},[]
    def read(path):
        if path not in cache:
            raw=(archive/path).read_bytes()
            cache[path]=json.loads(raw),hashlib.sha256(raw).hexdigest()
        return cache[path]
    def add(day, m, source, alerts, historical_cutoff):
        at,kickoff=stamp(m.get('predicted_at')),stamp(m.get('kickoff'))
        close=min(x for x in (kickoff,stamp(m.get('sale_end')),historical_cutoff) if x)
        node=(m.get('prediction') or {}).get('modules',{}).get('让球') or {}
        prices,note=replay.quotes(m,'让球',node,at)
        h=m.get('handicap')
        if (not at or not kickoff or not at<kickoff or at>close or not prices or h not in (-1,1)
                or node.get('handicap')!=h or m.get('handicap_conflict') or not m.get('source_id')
                or any(x in str(m.get('identity_status','')).upper() for x in ('PENDING','CONFLICT'))):
            return False
        key=(day,str(m['match_no']))
        doc,digest=read(source)
        pub=stamp(doc.get('generated_at'))
        if source.startswith('history/') and not (pub and at<=pub<kickoff and pub<=close):
            return False
        row=dict(sale_day=day,match_no=key[1],source_id=str(m['source_id']),home=m['home'],away=m['away'],
                 league=m.get('league'),kickoff=kickoff.isoformat(),locked_at=at.isoformat(),handicap=h,
                 sp=prices[2 if h==-1 else 0],cohort='historical',channels=alerts,
                 evidence=dict(snapshot=source,sha256=digest,quote=m.get('sp_evidence',{}).get('rqspf'),
                               quote_quality=note,published_at=doc.get('generated_at'),
                               warning=alerts))
        old=selected.get(key)
        if not old or (at,source)<(stamp(old['locked_at']),old['evidence']['snapshot']):
            selected[key]=row
        return True
    for row in base:
        day,no=row['day'],row['no']
        ev=evidence[day,no,row['route']]
        doc,_=read(ev['snapshot'])
        matches=[m for m in doc['matches'] if str(m['match_no'])==no]
        assert len(matches)==1 and (matches[0]['home'],matches[0]['away'],str(matches[0]['source_id']))==(
            row['home'],row['away'],row['source_id'])
        assert add(day,matches[0],ev['snapshot'],[c for c in channels if c in ev['known_channels'].split('|')],None)
        assert selected[day,no]['sp']==float(row['prices'])
    for day in ('2026-12-05','2026-12-06'):
        final,_=read('sales/'+day+'.json')
        identities={str(m['match_no']):(str(m['source_id']),m['home'],m['away'],stamp(m['kickoff'])) for m in final['matches']}
        paths=['sales/'+day+'.json']+[f'history/{p.name}' for p in sorted((archive/'history').glob('2026120[456]T*.json'))]
        for path in paths:
            doc,_=read(path)
            if doc.get('sale_day')!=day:
                continue
            numbers=Counter(str(m['match_no']) for m in doc['matches'])
            for m in doc['matches']:
                num=str(m['match_no'])
                proof=(str(m['source_id']),m['home'],m['away'],stamp(m['kickoff']))
                if identities.get(num)!=proof or numbers[num]!=1:
                    continue
                at=stamp(m.get('predicted_at'))
                if not at or at>=start:
                    continue
                pred=m.get('prediction') or {}
                if pred.get('status')!='PREDICTED':
                    continue
                mods=pred.get('modules') or {}
                ordinary=mods.get('胜平负') or {}
                p=ordinary.get('probabilities') or {}
                top=ordinary.get('top1')
                if top not in replay.SIDES or set(p)!=set(replay.SIDES) or not replay.quotes(m,'胜平负',ordinary,at)[0]:
                    continue
                warning=replay.evaluate(m,top,p,{},archived=True)
                active=[c for c in channels if c in warning['channels']]
                published=mods.get('冷门预警') or {}
                if published.get('model')=='HIGH_PRECISION_UPSET_V1_1':
                    for c in channels:
                        t=stamp((published.get('channel_evidence') or {}).get(c,{}).get('predicted_at'))
                        if c in (published.get('channels') or []) and t and t<=at and c not in active:
                            active.append(c)
                if active:
                    accepted=add(day,m,path,active,min(start,stamp(day).replace(hour=23)))
                    audit.append(dict(day=day,no=num,snapshot=path,accepted=accepted))
    for (day,no),row in selected.items():
        doc,_=read('sales/'+day+'.json')
        matches=[m for m in doc['matches'] if str(m['match_no'])==no and str(m['source_id'])==row['source_id']
                 and (m['home'],m['away'])==(row['home'],row['away'])]
        if len(matches)!=1:
            continue
        m=matches[0]
        result=m.get('settlement') or {}
        t=stamp(result.get('verified_at'))
        if (m.get('result_verification',{}).get('status')=='VERIFIED' and result.get('scope')=='90min_regular_ft'
                and t and t>max(stamp(row['kickoff']),stamp(m['kickoff']))):
            row.update(ft=result['ft'],verified_at=t.isoformat())
    for row in base:
        new=selected[row['day'],row['no']]
        assert 'ft' in new, row
        h,a=map(int,new['ft'].split(':'))
        assert int(h<=a if new['handicap']==-1 else h>=a)==int(row['hit']), row
    output.write_text(json.dumps(list(selected.values()),ensure_ascii=False))
    output.with_suffix('.audit.json').write_text(json.dumps(audit,ensure_ascii=False))
    for day in sorted({key[0] for key in selected}):
        rows=[r for r in selected.values() if r['sale_day']==day]
        print(day,len(rows),sum('ft' in r for r in rows),sum(
            (lambda h,a:h<=a if r['handicap']==-1 else h>=a)(*map(int,r['ft'].split(':')))
            for r in rows if 'ft' in r))

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    for name in ('bundle','archive','v1_code','output'):
        cli.add_argument(name,type=Path)
    args=cli.parse_args()
    main(args.bundle,args.archive,args.v1_code,args.output)
