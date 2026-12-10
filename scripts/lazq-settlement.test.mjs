import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire,stripTypeScriptTypes} from 'node:module';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {canTryLazq,lazqResults} from '../supabase/functions/ninety-settlement-compare-v1/lazq-results.mjs';
import {settlement as handicapSettlement} from '../supabase/functions/ninety-handicap-single-v1/rules.mjs';
import {settled as featuredSettlement} from '../supabase/functions/ninety-spf-featured-v1/rules.mjs';

const day='2026-11-06';
const kickoff='2026-11-06 21:00';
const match={match_no:'001',source_id:'503456789',source_url:'https://trade.500.com/jczq/',home:'主队',away:'客队',
 league:'英超',kickoff,handicap:-1,predicted_at:'2026-11-06T11:00:00Z',
 prediction:{status:'PREDICTED',modules:{'胜平负':{top1:'胜',top2:['胜','平']},'让球':{top2:['让平','让胜']},
 '比分':{top3:['2:1','1:1','1:0']},'总进球':{top3:[3,2,1]},'半全场':{top3:['胜-胜','平-胜','负-胜']},
 '今日优选':{selection:['胜']},'冷门预警':{triggered:true,direction:'主队不败'}}}};
const fixture={gameId:'a'.repeat(32),homeTeamId:'b'.repeat(32),awayTeamId:'c'.repeat(32),matchNumStr:'周五001',
 jinCai:1,matchTime:Date.parse('2026-11-06T21:00:00+08:00')/1000,homeTeam:'主队',awayTeam:'客队',sclassName:'英超',
 state:-1,homeScore:'2',awayScore:'1',homeHalfScore:null,awayHalfScore:null};
const mapping={sale_day:day,match_no:match.match_no,source_id:match.source_id,game_id:fixture.gameId,
 verified_at:'2026-11-06T10:00:00Z',
 engine4_evidence:{sale_day:day,match_no:match.match_no,source_id:match.source_id,league:match.league,kickoff},
 lazq_evidence:{...fixture,competitionName:fixture.sclassName}};
const aliased={...fixture,homeTeam:'主队全称',awayTeam:'客队全称'};
const snapshots=JSON.stringify({sale_day:day,matches:[match]});
const noResult={result:null,issues:['SPORTTERY_UNCONFIRMED']};
const dir='../supabase/functions/';
const quiet={info(){},warn(){},log(){},error(){}};

function edge(name,fetcher,db,enabled,lottery=noResult) {
 let handler;
 const source=readFileSync(new URL(dir+name+'/index.ts',import.meta.url),'utf8').replace(/^import .*;$/gm,'');
 const env={SUPABASE_URL:'https://supabase.test',SUPABASE_SERVICE_ROLE_KEY:'mock',LAZQ_RESULTS_ENABLED:enabled?'true':'false'};
 vm.runInNewContext(stripTypeScriptTypes(source),{
  Deno:{env:{get:key=>env[key]},serve:fn=>{handler=fn}},createClient:()=>({schema:()=>db}),fetch:fetcher,
  canTryLazq,lazqResults:(on)=>lazqResults(on,fetcher),lotterySources:()=>async()=>lottery,
  sevenmResults:()=>({networkRequests:0}),fotmobPublic:()=>({resolve:async()=>({issue:'DISABLED'}),requests:0,hits:0}),
  Date,Response,AbortSignal,Math,URL,console:quiet,
 });
 return handler;
}

