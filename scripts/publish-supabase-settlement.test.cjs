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

test('production audit can supply a missing frozen FotMob ID',()=>{
 const frozen={...match,fotmob_match_id:null};
 const staged={...row,source:'supabase_verified_audit',published_settlement_present:false};
 assert.equal(validateResults(day,[frozen],[staged]).size,0);
 assert.ok(validateResults(day,[frozen],[{...staged,source:'unknown'}]).has('001'));
 assert.ok(validateResults(day,[match],[{...staged,fotmob_match_id:123}]).has('001'));
});

test('automatic backup accepts the same frozen fixture and rejects drift',()=>{
 const fixture={source_id:'502993880',home:'莱切',away:'亚特兰大',kickoff:'2026-12-01 01:30'};
 const frozen={match_no:'001',...fixture,fotmob_away_team_id:8524};
 const verified={...row,source:'github_fotmob_independent',fixture,
  fotmob_home_team_id:9888,fotmob_away_team_id:8524};
 assert.equal(validateResults('2026-11-30',[frozen],[verified]).size,0);
 assert.ok(validateResults('2026-11-30',[frozen],[{...verified,fotmob_away_team_id:7}]).has('001'));
 assert.ok(validateResults('2026-11-30',[{...frozen,kickoff:'2026-11-30 01:30'}],[verified]).has('001'));
});

const {findQiulaileFixture}=require('../supabase/functions/ninety-settlement-compare-v1/qiulaile-fixture.ts');
const crossedDay='2026-11-30';
const frozen004={match_no:'004',source_id:'sale-board:2026-11-30:004',source_url:'https://trade.500.com/jczq/',
 home:'西班牙人',away:'赫塔费',league:'西甲',kickoff:'2026-12-01 04:00'};
const source004={id:'503013776',matchTypeValue:0,displayNo:'周一 004',home:'西班牙人',away:'赫塔菲',
 league:'西甲',dayLabel:'2026 - 12 - 01 周二',kickoff:'04:00'};

test('number fallback verifies a missing ID, verified alias and midnight rollover',()=>{
 const match=findQiulaileFixture(crossedDay,frozen004,[source004]);
 assert.equal(match.fixture.id,'503013776');
 assert.equal(match.identity.sale_day,crossedDay);
 assert.equal(match.identity.away,'赫塔费');
 assert.equal(findQiulaileFixture(crossedDay,{...frozen004,source_id:null},[source004]).fixture.id,source004.id);
});

test('number fallback rejects conflicts and duplicate fixture candidates',()=>{
 for(const edit of [
  {displayNo:'周二 004'}, {displayNo:'周一 005'}, {dayLabel:'2026 - 12 - 08 周二'},
  {kickoff:'04:01'}, {league:'西乙'}, {home:'赫塔菲',away:'西班牙人'}, {away:'赫塔'},
  {matchTypeValue:null},
 ]){
  assert.equal(findQiulaileFixture(crossedDay,frozen004,[{...source004,...edit}]),null);
 }
 assert.equal(findQiulaileFixture(crossedDay,frozen004,[source004,{...source004,id:'987654'}]),null);
 assert.equal(findQiulaileFixture(crossedDay,{...frozen004,source_id:'987654'},[source004]),null);
 assert.equal(findQiulaileFixture(crossedDay,{...frozen004,source_id:'503013776'},[source004]).identity,null);
});

test('publisher requires number verification proof bound to the frozen fixture',()=>{
 const frozen={...frozen004,predicted_at:'2026-11-30T13:34:00Z',prediction:{status:'PREDICTED'}};
 const verified={match_no:'004',source:'qiulaile_lottery_identity',qiulaile_id:source004.id,
  independent_verified:true,ft:'0:0',ht:'0:0',fixture_identity:findQiulaileFixture(crossedDay,frozen,[source004]).identity};
 assert.equal(validateResults(crossedDay,[frozen],[verified]).size,0);
 assert.ok(validateResults('2026-12-01',[frozen],[verified]).has('004'));
 assert.ok(validateResults(crossedDay,[{...frozen,away:'莱切'}],[verified]).has('004'));
 assert.ok(validateResults(crossedDay,[frozen],[{...verified,fixture_identity:null}]).has('004'));
 assert.ok(validateResults(crossedDay,[{...frozen,settlement:{ft:'1:0',ht:'0:0'}}],[verified]).has('004'));
});

test('mirror can fill a missing slot but cannot settle a conflicting direct slot',()=>{
 assert.equal(findQiulaileFixture(crossedDay,frozen004,[],[source004]).fromMirror,true);
 assert.equal(findQiulaileFixture(crossedDay,frozen004,[{...source004,away:'莱切'}],[source004]),null);
 assert.equal(findQiulaileFixture(crossedDay,frozen004,[source004,source004],[source004]),null);
});

const {lotterySources,qiulaileResult,sportteryResult}=require('../supabase/functions/ninety-settlement-compare-v1/lottery-results.ts');
const asiaDay='2026-12-01';
const asiaMatch={match_no:'001',source_id:'503068897',source_url:'https://qiulaile.vip/api/matches?matchType=0&mode=full',
 home:'浦项制铁',away:'上海海港',league:'亚冠精英',kickoff:asiaDay+' 18:00'};
