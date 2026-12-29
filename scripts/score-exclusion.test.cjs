const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN SCORE EXCLUSION DISPLAY'),script.indexOf('    // END SCORE EXCLUSION DISPLAY'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
function harness(report,manifest={version:1,kind:"HISTORICAL_EVALUATION",before:"2026-12-29",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,matchesByNumber:x=>x,DATA_BASE:"",getJson:async()=>manifest,active:"比分排除精选",canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
 document:{createDocumentFragment:()=>n('fragment','')},fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 const ref=script.slice(script.indexOf("    // BEGIN SELECTION MODEL REFERENCES"),script.indexOf("    // END SELECTION MODEL REFERENCES"));
 vm.runInContext(app+date+ref,c);return {c,$,text:node=>[node.textContent,...node.children.map(flatten)].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,ft,dir='排除2:2'){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-30 02:45',sale_end:'2026-12-29T22:00:00+08:00',
   score_exclusion_selection:{version:1,direction:dir,predicted_at:'2026-12-29T21:00:00+08:00',locked_at:'2026-12-29T21:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'},settlement:ft?{ft,scope:'90min_regular_ft',verified_at:'2026-12-30T05:00:00+08:00'}:null};
}
test('single score exclusion success failure and pending',()=>{
 const a=harness({sale_day:'2026-12-29',matches:[row('001','1:1','排除1:1'),row('002','1:2','排除1:1'),row('003','2:2','排除2:2'),row('004','3:1','排除2:2'),row('005','3:3','排除3:3'),row('006','0:2','排除3:3'),row('007',null)]});
 a.c.renderScoreExclusionSelection();assert.equal(a.$('hit-count').textContent,'3/6');assert.equal(a.$('pending').textContent,1);
 const t=a.text(a.$('matches'));for(const x of ['排除1:1','排除2:2','排除3:3','评测成功','评测失败','等待赛果核验'])assert(t.includes(x));
 for(const x of ['SP','基本面','水位','65%','60%'])assert(!t.includes(x));
});
test('old and late locks, invalid result scope and date are rejected',()=>{
 const late=row('001','1:1');late.score_exclusion_selection.locked_at='2026-12-29T22:01:00+08:00';
 const old=row('002','2:1');old.score_exclusion_selection.locked_at='2026-12-28T19:45:00+08:00';old.score_exclusion_selection.predicted_at='2026-12-28T19:40:00+08:00';
 const extra=row('003','1:1');extra.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-29',matches:[late,old,extra]});a.c.renderScoreExclusionSelection();
 assert.equal(a.$('pool-count').textContent,'当天入选 1 场');assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 assert.equal(a.c.lockedScoreExclusion(row('004','1:1'),'2026-12-27'),null);
});

test('historical evaluation matches all 276 fixtures, 274 successful, excluded from formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/score-exclusion-history-v1.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
   const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
   const a=harness(report,manifest);await a.c.renderScoreExclusionSelection();
   const count=a.$('hit-count').textContent.split('/').map(Number);
   hits+=count[0];total+=count[1];
   assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
   assert(a.text(a.$('matches')).includes('历史评测'));
   const expected=manifest.matches.filter(p=>p.sale_day===day);
   assert.equal((a.text(a.$('matches')).match(/历史模型估算排除概率 /g)||[]).length,expected.length);
 }
 assert.equal(total,276);assert.equal(hits,274);
 assert.equal(new Set(manifest.matches.map(x=>x.sale_day+':'+x.match_no)).size,276);
 const a=harness({sale_day:'2026-12-29',matches:[]},manifest);await a.c.renderScoreExclusionSelection();
 assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('hit-rate-label').textContent,'当日正式命中率');
});

test('exclusion displays exact snapshot odds-like estimate with two decimals; invalid ref hidden',()=>{
 const m=row('001',null,'排除3:3'),lock=m.score_exclusion_selection;
 m.selection_model_reference={score_exclusion_selection:{...lock,probability:.992804}};
 const a=harness({sale_day:'2026-12-29',matches:[m]});a.c.renderScoreExclusionSelection();
 assert(a.text(a.$('matches')).includes('模型估算排除概率 99.28%'));
 m.selection_model_reference.score_exclusion_selection.predicted_at='wrong';
 a.c.renderScoreExclusionSelection();assert(!a.text(a.$('matches')).includes('模型估算排除概率'));
});
