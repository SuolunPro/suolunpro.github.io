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

test('Australia A-League exact lottery fixture accepts 澳超/澳洲甲 aliases but rejects other identity drift',()=>{
 const saleDay='2026-12-27';
 const frozen={match_no:'002',source_id:'503041421',source_url:'https://trade.500.com/jczq/',
  home:'阿德莱德',away:'中央海岸',league:'澳超',kickoff:saleDay+' 17:00'};
 const row={id:'503041421',matchTypeValue:0,displayNo:'周日 002',dayLabel:'2026 - 12 - 27 周日',
  home:frozen.home,away:frozen.away,league:'澳洲甲',kickoff:'17:00',state:'finished',
  statusText:'完',scoreText:'3:0 (1:0)',halfScoreText:'半 1:0',homeScore:3,awayScore:0,overtimeInfo:''};
 const result=qiulaileResult(saleDay,frozen,[row]);
 assert.equal(result.ft,'3:0');
 assert.equal(result.ht,'1:0');
 assert.equal(result.source,'qiulaile_frozen_fixture');
 assert.equal(qiulaileResult(saleDay,frozen,[],[row]).ft,'3:0');
 for(const edit of [{league:'澳女联'},{league:'澳洲乙'},{home:row.away,away:row.home},
  {id:'503041420'},{displayNo:'周日 001'},{kickoff:'15:00'},{dayLabel:'2026 - 12 - 26 周六'},
  {state:'live'},{statusText:'中'},{homeScore:2}]){
  assert.equal(qiulaileResult(saleDay,frozen,[{...row,...edit}]),null);
 }
 assert.equal(qiulaileResult(saleDay,frozen,[row,row]),null);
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

test('Qiulaile verifies a marked European league-stage fixture independently of halftime',()=>{
 const fixture={...asiaMatch,league:'欧冠杯'};
 const row={...asiaResult,league:fixture.league};
 assert.equal(qiulaileResult(asiaDay,fixture,[],[row]).transport,'github_mirror');
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,scoreText:'2:1',halfScoreText:''}]).ht,null);
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,halfScoreText:'半 1:0'}]).ft,'2:1');
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,gameGroupName:'淘汰赛'}]),null);
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,overtimeInfo:'加时'}]),null);
});

test('Qiulaile English Championship alias still requires the exact sale slot and kickoff',()=>{
 const fixture={...asiaMatch,source_id:'sale-board:'+asiaDay+':001',league:'英冠',
  home:'女王巡游',away:'伍尔弗汉普顿'};
 const row={...asiaResult,league:fixture.league,home:fixture.home,away:'狼队'};
 assert.equal(qiulaileResult(asiaDay,fixture,[row]).source,'qiulaile_lottery_identity');
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,displayNo:'周二002'}]),null);
 assert.equal(qiulaileResult(asiaDay,fixture,[{...row,kickoff:'18:10'}]),null);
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


const { sevenmResults } = require('../supabase/functions/ninety-settlement-compare-v1/sevenm-results.ts');
const cupDay='2026-12-01';
const cup={match_no:'005',home:'威廉二世',away:'SBV精英',league:'荷兰杯',kickoff:'2026-12-02 03:00',
 predicted_at:'2026-12-01T20:00:00+08:00',prediction:{status:'PREDICTED',modules:{}}};
const cupId='5196892';
function sevenmMock({status=4, listScore='1-1', detailScore='11-10', extra=',1[1-1],2[11-10]'}={}) {
 const feed=Object.entries({Start_time_Arr:['2026,12,02,03,00,0'], Team_A_Arr:['威廉二世'], Team_B_Arr:['精英隊'],
  live_bh_Arr:[cupId],live_a_Arr:[1],live_b_Arr:[1],banc_Arr:['1-0'],meno_Arr:['0['+listScore+']'+extra]})
  .map(([key,value])=>'var '+key+' = '+JSON.stringify(value)+';').join('\n');
 return async url=>{
  if(url.includes('/result_data/'))return new Response(feed);
  if(url.includes('/goaldata/js/'))return new Response(`var bh=${cupId};\nvar st=${status};\nvar score="${detailScore}";\nvar start_time="2026,12,02,03,00,00";\nvar banc='1-0';`);
  if(url.includes('/goaldata/jt/'))return new Response("var d_ta = '威廉二世';\nvar d_tb = 'SBV精英';\nvar d_resume = '90分钟[1-1],120分钟[1-1],点球[11-10]';");
  throw Error('Unexpected fixture URL');
 };
}

test('7M starts closed and makes zero network requests',async()=>{
 const sevenm=sevenmResults(undefined,()=>{throw Error('network accessed')});
 assert.deepEqual(await sevenm.resolve(cupDay,cup),{result:null,issues:[]});
 assert.equal(sevenm.networkRequests,0);
});

test('7M reuses feed and details across calls and publishes only 90-minute cup scores',async()=>{
 const sevenm=sevenmResults(true,sevenmMock());
 const {result}=await sevenm.resolve(cupDay,cup);
 assert.deepEqual([result.ft,result.ht],['1:1','1:0']);
 assert.equal(sevenm.networkRequests,4);
 assert.deepEqual(await sevenm.resolve(cupDay,cup),{result,issues:[]});
 assert.equal(sevenm.networkRequests,4);
 const row={...result,match_no:cup.match_no,independent_verified:true};
 assert.equal(validateResults(cupDay,[cup],[row]).size,0);
 assert.equal(validateResults(cupDay,[{...cup,away:'另一客队'}],[row]).size,1);
});

