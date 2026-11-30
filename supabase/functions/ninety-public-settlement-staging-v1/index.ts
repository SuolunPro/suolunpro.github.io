import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.95.0";
const headers={"Access-Control-Allow-Origin":"https://suolunpro.github.io","Access-Control-Allow-Methods":"GET,OPTIONS","Access-Control-Allow-Headers":"content-type","Cache-Control":"public,max-age=60","Vary":"Origin"};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="GET")return Response.json({error:"METHOD_NOT_ALLOWED"},{status:405,headers});
 const day=new URL(req.url).searchParams.get("sale_day")||"";
 if(!/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(day))return Response.json({error:"BAD_DATE"},{status:400,headers});
 const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
 const q=await sb.schema("ninety_core").from("engine4_settlement_staging").select("match_no,source,qiulaile_id,fotmob_match_id,ht,ft,independent_verified,published_settlement_present,calculated_at,fixture_identity").eq("sale_day",day).eq("independent_verified",true).order("match_no");
 if(q.error)return Response.json({error:"QUERY_FAILED"},{status:502,headers});
 return Response.json({sale_day:day,mode:"verified_staging_not_official",results:q.data||[]},{headers});
});
