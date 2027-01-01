const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const html=fs.readFileSync(require('path').join(__dirname,'../index.html'),'utf8');
const part=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const rules=vm.runInNewContext(part('    function sevenGoalDate(','    function liveSevenGoal(')+part('    // BEGIN COMPREHENSIVE SELECTION EVALUATORS','    // END COMPREHENSIVE SELECTION EVALUATORS')+'\n({comprehensiveActive,comprehensiveHistorySelection,comprehensiveHit,comprehensivePickValid})');
const day='2027-01-02',t0='2027-01-02T12:00:00+08:00',t1='2027-01-02T13:00:00+08:00',now=Date.parse('2027-01-03T00:00:00+08:00');
function row(){
const m={source_id:'503008437',match_no:'013',home:'伯明翰',away:'卡迪夫城',kickoff:'2027-01-02 22:00'};
m.comprehensive_selection={version:1,identity:[day,m.source_id,m.match_no,m.home,m.away,m.kickoff],events:[{seq:1,action:'PUBLISH',at:t0,predicted_at:t0,play:'胜平负双选',picks:['胜','平']}]};return m;
}
test('VIP navigation and explanation, no frontend model chooser',()=>{
assert(html.includes("['竞彩综合精选','竞彩综合精选','竞彩精选']"));
assert(html.includes("'竞彩综合精选':true"));
assert(html.includes("active==='竞彩综合精选')renderComprehensiveSelection()"));
assert(html.includes('历史评测不代表未来收益'));
});
test('one active source journal and valid replacement',()=>{
const m=row();assert.equal(rules.comprehensiveActive(m,day,now).play,'胜平负双选');
m.comprehensive_selection.events.push({seq:2,action:'WITHDRAW',at:t1,predicted_at:t1,target_seq:1,reason:'RISK_REVIEW'},{seq:3,action:'PUBLISH',at:t1,predicted_at:t1,play:'总进球双选',picks:['2','3']});
assert.equal(rules.comprehensiveActive(m,day,now).play,'总进球双选');
m.settlement={ft:'2:1',ht:'1:1',verified_at:'2027-01-03T00:00:00+08:00',scope:'90min_regular_ft'};
m.result_verification={status:'VERIFIED'};
assert.equal(rules.comprehensiveHit(m,rules.comprehensiveActive(m,day,now)),true);
});
test('withdrawal, wrong identity and quarantine suppress active direction',()=>{
const m=row();m.comprehensive_selection.events.push({seq:2,action:'WITHDRAW',at:t1,predicted_at:t1,target_seq:1,reason:'RISK_REVIEW'});
assert.equal(rules.comprehensiveActive(m,day,now),null);
const n=row();n.source_id='changed';assert.equal(rules.comprehensiveActive(n,day,now),null);
const q=row();q.comprehensive_selection.quarantined=true;assert.equal(rules.comprehensiveActive(q,day,now),null);
});
test('late or future publication rejected',()=>{
const m=row();m.comprehensive_selection.events[0].at='2027-01-02T21:50:00+08:00';assert.equal(rules.comprehensiveActive(m,day,now),null);
assert.equal(rules.comprehensiveActive(row(),day,Date.parse('2027-01-02T11:00:00+08:00')),null);
});
test('history labelled separately and strict matching',()=>{
const m=row(),d='2026-12-20';m.kickoff='2026-12-20 22:00';
const r={sale_day:d,source_id:m.source_id,match_no:m.match_no,home:m.home,away:m.away,kickoff:m.kickoff,predicted_at:'2026-12-20T12:00:00+08:00',play:'比分三选',picks:['1:1','2:1','1:2']};
const hist={kind:'HISTORICAL_EVALUATION',version:1,before:day,matches:[r]};
assert.equal(rules.comprehensiveHistorySelection(m,d,hist).play,'比分三选');
assert.equal(rules.comprehensiveHistorySelection(m,day,hist),null);
hist.matches.push({...r});assert.equal(rules.comprehensiveHistorySelection(m,d,hist),null);
});
test('actual result evaluation uses original official handicap and both half and full scores',()=>{
const m=row();m.settlement={ft:'3:1',ht:'1:0',scope:'90min_regular_ft',verified_at:'2027-01-03T00:00:00+08:00'};m.result_verification={status:'VERIFIED'};
assert.equal(rules.comprehensiveHit(m,{play:'让球单选',picks:['让负'],handicap:-2}),false);
assert.equal(rules.comprehensiveHit(m,{play:'半全场双选',picks:['胜胜','平胜']}),true);
m.result_verification.status='PENDING';assert.equal(rules.comprehensiveHit(m,{play:'胜平负双选',picks:['胜','平']}),null);
});

test('open-window stale directional advice is suppressed, closed journal is immutable',()=>{
 const m=row();m.prediction={status:'PREDICTED',modules:{'冷门预警':{status:'TRIGGERED',triggered:true,direction:'主队不胜'}}};
 assert.equal(rules.comprehensiveActive(m,day,Date.parse('2027-01-02T13:30:00+08:00')),null);
 assert.equal(rules.comprehensiveActive(m,day,now).play,'胜平负双选');
});
