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
import {webcrypto} from 'node:crypto';
function sessionHarness(status=200,{callback=false,stored=false,sendStatus=200}={}){
  const events=[],calls=[],store=new Map(),local=new Map();
  const window={dispatchEvent:e=>events.push(e.detail.state)};
  if(stored)store.set('ninety_engine4_admin_session_v1',JSON.stringify({access_token:'test-user-jwt',refresh_token:'test-refresh',expires_at:Date.now()+3600000}));
  if(callback)local.set('ninety_engine4_admin_pkce_v1',JSON.stringify({email:'877229723@qq.com',verifier:'a'.repeat(43),created:Date.now()}));
  const fetch=async(url,options)=>{calls.push({url,options});if(url.includes('/auth/v1/token'))return {ok:true,json:async()=>({access_token:'test-user-jwt',refresh_token:'test-refresh',expires_in:3600})};if(url.includes('/auth/v1/otp'))return {ok:sendStatus===200,status:sendStatus};return {ok:status===200,status,json:async()=>({status:'not_available',source_id:'0',used_in_model:false})}};
  const storage=m=>({getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
  vm.runInNewContext(sessionSource,{window,fetch,sessionStorage:storage(store),localStorage:storage(local),CustomEvent:class{constructor(name,init){this.detail=init.detail}},AbortSignal,Date,URL,crypto:webcrypto,TextEncoder,btoa,location:{origin:'https://suolunpro.github.io',href:'https://suolunpro.github.io/'+(callback?'?code=test-auth-code':'')},history:{replaceState(){}}});
  return {session:window.engine4AdminSession,events,calls,store,local};
}
test('email link PKCE callback requires server administrator authorization',async()=>{const h=sessionHarness(200,{callback:true});assert.equal(await h.session.completeLink('877229723@qq.com'),true);assert.equal(await h.session.verifiedToken(),'test-user-jwt');assert.equal(h.calls.length,2);assert.equal(h.calls[1].options.headers.Authorization,'Bearer test-user-jwt');assert.equal(h.events.at(-1),'verified');assert.equal(h.session.isVerified(),true);h.session.clear();await assert.rejects(h.session.verifiedToken(),/ADMIN_AUTH_DENIED/);assert.equal(h.events.at(-1),'cleared')});
test('VIP or ordinary server rejection never becomes verified',async()=>{const h=sessionHarness(403,{callback:true});await assert.rejects(h.session.completeLink('877229723@qq.com'),/ADMIN_AUTH_DENIED/);assert.ok(!h.events.includes('verified'));await assert.rejects(h.session.verifiedToken(),/ADMIN_AUTH_DENIED/)});
test('unavailable administrator authorization fails closed',async()=>{const h=sessionHarness(503,{callback:true});await assert.rejects(h.session.completeLink('877229723@qq.com'),/ADMIN_AUTH_UNAVAILABLE/);assert.ok(!h.events.includes('verified'))});
test('existing admin session is reused without password or additional email',async()=>{const h=sessionHarness(200,{stored:true});assert.equal(await h.session.ensureToken('877229723@qq.com'),'test-user-jwt');assert.equal(h.calls.length,1);assert.ok(h.calls[0].url.endsWith('lazq_admin_fixture_v1'));assert.equal(h.session.isVerified(),true)});
test('passwordless email request uses PKCE, no registration, and fixed callback; pending deduplicates',async()=>{const h=sessionHarness();await assert.rejects(h.session.sendLink('ordinary@example.test'),/ADMIN_AUTH_DENIED/);assert.equal(h.calls.length,0);assert.equal(await h.session.sendLink('877229723@qq.com'),'sent');assert.equal(await h.session.sendLink('877229723@qq.com'),'pending');assert.equal(h.calls.length,1);const body=JSON.parse(h.calls[0].options.body);assert.equal(body.create_user,false);assert.equal(body.code_challenge_method,'s256');assert.match(body.code_challenge,/^[A-Za-z0-9_-]{43}$/);assert.equal(body.password,undefined);assert.match(h.calls[0].url,/redirect_to=https%3A%2F%2Fsuolunpro.github.io%2F/);assert.equal(h.session.isVerified(),false)});
test('email failure is not marked as sent and can retry',async()=>{const h=sessionHarness(200,{sendStatus:429});await assert.rejects(h.session.sendLink('877229723@qq.com'),/ADMIN_LINK_UNAVAILABLE/);assert.equal(h.session.linkPending(),false)});
test('no password grant or password UI and three tabs use verified guard',()=>{const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');assert.ok(!sessionSource.includes("exchange('password'"));assert.ok(!sessionSource.includes("password.type="));assert.match(html,/const canSeeAdminModules=\(\)=>isAdminCandidate\(\)&&adminVerified===true/);assert.match(html,/function canSeePickTab\(name\)\{\s*return canSeeAdminModules\(\)/);assert.match(html,/active==='胜平负'&&!previewOnly&&!match.settlement&&canSeeAdminModules\(\)/)});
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
