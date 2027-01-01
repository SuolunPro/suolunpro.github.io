const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(process.argv[2] || 'index.html', 'utf8')
  .split('<script>')[1].split('</script>')[0]
  .replace('navigation();initAuth();', '');

function dashboard() {
  const ids = new Map();
  const node = () => ({
    style: {},
    addEventListener() {},
    setAttribute() {},
    children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children = []; },
  });
  const context = vm.createContext({
    document: {
      getElementById(id) {
        if (!ids.has(id)) ids.set(id, node());
        return ids.get(id);
      },
      createElement: node,
      createTextNode(textContent) { return {textContent}; },
      createDocumentFragment: node,
      addEventListener() {},
    },
    window: {addEventListener() {}},
    fetch: async () => ({ok: false}),
    setInterval() {},
  });
  vm.runInContext(script, context);
  vm.runInContext('active = "冷门预警";', context);
  return {
    render(matches) {
      context.matches = matches;
      vm.runInContext('report = {sale_day: "2026-12-04", matches}; render();', context);
    },
    text(id) { return ids.get(id).textContent; },
    cards() { return ids.get('matches').children[0].children; },
  };
}

function match(match_no, warning, extra = {}) {
  return {
    match_no,
    prediction: {william_missing_sp_shadow: {formal: false}, modules: {'冷门预警': warning}},
    result_verification: {status: 'VERIFIED'},
    settlement: {module_results: {'胜平负': {actual: '平'}}},
    ...extra,
  };
}

function visibleText(node) {
  return (node.textContent || '') + (node.children || []).map(visibleText).join('');
}

const watch = match('006', {
  status: 'WATCH', triggered: false, watch_direction: '主队不胜', missing: ['普通胜平负SP'],
});

test('WATCH without verified prematch timestamps does not invent directions or formal stats', () => {
  const page = dashboard();
  page.render([watch]);
  assert.equal(page.text('section-title'), '正式预警 0 场 · 冷门观察 1 场');
  assert.match(page.text('fixture-explanation'), /正式预警：已达到模型综合风险识别条件/);
  assert.match(page.text('fixture-explanation'), /尚未达到正式预警标准.*观察方向仅作风险提示。赛前动态更新，赛后按停售前最后有效记录独立核验，不计入正式预警命中率/);
  assert.equal(page.cards()[0].textContent, '暂无正式预警');
  assert.equal(page.cards().length, 2);
  const card = page.cards()[1];
  const badge = card.children[0].children[1];
  assert.equal(card.className, 'card cold-watch-card');
  assert.equal(badge.textContent, '冷门观察');
  assert.equal(badge.style.color, '#8a5c00');
  assert.doesNotMatch(visibleText(card), /主队不胜|风险方向|评测|赛前预测|普通胜平负SP/);
  assert.equal(page.text('hit-count'), '0/0');
  assert.equal(page.text('pending'), 0);
});

test('verified WATCH scores show separate success/failure, never count toward formal performance', () => {
  function observed(no,direction,ft,extra={}){
    return match(no,{status:'WATCH',triggered:false,watch_direction:direction,evaluated_at:'2026-12-04T12:00:00+08:00'},{
      kickoff:'2026-12-04 20:00',predicted_at:'2026-12-04T12:01:00+08:00',
      settlement:{scope:'90min_regular_ft',ft,ht:'0:0',verified_at:'2026-12-04T22:00:00+08:00'}, ...extra
    });
  }
  const page=dashboard();
  const win=observed('006','主队不胜','3:2'),draw=observed('012','主队不败','0:0');
  const pending=observed('015','主队不败','0:1',{result_verification:{status:'PENDING'}});
  const late=observed('016','分胜负','1:0',{predicted_at:'2026-12-04T21:00:00+08:00'});
  page.render([win,draw,pending,late]);
  const cards=page.cards().slice(1);
  assert.match(visibleText(cards[0]),/3:2.*赛前观察方向：主队不胜.*观察无效/);
  assert.match(visibleText(cards[1]),/0:0.*赛前观察方向：主队不败.*观察有效/);
  assert.match(visibleText(cards[2]),/赛前观察方向：主队不败/);
  assert.doesNotMatch(visibleText(cards[2]),/0:1|观察有效|观察无效/);
  assert.match(visibleText(cards[3]),/1:0/);
  assert.doesNotMatch(visibleText(cards[3]),/观察有效|观察无效|赛前观察方向/);
  assert.equal(page.text('hit-count'),'0/0');assert.equal(page.text('pending'),0);
});

