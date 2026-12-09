create schema if not exists engine4_device_private;
revoke all on schema engine4_device_private from public, anon, authenticated, service_role;
grant usage on schema engine4_device_private to service_role;
create table engine4_device_private.read_grants_v1(
  activation_hash text primary key check (activation_hash ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  activation_expires_at timestamptz not null,
  device_hash text unique check (device_hash is null or device_hash ~ '^[0-9a-f]{64}$'),
  activated_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  check ((device_hash is null and activated_at is null and expires_at is null)
      or (device_hash is not null and activated_at is not null and expires_at is not null))
);
alter table engine4_device_private.read_grants_v1 enable row level security;
revoke all on engine4_device_private.read_grants_v1 from public, anon, authenticated, service_role;
create or replace function engine4_device_private.access_v1(p_action text,p_device_hash text,p_activation_hash text default null,p_source text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare g engine4_device_private.read_grants_v1%rowtype;
d jsonb; b jsonb; i jsonb; m jsonb;
begin
 if current_setting('role',true) is distinct from 'service_role' then
   raise exception 'DEVICE_SERVICE_ONLY' using errcode='42501';
 end if;
 if coalesce(p_device_hash,'') !~ '^[0-9a-f]{64}$' or p_action not in ('activate','check','revoke','fixture') then
   return jsonb_build_object('status','denied');
 end if;
 if p_action='activate' then
   if coalesce(p_activation_hash,'') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status','denied');end if;
   select * into g from engine4_device_private.read_grants_v1 where activation_hash=p_activation_hash for update;
   if not found or g.revoked_at is not null or not exists(
       select 1 from ninety_core.soren_admin_members_v1 a join auth.users u on u.id=a.user_id
       where u.id=g.owner_id and lower(u.email)='877229723@qq.com' and u.email_confirmed_at is not null and u.is_anonymous is not true)
       then return jsonb_build_object('status','denied');end if;
   if g.device_hash is null and g.activation_expires_at>clock_timestamp() then
     update engine4_device_private.read_grants_v1 set device_hash=p_device_hash,activated_at=clock_timestamp(),
       expires_at=clock_timestamp()+interval '90 days' where activation_hash=p_activation_hash returning * into g;
   end if;
   if g.device_hash is distinct from p_device_hash or g.expires_at<=clock_timestamp() then
     return jsonb_build_object('status','denied');end if;
   return jsonb_build_object('status','authorized','expires_at',g.expires_at);
 end if;
 select * into g from engine4_device_private.read_grants_v1 where device_hash=p_device_hash;
 if not found or g.revoked_at is not null or g.expires_at<=clock_timestamp() or not exists(
       select 1 from ninety_core.soren_admin_members_v1 a join auth.users u on u.id=a.user_id
       where u.id=g.owner_id and lower(u.email)='877229723@qq.com' and u.email_confirmed_at is not null and u.is_anonymous is not true)
   then return jsonb_build_object('status','denied');end if;
 if p_action='check' then return jsonb_build_object('status','authorized','expires_at',g.expires_at);end if;
 if p_action='revoke' then
   update engine4_device_private.read_grants_v1 set revoked_at=clock_timestamp() where device_hash=p_device_hash;
   return jsonb_build_object('status','revoked');
 end if;
 if coalesce(p_source,'')!~'^[0-9]{1,18}$' then raise exception 'INVALID_SOURCE' using errcode='22023'; end if;
 d:=ninety_core.lazq_engine4_read_v1(p_source);
 if d->>'status' is distinct from 'ok' or d->'used_in_model' is distinct from 'false'::jsonb then
 return jsonb_build_object('status','not_available','source_id',p_source,'used_in_model',false,'intel','[]'::jsonb,'basic',null,'market','[]'::jsonb);
 end if;
 if d->'basic'->'used_in_model'='false'::jsonb then
 b:=jsonb_build_object('captured_at',d->'basic'->'captured_at','quality',d->'basic'->'quality','used_in_model',false,
 'data', (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(d->'basic'->'data') where key in ('strength','recent','standings','h2h','future','injuries')));
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('headline',left(v->>'headline',500),'highlights',v->'highlights','captured_at',v->'captured_at','quality',v->'quality','used_in_model',false)),'[]'::jsonb) into i
 from jsonb_array_elements(d->'intel') v where v->'used_in_model'='false'::jsonb;
 select coalesce(jsonb_agg(jsonb_build_object('field',v->'field','captured_at',v->'captured_at','quality',v->'quality','used_in_model',false,'data',jsonb_build_object('initial',v->'data'->'initial','current',v->'data'->'current','handicap',v->'data'->'handicap','official_direct',false))),'[]'::jsonb) into m
 from jsonb_array_elements(d->'market') v where v->'used_in_model'='false'::jsonb and v->>'field' in ('william_1x2','jc_spf','jc_rqspf');
 return jsonb_build_object('status','ok','source_id',p_source,'used_in_model',false,
 'identity',jsonb_build_object('source_id',d->'identity'->'source_id','sale_day',d->'identity'->'sale_day','match_no',d->'identity'->'match_no','home',d->'identity'->'home','away',d->'identity'->'away','league',d->'identity'->'league','kickoff',d->'identity'->'kickoff'),
 'basic',b,'intel',i,'market',m);

end $$;
revoke all on function engine4_device_private.access_v1(text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function engine4_device_private.access_v1(text,text,text,text) to service_role;
create or replace function public.engine4_device_access_v1(p_action text,p_device_hash text,p_activation_hash text default null,p_source text default null)
returns jsonb language sql security invoker set search_path=pg_catalog as $$
select engine4_device_private.access_v1(p_action,p_device_hash,p_activation_hash,p_source)
$$;
revoke all on function public.engine4_device_access_v1(text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.engine4_device_access_v1(text,text,text,text) to service_role;
notify pgrst,'reload schema';
