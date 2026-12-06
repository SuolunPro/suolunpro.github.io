import {createRemoteJWKSet, decodeJwt, jwtVerify} from 'npm:jose@6.1.3';
import {createClient} from 'npm:@supabase/supabase-js@2.95.0';
import {archivePattern,archiveTime,bjtDay,datePattern,iso,prediction,settlement,start,stamp} from './rules.mjs';

const origin='https://suolunpro.github.io';
const raw='https://raw.githubusercontent.com/SuolunPro/suolunpro.github.io/main/data/engine4/';
const schema='ninety_core', table='engine4_handicap_single_v1', state='engine4_handicap_single_sync_v1';
const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type',
  'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Cache-Control':'no-store','Vary':'Origin'};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
const options={auth:{persistSession:false,autoRefreshToken:false}};
const issuer='https://token.actions.githubusercontent.com';
const githubKeys=createRemoteJWKSet(new URL(issuer+'/.well-known/jwks'));
async function forecastPublisher(req:Request) {
  const token=/^Bearer ([^\s]+)$/i.exec(req.headers.get('Authorization')??'')?.[1];
  if(!token)return false;
  try{
    const {payload}=await jwtVerify(token,githubKeys,{issuer,audience:'90scale-handicap-single-v1',
      algorithms:['RS256'],maxTokenAge:'5 minutes'});
    return payload.repository_id==='1377071077' && payload.repository_owner_id==='331251693' &&
      payload.ref==='refs/heads/main' &&
      payload.workflow_ref==='SuolunPro/suolunpro.github.io/.github/workflows/build-engine4.yml@refs/heads/main';
  }catch{return false;}
}
async function json(url:string) {
  const res=await fetch(url,{signal:AbortSignal.timeout(10000),headers:{'User-Agent':'90Scale-handicap-single-v1'}});
  if (!res.ok) throw new Error('SOURCE_HTTP_'+res.status);
  return res.json();
}
async function sync(db:any) {
  const {data:position,error:stateError}=await db.from(state).select('cursor_at').single();
  if(stateError) throw stateError;
  const cursor=stamp(position.cursor_at), now=Date.now();
  const tree=await json('https://api.github.com/repos/SuolunPro/suolunpro.github.io/git/trees/main?recursive=1');
  if(tree.truncated||!Array.isArray(tree.tree))throw Error('INVALID_ARCHIVE_INDEX');
  const groups=new Map<number,string[]>();
  for(const {path} of tree.tree){
    if(typeof path!=='string'||!path.startsWith('data/engine4/history/'))continue;
    const name=path.slice('data/engine4/history/'.length), match=archivePattern.exec(name);
    if(!match)continue;
    const at=archiveTime(match[1]);
    if(at<start||at<cursor||at>now)continue;
    groups.set(at,[...(groups.get(at)??[]),'history/'+name]);
  }
  let inserted=0, processed=0, settled=0;
  for(const [at,paths] of [...groups].sort((a,b)=>a[0]-b[0]).slice(0,24)){
    const docs=await Promise.all(paths.sort().map(async path=>({path,doc:await json(raw+path)})));
    const rows=new Map();
    for(const {path,doc} of docs){
      if(!Array.isArray(doc.matches)||!datePattern.test(doc.sale_day))throw Error('INVALID_ARCHIVE');
      const counts=new Map();
      for(const match of doc.matches)counts.set(match.match_no,(counts.get(match.match_no)??0)+1);
      for(const match of doc.matches){
        if(counts.get(match.match_no)!==1)continue;
        const row=prediction(doc.sale_day,match,path,doc.generated_at);
        if(!row)continue;
        const key=row.sale_day+'/'+row.match_no;
        if(!rows.has(key)||row.locked_at<rows.get(key).locked_at) rows.set(key,row);
      }
    }
    if(rows.size){
      const saved=await db.from(table).upsert([...rows.values()],{onConflict:'sale_day,match_no',ignoreDuplicates:true}).select('match_no');
      if(saved.error)throw saved.error;
      inserted+=saved.data.length;
    }
    const checkpoint=await db.from(state).update({cursor_at:iso(at+1000)}).eq('singleton',true).lt('cursor_at',iso(at+1000));
    if(checkpoint.error)throw checkpoint.error;
    processed+=paths.length;
  }
  const overdue=await db.from(table).select('sale_day').is('ft',null).lt('kickoff',iso(now-7200000)).order('kickoff');
  if(overdue.error)throw overdue.error;
  const days=[...new Set<string>(overdue.data.map((row:any)=>row.sale_day))];
  // Rotate older unresolved sale days while always polling recently active days.
  const recent=days.filter(day=>day>=bjtDay(now-3*86400000));
  const older=days.filter(day=>!recent.includes(day));
  const offset=Math.floor(now/600000)*3;
  const scheduled=[...recent,...older.slice(0,Math.min(older.length,3)).map((_,i)=>older[(offset+i)%older.length])];
  const errors=[];
  for(const day of scheduled){
    try{
      const doc=await json(raw+'sales/'+day+'.json');
      if(doc.sale_day!==day||!Array.isArray(doc.matches))throw Error('INVALID_SETTLEMENT_ARCHIVE');
      const pending=await db.from(table).select('sale_day,match_no,source_id,home,away,kickoff').eq('sale_day',day).is('ft',null);
      if(pending.error)throw pending.error;
      for(const row of pending.data){
        const matches=doc.matches.filter((m:any)=>m.match_no===row.match_no);
        if(matches.length!==1)continue;
        const proof=settlement(row,matches[0]);
        if(!proof)continue;
        const saved=await db.from(table).update(proof).eq('sale_day',day).eq('match_no',row.match_no).is('ft',null).select('match_no');
        if(saved.error)throw saved.error;
        settled+=saved.data.length;
      }
    }catch{errors.push(day);}
  }
  const receipt={ok:errors.length===0,processed,inserted,settled,unresolved_days:days.length,source_errors:errors};
  const saved=await db.from(state).update({checked_at:iso(now),receipt}).eq('singleton',true);
  if(saved.error)throw saved.error;
  return receipt;
}