test('historical records count only formal model alerts and published manual warnings', () => {
  const page = dashboard();
  page.render([
    watch,
    match('001', {status: 'TRIGGERED', triggered: true, direction: '主队不胜'}),
    match('002', {status: 'NOT_TRIGGERED', triggered: false}, {
      manual_cold_warning: {status: 'MANUAL_REVIEW_WARNING', direction: '主队不败'},
    }),
  ]);
  assert.equal(page.text('section-title'), '正式预警 2 场 · 冷门观察 1 场');
  assert.deepEqual(page.cards().map(card => card.className), ['card', 'card', 'card cold-watch-card']);
  assert.match(visibleText(page.cards()[0]), /主队不胜/);
  assert.match(visibleText(page.cards()[1]), /主队不败/);
  assert.equal(page.text('hit-count'), '2/2');
  assert.equal(page.text('pending'), 0);
});

test('a manual warning overrides WATCH instead of showing duplicate cards', () => {
  const page = dashboard();
  page.render([{...watch, manual_cold_warning: {status: 'MANUAL_REVIEW_WARNING', direction: '主队不败'}}]);
  assert.equal(page.text('section-title'), '正式预警 1 场 · 冷门观察 0 场');
  assert.deepEqual(page.cards().map(card => card.className), ['card']);
  assert.match(visibleText(page.cards()[0]), /主队不败/);
  assert.equal(page.text('hit-count'), '1/1');
});

test('a draw-opposition formal alert remains visible after a decisive verified result', () => {
  const candidate = match('001', {status: 'TRIGGERED', triggered: true, direction: '分胜负'});
  candidate.result_verification = {status: 'VERIFIED'};
  candidate.settlement = {module_results: {'胜平负': {actual: '负'}}};
  const {build} = require('./build-cold-prospective.cjs');
  const at = '2026-12-06T04:30:00Z';
  candidate.kickoff = '2026-12-06 19:00';
  candidate.prediction.modules['胜平负'] = {top1: '平'};
  Object.assign(candidate.prediction.modules['冷门预警'], {
    model: 'HIGH_PRECISION_UPSET_V1_1',
    evaluated_at: at,
    channels: ['4822'],
    channel_evidence: {'4822': {predicted_at: at}},
  });
  Object.assign(candidate.settlement, {
    scope: '90min_regular_ft', ft: '0:1', verified_at: '2026-12-06T13:00:00Z',
    hits: {'让球Top1': true},
  });
  const report = build([{sale_day: '2026-12-06', matches: [candidate]}], at);
  assert.equal(report.current.stats['4822'].trueUpsets, 1);
  assert.equal(report.current.stats.A.alerts, 0);
});

function antiFavoritePage(matches, history=[]) {
  const app=script.slice(script.indexOf('    let antiFavoriteHistory='),script.indexOf('    let radarArchive,radarRequest='));
  const make=(tag,cls,textContent='')=>({tag,cls,textContent,children:[],append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x}});
  const nodes=new Map(), byId=id=>{if(!nodes.has(id))nodes.set(id,make('div',''));return nodes.get(id)};
  const ctx=vm.createContext({report:{sale_day:'2026-12-26',matches},active:'反热门双选',$:byId,DATA_BASE:'',label:x=>x,el:make,
    canSeeAntiFavorite:()=>true,renderRollingHitRate(){},refreshRollingHitRate(){},
    getJson:async()=>({version:1,matches:history}),document:{createDocumentFragment:()=>make('fragment','')},
    fixture:(card,m)=>card.append(make('head','',m.match_no+' '+m.home+' '+m.away+' '+(m.settlement?.ft??'VS')))});
  vm.runInContext(app,ctx);
  return {render:()=>ctx.renderAntiFavorite(),byId,text:()=>visibleText(byId('matches'))};
}
const antiPick={version:1,picks:['平','负'],odds:[3.05,2.6],locked_at:'2026-12-26T11:29:03+08:00'};
const antiSettled={match_no:'008',home:'普雷斯顿',away:'德比郡',kickoff:'2026-12-26 23:00',anti_favorite_double:antiPick,
  result_verification:{status:'VERIFIED'},settlement:{scope:'90min_regular_ft',ft:'1:1',ht:'0:0'}};
