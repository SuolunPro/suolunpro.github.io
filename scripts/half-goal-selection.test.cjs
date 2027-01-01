const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN HALF GOAL SELECTION DISPLAY'),script.indexOf('    // END HALF GOAL SELECTION DISPLAY'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
function harness(report,manifest={version:1,kind:"HISTORICAL_EVALUATION",before:"2026-12-28",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,matchesByNumber:x=>x,DATA_BASE:"",getJson:async()=>manifest,active:"半场进球精选",canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
 document:{createDocumentFragment:()=>n('fragment','')},fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 vm.runInContext(app+date,c);return {c,$,text:node=>[node.textContent,...node.children.map(flatten)].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,ft,ht='0:0'){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-30 02:45',sale_end:'2026-12-29T22:00:00+08:00',
   half_goal_selection:{version:1,direction:'上半场大0.5球',predicted_at:'2026-12-29T21:00:00+08:00',locked_at:'2026-12-29T21:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'},settlement:ft?{ft,ht,scope:'90min_regular_ft',verified_at:'2026-12-30T05:00:00+08:00'}:null};
}
test('first half goal only, success failure and pending',()=>{
 const a=harness({sale_day:'2026-12-29',matches:[row('001','2:0','1:0'),row('002','1:3','0:0'),row('003','0:2','0:1'),row('004','3:1','0:0'),row('005',null),row('006','0:1','1:0'),row('007','2:0',null)]});
 a.c.renderHalfGoalSelection();assert.equal(a.$('hit-count').textContent,'2/4');assert.equal(a.$('pending').textContent,3);
 const t=a.text(a.$('matches'));for(const x of ['上半场大0.5球','上半场大0.5球','评测成功','评测失败','等待赛果核验'])assert(t.includes(x));
 for(const x of ['SP','基本面','水位','65%','60%'])assert(!t.includes(x));
});
test('old and late locks, invalid result scope and date are rejected',()=>{
 const late=row('001','1:1');late.half_goal_selection.locked_at='2026-12-29T22:01:00+08:00';
 const old=row('002','2:1');old.half_goal_selection.locked_at='2026-12-28T19:45:00+08:00';old.half_goal_selection.predicted_at='2026-12-28T19:40:00+08:00';
 const extra=row('003','1:1');extra.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-29',matches:[late,old,extra]});a.c.renderHalfGoalSelection();
 assert.equal(a.$('pool-count').textContent,'当天入选 1 场');assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 assert.equal(a.c.lockedHalfGoal(row('004','1:1'),'2026-12-27'),null);
});

test('historical evaluation matches all 137 fixtures, 114 successful, excluded from formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/half-goal-selection-history-v1.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
   const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
   const a=harness(report,manifest);await a.c.renderHalfGoalSelection();
   const count=a.$('hit-count').textContent.split('/').map(Number);
   hits+=count[0];total+=count[1];
   assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
   assert(a.text(a.$('matches')).includes('历史评测'));
 }
 assert.equal(total,137);assert.equal(hits,114);
 const a=harness({sale_day:'2026-12-28',matches:[]},manifest);await a.c.renderHalfGoalSelection();
 assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('hit-rate-label').textContent,'当日正式命中率');
});

