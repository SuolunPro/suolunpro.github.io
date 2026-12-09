create schema if not exists lazq_admin_private;
revoke all on schema lazq_admin_private from public, anon, authenticated;
grant usage on schema lazq_admin_private to authenticated;

create or replace function lazq_admin_private.read_fixture(p_source text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare d jsonb; b jsonb; i jsonb; m jsonb; sid text:=auth.jwt()->>'session_id';
begin
 if current_setting('role',true) is distinct from 'authenticated'
 or auth.uid() is null or sid is null
 or not exists(select 1 from auth.users u
 join ninety_core.soren_admin_members_v1 a on a.user_id=u.id
 join auth.sessions s on s.user_id=u.id
 where u.id=auth.uid() and lower(u.email)='877229723@qq.com'
 and u.email_confirmed_at is not null and u.is_anonymous is not true
 and s.id::text=sid and (s.not_after is null or s.not_after>clock_timestamp()))
 then raise exception 'ADMIN_ONLY' using errcode='42501'; end if;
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
revoke all on function lazq_admin_private.read_fixture(text) from public, anon, authenticated, service_role;
grant execute on function lazq_admin_private.read_fixture(text) to authenticated;
create or replace function public.lazq_admin_fixture_v1(p_source text)
returns jsonb language sql security invoker set search_path=pg_catalog as $$
select lazq_admin_private.read_fixture(p_source)
$$;
revoke all on function public.lazq_admin_fixture_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.lazq_admin_fixture_v1(text) to authenticated;
notify pgrst, 'reload schema';;