const antiCancelled={...antiSettled,match_no:'009',home:'斯托克城',away:'雷克瑟姆',anti_favorite_double:{...antiPick,status:'WITHDRAWN'},settlement:{scope:'90min_regular_ft',ft:'1:2',ht:'0:0'}};
test('反热门双选：有效完赛场次正常展示，取消场次不显示不计战绩',async()=>{
  const a=antiFavoritePage([antiSettled,antiCancelled]);await a.render();
  assert.equal(a.byId('pool-count').textContent,'当日有效场次 1 场');
  assert.equal(a.byId('section-title').textContent,'反热门双选 · 1场');
  assert.equal(a.byId('hit-count').textContent,'1/1');
  assert.equal(a.byId('pending').textContent,0);
  assert.match(a.text(),/普雷斯顿.*德比郡.*1:1/);
  assert.match(a.text(),/命中 · 普通平局/);
  assert.doesNotMatch(a.text(),/斯托克城|雷克瑟姆|已发布记录|赛前已取消/);
});
test('反热门双选：只有取消场次时显示空池；新增未完赛有效场次保持等待核验',async()=>{
  const a=antiFavoritePage([antiCancelled]);await a.render();
  assert.equal(a.byId('hit-count').textContent,'0/0');
  assert.match(a.text(),/当日暂无有效反热门双选场次/);
  assert.doesNotMatch(a.text(),/斯托克城/);
  const b=antiFavoritePage([{...antiSettled,settlement:null,result_verification:null},antiCancelled]);await b.render();
  assert.equal(b.byId('pool-count').textContent,'当日有效场次 1 场');
  assert.equal(b.byId('pending').textContent,1);
  assert.match(b.text(),/等待赛果核验/);
});

test('反热门双选：保留当日战绩和历史记录，但不展示历史累计命中率',async()=>{
  const history=[{...antiPick,sale_day:'2026-12-20',source_id:'123456789',match_no:'001',home:'H',away:'A',kickoff:'2026-12-20 23:00',ft:'1:1'}];
  const a=antiFavoritePage([antiSettled],history);await a.render();
  assert.equal(a.byId('hit-count').textContent,'1/1');
  assert.match(a.text(),/命中 · 普通平局/);
  assert.doesNotMatch(a.text(),/历史评测 1\/1|按上线前的赛前归档/);
});

test('各模块不重复显示近30日大卡片，首页明细独立保留',()=>{
  const app=script.slice(script.indexOf('    function renderRollingHitRate(){'),script.indexOf('    function refreshRollingHitRate('));
  const nodes=new Map(), byId=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id)};
  const ctx=vm.createContext({active:'反热门双选',$:byId,isLatestDashboardDay:()=>true,canSeeMargin:()=>true,
    saleDateFormat:{format:()=> '2026-12-28'},rollingSummary:{as_of:'2026-12-28',modules:{'反热门双选':{hit:3,total:5},'大小球精选':{hit:1,total:2}}}});
  vm.runInContext(app,ctx);ctx.renderRollingHitRate();assert.equal(byId('rolling-hit-rate').hidden,true);
  ctx.active='大小球精选';ctx.renderRollingHitRate();assert.equal(byId('rolling-hit-rate').hidden,true);
});

