import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.95.0";
// A published, fully verified Qiulaile result can close a stale attempt even when
// GitHub recovered it directly and never created a Supabase staging row.
// This only reconciles retry metadata; it never publishes or changes a score.
function canReconcilePublished(day:string, match:any, uniqueNumber:boolean, staged:any, stagingReadFailed:boolean, now:number):boolean {
 if(stagingReadFailed || !uniqueNumber || match.result_verification?.status!=="VERIFIED" || match.settlement?.scope!=="90min_regular_ft")return false;
 const final=match.settlement;
 if(staged)return staged.independent_verified===true && staged.ft===final.ft && (staged.ht==null || staged.ht===final.ht);
 if(match.sale_day!==day || final.halftime_pending===true || typeof final.ft!=="string" || typeof final.ht!=="string" || !/^\d+:\d+$/.test(final.ft) || !/^\d+:\d+$/.test(final.ht))return false;
 const source=match.result_verification.source, id=String(final.qiulaile_id??"");
 if(!/^[1-9]\d*$/.test(id) || final.source_url!=="https://qiulaile.vip/api/matches?matchType=0&mode=full")return false;
 const number=String(match.match_no);
 if(!/^\d{3}$/.test(number) || !String(match.home??"").trim() || !String(match.away??"").trim())return false;
 if(source==="qiulaile_frozen_fixture"){if(String(match.source_id)!==id)return false;}
 else if(source==="qiulaile_lottery_identity"){if(String(match.source_id)!=="sale-board:"+day+":"+number)return false;}
 else return false;
 const kickoff=Date.parse(String(match.kickoff??"").replace(" ","T")+"+08:00"), verified=Date.parse(String(final.verified_at??"")), checked=Date.parse(String(match.result_verification.checked_at??""));
 return Number.isFinite(kickoff)&&Number.isFinite(verified)&&Number.isFinite(checked)&&verified>=kickoff&&checked>=kickoff&&verified<=now&&checked<=now;
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return Response.json({ok:false,error:"POST_REQUIRED"},{status:405});
 const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||Deno.env.get("SUPABASE_SECRET_KEY");
 if(!key)return Response.json({ok:false,error:"KEY_MISSING"},{status:503});
 const sb=createClient(Deno.env.get("SUPABASE_URL")!,key);
 const auth=await sb.schema("ninety_core").rpc("check_collector_token",{p_token:req.headers.get("x-ninety-collector-token")||""});
 if(auth.error||auth.data!==true)return Response.json({ok:false,error:"UNAUTHORIZED"},{status:403});
 try{
 const now=Date.now();
 // Keep the legacy provider available for explicit reactivation after authorization is restored.
 const fotmobEnabled=Deno.env.get("SETTLEMENT_FOTMOB_ENABLED")==="true";
 // Optional provider-authorized gateway implementing the FotMob result schema.
 const fotmobBase=Deno.env.get("FOTMOB_RESULTS_BASE_URL")||"https://www.fotmob.com";
 const fotmobToken=Deno.env.get("FOTMOB_RESULTS_BEARER_TOKEN");
 const fotmobHeaders:Record<string,string>={"User-Agent":"Mozilla/5.0","Accept":"application/json"};
 if(fotmobToken&&Deno.env.get("FOTMOB_RESULTS_BASE_URL"))fotmobHeaders.Authorization="Bearer "+fotmobToken;
 const urls=["https://suolunpro.github.io/data/engine4/latest.json?v="+Math.floor(now/60000)];
 const today=new Date(now+8*3600000).toISOString().slice(0,10);
 for(let offset=0;offset<4;offset++){const day=new Date(Date.parse(today+"T00:00:00Z")-offset*86400000).toISOString().slice(0,10);urls.push("https://suolunpro.github.io/data/engine4/sales/"+day+".json?v="+Math.floor(now/60000))}
 const holds=await sb.schema("ninety_core").from("engine4_result_attempts").select("sale_day,match_no,status,last_checked_at,fotmob_match_id").order("last_checked_at",{ascending:true});
 if(holds.error)throw holds.error;
 const held=new Map<string,any>();for(const row of holds.data||[]){held.set(row.sale_day+"/"+row.match_no,row);}
 // Revisit older failed attempts in rotation. Current sale days are still checked every run.
 const older=new Set<string>();
 for(const row of holds.data||[]){
  if(older.size>=2)break;
  if(["OFFICIAL_VOID","OFFICIAL_CANCELLED","MATCHES_PUBLISHED"].includes(row.status)||
     now-Date.parse(row.last_checked_at)<21600000||urls.some(u=>u.includes("/"+row.sale_day+".json")))continue;
  older.add(row.sale_day);
 }
 for(const day of older)urls.push("https://suolunpro.github.io/data/engine4/sales/"+day+".json?v="+Math.floor(now/60000));
 const docs:any[]=[];const seen=new Set<string>();const sourceErrors:any[]=[];
 for(const url of urls){try{const resp=await fetch(url,{signal:AbortSignal.timeout(8000)});if(!resp.ok){if(resp.status!==404||url.includes("/latest.json"))sourceErrors.push({url:url.split("/").pop(),status:resp.status});continue}const doc=await resp.json();if(!Array.isArray(doc.matches)||!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(String(doc.sale_day||""))||seen.has(doc.sale_day))continue;if(url.includes("/sales/"))seen.add(doc.sale_day);const previous=docs.findIndex((d:any)=>d.sale_day===doc.sale_day);if(previous>=0)docs[previous]=doc;else docs.push(doc)}catch(e){sourceErrors.push({url:url.split("/").pop(),error:String(e).slice(0,80)})}}
 if(!docs.length)return Response.json({ok:false,error:"NO_VALID_SNAPSHOTS",source_errors:sourceErrors},{status:502});
 const publicationErrors:string[]=[];
 let publicationReconciled=0;
 const publicationCandidates=docs.flatMap(doc=>doc.matches.flatMap((match:any)=>{
  const row=held.get(doc.sale_day+"/"+String(match.match_no));
  return row && !["MATCHES_PUBLISHED","OFFICIAL_VOID","OFFICIAL_CANCELLED"].includes(row.status) &&
   match.result_verification?.status==="VERIFIED" && match.settlement?.scope==="90min_regular_ft"
   ? [{day:doc.sale_day,match,row,uniqueNumber:doc.matches.filter((m:any)=>String(m.match_no)===String(match.match_no)).length===1}] : [];
 }));
 if(publicationCandidates.length){
  const days=[...new Set(publicationCandidates.map(candidate=>candidate.day))];
  const staged=await sb.schema("ninety_core").from("engine4_settlement_staging")
   .select("sale_day,match_no,ft,ht,independent_verified").in("sale_day",days);
  if(staged.error)publicationErrors.push("STAGING_READ_FAILED");
  const indexed=new Map((staged.data??[]).map(row=>[row.sale_day+"/"+row.match_no,row]));
  for(const {day,match,row,uniqueNumber} of publicationCandidates){
   const verified=indexed.get(day+"/"+match.match_no);
   if(!canReconcilePublished(day,match,uniqueNumber,verified,!!staged.error,now))continue;
   const result=await sb.schema("ninety_core").from("engine4_result_attempts")
    .update({status:"MATCHES_PUBLISHED"}).eq("sale_day",day).eq("match_no",String(match.match_no))
    .eq("status",row.status).eq("last_checked_at",row.last_checked_at).select("match_no");
   if(result.error)publicationErrors.push(day+"/"+match.match_no+":UPDATE_FAILED");
   else publicationReconciled+=result.data?.length??0;
  }
 }
 const work:any[]=[];
 for(const doc of docs){const due=doc.matches.filter((m:any)=>{const t=Date.parse(String(m.kickoff||"").replace(" ","T")+"+08:00");return Number.isFinite(t)&&t<now-7200000});
 const pending=due.filter((m:any)=>m.result_verification?.status!=="VERIFIED" && !m.settlement);
 const sample=pending.filter((m:any)=>m.prediction?.status==="PREDICTED" && !["OFFICIAL_VOID","OFFICIAL_CANCELLED"].includes(m.result_verification?.status));
 for(const m of sample){const h=held.get(doc.sale_day+"/"+m.match_no);if(h&&(["OFFICIAL_VOID","OFFICIAL_CANCELLED"].includes(h.status)||h.status==="POSTPONED"&&now-Date.parse(h.last_checked_at)<21600000))continue;work.push({m,doc});}
 }
 const sample=work;
 const due=work;const pending=work.filter(({m}:any)=>m.result_verification?.status!=="VERIFIED");
 const results:any[]=[]; const auditErrors=[]; let auditWritten=0;
 for(const item of sample){ let {m,doc}=item;
  if(!fotmobEnabled){
   results.push({match_no:m.match_no,status:"FOTMOB_DISABLED"});
   continue;
  }
  let id=Number(m.fotmob_match_id);
  // Resolve missing fixture IDs only from a UNIQUE, verified team+kickoff match.
  // Never alter the published prematch snapshot or guess a fixture from kickoff alone.
  if(!Number.isSafeInteger(id)||id<=0){
   try{
    const kickoff=Date.parse(String(m.kickoff||"").replace(" ","T")+"+08:00");
    const aliases:Record<string,string[]>={"浦项制铁":["pohang steelers","fc pohang steelers"],"上海海港":["shanghai port","shanghai port fc"],"磐田喜悦":["jubilo iwata"],"RB大宫松鼠":["rb omiya ardija","omiya ardija"],"哥伦布":["columbus","columbus crew"],"哥伦布机员":["columbus","columbus crew"],"迈阿密国际":["inter miami","inter miami cf"],"莱切":["lecce"],"赫塔费":["getafe","getafe cf"],"赫塔菲":["getafe","getafe cf"]};
    const norm=(s:any)=>String(s||'').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
    const homeNames=(aliases[String(m.home)]||[String(m.home||"")]).map(norm);
    const awayNames=(aliases[String(m.away)]||[String(m.away||"")]).map(norm);
    const candidates=new Map<number,{home:number,away:number}>(); const resolveDiagnostics:any[]=[];
    if(Number.isFinite(kickoff)){
     const day=new Date(kickoff);
     for(const delta of [-1,0,1]){
      const date=new Date(day.getTime()+delta*86400000).toISOString().slice(0,10).replace(/-/g,"");
      let resp:Response|null=null;let endpoint=""; for(const path of ["/api/data/matches?date="]){try{const x=await fetch(new URL(path+date,fotmobBase),{signal:AbortSignal.timeout(8000),headers:fotmobHeaders,redirect:"error"});resolveDiagnostics.push({date,path,http:x.status});if(x.ok){resp=x;endpoint=path;break}}catch(e){resolveDiagnostics.push({date,path,error:String(e).slice(0,100)})}} if(!resp)continue;
      const payload=await resp.json();resolveDiagnostics.push({date,endpoint,leagues:Array.isArray(payload.leagues)?payload.leagues.length:0});
      for(const league of payload.leagues||[])for(const f of league.matches||[]){
       if(/omiya|iwata|大宮|磐田|columbus|miami/i.test(String(f.home?.name||"")+" "+String(f.away?.name||"")))resolveDiagnostics.push({fixture:f.id,home:f.home?.name,away:f.away?.name,home_id:f.home?.id,away_id:f.away?.id,utc:f.status?.utcTime,league:league.name,checks:{home:homeNames.includes(norm(f.home?.name)),away:awayNames.includes(norm(f.away?.name)),time_diff_ms:Date.parse(String(f.status?.utcTime||""))-kickoff,home_id_match:!m.fotmob_home_team_id||Number(m.fotmob_home_team_id)===Number(f.home?.id),away_id_match:!m.fotmob_away_team_id||Number(m.fotmob_away_team_id)===Number(f.away?.id)},expected:{homeNames,awayNames,kickoff}});
       const h=f.home||{},a=f.away||{};
       const hId=Number(h.id),aId=Number(a.id),fid=Number(f.id);
       const t=Date.parse(String(f.status?.utcTime||""));
       if(!Number.isSafeInteger(fid)||!Number.isSafeInteger(hId)||!Number.isSafeInteger(aId)||!Number.isFinite(t)||Math.abs(t-kickoff)>600000)continue;
       if(m.fotmob_home_team_id&&Number(m.fotmob_home_team_id)!==hId)continue;
       if(m.fotmob_away_team_id&&Number(m.fotmob_away_team_id)!==aId)continue;
       if((!m.fotmob_home_team_id&&!homeNames.includes(norm(h.name)))||
          (!m.fotmob_away_team_id&&!awayNames.includes(norm(a.name))))continue;
       candidates.set(fid,{home:hId,away:aId});
      }
     }
    }
    if(candidates.size!==1){results.push({match_no:m.match_no,status:candidates.size>1?"FIXTURE_AMBIGUOUS":resolveDiagnostics.some(d=>d.http===401||d.http===403)?"FOTMOB_AUTH_FAILED":"NO_FOTMOB_ID",missing_fotmob_id:true,candidate_count:candidates.size,resolve_diagnostics:resolveDiagnostics});continue}
    const found=[...candidates.entries()][0];id=found[0];
    m={...m,fotmob_match_id:id,fotmob_home_team_id:found[1].home,fotmob_away_team_id:found[1].away};
   }catch(e){results.push({match_no:m.match_no,status:"FIXTURE_RESOLVE_FAILED",detail:String(e).slice(0,140)});continue}
  }
  try{
   const r=await fetch(new URL("/api/data/matchDetails?matchId="+id,fotmobBase),{signal:AbortSignal.timeout(10000),headers:fotmobHeaders,redirect:"error"});
   if(!r.ok){results.push({match_no:m.match_no,status:"HTTP_"+r.status});continue}
   const d=await r.json(),h=d.header||{},teams=h.teams||{},status=h.status||{};
   const home=teams.home||teams[0],away=teams.away||teams[1];
   const kickoff=Date.parse(String(m.kickoff||"").replace(" ","T")+"+08:00");
   const fotmobKickoff=Date.parse(String(d.general?.matchTimeUTCDate||""));
   const valid=String(d.general?.matchId)===String(id)&&Number(d.general?.homeTeam?.id)===Number(m.fotmob_home_team_id)&&Number(d.general?.awayTeam?.id)===Number(m.fotmob_away_team_id)&&Number(home?.id)===Number(m.fotmob_home_team_id)&&Number(away?.id)===Number(m.fotmob_away_team_id)&&Number.isFinite(kickoff)&&Number.isFinite(fotmobKickoff)&&Math.abs(kickoff-fotmobKickoff)<=1800000;
   const score=String(status.scoreStr||"").match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
   const ft=score?score[1]+":"+score[2]:null;
   const halves=((((d.content||{}).matchFacts||{}).events||{}).events||[]).filter((e:any)=>e.type==="Half"&&e.halfStrShort==="HT");
   const rawHt=halves.length===1&&Number.isInteger(halves[0].homeScore)&&Number.isInteger(halves[0].awayScore)?halves[0].homeScore+":"+halves[0].awayScore:null;
   const ht=rawHt??(ft==="0:0"?"0:0":null);
   const htSafe=ht&&score&&Number(ht.split(":")[0])<=Number(score[1])&&Number(ht.split(":")[1])<=Number(score[2]);
   const eligible=valid&&status.finished===true&&!status.cancelled&&!status.awarded&&(status.reason?.short==="FT"&&!/extra time|penalt/i.test(String(status.reason?.long||""))||status.reason?.short==="Pen"&&String(m.league)==="美职业"&&ft!==null&&String(status.scoreStr||"").trim()===String(score?.[1])+" - "+String(score?.[2])&&!(((((d.content||{}).matchFacts||{}).events||{}).events||[]).some((e:any)=>e.type==="Half"&&/^(1ET|2ET|ET)$/i.test(String(e.halfStrShort||"")))))&&!!ft&&!!htSafe&&Number(home?.score)===Number(score?.[1])&&Number(away?.score)===Number(score?.[2]);
   const auditStatus=!valid?"IDENTITY_MISMATCH":!eligible?(status.reason?.short==="PP"?"POSTPONED":"NOT_90MIN_FT"):!m.settlement?"VERIFIED_UNPUBLISHED":m.settlement?.ft===ft&&m.settlement?.ht===ht?"MATCHES_PUBLISHED":"SCORE_DIFFERS";
   results.push({match_no:m.match_no,status:auditStatus,fotmob_ft:eligible?ft:null,fotmob_ht:eligible?ht:null,published_ft:m.settlement?.ft||null,diagnostics:eligible?undefined:{finished:status.finished,reason:status.reason?.short,score_string:status.scoreStr,header_scores:[home?.score,away?.score],ht_available:!!ht,identity_valid:valid}});
   if(eligible&&/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(String(doc.sale_day||""))){
    const saved=await sb.schema("ninety_core").from("engine4_result_shadow_audit").upsert({sale_day:doc.sale_day,match_no:String(m.match_no),fotmob_match_id:id,home_team_id:Number(m.fotmob_home_team_id),away_team_id:Number(m.fotmob_away_team_id),fotmob_ft:ft,fotmob_ht:ht,identity_verified:true,published_ft:m.settlement?.ft||null,audit_status:auditStatus,checked_at:new Date().toISOString()},{onConflict:"sale_day,match_no"});
    if(saved.error)auditErrors.push({match_no:m.match_no,error:saved.error.message});else auditWritten++;
   }
  }catch(e){results.push({match_no:m.match_no,status:"FETCH_ERROR",detail:String(e)})}
 }
 let independentRun:any=[];
 if(sample.length>0){
  for(const saleDay of [...new Set(sample.map(({doc}:any)=>doc.sale_day))]){
   try{
    const u=Deno.env.get("SUPABASE_URL")+"/functions/v1/ninety-settlement-compare-v1";
    const resp=await fetch(u,{method:"POST",headers:{"Content-Type":"application/json","Authorization":req.headers.get("Authorization")||"","apikey":req.headers.get("apikey")||"","x-ninety-collector-token":req.headers.get("x-ninety-collector-token")||""},body:JSON.stringify({sale_day:saleDay,independent:true}),signal:AbortSignal.timeout(36000)});
    const payload=await resp.json().catch(()=>({}));
    independentRun.push({sale_day:saleDay,http_status:resp.status,ok:resp.ok&&payload.ok===true,sevenm_enabled:payload.sevenm_enabled,sevenm_network_requests:payload.sevenm_network_requests,results:(payload.results||[]).map((r:any)=>({match_no:r.match_no,status:r.status,source:r.source,issues:r.issues,fixture_timing:r.fixture_timing,error:r.error}))});
   }catch(e){independentRun.push({sale_day:saleDay,ok:false,error:String(e).slice(0,180)})}
  }
 }
 // Keep a durable per-match retry trail. A failed or unfinished fixture stays eligible on the next run.
 for(let i=0;i<sample.length;i++){
  const {m,doc}=sample[i],result=results[i]||{status:"UNKNOWN"};
  const independent=independentRun.find((run:any)=>run.sale_day===doc.sale_day);
  const staged=independent?.results?.find((row:any)=>String(row.match_no)===String(m.match_no)&&row.status==="INDEPENDENT_STAGED");
  const deferred=independent?.results?.some((row:any)=>String(row.match_no)===String(m.match_no)&&row.status==="POSTPONED");
  const providerStatus=independent?.results?.find((row:any)=>String(row.match_no)===String(m.match_no))?.status;
  const status=staged?"VERIFIED_UNPUBLISHED":deferred?"POSTPONED":providerStatus||(independent?.ok===false?"SETTLEMENT_COMPARE_FAILED":String(result.status));
  result.fixture_timing=independent?.results?.find((row:any)=>String(row.match_no)===String(m.match_no))?.fixture_timing;
  result.fotmob_status=result.status;
  result.status=status;
  result.sale_day=doc.sale_day;
  const existing=await sb.schema("ninety_core").from("engine4_result_attempts").select("attempts,detail").eq("sale_day",doc.sale_day).eq("match_no",String(m.match_no)).maybeSingle();
  if(existing.error){auditErrors.push({match_no:m.match_no,error:"ATTEMPT_READ: "+existing.error.message});continue}
  result.fixture_timing??=existing.data?.detail?.fixture_timing;
  const saved=await sb.schema("ninety_core").from("engine4_result_attempts").upsert({sale_day:doc.sale_day,match_no:String(m.match_no),fotmob_match_id:Number(m.fotmob_match_id)||null,status,detail:{...result,independent:independent?.results?.filter((row:any)=>String(row.match_no)===String(m.match_no)),independent_error:independent?.ok===false?independent.error||independent.http_status:undefined},attempts:(existing.data?.attempts||0)+1,last_checked_at:new Date().toISOString()},{onConflict:"sale_day,match_no"});
  if(saved.error)auditErrors.push({match_no:m.match_no,error:"ATTEMPT_WRITE: "+saved.error.message});
 }
 const staged=new Set(independentRun.flatMap((run:any)=>(run.results||[])
  .filter((row:any)=>row.status==="INDEPENDENT_STAGED")
  .map((row:any)=>run.sale_day+"/"+row.match_no)));
 const deferred=new Set(results.filter(r=>r.status==="POSTPONED").map(r=>r.sale_day+"/"+r.match_no));
 const unresolved=sample.filter(({m,doc}:any)=>!staged.has(doc.sale_day+"/"+m.match_no)&&!deferred.has(doc.sale_day+"/"+m.match_no))
  .map(({m,doc}:any)=>({sale_day:doc.sale_day,match_no:m.match_no,
   status:results.find(r=>r.sale_day===doc.sale_day&&r.match_no===m.match_no)?.status||"UNKNOWN"}));
 const ok=unresolved.length===0&&auditErrors.length===0&&sourceErrors.length===0&&publicationErrors.length===0;
 return Response.json({ok,mode:"automatic_settlement_verification",fotmob_enabled:fotmobEnabled,sale_days:docs.map((d:any)=>d.sale_day),
  total:docs.reduce((n:number,d:any)=>n+d.matches.length,0),due:due.length,pending:pending.length,
  checked:results.length,verified_staging:staged.size,deferred:[...deferred],unresolved,audit_written:auditWritten,
  audit_errors:auditErrors,source_errors:sourceErrors,publication_reconciled:publicationReconciled,
  publication_errors:publicationErrors,independent_run:independentRun,results,
  checked_at:new Date().toISOString()},{status:ok?200:503});
 }catch(e){return Response.json({ok:false,error:String(e)},{status:502})}
});

