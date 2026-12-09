import {createClient} from 'npm:@supabase/supabase-js@2.95.0';
import {dayAt,displayChallenges,validDay} from '../ninety-spf-featured-v1/rules.mjs';
const headers={'Access-Control-Allow-Origin':'https://suolunpro.github.io','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization,content-type','Cache-Control':'private, no-store','Vary':'Origin, Authorization'};
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers});
const phase=(day:string)=>day>='2026-11-06'&&day<='2026-12-07'?'historical':'prospective';
const need=(r:any)=>{if(r.error)throw Error('READ_FAILED');return r.data};
const validKey=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const hash=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
Deno.serve(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return reply({error:'METHOD_NOT_ALLOWED'},405);
  const token=req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]??'';
  if(!validKey(token))return reply({error:'DEVICE_REQUIRED'},401);
  try{
    const length=Number(req.headers.get('content-length')||'0');
    if(length>4096)return reply({error:'INVALID_REQUEST'},400);
    const body=await req.json();
    if(!body||!['activate','check','revoke','fixture','handicap','featured'].includes(body.action))return reply({error:'INVALID_ACTION'},400);
    if(body.action==='activate'&&!validKey(body.activation))return reply({error:'INVALID_ACTIVATION'},400);
    const service=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
    const deviceHash=await hash(token);
    const action=['activate','check','revoke','fixture'].includes(body.action)?body.action:'check';
    if(action==='fixture'&&!/^[0-9]{1,18}$/.test(String(body.source_id??'')))return reply({error:'INVALID_SOURCE'},400);
    const d=need(await service.rpc('engine4_device_access_v1',{p_action:action,p_device_hash:deviceHash,p_activation_hash:action==='activate'?await hash(body.activation):null,p_source:action==='fixture'?String(body.source_id):null}));
    if(d?.status==='denied')return reply({error:'DEVICE_DENIED'},403);
    if(['activate','check','revoke','fixture'].includes(body.action)){
      if(!['authorized','revoked','ok','not_available'].includes(d?.status))return reply({error:'DEVICE_UNAVAILABLE'},503);
      return reply(d);
    }
    if(d?.status!=='authorized')return reply({error:'DEVICE_DENIED'},403);
    const day=String(body.sale_day??dayAt(Date.now()));
    if(!validDay(day))return reply({error:'INVALID_SALE_DAY'},400);
    const db=service.schema('ninety_core');
    if(body.action==='handicap'){
    const records=db.from('engine4_handicap_single_v1').select('sale_day,match_no,source_id,home,away,league,kickoff,handicap,sp,direction,ht,ft,hit,cohort')
      .eq('sale_day',day).order('match_no');
    const summaries=['historical','prospective'].map(async cohort=>{
      const found=await Promise.all([true,false].map(hit=>db.from('engine4_handicap_single_v1').select('match_no',{count:'exact',head:true})
        .eq('cohort',cohort).eq('hit',hit)));
      if(found.some(item=>item.error))throw Error('COUNT_FAILED');
      return {hit:found[0].count??0,total:(found[0].count??0)+(found[1].count??0)};
    });
    const [rows,[historical,prospective]]=await Promise.all([records,Promise.all(summaries)]);
    if(rows.error)throw rows.error;
    return reply({sale_day:day,records:rows.data,historical,prospective,
      cumulative:{hit:historical.hit+prospective.hit,total:historical.total+prospective.total}});
    }
    const config=need(await db.from('engine4_spf_featured_config_v1').select('visible').single());
    if(!config.visible)return reply({error:'MODULE_DISABLED'},404);
    const rows=need(await db.from('engine4_spf_featured_v1').select('sale_day,match_no,source_id,home,away,league,kickoff,locked_at,channel,cohort,picks,odds,cancelled,ft,hit')
      .eq('sale_day',day).eq('cohort',phase(day)).order('match_no'));
    const clean=(rows:any[])=>rows.map(({channel,cohort,locked_at,cancelled,...r})=>r);
    return reply({sale_day:day,single:clean(rows.filter((r:any)=>r.channel==='single'&&!r.cancelled)),
      challenge:clean(displayChallenges(rows.filter((r:any)=>r.channel!=='single')))});
  }catch{ return reply({error:'DEVICE_READ_UNAVAILABLE'},503); }
});
