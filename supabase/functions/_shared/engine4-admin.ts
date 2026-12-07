import {createClient} from 'npm:@supabase/supabase-js@2.95.0';

export function adminBearer(req:Request){
  return req.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]??'';
}

export async function engine4AdminAllowed(token:string){
  if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))return false;
  const client=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    {auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await client.auth.getUser(token);
  const user=data.user;
  if(error||!user?.id||!user.email_confirmed_at||user.email?.toLowerCase()!=='877229723@qq.com')return false;
  const member=await client.schema('ninety_core').from('soren_admin_members_v1').select('user_id')
    .eq('user_id',user.id).maybeSingle();
  if(member.error)throw member.error;
  return member.data?.user_id===user.id;
}
