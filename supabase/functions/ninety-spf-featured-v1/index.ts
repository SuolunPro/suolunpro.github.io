import {createRemoteJWKSet,jwtVerify} from 'npm:jose@6.1.3';
import {createClient} from 'npm:@supabase/supabase-js@2.95.0';
import {confident,dayAt,displayChallenges,drawChallenge,handicapChallenge,iso,saleEnd,settled,stamp,validDay,validIdentity,warned} from './rules.mjs';

const site='https://suolunpro.github.io';
const repo='SuolunPro/suolunpro.github.io';
const raw='https://raw.githubusercontent.com/'+repo+'/';
const legacy='https://ttydbcejxqxdkcfoizkj.supabase.co';
const legacyPublic='sb_publishable_n5thZ1g6h93ronyzPfqhsg_N_lFaoSa';
const owner='877229723@qq.com';
const schema='ninety_core';
const table='engine4_spf_featured_v1';
const oidcIssuer='https://token.actions.githubusercontent.com';
const jwks=createRemoteJWKSet(new URL(oidcIssuer+'/.well-known/jwks'));
const options={auth:{persistSession:false,autoRefreshToken:false}};
const headers={'Access-Control-Allow-Origin':site,'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization,content-type','Cache-Control':'private, no-store','Vary':'Authorization'};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
const bearer=(req:Request)=>req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]??'';
const endpoint=(uri:string)=>fetch(uri,{signal:AbortSignal.timeout(10000)});
const phase=(day:string)=>day>='2026-11-06'&&day<='2026-12-06'?'historical':'prospective';