test('导航分组完整，客户权限过滤与选中跳转不变',()=>{
  const source=script.slice(script.indexOf('    const modules=['),script.indexOf('    // Enable each customer-facing tab'));
  const nav=script.slice(script.indexOf('    function navigation(){'),script.indexOf("    $('margin-shortcut').onclick="));
  const stats=script.slice(script.indexOf('    const navigationRateNodes='),script.indexOf('    const label=value'));
  const make=(tag,cls='',textContent='')=>({tag,cls,textContent,children:[],attrs:{},append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},setAttribute(k,v){this.attrs[k]=v}});
  const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,make('div'));return nodes.get(id)};
  let rendered=0;
  const ctx=vm.createContext({active:'胜平负',$,el:make,vipMember:{email:'test@example.invalid'},
    saleDateFormat:{format:()=> '2026-12-29'},rollingSummary:{as_of:'2026-12-29',dashboard_modules:{'胜平负':{hit:3,total:4,historical_hit:0,historical_total:0},'冷门预警':{hit:5,total:8,historical_hit:0,historical_total:0,verified_hit:5,verified_total:8},'大小球精选':{hit:18,total:28,historical_hit:16,historical_total:21,verified_hit:2,verified_total:7},'单队进球精选':{hit:0,total:0,historical_hit:0,historical_total:0,verified_hit:0,verified_total:0}}},
    canSeeMargin:()=>true,canSeeAntiFavorite:()=>true,canSeeVipIntel:()=>true,canSeePrivateReadModules:()=>false,
    customerPickTabs:{'竞彩综合精选':true,'让球单选':true,'双平雷达':true,'大小球精选':true,'双方是否进球精选':true,'单队进球精选':true,'半场进球精选':true,'全场有球精选':true,'总进球双选精选':true,'半全场双选':true,'比分排除精选':true,'胜平负精选':false},
    canSeePickTab:k=>k!=='胜平负精选',resetVipIntel(){},render(){rendered++}});
  vm.runInContext(source+stats+nav,ctx);ctx.navigation();
  const label=n=>n.children[0]?.textContent||n.textContent;
  const visible=$('models').children;
  assert.deepEqual(visible.filter(n=>n.cls==='module-group-label').map(n=>n.textContent),['全池研判','竞彩精选','进球和比分精选']);
  assert.equal(visible.filter(n=>n.tag==='button').length,24);
  assert.equal(new Set(visible.filter(n=>n.tag==='button').map(label)).size,24);
  assert.equal(visible.filter(n=>n.cls.includes('model-wide')).length,0);
  const picks=visible.slice(visible.findIndex(n=>n.textContent==='竞彩精选')+1,visible.findIndex(n=>n.textContent==='进球和比分精选'));
  assert.deepEqual(picks.slice(0,4).map(label),['竞彩综合精选','绿色场次','让球单选','双平雷达']);
  assert.deepEqual(picks.slice(4).map(label),['冷门预警','反热门双选','高赔挑战','半全场双选']);
  assert.match(fs.readFileSync("index.html","utf8"),/\.models\{display:grid;grid-template-columns:repeat\(12,minmax\(0,1fr\)\)/);
  assert.match(fs.readFileSync("index.html","utf8"),/\.model\{grid-column:span 3;/);
  visible.find(n=>label(n)==='单队进球精选').onclick();assert.equal(ctx.active,'单队进球精选');assert.equal(rendered,1);
  visible.find(n=>label(n)==='半场进球精选').onclick();assert.equal(ctx.active,'半场进球精选');assert.equal(rendered,2);
  visible.find(n=>label(n)==='总进球双选精选').onclick();assert.equal(ctx.active,'总进球双选精选');assert.equal(rendered,3);
  visible.find(n=>label(n)==='半全场双选').onclick();assert.equal(ctx.active,'半全场双选');assert.equal(rendered,4);
  visible.find(n=>label(n)==='比分排除精选').onclick();assert.equal(ctx.active,'比分排除精选');assert.equal(rendered,5);
  assert.equal(label(visible.filter(n=>n.tag==='button').at(-1)),'比分排除精选');
  assert.match(visible.find(n=>n.cls==='module-stats-heading').textContent,/含历史评测/);
  assert.equal(visible.some(n=>n.cls==='module-stats-details'),false);
  assert.match(visible.find(n=>label(n)==='大小球精选').title,/含历史回测，非仅上线后战绩/);
  assert.deepEqual(visible.find(n=>label(n)==='大小球精选').children.map(n=>n.textContent),['大小球精选','64.3%','18/28']);
  ctx.canSeePrivateReadModules=()=>true;ctx.navigation();
  const details=$('models').children.find(n=>n.cls==='module-stats-details');
  assert.equal(details.open,false);
  assert.match(details.children[0].textContent,/历史评测与正式战绩明细/);
  const split=details.children[1].children.find(n=>n.children[0].textContent==='大小球精选');
  assert.deepEqual(split.children.map(n=>n.textContent),['大小球精选','历史 76.2% · 16/21','正式 28.6% · 2/7']);
  assert.deepEqual(visible.find(n=>label(n)==='胜平负').children.map(n=>n.textContent),['胜平负','75.0%','3/4']);
  assert.deepEqual(visible.find(n=>label(n)==='冷门预警').children.map(n=>n.textContent),['冷门预警','62.5%','5/8']);
  assert.equal(visible.find(n=>label(n)==='单队进球精选').children[1].textContent,'暂无战绩');
  assert.equal(visible.find(n=>label(n)==='赛前深度情报').children.length,0);
  ctx.rollingSummary.as_of='2026-12-28';ctx.renderNavigationRates();
  assert.equal($('models').children.find(n=>label(n)==='胜平负').children[1].textContent,'75.0%');
  assert.match($('models').children.find(n=>n.cls==='module-stats-heading').textContent,/截至 2026-12-28/);
  ctx.rollingSummary.as_of='2026-12-30';ctx.renderNavigationRates();
  assert.equal($('models').children.find(n=>label(n)==='胜平负').children[1].textContent,'待更新');
  ctx.rollingSummary.as_of='2026-12-29';ctx.renderNavigationRates();
  ctx.canSeePrivateReadModules=()=>false;
  ctx.canSeePickTab=()=>false;ctx.canSeeMargin=()=>false;ctx.canSeeAntiFavorite=()=>false;ctx.canSeeVipIntel=()=>false;
  ctx.navigation();assert.equal(ctx.active,'胜平负');
  const filtered=$('models').children;
  assert(!filtered.some(n=>['分差研判','赛前深度情报','单队进球精选','半场进球精选','全场有球精选','总进球双选精选','半全场双选','反热门双选','比分排除精选'].includes(label(n))));
  assert(!filtered.some(n=>n.textContent==='进球和比分精选'));
  assert(!filtered.some(n=>n.cls==='module-stats-details'));
});

