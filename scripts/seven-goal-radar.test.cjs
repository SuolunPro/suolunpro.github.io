const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync('index.html','utf8');
const script=html.split('<script>')[1].split('</script>')[0];
new vm.Script(script);
const app=script.slice(script.indexOf('    let sevenGoalSequence='),script.indexOf('    async function renderRadar(){'));
function harness(report) {
  const make=(tag,cls,text='')=>({tag,cls,textContent:text,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
  const nodes=new Map(), byId=id=>{if(!nodes.has(id))nodes.set(id,make('div',''));return nodes.get(id)};
  const ctx=vm.createContext({report,active:'6球／7+进球关注',$:byId,DATA_BASE:'',label:x=>x,el:make,stamp:x=>x,
    canSeeAntiFavorite:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
    getJson:async file=>JSON.parse(fs.readFileSync('data/engine4/'+file,'utf8')),
    document:{createDocumentFragment:()=>make('fragment','')},
    fixture:(card,match)=>card.append(make('head','',match.home+' vs '+match.away+' '+(match.settlement?.ft??'VS')))});
  vm.runInContext(app,ctx);
  const flatten=n=>[n.textContent,...n.children.flatMap(flatten)].join(' ');
  return {ctx,byId,flatten};
}
test('module hides SP and does not show ordinary attention',async()=>{
  assert(script.includes("['总进球','泊松进球','全池研判']"));
  assert(script.includes("['6球／7+进球关注','6球以上关注','进球和比分精选']"));
  assert(!script.includes("'7+关注'"));
  const a=harness({sale_day:'2026-12-05',matches:[]});
  await a.ctx.renderSevenGoal();
  assert.equal(a.byId('hit-count').textContent,'—');
  assert(!a.flatten(a.byId('matches')).includes('参考 SP'));
});
test('6 and 7+ hit; 5 miss; legacy without identity, late or unverified alerts excluded',async()=>{
  const match={match_no:'001',home:'A',away:'B',kickoff:'2026-12-26 20:00',
    seven_goal_radar:{version:2,probability:.1,predicted_at:'2026-12-26T10:00:00+08:00',locked_at:'2026-12-26T10:01:00+08:00'},
    result_verification:{status:'VERIFIED'},settlement:{ft:'4:2',scope:'90min_regular_ft',verified_at:'2026-12-26T22:00:00+08:00'}};
  const seven={...match,match_no:'002',settlement:{...match.settlement,ft:'5:2'}};
  const five={...match,match_no:'003',settlement:{...match.settlement,ft:'4:1'}};
  const late={...match,match_no:'004',seven_goal_radar:{...match.seven_goal_radar,locked_at:'2026-12-26T21:00:00+08:00'}};
  const pending={...match,match_no:'005',result_verification:{status:'PENDING'}};
  const legacy={...match,match_no:'006',seven_goal_radar:{...match.seven_goal_radar,version:1}};
  const a=harness({sale_day:'2026-12-26',matches:[match,seven,five,late,pending,legacy]});
  await a.ctx.renderSevenGoal();
  const text=a.flatten(a.byId('matches'));
  assert.equal(a.byId('pool-count').textContent,'4 场重点关注');
  assert.equal(a.byId('hit-count').textContent,'2/3');
  assert.equal(a.byId('pending').textContent,1);
  for(const s of ['✓ 评测成功 · 6 球','✓ 评测成功 · 7 球','✕ 评测失败 · 5 球','等待赛果核验'])assert(text.includes(s),s);
  assert(!text.includes('参考 SP'));
});

test('restored 30 historical focus fixtures match verified archives: 11 hit at >=6',async()=>{
  const days=JSON.parse(fs.readFileSync('data/engine4/sales/index.json','utf8')).days;
  let n=0,h=0,recentN=0,recentH=0;
  for(const day of days.filter(x=>x<='2026-12-26')){
    const report=JSON.parse(fs.readFileSync('data/engine4/sales/'+day+'.json','utf8'));
    const a=harness(report);await a.ctx.renderSevenGoal();
    const text=a.flatten(a.byId('matches'));
    assert(!text.includes('参考 SP'));
    const counter=a.byId('hit-count').textContent;
    if(counter==='—')continue;
    const [hit,total]=counter.split('/').map(Number);
    n+=total;h+=hit;if(day>='2026-11-30'){recentN+=total;recentH+=hit;}
    assert.equal(a.byId('hit-rate-label').textContent,'当日历史评测命中率');
    assert(text.includes('历史评测'));
  }
  assert.deepEqual([n,h,recentN,recentH],[30,11,21,8]);
});
