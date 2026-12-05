import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fotmobPublic,readScore} from './fotmob-public.ts';
const receipt=JSON.parse(readFileSync(new URL('./receipt.json',import.meta.url)));
const {ht,ft,aet,match_id:id,home_id:home,away_id:away}=receipt.live.result;
const event=(label,value)=>{const [homeScore,awayScore]=value.split(':').map(Number);
 return {type:'Half',halfStrShort:label,homeScore,awayScore};};
const utc=Date.parse('2026-12-02T17:00:00Z');
const fixture={fotmob_match_id:id,fotmob_home_team_id:home,fotmob_away_team_id:away,kickoff:'2026-12-03 01:00'};
const doc={general:{matchId:id,homeTeam:{id:home},awayTeam:{id:away},matchTimeUTCDate:new Date(utc).toISOString()},
 header:{teams:[{id:home,score:4},{id:away,score:5}],status:{finished:true,reason:{short:'AET'},scoreStr:'4 - 5'}},
 content:{matchFacts:{events:{events:[event('HT',ht),event('FT',ft),event('AET',aet)]}}}};
const html=props=>new Response('<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:props}})+'</script>');
test('002 retained receipt uses regular-time result and rejects identity changes',()=>{
 assert.deepEqual(readScore(doc,id,home,away,utc),{ht:'1:2',ft:'3:3',aet:'4:5',penalties:null});
 assert.throws(()=>readScore(doc,id+1,home,away,utc),/IDENTITY_MISMATCH/);
 assert.throws(()=>readScore(doc,id,away,home,utc),/IDENTITY_MISMATCH/);
 const missing=structuredClone(doc);missing.content.matchFacts.events.events.pop();
 assert.throws(()=>readScore(missing,id,home,away,utc),/PERIOD_UNVERIFIED/);
});
test('default-off is network-free and duplicate requests are deduped',async()=>{
 const disabled=fotmobPublic(false,()=>assert.fail('unexpected transport'));
 assert.equal((await disabled.resolve(fixture,()=>null)).result,null);
 const provider=fotmobPublic(true,async()=>html(doc));
 const results=await Promise.all([provider.resolve(fixture,()=>null),provider.resolve(fixture,()=>null)]);
 assert.equal(provider.requests,1);
 assert.equal(provider.hits,1);
 assert.deepEqual(results[0],results[1]);
 assert.equal(results[0].result.ft,'3:3');
});
test('team listing discovers a unique fixture, rejects ambiguity',async()=>{
 const row={id,home:{id:home},away:{id:away},status:{utcTime:new Date(utc).toISOString()}};
 const fetcher=(rows)=>async url=>url.pathname.startsWith('/teams/')?html({fixtures:{allFixtures:{fixtures:rows}}}):html(doc);
 const unbound={...fixture,fotmob_match_id:null};
 assert.equal((await fotmobPublic(true,fetcher([row])).resolve(unbound,()=>null)).result.fotmob_match_id,id);
 assert.match((await fotmobPublic(true,fetcher([row,{...row,id:id+1}])).resolve(unbound,()=>null)).issue,/AMBIGUOUS/);
});
test('001 regular time and a missing halftime marker',()=>{
 const game=structuredClone(doc);
 game.header.status={finished:true,reason:{short:'FT'},scoreStr:'1 - 0'};
 game.header.teams[0].score=1;game.header.teams[1].score=0;
 game.content.matchFacts.events.events=[event('HT','1:0'),event('FT','1:0')];
 assert.equal(readScore(game,id,home,away,utc).ft,'1:0');
 game.content.matchFacts.events.events.shift();
 assert.throws(()=>readScore(game,id,home,away,utc),/PERIOD_UNVERIFIED/);
});

test('delayed fixture crosses Beijing midnight and uses the revised verification window',async()=>{
 const original=Date.parse('2026-12-05T15:00:00Z');
 const actual=original+95*60000;
 const game=structuredClone(doc);
 game.general.leagueId=47;
 game.general.matchTimeUTCDate=new Date(actual).toISOString();
 const row={id,home:{id:home},away:{id:away},tournament:{leagueId:47},status:{utcTime:game.general.matchTimeUTCDate}};
 const match={...fixture,league:'英超',kickoff:'2026-12-05 23:00',fotmob_match_id:null};
 const provider=(rows)=>fotmobPublic(true,async url=>url.pathname.startsWith('/teams/')
   ?html({fixtures:{allFixtures:{fixtures:rows}}}):html(game));
 const waiting=await provider([row]).resolve(match,()=>null,actual+119*60000);
 assert.equal(waiting.issue,'NOT_DUE');
 assert.equal(waiting.timing.postponement_status,'RESCHEDULED');
 const verified=await provider([row]).resolve(match,()=>null,actual+120*60000);
 assert.equal(verified.result.fixture_identity.original_kickoff,new Date(original).toISOString());
 assert.equal(verified.result.fixture_identity.actual_kickoff,new Date(actual).toISOString());
 const repeated={...row,id:id+1,status:{utcTime:new Date(original).toISOString()}};
 assert.match((await provider([row,repeated]).resolve(match,()=>null)).issue,/AMBIGUOUS/);
 assert.equal((await provider([row,{...repeated,tournament:{leagueId:48}}]).resolve(match,()=>null)).result.fotmob_match_id,id);
 game.general.leagueId=48;
 assert.match((await provider([row]).resolve(match,()=>null)).issue,/IDENTITY_MISMATCH/);
});

test('long delays require an identity binding and cancelled fixtures never yield scores',async()=>{
 const game=structuredClone(doc);
 game.general.leagueId=47;
 game.general.matchTimeUTCDate=new Date(utc+14*86400000).toISOString();
 const row={id,home:{id:home},away:{id:away},tournament:{leagueId:47},status:{utcTime:game.general.matchTimeUTCDate}};
 const match={...fixture,league:'英超'};
 const provider=()=>fotmobPublic(true,async url=>url.pathname.startsWith('/teams/')
  ?html({fixtures:{allFixtures:{fixtures:[row]}}}):html(game));
 assert.match((await provider().resolve({...match,fotmob_match_id:null},()=>null)).issue,/FIXTURE_MISSING/);
 assert.equal((await provider().resolve(match,()=>null,utc+15*86400000)).result.ft,ft);
 game.header.status.cancelled=true;
 const cancelled=await provider().resolve(match,()=>null,utc+15*86400000);
 assert.equal(cancelled.result,null);
 assert.equal(cancelled.timing.postponement_status,'CANCELLED');
});
