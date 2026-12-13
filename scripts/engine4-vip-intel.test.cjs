const {test}=require('node:test');const assert=require('node:assert/strict');const a=require('../assets/engine4-vip-intel-v1.js');
const day='2026-12-09', m={source_id:'1',match_no:'001',home:'H',away:'A',league:'L',kickoff:'2026-12-10 01:00'},item={side:'home',category:'伤停',title:'test',body:'<b>test</b>',captured_at:'2026-12-09T16:00:00Z'},f={match_id:'1',match_no:'001',sale_day:day,home_team:'H',away_team:'A',league:'L',kickoff_at:'2026-12-09T17:00:00Z',used_in_model:false,count:1,captured_at:item.captured_at,items:[item]},d={ok:true,sale_day:day,match_count:1,count:1,used_in_model:false,matches:[f]};
test('identity, count, duplicate, shadow, text and raw categories',()=>{assert.equal(a.normalize(d,[m],day)[0].intel[0].body,'<b>test</b>');for(const x of [{...d,ok:false},{...d,count:2},{...d,matches:[{...f,count:2}]},{...d,match_count:2,matches:[f,f]},{...d,matches:[{...f,away_team:'X'}]},{...d,matches:[{...f,used_in_model:true}]}])assert.throws(()=>a.normalize(x,[m],day));});
test('no credentials, no-store and disabled/rate-limit errors',async()=>{for(const status of [403,429,503])await assert.rejects(a.read(day,null,async()=>({ok:false,status})));assert.equal((await a.read(day,null,async(u,o)=>{assert.equal(o.cache,'no-store');assert.equal(o.credentials,'omit');assert.equal(o.headers,undefined);assert.ok(u.includes('sale_day='));return {ok:true,json:async()=>d}})).ok,true)});

test('source attribution and optional structured content preserved without fabrication',()=>{const plain=a.normalize(d,[m],day)[0];assert.equal(plain.intel[0].source,'拉澳');assert.equal(plain.structured,undefined);const structured={comparisons:{strength:{home:60,away:50,scale_max:100}}};const out=a.normalize({...d,matches:[{...f,structured}]},[m],day)[0];assert.deepEqual(out.structured,structured);});

test('original text renders safely without visible provider label or capture time',()=>{
 const original=global.document;
 const node=tag=>({tag,children:[],style:{},textContent:'',append(...xs){this.children.push(...xs)},replaceChildren(...xs){this.children=xs}});
 global.document={createElement:node,createDocumentFragment:()=>node('fragment')};
 try{
  const root=node('root'), rows=a.normalize(d,[m],day);
  a.render(root,rows,(summary,match)=>{const x=node('span');x.textContent=match.home+' vs '+match.away;summary.append(x)});
  const flatten=x=>[x,...x.children.flatMap(flatten)];
  const all=flatten(root),texts=all.map(x=>x.textContent);
  assert.ok(texts.includes('H vs A'));
  assert.ok(texts.includes('主队完整情报'));
  assert.ok(texts.includes('伤停'));
  assert.ok(texts.includes('test'));
  assert.ok(all.some(x=>x.tag==='p'&&x.textContent==='<b>test</b>'));
  assert.ok(texts.includes('1条情报'));
  assert.ok(!texts.some(s=>s.startsWith('来源：')));
  assert.ok(!texts.includes('来源：拉澳'));
  assert.equal(texts.filter(s=>s.startsWith('资料提供：')).length,0);
  assert.ok(!all.some(x=>x.tag==='footer'));
  const multiple=node('root');a.render(multiple,[rows[0],rows[0]],()=>{});
  assert.equal(flatten(multiple).filter(x=>x.textContent.startsWith('来源：')).length,0);
  assert.equal(flatten(multiple).filter(x=>x.textContent.startsWith('资料提供：')).length,0);
  const empty=node('root');a.render(empty,[],()=>{});
  assert.ok(!flatten(empty).some(x=>x.tag==='footer'));
  assert.ok(!texts.some(s=>/采集时间|2026\/12\/10|00:00|北京时间/.test(s)));
  assert.equal(rows[0].captured_at,f.captured_at);
  assert.equal(rows[0].intel[0].captured_at,item.captured_at);
  assert.ok(!texts.some(s=>s.includes('第三方资料，未独立核实')));
 }finally{global.document=original}
});

