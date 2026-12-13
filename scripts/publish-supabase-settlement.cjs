#!/usr/bin/env node
// Public-repository settlement publisher: no private Actions minutes or external PAT.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {fotmobPublic}=require('../supabase/functions/ninety-settlement-compare-v1/fotmob-public.ts');
const {lotterySources}=require('../supabase/functions/ninety-settlement-compare-v1/lottery-results.ts');
const {sevenmResults,sevenmIdentity,SEVENM_SOURCE}=require('../supabase/functions/ninety-settlement-compare-v1/sevenm-results.ts');
const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const start=html.indexOf('function independentSettlement('),end=html.indexOf('const verifiedScoreCache',start);
if(start<0||end<start)throw Error('Missing settlement function');
const identityBranch="if(x.source==='sporttery_official')";
const settlementCode=html.slice(start,end).trim();
if(!settlementCode.includes(identityBranch))throw Error('Missing settlement identity validation');
const calculate=vm.runInNewContext('('+settlementCode.replace(identityBranch,
 "if(x.source===SEVENM_SOURCE){if(!sevenmIdentity(saleDay,m,x))return null;}else "+identityBranch)+')',
 {Date,Number,Array,Math,SEVENM_SOURCE,sevenmIdentity});
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
// Scan every retained sale day for unresolved results, not just the last four days.
const dates=fs.readdirSync(path.join(root,'data/engine4/sales'))
 .filter(name=>/^\d{4}-\d{2}-\d{2}\.json$/.test(name))
 .map(name=>name.slice(0,10))
 .filter(day=>day<=today)
 .sort().reverse();