test('首页战绩跨日独立更新：历史选日、旧快照、后续更新、乱序及失败',async()=>{
  const stats=script.slice(script.indexOf('    const navigationRateNodes='),script.indexOf('    const label=value'));
  const refresh=script.slice(script.indexOf('    function refreshRollingHitRate('),script.indexOf('    // Use the selected report'));
  let reply,requests=0,fail=false;
  const payload=(as_of,hit)=>({version:1,as_of,modules:{},dashboard_modules:{'胜平负':{hit,total:4,historical_hit:0,historical_total:0}}});
  const ctx=vm.createContext({vipMember:{},rollingSummary:null,rollingRequest:null,rollingRequestedAt:0,
    saleDateFormat:{format:()=> '2026-12-30'},isLatestDashboardDay:()=>false,renderRollingHitRate(){},
    fetch:()=>{requests++;return fail?Promise.reject(Error('offline')):Promise.resolve({ok:true,json:()=>Promise.resolve(reply)})},
    DATA_BASE:'./',AbortController,setTimeout:()=>1,clearTimeout(){}});
  vm.runInContext(stats+refresh,ctx);
  reply=payload('2026-12-29',3);ctx.refreshRollingHitRate(true);await ctx.rollingRequest;
  assert.equal(ctx.rollingSummary.as_of,'2026-12-29');assert.equal(requests,1);
  reply=payload('2026-12-30',2);ctx.refreshRollingHitRate(true);await ctx.rollingRequest;
  assert.equal(ctx.rollingSummary.as_of,'2026-12-30');assert.equal(ctx.rollingSummary.dashboard_modules['胜平负'].hit,2);
  reply=payload('2026-12-29',4);ctx.refreshRollingHitRate(true);await ctx.rollingRequest;
  assert.equal(ctx.rollingSummary.as_of,'2026-12-30');assert.equal(ctx.rollingSummary.dashboard_modules['胜平负'].hit,2);
  reply=payload('2026-12-31',4);ctx.refreshRollingHitRate(true);await ctx.rollingRequest;
  assert.equal(ctx.rollingSummary.as_of,'2026-12-30');
  fail=true;ctx.refreshRollingHitRate(true);await ctx.rollingRequest;assert.equal(ctx.rollingSummary.as_of,'2026-12-30');
  ctx.vipMember=null;ctx.refreshRollingHitRate(true);assert.equal(requests,5);
});

