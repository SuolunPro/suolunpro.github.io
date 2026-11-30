import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.95.0";
import { findQiulaileFixture, QIULAILE_URL } from "./qiulaile-fixture.ts";
const out=(a:number,b:number)=>a>b?"胜":a===b?"平":"负";
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return Response.json({ok:false,error:"POST_REQUIRED"},{status:405});
 const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
 const auth=await sb.schema("ninety_core").rpc("check_collector_token",{p_token:req.headers.get("x-ninety-collector-token")||""});
 if(auth.error||auth.data!==true)return Response.json({ok:false,error:"UNAUTHORIZED"},{status:403});
 let body:any={};try{body=await req.json()}catch{}
 const day=String(body.sale_day||""); const regression=body.regression===true; const stage=body.stage===true&&!regression; const independent=body.independent===true&&!regression;
 if(!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day))return Response.json({ok:false,error:"BAD_DATE"},{status:400});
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
 const evidence=regression?ms.filter((m:any)=>m.settlement?.scope==="90min_regular_ft"&&m.settlement?.ht&&m.settlement?.ft).map((m:any)=>({match_no:m.match_no,fotmob_match_id:m.fotmob_match_id,fotmob_ht:m.settlement.ht,fotmob_ft:m.settlement.ft,identity_verified:true})):a.data||[];

 const probe=body.verify_qiulaile_only===true;
 if(independent||probe){
  const pending=ms.filter((m:any)=>(probe||!m.settlement) && m.prediction?.status==="PREDICTED" &&
   Date.now()>=Date.parse(String(m.kickoff).replace(" ","T")+"+08:00")+7200000 &&
   (probe||!evidence.some((e:any)=>String(e.match_no)===String(m.match_no))));
  if(pending.length){
   try{
   const url=QIULAILE_URL;
   const mirror="https://raw.githubusercontent.com/SuolunPro/suolunpro.github.io/main/data/engine4/qiulaile-finished.json?v="+Math.floor(Date.now()/60000);
   let mirrored:Promise<any[]>|undefined;
   async function read(endpoint:string,timeout:number){
    const feed=await fetch(endpoint,{headers:{'User-Agent':'Mozilla/5.0','accept':'application/json'},signal:AbortSignal.timeout(timeout)});
    if(!feed.ok)throw Error("QIULAILE_HTTP_"+feed.status);
    const data=await feed.json();
    if(!Array.isArray(data.matches))throw Error("QIULAILE_BAD_FEED");
    return data.matches;
   }
   let directUnavailable=false;
   const rows=await read(url,5000).catch(()=>{directUnavailable=true;return []});
   const readMirror=()=>mirrored??=read(mirror,8000).catch(error=>{
    if(directUnavailable)throw error;
    return [];
   });

   for(const m of pending){
    const matched=findQiulaileFixture(day,m,rows)??findQiulaileFixture(day,m,rows,await readMirror());
    const f=matched?.fixture as any;
    const score=/^(\d+):(\d+) \((\d+):(\d+)\)$/.exec(f?.scoreText||"");
    if(!f||f.state!=="finished"||f.statusText!=="完"||!score ||
     Number(score[1])!==f.homeScore||Number(score[2])!==f.awayScore||
     f.halfScoreText!=="半 "+score[3]+":"+score[4] ||
     Number(score[3])>Number(score[1])||Number(score[4])>Number(score[2])||
     /杯|淘汰|附加|季后|决赛|美职业/.test(m.league) ||
     !/联|甲|乙|超|英冠|德丙/.test(m.league)){
     results.push({match_no:m.match_no,status:"QIULAILE_UNCONFIRMED"});continue;
    }
    if(probe){results.push({match_no:m.match_no,status:'QIULAILE_VERIFIED',transport:matched?.fromMirror?'github_mirror':'direct',identity_method:matched?.identity?'sale_day_number':'source_id',id:f.id,ft:score[1]+':'+score[2],ht:score[3]+':'+score[4]});continue}
    evidence.push({match_no:m.match_no,qiulaile_id:String(f.id),fixture_identity:matched?.identity??null,identity_verified:true,
     audit_status:"VERIFIED_UNPUBLISHED",fotmob_ft:score[1]+":"+score[2],fotmob_ht:score[3]+":"+score[4]});
   }
   }catch(err){results.push({status:'QIULAILE_FETCH_FAILED',error:String(err)})}
  }
 }
 if(probe)return Response.json({ok:true,results});
 for(const e of evidence){
  if(!e.identity_verified||!e.fotmob_ht||!e.fotmob_ft)continue;
  const m=ms.find((x:any)=>String(x.match_no)===String(e.match_no));
  if(!m){results.push({match_no:e.match_no,status:"MISSING_SNAPSHOT"});continue}
  if(!e.qiulaile_id&&((m.fotmob_match_id!=null&&Number(m.fotmob_match_id)!==Number(e.fotmob_match_id))||(m.fotmob_match_id==null&&(!Number.isSafeInteger(Number(e.fotmob_match_id))||Number(e.fotmob_match_id)<=0||!e.identity_verified)))){results.push({match_no:e.match_no,status:"ID_CONFLICT"});continue}
  const ft=String(e.fotmob_ft).split(":").map(Number),ht=String(e.fotmob_ht).split(":").map(Number);
  if(ft.length!==2||ht.length!==2||ft.some((v:number)=>!Number.isInteger(v)||v<0)||ht.some((v:number)=>!Number.isInteger(v)||v<0)||ht[0]>ft[0]||ht[1]>ft[1]){results.push({match_no:e.match_no,status:"BAD_SCORE"});continue}
  const sp=out(ft[0],ft[1]),hs=out(ht[0],ht[1])+"-"+sp,score=ft.join(":"),total=ft[0]+ft[1],goals=total>=7?"7+":total;
  const mod=m.prediction?.modules||{},arr=(name:string,key:string)=>Array.isArray(mod[name]?.[key])?mod[name][key]:null;
  const top2=arr("胜平负","top2"),rq=Number.isInteger(m.handicap)?"让"+out(ft[0]+m.handicap,ft[1]):null,hand=arr("让球","top2"),sc3=arr("比分","top3"),sc4=arr("比分","top4"),g3=arr("总进球","top3"),half=arr("半全场","top3");
  const first=(a:any[],v:any)=>a?a[0]===v:null,includes=(a:any[],v:any,n:number)=>a&&a.length>=n?a.slice(0,n).includes(v):null;
  const pick=m.single_pick,selection=mod["今日优选"]?.selection,sel=Array.isArray(selection)?selection:selection==null?[]:[selection],cold=mod["冷门预警"]||{},coldActual=cold.direction==="主队不胜"?sp!=="胜":cold.direction==="主队不败"?sp!=="负":null;
  const hits:any={"胜平负Top1":mod["胜平负"]?.top1==null?null:mod["胜平负"].top1===sp,"胜平负Top2":includes(top2,sp,2),"让球Top1":rq?first(hand,rq):null,"让球Top2":rq?includes(hand,rq,2):null,"比分Top1":first(sc3,score),"比分Top3":includes(sc3,score,3),"比分Top4":includes(sc4,score,4),"总进球Top1":first(g3,goals),"总进球Top3":includes(g3,goals,3),"半全场Top1":first(half,hs),"半全场Top3":includes(half,hs,3),"今日优选Top1":sel.length?sel[0]===sp:null,"今日优选Top2":sel.length>=2?sel.slice(0,2).includes(sp):null,"冷门预警":cold.triggered===true?coldActual:null,"单选精选":["SELECTED","HISTORICAL_COHORT"].includes(pick?.status)?pick.play==="让球"?(rq===null?null:pick.direction===rq):pick.direction===sp:null};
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
   "半全场":detail("半全场",hs,half,["Top1","Top3"]),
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
    const write=await sb.schema("ninety_core").from("engine4_settlement_staging").upsert({sale_day:day,match_no:String(e.match_no),fotmob_match_id:e.qiulaile_id?null:Number(e.fotmob_match_id),qiulaile_id:e.qiulaile_id||null,source:e.fixture_identity?'qiulaile_lottery_identity':e.qiulaile_id?'qiulaile_frozen_fixture':'supabase_verified_audit',fixture_identity:e.fixture_identity??null,ht:e.fotmob_ht,ft:e.fotmob_ft,hits,module_results,independent_verified:true,published_settlement_present:!!m.settlement,compared_to_published:!!m.settlement,discrepancies:[]},{onConflict:"sale_day,match_no",ignoreDuplicates:true});
    if(write.error){results.push({match_no:e.match_no,status:"INDEPENDENT_WRITE_FAILED",error:write.error.code});continue;}
    results.push({match_no:e.match_no,status:"INDEPENDENT_STAGED",ht:e.fotmob_ht,ft:e.fotmob_ft,published:!!m.settlement,hit_fields:Object.keys(hits).length,module_fields:Object.keys(module_results).length,module_parity:!moduleDiff});continue;
   }
  }
  results.push({match_no:e.match_no,status:diff.length||moduleDiff?"MISMATCH":"MATCH",ht:e.fotmob_ht,ft:e.fotmob_ft,compared:Object.keys(hits).length,module_parity:!moduleDiff,differences:diff.map(k=>({field:k,computed:hits[k],published:old[k]})),has_published_settlement:!!m.settlement,staging_eligible:!!(stage&&diff.length===0&&m.settlement?.ft===e.fotmob_ft&&m.settlement?.ht===e.fotmob_ht)});
 }
 return Response.json({ok:true,mode:regression?"published_score_regression_no_writes":"shadow_compare_no_writes",sale_day:day,total:results.length,matched:results.filter(x=>x.status==="MATCH").length,results});
});
