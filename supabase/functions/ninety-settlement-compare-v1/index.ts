import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.95.0";
import { lotterySources } from "./lottery-results.ts";
import { sevenmResults } from "./sevenm-results.ts";
import { fotmobPublic } from "./fotmob-public.ts";
import { canTryLazq, lazqResults } from "./lazq-results.mjs";
const lazqEnabled = Deno.env.get("LAZQ_RESULTS_ENABLED") === "true";
const lazq = lazqResults(lazqEnabled);
const out=(a:number,b:number)=>a>b?"胜":a===b?"平":"负";
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return Response.json({ok:false,error:"POST_REQUIRED"},{status:405});
 const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
 const auth=await sb.schema("ninety_core").rpc("check_collector_token",{p_token:req.headers.get("x-ninety-collector-token")||""});
 if(auth.error||auth.data!==true)return Response.json({ok:false,error:"UNAUTHORIZED"},{status:403});
 let body:any={};try{body=await req.json()}catch{}
 const day=String(body.sale_day||""); const regression=body.regression===true; const stage=body.stage===true&&!regression; const independent=body.independent===true&&!regression;
 if(!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day))return Response.json({ok:false,error:"BAD_DATE"},{status:400});
 if(body.lazq_probe===true){
  const receipt=await lazq.probe(day);
  console.info(JSON.stringify({event:"lazq_egress_probe",sale_day:day,...receipt}));
  return Response.json({ok:receipt.reports.every(row=>row.http===200),...receipt});
 }
 const resolveLazq=lazq.batch();
 const a=await sb.schema("ninety_core").from("engine4_result_shadow_audit").select("*").eq("sale_day",day);
 if(a.error)return Response.json({ok:false,error:"AUDIT_QUERY_FAILED"},{status:502});
 const url="https://raw.githubusercontent.com/SuolunPro/suolunpro.github.io/main/data/engine4/sales/"+day+".json";
 const f=await fetch(url,{signal:AbortSignal.timeout(12000)});
 if(!f.ok)return Response.json({ok:false,error:"FROZEN_SALES_NOT_FOUND",status:f.status},{status:502});
 const doc=await f.json();
 if(doc.sale_day!==day||!Array.isArray(doc.matches))return Response.json({ok:false,error:"FROZEN_SALES_MISMATCH"},{status:502});
 const ms=doc.matches;
 const numbers=ms.map((m:any)=>String(m.match_no));
 if(new Set(numbers).size!==numbers.length)return Response.json({ok:false,error:"DUPLICATE_FROZEN_NUMBERS"},{status:502});
 const results:any[]=[];
 const archived=regression?await sb.schema("ninety_core").from("engine4_settlement_staging")
  .select("match_no,source,qiulaile_id,ft,ht,fixture_identity").eq("sale_day",day).eq("independent_verified",true):null;
 if(archived?.error)return Response.json({ok:false,error:"REGRESSION_IDENTITY_QUERY_FAILED"},{status:502});
 const evidence=regression?ms.filter((m:any)=>m.settlement?.scope==="90min_regular_ft"&&m.settlement?.ft).map((m:any)=>{
  const settled=m.settlement, source=m.result_verification?.source;
  const qiulaileId=String(settled.qiulaile_id??"");
  const frozenQiulaile=source==="qiulaile_frozen_fixture"&&/^[1-9]\d*$/.test(qiulaileId)&&qiulaileId===String(m.source_id)&&
   ["https://qiulaile.vip/api/matches?matchType=0&mode=full","https://trade.500.com/jczq/"].includes(m.source_url);
  const proof=archived?.data?.find(row=>row.match_no===m.match_no&&row.source===source&&
   String(row.qiulaile_id)===qiulaileId&&row.ft===settled.ft&&row.ht===settled.ht);
  const binding=proof?.fixture_identity;
  const lotteryQiulaile=source==="qiulaile_lottery_identity"&&/^[1-9]\d*$/.test(qiulaileId)&&
   m.source_id==="sale-board:"+day+":"+m.match_no&&binding?.sale_day===day&&binding?.match_no===m.match_no&&
   ["source_id","source_url","home","away","league","kickoff"].every(key=>binding[key]===m[key]);
  return {match_no:m.match_no,fotmob_match_id:m.fotmob_match_id??settled.fotmob_match_id,
   qiulaile_id:frozenQiulaile||lotteryQiulaile?qiulaileId:null,
   source:frozenQiulaile||lotteryQiulaile?source:null,
   fotmob_ht:settled.ht??null,fotmob_ft:settled.ft,identity_verified:true};
 }):a.data||[];

 const probe=body.verify_qiulaile_only===true;
 const sevenmEnabled=independent && !probe && Deno.env.get("SEVENM_RESULTS_ENABLED")==="true";
 const sevenm=sevenmResults(sevenmEnabled);
 const fotmobEnabled=independent && !probe && Deno.env.get("FOTMOB_RESULTS_ENABLED")==="true" &&
  Deno.env.get("FOTMOB_PUBLIC_PRIMARY_AUTHORIZED")==="true";
 const fotmob=fotmobPublic(fotmobEnabled);
 if(independent||probe){
  const pending=ms.filter((m:any)=>(probe||!m.settlement) && m.prediction?.status==="PREDICTED" &&
   !["OFFICIAL_VOID","OFFICIAL_CANCELLED"].includes(m.result_verification?.status) &&
   Date.now()>=Date.parse(String(m.kickoff).replace(" ","T")+"+08:00")+7200000 &&
   (probe||!evidence.some((e:any)=>String(e.match_no)===String(m.match_no))));
  if(pending.length){
   const resolve = lotterySources(fetch, [], undefined, !probe, sevenmEnabled ? sevenm.resolve : undefined);
   const existing=(independent&&!probe)
    ? await sb.schema("ninety_core").from("engine4_settlement_staging").select("match_no,source").eq("sale_day",day).eq("independent_verified",true)
    : null;
   if(existing?.error)return Response.json({ok:false,error:"STAGING_QUERY_FAILED"},{status:502});
   const mappings = independent && !probe && lazqEnabled
    ? await sb.schema("ninety_core").from("lazq_basic_identity_lookup_v2")
       .select("sale_day,match_no,source_id,game_id,verified_at,engine4_evidence,lazq_evidence")
       .eq("sale_day",day).in("match_no",pending.map((match:any)=>String(match.match_no)))
    : null;
   const mappingsByNumber = new Map((mappings?.data ?? []).map(row=>[String(row.match_no),row]));
   const missingTeams=[...new Set<string>(pending.flatMap((m:any)=>[
    ...(!m.fotmob_home_team_id?[String(m.home)]:[]),...(!m.fotmob_away_team_id?[String(m.away)]:[])
   ]))];
   const aliases=fotmobEnabled&&missingTeams.length
    ? await sb.schema("ninety_core").from("hao_team_alias_full_v01").select("jc_team,league_cn,fotmob_team_id").in("jc_team",missingTeams)
    : null;
   const aliasId=(name:string,league:string)=>{
    const rows=(aliases?.data??[]).filter(row=>row.jc_team===name&&Number(row.fotmob_team_id)>0);
    const exact=rows.filter(row=>row.league_cn===league);
    const ids=[...new Set((exact.length?exact:rows).map(row=>Number(row.fotmob_team_id)))];
    return ids.length===1?ids[0]:null;
   };
   const attempts=fotmobEnabled
    ? await sb.schema("ninety_core").from("engine4_result_attempts").select("match_no,detail").eq("sale_day",day)
    : null;
   if(attempts?.error)return Response.json({ok:false,error:"ATTEMPTS_QUERY_FAILED"},{status:502});
   for (const m of pending) {
    const staged=existing?.data?.find(row=>row.match_no===m.match_no);
    if(staged){
     results.push({match_no:m.match_no,status:"INDEPENDENT_STAGED",source:staged.source});
     continue;
    }
    const prior=attempts?.data?.find(row=>row.match_no===String(m.match_no))?.detail?.fixture_timing;
    const binding=prior?.fotmob_match_id&&prior?.fotmob_league_id>0&&
     prior.original_kickoff===new Date(Date.parse(String(m.kickoff).replace(" ","T")+"+08:00")).toISOString()&&
     prior.fotmob_home_team_id===Number(m.fotmob_home_team_id||aliasId(m.home,m.league))&&
     prior.fotmob_away_team_id===Number(m.fotmob_away_team_id||aliasId(m.away,m.league))
     ? {fotmob_match_id:prior.fotmob_match_id,fotmob_league_id:prior.fotmob_league_id} : {};
    const primary=await fotmob.resolve({...binding,...m,fotmob_match_id:m.fotmob_match_id||binding.fotmob_match_id},aliasId);
    if(primary.result){
     const r=primary.result;
     evidence.push({match_no:m.match_no,...r,identity_verified:true,
      fixture_identity:{...r.fixture_identity,sale_day:day,match_no:String(m.match_no),
       source_id:m.source_id,home:m.home,away:m.away,kickoff:m.kickoff},
      audit_status:"VERIFIED_UNPUBLISHED",fotmob_ft:r.ft,fotmob_ht:r.ht});
     continue;
    }
    if(primary.issue&&["NOT_DUE","SOURCE_POSTPONED","SOURCE_CANCELLED"].includes(primary.issue)){
     results.push({match_no:m.match_no,status:primary.issue,fixture_timing:primary.timing});
     continue;
    }
    if(primary.issue?.includes("SCORE_CONFLICT")){
     results.push({match_no:m.match_no,status:"SCORE_CONFLICT",issues:[primary.issue]});
     continue;
    }
    const { result, issues, deferred } = await resolve(day, m, probe);
    if(lazqEnabled && !probe && canTryLazq(result,issues,deferred)){
     const mapping=mappingsByNumber.get(String(m.match_no));
     const observation=mappings?.error
      ? {status:"IDENTITY_LOOKUP_FAILED"}
      : await resolveLazq(day,m,mapping);
     console.info(JSON.stringify({event:"lazq_fallback",sale_day:day,match_no:m.match_no,...observation}));
     if(observation.status==="RESULT_OBSERVED"){
      const fixture_identity={sale_day:day,match_no:String(m.match_no),source_id:m.source_id,
       source_url:m.source_url??null,home:m.home,away:m.away,league:m.league,kickoff:m.kickoff,
       lazq_game_id:observation.game_id,lazq_home_team_id:observation.home_team_id,lazq_away_team_id:observation.away_team_id,
       lookup_date:observation.lookup_date,observed_at:observation.observed_at,
       mapping_verified_at:observation.mapping_verified_at,
       ...(observation.actual_kickoff ? {actual_kickoff:observation.actual_kickoff,
        kickoff_evidence:observation.kickoff_evidence} : {})};
      evidence.push({match_no:m.match_no,source:"lazq_verified",fixture_identity,identity_verified:true,
       audit_status:"VERIFIED_UNPUBLISHED",fotmob_ft:observation.ft,fotmob_ht:observation.ht});
     }else{
      const diagnostic=["LAZQ_"+observation.status,
       observation.http==null?null:"LAZQ_HTTP_"+observation.http,
       observation.detail==null?null:"LAZQ_"+observation.detail].filter(Boolean);
      results.push({match_no:m.match_no,status:deferred||"LOTTERY_UNCONFIRMED",
       issues:[...(issues??[]),...diagnostic],lazq_observation:observation});
     }
     continue;
    }
    if (!result) {
     results.push({match_no:m.match_no,status:deferred||"LOTTERY_UNCONFIRMED",fixture_timing:primary.timing??prior,issues:fotmobEnabled?[primary.issue,...(issues??[])]:issues});
     if(deferred==="SCORE_CONFLICT")console.warn(JSON.stringify({event:"settlement_score_conflict",sale_day:day,match_no:m.match_no,issues}));
     continue;
    }
    if (probe) {
     results.push({match_no:m.match_no,status:"QIULAILE_VERIFIED",transport:result.transport,
      identity_method:result.fixture_identity?"sale_day_number":"source_id",id:result.qiulaile_id,ft:result.ft,ht:result.ht});
     continue;
    }
    evidence.push({match_no:m.match_no,...result,identity_verified:true,
     audit_status:"VERIFIED_UNPUBLISHED",fotmob_ft:result.ft,fotmob_ht:result.ht});
   }
  }
 }
 if(probe)return Response.json({ok:true,results});
 for(const e of evidence){
  if(!e.identity_verified||!e.fotmob_ft)continue;
  const m=ms.find((x:any)=>String(x.match_no)===String(e.match_no));
  if(!m){results.push({match_no:e.match_no,status:"MISSING_SNAPSHOT"});continue}
  if(!e.source&&!e.qiulaile_id&&((m.fotmob_match_id!=null&&Number(m.fotmob_match_id)!==Number(e.fotmob_match_id))||(m.fotmob_match_id==null&&(!Number.isSafeInteger(Number(e.fotmob_match_id))||Number(e.fotmob_match_id)<=0||!e.identity_verified)))){results.push({match_no:e.match_no,status:"ID_CONFLICT"});continue}
  const ft=String(e.fotmob_ft).split(":").map(Number),ht=e.fotmob_ht==null?null:String(e.fotmob_ht).split(":").map(Number);
  if(ft.length!==2||(ht!=null&&ht.length!==2)||ft.some((v:number)=>!Number.isInteger(v)||v<0)||ht?.some((v:number)=>!Number.isInteger(v)||v<0)||ht?.some((v:number,i:number)=>v>ft[i])){results.push({match_no:e.match_no,status:"BAD_SCORE"});continue}
  const sp=out(ft[0],ft[1]),hs=ht?out(ht[0],ht[1])+"-"+sp:null,score=ft.join(":"),total=ft[0]+ft[1],goals=total>=7?"7+":total;
  const mod=m.prediction?.modules||{},arr=(name:string,key:string)=>Array.isArray(mod[name]?.[key])?mod[name][key]:null;
  const top2=arr("胜平负","top2"),rq=Number.isInteger(m.handicap)?"让"+out(ft[0]+m.handicap,ft[1]):null,hand=arr("让球","top2"),sc3=arr("比分","top3"),sc4=arr("比分","top4"),g3=arr("总进球","top3"),half=arr("半全场","top3");
  const first=(a:any[],v:any)=>a?.length?a[0]===v:null,includes=(a:any[],v:any,n:number)=>a&&a.length>=n?a.slice(0,n).includes(v):null;
  const pick=m.single_pick,selection=mod["今日优选"]?.selection,sel=Array.isArray(selection)?selection:selection==null?[]:[selection],cold=mod["冷门预警"]||{},coldActual=cold.direction==="主队不胜"?sp!=="胜":cold.direction==="主队不败"?sp!=="负":cold.direction==="分胜负"?sp!=="平":null;
  const hits:any={"胜平负Top1":mod["胜平负"]?.top1==null?null:mod["胜平负"].top1===sp,"胜平负Top2":includes(top2,sp,2),"让球Top1":rq?first(hand,rq):null,"让球Top2":rq?includes(hand,rq,2):null,"比分Top1":first(sc3,score),"比分Top3":includes(sc3,score,3),"比分Top4":includes(sc4,score,4),"总进球Top1":first(g3,goals),"总进球Top3":includes(g3,goals,3),"半全场Top1":hs===null?null:first(half,hs),"半全场Top3":hs===null?null:includes(half,hs,3),"今日优选Top1":sel.length?sel[0]===sp:null,"今日优选Top2":sel.length>=2?sel.slice(0,2).includes(sp):null,"冷门预警":cold.triggered===true?coldActual:null,"单选精选":["SELECTED","HISTORICAL_COHORT"].includes(pick?.status)?pick.play==="让球"?(rq===null?null:pick.direction===rq):pick.direction===sp:null};
  hits["今日优选"]=hits["今日优选Top2"]??hits["今日优选Top1"];
  const status=(v:any,empty="NO_FORMAL_SELECTION")=>v===true?"HIT":v===false?"MISS":empty;
  const detail=(name:string,actual:any,picks:any,fields:string[])=>{
   const values:any={};for(const field of fields)values[field]=hits[name+field];
   const primary=[...fields].reverse().map(field=>values[field]).find(v=>v!==null&&v!==undefined);
   return {actual,picks:picks??null,hits:values,status:status(primary)};
  };
  const module_results:any={
   "胜平负":detail("胜平负",sp,top2,["Top1","Top2"]),
   "让球":detail("让球",rq,hand,["Top1","Top2"]),
   "比分":detail("比分",score,sc4?.length?sc4:sc3,["Top1","Top3","Top4"]),
   "总进球":detail("总进球",goals,g3,["Top1","Top3"]),
   "半全场":hs===null?{actual:null,picks:half,hits:{Top1:null,Top3:null},status:"PENDING_HALFTIME"}:detail("半全场",hs,half,["Top1","Top3"]),
   "今日优选":{actual:sp,picks:sel,hits:{Top1:hits["今日优选Top1"],Top2:hits["今日优选Top2"]},hit:hits["今日优选"],status:status(hits["今日优选"])},
   "冷门预警":{actual:sp,direction:cold.triggered===true?cold.direction??null:null,upset_occurred:cold.triggered===true?coldActual:null,hit:hits["冷门预警"],status:status(hits["冷门预警"],"NO_FORMAL_TRIGGER")},
   "单选精选":{actual:pick?.play==="让球"?rq:sp,direction:pick?.direction??null,hit:hits["单选精选"],status:status(hits["单选精选"])}
  };
  const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
  const moduleDiff=!!m.settlement&&(m.settlement.module_results==null||JSON.stringify(canonical(m.settlement.module_results))!==JSON.stringify(canonical(module_results)));
  const old=m.settlement?.hits||{},diff=Object.keys(hits).filter(k=>!!m.settlement&&(!Object.prototype.hasOwnProperty.call(old,k)||old[k]!==hits[k]));
  if(stage&&e.audit_status==="MATCHES_PUBLISHED"&&diff.length===0&&!moduleDiff&&m.settlement?.ft===e.fotmob_ft&&m.settlement?.ht===e.fotmob_ht&&m.prediction?.status==="PREDICTED"&&m.predicted_at&&Date.parse(m.predicted_at)<Date.parse(String(m.kickoff).replace(" ","T")+"+08:00")){ const write=await sb.schema("ninety_core").from("engine4_settlement_staging").upsert({sale_day:day,match_no:String(e.match_no),fotmob_match_id:Number(e.fotmob_match_id),ht:e.fotmob_ht,ft:e.fotmob_ft,hits,module_results,compared_to_published:true,discrepancies:[]},{onConflict:"sale_day,match_no",ignoreDuplicates:true});if(write.error){results.push({match_no:e.match_no,status:"STAGING_WRITE_FAILED",error:write.error.code});continue;} }
  if(independent&&["VERIFIED_UNPUBLISHED","MATCHES_PUBLISHED"].includes(e.audit_status)&&m.prediction?.status==="PREDICTED"&&m.predicted_at&&m.kickoff){
   const ko=Date.parse(String(m.kickoff).replace(" ","T")+"+08:00"),pred=Date.parse(m.predicted_at);
   const safe=Number.isFinite(ko)&&Number.isFinite(pred)&&pred<ko&&Date.now()>=ko+7200000&&
    (e.audit_status==="VERIFIED_UNPUBLISHED"&&!m.settlement||e.audit_status==="MATCHES_PUBLISHED"&&!!m.settlement&&m.settlement.ht===e.fotmob_ht&&m.settlement.ft===e.fotmob_ft&&diff.length===0&&!moduleDiff);
   if(safe){
    const write=await sb.schema("ninety_core").from("engine4_settlement_staging").upsert({sale_day:day,match_no:String(e.match_no),fotmob_match_id:e.source?null:Number(e.fotmob_match_id),qiulaile_id:e.qiulaile_id||null,source:e.source||"supabase_verified_audit",fixture_identity:e.fixture_identity??null,ht:e.fotmob_ht,ft:e.fotmob_ft,hits,module_results,independent_verified:true,published_settlement_present:!!m.settlement,compared_to_published:!!m.settlement,discrepancies:[]},{onConflict:"sale_day,match_no",ignoreDuplicates:true});
    if(write.error){results.push({match_no:e.match_no,status:"INDEPENDENT_WRITE_FAILED",error:write.error.code});continue;}
    results.push({match_no:e.match_no,status:"INDEPENDENT_STAGED",source:e.source||"supabase_verified_audit",fixture_timing:e.fixture_identity,ht:e.fotmob_ht,ft:e.fotmob_ft,published:!!m.settlement,hit_fields:Object.keys(hits).length,module_fields:Object.keys(module_results).length,module_parity:!moduleDiff});continue;
   }
  }
  results.push({match_no:e.match_no,status:diff.length||moduleDiff?"MISMATCH":"MATCH",ht:e.fotmob_ht,ft:e.fotmob_ft,compared:Object.keys(hits).length,module_parity:!moduleDiff,differences:diff.map(k=>({field:k,computed:hits[k],published:old[k]})),has_published_settlement:!!m.settlement,staging_eligible:!!(stage&&diff.length===0&&m.settlement?.ft===e.fotmob_ft&&m.settlement?.ht===e.fotmob_ht)});
 }
 if(independent)console.info(JSON.stringify({event:"sevenm_settlement",sale_day:day,enabled:sevenmEnabled,network_requests:sevenm.networkRequests}));
 return Response.json({ok:true,fotmob_public_enabled:fotmobEnabled,fotmob_public_requests:fotmob.requests,fotmob_public_cache_hits:fotmob.hits,sevenm_enabled:sevenmEnabled,sevenm_network_requests:sevenm.networkRequests,mode:regression?"published_score_regression_no_writes":"shadow_compare_no_writes",sale_day:day,total:results.length,matched:results.filter(x=>x.status==="MATCH").length,results});
});