test('首页战绩自动每小时检查，手动不受限制，旧日期不增加刷新频率',async()=>{
  const stats=script.slice(script.indexOf('    const navigationRateNodes='),script.indexOf('    const label=value'));
  const refresh=script.slice(script.indexOf('    function refreshRollingHitRate('),script.indexOf('    // Use the selected report'));
  let now=Date.parse('2026-12-30T01:00:00+08:00'),requests=0;
  class Clock extends Date {static now(){return now}}
  const ctx=vm.createContext({Date:Clock,vipMember:{},rollingSummary:null,rollingRequest:null,rollingRequestedAt:0,
    saleDateFormat:{format:()=> '2026-12-30'},renderRollingHitRate(){},
    fetch:()=>{requests++;return Promise.resolve({ok:true,json:()=>Promise.resolve({version:1,as_of:'2026-12-29',modules:{},dashboard_modules:{}})})},
    DATA_BASE:'./',AbortController,setTimeout:()=>1,clearTimeout(){}});
  vm.runInContext(stats+refresh,ctx);
  ctx.refreshRollingHitRate(true);await ctx.rollingRequest;assert.equal(requests,1);
  now+=5*60000;ctx.refreshRollingHitRate();assert.equal(requests,1);
  now+=54*60000;ctx.refreshRollingHitRate();assert.equal(requests,1);
  now+=60000;ctx.refreshRollingHitRate();await ctx.rollingRequest;assert.equal(requests,2);
  now+=60000;ctx.refreshRollingHitRate(true);await ctx.rollingRequest;assert.equal(requests,3);
  ctx.refreshRollingHitRate();assert.equal(requests,3);
  assert.match(script,/\$\('refresh'\)\.onclick=async\(\)=>\{\s*refreshRollingHitRate\(true\)/);
  assert(!script.includes('refreshRollingHitRate(options.force)'));
});

test('首页30日统计：历史与正式分开、去重且原有正式统计不被覆盖',()=>{
  const {build,historyMatches,historyHit}=require('./build-rolling-hit-rates.cjs');
  const r=build('2026-12-28');
  for(const [name,row] of Object.entries(r.dashboard_modules)){
    assert.equal(row.total,row.historical_total+row.verified_total,name);
    assert.equal(row.hit,row.historical_hit+row.verified_hit,name);
    assert(row.hit>=0&&row.hit<=row.total,name);
    if(r.modules[name])assert.equal(row.verified_total,r.modules[name].total,name);
  }
  assert(r.dashboard_modules['半场进球精选'].historical_total>0);
  assert(r.dashboard_modules['半全场双选'].historical_total>0);
  assert.equal(r.dashboard_modules['冷门预警'].historical_total,0);
  assert.equal(r.dashboard_modules['赛前深度情报'],undefined);
  const fixture={match_no:'001',source_id:'123',home:'H',away:'A',kickoff:'2026-12-01 20:00',settlement:{ft:'3:3',ht:'1:1'}};
  const row={sale_day:'2026-12-01',...fixture,direction:'主队大1.5球'};
  assert(historyMatches(row,fixture,'2026-12-01','单队进球精选'));
  assert(!historyMatches({...row,source_id:'wrong'},fixture,'2026-12-01','单队进球精选'));
  assert(!historyMatches({...row,home:'wrong'},fixture,'2026-12-01','单队进球精选'));
  assert.equal(historyHit('单队进球精选',row,fixture,[3,3]),true);
  assert.equal(historyHit('6球／7+进球关注',{probability:.1,ft:'3:3'},fixture,[3,3]),true);
});

test('all module render paths retain the selected report update time, intelligence uses its own timestamp',()=>{
  const start=script.indexOf('    function latestPredictionTime('),end=script.indexOf('    function render(){',start);
  const node={};const c=vm.createContext({$:id=>{assert.equal(id,'prediction-updated');return node}});
  vm.runInContext(script.slice(start,end),c);
  const source={matches:[{prediction:{status:'PREDICTED'},predicted_at:'2026-12-29T07:51:00Z'},
    {prediction:{status:'PREDICTED'},predicted_at:'2026-12-29T07:48:00Z'},
    {prediction:{status:'PREVIEW'},predicted_at:'2026-12-29T08:00:00Z'}]};
  c.renderPredictionUpdated(c.latestPredictionTime(source));assert.equal(node.textContent,'研判更新于 15:51');
  c.renderPredictionUpdated(c.latestPredictionTime({matches:[]}));assert.equal(node.textContent,'研判更新于 —');
  c.renderPredictionUpdated(c.latestPredictionTime({matches:[{prediction:{status:'PREDICTED'},predicted_at:'2026-12-18T13:03:00+08:00'}]}));
  assert.equal(node.textContent,'研判更新于 13:03');
  c.renderPredictionUpdated(c.latestIntelTime([{captured_at:'2026-12-29T06:00:08Z'},{captured_at:null},{captured_at:'bad'}]));
  assert.equal(node.textContent,'研判更新于 14:00');
  const render=script.slice(end,script.indexOf('      const marginAllowed=canSeeMargin();',end));
  assert(render.indexOf('renderPredictionUpdated(latestPredictionTime(report))')<render.indexOf("if(active==='6球／7+进球关注')"));
  assert(!script.includes("$('prediction-updated').textContent=''"));
});

test('会员首页只显示有效VIP剩余时间，实时日期和注销复位',()=>{
  const src=script.slice(script.indexOf('    const parseExpiry='),script.indexOf('    async function getJson(path)'));
  const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{hidden:false,textContent:'',title:'',setAttribute(k,v){this[k]=v}});return nodes.get(id)};
  let now=Date.parse('2026-12-29T23:00:00Z');
  class TestDate extends Date{static now(){return now}}
  const ctx=vm.createContext({$,Date:TestDate});
  vm.runInContext(src,ctx);
  const expires='2027-01-16T23:01:00Z';
  ctx.renderVipAccountRemaining(expires);
  assert.equal($('v4-account-vip').hidden,false);
  assert.equal($('v4-account-remaining').textContent,'剩余19天');
  assert.match($('v4-account')['aria-label'],/VIP · 剩余19天/);
  assert.match($('v4-account').title,/有效期至/);
  now+=60000;
  ctx.renderVipAccountRemaining(expires);
  assert.equal($('v4-account-remaining').textContent,'剩余18天');
  now=Date.parse('2027-01-16T04:00:00Z');
  ctx.renderVipAccountRemaining(expires);
  assert.equal($('v4-account-remaining').textContent,'剩余不足1天');
  now=Date.parse(expires);
  ctx.renderVipAccountRemaining(expires);
  assert.equal($('v4-account-vip').hidden,true);
  assert.equal($('v4-account-remaining').textContent,'我的会员');
  ctx.renderVipAccountRemaining('invalid');
  assert.equal($('v4-account').title,'');
  ctx.renderVipAccountRemaining(null);
  assert.equal($('v4-account-vip').hidden,true);
  assert.equal(ctx.vipRemainingText('2026-12-30 23:00:00+00',Date.parse('2026-12-29T23:00:00Z')),'剩余1天');
  assert.match(script,/renderVipAccountRemaining\(vipMember\.expires_at\);\s+refreshInFlight=true/);
  assert.match(script,/if\(!scheduleVipExpiry\(me\.expires_at\)\)return;\s+let overlay=/);
});