(()=>{
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN FULL GOAL SELECTION DISPLAY'),script.indexOf('    // END FULL GOAL SELECTION DISPLAY'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
function harness(report,manifest={version:2,kind:"HISTORICAL_EVALUATION",before:"2026-12-29",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,matchesByNumber:x=>x,DATA_BASE:"",getJson:async()=>manifest,active:"全场有球精选",canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
 document:{createDocumentFragment:()=>n('fragment','')},fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 vm.runInContext(app+date,c);return {c,$,text:node=>[node.textContent,...node.children.map(flatten)].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,ft,ht='0:0'){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-30 02:45',sale_end:'2026-12-29T22:00:00+08:00',
   full_goal_selection:{version:2,direction:'全场大0.5球',predicted_at:'2026-12-29T21:00:00+08:00',locked_at:'2026-12-29T21:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'},settlement:ft?{ft,ht,scope:'90min_regular_ft',verified_at:'2026-12-30T05:00:00+08:00'}:null};
}
test('full-time at least one goal, including without halftime data',()=>{
 const a=harness({sale_day:'2026-12-29',matches:[row('001','2:0','1:0'),row('002','1:3','0:0'),row('003','0:2','0:1'),row('004','0:0','0:0'),row('005',null),row('006','0:1','1:0'),row('007','2:0',null)]});
 a.c.renderFullGoalSelection();assert.equal(a.$('hit-count').textContent,'5/6');assert.equal(a.$('pending').textContent,1);
 const t=a.text(a.$('matches'));for(const x of ['全场大0.5球','全场大0.5球','评测成功','评测失败','等待赛果核验'])assert(t.includes(x));
 for(const x of ['SP','基本面','水位','65%','60%'])assert(!t.includes(x));
});
test('both published versions count once, including earlier-version misses',()=>{
 const prior=row('013','1:0');prior.full_goal_selection={...prior.full_goal_selection,version:1,predicted_at:'2026-12-29T15:51:00+08:00',locked_at:'2026-12-29T15:52:00+08:00'};
 const miss={...row('014','0:0'),full_goal_selection:{...prior.full_goal_selection}};
 const a=harness({sale_day:'2026-12-29',matches:[prior,miss,row('006','0:0')]});a.c.renderFullGoalSelection();
 assert.equal(a.$('hit-count').textContent,'1/3');
 assert(!a.text(a.$('matches')).includes('旧版正式记录'));
 assert.equal(prior.full_goal_selection.version,1);
});
test('actual Dec 29 published full-time goals count both 006 and 013',()=>{
 const report=JSON.parse(fs.readFileSync('data/engine4/sales/2026-12-29.json'));
 const a=harness(report);a.c.renderFullGoalSelection();
 assert.equal(a.$('hit-count').textContent,'2/2');
 assert.equal(a.$('hit-rate').textContent,'100.0%');
 // Restrict the fixture-specific assertion to that sale day; later settled days add valid rows.
 const r=require('./build-rolling-hit-rates.cjs').build('2026-12-29');
 const stats=r.dashboard_modules['全场有球精选'];
 assert.equal(stats.verified_hit,2);assert.equal(stats.verified_total,2);
 assert.deepEqual(r.full_goal_previous_version,{hit:1,total:1});
 assert.equal(stats.hit,stats.historical_hit+stats.verified_hit);
 assert.equal(stats.total,stats.historical_total+stats.verified_total);
});
test('old and late locks, invalid result scope and date are rejected',()=>{
 const late=row('001','1:1');late.full_goal_selection.locked_at='2026-12-29T22:01:00+08:00';
 const old=row('002','2:1');old.full_goal_selection.locked_at='2026-12-29T15:40:00+08:00';old.full_goal_selection.predicted_at='2026-12-29T15:39:00+08:00';
 const extra=row('003','1:1');extra.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-29',matches:[late,old,extra]});a.c.renderFullGoalSelection();
 assert.equal(a.$('pool-count').textContent,'当天入选 1 场');assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 assert.equal(a.c.lockedFullGoal(row('004','1:1'),'2026-12-27'),null);
});

test('full-time goal historical evaluation matches all 188 fixtures, 182 successful, excluded from formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/full-goal-selection-history-v2.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
   const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
   const a=harness(report,manifest);await a.c.renderFullGoalSelection();
   const count=a.$('hit-count').textContent.split('/').map(Number);
   hits+=count[0];total+=count[1];
   assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
   assert(a.text(a.$('matches')).includes('历史评测'));
 }
 assert.equal(total,188);assert.equal(hits,182);
 const a=harness({sale_day:'2026-12-29',matches:[]},manifest);await a.c.renderFullGoalSelection();
 assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('hit-rate-label').textContent,'当日正式命中率');
});

})();

;(()=>{
  const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
  const h=fs.readFileSync('index.html','utf8');
  const s=h.slice(h.indexOf('    // BEGIN SELECTION MODEL REFERENCES'),h.indexOf('    // END SELECTION MODEL REFERENCES'));
  const c=vm.createContext({el:(tag,cls,text)=>({tag,cls,text}),sevenGoalDate:x=>Date.parse(String(x).replace(' ','T')+(String(x).includes('+')||String(x).endsWith('Z')?'':'+08:00'))});vm.runInContext(s,c);
  test('locked model probability is neutral, matching and not a historical backfill',()=>{
    const p={version:2,direction:'全场大0.5球',predicted_at:'2026-12-29T21:00:00+08:00',locked_at:'2026-12-29T21:01:00+08:00'};
    const row={match:{full_goal_selection:p,selection_model_reference:{full_goal_selection:{...p,probability:.9756}}},historical:false};
    let lines=[];const node={append:x=>lines.push(x)};
    c.appendSelectionModelProbability(node,row,'full_goal_selection');
    assert.equal(lines[0].text,'模型估算概率 97.6%');
    lines=[];c.appendSelectionModelProbability(node,{...row,historical:true},'full_goal_selection');assert.equal(lines.length,0);
    const historical={historical:true,direction:p.direction,match:{...row.match,predicted_at:p.predicted_at,kickoff:'2026-12-30 04:00'},historicalModelReference:{direction:p.direction,predicted_at:p.predicted_at,probability:.9756}};
    c.appendSelectionModelProbability(node,historical,'full_goal_selection');assert.equal(lines[0].text,'历史模型估算概率 97.6%');lines=[];
    row.match.selection_model_reference.full_goal_selection.predicted_at='wrong';c.appendSelectionModelProbability(node,row,'full_goal_selection');assert.equal(lines.length,0);
    const data={sale_day:'2026-12-29',matches:[{source_id:'123',match_no:'013',home:'A',away:'B',kickoff:'2026-12-30 04:00',full_goal_selection:p}]};
    const manifest={sale_day:data.sale_day,matches:[{...data.matches[0],selection_model_reference:{full_goal_selection:{...p,probability:.9756}}}]};
    c.mergeSelectionReferenceBootstrap(data,manifest);
    assert.equal(data.matches[0].selection_model_reference.full_goal_selection.probability,.9756);
    delete data.matches[0].selection_model_reference;manifest.matches[0].home='WRONG';c.mergeSelectionReferenceBootstrap(data,manifest);assert(!data.matches[0].selection_model_reference);
  });
})();
