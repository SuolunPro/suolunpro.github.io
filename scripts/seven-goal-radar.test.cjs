const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8');
const script=html.split('<script>')[1].split('</script>')[0];
new vm.Script(script);
const app=script.slice(script.indexOf('    let sevenGoalHistory='),script.indexOf('    async function renderRadar(){'));
const archive=JSON.parse(fs.readFileSync('data/engine4/seven-goal-radar-history-v1.json','utf8'));
function harness(report) {
  const make=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
  const nodes=new Map(), byId=id=>{if(!nodes.has(id))nodes.set(id,make('div',''));return nodes.get(id)};
  const ctx=vm.createContext({report,active:'7+进球雷达',$:byId,DATA_BASE:'',label:x=>x,el:make,stamp:x=>x,
    canSeeAntiFavorite:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},getJson:async()=>archive,
    document:{createDocumentFragment:()=>make('fragment','')},
    fixture:(card,match)=>card.append(make('head','',match.home+' vs '+match.away+' '+(match.settlement?.ft??'VS')))});
  vm.runInContext(app,ctx);
  const flatten=n=>[n.textContent,...n.children.flatMap(flatten)].join(' ');
  return {ctx,byId,flatten};
}
test('adjacent navigation and historically qualified 20/6 with real reference prices',async()=>{
  assert.match(script,/\['总进球','泊松进球'\],\['7\+进球雷达','7\+进球雷达'\]/);
  assert.equal(archive.matches.length,20);
  assert(archive.matches.every(x=>x.reference_sp>1));
  const a=harness({sale_day:'2026-12-05',matches:[]});
  await a.ctx.renderSevenGoal();
  const text=a.flatten(a.byId('matches'));
  for(const s of ['20 场抓到 6 场','同期评测全池 7+ 出现率 6.0%','4:4','7.10','✓ 7+ 命中 · 8 球','非预警发出时的赔率'])assert(text.includes(s),s);
  assert.equal(a.byId('hit-count').textContent,'1/2');
});
test('live settlement: valid FT counts; wrongly timed or unverified data do not',async()=>{
  const match={match_no:'001',home:'A',away:'B',kickoff:'2026-12-14 20:00',
    seven_goal_radar:{version:1,probability:.1,predicted_at:'2026-12-14T10:00:00+08:00',locked_at:'2026-12-14T10:01:00+08:00'},
    result_verification:{status:'VERIFIED'},settlement:{ft:'5:2',scope:'90min_regular_ft',verified_at:'2026-12-14T22:00:00+08:00'}};
  const late={...match,match_no:'002',seven_goal_radar:{...match.seven_goal_radar,locked_at:'2026-12-14T21:00:00+08:00'}};
  const pending={...match,match_no:'003',result_verification:{status:'PENDING'}};
  const a=harness({sale_day:'2026-12-14',matches:[match,late,pending]});
  await a.ctx.renderSevenGoal();
  const text=a.flatten(a.byId('matches'));
  assert.equal(a.byId('pool-count').textContent,'2 场重点预警');
  assert.equal(a.byId('hit-count').textContent,'1/1');
  assert.equal(a.byId('pending').textContent,1);
  for(const s of ['✓ 7+ 命中 · 7 球','暂无已核实的 7+ SP','等待赛果核验'])assert(text.includes(s),s);
});