async function userAllowed(token:string){
  if(!token)return false;
  const h={apikey:legacyPublic,authorization:'Bearer '+token};
  const res=await fetch(legacy+'/auth/v1/user',{headers:h,signal:AbortSignal.timeout(5000)});
  if(!res.ok)return false;
  const user=await res.json();
  if(!user.id||String(user.email).toLowerCase().replace(/^vip\+/,'')!==owner)return false;
  const auth=await fetch(legacy+'/rest/v1/rpc/soren_admin_stats_v1',{
    method:'POST',headers:{...h,'content-type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});
  return auth.ok;
}
async function authorized(token:string,workflow:string){
  try {
    const {payload:p}=await jwtVerify(token,jwks,{issuer:oidcIssuer,audience:'90scale-spf-featured-v1',
      algorithms:['RS256'],maxTokenAge:'5 minutes'});
    return p.repository===repo&&p.repository_id==='1377071077'&&p.repository_owner_id==='331251693'&&p.ref==='refs/heads/main'&&
      p.workflow_ref===repo+'/.github/workflows/'+workflow+'@refs/heads/main';
  } catch {return false}
}
function need(result:any){
  if(result.error)throw new Error(result.error.message);
  return result.data;
}
async function fetchDoc(revision:string,path:string){
  if(!/^[a-f0-9]{40}$/.test(revision)||!/^data\/engine4\/(?:history\/\d{8}T\d{6}Z(?:-sales-20\d{2}-\d{2}-\d{2})?\.json|sales\/20\d{2}-\d{2}-\d{2}\.json)$/.test(path))
    throw Error('INVALID_ARCHIVE');
  const res=await endpoint(raw+revision+'/'+path);
  if(!res.ok)throw Error('ARCHIVE_HTTP_'+res.status);
  const doc=await res.json();
  if(!validDay(doc.sale_day)||!Array.isArray(doc.matches)||!Number.isFinite(stamp(doc.generated_at)))throw Error('INVALID_ARCHIVE_DATA');
  return doc;
}
function uniqueMatches(doc:any){
  const count=new Map();
  for(const m of doc.matches)count.set(m.match_no,(count.get(m.match_no)??0)+1);
  return doc.matches.filter((m:any)=>count.get(m.match_no)===1&&validIdentity(m));
}
async function loadArchive(manifest:any[]){
  if(!Array.isArray(manifest)||manifest.length>180)throw Error('INVALID_MANIFEST');
  const result=[];
  for(let i=0;i<manifest.length;i+=10){
    result.push(...await Promise.all(manifest.slice(i,i+10).map(async item=>{
      const doc=await fetchDoc(item.revision,item.path);
      const visible=Math.max(stamp(doc.generated_at),stamp(item.git_at));
      if(!Number.isFinite(visible)||visible>Date.now())throw Error('INVALID_PUBLICATION_TIME');
      return {doc,visible,source:item.revision+':'+item.path};
    })));
  }
  return result.sort((a,b)=>a.visible-b.visible||a.source.localeCompare(b.source));
}
async function sync(db:any, manifest:any[],launch:number,now:number){
  const frames=await loadArchive(manifest);
  const days=new Map<string,any[]>();
  for(const frame of frames){
    const list=days.get(frame.doc.sale_day)??[];
    list.push(frame);days.set(frame.doc.sale_day,list);
  }
  let writes=0;
  for(const [day,docs] of days){
    const all=docs.flatMap(d=>uniqueMatches(d.doc).map((m:any)=>({...d,m})));
    const live=all.filter(r=>r.visible>=launch);
    if(!live.length)continue;
    const held=need(await db.from(table).select('match_no,source_id,cancelled').eq('sale_day',day)
      .eq('cohort','prospective').eq('channel','single').maybeSingle());
    const eligibility=live.filter(r=>warned(r.m));
    let winner:any=null;
    if(!held){
      const blocked=new Set(all.filter(r=>warned(r.m)).filter(r=>r.visible<launch)
        .map(r=>String(r.m.source_id)));
      const latest=new Map<string,number>();
      for(const when of [...new Set(live.map(r=>r.visible))]){
        const batch=live.filter(r=>r.visible===when);
        for(const r of batch)if(warned(r.m))blocked.add(String(r.m.source_id));
        const choices=[];
        for(const r of batch){
          const id=String(r.m.source_id);
          const at=stamp(r.m.predicted_at);
          if(!(at>(latest.get(id)??-Infinity)))continue;
          latest.set(id,at);
          if(blocked.has(id))continue;
          const pick=confident(day,r.m,r.visible,r.source);
          if(pick)choices.push(pick);
        }
        choices.sort((a,b)=>b.probability-a.probability||a.match_no.localeCompare(b.match_no));
        if(choices.length){winner=choices[0];break}
      }
      if(winner&&stamp(winner.kickoff)>now){
        winner.cancelled=eligibility.some(r=>String(r.m.source_id)===winner.source_id);
        const saved=await db.from(table).insert(winner);
        if(saved.error&&saved.error.code!=='23505')need(saved);
        if(!saved.error)writes++;
      }
    }else if(!held.cancelled&&eligibility.some(r=>String(r.m.source_id)===held.source_id)){
      need(await db.from(table).update({cancelled:true}).eq('sale_day',day).eq('channel','single')
        .eq('cohort','prospective').eq('source_id',held.source_id));
    }

    const picks=[];
    const earliest=Math.min(...all.map(r=>stamp(r.m.kickoff)).filter(Number.isFinite));
    const decision=Math.min(earliest-1000,saleEnd(day));
    if(decision>=launch&&now>=decision){
      const byNo=new Map();
      for(const r of all){
        if(r.visible>decision)continue;
        const k=String(r.m.match_no),old=byNo.get(k);
        if(!old||stamp(r.m.predicted_at)>stamp(old.m.predicted_at)||
          (stamp(r.m.predicted_at)===stamp(old.m.predicted_at)&&r.visible>old.visible))byNo.set(k,r);
      }
      for(const r of byNo.values()){
        if(stamp(r.m.kickoff)<=now)continue;
        const pick=drawChallenge(day,r.m,r.visible,decision,r.source);
        if(pick)picks.push(pick);
      }
    }
    const handicap=need(await db.from('engine4_handicap_single_v1').select('sale_day,match_no,source_id,home,away,handicap,direction,locked_at,cohort,kickoff,evidence')
      .eq('sale_day',day).eq('cohort','prospective').gte('locked_at',iso(launch)));
    for(const row of handicap??[]){
      if(stamp(row.kickoff)<=now)continue;
      const src=row.evidence?.snapshot;
      const found=all.find(r=>r.source.endsWith(':data/engine4/'+src)&&String(r.m.match_no)===row.match_no
        &&stamp(r.m.predicted_at)===stamp(row.locked_at));
      if(!found)continue;
      const pick=handicapChallenge(row,found.m,found.visible,found.source);
      if(pick)picks.push(pick);
    }
    if(picks.length){
      const result=await db.from(table).upsert(picks,{onConflict:'sale_day,match_no,channel,cohort',ignoreDuplicates:true})
        .select('match_no');
      writes+=(need(result)??[]).length;
    }
  }
  return {ok:true,writes,sale_days:days.size};
}
async function settle(db:any,revision:string){
  const pending=need(await db.from(table).select('sale_day,match_no,source_id,home,away,kickoff,channel,cohort,picks')
    .is('ft',null).eq('cancelled',false).lt('kickoff',iso(Date.now())).order('sale_day').limit(1000));
  let graded=0;
  const days=[...new Set(pending.map((r:any)=>r.sale_day))];
  for(const d of days){
    const matches=uniqueMatches(await fetchDoc(revision,'data/engine4/sales/'+d+'.json'));
    const index=new Map(matches.map((m:any)=>[String(m.match_no),m]));
    for(const row of pending.filter((r:any)=>r.sale_day===d)){
      const result=settled(row,index.get(row.match_no));
      if(!result)continue;
      const updated=need(await db.from(table).update(result).eq('sale_day',d).eq('match_no',row.match_no)
        .eq('source_id',row.source_id).eq('channel',row.channel).eq('cohort',row.cohort).is('ft',null).select('match_no'));
      graded+=updated.length;
    }
  }
  return {ok:true,graded};
}

Deno.serve(async(req)=>{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  const url=new URL(req.url),token=bearer(req);
  try{
    const revision=url.searchParams.get('settlement_revision');
    if(req.method==='GET'){
      if(!token)return reply({error:'LOGIN_REQUIRED'},401);
      if(!await userAllowed(token))return reply({error:'ADMIN_REQUIRED'},403);
    }else if(req.method==='POST'){
      if(!await authorized(token,revision?'supabase-settlement-publisher.yml':'build-engine4.yml'))
        return reply({error:'UNAUTHORIZED'},403);
      if(revision&&!/^[a-f0-9]{40}$/.test(revision))return reply({error:'INVALID_REVISION'},400);
    }else return reply({error:'METHOD_NOT_ALLOWED'},405);
    const db=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options).schema(schema);
    const config=need(await db.from('engine4_spf_featured_config_v1').select('visible,live_enabled,launch_at').single());
    if(req.method==='POST'){
      if(!config.live_enabled)return reply({ok:true,disabled:true});
      return reply(revision?await settle(db,revision):await sync(db,(await req.json()).manifest,stamp(config.launch_at),Date.now()));
    }
    if(!config.visible)return reply({error:'MODULE_DISABLED'},404);
    const day=url.searchParams.get('sale_day')??dayAt(Date.now());
    if(!validDay(day))return reply({error:'INVALID_SALE_DAY'},400);
    const rows=need(await db.from(table).select('sale_day,match_no,source_id,home,away,league,kickoff,locked_at,channel,cohort,picks,odds,cancelled,ft,hit')
      .eq('sale_day',day).eq('cohort',phase(day)).order('match_no'));
    const clean=(rows:any[])=>rows.map(({channel,cohort,locked_at,cancelled,...r})=>r);
    return reply({sale_day:day,single:clean(rows.filter((r:any)=>r.channel==='single'&&!r.cancelled)),
      challenge:clean(displayChallenges(rows.filter((r:any)=>r.channel!=='single')))});
  }catch(error){
    console.error('spf_featured_v1',error instanceof Error?error.message:'failure');
    return reply({error:'MODULE_UNAVAILABLE'},503);
  }
});