test('7M cannot settle a pre-match VS, postponed, cancelled or conflicting result',async()=>{
 for(const status of [17,0,1,2,3]){
  const sevenm=sevenmResults(true,sevenmMock({status,detailScore:'VS'}));
  assert.equal((await sevenm.resolve(cupDay,cup)).result,null);
 }
 for(const status of ['POSTPONED','OFFICIAL_VOID','OFFICIAL_CANCELLED']){
  const sevenm=sevenmResults(true,sevenmMock());
  assert.equal((await sevenm.resolve(cupDay,{...cup,result_verification:{status}})).result,null);
  assert.equal(sevenm.networkRequests,0);
 }
 const conflict=await sevenmResults(true,sevenmMock({listScore:'2-1'})).resolve(cupDay,cup);
 assert.equal(conflict.deferred,'SCORE_CONFLICT');
});

test('a successful primary skips 7M, while observed backup disagreements hold settlement',async()=>{
 const sevenm={result:{source:'sevenm_verified',ft:'0:0',ht:'0:0'},issues:[]};
 let calls=0;
 const backup=async()=>{calls++;return sevenm};
 const fetcher=async()=>Response.json({errorCode:'0',value:{matchResult:[officialResult]}});
 const primary=await lotterySources(fetcher,[],[asiaResult],false,backup)(asiaDay,asiaMatch);
 assert.ok(primary.result);
 assert.equal(calls,0);
 const conflict=await lotterySources(fetcher,[{id:'ignored'}],[],false,backup)(asiaDay,asiaMatch);
 assert.equal(calls,1);
 assert.equal(conflict.result,null);
 assert.equal(conflict.deferred,'SCORE_CONFLICT');
});

test('officially rescheduled frozen fixture defers only until the new grace period',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-12-08T18:45:00+01:00'));
 let calls=0;
 const resolve=lotterySources(async()=>{calls++;return new Response(null,{status:401})});
 const fixture={match_no:'004',home:'芬洛',away:'瓦尔韦克',source_id:'502996570',kickoff:'2026-11-28 03:00'};
 assert.equal((await resolve('2026-11-27',fixture)).deferred,'POSTPONED');
 assert.equal(calls,0);
 t.mock.method(Date,'now',()=>Date.parse('2026-12-09T03:46:00+08:00'));
 assert.equal((await resolve('2026-11-27',fixture)).deferred,undefined);
 assert.ok(calls>0);
});

test('7M HTML detail uses only an explicit finished-list 90-minute score',async()=>{
 for(const [extra,expected] of [[',1[1-1],2[11-10]','1:1'],['',null]]){
  const mock=sevenmMock({extra});
  const resolve=sevenmResults(true,async url=>{
   if(url.includes('/goaldata/js/'))return new Response('<html>Unexpected page</html>');
   if(!extra && url.includes('/result_data/')){
    const response=await mock(url);
    return new Response((await response.text()).replace('0[1-1]',''));
   }
   return mock(url);
  }).resolve;
  const result=await resolve(cupDay,cup);
  assert.equal(result.result?.ft??null,expected);
  assert.ok(result.issues.some(issue=>issue.includes('SEVENM_HTML_RESPONSE')));
 }
});

test('verified full-time result settles full-time markets while halftime is pending',()=>{
 const {calculate,canPublishScore}=require('./publish-supabase-settlement.cjs');
 const fixture={...match,kickoff:'2026-11-21 21:00',predicted_at:'2026-11-21T10:00:00Z',handicap:-1,
  prediction:{status:'PREDICTED',modules:{'胜平负':{top1:'平'},'半全场':{top3:['胜-平','平-平','负-平']}}}};
 const partial=calculate(fixture,{...row,ht:null},day);
 assert.equal(partial.ft,'2:2');
 assert.equal(partial.hits['胜平负Top1'],true);
 assert.equal(partial.hits['半全场Top1'],null);
 assert.equal(partial.module_results['半全场'].status,'PENDING_HALFTIME');
 assert.equal(canPublishScore(partial,row),true);
 assert.equal(canPublishScore(partial,{...row,ft:'3:2'}),false);
 assert.equal(canPublishScore({...partial,ht:'1:0'},row),false);
 assert.equal(calculate(fixture,{...row,ht:'3:0'},day),null);
 assert.equal(calculate({...fixture,fotmob_match_id:123},{...row,ht:null},day),null);
});


test('reviewed December 12 settlements require exact frozen fixture identities',()=>{
 const day='2026-12-12';
 const cases=[
  [{match_no:'009',source_id:'sale-board:2026-12-12:009',home:'帕德博恩',away:'埃沃斯堡',kickoff:'2026-12-12 22:30'},
   {match_no:'009',fotmob_match_id:5881257,ft:'1:4',ht:'0:2',source:'manual_crosscheck: Bundesliga / Sky Sport / Dongqiudi',independent_verified:true}],
  [{match_no:'020',source_id:'503120977',home:'新英格兰',away:'夏洛特FC',kickoff:'2026-12-13 07:30'},
   {match_no:'020',fotmob_match_id:6835107,ft:'2:0',ht:'2:0',source:'manual_crosscheck: Guardian / AS / Sky Sports',independent_verified:true}]
 ];
 for(const [fixture,verified] of cases){
  const no=fixture.match_no;
  assert.equal(validateResults(day,[fixture],[verified]).size,0);
  for(const key of ['source_id','home','away','kickoff']){
   assert.ok(validateResults(day,[{...fixture,[key]:'wrong'}],[verified]).has(no));
  }
  assert.ok(validateResults('2026-12-13',[fixture],[verified]).has(no));
  assert.ok(validateResults(day,[fixture],[{...verified,fotmob_match_id:123}]).has(no));
  assert.ok(validateResults(day,[{...fixture,fotmob_match_id:123}],[verified]).has(no));
  assert.ok(validateResults(day,[{...fixture,settlement:{ft:'0:0',ht:'0:0'}}],[verified]).has(no));
 }
});