const url='https://zssourkgabcxibggwhqm.supabase.co/functions/v1/ninety-public-settlement-staging-v1';
function writeSnapshot(file, doc){
 // JSON.stringify normally converts frozen negative zero values to positive zero.
 const json=JSON.stringify(doc,(_,value)=>Object.is(value,-0)?JSON.rawJSON('-0'):value,2);
 fs.writeFileSync(file,json+'\n');
}
function writeFinishedMirror(now = Date.now()) {
 const beijingNow=now+8*3600000;
 const newest=new Date(beijingNow).toISOString().slice(0,10);
 const oldest=new Date(beijingNow-6*86400000).toISOString().slice(0,10);
 const matches=[];
 for(const day of dates.filter(day=>day>=oldest&&day<=newest)){
  const archive=JSON.parse(fs.readFileSync(path.join(root,'data/engine4/sales',day+'.json'),'utf8'));
  if(archive.sale_day!==day||!Array.isArray(archive.matches))throw Error('Invalid mirror archive '+day);
  uniqueNumbers(archive.matches,day);
  for(const match of archive.matches){
   const {settlement,result_verification:verification}=match;
   if(verification?.status!=='VERIFIED'||!settlement||
      !/^\d{1,2}:\d{1,2}$/.test(settlement.ft)||!/^\d{1,2}:\d{1,2}$/.test(settlement.ht))continue;
   const ft=settlement.ft.split(':').map(Number),ht=settlement.ht.split(':').map(Number);
   if(ht.some((goals,index)=>goals>ft[index]))continue;
   matches.push({sale_day:day,match_no:match.match_no,home:match.home,away:match.away,kickoff:match.kickoff,
    source_id:match.source_id,sevenm_match_id:verification.sevenm_match_id,
    source:verification.source,ft_90:settlement.ft,ht:settlement.ht});
  }
 }
 if(matches.length)writeSnapshot(path.join(root,'data/engine4/verified-finished.json'),{matches});
}
function refreshMetrics(doc){
 const metrics=doc.metrics;
 if(!metrics)return;
 metrics.total=doc.matches.length;
 metrics.settled=doc.matches.filter(m=>Boolean(m.settlement)).length;
 metrics.pending=metrics.total-metrics.settled;
 for(const [name,old] of Object.entries(metrics.module_hits||{})){
  let hit=0,total=0;
  for(const m of doc.matches){
   const value=m.settlement?.hits?.[name];
   if(typeof value==='boolean'){total++;if(value)hit++}
  }
  metrics.module_hits[name]={hit,total,rate:total?+(hit/total).toFixed(4):null};
 }
 metrics.top1_hit_rate=metrics.module_hits?.['胜平负Top1']?.rate??null;
 for(const [name,stat] of Object.entries(metrics.module_stats||{})){
  const statuses=doc.matches.map(m=>m.settlement?.module_results?.[name]?.status)
   .filter(s=>s==='HIT'||s==='MISS');
  const hit=statuses.filter(s=>s==='HIT').length,total=statuses.length;
  stat.verified=total;
  stat.pending=Math.max(0,(Number(stat.predicted)||0)-total);
  stat.evaluation={hit,total,rate:total?+(hit/total).toFixed(4):null};
  for(const key of Object.keys(stat.rates||{})){
   const row=metrics.module_hits[name+key];
   if(row)stat.rates[key]={...row};
  }
 }
}
function uniqueNumbers(rows, day) {
 const seen = new Set();
 for (const row of rows) {
  const key = String(row.match_no);
  if (!/^\d{3}$/.test(key) || seen.has(key)) throw Error('Ambiguous lottery identity '+day+' '+key);
  seen.add(key);
 }
}
// The lottery board used a synthetic source ID for this fixture. The
// FotMob match details confirm both teams and 2026-11-28 01:00 UTC.
// Scores and verification status still come exclusively from Supabase.
const verifiedFixtureAliases = {
 '2026-11-27:011': {
  source_id:'sale-board:2026-11-27:011',home:'哥伦布',away:'迈阿密国际',
  kickoff:'2026-11-28 09:00',fotmob_match_id:'6580842'
 },
 // Manual cross-check: independently verified staging rows, exact frozen identities.
 '2026-12-12:009': {
  source_id:'sale-board:2026-12-12:009',home:'帕德博恩',away:'埃沃斯堡',
  kickoff:'2026-12-12 22:30',fotmob_match_id:'5881257'
 },
 '2026-12-12:020': {
  source_id:'503120977',home:'新英格兰',away:'夏洛特FC',
  kickoff:'2026-12-13 07:30',fotmob_match_id:'6835107'
 }
};
function verifiedFotmobId(day, match) {
 if (match.fotmob_match_id != null) return match.fotmob_match_id;
 const known = verifiedFixtureAliases[day+':'+match.match_no];
 if (known && ['source_id','home','away','kickoff'].every(key=>match[key]===known[key])) {
  return known.fotmob_match_id;
 }
 return null;
}
function recoveryIdentity(match, row) {
 return row.fixture && ['source_id','home','away','kickoff'].every(key=>row.fixture[key]===match[key]) &&
  ['fotmob_match_id','fotmob_home_team_id','fotmob_away_team_id'].every(key=>
   Number.isSafeInteger(row[key]) && row[key]>0 &&
   (match[key]==null || Number(match[key])===row[key]));
}
function scoreConflict(current, incoming) {
 return current.ft!==incoming.ft || (current.ht!=null && incoming.ht!=null && current.ht!==incoming.ht);
}
function canPublishScore(existing, incoming) {
 return !existing || (existing.halftime_pending===true && existing.ht==null &&
  existing.ft===incoming.ft && incoming.ht!=null);
}
function validateResults(day, matches, results) {
 uniqueNumbers(matches, day);
 uniqueNumbers(results, day);
 const blocked = new Set();
 for (const row of results.filter(x=>x.independent_verified === true)) {
  const m = matches.find(x=>String(x.match_no) === String(row.match_no));
  if (!m) continue;
  if (['qiulaile_lottery_identity','sporttery_official',SEVENM_SOURCE,'lazq_verified'].includes(row.source)) {
   if (!calculate(m,row,day) || (m.settlement && scoreConflict(m.settlement,row)))
    blocked.add(String(row.match_no));
   continue;
  }
  const pairs = [[m.source_id,row.qiulaile_id],[verifiedFotmobId(day,m),row.fotmob_match_id]]
    .filter(([a,b])=>a != null && b != null);
  const recovered=row.source==='github_fotmob_independent';
  // The production audit resolves missing IDs from both teams and kickoff.
  // The staging endpoint binds that evidence to this frozen sale day and number.
  const audited=row.source==='supabase_verified_audit' && Number.isSafeInteger(row.fotmob_match_id) &&
   row.fotmob_match_id>0 && row.published_settlement_present===false;
  if ((recovered && !recoveryIdentity(m,row)) ||
      (!recovered && !audited && !pairs.length) || pairs.some(([a,b])=>String(a)!==String(b)))
   if (recovered || !m.settlement || pairs.length) blocked.add(String(row.match_no));
  if (m.settlement && scoreConflict(m.settlement,row))
   blocked.add(String(row.match_no));
 }
 return blocked;
}
async function recoverFixtures(day, numbers, matches, now) {
 const provider=fotmobPublic(process.env.SETTLEMENT_FOTMOB_ENABLED==='true');
 const rows=[];
 for(const no of numbers){
  const match=matches.find(item=>item.match_no===no);
  const {result,issue,timing}=await provider.resolve(match,()=>null,now);
  rows.push(result?{...result,match_no:no,status:'VERIFIED',independent_verified:true,
   fotmob_home_team_id:result.fixture_identity.fotmob_home_team_id,
   fotmob_away_team_id:result.fixture_identity.fotmob_away_team_id,
   fixture:{source_id:match.source_id,home:match.home,away:match.away,kickoff:match.kickoff},
   calculated_at:new Date(now).toISOString()}:{match_no:no,status:'PENDING',reason:issue,fixture_timing:timing});
 }
 return rows;
}
async function main({saleDays=dates, fetchResults=fetch, source='supabase_independent',
 recoverPending=false, recover=recoverFixtures, resolveLottery, onlyMatches, now=Date.now()}={}){
 const sevenmEnabled=process.env.SEVENM_RESULTS_ENABLED==='true';
 const sevenm=sevenmResults(sevenmEnabled);
 if(recoverPending&&!resolveLottery){
  const mirror=path.join(root,'data/engine4/qiulaile-finished.json');
  const rows=fs.existsSync(mirror)?JSON.parse(fs.readFileSync(mirror,'utf8')).matches:[];
  const currentFeedPath=process.env.QIULAILE_CURRENT_FEED;
  const currentFeed=currentFeedPath&&fs.existsSync(currentFeedPath)
   ? JSON.parse(fs.readFileSync(currentFeedPath,'utf8')).matches : undefined;
  if(currentFeed!==undefined&&!Array.isArray(currentFeed))throw Error('Invalid current Qiulaile feed');
  resolveLottery=lotterySources(fetch,rows,currentFeed,false,sevenmEnabled?sevenm.resolve:undefined);
 }
 let written=0;
 const conflicts=[],missingVerified=[],pending=[],primaryErrors=[],recoveryErrors=[],sourceIssues=[],deferred=[];
 for(const day of saleDays){
  const file=path.join(root,'data/engine4/sales',day+'.json');
  if(!fs.existsSync(file))continue;
  const doc=JSON.parse(fs.readFileSync(file,'utf8'));
  if(doc.sale_day!==day||!Array.isArray(doc.matches))throw Error('Invalid snapshot '+day);
  const latestFile=path.join(root,'data/engine4/latest.json');
  const latest=JSON.parse(fs.readFileSync(latestFile,'utf8'));
  const live=latest.sale_day===day;
  if(![...doc.matches,...(live?latest.matches:[])].some(m=>m.predicted_at&&(!m.settlement||m.settlement.halftime_pending===true)))continue;
  const staging=(async()=>{
   try{
    const response=await fetchResults(url+'?sale_day='+day,{signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw Error('Supabase staging HTTP '+response.status);
    const audit=await response.json();
    if(audit.mode!=='verified_staging_not_official'||audit.sale_day!==day||!Array.isArray(audit.results))throw Error('Invalid staging');
    return audit;
   }catch(error){
    if(!recoverPending)throw error;
    primaryErrors.push({sale_day:day,error:error.message});
    return {results:[]};
   }
  })();
  const recoveryReasons=new Map();
  const overdue=recoverPending?doc.matches.filter(m=>(!onlyMatches||onlyMatches.has(m.match_no)) &&
   m.predicted_at && m.prediction?.status==='PREDICTED' && (!m.settlement||m.settlement.halftime_pending===true) &&
   !['OFFICIAL_VOID','OFFICIAL_CANCELLED'].includes(m.result_verification?.status) &&
   now>=Date.parse(String(m.kickoff).replace(' ','T')+'+08:00')+2*3600000):[];
  const local=(async()=>{
   const rows=[];
   for(const match of overdue){
    const started=performance.now();
    try{
     rows.push({match,...await resolveLottery(day,match),elapsed_ms:Math.round(performance.now()-started)});
    }catch(error){
     recoveryErrors.push({sale_day:day,matches:[match.match_no],error:error.message});
    }
   }
   return rows;
  })();
  const [audit,outcomes]=await Promise.all([staging,local]);
  if(recoverPending){
   try{
    const remaining=[];
    for(const {match,result,issues,deferred:status,elapsed_ms} of outcomes){
     sourceIssues.push({sale_day:day,match_no:match.match_no,source:result?.source??null,
      event:'github_result_resolution',elapsed_ms,issues});
     const staged=audit.results.find(row=>row.independent_verified===true&&String(row.match_no)===String(match.match_no));
     const disagreement=result&&staged&&result.ft!==staged.ft;
     const lazqHeld=staged?.source==='lazq_verified'&&status==='QIULAILE_NOT_FINISHED';
     if(lazqHeld||disagreement||status==='SCORE_CONFLICT'||status==='OFFICIAL_CANCELLED'||status==='POSTPONED'){
      audit.results=audit.results.filter(row=>String(row.match_no)!==String(match.match_no));
      if(disagreement||status==='SCORE_CONFLICT')conflicts.push(day+' '+match.match_no);
      deferred.push({sale_day:day,match_no:match.match_no,status:disagreement?'SCORE_CONFLICT':status});
     }else if(result){
      audit.results=audit.results.filter(row=>String(row.match_no)!==String(match.match_no));
      const halfConflict=result.ht!=null&&staged?.ht!=null&&result.ht!==staged.ht;
      if(halfConflict)deferred.push({sale_day:day,match_no:match.match_no,status:'HALFTIME_CONFLICT'});
      audit.results.push({...result,ht:halfConflict?null:(result.ht??null),match_no:match.match_no,independent_verified:true,
       calculated_at:new Date().toISOString()});
     }else if(status) deferred.push({sale_day:day,match_no:match.match_no,status});
     else if(!staged) remaining.push(match.match_no);
    }
    for(const row of await recover(day,remaining,overdue,now)){
     if(row.status==='VERIFIED' && row.independent_verified===true)
      audit.results.push({...row,source:'github_fotmob_independent'});
     else recoveryReasons.set(row.match_no,row);
    }
   }catch(error){
    recoveryErrors.push({sale_day:day,matches:overdue.map(m=>m.match_no),error:error.message});
   }
  }
  const blocked=validateResults(day,doc.matches,audit.results);
  if(live) for(const no of validateResults(day,latest.matches,audit.results)) blocked.add(no);
  for(const no of blocked){
   conflicts.push(day+' '+no);
   console.log('::warning::Settlement identity or score requires review '+day+' '+no);
  }
  let updated=0;
  for(const x of audit.results){
   if(x.independent_verified!==true || blocked.has(String(x.match_no)))continue;
   const m=doc.matches.find(m=>String(m.match_no)===String(x.match_no));
   if(!m)continue;
   if(!canPublishScore(m.settlement,x))continue;
   const settlement=calculate(m,x,day);
   if(!settlement)continue;
   m.settlement=settlement;
   m.result_verification={status:'VERIFIED',checked_at:x.calculated_at,source:x.source||source};
   if(x.source===SEVENM_SOURCE)m.result_verification.sevenm_match_id=x.fixture_identity.sevenm_match_id;
   const timing=x.fixture_identity;
   if(timing?.verification_method==='fotmob_public_pages'){
    const {original_kickoff,actual_kickoff,postponement_status,source_url}=timing;
    Object.assign(m.result_verification,{original_kickoff,actual_kickoff,postponement_status,source_url,
     fotmob_match_id:x.fotmob_match_id});
   }
   updated++;
  }
  for(const x of audit.results){
   if(x.independent_verified!==true || blocked.has(String(x.match_no)))continue;
   const m=doc.matches.find(m=>String(m.match_no)===String(x.match_no));
   if(m?.predicted_at && (!m.settlement || m.settlement.ft!==x.ft || (x.ht!=null&&m.settlement.ht!==x.ht))){
    missingVerified.push(day+' '+x.match_no);
   }
  }
  for(const match of overdue){
   if(match.settlement)continue;
   const no=match.match_no;
   const status=deferred.find(row=>row.sale_day===day&&row.match_no===no)?.status;
   if(status==='POSTPONED'||status==='OFFICIAL_CANCELLED')continue;
   const reason=blocked.has(String(no))?'VERIFICATION_CONFLICT':
    status||recoveryReasons.get(no)?.reason||'NO_SETTLEMENT_AFTER_RECOVERY';
   pending.push({sale_day:day,match_no:no,reason,fixture_timing:recoveryReasons.get(no)?.fixture_timing});
  }
  if(updated){
   refreshMetrics(doc);
   writeSnapshot(file,doc);
   written+=updated;
  }
  if(live){
    let changed=false;
     for(const m of latest.matches||[]){
      const fresh=doc.matches.find(x=>String(x.match_no)===String(m.match_no));
      if(blocked.has(String(m.match_no)))continue;
      if(fresh?.settlement&&canPublishScore(m.settlement,fresh.settlement)&&fresh.home===m.home&&fresh.away===m.away&&fresh.kickoff===m.kickoff&&fresh.predicted_at===m.predicted_at&&JSON.stringify(fresh.prediction)===JSON.stringify(m.prediction)){m.settlement=fresh.settlement;m.result_verification=fresh.result_verification;changed=true}
     }
    if(changed){
     refreshMetrics(latest);
     writeSnapshot(latestFile,latest);
    }
    for(const x of audit.results){
     if(x.independent_verified!==true || blocked.has(String(x.match_no)))continue;
     const m=latest.matches.find(m=>String(m.match_no)===String(x.match_no));
     if(m?.predicted_at && (!m.settlement || m.settlement.ft!==x.ft || (x.ht!=null&&m.settlement.ht!==x.ht))){
      missingVerified.push('latest '+day+' '+x.match_no);
     }
    }
  }
  console.log(day,'newly published',updated,'verified staging rows',audit.results.length);
 }
 const receipt={written,sevenm_enabled:sevenmEnabled,sevenm_network_requests:sevenm.networkRequests,conflicts,missingVerified,pending,primaryErrors,recoveryErrors,sourceIssues,deferred,checked_at:new Date().toISOString()};
 console.log(JSON.stringify(receipt));
 if(process.env.SETTLEMENT_RECEIPT)fs.writeFileSync(process.env.SETTLEMENT_RECEIPT,JSON.stringify(receipt,null,2)+'\n');
 for(const row of pending)console.error('::error::Overdue settlement '+row.sale_day+' '+row.match_no+' '+row.reason);
 for(const row of [...primaryErrors,...recoveryErrors])console.warn('::warning::Settlement source failure '+row.sale_day+' '+row.error);
 if(pending.length||recoveryErrors.length||conflicts.length)process.exitCode=2;
 if(missingVerified.length){console.error('::error::Verified settlements not published:',missingVerified.join(', '));process.exitCode=2;}
}
module.exports={validateResults,calculate,canPublishScore,main};
if(require.main===module){
 if(process.argv[2]==='--finished-mirror')writeFinishedMirror();
 else main({recoverPending:true}).catch(e=>{console.error(e);process.exitCode=1});
}

