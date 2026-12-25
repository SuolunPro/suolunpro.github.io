import json
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from engine4_refresh_plan import BJT, future_sales, choose_future, slot_for

class FutureSaleTests(unittest.TestCase):
    def test_two_future_days_are_independent_and_preview_is_not_open(self):
        now = datetime(2026,12,25,14,50,tzinfo=BJT)
        slot = slot_for(now)
        calls=[]
        def eligible(at,day,evidence,verified_quotes,allow_early):
            calls.append(day.isoformat())
            self.assertEqual(at,now)
            self.assertTrue(allow_early)
            number='001'
            if day.day==27:
                evidence['early_numbers']=[number]
            return {str(day.day):[number,'Home'+str(day.day),'Away',day.isoformat()+' 20:00',day.isoformat()+'T19:50:00+08:00']}
        with tempfile.TemporaryDirectory() as tmp, patch('ops.engine4_live_sale.eligible', side_effect=eligible):
            root=Path(tmp); (root/'sales').mkdir()
            sales=future_sales(now,root,slot)
            self.assertEqual(calls,['2026-12-26','2026-12-27'])
            self.assertEqual(sales['2026-12-26']['open'],['001'])
            self.assertEqual(sales['2026-12-27']['open'],[])
            self.assertEqual(choose_future(sales,slot,now),'2026-12-26')
            row={'match_no':'001','predicted_at':now.isoformat(),'kickoff':'2026-12-26 20:00','prediction':{'status':'PREDICTED'}}
            (root/'sales'/'2026-12-26.json').write_text(json.dumps(dict(sale_day='2026-12-26',generated_at=now.isoformat(),matches=[row])))
            sales=future_sales(now,root,slot)
            self.assertEqual(choose_future(sales,slot,now),'2026-12-27')
            self.assertEqual(sales['2026-12-26']['missing'],[])

    def test_future_publish_preserves_earlier_live_and_history(self):
        from publish_engine4_forecast import publish
        now=datetime.now(BJT)
        day1=(now.date()+timedelta(days=1)).isoformat()
        day2=(now.date()+timedelta(days=2)).isoformat()
        def report(day, generated, team):
            return dict(sale_day=day,generated_at=generated.isoformat(),matches=[
                dict(sale_day=day,match_no='001',source_id=team,home=team,away='Away',
                     kickoff=day+' 20:00',predicted_at=generated.isoformat(),
                     prediction=dict(status='PREDICTED',modules={}))])
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); site=root/'website'/'data'/'engine4'; raw=root/'raw'
            for p in (site/'sales',raw/'sales',site/'history'):p.mkdir(parents=True)
            older=report(day1,now-timedelta(minutes=2),'Saturday')
            incoming=report(day2,now-timedelta(seconds=1),'Sunday')
            for p in (site/'latest.json',site/'sales'/f'{day1}.json'):
                p.write_text(json.dumps(older))
            historical=site/'history'/'20000101T000000Z.json';historical.write_text('{}')
            for p in (raw/'latest.json',raw/'sales'/f'{day2}.json'):
                p.write_text(json.dumps(incoming))
            publish(raw,root/'website',['001'],'test',[])
            self.assertEqual(json.loads((site/'latest.json').read_text()),older)
            self.assertEqual(json.loads((site/'sales'/f'{day1}.json').read_text()),older)
            self.assertEqual(json.loads((site/'sales'/f'{day2}.json').read_text())['matches'][0]['home'],'Sunday')
            self.assertEqual(historical.read_text(),'{}')
            self.assertEqual(json.loads((site/'sales'/'index.json').read_text())['days'],[day1,day2])
