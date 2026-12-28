const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN GOAL LINE SELECTION DISPLAY'),script.indexOf('    async function renderRadar(){'));
function harness(report,manifest={version:1,kind:"HISTORICAL_EVALUATION",before:"2026-12-28",matches:[]}){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,label:x=>x,active:'大小球精选',matchesByNumber:x=>x,
   DATA_BASE:'',getJson:async()=>manifest,canSeePickTab:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},document:{createDocumentFragment:()=>n('fragment','')},
   fixture:(card,m)=>card.append(n('header','',m.home+' vs '+m.away))});
 vm.runInContext(app,c);return {c,$,text:n=>[n.textContent,...n.children.flatMap(k=>flatten(k))].join(' ')};
 function flatten(n){return [n.textContent,...n.children.map(flatten)].join(' ')}
}
function row(no,dir,ft){
 return {match_no:no,home:'A',away:'B',kickoff:'2026-12-29 02:45',sale_end:'2026-12-28T22:00:00+08:00',
   goal_line_selection:{version:1,direction:dir,predicted_at:'2026-12-28T18:00:00+08:00',locked_at:'2026-12-28T18:01:00+08:00'},
   result_verification:{status:ft?'VERIFIED':'PENDING'}, settlement:ft?{ft,scope:'90min_regular_ft',verified_at:'2026-12-29T05:00:00+08:00'}:null};
}
test('direction only, success/failure and pending use locked result',()=>{
 const a=harness({sale_day:'2026-12-28',matches:[row('001','大2.5球','2:1'),row('002','小2.5球','1:1'),row('003','小2.5球','2:2'),row('004','大2.5球',null)]});
 a.c.renderGoalLineSelection();assert.equal(a.$('hit-count').textContent,'2/3');assert.equal(a.$('pending').textContent,1);
 const text=a.text(a.$('matches'));for(const x of ['大2.5球','小2.5球','评测成功','评测失败','等待赛果核验'])assert(text.includes(x),x);
 for(const x of ['SP','基本面','水位','冷门','高信心','重点精选'])assert(!text.includes(x),x);
});
test('old, late, invalid and unverified settlement cannot enter formal stats',async()=>{
 const late=row('001','大2.5球','4:0');late.goal_line_selection.locked_at='2026-12-28T22:01:00+08:00';
 const unsupported=row('002','未知','2:1');
 const bad=row('003','小2.5球','1:0');bad.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-28',matches:[late,unsupported,bad]});
 a.c.renderGoalLineSelection();assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 const b=harness({sale_day:'2026-12-27',matches:[row('001','小2.5球','1:0')]});await b.c.renderGoalLineSelection();assert.equal(b.$('pool-count').textContent,'历史评测 0 场');
});

test('historical archive has 21 strictly matched picks and 16 wins; never counted as formal',async()=>{
 const manifest=JSON.parse(fs.readFileSync('data/engine4/goal-line-selection-history-v1.json'));
 let total=0,hits=0;
 for(const day of [...new Set(manifest.matches.map(p=>p.sale_day))]){
  const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json'));
  const a=harness(report,manifest);await a.c.renderGoalLineSelection();
  const count=a.$('hit-count').textContent.split('/').map(Number);
  hits+=count[0];total+=count[1];
  assert.equal(a.$('hit-rate-label').textContent,'当日历史命中率');
  assert(a.text(a.$('matches')).includes('历史评测'));
 }
 assert.equal(total,21);assert.equal(hits,16);
 const today=harness({sale_day:'2026-12-28',matches:[]},manifest);await today.c.renderGoalLineSelection();
 assert.equal(today.$('hit-count').textContent,'—');
 assert.equal(today.$('hit-rate-label').textContent,'当日正式命中率');
});