Deno.serve(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  try{
    const url=Deno.env.get('SUPABASE_URL')!, anon=Deno.env.get('SUPABASE_ANON_KEY')!;
    const service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const db=createClient(url,service,options).schema(schema);
    if(req.method==='POST'){
      const collector=req.headers.get('x-ninety-collector-token');
      const allowed=collector
        ? await db.rpc('check_collector_token',{p_token:collector}).then(({data,error})=>!error&&data===true)
        : await forecastPublisher(req);
      if(!allowed)return reply({error:'UNAUTHORIZED'},403);
      const receipt=await sync(db);
      return reply(receipt,receipt.ok?200:502);
    }
    if(req.method!=='GET')return reply({error:'METHOD_NOT_ALLOWED'},405);
    const token=/^Bearer ([^\s]+)$/i.exec(req.headers.get('Authorization')??'')?.[1];
    if(!token)return reply({error:'LOGIN_REQUIRED'},401);
    let issuerClaim;
    try{issuerClaim=decodeJwt(token).iss}catch{return reply({error:'LOGIN_REQUIRED'},401);}
    if(issuerClaim===url+'/auth/v1'){
      const {data:{user},error}=await createClient(url,anon,options).auth.getUser(token);
      if(error||!user)return reply({error:'LOGIN_REQUIRED'},401);
      const admin=await db.from('soren_admin_members_v1').select('user_id').eq('user_id',user.id).maybeSingle();
      if(admin.error)throw admin.error;
      if(!admin.data)return reply({error:'ADMIN_ONLY'},403);
    }else{
      const legacyUrl='https://ttydbcejxqxdkcfoizkj.supabase.co';
      if(issuerClaim!==legacyUrl+'/auth/v1')return reply({error:'LOGIN_REQUIRED'},401);
      const legacyKey='sb_publishable_n5thZ1g6h93ronyzPfqhsg_N_lFaoSa';
      const legacy=createClient(legacyUrl,legacyKey,options);
      const {data:{user:legacyUser},error:legacyError}=await legacy.auth.getUser(token);
      if(legacyError||!legacyUser?.email||!legacyUser.email_confirmed_at)return reply({error:'LOGIN_REQUIRED'},401);
      const legacyAdmin=createClient(legacyUrl,legacyKey,{...options,global:{headers:{Authorization:'Bearer '+token}}});
      const oldRole=await legacyAdmin.rpc('soren_admin_stats_v1');
      if(oldRole.error||!oldRole.data)return reply({error:'ADMIN_ONLY'},403);
      const allowed=await db.from('soren_admin_members_v1').select('user_id');
      if(allowed.error)throw allowed.error;
      const auth=createClient(url,service,options).auth.admin;
      const accounts=await Promise.all(allowed.data.map(({user_id}: {user_id:string})=>auth.getUserById(user_id)));
      if(!accounts.some(({data,error})=>!error&&data.user?.email_confirmed_at&&
        data.user.email?.toLowerCase()===legacyUser.email!.toLowerCase()))return reply({error:'ADMIN_ONLY'},403);
    }
    const day=new URL(req.url).searchParams.get('sale_day')??bjtDay(Date.now());
    if(!datePattern.test(day)||!Number.isFinite(Date.parse(day))||iso(Date.parse(day)).slice(0,10)!==day)
      return reply({error:'INVALID_SALE_DAY'},400);
    const records=db.from(table).select('sale_day,match_no,home,away,league,kickoff,handicap,sp,direction,ft,hit,cohort')
      .eq('sale_day',day).order('match_no');
    const summaries=['historical','prospective'].map(async cohort=>{
      const found=await Promise.all([true,false].map(hit=>db.from(table).select('match_no',{count:'exact',head:true})
        .eq('cohort',cohort).eq('hit',hit)));
      if(found.some(item=>item.error))throw Error('COUNT_FAILED');
      return {hit:found[0].count??0,total:(found[0].count??0)+(found[1].count??0)};
    });
    const [rows,[historical,prospective]]=await Promise.all([records,Promise.all(summaries)]);
    if(rows.error)throw rows.error;
    return reply({sale_day:day,records:rows.data,historical,prospective,
      cumulative:{hit:historical.hit+prospective.hit,total:historical.total+prospective.total}});
  }catch(error){
    console.error('handicap_single_v1',error instanceof Error?error.message:'database operation failed');
    return reply({error:'MODULE_UNAVAILABLE'},503);
  }
});
