import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
const {sameFixture,readFixture,validSource}=createRequire(import.meta.url)('../assets/engine4-lazq-admin-v1.js');
const match={source_id:'123',match_no:'001',home:'H',away:'A',league:'L',kickoff:'2026-12-10 01:00'};
const day='2026-12-09';
const good={status:'ok',source_id:'123',used_in_model:false,identity:{...match,sale_day:day}};
test('strict source and identity',()=>{assert.ok(sameFixture(good,match,day));assert.ok(!sameFixture({...good,identity:{...good.identity,away:'X'}},match,day));assert.ok(!sameFixture({...good,used_in_model:true},match,day));assert.ok(!sameFixture(good,match,'2026-12-08'));assert.ok(!validSource('sporttery:12'))});
test('only user bearer and public key; no store',async()=>{let called=false;const result=await readFixture('123','user-token',async(url,options)=>{called=true;assert.ok(url.endsWith('/lazq_admin_fixture_v1'));assert.equal(options.headers.Authorization,'Bearer user-token');assert.equal(options.cache,'no-store');assert.equal(options.headers['x-lazq-engine4-token'],undefined);assert.deepEqual(JSON.parse(options.body),{p_source:'123'});return {ok:true,json:async()=>good}});assert.ok(called);assert.deepEqual(result,good)});
test('no auth or invalid source never calls network',async()=>{const fail=()=>{throw Error('NETWORK_UNEXPECTED')};await assert.rejects(readFixture('123','',fail),/ADMIN_AUTH_DENIED/);await assert.rejects(readFixture('bad','token',fail),/ADMIN_AUTH_DENIED/)});
test('authorization and transport errors fail closed',async()=>{await assert.rejects(readFixture('123','token',async()=>({ok:false,status:403})),/ADMIN_AUTH_DENIED/);await assert.rejects(readFixture('123','token',async()=>({ok:false,status:503})),/LAZQ_UNAVAILABLE/);await assert.rejects(readFixture('123','token',async()=>({ok:true,json:async()=>({...good,used_in_model:true})})),/LAZQ_UNAVAILABLE/)});
test('empty data accepted only with matched source and false model flag',async()=>{const data={status:'not_available',source_id:'123',used_in_model:false,basic:null,intel:[],market:[]};assert.deepEqual(await readFixture('123','token',async()=>({ok:true,json:async()=>data})),data);await assert.rejects(readFixture('123','token',async()=>({ok:true,json:async()=>({...data,source_id:'456'})})),/LAZQ_UNAVAILABLE/)});

import fs from 'node:fs';
import vm from 'node:vm';
const sessionSource=fs.readFileSync(new URL('../assets/engine4-admin-session-v1.js',import.meta.url),'utf8');
const uiSource=fs.readFileSync(new URL('../assets/engine4-lazq-admin-v1.js',import.meta.url),'utf8');
function sessionHarness(status=200){
  const events=[],calls=[],store=new Map();
  const window={dispatchEvent:e=>events.push(e.detail.state)};
  const fetch=async(url,options)=>{calls.push({url,options});if(url.includes('/auth/v1/token'))return {ok:true,json:async()=>({access_token:'test-user-jwt',refresh_token:'test-refresh',expires_in:3600})};return {ok:status===200,status,json:async()=>({status:'not_available',source_id:'0',used_in_model:false})}};
  vm.runInNewContext(sessionSource,{window,fetch,sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},CustomEvent:class{constructor(name,init){this.detail=init.detail}},AbortSignal,Date});
  return {session:window.engine4AdminSession,events,calls,store};
}
test('global sign-in requires live server administrator authorization',async()=>{const h=sessionHarness();await h.session.signIn('admin@example.test','test-only');assert.equal(await h.session.verifiedToken(),'test-user-jwt');assert.equal(h.calls.length,2);assert.equal(h.calls[1].options.headers.Authorization,'Bearer test-user-jwt');assert.equal(h.events.at(-1),'verified');h.session.clear();await assert.rejects(h.session.verifiedToken(),/ADMIN_AUTH_DENIED/);assert.equal(h.events.at(-1),'cleared')});
test('valid login but VIP or ordinary server rejection never becomes verified',async()=>{const h=sessionHarness(403);await assert.rejects(h.session.signIn('vip@example.test','test-only'),/ADMIN_AUTH_DENIED/);assert.ok(!h.events.includes('verified'));await assert.rejects(h.session.verifiedToken(),/ADMIN_AUTH_DENIED/)});
test('unavailable administrator authorization fails closed',async()=>{const h=sessionHarness(503);await assert.rejects(h.session.signIn('admin@example.test','test-only'),/ADMIN_AUTH_UNAVAILABLE/);assert.ok(!h.events.includes('verified'))});
function uiHarness(verify){
  const nodes=[],listeners={};
  function node(tag){return {tag,children:[],dataset:{},style:{},isConnected:true,append(...children){this.children.push(...children)},querySelector(){return null},addEventListener(){},remove(){this.removed=true}}}
  const document={createElement:tag=>{const n=node(tag);nodes.push(n);return n},querySelectorAll:()=>nodes.filter(n=>n.dataset.lazqAdminDetail)};
  const window={engine4AdminSession:{verifiedToken:verify},addEventListener:(name,cb)=>listeners[name]=cb};
  vm.runInNewContext(uiSource,{window,document});return {window,nodes,listeners,card:node('article')};
}
test('ordinary or VIP candidate excluded before any private DOM creation',async()=>{const h=uiHarness(()=>{throw Error('must not call')});await h.window.engine4LazqAdmin.mount(h.card,match,day,{allowed:()=>false});assert.equal(h.nodes.length,0);assert.equal(h.card.children.length,0)});
test('unverified candidate never renders title, form, or placeholder',async()=>{const h=uiHarness(async()=>{throw Error('ADMIN_AUTH_DENIED')});await h.window.engine4LazqAdmin.mount(h.card,match,day,{allowed:()=>true});assert.equal(h.nodes.length,0)});
test('verified session alone creates private title; logout removes private DOM',async()=>{const h=uiHarness(async()=> 'user-token');await h.window.engine4LazqAdmin.mount(h.card,match,day,{allowed:()=>true});assert.equal(h.card.children.length,1);assert.equal(h.card.children[0].children[0].textContent,'赛前深度情报');assert.ok(!h.nodes.some(n=>['form','input','button'].includes(n.tag)));h.listeners['engine4-admin-session-change']({detail:{state:'cleared'}});assert.equal(h.card.children[0].removed,true)});
test('pending authorization cannot render after account change',async()=>{let allow=true,resolve;const h=uiHarness(()=>new Promise(r=>resolve=r));const p=h.window.engine4LazqAdmin.mount(h.card,match,day,{allowed:()=>allow});allow=false;resolve('user-token');await p;assert.equal(h.nodes.length,0)});
