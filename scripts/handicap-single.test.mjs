import assert from 'node:assert/strict';
import test from 'node:test';
import {prediction,settlement,archiveTime} from '../supabase/functions/ninety-handicap-single-v1/rules.mjs';

const day='2026-12-06', at='2026-12-06T11:10:00Z', pub='2026-12-06T11:11:00Z';
function fixture(){
  return {match_no:'012',source_id:'fixture-12',home:'Home',away:'Away',league:'League',
    kickoff:'2026-12-07 01:00',predicted_at:at,handicap:-1,rqspf:[3.2,4,1.82],
    data_quality:{rqspf:true},sp_evidence:{rqspf:{source:'qiulaile',captured_at:at}},
    prediction:{modules:{'让球':{status:'有数据',handicap:-1,official_sp:{让负:1.82}},
      '冷门预警':{model:'HIGH_PRECISION_UPSET_V1_1',status:'TRIGGERED',triggered:true,
        channels:['A','4822','5938'],channel_evidence:{4822:{predicted_at:at},5938:{predicted_at:at}}}}}};
}
test('new parallel warnings generate one row and lock the official SP',()=>{
  const m=fixture(), r=prediction(day,m,'history/test.json',pub);
  assert.deepEqual(r.channels,['4822','5938']);
  assert.equal(r.handicap,-1);
  assert.equal(r.sp,1.82);
  assert.equal(r.match_no,'012');
  m.handicap=1;m.prediction.modules['让球'].handicap=1;
  m.prediction.modules['让球'].official_sp={让胜:3.2};
  assert.equal(prediction(day,m,'history/test.json',pub).sp,3.2);
});
test('A alone, invalid identity, stale or future SP and late snapshots produce no bet',()=>{
  const cases=[
    m=>m.prediction.modules['冷门预警'].channels=['A'],
    m=>m.identity_status='IDENTITY_CONFLICT',
    m=>m.handicap=2,
    m=>m.sp_evidence.rqspf.captured_at='2026-12-06T11:15:00Z',
    m=>m.sp_evidence.rqspf.captured_at='2026-12-05T11:09:59Z',
    m=>m.sale_end='2026-12-06T11:10:59Z',
    m=>m.kickoff='2026-12-06T11:10:30Z',
    m=>delete m.prediction.modules['让球'].official_sp,
  ];
  for(const change of cases){const m=fixture();change(m);assert.equal(prediction(day,m,'test',pub),null);}
});
test('settlement requires verified regulation time and exact fixture identity',()=>{
  const m=fixture(),row=prediction(day,m,'test',pub);
  m.kickoff='2026-12-08 01:00';
  m.settlement={ht:'0:0',ft:'1:1',scope:'90min_regular_ft',verified_at:'2026-12-07T19:30:00Z'};
  m.result_verification={status:'VERIFIED'};
  assert.deepEqual(settlement(row,m),{ht:'0:0',ft:'1:1',verified_at:'2026-12-07T19:30:00.000Z'});
  for(const patch of [{source_id:'other'},{handicap:1},{match_no:'013'},
      {settlement:{...m.settlement,ht:'2:0'}},{result_verification:{status:'PENDING'}},
      {settlement:{...m.settlement,scope:'120min'}},{settlement:{...m.settlement,ft:'bad'}}]){
    assert.equal(settlement(row,{...m,...patch}),null);
  }
  assert.equal(archiveTime('20261206T110000Z'),Date.parse('2026-12-06T11:00:00Z'));
});

test('E group uses the published warning and effective H1 veto for admission',()=>{
  const m=fixture();
  const cold=m.prediction.modules['冷门预警'];
  cold.model='E_GROUP_COLD_WARNING_V1_0';
  cold.channels=['4822','G1'];
  cold.e_group={candidate:true,veto:false,evidence:{h1:false}};
  const select=()=>prediction(day,m,'test',pub);
  assert.deepEqual(select().channels,['4822']);
  cold.e_group={candidate:true,veto:true,evidence:{h1:true}};
  assert.equal(select(),null);
  cold.e_group.evidence.h1=null;
  assert.equal(select(),null);
  cold.e_group={candidate:true,veto:false,evidence:{h1:false}};
  assert.deepEqual(select().channels,['4822']);
  cold.e_group.evidence.h1=null;
  assert.deepEqual(select().channels,['4822']);
  cold.status='NOT_TRIGGERED';
  cold.triggered=false;
  assert.equal(select(),null);
  cold.status='TRIGGERED';
  cold.triggered=true;
  cold.channels=['G1'];
  cold.channel_evidence.G1={predicted_at:at};
  assert.equal(select(),null);
});
