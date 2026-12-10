const {test}=require('node:test');const assert=require('node:assert/strict');const a=require('../assets/engine4-vip-intel-v1.js');
const day='2026-12-09', m={source_id:'1',match_no:'001',home:'H',away:'A',league:'L',kickoff:'2026-12-10 01:00'},item={side:'home',category:'伤停',title:'test',body:'<b>test</b>',captured_at:'2026-12-09T16:00:00Z'},f={match_id:'1',match_no:'001',sale_day:day,home_team:'H',away_team:'A',league:'L',kickoff_at:'2026-12-09T17:00:00Z',used_in_model:false,count:1,captured_at:item.captured_at,items:[item]},d={ok:true,sale_day:day,match_count:1,count:1,used_in_model:false,matches:[f]};
test('identity, count, duplicate, shadow, text and raw categories',()=>{assert.equal(a.normalize(d,[m],day)[0].intel[0].body,'<b>test</b>');for(const x of [{...d,ok:false},{...d,count:2},{...d,matches:[{...f,count:2}]},{...d,match_count:2,matches:[f,f]},{...d,matches:[{...f,away_team:'X'}]},{...d,matches:[{...f,used_in_model:true}]}])assert.throws(()=>a.normalize(x,[m],day));});
test('no credentials, no-store and disabled/rate-limit errors',async()=>{for(const status of [403,429,503])await assert.rejects(a.read(day,null,async()=>({ok:false,status})));assert.equal((await a.read(day,null,async(u,o)=>{assert.equal(o.cache,'no-store');assert.equal(o.credentials,'omit');assert.equal(o.headers,undefined);assert.ok(u.includes('sale_day='));return {ok:true,json:async()=>d}})).ok,true)});

test('source attribution and optional structured content preserved without fabrication',()=>{const plain=a.normalize(d,[m],day)[0];assert.equal(plain.intel[0].source,'拉澳');assert.equal(plain.structured,undefined);const structured={comparisons:{strength:{home:60,away:50,scale_max:100}}};const out=a.normalize({...d,matches:[{...f,structured}]},[m],day)[0];assert.deepEqual(out.structured,structured);});

test('compact attribution and original text render safely without displaying capture time',()=>{
 const original=global.document;
 const node=tag=>({tag,children:[],style:{},textContent:'',append(...xs){this.children.push(...xs)},replaceChildren(...xs){this.children=xs}});
 global.document={createElement:node,createDocumentFragment:()=>node('fragment')};
 try{
  const root=node('root'), rows=a.normalize(d,[m],day);
  a.render(root,rows,(summary,match)=>{const x=node('span');x.textContent=match.home+' vs '+match.away;summary.append(x)});
  const flatten=x=>[x,...x.children.flatMap(flatten)];
  const all=flatten(root),texts=all.map(x=>x.textContent);
  assert.ok(texts.includes('H vs A'));
  assert.ok(texts.includes('主队情报'));
  assert.ok(texts.includes('伤停'));
  assert.ok(texts.includes('test'));
  assert.ok(all.some(x=>x.tag==='p'&&x.textContent==='<b>test</b>'));
  assert.ok(texts.includes('1条情报'));
  assert.ok(!texts.some(s=>s.startsWith('来源：')));
  assert.ok(!texts.includes('来源：拉澳'));
  assert.equal(texts.filter(s=>s==='资料提供：拉澳').length,1);
  assert.ok(all.some(x=>x.tag==='footer'&&x.textContent==='资料提供：拉澳'));
  const multiple=node('root');a.render(multiple,[rows[0],rows[0]],()=>{});
  assert.equal(flatten(multiple).filter(x=>x.textContent.startsWith('来源：')).length,0);
  assert.equal(flatten(multiple).filter(x=>x.textContent==='资料提供：拉澳').length,1);
  const empty=node('root');a.render(empty,[],()=>{});
  assert.ok(!flatten(empty).some(x=>x.tag==='footer'));
  assert.ok(!texts.some(s=>/采集|2026\/12\/10|00:00|北京时间/.test(s)));
  assert.equal(rows[0].captured_at,f.captured_at);
  assert.equal(rows[0].intel[0].captured_at,item.captured_at);
  assert.ok(!texts.some(s=>s.includes('第三方资料，未独立核实')));
 }finally{global.document=original}
});

test('prematch module uses the exact short disclaimer',()=>{const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');const section=html.split('async function renderVipIntel(){')[1].split('function navigation(){')[0];assert.ok(section.includes("$('fixture-explanation').textContent='赛前情报仅供参考。';"));assert.ok(!section.includes('采集时间'));});
