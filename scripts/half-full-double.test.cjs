const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN HALF FULL DOUBLE DISPLAY'),script.indexOf('    // END HALF FULL DOUBLE DISPLAY'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
function harness(report,manifest={version:1,kind:"HISTORICAL_EVALUATION",before:"2026-12-29",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,matchesByNumber:x=>x,DATA_BASE:"",getJson:async()=>manifest,active:"半全场双选",canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
 document:{createDocumentFragment:()=>n('fragment','')},fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 vm.runInContext(app+date,c);return {c,$,text:node=>[node.textContent,...node.children.map(flatten)].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,ft,ht='0:0',dir='胜胜＋平胜'){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-30 02:45',sale_end:'2026-12-29T22:00:00+08:00',
   half_full_double:{version:1,direction:dir,predicted_at:'2026-12-29T21:00:00+08:00',locked_at:'2026-12-29T21:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'},settlement:ft?{ft,ht,scope:'90min_regular_ft',verified_at:'2026-12-30T05:00:00+08:00'}:null};
}
test('half-time and full-time double, success failure and pending',()=>{
 const a=harness({sale_day:'2026-12-29',matches:[row('001','2:0','1:0'),row('002','2:1','0:0'),row('003','2:1','0:1'),row('004','0:2','0:1','负负＋平负'),row('005','1:2','0:0','负负＋平负'),row('006','1:2','1:0','负负＋平负'),row('007',null),row('008','0:2','1:0')]});
 a.c.renderHalfFullDoubleSelection();assert.equal(a.$('hit-count').textContent,'4/6');assert.equal(a.$('pending').textContent,2);
 const t=a.text(a.$('matches'));for(const x of ['胜胜＋平胜','负负＋平负','评测成功','评测失败','等待赛果核验'])assert(t.includes(x));
 for(const x of ['SP','基本面','水位','65%','60%'])assert(!t.includes(x));
});
test('old and late locks, invalid result scope and date are rejected',()=>{
 const late=row('001','1:1');late.half_full_double.locked_at='2026-12-29T22:01:00+08:00';
 const old=row('002','2:1');old.half_full_double.locked_at='2026-12-28T19:45:00+08:00';old.half_full_double.predicted_at='2026-12-28T19:40:00+08:00';
 const extra=row('003','1:1');extra.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-29',matches:[late,old,extra]});a.c.renderHalfFullDoubleSelection();
 assert.equal(a.$('pool-count').textContent,'当天入选 1 场');assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 assert.equal(a.c.lockedHalfFullDouble(row('004','1:1'),'2026-12-27'),null);
});

test('withdrawn rows never appear as active selections, original evaluations remain',()=>{
 const pending=row('001',null);pending.home='HiddenFixture';pending.half_full_double.withdrawn_at='2026-12-29T21:15:00+08:00';pending.half_full_double.withdrawal_reason='FORMAL_COLD_WARNING';
 const done=row('002','2:0','1:0');done.home='HiddenVerified';done.half_full_double.withdrawn_at='2026-12-29T21:15:00+08:00';done.half_full_double.withdrawal_reason='FORMAL_COLD_WARNING';
 const normal=row('003','1:1');normal.home='ShownFixture';
 const invalid=row('004',null);invalid.home='LateWithdrawal';invalid.half_full_double.withdrawn_at='2026-12-29T22:15:00+08:00';invalid.half_full_double.withdrawal_reason='FORMAL_COLD_WARNING';
 const reviewed=row('013','1:2','0:1');Object.assign(reviewed,{home:'伯明翰',away:'卡迪夫城',source_id:'503008437',kickoff:'2026-12-30 04:00'});
 reviewed.half_full_double.predicted_at='2026-12-29T03:25:35.414934+00:00';reviewed.half_full_double.locked_at='2026-12-29T11:29:09.701058+08:00';
 const a=harness({sale_day:'2026-12-29',matches:[pending,done,normal,invalid,reviewed]});a.c.renderHalfFullDoubleSelection();
 assert.equal(a.$('hit-count').textContent,'0/1');assert.equal(a.$('pending').textContent,1);assert.equal(a.$('pool-count').textContent,'当天有效 2 场');
 assert.equal(a.$('hit-rate-label').textContent,'当前列表命中率');assert.match(a.$('fixture-explanation').textContent,/包含赛后审核调整，不代表全部原始赛前发布战绩/);
 const visible=a.text(a.$('matches'));assert(visible.includes('ShownFixture'));assert(visible.includes('LateWithdrawal'));
 for(const v of ['HiddenFixture','HiddenVerified','伯明翰','冷门预警','撤回'])assert(!visible.includes(v));
 assert(a.c.lockedHalfFullDouble(reviewed,'2026-12-29').withdrawn);
 reviewed.source_id='503008438';assert(!a.c.lockedHalfFullDouble(reviewed,'2026-12-29').withdrawn);
});

test('historical evaluation matches all 52 fixtures, 40 successful, excluded from formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/half-full-double-history-v1.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
   const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
   const a=harness(report,manifest);await a.c.renderHalfFullDoubleSelection();
   const count=a.$('hit-count').textContent.split('/').map(Number);
   hits+=count[0];total+=count[1];
   assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
   assert(a.text(a.$('matches')).includes('历史评测'));
 }
 assert.equal(total,52);assert.equal(hits,40);
 assert.equal(new Set(manifest.matches.map(x=>x.sale_day+':'+x.match_no)).size,52);
 const a=harness({sale_day:'2026-12-29',matches:[]},manifest);await a.c.renderHalfFullDoubleSelection();
 assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('hit-rate-label').textContent,'当日正式命中率');
});
