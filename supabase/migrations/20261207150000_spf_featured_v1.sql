create table ninety_core.engine4_spf_featured_config_v1 (
  singleton boolean primary key default true check (singleton),
  visible boolean not null default false,
  live_enabled boolean not null default false,
  launch_at timestamptz not null default now()
);
insert into ninety_core.engine4_spf_featured_config_v1 default values;

create table ninety_core.engine4_spf_featured_v1 (
  sale_day date not null,
  match_no text not null check (match_no ~ '^[0-9]{3}$'),
  source_id text not null,
  home text not null,
  away text not null,
  league text,
  kickoff timestamptz not null,
  locked_at timestamptz not null check (locked_at < kickoff),
  channel text not null check (channel in ('single','draw','handicap')),
  cohort text not null check (cohort in ('historical','prospective')),
  picks text[] not null check (picks <@ array['胜','平','负'] and cardinality(picks) between 1 and 2),
  odds numeric[] not null check (cardinality(picks)=cardinality(odds)),
  probability numeric,
  evidence jsonb not null,
  cancelled boolean not null default false,
  ft text check (ft ~ '^[0-9]{1,2}:[0-9]{1,2}$'),
  verified_at timestamptz,
  hit boolean,
  check ((ft is null)=(verified_at is null) and (ft is null)=(hit is null)),
  check (verified_at is null or verified_at>kickoff),
  primary key (sale_day,match_no,channel,cohort)
);
create unique index engine4_spf_featured_one_single on ninety_core.engine4_spf_featured_v1(sale_day,cohort)
where channel='single';
create index engine4_spf_featured_pending on ninety_core.engine4_spf_featured_v1(sale_day)
where ft is null and not cancelled;
alter table ninety_core.engine4_spf_featured_v1 enable row level security;
alter table ninety_core.engine4_spf_featured_config_v1 enable row level security;
revoke all on ninety_core.engine4_spf_featured_v1,ninety_core.engine4_spf_featured_config_v1 from public,anon,authenticated;
grant select,insert,update on ninety_core.engine4_spf_featured_v1 to service_role;
grant select on ninety_core.engine4_spf_featured_config_v1 to service_role;

create view ninety_core.engine4_spf_featured_conflicts_v1 with (security_invoker=true) as
select sale_day,match_no,cohort,
       case when count(distinct (source_id,home,away))>1 then 'FIXTURE_IDENTITY_CONFLICT'
            else 'CHALLENGE_DIRECTION_CONFLICT' end as reason,
       array_agg(channel order by channel) as channels
from ninety_core.engine4_spf_featured_v1
where channel in ('draw','handicap')
group by sale_day,match_no,cohort
having count(distinct (source_id,home,away))>1
    or count(distinct (select array_agg(p order by p) from unnest(picks) as x(p)))>1;
revoke all on ninety_core.engine4_spf_featured_conflicts_v1 from public,anon,authenticated;
grant select on ninety_core.engine4_spf_featured_conflicts_v1 to service_role;
