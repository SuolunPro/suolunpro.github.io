const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN BTTS SELECTION DISPLAY'),script.indexOf('    // END BTTS SELECTION DISPLAY'));
const date=script.slice(script.indexOf('    function sevenGoalDate('),script.indexOf('    function liveSevenGoal('));
function harness(report,manifest={version:1,kind:"HISTORICAL_EVALUATION",before:"2026-12-28",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,matchesByNumber:x=>x,DATA_BASE:"",getJson:async()=>manifest,active:"双方是否进球精选",canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
 document:{createDocumentFragment:()=>n('fragment','')},fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 vm.runInContext(app+date,c);return {c,$,text:node=>[node.textContent,...node.children.map(flatten)].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,ft){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-29 02:45',sale_end:'2026-12-28T22:00:00+08:00',
   btts_selection:{version:1,direction:'双方均有进球',predicted_at:'2026-12-28T20:00:00+08:00',locked_at:'2026-12-28T20:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'},settlement:ft?{ft,scope:'90min_regular_ft',verified_at:'2026-12-29T05:00:00+08:00'}:null};
}
test('both score evaluation, failed and pending, no SP or internal logic',()=>{
 const a=harness({sale_day:'2026-12-28',matches:[row('001','1:1'),row('002','1:3'),row('003','2:0'),row('004','0:0'),row('005',null)]});
 a.c.renderBttsSelection();assert.equal(a.$('hit-count').textContent,'2/4');assert.equal(a.$('pending').textContent,1);
 const t=a.text(a.$('matches'));for(const x of ['双方均有进球','评测成功','评测失败','等待赛果核验'])assert(t.includes(x));
 for(const x of ['SP','基本面','水位','65%','60%'])assert(!t.includes(x));
});
test('old and late locks, invalid result scope and date are rejected',()=>{
 const late=row('001','1:1');late.btts_selection.locked_at='2026-12-28T22:01:00+08:00';
 const old=row('002','2:1');old.btts_selection.locked_at='2026-12-28T19:45:00+08:00';old.btts_selection.predicted_at='2026-12-28T19:40:00+08:00';
 const extra=row('003','1:1');extra.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-28',matches:[late,old,extra]});a.c.renderBttsSelection();
 assert.equal(a.$('pool-count').textContent,'当天入选 1 场');assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 assert.equal(a.c.lockedBtts(row('004','1:1'),'2026-12-27'),null);
});

test('historical evaluation matches all 122 fixtures, 87 successful, excluded from formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/btts-selection-history-v1.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
   const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
   const a=harness(report,manifest);await a.c.renderBttsSelection();
   const count=a.$('hit-count').textContent.split('/').map(Number);
   hits+=count[0];total+=count[1];
   assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
   assert(a.text(a.$('matches')).includes('历史评测'));
 }
 assert.equal(total,122);assert.equal(hits,87);
 const a=harness({sale_day:'2026-12-28',matches:[]},manifest);await a.c.renderBttsSelection();
 assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('hit-rate-label').textContent,'当日正式命中率');
});
