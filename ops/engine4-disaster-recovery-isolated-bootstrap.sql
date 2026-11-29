-- Apply only to the isolated recovery target. This creates no schedule or publication grant.
create table public.dr90_engine4_result_attempts (
 sale_day date not null,
 match_no text not null,
 fotmob_match_id bigint,
 status text not null,
 detail jsonb not null default '{}'::jsonb,
 attempts integer not null default 0,
 first_checked_at timestamp with time zone not null default now(),
 last_checked_at timestamp with time zone not null default now(),
 primary key (sale_day,match_no)
);
alter table public.dr90_engine4_result_attempts enable row level security;
revoke all on public.dr90_engine4_result_attempts from public, anon, authenticated;
grant select, insert, update on public.dr90_engine4_result_attempts to service_role;
create table public.dr90_engine4_result_shadow_audit (
 sale_day date not null,
 match_no text not null,
 fotmob_match_id bigint not null,
 home_team_id bigint not null,
 away_team_id bigint not null,
 fotmob_ft text not null,
 published_ft text,
 audit_status text not null,
 checked_at timestamp with time zone not null default now(),
 fotmob_ht text,
 identity_verified boolean not null default false,
 primary key (sale_day,match_no)
);
alter table public.dr90_engine4_result_shadow_audit enable row level security;
revoke all on public.dr90_engine4_result_shadow_audit from public, anon, authenticated;
grant select, insert, update on public.dr90_engine4_result_shadow_audit to service_role;
create table public.dr90_engine4_settlement_staging (
 sale_day date not null,
 match_no text not null,
 fotmob_match_id bigint,
 ht text not null,
 ft text not null,
 hits jsonb not null,
 compared_to_published boolean not null default false,
 discrepancies jsonb not null default '[]'::jsonb,
 source text not null default 'supabase_verified_audit'::text,
 calculated_at timestamp with time zone not null default now(),
 independent_verified boolean not null default false,
 published_settlement_present boolean not null default true,
 source_snapshot_sha text,
 module_results jsonb,
 qiulaile_id text,
 primary key (sale_day,match_no)
);
alter table public.dr90_engine4_settlement_staging enable row level security;
revoke all on public.dr90_engine4_settlement_staging from public, anon, authenticated;
grant select, insert, update on public.dr90_engine4_settlement_staging to service_role;
create table public.dr90_credentials (token text not null);
alter table public.dr90_credentials enable row level security;
revoke all on public.dr90_credentials from public, anon, authenticated;
grant select on public.dr90_credentials to service_role;
insert into public.dr90_credentials select gen_random_uuid()::text || gen_random_uuid()::text;
create function public.dr90_check_token(p_token text) returns boolean
language sql stable security invoker set search_path = ''
as $$ select exists (select 1 from public.dr90_credentials where token = p_token) $$;
revoke all on function public.dr90_check_token(text) from public, anon, authenticated;
grant execute on function public.dr90_check_token(text) to service_role;