test('prematch module uses the exact short disclaimer',()=>{const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');const section=html.split('async function renderVipIntel(')[1].split('function navigation(){')[0];assert.ok(section.includes("$('fixture-explanation').textContent='赛前情报仅供参考。';"));assert.ok(!section.includes('采集时间'));});

test('empty text and absent API rows remain visible, without invented data',()=>{
 const m2={...m,source_id:'2',match_no:'002'},f0={...f,count:0,items:[],structured:{comparisons:{strength:{home:60,away:40,scale_max:100}}}};
 const rows=a.normalize({...d,count:0,matches:[f0]},[m,m2],day);
 assert.equal(rows.length,2);assert.equal(rows[0].count,0);assert.equal(rows[0].structured.comparisons.strength.home,60);assert.equal(rows[1].structured,undefined);
});
test('recent groups sort dates, compute team-relative results and support verified-side alias',()=>{
 const v={columns:['球队','日期','赛事','主队','客队','比分'],rows:[['主队','2026-11-01','L','H full','X','1:0'],['主队','2026-12-01','L','Y','H full','2:0'],['主队','2026-12-03','L','H full','Z','1:1'],['主队','2026-12-10','L','H full','Q','3:1']]};
 const g=a.recentGroups(v,m)[0];assert.deepEqual(g.rows.map(x=>x.result),['平','负','胜']);assert.equal(g.rows[0].date,'2026-12-03');
});
test('summaries never invent or pad and mixed titles stay neutral',()=>{
 const items=[{...item,title:'主力球员缺席'},{...item,title:'球队四连胜'},{...item,title:'一人回归而另一人缺席'}];
 assert.equal(a.tone(items[0]),'bad');assert.equal(a.tone(items[1]),'good');assert.equal(a.tone(items[2]),'neutral');assert.equal(a.highlights(items).length,3);assert.equal(a.highlights([]).length,0);
});
test('future spacing is computed from real kickoff times',()=>{
 const v={columns:['球队','时间'],rows:[['主队','2026-12-12 01:00'],['主队','2026-12-14 01:00']]};
 assert.deepEqual(a.futureRows(v,m).map(r=>r[2]),['48.0小时','48.0小时']);
});

test('real production snapshots and read-only intelligence, no simulated records', {skip: ![process.env.GITHUB_REF_NAME,process.env.GITHUB_HEAD_REF].includes('feat/prematch-intel-v2-visual')},async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const original=global.document;
 const node=tag=>({tag,children:[],style:{},dataset:{},textContent:'',append(...xs){this.children.push(...xs)},replaceChildren(...xs){this.children=xs}});
 global.document={createElement:node,createDocumentFragment:()=>node('fragment')};
 try{
  for(const day of ['2026-12-10','2026-12-08']){
   const snap=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/engine4/sales',day+'.json'),'utf8'));
   const d=await a.read(day,AbortSignal.timeout(20000));
   const rows=a.normalize(d,snap.matches,day),root=node('root');
   a.render(root,rows,()=>{});
   const all=x=>[x,...x.children.flatMap(all)];
   const cards=all(root).filter(x=>x.className==='card vip-intel-card');
   assert.equal(cards.length,new Set(snap.matches.map(m=>String(m.source_id))).size);
   assert.equal(rows.reduce((s,r)=>s+r.count,0),d.count);
   const stats=rows.map(r=>({no:r.match.match_no,text:r.count,charts:Object.keys(r.structured?.comparisons||{}).length,tables:Object.keys(r.structured?.tables||{})}));
   console.log('REAL_INTEL '+day+' '+JSON.stringify(stats));
   if(day==='2026-12-10')assert.ok(rows.some(r=>r.structured?.comparisons?.strength));
  }
 }finally{global.document=original}
});

test('verified Europa League aliases are compatible without weakening fixture identity',()=>{
 const row={...f,league:'欧罗巴杯'},match={...m,league:'欧罗巴'};
 assert.equal(a.normalize({...d,matches:[row]},[match],day)[0].count,1);
 assert.equal(a.normalize({...d,matches:[{...row,league:'欧罗巴'}]},[{...match,league:'欧罗巴杯'}],day)[0].count,1);
 for(const change of [{league:'欧协联'},{home_team:'X'},{away_team:'X'},{match_id:'9'},{match_no:'009'},{kickoff_at:'2026-12-09T18:00:00Z'}]){
  assert.throws(()=>a.normalize({...d,matches:[{...row,...change}]},[match],day));
 }
});
test('one invalid fixture is isolated without exposing its content or blanking valid fixtures',()=>{
 const m2={...m,source_id:'2',match_no:'002'},f2={...f,match_id:'2',match_no:'002',away_team:'WRONG',structured:{private:'must not display'}};
 const rows=a.normalize({...d,match_count:2,count:2,matches:[f,f2]},[m,m2],day);
 assert.equal(rows[0].count,1);assert.equal(rows[1].count,0);assert.deepEqual(rows[1].intel,[]);assert.equal(rows[1].structured,undefined);
});

test('directional linkage uses Top1 or published cold warning; missing direction stays empty',()=>{
 const match={prediction:{modules:{'胜平负':{top1:'胜'},'冷门预警':{status:'TRIGGERED',triggered:true,direction:'主队不胜'}}}};
 assert.equal(a.linkedDirection(match,'胜平负'),'胜');assert.equal(a.linkedDirection(match,'冷门预警'),'主队不胜');
 assert.equal(a.linkedDirection({manual_cold_warning:{status:'MANUAL_REVIEW_WARNING',direction:'主队不败'}},'冷门预警'),'主队不败');
 assert.equal(a.linkedDirection({},'胜平负'),null);assert.equal(a.linkedDirection(match,'让球'),null);
});
test('directional evidence prioritizes relevant signals and separates opposite risks',()=>{
 const items=[{...item,title:'主力缺席'},{...item,side:'away',title:'球队连胜'},{...item,title:'球队五连胜'},{...item,title:'赛程密集'},{...item,title:'球员可能缺阵'},{...item,title:'没有伤停'},{...item,side:'neutral',title:'球队连败'}];
 const out=a.linkedHighlights(items,'主队不胜');
 assert.deepEqual(out.support.map(x=>x.title),['主力缺席','球队连胜']);
 assert.deepEqual(out.risk.map(x=>x.title),['球队五连胜']);
 const home=a.linkedHighlights(items,'胜');assert.deepEqual(home.support.map(x=>x.title),['球队五连胜']);assert.equal(home.risk.length,1);
 assert.deepEqual(a.linkedHighlights(items,'平'),{support:[],risk:[]});
 assert.deepEqual(a.linkedHighlights(items,null),{support:[],risk:[]});
 assert.deepEqual(a.linkedHighlights([{...item,title:'终结三连败'},{...item,title:'未缺席'},{...item,title:'客队主力缺阵'}],'主队不胜'),{support:[],risk:[]});
 const draws=[{...item,title:'球队三连平'},{...item,side:'away',title:'连续五场无平局'}];
 assert.equal(a.linkedHighlights(draws,'平').support[0].title,'球队三连平');
 assert.equal(a.linkedHighlights(draws,'分胜负').support[0].title,'连续五场无平局');
});
test('shared cache deduplicates requests, refreshes on expiry and clears on member or day change',async()=>{
 let calls=0,now=0;const cache=a.createReadCache(async(day)=>({day,call:++calls}),()=>now,300000);
 const [x,y]=await Promise.all([cache.get('member1',day),cache.get('member1',day)]);
 assert.equal(x,y);assert.equal(calls,1);assert.equal(await cache.get('member1',day),x);
 now=300001;assert.equal((await cache.get('member1',day)).call,2);
 assert.equal((await cache.get('member2',day)).call,3);assert.equal(cache.peek('member1',day),null);
 cache.clear();assert.equal(cache.peek('member2',day),null);
 assert.equal((await cache.get('member2','2026-12-10')).call,4);
});
test('shared cache fails closed when authorization is disabled',async()=>{
 let disabled=false;const cache=a.createReadCache(async()=>{if(disabled)throw Error('MODULE_DISABLED');return d});
 await cache.get('member',day);disabled=true;
 await assert.rejects(cache.get('member',day,true),/MODULE_DISABLED/);assert.equal(cache.peek('member',day),null);
});
test('prediction linkage only mounts on the two requested modules and shares the read cache',()=>{
 const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
 assert.ok(html.includes("['胜平负','冷门预警'].includes(active)&&canSeeVipIntel()"));
 assert.ok(html.includes('appendLinkedIntel(card,match)'));
 assert.ok(html.includes('await vipIntelCache().get(memberCode,day,force)'));
 assert.ok(html.includes('sharedVipIntel?.clear();linkedIntelSlots=[]'));
});

test('fusion uses published directions only and preserves restricted margin access',()=>{
 const match={prediction:{status:'PREDICTED',modules:{'胜平负':{top2:['胜','平'],probabilities:{胜:0.6,平:0.25,负:0.15}},'让球':{handicap:-1,top2:['让胜','让平']},'半全场':{top3:['胜-胜','平-胜']},'冷门预警':{direction:'主队不胜'},'今日优选':{top2:['胜','平']},'市场行为研判':{direction:'胜'}}}};
 const options={marginPicks:[{label:'主队最多输 1 球'}],coldPublished:true};
 assert.deepEqual(a.publishedModelSummary(match,options).map(x=>x.name),['胜平负','让球胜平负','半全场','冷门预警']);
 const rows=a.publishedModelSummary(match,{...options,marginAllowed:true});assert.equal(rows.find(x=>x.name==='胜平负').detail,'主胜 60.0% · 平局 25.0% · 客胜 15.0%');assert.ok(rows.some(x=>x.name==='分差研判'));
 assert.ok(!a.publishedModelSummary(match,{}).some(x=>x.name==='冷门预警'));
 assert.deepEqual(a.publishedModelSummary({prediction:{status:'PENDING',modules:match.prediction.modules}},{}),[]);
});
test('lazy fixture and full details mount once on expansion',()=>{
 const original=global.document;
 const node=tag=>({tag,children:[],style:{},dataset:{},open:false,textContent:'',events:{},addEventListener(k,cb){this.events[k]=cb},append(...xs){this.children.push(...xs)},replaceChildren(...xs){this.children=xs}});
 global.document={createElement:node,createDocumentFragment:()=>node('fragment')};
 try{
  const root=node('root'),rows=a.normalize(d,[m],day);
  rows[0].modelSummary=[{name:'胜平负',value:'主胜',detail:'主胜 60.0%'}];
  a.render(root,rows,()=>{},{lazy:true});
  const detail=root.children[0].children[0].children[0],body=detail.children[1];
  assert.equal(body.children.length,0);
  detail.open=true;detail.events.toggle();const count=body.children.length;assert.ok(count>0);
  detail.events.toggle();assert.equal(body.children.length,count);
  const all=x=>[x,...x.children.flatMap(all)];
  assert.ok(all(body).some(x=>x.textContent==='九十刻度模型研判'));
  const fold=all(body).find(x=>x.className==='vip-intel-fold');assert.equal(fold.children[1].children.length,0);
  fold.open=true;fold.events.toggle();assert.ok(all(fold).some(x=>x.textContent==='<b>test</b>'));
 }finally{global.document=original}
});

test('compact coverage and match phases use verified results and actual kickoff without guessing',()=>{
 const now=Date.parse('2026-12-09T16:30:00Z');
 assert.equal(a.fixturePhase(m,now),'upcoming');
 assert.equal(a.fixturePhase({...m,kickoff:'2026-12-09 20:00'},now),'started');
 assert.equal(a.fixturePhase({...m,settlement:{ft:'1:0'}},now),'finished');
 assert.equal(a.fixturePhase({...m,supabase_verified_score:{ft:'0:0'}},now),'finished');
 assert.deepEqual(a.coverage([{count:3,structured:{comparisons:{strength:{home:60,away:40}}}},{count:0,structured:{comparisons:{},tables:{}}},{count:0}]),{total:3,basic:1,intel:3});
});
test('compact workspace keeps original permission gate, snapshot summary, lazy detail and excluded modules',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../assets/engine4-vip-intel-v1.js'),'utf8');
 assert.ok(html.includes('20261213-unified-v5'));
 assert.ok(html.includes('createWorkspace(root,{fixture:'));
 assert.ok(html.includes('marginAllowed?marginPrediction(m):[]'));
 assert.ok(html.includes('vipIntelWorkspace=null'));
 assert.ok(js.includes("filter='upcoming'"));
 assert.ok(js.includes("render(temp,[r],()=>{},{lazy:true})"));
 assert.ok(js.includes('renderSixFactors(page,r)'));
 assert.ok(js.includes('detail.replaceChildren(back,header,page)'));
 assert.ok(!js.includes('function applyTab()'));
});

test('server six-factor summaries are strictly whitelisted and not fabricated',()=>{
 const h={name:'交锋',kind:'distribution',label:'近5次正式交锋赛果分布',values:[40,20,40],note:'2胜1平2负',private_formula:'never display'};
 assert.deepEqual(a.normalizeFactors([h,{name:'机构',kind:'qualitative',note:'no'}]),[{name:h.name,kind:h.kind,label:h.label,values:h.values,note:h.note}]);
 for(const values of [[40,20,39],[-1,51,50],[40.2,20,39.8],[40,20,40,0],['40',20,40]])assert.deepEqual(a.normalizeFactors([{...h,values}]),[]);
 assert.deepEqual(a.normalizeFactors([h,h]),[]);
 assert.deepEqual(a.normalizeFactors([{name:'阵容',kind:'qualitative',note:'含疑似伤病',values:[50,0,50]}]),[{name:'阵容',kind:'qualitative',note:'含疑似伤病'}]);
 const normalized=a.normalize({...d,matches:[{...f,six_factors:[h]}]},[m],day);
 assert.equal(normalized[0].sixFactors.length,1);
 const mismatch=a.normalize({...d,matches:[{...f,six_factors:[h]}]},[m],day)[0];
 assert.equal(mismatch.sixFactors[0].values.reduce((a,b)=>a+b,0),100);
});
test('customer view shows only supported factors and omits empty factor sections',()=>{
 const original=global.document;
 const node=tag=>({tag,children:[],style:{},dataset:{},textContent:'',append(...xs){this.children.push(...xs)}});
 global.document={createElement:node};
 try{
  const root=node('root');
  a.renderSixFactors(root,{sixFactors:[{name:'人气',kind:'distribution',label:'必发成交比例',values:[23,21,56],note:'人气不等于赛果概率。'},{name:'状态',kind:'unavailable',note:'后台缺数'}]});
  const all=x=>[x,...x.children.flatMap(all)];
  assert.equal(all(root).filter(x=>x.className==='intel-six-row').length,1);
  assert.equal(all(root).filter(x=>x.className==='intel-six-bar').length,1);
  assert.ok(all(root).some(x=>x.textContent==='56%'));
  assert.ok(!all(root).some(x=>['状态','后台缺数','证据不足','暂无可核验资料，暂不量化。'].includes(x.textContent)));
  assert.ok(all(root).some(x=>x.textContent==='赛前要素分析'));
  const empty=node('root');
  assert.equal(a.renderSixFactors(empty,{sixFactors:[{name:'状态',kind:'unavailable',note:'后台缺数'}]}),null);
  assert.equal(empty.children.length,0);
  const qualitative=node('root');
  a.renderSixFactors(qualitative,{sixFactors:[{name:'阵容',kind:'qualitative',note:'主力中卫停赛'}]});
  assert.ok(all(qualitative).some(x=>x.textContent==='主力中卫停赛'));
  assert.ok(!all(qualitative).some(x=>x.className==='intel-six-legend'||x.className==='intel-six-bar'));
 }finally{global.document=original}
});

test('customer match detail removes repetitive placeholders without hiding real analysis',()=>{
 const original=global.document;
 const matches=(n,s)=>s.includes('.')?s.split('.').slice(1).every(x=>n.classList.contains(x)):s===n.tag;
 function node(tag){
  const n={tag,children:[],className:'',style:{},dataset:{},textContent:'',
   append(...items){for(const x of items){x.remove();x.parent=this;this.children.push(x)}},
   remove(){if(this.parent){this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null}},
   replaceChildren(...items){for(const x of [...this.children])x.remove();this.append(...items)},
   insertBefore(x,before){x.remove();x.parent=this;const i=this.children.indexOf(before);this.children.splice(i<0?this.children.length:i,0,x)},
   get firstElementChild(){return this.children[0]},getBoundingClientRect(){return{height:0,bottom:0}},
   setAttribute(){},addEventListener(){},
   querySelectorAll(s){
    const flat=this.children.flatMap(x=>[x,...x.querySelectorAll('*')]);
    if(s==='*')return flat;
    if(s.startsWith(':scope > '))return this.children.filter(x=>matches(x,s.slice(9)));
    return flat.filter(x=>s.split(',').some(p=>{
     const parts=p.trim().split(/\s+/);
     if(!matches(x,parts.pop()))return false;
     let a=x.parent;while(parts.length&&a){if(matches(a,parts[parts.length-1]))parts.pop();a=a.parent}
     return !parts.length;
    }));
   },
   querySelector(s){return this.querySelectorAll(s)[0]},
   classList:{contains(c){return n.className.split(' ').includes(c)},toggle(c,on){if(on&&!this.contains(c))n.className+=' '+c;}}
  };
  return n;
 }
 global.document={createElement:node,createDocumentFragment:()=>node('fragment')};
 try{
  const root=node('root'),r={match:m,count:0,intel:[],sixFactors:[]};
  const app=a.createWorkspace(root,{fixture(){},signature:x=>JSON.stringify(x),clock:()=>Date.parse('2026-12-09T08:00:00Z'),scroll:()=>0,go(){}});
  const current=()=>root.querySelector('.intel-detail-unified');
  app.update([r]);
  const labels=root.querySelector('.intel-work-list').querySelectorAll('*').map(x=>x.textContent);
  assert.ok(labels.includes('情报待更新'));
  assert.ok(labels.includes('查看分析 ›'));
  assert.ok(!labels.includes('资料待补充'));
  const timing=root.querySelector('.intel-work-list').firstElementChild;
  assert.ok(timing.classList.contains('intel-pregame-notice'));
  assert.equal(timing.firstElementChild.textContent,'赛前说明');
  assert.equal(timing.children[1].textContent,'比赛日 12:00（北京时间）起，赛前量化信息分批更新，赛后冻结存档。');
  app.open(m.source_id);
  assert.equal(current().children.length,1);
  assert.equal(current().firstElementChild.textContent,'赛前分析待更新');
  app.update([{...r,count:1,intel:[item],structured:{comparisons:{strength:{home:62,away:50,scale_max:100}}}}]);
  const texts=current().querySelectorAll('*').map(x=>x.textContent);
  assert.ok(texts.includes('核心情报提点'));
  assert.ok(texts.includes('基本面实力对比'));
  assert.ok(texts.includes('详细赛事资料'));
  assert.ok(!texts.some(s=>s.startsWith('暂无')));
 }finally{global.document=original}
});