const asiaResult={id:'503068897',matchTypeValue:0,displayNo:'周二 001',dayLabel:'2026 - 12 - 01 周二',
 home:asiaMatch.home,away:asiaMatch.away,league:asiaMatch.league,kickoff:'18:00',state:'finished',
 statusText:'完',scoreText:'2:1 (2:0)',halfScoreText:'半 2:0',homeScore:2,awayScore:1,gameGroupName:'A组'};
const officialResult={matchId:2043181,matchNumStr:'周二001',matchDate:asiaDay,matchTime:'18:00:00',
 homeTeam:asiaMatch.home,awayTeam:asiaMatch.away,matchResultStatus:2,sectionsNo999:'2:1',sectionsNo1:'2:0'};

test('Qiulaile verifies league-stage matches and rejects extra time, missing phase and identity conflicts',()=>{
 assert.equal(qiulaileResult(asiaDay,asiaMatch,[asiaResult]).ft,'2:1');
 assert.equal(qiulaileResult(asiaDay,asiaMatch,[{...asiaResult,overtimeInfo:'加时'}]),null);
 assert.equal(qiulaileResult(asiaDay,asiaMatch,[{...asiaResult,gameGroupName:''}]),null);
 assert.equal(qiulaileResult(asiaDay,asiaMatch,[{...asiaResult,away:'上海申花'}]),null);
 const fallback={...asiaMatch,source_id:'sale-board:'+asiaDay+':001'};
 assert.equal(qiulaileResult(asiaDay,fallback,[asiaResult]).source,'qiulaile_lottery_identity');
});

test('official results require unique teams, kickoff and lottery date/number',()=>{
 assert.equal(sportteryResult(asiaDay,asiaMatch,[officialResult]).ht,'2:0');
 for(const rows of [[officialResult,officialResult],[{...officialResult,matchResultStatus:0}],
  [{...officialResult,matchTime:'18:15'}],[{...officialResult,matchNumStr:'周三001'}],
  [{...officialResult,sectionsNo1:'3:0'}]]){
  assert.equal(sportteryResult(asiaDay,asiaMatch,rows),null);
 }
 const crossDay={...asiaMatch,kickoff:'2026-12-02 01:00'};
 assert.equal(sportteryResult(asiaDay,crossDay,[{...officialResult,matchDate:'2026-12-02',matchTime:'01:00'}]).ft,'2:1');
});

test('official feed recovers when both Qiulaile transports fail, failure reports remain actionable',async()=>{
 const calls=[];
 const fetcher=async url=>{
  calls.push(url);
  return url.includes('sporttery.cn')?Response.json({errorCode:'0',value:{matchResult:[officialResult]}}):
   new Response(null,{status:503});
 };
 const recovered=await lotterySources(fetcher)(asiaDay,asiaMatch);
 assert.equal(recovered.result.source,'sporttery_official');
 assert.deepEqual(recovered.issues,['QIULAILE_DIRECT_HTTP_503','QIULAILE_MIRROR_HTTP_503','QIULAILE_UNCONFIRMED']);
 assert.equal(calls.length,4);
 assert.equal(calls[0],calls[1]);
 const down=await lotterySources(async()=>new Response(null,{status:401}))(asiaDay,asiaMatch);
 assert.equal(down.result,null);
 assert.ok(down.issues.includes('SPORTTERY_HTTP_401'));
});

test('Qiulaile recovery does not depend on FotMob or Sporttery being reachable',async()=>{
 const calls=[];
 const found=await lotterySources(async url=>{
  calls.push(url);
  return Response.json({matches:[asiaResult]});
 })(asiaDay,asiaMatch);
 assert.equal(found.result.source,'qiulaile_frozen_fixture');
 assert.deepEqual(found.issues,[]);
 assert.equal(calls.length,1);
});

test('GitHub publisher reuses the response fetched during the same run',async()=>{
 const resolve=lotterySources(async()=>assert.fail('Unexpected network request'),[],[asiaResult]);
 const result=await resolve(asiaDay,asiaMatch);
 assert.equal(result.result.transport,'direct');
 assert.equal(result.result.ft,'2:1');
});

test('a directly identified postponement is deferred without recording a score',async()=>{
 const response={matches:[{...asiaResult,state:'upcoming',statusText:'推迟',scoreText:'0:0 (0:0)'}]};
 const check=await lotterySources(async()=>Response.json(response))(asiaDay,asiaMatch);
 assert.equal(check.result,null);
 assert.equal(check.deferred,'POSTPONED');
});

test('fresh mirrored postponement defers, stale postponement still retries',async()=>{
 const postponed={...asiaResult,state:'upcoming',statusText:'推迟'};
 const failed=async()=>new Response(null,{status:503});
 const fresh={...postponed,postponement_observed_at:new Date().toISOString()};
 const stale={...postponed,postponement_observed_at:'2026-01-01T00:00:00Z'};
 assert.equal((await lotterySources(failed,[fresh])(asiaDay,asiaMatch)).deferred,'POSTPONED');
 assert.equal((await lotterySources(failed,[stale])(asiaDay,asiaMatch)).deferred,undefined);
});
