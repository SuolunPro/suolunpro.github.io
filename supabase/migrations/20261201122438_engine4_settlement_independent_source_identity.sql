alter table ninety_core.engine4_settlement_staging
  drop constraint engine4_verified_source_identity,
  add constraint engine4_verified_source_identity check (
    fotmob_match_id is not null
    or (source = 'qiulaile_frozen_fixture' and qiulaile_id is not null and qiulaile_id ~ '^[0-9]+$')
    or (source in ('qiulaile_lottery_identity', 'sporttery_official')
        and fixture_identity is not null
        and coalesce(fixture_identity->>'sale_day' = sale_day::text, false)
        and coalesce(fixture_identity->>'match_no' = match_no, false)
        and coalesce(fixture_identity->>'home' <> '', false)
        and coalesce(fixture_identity->>'away' <> '', false)
        and coalesce(fixture_identity->>'kickoff' <> '', false)
        and ((source = 'qiulaile_lottery_identity' and coalesce(qiulaile_id ~ '^[1-9][0-9]*$', false))
          or (source = 'sporttery_official' and coalesce(fixture_identity->>'sporttery_match_id' ~ '^[1-9][0-9]*$', false))))
  );