function harness({enabled=true,rows=[aliased],mappings=[mapping],nextDay=false,lottery=noResult,stagedRows=[],priorAttempts=[],publishedDoc=null}={}) {
 const staged=structuredClone(stagedRows),attempts=structuredClone(priorAttempts);
 let requests=0;
 const database={rpc:async()=>({data:true}),from(table){
  const filters={};
  let patch;
  const query={select:()=>query,eq:(key,value)=>{filters[key]=value;return query;},
   order:()=>query,in:()=>query,maybeSingle:async()=>({data:null}),update:value=>{patch=value;return query;},
   then:resolve=>{
    const rows=table==='engine4_settlement_staging'?staged:table==='engine4_result_attempts'?attempts:
     table==='lazq_basic_identity_lookup_v2'?mappings:[];
    const matched=patch?rows.filter(row=>Object.entries(filters).every(([key,value])=>row[key]===value)):rows;
    if(patch)for(const row of matched)Object.assign(row,patch);
    return resolve({data:structuredClone(matched)});
   },
   async upsert(row){
    if(table==='engine4_settlement_staging')staged.push({...row,calculated_at:'2026-12-08T22:25:00Z'});
    else if(table==='engine4_result_attempts')attempts.push(row);
    else throw Error('unexpected database write: '+table);
    return {};
   }};
  return query;
 }};
 const fetcher=async(input,options)=>{
  const url=new URL(input);
  if(url.hostname==='api.lazq.com'){
   requests++;
   return Response.json({status:0,data:{field:Object.keys(fixture),game:(nextDay&&requests===1?[]:rows).map(row=>Object.keys(fixture).map(k=>row[k]))}});
  }
  if(url.pathname.endsWith('/ninety-settlement-compare-v1'))return compare(new Request(url,options));
  if(url.pathname.endsWith('.json'))return Response.json(publishedDoc??JSON.parse(snapshots));
  throw Error('unexpected request: '+url);
 };
 const compare=edge('ninety-settlement-compare-v1',fetcher,database,enabled,lottery);
 const scheduled=edge('ninety-settlement-shadow-v1',fetcher,database,enabled);
 return {staged,attempts,requests:()=>requests,scheduled:()=>scheduled(new Request('https://supabase.test',{
  method:'POST',body:'{}'}))};
}

async function publish(staged,lottery=noResult) {
 const script=new URL('./publish-supabase-settlement.cjs',import.meta.url);
 const localRequire=createRequire(script),files=new Map();
 const writer={exports:{}};
 const fakeFs={existsSync:()=>true,readdirSync:()=>[day+'.json'],readFileSync(path){
  if(path.endsWith('index.html'))return readFileSync(new URL('../index.html',import.meta.url),'utf8');
  return files.get(path)??snapshots;
 },writeFileSync(path,data){files.set(path,data)}};
 const proc={env:{},exitCode:0};
 vm.runInNewContext(readFileSync(script,'utf8'),{module:writer,require:n=>n==='node:fs'?fakeFs:localRequire(n),
  __dirname:fileURLToPath(new URL('.',script)),process:proc,console:quiet,fetch,AbortSignal,performance});
 await writer.exports.main({saleDays:[day],fetchResults:async()=>Response.json({
  mode:'verified_staging_not_official',sale_day:day,results:staged}),recoverPending:true,
  resolveLottery:async()=>lottery,recover:async()=>[]});
 return {code:proc.exitCode,files:[...files.values()].map(s=>JSON.parse(s))};
}

test('task 89 routes LAZQ through staging and the real publisher without a production write',async()=>{
 const mock=harness();
 const response=await (await mock.scheduled()).json();
 assert.equal(response.independent_run[0].results[0].source,'lazq_verified');
 assert.equal(mock.attempts[0].status,'VERIFIED_UNPUBLISHED');
 assert.equal(mock.requests(),1);
 assert.equal(mock.staged.length,1);
 await mock.scheduled();
 assert.equal(mock.staged.length,1);
 assert.equal(mock.requests(),1);
 const [row]=mock.staged;
 assert.equal(row.fixture_identity.mapping_verified_at,mapping.verified_at);
 assert.equal(row.ft,'2:1');
 assert.equal(row.ht,null);
 assert.equal(row.fixture_identity.lazq_game_id,fixture.gameId);
 const published=await publish(mock.staged);
 assert.equal(published.code,0);
 assert.equal(published.files.length,2);
 for(const doc of published.files){
  const m=doc.matches[0],s=m.settlement;
  assert.equal(m.result_verification.source,'lazq_verified');
  assert.match(s.source_url,/api\.lazq\.com\/MobileFoot\/dateGame/);
  assert.equal(s.ft,'2:1');
  assert.equal(s.module_results['半全场'].status,'PENDING_HALFTIME');
  for(const play of ['胜平负','让球','比分','总进球','今日优选','冷门预警'])
   assert.equal(s.module_results[play].status,'HIT');
  const selection={...match,picks:['胜']};
  assert.equal(handicapSettlement(selection,m).ft,'2:1');
  assert.equal(featuredSettlement(selection,m).hit,true);
  assert.deepEqual(m.prediction,match.prediction);
 }
 assert.equal((await publish([{...row,fixture_identity:{...row.fixture_identity,home:'错误'}}])).files.length,0);
 assert.equal((await publish(mock.staged,{result:null,deferred:'QIULAILE_NOT_FINISHED'})).files.length,0);
 assert.equal((await publish(mock.staged,{result:{ft:'0:0',ht:'0:0'}})).files.length,0);
});

