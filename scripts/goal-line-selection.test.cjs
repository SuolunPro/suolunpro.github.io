const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8'),script=html.split('<script>')[1].split('</script>')[0];
const app=script.slice(script.indexOf('    // BEGIN GOAL LINE SELECTION DISPLAY'),script.indexOf('    async function renderRadar(){'));
function harness(report){
 const n=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
 const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,n('div',''));return nodes.get(id)};
 const c=vm.createContext({report,$,el:n,label:x=>x,active:'大小球精选',matchesByNumber:x=>x,
   renderRollingHitRate(){},refreshRollingHitRate(){},document:{createDocumentFragment:()=>n('fragment','')},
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
test('old, late, invalid and unverified settlement cannot enter formal stats',()=>{
 const late=row('001','大2.5球','4:0');late.goal_line_selection.locked_at='2026-12-28T22:01:00+08:00';
 const unsupported=row('002','未知','2:1');
 const bad=row('003','小2.5球','1:0');bad.settlement.scope='extra_time';
 const a=harness({sale_day:'2026-12-28',matches:[late,unsupported,bad]});
 a.c.renderGoalLineSelection();assert.equal(a.$('hit-count').textContent,'—');assert.equal(a.$('pending').textContent,1);
 const b=harness({sale_day:'2026-12-27',matches:[row('001','小2.5球','1:0')]});b.c.renderGoalLineSelection();assert.equal(b.$('pool-count').textContent,'当天入选 0 场');
});
