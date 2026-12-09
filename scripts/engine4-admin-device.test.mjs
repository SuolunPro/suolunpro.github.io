import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const source=fs.readFileSync(new URL('../assets/engine4-admin-device-v1.js',import.meta.url),'utf8');
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const secret='a'.repeat(43),activation='b'.repeat(43);
function harness({link=false,existing=false,expired=false,denied=false,local=new Map(),tab=new Map()}={}){
  const calls=[],events=[],historyCalls=[],expiry=new Date(Date.now()+86400000).toISOString();
  if(existing)local.set('ninety_engine4_scoped_device_v5',JSON.stringify({token:secret,expires:Date.now()+(expired?-1:86400000)}));
  const storage=m=>({getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
  const window={dispatchEvent:e=>events.push(e.detail.state),addEventListener(){}};
  const fetch=async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return {ok:!denied,status:denied?403:200,json:async()=>({status:body.action==='revoke'?'revoked':body.action==='fixture'?'ok':'authorized',expires_at:expiry})}};
  vm.runInNewContext(source,{window,fetch,localStorage:storage(local),sessionStorage:storage(tab),CustomEvent:class{constructor(name,init){this.detail=init.detail}},AbortSignal,Date,crypto:webcrypto,Uint8Array,btoa,location:{origin:'https://suolunpro.github.io',hash:link?'#device='+activation:'',pathname:'/',search:''},history:{replaceState:(...x)=>historyCalls.push(x)}});
  return {device:window.engine4AdminDevice,calls,events,historyCalls,local,tab};
}
test('no grant means no network access',async()=>{const h=harness();await assert.rejects(h.device.verifiedToken(),/DEVICE_REQUIRED/);assert.equal(h.calls.length,0)});
test('one click removes activation fragment and exchanges once; browser retains scoped device',async()=>{const h=harness({link:true});assert.equal(h.historyCalls.length,1);assert.equal(h.device.hasActivation(),true);await h.device.verifiedToken();assert.deepEqual(h.calls.map(x=>x.body.action),['activate','check']);assert.equal(h.calls[0].body.activation,activation);assert.equal(h.calls[0].url.includes(activation),false);assert.equal(h.device.hasActivation(),false);h.device.suspend();const next=harness({local:h.local});await next.device.verifiedToken();assert.deepEqual(next.calls.map(x=>x.body.action),['check'])});
test('denied grant is removed; expired grant cannot restore',async()=>{const h=harness({existing:true,denied:true});await assert.rejects(h.device.verifiedToken(),/DEVICE_DENIED/);assert.equal(h.local.size,0);const e=harness({existing:true,expired:true});await assert.rejects(e.device.verifiedToken(),/DEVICE_REQUIRED/);assert.equal(e.calls.length,0)});
test('only three data actions and explicit revocation',async()=>{const h=harness({existing:true});await h.device.read('handicap',{sale_day:'2026-12-09'});await h.device.read('featured',{sale_day:'2026-12-09'});await h.device.read('fixture',{source_id:'123'});await assert.rejects(h.device.read('sync'),/DEVICE_DENIED/);await h.device.revoke();assert.equal(h.local.size,0);assert.deepEqual(h.calls.map(x=>x.body.action),['check','handicap','featured','fixture','check','revoke'])});
test('no email form and read capability is separate from true admin',()=>{assert.ok(!html.includes('获取验证码'));assert.ok(!html.includes('邮箱验证码确认'));assert.match(html,/const canSeeAdminModules=\(\)=>isAdminCandidate\(\)&&adminVerified===true/);assert.match(html,/const canSeePrivateReadModules=\(\)=>isAdminCandidate\(\)&&\(adminVerified===true\|\|deviceVerified===true\)/);assert.match(html,/if\(deviceVerified\)\{\s*const action=endpoint===featuredDataUrl\?'featured':endpoint===handicapAdminDataUrl\?'handicap':null/);assert.ok(!source.includes('service_role'))});
