-- Add a source-specific identity branch while preserving every existing source check.
set local lock_timeout = '3s';

do $migration$
declare
  prior_expression text;
begin
  select pg_get_expr(conbin, conrelid) into strict prior_expression
  from pg_constraint
  where conrelid = 'ninety_core.engine4_settlement_staging'::regclass
    and conname = 'engine4_verified_source_identity' and contype = 'c';

  alter table ninety_core.engine4_settlement_staging
    drop constraint engine4_verified_source_identity;

  execute format($check$
    alter table ninety_core.engine4_settlement_staging
    add constraint engine4_verified_source_identity check (
      case when source = 'lazq_verified' then coalesce((
        independent_verified is true
        and fotmob_match_id is null and qiulaile_id is null
        and fixture_identity->>'sale_day' = sale_day::text
        and fixture_identity->>'match_no' = match_no
        and fixture_identity->>'source_id' <> ''
        and fixture_identity->>'home' <> ''
        and fixture_identity->>'away' <> ''
        and fixture_identity->>'league' <> ''
        and fixture_identity->>'kickoff' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$'
        and fixture_identity->>'lookup_date' in (sale_day::text, (sale_day-1)::text, (sale_day+1)::text)
        and fixture_identity->>'observed_at' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T'
        and fixture_identity->>'lazq_game_id' ~ '^[a-fA-F0-9]{32}$'
        and fixture_identity->>'lazq_home_team_id' ~ '^[a-fA-F0-9]{32}$'
        and fixture_identity->>'lazq_away_team_id' ~ '^[a-fA-F0-9]{32}$'
        and lower(fixture_identity->>'lazq_home_team_id') <> lower(fixture_identity->>'lazq_away_team_id')
      ), false) else (%s) end
    )
  $check$, prior_expression);
end
$migration$;
