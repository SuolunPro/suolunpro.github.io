create table ninety_core.engine4_handicap_single_v1 (
  sale_day date not null,
  match_no text not null check (match_no ~ '^[0-9]{3}$'),
  source_id text not null,
  home text not null,
  away text not null,
  league text,
  kickoff timestamptz not null,
  locked_at timestamptz not null check (locked_at < kickoff),
  handicap smallint not null check (handicap in (-1,1)),
  sp numeric not null check (sp > 1 and sp < 1000),
  direction text generated always as (case when handicap = -1 then '让负' else '让胜' end) stored,
  cohort text not null check (cohort in ('historical','prospective')),
  channels text[] not null check (cardinality(channels) > 0 and channels <@ array['4822','5938']),
  evidence jsonb not null,
  ft text check (ft ~ '^[0-9]{1,2}:[0-9]{1,2}$'),
  verified_at timestamptz,
  hit boolean generated always as (
    case when ft is null then null
         when handicap = -1 then split_part(ft,':',1)::int <= split_part(ft,':',2)::int
         else split_part(ft,':',1)::int >= split_part(ft,':',2)::int end
  ) stored,
  check ((ft is null) = (verified_at is null)),
  check (verified_at is null or verified_at > kickoff),
  primary key(sale_day,match_no)
);
alter table ninety_core.engine4_handicap_single_v1 enable row level security;
revoke all on ninety_core.engine4_handicap_single_v1 from public, anon, authenticated;
grant select,insert,update on ninety_core.engine4_handicap_single_v1 to service_role;
create index engine4_handicap_single_pending_v1 on ninety_core.engine4_handicap_single_v1(sale_day) where ft is null;

create table ninety_core.engine4_handicap_single_sync_v1 (
  singleton boolean primary key default true check (singleton),
  cursor_at timestamptz not null,
  checked_at timestamptz,
  receipt jsonb not null default '{}'::jsonb
);
alter table ninety_core.engine4_handicap_single_sync_v1 enable row level security;
revoke all on ninety_core.engine4_handicap_single_sync_v1 from public, anon, authenticated;
grant select,insert,update on ninety_core.engine4_handicap_single_sync_v1 to service_role;
insert into ninety_core.engine4_handicap_single_sync_v1(cursor_at) values ('2026-12-06T11:00:00Z');
