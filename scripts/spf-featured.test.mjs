import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confident,drawChallenge,handicapChallenge,displayChallenges,settled,warned} from '../supabase/functions/ninety-spf-featured-v1/rules.mjs';

const day='2026-12-08', t=Date.parse(day+'T10:00:00Z'), iso=new Date(t).toISOString();
const quote=(initial,current)=>({initial,current,time:'即时'});
function m(){
  return {match_no:'001',source_id:'fixture-1',home:'甲',away:'乙',handicap:-1,
    kickoff:day+'T21:30:00+08:00',predicted_at:iso,spf:[1.55,3.6,5],data_quality:{rqspf:true},
    prediction:{modules:{'胜平负':{top1:'胜',top2:['胜','平'],probabilities:{胜:.63,平:.22,负:.15}},
      '让球':{top1:'让负',top2:['让负','让平']}}},
    market:{captured_at:iso,over_under:{澳门:quote('0.88 2.5 1.02','0.97 2.5 0.93'),
      冠军:quote('1 2.5 1','1 2.5 1'),Bet365:quote('0.90 2.5 1.01','0.95 2.5 0.96')},
      asia:{澳门:quote('0.91 0.5 0.96','0.90 0.5 0.97')}}};
}
test('strict threshold and durable warning veto, without an odds floor',()=>{
  const x=m();assert.deepEqual(confident(day,x,t,'freeze').picks,['胜']);
  x.prediction.modules['胜平负'].probabilities.胜=.62;
  assert.equal(confident(day,x,t,'freeze'),null);
  x.prediction.modules['胜平负'].probabilities.胜=.63;
  x.prediction.cold_cycle_featured_excluded=true;
  assert.equal(warned(x),true);assert.equal(confident(day,x,t,'freeze'),null);
});
test('challenge A joint total-water filter and Macau exclusion',()=>{
  const x=m();assert.deepEqual(drawChallenge(day,x,t,t+1000,'freeze').picks,['平','负']);
  x.market.asia.澳门.current='0.99 0.5 0.91';
  assert.equal(drawChallenge(day,x,t,t+1000,'freeze'),null);
  x.market.asia={};x.market.over_under.Bet365.time='1天前';
  assert.equal(drawChallenge(day,x,t,t+1000,'freeze'),null);
});
test('challenge B locks official handicap identity and removes conflicts',()=>{
  const x=m(), y={sale_day:day,match_no:'001',source_id:'fixture-1',home:x.home,away:x.away,
    handicap:-1,direction:'让负',cohort:'prospective',locked_at:iso};
  const row=handicapChallenge(y,x,t,'freeze');
  assert.deepEqual(row.picks,['平','负']);assert.equal(handicapChallenge({...y,handicap:-2},x,t,'freeze'),null);
  assert.equal(displayChallenges([row,{...row,channel:'draw',picks:['负','平']}]).length,1);
  assert.equal(displayChallenges([row,{...row,channel:'draw',picks:['胜','平']}]).length,0);
});
test('settles only same fixture and verified regulation score',()=>{
  const x=m(),r=confident(day,x,t,'freeze');
  x.result_verification={status:'VERIFIED'};
  x.settlement={ft:'1:0',scope:'90min_regular_ft',verified_at:day+'T23:30:00+08:00'};
  assert.equal(settled(r,x).hit,true);
  assert.equal(settled(r,{...x,source_id:'other'}),null);
  assert.equal(settled(r,{...x,settlement:{...x.settlement,scope:'120min'}}),null);
});
