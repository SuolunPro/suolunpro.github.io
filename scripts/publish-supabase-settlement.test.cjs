const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateResults}=require('./publish-supabase-settlement.cjs');
const day='2026-11-21';
const match={match_no:'001',fotmob_match_id:5803665};
const row={match_no:'001',fotmob_match_id:5803665,ft:'2:2',ht:'1:0',independent_verified:true};
test('verified external fixture matches daily record',()=>assert.equal(validateResults(day,[match],[row]).size,0));
test('duplicate numbers fail before publication',()=>assert.throws(()=>validateResults(day,[match,match],[row])));
test('duplicate source results fail before publication',()=>assert.throws(()=>validateResults(day,[match],[row,row])));
test('external ID mismatch requires review',()=>assert.ok(validateResults(day,[match],[{...row,fotmob_match_id:1}]).has('001')));
test('conflicting score requires review',()=>assert.ok(validateResults(day,[{...match,settlement:{ft:'0:0',ht:'0:0'}}],[row]).has('001')));
test('repeated verified score passes unchanged',()=>assert.equal(validateResults(day,[{...match,settlement:{ft:'2:2',ht:'1:0'}}],[row]).size,0));

test('reviewed lottery fixture links to its exact independent match',()=>{
 const aliasDay='2026-11-27';
 const fixture={match_no:'011',source_id:'sale-board:2026-11-27:011',
  home:'哥伦布',away:'迈阿密国际',kickoff:'2026-11-28 09:00'};
 const verified={match_no:'011',fotmob_match_id:6580842,ft:'1:0',ht:'0:0',independent_verified:true};
 assert.equal(validateResults(aliasDay,[fixture],[verified]).size,0);
 assert.ok(validateResults(aliasDay,[{...fixture,kickoff:'2026-11-28 10:00'}],[verified]).has('011'));
 assert.ok(validateResults(aliasDay,[fixture],[{...verified,fotmob_match_id:123}]).has('011'));
});

const {confirmOutage}=require('./publish-github-recovery.cjs');
test('GitHub recovery needs three consecutive outage responses', async () => {
 const wait=async()=>{};
 let calls=0;
 await confirmOutage(day,async()=>{
  calls++;
  return new Response('exceed_egress_quota',{status:402});
 },wait);
 assert.equal(calls,3);
 const checks=[503,503,200];
 await assert.rejects(confirmOutage(day,async()=>new Response('',{status:checks.shift()}),wait));
 for(const code of [200,401,404,429]){
  await assert.rejects(confirmOutage(day,async()=>new Response('',{status:code}),wait));
 }
});