test('disabled switch, cancelled status, supplier holds, and duplicate fixture fail closed',async()=>{
 for(const options of [{enabled:false},{rows:[{...fixture,state:-14}]},{rows:[fixture,fixture]},
  {lottery:{result:null,deferred:'OFFICIAL_CANCELLED'}},{lottery:{result:null,deferred:'SCORE_CONFLICT'}}]){
  const mock=harness(options);
  await mock.scheduled();
  assert.equal(mock.staged.length,0);
  if(options.enabled===false||options.lottery)assert.equal(mock.requests(),0);
 }
});

test('mapped identity accepts cross-day lookup after transport failure and rejects identity conflicts',async()=>{
 const mock=harness({nextDay:true,lottery:{result:null,issues:['SPORTTERY_HTTP_567'],deferred:'SOURCE_TIMEOUT'}});
 await mock.scheduled();
 assert.equal(mock.requests(),2);
 assert.equal(mock.staged[0].fixture_identity.lookup_date,'2026-11-07');
 for(const row of [
  {...fixture,homeTeamId:'e'.repeat(32)},
  {...fixture,homeTeamId:fixture.awayTeamId,awayTeamId:fixture.homeTeamId},
  {...fixture,gameId:'e'.repeat(32)},
  {...fixture,sclassName:'错误联赛'},
  {...fixture,matchTime:fixture.matchTime+60},
 ]) {
  const blocked=harness({rows:[row]});
  await blocked.scheduled();
  assert.equal(blocked.staged.length,0);
 }
});

test('only the reviewed fixture accepts its exact delayed kickoff',async()=>{
 const binding={"sale_day":"2026-12-10","match_no":"008","source_id":"503073741","game_id":"6c96a30203a310cd9eb560b494815d45","verified_at":"2026-12-10 05:29:02.195282+00","engine4_evidence":{"away":"贝西克塔斯","home":"勒沃库森","league":"欧罗巴杯","kickoff":"2026-12-11 04:00","match_no":"008","sale_day":"2026-12-10","source_id":"503073741"},"lazq_evidence":{"state":0,"gameId":"6c96a30203a310cd9eb560b494815d45","jinCai":1,"awayTeam":"贝西克塔斯","homeTeam":"勒沃库森","matchTime":1796932800,"awayTeamId":"a4aae715f2042597cd415ba451b7562f","homeTeamId":"059391feb8a2a811a568456f9d793c4e","matchNumStr":"周四008","competitionName":"欧罗巴杯"}};
 const m=binding.engine4_evidence;
 const row={...binding.lazq_evidence,sclassName:binding.lazq_evidence.competitionName,
  matchTime:binding.lazq_evidence.matchTime+900,state:-1,homeScore:2,awayScore:1};
 const resolve=(responseRow)=>lazqResults(true,async()=>Response.json({
  status:0,data:{field:Object.keys(responseRow),game:[Object.values(responseRow)]},
 })).batch()(binding.sale_day,m,binding);
 assert.equal((await resolve(row)).actual_kickoff,'2026-12-10T20:15:00.000Z');
 assert.equal((await resolve({...row,matchTime:row.matchTime+60})).status,'IDENTITY_MISMATCH');
 assert.equal((await resolve({...row,homeTeamId:row.awayTeamId,awayTeamId:row.homeTeamId})).status,'IDENTITY_MISMATCH');
});

test('task 89 reconciles the publication receipt only when verified staging matches',async()=>{
 const verifier=harness();
 await verifier.scheduled();
 const output=await publish(verifier.staged);
 const qualifying=output.files.find(doc=>doc.sale_day===day);
 const priorAttempts=[{sale_day:day,match_no:match.match_no,status:'LOTTERY_UNCONFIRMED',
  last_checked_at:'2026-12-08T22:25:00Z'}];
 const published=harness({priorAttempts,stagedRows:verifier.staged,publishedDoc:qualifying});
 const result=await (await published.scheduled()).json();
 assert.equal(result.publication_reconciled,1);
 assert.equal(published.attempts[0].status,'MATCHES_PUBLISHED');
 assert.equal((await (await published.scheduled()).json()).publication_reconciled,0);
 const conflict=harness({priorAttempts,stagedRows:[{...verifier.staged[0],ft:'0:0'}],publishedDoc:qualifying});
 assert.equal((await (await conflict.scheduled()).json()).publication_reconciled,0);
 assert.equal(conflict.attempts[0].status,'LOTTERY_UNCONFIRMED');
});
